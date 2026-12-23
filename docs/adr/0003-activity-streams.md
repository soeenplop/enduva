# ADR-0003: Activity streams storage

- **Status:** Proposed (task 1.1, issue [#36](https://github.com/soeenplop/enduva/issues/36)). Becomes Accepted when
  the PR merges under the normal merge rules ([`AGENTS.md` → Merging](../../AGENTS.md#merging), W12).
- **Date:** 2026-11-30
- **Decisions affected:** [`02-architecture.md` → HealthKit](../plan/02-architecture.md#healthkit-iphone) (streams),
  [`03-domain-model.md` → Endurance](../plan/03-domain-model.md#endurance), [ADR-0004](0004-sync-protocol.md) (sync)

## Context

An activity has a few dozen summary fields, a list of laps, and its **streams**: the recorded samples as parallel
columns (time, position, altitude, distance, heart rate, speed, cadence, power). The domain package (task 1.2) already
fixes their shape, `ActivityStream` in [`packages/domain`](../../packages/domain/src/activity/stream.ts): SI units,
`time` in seconds since the start and strictly increasing, every column as long as `time`, `null` for a missing
sample, an absent column for a missing sensor. Samples are resampled to 1 Hz on import, or kept per sample for
low-frequency data (02-architecture → HealthKit).

That is a lot of data per activity: a three-hour ride at 1 Hz has 10,800 samples in up to nine columns, about 100,000
numbers. The domain model left open where streams live ("compressed arrays, e.g. `bytea` with columnar delta encoding,
or Storage objects with a pointer") and asked for this ADR. It also asks for "a downsampled version for charts", and the
product scope wants the activity detail on the web to load in under a second (01-product-scope → Non-functional).

Constraints from earlier decisions:

- Supabase Pro includes an 8 GB database (06-deployment); Storage is billed separately and is several times cheaper
  per GB. Database backups contain no Storage objects (06-deployment → Backups).
- Every bucket is private and keeps a user's objects under `<user_id>/`. The account deletion (0.13b) deletes every
  object under that prefix in every bucket, and the data export (0.13c) includes every object under it in every bucket
  but `exports`. Objects are served only through API endpoints that authorise each request (02-architecture →
  Tenant isolation).
- Activities are synced entities (ADR-0004). A push carries at most 100 whole-entity payloads in one request.

## Decision

### Full streams: one gzip JSON object per activity in Storage

The full stream of an activity is one object in the private bucket **`activity-streams`** at
`<user_id>/<activity_id>/<revision>.json.gz`: the domain's `ActivityStream` as JSON, with a format marker,
gzip-compressed. Absent sensors are absent keys, present ones have one entry per `time` sample.

```json
{ "format": "enduva-stream-1", "time": [0, 1, 2], "heartRate": [92, null, 95], "lat": [52.5, 52.50001, null], "lng": [13.4, 13.40002, null] }
```

- **Storage, not the database.** Streams are by far the largest part of a user's data, read only when one activity is
  opened, and never queried inside. In Storage they don't count against the database size, don't slow down
  `pg_dump` and restores, and inherit export and account deletion from the bucket convention without new code paths.
  `bytea` in Postgres would have been transactional, but at a few hundred kilobytes per activity and thousands of
  activities per user it fills the 8 GB plan quickly. One row per sample was never an option (row counts).
- **JSON + gzip, not a binary delta codec.** gzip brings 1 Hz JSON columns down to roughly a fifth, and an export then
  contains a file the user can open with any tool (data portability). Swift and TypeScript both read it without a
  codec of our own. A columnar delta encoding would compress further; it can be added later as `enduva-stream-2`
  next to the first format if storage costs call for it.
- **The server writes the object, after validating it.** Clients upload a stream with `PUT
  /v1/activities/{id}/streams` (gzip body). The API decompresses it with an output limit, validates it, re-serialises
  the validated columns and stores that. What is stored is therefore always well-formed and in the current format.
- **Downloads go through the API** (`GET /v1/activities/{id}/streams`): authorised per request, streamed from
  Storage with `Content-Encoding: gzip` and `Cache-Control: no-store`, never a signed URL.

### Replacing a stream: revisions

A retry or a re-import (a late-arriving route, 1.3a) replaces an activity's stream. Storage and Postgres can't commit
together, so **the database row decides which object is current**, and an object is never overwritten:

1. The API reads and validates the whole upload (with a size limit and a timeout) **before** it opens a database
   transaction, so a slow client never holds a pooled connection.
2. In one transaction, bounded by `transaction_timeout` = **5 minutes**, it checks consent and the live activity, derives the preview, route and splits (bounded CPU
   work, limits above), then takes a per-activity advisory lock
   (`pg_advisory_xact_lock`), so concurrent uploads of the same activity run one after the other, the first upload
   included. It reads the current `revision`, uploads the new object under a **new random revision**, and upserts
   the row with that revision and the derived data.
3. It doesn't remove the previous revision's object; the stream sweep does, later (below).

Readers only ever follow the row's revision, so the full stream and the derived data always come from the same upload.
A download reads the current revision and opens its object. If a replacement committed and the sweep removed that
revision in between, the object is missing: the download reads the current revision again and opens that one, once.
It answers `404` only if the activity has no stream (any more).

**Stream sweep.** A worker job (hourly, with the sync purge) lists the bucket and removes every object that is older
than the grace period of **1 hour** and isn't the revision a stream row names: superseded revisions, objects of
uploads whose transaction failed, and objects left behind by a purge (below). A tombstone keeps its row, so its current
object stays until the purge.

**Invariant:** the grace period is far longer than an upload transaction can run (its `transaction_timeout`, 5
minutes, from before the object is written until the row that names it commits or the transaction is aborted). So
when the sweep finds an object old enough and no row naming it, no row ever will. The margin of 55 minutes also covers
clock differences between Storage and the worker. Any change to either value keeps the grace period at least ten
times the timeout.

### Limits

| What | Limit | Why |
| --- | --- | --- |
| Upload body (gzip) | 8 MiB | A 24 h activity at 1 Hz with every column is about 4 MiB compressed |
| Decompressed JSON | 32 MiB | Refuses a zip bomb before it is parsed |
| Samples per stream | 100,000 | 27 h at 1 Hz: ultra events, with room |
| Columns | `time`, `lat`, `lng`, `altitude`, `distance`, `heartRate`, `speed`, `cadence`, `power` | The domain's `ActivityStream`; unknown keys are refused |
| Values | finite numbers or `null`; `time` ≥ 0 and strictly increasing; `distance` ≥ 0 and non-decreasing over its present samples (cumulative); `lat` −90…90 and `lng` −180…180, present together; `heartRate` 0…300, `speed`, `cadence`, `power` ≥ 0 | Plausibility, not physiology |
| Derived splits | at most 300 (300 km), and only while samples × splits ≤ 10,000,000 | Splitting scans the samples per split; this keeps it to a few tens of milliseconds on the request path |
| Sync push body | 1 MiB (JSON) | One activity with the most laps is about 150 KiB; clients batch by size as well as count |
| Laps per activity | 1,000 | A 25 km swim in a 25 m pool |

A larger or invalid upload is refused (`413 payload_too_large`, `400 bad_request`). An activity beyond the split bound
gets no splits on upload; the worker computes them from the full stream when it needs them (1.12b).

### Derived data in the database: `app.activity_streams`

What the activity list and detail need fast lives in one row per activity in `app.activity_streams`, written in the
same request as the object:

- `sample_count`, `duration_s` (the last `time`) and `channels` (which columns are present).
- **`preview`**: the chart series, per channel downsampled with LTTB (`lttb` in packages/domain) to at most **500
  points**, each with its own time axis: `{ "heartRate": { "time": [...], "values": [...] }, ... }`. LTTB per
  channel keeps each chart's peaks; a shared index set would have to favour one channel. About 30 KB for a full
  activity, served with the detail in one request.
- **`route_polyline`**: the encoded polyline (precision 5, `encodePolyline`) of the route's valid positions, thinned
  to at most **2,500 points** by keeping evenly spaced fixes plus the last one. Enough for a map of the whole route;
  the full track stays in the object.
- **`splits`**: 1 km splits (`splitsByDistance`) for sports with a distance stream and not in the pool, as the detail
  shows them, within the bound above.
- **`revision`**: the key of the current object (above).

The activity's own summary fields (duration, distance, heart rate, energy …) come from the client (HealthKit totals,
1.3a) or the file import (1.4a), and the server never rewrites them from the stream: that would bump the synced row's
version and turn every queued edit on a device into a conflict. Where a summary value is missing, the API derives it
in the response (average speed from distance and time, pace per sport) with the domain functions.

### Laps: a column of the activity

Laps (`device_lap`, `auto_km`, `pool_length`) are a `jsonb` array on `app.activities`, not a table of their own. They
are always read and written with their activity, never queried on their own, and a synced entity is one row
(ADR-0004): as part of the activity's payload, a create, an edit and a delete of an activity with its laps are one
atomic mutation, and a separate lap entity would need its own deletes, conflicts and ordering against its parent. At
most 1,000 laps per activity (limits above), so the largest activity fits a push.

### The activity payload on the wire

- **Absent means null.** Every nullable field of `ActivityData` and of a lap may be left out, and an absent field is
  stored as `null`: the payload is the whole state (ADR-0004), so there is no "keep" to distinguish. The generated
  Swift client leaves out `nil` properties (#127), and its activities are accepted as they are. Pulls always send
  every field, `null` included.
- **Evolving the payload.** Unknown fields are refused, so the server learns a field before any client sends it. A
  field added later is optional; on an update, an **absent later-added** field keeps its stored value instead of
  clearing it, so an older client's queued edit doesn't wipe what a newer one wrote. The fields of this first
  version keep "absent means null".

### File import (task 1.4a)

A FIT, GPX or TCX file from another device (Garmin, Wahoo, COROS …) becomes an activity with its stream in the worker,
through the same code paths as a device's sync push and stream upload.

1. **Upload.** `POST /v1/activity-imports` (`timeZone`: the activity's IANA zone, as files carry an offset at most)
   checks the health-data consent, inserts an `app.activity_imports` row (`awaiting_upload`) and returns a Supabase
   **signed upload URL** for `activity-files/<user_id>/<import_id>` (single path, no overwrite, 2 hours). The client
   `PUT`s the raw file there; the private bucket's `file_size_limit` (16 MiB) refuses anything larger. At most 20
   unfinished imports per user (`429 rate_limited`).
2. **Submit.** `POST /v1/activity-imports/{id}/submit` checks the consent again and calls
   `app.submit_activity_import()`, which turns the row `awaiting_upload` → `queued` and inserts the pg-boss job
   `activity-import` (`{userId, importId}`) **in one statement**: exactly one job per import, and none without the
   committed transition. The API role has no access to `pgboss`; the function (owner postgres, SECURITY DEFINER) acts
   only on the caller's own `awaiting_upload` import, with the queue's retry and expiry settings, like pg-boss's own
   `send()`.
3. **Parse.** The worker re-checks consent (`withHealthDataConsent`), marks the import `parsing`, downloads the file
   and parses it in a **worker thread** with a heap limit and a 30 s deadline. The format is sniffed from the content
   (FIT header, XML root), never from a name. FIT goes through `fit-file-parser` with CRC checks, GPX and TCX through
   `txml`, which never expands entities; any DOCTYPE or ENTITY declaration is refused before parsing (no XML bombs,
   no XXE). Samples become the stream at most once per second; totals the file doesn't state are derived with
   packages/domain. Every failure is a code of the `ActivityImportError` contract, never parser text, so no file
   content reaches a log or a response.
4. **Create.** The activity is written through the sync push (`push()` with the import id as entity and mutation id,
   so a retried job finds its own earlier result) and its stream through the same validation, revision and derived
   data as `PUT …/streams`, in one worker transaction. **Dedup:** `source` (`fit`/`gpx`/`tcx`) plus `external_id`:
   the FIT device's `manufacturer:serial:time_created`, otherwise `sha256:<file hash>`. A file whose activity exists
   is `done` with `duplicate: true` and that activity's id; if that activity is a tombstone the import fails with
   `deleted_duplicate`.
5. **Status.** `GET /v1/activity-imports/{id}` returns `queued` / `parsing` / `done` (with `activityId`) / `failed`
   (with `error`), polled by the upload UI (1.4b).

**Withdrawal, deletion, abandoned uploads.** Withdrawing the health-data consent updates the consent row, which the
worker holds locked (`for share`) from the download to the activity write. So the withdrawal either waits for a running
import, which then ends `done` and its activity is stored data like any other (readable, exportable, deletable), or it
commits first and the job finds no consent and processes nothing. In the same transaction it cancels the user's
unfinished imports (`awaiting_upload`, `queued`, and `parsing` ones claimed but not started: `failed`,
`consent_required`), and their files are removed once it has committed (a rollback keeps both). Submitting needs the
consent, so a withdrawn user can't queue anything. A signed upload URL can't be revoked: a file that still arrives
through one after a withdrawal (or after an account deletion) belongs to a failed import, or to none, is never parsed,
and the worker's hourly cleanup removes it. With healthy hourly sweeps, a late file may remain for up to about
70 minutes, including the 10-minute object-age grace (`IMPORT_SWEEP_GRACE_MS`).
An import holds one of the 20 slots until its submit deadline: the URL's 2 hour lifetime plus 15 minutes for an upload
that finished just before it expired. A submit after the deadline fails the import with `upload_missing`, and the
cleanup fails imports still awaiting their file only 15 minutes after that, so the two never race over a file that
did arrive.

**Retention.** The original file stays in `activity-files` while its import is unfailed. An import that created an
activity keeps its row and file while the activity exists (tombstone included); once the tombstone is purged
(ADR-0004), the purge deletes the row and then the file. Imports without an activity of their own (failed, duplicates,
never uploaded) are deleted after 30 days. An hourly cleanup also fails imports that can no longer finish (still
awaiting their file 2 h 30 min after creation, past the submit deadline: `upload_missing`; queued or parsing with no live pg-boss job:
`internal_error`), and removes every file whose import is failed or gone: late uploads, files of failed imports and
anything a failed removal left. It waits 10 minutes only for clock differences: an import row always commits before
its upload URL is handed out. Export and account deletion cover rows and files through the bucket convention
(`activity_imports` is an exported table).

**Job boundary.** The job holds the consent lock from the download through the activity write, re-checks the import's
status under a row lock, and never rewrites a finished import. pg-boss stores what a handler throws in the job row, so
it only ever gets a fixed `ImportAttemptFailed`; the original error goes to the scrubbed log and error tracking.

### Streams are not part of the sync feed

The sync record of an activity carries its summary and laps, not its streams: a push of 100 activities must stay small,
and the device that recorded a stream already has it. The importing device uploads the stream after its push applied
(`PUT …/streams` needs a live activity), and other clients load it on demand. A stream upload doesn't change the
activity's version.

### REST representation

The detail (`GET /v1/activities/{id}`) carries the activity and its stream's derived data, so its strong ETag covers
both: the activity's version and the stream revision. `PATCH` returns the same representation and tag, and its
`If-Match` must name the current tag; a stream replaced since the client's read is a `412` like any other change.

### Consent, deletion, export

- **Consent:** activity data is health data (Art. 9 GDPR). Creating or editing an activity (sync push upsert or
  restore, `PATCH`) and uploading a stream need an active `health_data` consent, checked in the request transaction
  (0.13a); a push answers `rejected` with reason `consent_required`. Reading, exporting and **deleting** stay possible
  without consent, so a user who withdrew it can still see and remove their data.
- **Delete:** deleting an activity leaves a tombstone (ADR-0004); its stream row and object stay until the tombstone
  is purged, so a restore within the retention window brings the stream back. The sync purge takes the user's feed
  lock first, like every writer, and holds it while it selects the expired tombstones and deletes their rows (the
  stream row goes with them, `on delete cascade`); a restore takes the same lock, so it either comes before the purge
  (the row is live and isn't purged) or after it (`gone`). In the same transaction it reads the **exact object keys**
  (the current revision of each purged stream row). **Objects are removed only after that commit**, and only those
  keys: a tombstone is never restorable once its objects may be gone, and an activity created again with the same id
  keeps its own objects (revisions are unique per upload). Superseded revisions have no row and go with the sweep. If
  the removal fails, those objects have no row any more either and the sweep removes them; a lost cleanup costs
  storage, never data. A failing user doesn't stop the purge of the
  others.
- **Account deletion:** the profile cascade removes activities and stream rows, and the bucket convention removes the
  objects (0.13b), so nothing new is needed.
- **Export:** `activities` and `activity_streams` are exported tables, and the objects appear as
  `files/activity-streams/<activity_id>/<revision>.json.gz` in the export ZIP (0.13c).

## Consequences

- 1.3a (HealthKit import) and 1.4a (file import) write activities through the sync push (or `app.sync_begin()` first,
  in the worker) and streams through the stream endpoint or, in the worker, the same validation and storage code.
- 1.6/1.7 (detail) read the preview, polyline and splits from the detail response and need the full stream only for
  analysis. 1.11 and 1.12b compute from the full stream in the worker.
- The `activity-streams` bucket isn't in the nightly Storage backup (06-deployment): HealthKit streams can be imported
  again from the device and imported files keep their original in `activity-files`. If that changes, the bucket is
  added to the backup job.
- **Known gaps:** the stream sweep lists the whole bucket each run; when that grows too slow, superseded revisions get
  a table of their own to sweep from. Visibility (`private`/`link`) is added with share links (1.10).

## Cross-source duplicates (#733)

The endurance page automatically compares the account's live recordings across import sources, including older
imports. Manual entries and recordings without positive distance or with less than one minute of elapsed time are
excluded. Suggestions require the same sport (and a matching known subtype for other sports), starts within one
minute, elapsed times within 3% of the shorter duration (at most two minutes) and distances within 2% of the shorter
distance (at most 250 m). The API returns 25 pairs per page, using the later start and both IDs as a cursor. Route availability, channel count, sample count, laps
and populated summary metrics determine the recommendation, in that order. FIT breaks ties.

Both recordings count until the owner confirms a pair. The owner selects the recording to keep. Under the sync
writer lock the API checks both versions and stream revisions again, preserves the selected recording and its
stream, fills missing title, description, private notes and RPE, and transfers a single session completion.
A transferred automatic completion becomes manual if the retained recording falls outside the matching window.
Public links, conflicting descriptions, private notes, RPE or two linked sessions block merging. The other
recording follows normal deletion, including analysis removal, load refresh and a synced tombstone. Its samples
are never spliced into the retained stream. Existing source and external ID rules still apply to reimports.
