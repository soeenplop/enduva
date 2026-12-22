# ADR-0011: Coach chat tools, cards and undo

- **Status:** Proposed (task 4.6, issue [#86](https://github.com/soeenplop/enduva/issues/86)). Becomes Accepted when
  the PR merges under the normal merge rules ([`AGENTS.md` → Merging](../../AGENTS.md#merging), W12).
- **Date:** 2026-12-13; read tools of every area added 2026-12-14 (issue [#629](https://github.com/soeenplop/enduva/issues/629)); strength write tools
  added 2026-12-14 (#86 phase 2); plan, session and activity write tools added 2026-12-14 (#86 phase 3)
- **Decisions affected:** P18 ([`00-decisions.md`](../plan/00-decisions.md));
  [`02-architecture.md` → AI architecture](../plan/02-architecture.md) (coach: read-only tools);
  [`03-domain-model.md` → Plans & coach](../plan/03-domain-model.md#plans--coach) (`coach_conversations`,
  `coach_messages`)

## Context

The plan gave the chat coach read-only tools. The owner decided on 2026-12-13 (relayed in #86) that the coach also
**changes** data through tools, starting with nutrition (diary entries, recipes, dishes, dish portions), then strength
and endurance. Changes apply at once, with no confirm step; each shows up in the chat as a card with an overview, an
undo action and a link to the object. Undo must revert exactly the coach's change and stay safe when the object was
edited since. There is one chat for everything.

## Decision

### One thread, synchronous turns

- One thread per user (`app.coach_messages`), as the design shows ("Verlauf löschen"), not a list of conversations.
  `DELETE /v1/ai/coach/messages` deletes it; what the coach wrote to the diary stays. It needs no consent and waits for
  a running turn (it takes the quota lock the turn holds), so no reply built from the deleted history follows.
- `POST /v1/ai/coach/messages` runs a **turn** synchronously, like the routine generation: the model's tool loop (at
  most 6 calls, the last one may only answer) in one egress transaction of the request's user. It takes the quota lock,
  re-checks quota, account and consents, holds the consents until the turn ends and reads the last 20 messages under
  them. The web client requests SSE with a POST and an authenticated server function. JSON clients retain the
  synchronous response. Model calls can take two minutes. The stream sends a heartbeat every ten seconds and
  exposes only draft text and generic tool activity until the transaction commits. Each step replaces its
  predecessor's draft. The committed reply is authoritative for history and undo. On disconnect, abort generation
  and drain any active tool before rollback. An incomplete provider response also rolls back the turn. The web
  client reads history with `X-Coach-Recover: 1` to wait on the same quota lock until commit or rollback finishes.
  Both account checks precede SSE headers so session denials keep their HTTP 401 status. Never replay a write automatically.
- Each message records whether its turn ran with `ai_nutrition` (`nutrition`). Without that consent, the history sent
  to the model leaves those turns out: their text and cards may quote diary data.
- Every model call of the turn is one `app.ai_usage` row; a turn uses at most the calls the user has left.
- A **savepoint** holds everything the turn saves: both messages, the tools' writes and their changes. A turn that
  fails rolls all of it back and keeps only the usage. Each tool call runs in a nested savepoint, so a refused call
  (bad input, not found, more than is left of a dish) leaves no trace and the model gets the error to correct itself.
  Any other tool error stays on the server: the model gets only `tool_failed`, the loop stops before the next model
  call and the turn fails. At most 16 tool calls per turn; later ones are refused.
- The history holds texts and a line per change, not tool results. The prompt tells the model to look numbers and ids up
  again when a follow-up needs them, which also keeps them current.
- Tool results (titles and the names of foods, recipes, exercises and plans) are data: the prompt tells the model to change something only
  because the user asked for it.
- Tools run in the turn's transaction as the request's user, so row-level security scopes every read and write to them
  (cross-tenant test in `apps/api/test/coach-chat.e2e.test.ts`). A tool that names another account's id finds nothing.
- Writes take the user's sync lock (`app.sync_begin()`) like every synced writer and hold it until the turn ends.
  A device's sync push waits for the rest of the turn (seconds); accepted for simplicity.

### Tool registry

A tool (`apps/api/src/ai/coach/tool.ts`) has a name, a description, a Zod input, the AI consent its data needs besides
`ai_coach` (nutrition tools: `ai_nutrition`; without it they aren't offered) and a `run` function. Reads return data
to the model, writes a short summary of what they changed. Writes go through the same helpers and checks as the REST endpoints and report a **change**: a card and
the rows they touched. A later phase adds its tools to `COACH_TOOLS` and its card kind; nothing else changes.

### Read access (#629)

The owner wanted the coach to know the user before it gives advice, so the read tools of all areas come before the write
tools of the strength and endurance phases.

- Few tools with a list and a detail per area: overview (the overall analysis's context with its legend), activities,
  workouts, exercise progress (found by name in German or English, the user's own training decides between matches),
  routines, planned sessions, nutrition days (target, logged, left). They reuse the context builders and the REST reads.
- Training and body data need only the chat's own consents. The overview is offered to everyone; its nutrition, active
  energy, medication and weight-goal parts are left out of a turn that runs without `ai_nutrition`.
- Titles, plan goals and the names of routines and custom exercises are sent, unlike in the analyses: the user refers to
  things by them. Notes, places, routes, start times, devices and sources are not
  ([`ai-data-flows.md`](../privacy/ai-data-flows.md#coach-chat-task-46-86)).
- Days are the local day of the activity or workout, as in the training load and plan completion.
- Every list is bounded by number and size and carries `truncated` (`results.ts`, #622), so one large day or plan can't
  inflate the next request. A write returns a summary to the model; the user's card stays complete. The ingredients of a
  recipe or dish aren't cut further (the contract allows 50): the model edits them by index and would lose the rest.
- The prompt (since `coach-chat@2`) asks for independent lookups in one step, so the 6 model calls of a turn still fit looking
  up, looking closer, writing and answering: more calls would cost daily quota and the 120 seconds they share.

### Strength writes (#86 phase 2)

- `log_workout`, `update_workout`, `delete_workout`, `create_routine`, `update_routine`, `delete_routine`, and
  `find_exercises` to get the ids they take: the library and the user's own exercises by German or English name, with
  the matching of `get_exercise_progress`. If none has all words of a name, close ones come back marked as such; the
  model asks or takes one and says so. It can't create exercises.
- They write the same synced entities with the same checks and follow-ups as a device's push: versions, training load,
  plan completion and the queued analysis. Personal records are derived on read. Only finished workouts can be read or
  changed, never a running one.
- A changed list of exercises is given complete, with the `revision` it was read at, keeping exercises and sets by their
  index. One that is neither kept nor named for removal refuses the call, so a list written anew can't silently drop
  what the model doesn't see. `get_workout` with `forUpdate` and `get_routine` return the indexes. Kept ones keep what the model
  doesn't see: notes, superset groups, completion times. A list too long to send complete can't be edited in the chat.
- What the user didn't say is estimated and reported to the model as `assumed`: a workout earlier than today starts at
  18:00, one today has just ended, and it takes 3 minutes per set (10 to 180). Logged workouts look like ones logged on
  the web (source `web`, not saved to Apple Health). Moving a workout moves its sets' completion times with it.
- They need only the chat's own consents. A change belongs to its message, so a strength card made in a turn **with**
  `ai_nutrition` leaves the model's history together with that turn once the consent is withdrawn: simpler than telling
  a turn's parts apart, and the workout itself can still be looked up. The health-data purge deletes the cards and
  their undo data with the messages, as for nutrition.
- The prompt (`coach-chat@3`) says: look at recent workouts, exercise progress and the existing routines before building a
  routine or suggesting weights, and answer a change in one sentence, since the card shows it.

### Plan, session and activity writes (#86 phase 3)

- Plans: `create_training_plan`, `update_training_plan` (also archives), `delete_training_plan` and
  `change_planned_sessions`, which adds, changes, moves, skips and removes sessions of one plan in a single call and
  links or unlinks the activity or workout that completed one. Activities: `log_activity`, `update_activity`,
  `delete_activity`. All need only the chat's own consents.
- The writes of plans and sessions are the endpoints' own (`apps/api/src/plans/write.ts`, shared by the controllers, the
  plan generation and the coach), so the same rules hold, e.g. for a completed session. A new plan must also pass the
  rules a generated one does (`planViolations`: a rest day a week, session length, weekly increase); the model gets what
  is wrong and corrects it. The plan records the coach's prompt and model like a generated one (source `ai`).
- The model gives a plan by week with `repeat` for equal weeks, so a long plan fits one answer; the server fills the
  remaining days with rest. A rest day that gets training is removed with the same change.
- The model never sees the notes of a plan's sessions or of an activity, and no tool changes existing ones. It may write
  a short instruction as the note of a **new** session.
- A recorded activity (device, file) keeps its measurements: only title, sport and RPE can be changed. One entered by
  hand or logged in the chat also its day, time, distance, elevation and heart rate. What the user didn't say is
  reported as `assumed`, like for workouts.
- The prompt is `coach-chat@4`: look at the plan, recent training and load before planning, and prefer skipping to
  removing a session.

### Cards

A card is built when the change is made and stored with it (`app.coach_changes.card`), so the thread shows the object
as the change left it. `CoachCard` has open-string `kind` and `action` (ADR-0008) and one optional payload per kind
(`meal`, `recipe`, `dish`, `workout`, `routine`, `plan`, `sessions`, `activity`). Response objects are open, so a shipped app ignores a new
payload key and skips a card whose kind it doesn't know. Links are built by the client from the payload (the diary day
of a meal, the id of a recipe, dish, workout or routine; the iPhone app has no page for one routine and opens the
strength screen that lists them). Strength cards group equal sets in a row (3 × 8 · 80 kg) and hold no energy.
A `sessions` card lists the sessions a change touched by day, with where they were moved from and whether they were
added, changed or removed. A `plan` card lists the sessions of a plan with at most 14 and else a count per week. Both
open the plan calendar.

### Undo

Each change stores, per touched row, its payload and `version` before (null if the change created it) and its
`version` after.
`POST /v1/ai/coach/changes/{id}/undo`:

1. takes the sync lock and the health-data consent, the order every synced writer takes (ADR-0006);
2. locks every row and refuses with `409 coach_change_conflict` if any is no longer at the recorded version (edited
   by the user, a device or a later coach change; purged) — **all or nothing**;
3. restores each row (a created one is tombstoned, a changed or deleted one gets its payload back), last write first;
   the restore is a normal synced write, so devices pull it;
4. refuses with `409 coach_change_conflict` if a restored portion would eat more of its dish than there is (the rest
   was logged since);
5. moves on the recorded version of the older open changes that ended at the state this undo restored, so they can be
   undone next;
6. marks the change undone. Undoing again returns the card unchanged.

**Rule: changes undo in reverse order.** A change undoes while its rows are as it left them. After a newer coach change
to the same row, undo the newer one first; then the older one undoes too. Any other edit in between (by the user, a
device, or a newer change that wasn't undone) refuses the older undo, and the chat says it was changed since. Logged
portions keep their snapshots when their dish is undone, like when the user deletes a dish.

**A workout is one change over several rows** (workout, exercises, sets), so the same steps restore all of it or
nothing. Two additions:

- The undo is also refused if it would leave a live exercise or set under a deleted workout or exercise, e.g. when the
  user added a set to a workout the coach had logged.
- Load and analysis follow the restored workout. A plan session whose completion the change set or removed is one of its
  rows (see below), so the undo puts exactly that link back, and is refused if the user changed the session since. It
  is also refused if what the coach logged completes another session by now.

**Plans and planned sessions aren't synced**, so they have no `version` and a delete leaves no tombstone. Instead:

- A change records each row as it was and a **fingerprint** (a hash of the row without its database times) of the row it
  left. The undo needs every row to still have that fingerprint, or to still be gone. A created or deleted plan is one
  row together with its sessions, so any edit of one of them since refuses the undo.
- A deleted plan or session is inserted again under its old id, with its notes, status and completion, so links to it
  keep working. A restored row has its old fingerprint again, so older changes undo next without step 5.
- The undo is also refused if a session's plan is gone, or if the activity or workout that had completed it is
  deleted or completes another one by now. Load, analysis and plan completion follow a restored activity as they do a workout.

## Consequences

- New tables `app.coach_messages` and `app.coach_changes` (RLS, column grants, data export, account cascade); a change's
  `created_at` is the statement clock, so the cards of one turn keep their order; the
  health-data purge deletes the thread written before a withdrawal, since it quotes diary data.
- New endpoints only; no existing response changes. Clients decode cards leniently by kind.
- The strength phase needed no migration: a change's rows and card are JSON, and its entities are listed in
  `changes.ts`. The endurance phase added its tools,
  card kinds and entities the same way and a migration of grants only: the API may insert plans and sessions with their
  id, status and completion, which the undo of a deletion needs.
