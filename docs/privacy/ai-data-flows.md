# AI data flows

What each AI feature sends to the AI provider (OpenAI, T17), and when. Every call passes the egress gate
(`apps/api/src/ai/egress.ts`): the account is active and the user has an active `health_data` consent **and** the
feature's AI consent, re-checked right before the call. Calls ask OpenAI not to store them (`store: false`). Each
call the AI runner sends is recorded as one row in `app.ai_usage` (feature, prompt version, model, token counts; no
content), also when it fails (invalid output, a provider error or a timeout), so a retried run counts as two calls
towards the daily quota. A retry is sent only while the quota has room for it: synchronous requests (routine and
plan generation) re-check it and answer `ai_quota_exceeded`; worker jobs count their own queued slot once and, without
room, end as `failed` without the retry.

The daily quota is `AI_DAILY_QUOTA`, unless an admin set another one for the user. While an admin has the **AI kill
switch** on, the gate refuses every call, as without consent: nothing is sent, requests answer `ai_unavailable` and
queued jobs are dropped ([ADR-0012](../adr/0012-admin-area-and-ai-kill-switch.md)).

## Admin access

The admin area (task 5.3) shows the operator, per account: the user ID, creation and approximate last activity, role,
language, a pending deletion or suspension, the active consent purposes, AI call and token counts, the quota and the
entitlement. It shows no health data, no other profile field and no email (an exact email can be used to search; it is
looked up at Auth and not returned). Admin changes (quota, entitlement, feature flags) are recorded in an audit log
with the admin's ID; an entry loses the target's ID when that account is deleted.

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

- **Consent:** `health_data` + `ai_coach`, checked (rows locked) in the egress transaction before the worker reads
  any of the workout's data. The workout must still be live and finished and the request still pending in that
  transaction. Nutrition, medication and the weight goal additionally need `ai_nutrition`, checked in the same
  transaction.
- **When:** in the worker, when a workout that started in the last 3 days is first pushed finished, or when the user
  asks for it (`POST /v1/workouts/{id}/analysis/regenerate`), within the daily AI quota. Only finished workouts.
