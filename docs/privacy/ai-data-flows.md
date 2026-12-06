# AI data flows

What each AI feature sends to the AI provider (OpenAI, T17), and when. Every call passes the egress gate
(`apps/api/src/ai/egress.ts`): the account is active and the user has an active `health_data` consent **and** the
feature's AI consent, re-checked right before the call. Calls ask OpenAI not to store them (`store: false`). Each
successful run of the AI runner is recorded as one row in `app.ai_usage` (feature, prompt version, model, token
counts; no content); when a retry succeeds, the row holds the tokens of both attempts. A run that fails (invalid
output twice, or a provider error) may leave no row.

## Post-activity analysis (task 1.9)

- **Consent:** `health_data` + `ai_coach`.
- **When:** in the worker, for a new activity that started in the last 3 days (after ingest), or when the user asks
  for it (`POST /v1/activities/{id}/analysis/regenerate`), within the daily AI quota.
- **Sent:** the user's language (`de`/`en`, as the instruction's language) and the session's numbers: sport and
  sub-type (known variants only, e.g. `trail` or `indoor`; any other client-chosen value is left out), duration,
  moving time, distance, elevation gain, average and maximum heart rate, average speed, average
  cadence, energy, RPE, the training load and its method, and up to 30 laps or kilometre splits (duration, distance,
  average heart rate, average speed).
- **Not sent:** title, description, private notes, start time and time zone, device, source and external IDs, the
  route and the full stream, and any account or profile data.
- **Stored:** the text in `app.activity_analyses` with the prompt version, model and language. It is removed with its
  activity and the account, and included in the data export.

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

## Progression suggestions (task 2.11)

No AI: `GET /v1/routines/{id}/progression` applies double progression (packages/domain) to the last finished workout
of each routine exercise. Nothing leaves the server.
