# AI data flows

What each AI feature sends to the AI provider (OpenAI, T17), and when. Every call passes the egress gate
(`apps/api/src/ai/egress.ts`): the account is active and the user has an active `health_data` consent **and** the
feature's AI consent, re-checked right before the call. Calls ask OpenAI not to store them (`store: false`). Each
successful run of the AI runner is recorded as one row in `app.ai_usage` (feature, prompt version, model, token
counts; no content); when a retry succeeds, the row holds the tokens of both attempts. A run that fails (invalid
output twice, or a provider error) may leave no row.

## Post-activity analysis (task 1.9, #518, #520)

- **Consent:** `health_data` + `ai_coach`, checked (rows locked) before the worker reads any of the activity's data or
  its stream, and again right before the call. The nutrition and medication blocks and the weight goal additionally
  need `ai_nutrition`; without it they are left out and the analysis runs without them. That consent is checked (and its row locked) in the egress
  transaction, together with the gate, so a withdrawal waits for a call in flight and no later call includes the block.
- **When:** in the worker, for a new activity that started in the last 3 days (after ingest), or when the user asks
  for it (`POST /v1/activities/{id}/analysis/regenerate`), within the daily AI quota.
- **Sent:** the user's language (`de`/`en`, as the instruction's language) and these blocks, built by the shared
  context builders (`apps/api/src/ai/context`), as numbers and fixed-list values only:
  - **Session:** sport and sub-type (known variants only, e.g. `trail` or `indoor`; any other client-chosen value is
    left out), duration, moving time, distance, elevation gain, average and maximum heart rate, average speed, average
    cadence, energy, RPE, the training load and its method; up to 30 each of device laps and kilometre splits
    (duration, distance, average heart rate, average speed) as separate lists; pool lengths grouped into up to 30 swim
    sets (lengths, distance, duration, pace per 100 m over the lengths with a distance, average heart rate, rest after); the heart-rate zone shares and
    boundaries, and the first vs second half's average heart rate and speed, computed on the server from the full
    stream (the stream itself is not sent); the session's best times over standard distances.
  - **Same-sport history before the session:** volume per week for 8 weeks (sessions, distance, moving time, load,
    metres per heartbeat); up to 5 sessions of the last 180 days within ±20 % of the distance (days ago, distance,
    moving time, average speed and heart rate, elevation gain, load); personal best times over standard distances
    (with days ago).
  - **Training load:** CTL, ATL and TSB on the session's day and 7 and 28 days before; the latest VO2max and the one
    8 weeks earlier; the thresholds in force (max and resting heart rate, LTHR, threshold speed, CSS, and which are
    estimated).
  - **Strength:** up to 10 finished strength workouts of the 14 days before (hours before the session, duration,
    working sets, volume in kg, up to 5 primary muscle groups from the exercise library's fixed list with their set
    counts, RPE, load).
  - **Nutrition (only with `ai_nutrition`):** for each logged day of the 7 up to the session's day: how many meal
    slots (breakfast, lunch, dinner, snack) and entries were logged, total energy, protein (grams and per kg body
    weight) and carbohydrates, each with the day's target if the user has one; and, if an active medication period
    changed the energy target, only that fact.
  - **Medication (only with `ai_nutrition`, #520): a new category of data sent to the AI provider.** Up to 5
    medication periods (#488) active at some point in the 90 days up to the session's day: the substance from the
    fixed list (`semaglutide`, `tirzepatide`, `liraglutide`, `dulaglutide`, or just `other`), dose and unit, daily or
    weekly, days since its start and since its end, and the kcal effect the user configured (none, kcal per day, or
    percent). Sent as context only: the prompt tells the model never to comment on the medication, its dose or effect
    setting, and never to suggest changing them.
  - **Body (#520):** the mean weight of each week with a weigh-in over the last 8 weeks, the latest weight and body fat
    with days ago, and the earliest body fat of those weeks; with `ai_nutrition` also the nutrition goal's direction
    (lose, maintain, gain) and pace in kg per week.
- **Size:** the serialized context is capped at 16,000 characters. Above it, whole blocks are dropped in a fixed
  order: personal records, body, medication, nutrition, weekly history, strength, training load, comparable sessions. The session block
  always stays.
- **Not sent:** title, description, private notes, start time and time zone, device, source and external IDs, the
  route, location and the full stream; workout titles, notes and exercise names; food names, meals, meal times and
  the diary's free text; the name of an `other` medication, medication dates, and the times and sources of body
  measurements; sleep, resting heart rate and HRV samples (not
  imported yet); and any account or profile data.
- **Stored:** the text in `app.activity_analyses` with the prompt version, model and language. It is removed with its
  activity and the account, and included in the data export.

## Strength workout analysis (#520)

- **Consent:** as the post-activity analysis: `health_data` + `ai_coach`, checked (rows locked) before the worker
  reads any of the workout's data, and again right before the call. Nutrition, medication and the weight goal
  additionally need `ai_nutrition`, checked in the egress transaction.
- **When:** in the worker, when a workout that started in the last 3 days is first pushed finished, or when the user
  asks for it (`POST /v1/workouts/{id}/analysis/regenerate`), within the daily AI quota. Only finished workouts.
- **Sent:** the user's language and these blocks (`apps/api/src/ai/context`), as numbers, fixed-list values and
  library exercise names only:
  - **Workout:** duration, working sets, volume, session RPE, load, average and maximum heart rate, energy, the
    median time between completed sets, and working sets and volume per primary muscle group. Per exercise (at most
    15, in workout order): the library name in the user's language (`null` for a custom exercise), equipment and
    primary muscle groups from the library's fixed lists, superset group, warm-up count, up to 8 working sets (weight,
    reps, duration, RPE, reps in reserve, drop/failure), volume, top weight, estimated 1RM, median time between its
    sets, and which records (max weight, estimated 1RM, best set volume, max reps) it beat against all earlier
    workouts, or that it is the first time.
  - **Progression:** the latest 3 earlier workouts with each exercise (days ago, working sets, top weight, estimated
    1RM, volume).
  - **Strength overview:** the block of the overall analysis: working sets and volume per primary muscle group in the
    4 weeks before the workout and the 4 weeks before those, and the best estimated 1RM per window of the most trained
    library exercises (by library key).
  - **Recent endurance:** up to 10 activities of the 7 days before (hours before, sport, duration, distance, average
    heart rate, load).
  - **Training load, other strength workouts, nutrition (only with `ai_nutrition`), medication (only with
    `ai_nutrition`, the new category described above) and body:** the same blocks as the post-activity analysis, on
    the workout's day.
- **Size:** capped at 16,000 characters. Above it, whole blocks are dropped in a fixed order: body, medication,
  nutrition, other strength workouts, training load, recent endurance, strength overview, progression. The workout block
  always stays.
- **Not sent:** the workout's title and notes, exercise notes, custom exercise names, start time and time zone,
  source, routine, HealthKit IDs, and everything listed as not sent for the post-activity analysis.
- **Stored:** the text in `app.workout_analyses` with the prompt version, model and language. It is removed with its
  workout and the account, and included in the data export.

## Routine generation (task 2.11)

- **Consent:** `health_data` + `ai_coach`.
- **When:** only when the user asks for it (`POST /v1/ai/routine-generations`), within the daily AI quota and at most
  10 requests per minute per client IP. The call runs synchronously in the request, through the same gate.
- **Sent:** the user's language and their choices from fixed lists (goal, training days per week, experience level),
  the volume limits of that level, and the keys of the global library exercises they can do with the chosen equipment
  (grouped by primary muscle). The equipment itself only narrows the list.
- **Not sent:** free text of any kind, custom exercises, existing routines, workout history, body data and any account
  or profile data.
- **Stored:** nothing. The program is returned as unsaved routine drafts; the user saves the ones they keep.

## Food recognition (task 3.8a)

- **Consent:** `health_data` + `ai_nutrition`.
- **When:** in the worker, when the user asks for it (`POST /v1/ai/nutrition/recognitions`, and once more with their
  answers to the clarifying questions, `…/{id}/answers`), within the daily AI quota.
- **Sent, first call:** the user's language, the meal photo (if one was uploaded: JPEG, PNG or WebP, at most 8 MiB) and
  the user's description of the meal (if given, at most 500 characters). The photo's metadata is stripped on the server
  first (`apps/api/src/ai/nutrition/image-metadata.ts`): JPEG APP1–APP15 segments (EXIF, XMP, ICC) and comments anywhere
  in the file (between scans too) and any bytes after its end marker; a JFIF APP0 is cut to its bare header (no
  thumbnail), any other APP0 dropped. PNG keeps only an allowlist of chunks (`IHDR`, `PLTE`, `IDAT`, `IEND`, `tRNS`,
  `gAMA`, `cHRM`, `sRGB`, `sBIT`, `pHYs`), each only with its spec length and a palette that fits the colour type (else the file is refused): text, EXIF, time,
  ICC profile, animation and private chunks go. WebP drops its `EXIF`/`XMP ` chunks. So no GPS position, capture time
  or device is sent. A container the stripper can't walk from start to end, or without image data (no JPEG scan with
  entropy-coded data, no non-empty PNG `IDAT`), is refused (`invalid_photo`) and deleted, never sent. The EXIF orientation goes with it: a sideways photo reaches the model sideways. The image data itself is not
  re-encoded. The photo is sent once: invalid output of a call with a photo is not retried, it fails `output_invalid`.
- **Sent, refinement:** the user's language, the description, the first estimate's item names and grams, and the
  clarifying questions with the user's answers (at most 200 characters each). Not the photo.
- **Not sent:** the diary, the day or time of the meal, body data and any account or profile data.
- **Order of checks:** the worker claims the call (each is sent at most once), then checks the account and both
  consents **before reading the photo**; without them the photo is deleted unread. The gate checks again right before
  the call.
- **Photo retention:** the photo is uploaded to the private `meal-photos` bucket through a single-use signed URL, sent
  once and deleted right after the first call, whatever its outcome. The worker's hourly sweep deletes any meal photo
  older than 3 hours (an abandoned upload, a failed deletion). Photos are not backed up.
- **Stored:** `app.ai_recognitions`: the description, the estimated items and questions, the answers, the refined items,
  the prompt version, model and language. Each item also holds its catalog candidates (task 3.8b), found on the server
  in the catalog and the user's own custom foods; matching sends nothing to the model. Removed with the account and included in the data export (a photo still in
  the bucket, too).

