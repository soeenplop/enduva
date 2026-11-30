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
`<user_id>/<activity_id>.json.gz`: the domain's `ActivityStream` as JSON, with a format marker, gzip-compressed.

```json
{ "format": "enduva-stream-1", "time": [0, 1, 2], "heartRate": [92, null, 95], "lat": [], "lng": [] }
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
  The path depends only on user and activity, so a retry or a re-import (a late-arriving route, 1.3a) replaces the
  object instead of leaving another one behind.
- **Downloads go through the API** (`GET /v1/activities/{id}/streams/full`): authorised per request, streamed from
  Storage with `Content-Encoding: gzip` and `Cache-Control: no-store`, never a signed URL.

### Limits

| What | Limit | Why |
| --- | --- | --- |
| Upload body (gzip) | 8 MiB | A 24 h activity at 1 Hz with every column is about 4 MiB compressed |
| Decompressed JSON | 32 MiB | Refuses a zip bomb before it is parsed |
| Samples per stream | 100,000 | 27 h at 1 Hz: ultra events, with room |
| Columns | `time`, `lat`, `lng`, `altitude`, `distance`, `heartRate`, `speed`, `cadence`, `power` | The domain's `ActivityStream`; unknown keys are refused |
| Values | finite numbers or `null`; `time` ≥ 0 and strictly increasing; `lat` −90…90, `lng` −180…180, `heartRate` 0…300, `distance`, `speed`, `cadence`, `power` ≥ 0 | Plausibility, not physiology |

A larger or invalid upload is refused (`413 payload_too_large`, `400 bad_request`).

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
  shows them.

The activity's own summary fields (duration, distance, heart rate, energy …) come from the client (HealthKit totals,
1.3a) or the file import (1.4a), and the server never rewrites them from the stream: that would bump the synced row's
version and turn every queued edit on a device into a conflict. Where a summary value is missing, the API derives it
in the response (average speed from distance and time, pace per sport) with the domain functions.

### Laps: a column of the activity

Laps (`device_lap`, `auto_km`, `pool_length`) are a `jsonb` array on `app.activities`, not a table of their own. They
are always read and written with their activity, never queried on their own, and a synced entity is one row
(ADR-0004): as part of the activity's payload, a create, an edit and a delete of an activity with its laps are one
atomic mutation, and a separate lap entity would need its own deletes, conflicts and ordering against its parent. At
most 2,000 laps per activity (a 50 km pool swim in a 25 m pool).

### Streams are not part of the sync feed

The sync record of an activity carries its summary and laps, not its streams: a push of 100 activities must stay small,
and the device that recorded a stream already has it. The importing device uploads the stream after its push applied
(`PUT …/streams` needs a live activity), and other clients load it on demand. A stream upload doesn't change the
activity's version.

### Consent, deletion, export

- **Consent:** activity data is health data (Art. 9 GDPR). Creating or editing an activity (sync push upsert or
  restore, `PATCH`) and uploading a stream need an active `health_data` consent, checked in the request transaction
  (0.13a); a push answers `rejected` with reason `consent_required`. Reading, exporting and **deleting** stay possible
  without consent, so a user who withdrew it can still see and remove their data.
- **Delete:** deleting an activity leaves a tombstone (ADR-0004); its stream row and object stay until the tombstone
  is purged, so a restore within the retention window brings the stream back. The sync purge removes the objects of
  the tombstones it is about to purge **before** it deletes their rows; the stream row goes with the activity
  (`on delete cascade`). If the removal fails, the tombstones stay and the next purge run retries.
- **Account deletion:** the profile cascade removes activities and stream rows, and the bucket convention removes the
  objects (0.13b), so nothing new is needed.
- **Export:** `activities` and `activity_streams` are exported tables, and the objects appear as
  `files/activity-streams/<activity_id>.json.gz` in the export ZIP (0.13c).

## Consequences

- 1.3a (HealthKit import) and 1.4a (file import) write activities through the sync push (or `app.sync_begin()` first,
  in the worker) and streams through the stream endpoint or, in the worker, the same validation and storage code.
- 1.6/1.7 (detail) read the preview, polyline and splits from the detail response and need the full stream only for
  analysis. 1.11 and 1.12b compute from the full stream in the worker.
- The `activity-streams` bucket isn't in the nightly Storage backup (06-deployment): HealthKit streams can be imported
  again from the device and imported files keep their original in `activity-files`. If that changes, the bucket is
  added to the backup job.
- **Known gaps:** a stream object whose upload succeeded but whose request failed afterwards has no row; it is
  replaced by the next upload of that activity and removed with the activity's tombstone purge or the account, never
  served (the API serves only activities with a row). Visibility (`private`/`link`) is added with share links (1.10).