- **Sent:** the user's language and these blocks (`apps/api/src/ai/context`), as numbers, fixed-list values and
  library exercise names only:
  - **Workout:** duration, working sets, volume, session RPE, load, average and maximum heart rate, energy, the
    median time between completed sets within each exercise, and working sets and volume per primary muscle group.
    If exercises are omitted, the block includes their count and the sets, volume, rest and muscle totals cover
    the listed exercises. Per exercise (at most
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

## Overall analysis (#520)

- **Consent:** `health_data` + `ai_coach`, checked (rows locked) in the egress transaction **before any of the user's
  data is read**, and held until the call. The nutrition, active-energy and medication blocks additionally need
  `ai_nutrition`; without it they are left out and the analysis runs without them. That consent is checked (and its
  row locked) in the same transaction, so a withdrawal waits for a call in flight and no later call includes them.
- **When:** in the worker, only when the user asks for it (`POST /v1/ai/overall-analyses`), within the daily AI quota.
  The worker claims the pending version with a row lock held through the provider call and status update.
- **Sent:** the user's language and these blocks, built by the shared context builders (`apps/api/src/ai/context`),
  as numbers and fixed-list values only, counted back from the user's local today:
  - **Training load:** as for the post-activity analysis (CTL, ATL, TSB today and 7 and 28 days before; VO2max now
    and 8 weeks earlier; thresholds), plus the CTL ramp rate over 7 days, monotony and strain of the last 7 days, and
    the load of endurance sessions vs strength workouts over the last 7 and 28 days.
  - **Endurance:** per sport (up to 6), sessions, distance, moving time, load and metres per heartbeat of the last 4
    weeks and the 4 before; the share of the last 4 weeks' moving time by intensity factor (easy, moderate, hard,
    unknown); all sports' volume per week for 8 weeks; personal best times over standard distances per sport (with
    days ago).
  - **Strength:** finished workouts of the last 4 weeks and the 4 before; working sets and volume per primary muscle
    group (the exercise library's fixed list) in both windows; the best estimated 1RM in both windows of up to 6
    global library exercises with at least one eligible set (1–12 reps with weight), by their library key.
  - **Body:** mean weight per week for 8 weeks, the latest weight (days ago), the latest body fat and the earliest in
    those weeks, and, only with `ai_nutrition`, the nutrition goal's direction and pace (kg per week).
  - **Nutrition (only with `ai_nutrition`):** as for the post-activity analysis, for the logged days of the last 14.
  - **Active energy (only with `ai_nutrition`):** the mean measured daily active energy (Apple Health, #496) over the
    last 7 and 28 days, with the number of measured days.
  - **Medication (only with `ai_nutrition`), a new category of data sent to the AI provider:** up to 5 medication
    periods (#488) active in the last 90 days: the substance from the fixed list (`semaglutide`, `tirzepatide`,
    `liraglutide`, `dulaglutide`, or `other`; a custom substance's name is **never** sent), dose and unit, frequency,
    days since the start and the end, and the effect on the energy target the user configured (none, fixed kcal or
    percent). Sent as context only; the prompt forbids any comment on the medication, its dose or whether to take it,
    and any medical advice.
- **Size:** the serialized context is capped at 24,000 characters. Above it, whole blocks are dropped in a fixed
  order: personal records, weekly volume, active energy, medication, body, nutrition, strength, endurance, load
  balance, training load.
- **Not sent:** titles, descriptions, notes and exercise names (custom exercises not at all); start times, time zones,
  routes and locations; devices, sources and external IDs; food names, meals, meal times and the diary's free text;
  a custom medication's name; measurement times; sleep, resting heart rate and HRV (not imported yet); and any account
  or profile data.
- **Stored:** every generation is a new version in `app.overall_analyses`: the output (assessment, risks, focus,
  training and nutrition recommendations), the input window (the first and last day of the eight-week trend window, though medication periods
  reach back 90 days and personal records are all-time, and the blocks sent and dropped, no values), the prompt version, model and language. Kept until the account is deleted, like the activity analyses;
  removed with the account and included in the data export. A failed version is removed when the user asks for a new
  one.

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

## Plan generation (task 4.2)

- **Consent:** `health_data` + `ai_coach`.
- **When:** only when the user asks for it (`POST /v1/ai/plan-generations`), within the daily AI quota and at most
  10 requests per minute per client IP. The call runs synchronously in the request, through the same gate; an invalid
  plan is generated once more if the quota still has room (two calls, each counted).
- **Sent:** the user's language, their choices (focus, endurance sports, experience level, number of weeks, training
  days per week, weekly hours), the weekday the plan starts on, the validation rules, and their goal in their own
  words if they gave one (at most 300 characters).
- **Not sent:** the start date, activity or workout history, existing plans or routines, body data and any account or
  profile data.
- **Stored:** a valid plan is saved as a training plan (source `ai`, with the goal, prompt version and model) with its
  planned sessions; it is the user's to change or delete, removed with the account and included in the data export.
  An invalid plan is never saved.

## Plan adaptation (task 4.5)

- **Consent:** `health_data` + `ai_coach`. Without `ai_coach` (or with the quota used up) the week is adapted by the
  rules alone and nothing is sent.
- **When:** once per plan week, when the rules ease the upcoming week (missed or partly done week, high RPE, high
  fatigue): queued by the worker's weekly run or the user's request (`POST /v1/plans/{id}/adaptations`). The call runs
  in the worker through the egress gate; a rewrite outside the rules' bounds is generated once more if the quota still
  has room (two calls, each counted).
- **Sent:** the user's language, the reason codes, the bounds (volume share, zone cap), the past week's completion
  share and average RPE, the form (TSB) only from a trustworthy load series, and the week's open sessions: their day
  of the week (1–7), kind, sport, title and targets (duration, distance, zone), with the rule-based suggestion.
- **Not sent:** dates, the plan's name and goal, session notes, structured workouts, activity or workout history, body
  data and any account or profile data.
- **Stored:** the eased targets on the sessions, and with the plan week's adaptation the reasons, bounds, the
  explanation, prompt version and model and each changed session's targets before and after. If a session changed
  while the model answered, the answer is discarded and the rules' adaptation is stored instead (the call stays
  counted). Removed with the plan,
  the account or the health-data purge, and included in the data export.

## Coach chat (task 4.6, #86)

- **Consent:** `health_data` + `ai_coach` for training and body data. Nutrition data additionally needs `ai_nutrition`:
  the diary, foods, recipes, dishes and nutrition targets (their tools are not offered without it, and the model is told
  so) and, in the overview, the nutrition, active-energy and medication blocks and the weight goal, and the energy of
  an activity or workout (left out without it).
- **When:** only when the user sends a message (`POST /v1/ai/coach/messages`), within the daily AI quota (each model
  call of a turn counts) and at most 10 messages per minute per client IP. Synchronous, through the same gate, which
  holds the consents until the turn ends.
- **Sent:** the user's language and local date, the message (at most 2,000 characters), the last 20 messages of the
  thread (with a one-line note per change the coach made; without `ai_nutrition`, the messages of turns that ran with
  it are left out, as they may hold diary data), and what the tools return. The model is told to look up what is
  relevant before it advises, so a question about the user's training, recovery or nutrition usually sends data from
  several of these areas, also ones the message doesn't name (#629). The data, by tool
  (`apps/api/src/ai/coach`), with days as dates and the database ids of the objects:
  - **Overview:** the blocks of the overall analysis above, with the same size cap and the same parts under
    `ai_nutrition`, also medication periods (a custom substance only as `other`).
  - **Endurance activities:** at most 30 per list: date, **title**, sport and known sub-type, duration, moving time,
    distance, pace or speed, elevation gain, average heart rate, energy, RPE, load. One activity: the session block of
    the post-activity analysis (laps, splits, swim sets, zones, drift, best efforts) with its title and date, and up to
    5 comparable sessions.
  - **Strength workouts (finished ones):** at most 30 per list: date, **title**, duration, working sets, volume, muscle
    groups, RPE, load, routine id. One workout: the workout and progression blocks of the strength workout analysis with
    its title and date, and the **names of custom exercises** too. One exercise: its name, up to 20 workouts (date, best
    estimated 1RM, top weight, volume, most reps), the all-time records, and up to 8 other exercises that match the name.
    To change a workout: its title, date, RPE and every set, also warm-ups.
  - **Routines:** at most 50: **name**, number of exercises and sets. One routine: its exercises' names, rest and target
    sets.
  - **Exercise search:** the names of library and **custom exercises** that match what the user or the coach named, and
    in how many workouts the user did them.
  - **Changes to workouts and routines (#86 phase 2):** the user's words in the message, and a short summary of the
    written workout or routine. They need no `ai_nutrition`.
  - **Changes to plans, planned sessions and activities (#86 phase 3):** the user's words in the message, and a short
    summary of what was written. They need no `ai_nutrition`. The coach may write a short instruction as the note of a
    new session; it isn't sent back later.
  - **Training plans:** at most 10 plans (**name, the goal in the user's own words**, focus, status, first and last day)
    and 50 planned sessions of a range of days (date, kind, sport, **title**, targets, status, the routine and what
    completed it).
  - **Nutrition (only with `ai_nutrition`):** per day, for at most 31 days: energy, protein, carbohydrate and fat logged,
    the target and what is left, number of meals and entries, and which data the target lacks; up to 50 diary entries of
    a day (food names, amounts, macros); catalog and custom food matches (name, **brand**, data source and its food id); recipes and dishes with their ingredients, and
    up to 50 portions of a dish.
- **Size:** every list is capped by number and at about 12,000 characters (the overview at 24,000) and says when it was
  cut. A change the coach made returns a short summary to the model, not the card (#622). At most 16 tool calls per turn.
- **Not sent:** notes and descriptions of activities, workouts, exercises, routines and planned sessions; routes,
  locations and start coordinates; start times and time zones; devices, sources and external IDs of activities,
  workouts and body data; a custom
  medication's name; routine folders; sharing state; and any account or profile data. Titles and names are the user's own
  words: they are sent so the coach can name what the user means, whatever the user wrote in them.
- **Stored:** `app.coach_messages` (the thread, with the prompt version, model and the names of the tools called) and
  `app.coach_changes` (each change's card and the rows' state before it, for undo). Deleted with the history, the
  account, or for messages before a health-data consent withdrawal; included in the data export.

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
- **Sent, refinement:** the user's language, the description, the first estimate's dishes (names, shares eaten, the
  ingredients' names and grams, also for a client that gets each dish as one item) and the other items' names and
  grams, and the clarifying questions with the user's answers (at most 200 characters each). Not the
  photo.
- **Not sent:** the diary, the day or time of the meal, body data and any account or profile data.
- **Order of checks:** the worker claims the call (each is sent at most once), then checks the account and both
  consents **before reading the photo**; without them the photo is deleted unread. The gate checks again right before
  the call.
- **Photo retention:** the photo is uploaded to the private `meal-photos` bucket through a short-lived (5-minute)
  HMAC-signed API upload link (`PUT /v1/ai/nutrition/recognitions/{id}/photo`) that verifies the session, account,
  both consents and `awaiting_upload` state within the 20-minute submission deadline before storing once without
  overwriting; it is sent once and deleted right after the first call, whatever its outcome. The worker's hourly sweep
  deletes any recognition photo whose recognition is no longer awaiting a photo or its first call (including after
  completion, after the submission deadline or after account deletion), any label photo of a deleted/deleting account,
  and any other meal photo older than 3 hours (a label photo never read). A photo a queued first call still needs is
  kept until that call, even past 3 hours (e.g. a worker outage). Photos are not backed up.
- **Stored:** `app.ai_recognitions`: the description, the estimated items, dishes (#612) and questions, the first
  estimate's dishes and items as the refinement gets them, the answers, the refined items and dishes, the prompt
  version, model and language. Each item also holds its catalog candidates (task 3.8b), found on the server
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

## Dish title suggestions (#675)

- **Consent:** `health_data` + `ai_nutrition`.
- **When:** in the API, synchronously, when the user combines logged foods into a dish on the web or iPhone
  (`POST /v1/ai/nutrition/dish-titles`), within the daily AI quota. The quota, the account and both consents are
  checked right before the call. Without them, with AI switched off, or when the call fails, the server answers with a
  plain title from the first food names and sends nothing; the iPhone does the same offline.
- **Sent:** the user's language and the names of the combined foods (at most 50), on the fast model.
- **Not sent:** anything else: no amounts, nutrients, dates, other diary, body, account or profile data.
- **Stored:** nothing but the usage record. The title only pre-fills the name field; the user edits and saves the dish.

## Progression suggestions (task 2.11)

No AI: `GET /v1/routines/{id}/progression` applies double progression (packages/domain) to the last finished workout
of each routine exercise. Nothing leaves the server.