## Nutrition label scans (#472)

- **Consent:** `health_data` + `ai_nutrition`.
- **When:** in the API, synchronously, when the user picks "From photo" on the custom-food form
  (`POST /v1/ai/nutrition/label-scans`, upload, `…/{id}/read`), within the daily AI quota. The quota, the account and
  both consents are checked before the photo is read and again right before the call.
- **Sent:** the user's language and the photo of the package's nutrition label (JPEG, PNG or WebP, at most 8 MiB),
  metadata stripped as for food recognition. Sent once: invalid output is not retried.
- **Not sent:** anything else: no diary, body, account or profile data.
- **Photo retention:** the photo goes to the private `meal-photos` bucket (`<user_id>/labels/<id>`) through a single-use signed URL and is deleted
  right after the read, whatever its outcome (also when a check refuses it, unread). The worker's hourly sweep deletes
  any meal photo older than 3 hours (a photo never read). Photos are not backed up.
- **Barcode:** on the web the barcode is decoded in the browser (`BarcodeDetector`, where available); its digits go
  only to the catalog lookup (`GET /v1/foods/off/{barcode}`), which fetches unknown products from Open Food Facts.
- **Stored:** nothing but the usage record. The values only pre-fill the form; the user saves the custom food.

## Progression suggestions (task 2.11)

No AI: `GET /v1/routines/{id}/progression` applies double progression (packages/domain) to the last finished workout
of each routine exercise. Nothing leaves the server.
