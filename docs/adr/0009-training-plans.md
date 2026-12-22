# ADR-0009: Training plans and completion matching

- **Status:** Proposed (task 4.1, issue [#81](https://github.com/soeenplop/enduva/issues/81)). Becomes Accepted when
  the PR merges under the normal merge rules ([`AGENTS.md` → Merging](../../AGENTS.md#merging), W12).
- **Date:** 2026-12-12
- **Decisions affected:** P18 ([`00-decisions.md`](../plan/00-decisions.md));
  [`03-domain-model.md` → Plans & coach](../plan/03-domain-model.md#plans--coach) (`training_plans`, `planned_sessions`)

## Context

Phase 4 builds on one plans model: plan generation (4.2) writes plans, the calendar (4.3) moves and skips sessions,
WorkoutKit (4.4) schedules structured endurance sessions on the Watch, and the weekly adaptation (4.5) compares planned
with completed sessions. Task 4.1 needs a session to become done when the user records it, whichever way the
activity or workout arrives: sync push (HealthKit, Watch, iPhone), FIT/GPX/TCX import (the worker, through the push
path), the REST edit and delete, and the Hevy sync (the worker).

## Decision

### Model

- `app.training_plans`: name, goal (free text), focus (`endurance`/`strength`/`hybrid`), status
  (`draft`/`active`/`completed`/`archived`; `draft` only for generated plans, see Generation), source (`manual`/`ai`), start and end date (inclusive, at most 366 days).
- `app.planned_sessions`: plan, local day, order within the day, kind (`endurance`/`strength`/`rest`), sport (the
  activity sport, endurance only), title, notes, `targets` (jsonb: duration, distance, heart-rate zone and an optional
  structured workout of warm-up, interval blocks and cool-down that maps 1:1 to WorkoutKit's `CustomWorkout`), routine
  id (strength; Hevy routines are imported as Enduva routines), status (`planned`/`done`/`skipped`/`moved`),
  `original_date` (the day before the first move), the completing activity or workout and `completion_source`
  (`auto`/`manual`).
- At most one completion per session and one session per activity or workout (unique partial indexes). Activities and
  workouts are referenced without a foreign key: they are soft-deleted and purged 90 days later, and the API unlinks the
  session on the delete already.
- `moved` means "moved and still to do". Moving an open session sets `original_date` once; moving it back to that day
  makes it `planned` again. `planned` and `moved` are the open statuses.

### Not synced

Plans are REST resources (`/v1/plans`, `/v1/planned-sessions`), last write wins, like `/v1/nutrition/*`. They are
written by the user and the server (generation, adaptation), rarely offline, and the calendar is a range query. If the
Watch needs today's plan offline, WorkoutKit (4.4) puts the scheduled workout there. Making them synced entities later
is possible: ids are UUIDs and every write already goes through few code paths.

### Completion matching

Matching runs in the transaction that writes the activity or workout, next to the training-load refresh
(`refreshCompletion` in `apps/api/src/plans/completion.ts`), so every writer gets it and no job is needed. The rules
are pure (`packages/domain/src/plan/matching.ts`):

- **When:** a **new** activity or workout (its first version, or a new Hevy workout) is matched. A deleted one
  reopens its session. An edit only re-checks an automatic link: if the activity no longer fits (other sport or day), the
  session reopens and the activity is matched again. Edits never link an unlinked activity, so a session the user
  unlinked isn't taken back by the next RPE change.
- **Candidates:** open, unlinked sessions of `active` plans; an activity matches endurance sessions of the same sport
  (pool and open-water swims count as one), a workout matches strength sessions; rest days never match. The session's
  day is the activity's local start day (its own time zone) or **one day before** it: a missed session done the next
  day still counts. Never a later day, so an extra session doesn't take the place of tomorrow's.
- **Ranking:** same day first, then the exact sport, then the session's routine (workouts), then the smallest relative
  deviation from the planned duration and distance, then the day's order.
- **Manual links** (`PUT /v1/planned-sessions/{id}/completion`) win: any sport and day, they move the activity's link
  from another session, and edits keep them. Confirming an automatic link makes it manual. `DELETE …/completion`
  reopens the session.
- **Isolation:** matching runs in its own savepoint. A failure (e.g. a stored session it can't read) is reported with
  safe fields only and rolled back alone; the sync mutation, import or Hevy batch that called it still commits. A session
  left linked to a deleted or gone activity or workout (a failed unlink) reads as reopened; reads take no locks and write
  nothing. The next session edit (PATCH, link, unlink) stores the reopening, under the feed lock.
- **Concurrency:** all writers of a user's activities and workouts hold the user's feed lock (`app.sync_begin()`) before
  any row lock, and matching locks the candidate sessions (`for update`). Manual link and unlink take the feed lock
  first too, then the activity or workout, then the session, so they never wait on a batched push in the other order.
  So do the session edit (before its orphan recovery) and the plan delete (its cascade locks all the plan's sessions).

### Access

Owner-only RLS on both tables for `enduva_api` and `enduva_worker`. The worker reads them for the data export and may
only update the completion columns and status, and a restrictive policy keeps it to linking and unlinking (a row it
writes is linked, or open without a link). Both tables are exported and
go with the account through the profile cascade. Plans need no consent: they hold no health data themselves.

### Generation (task 4.2)

`POST /v1/ai/plan-generations` writes `source = 'ai'` plans with their prompt (`ai_prompt`, `<id>@<version>`) and model
(`ai_model`); the database requires both exactly on `ai` plans. The model answers in weeks and days 1–7 of each week,
so the server derives every date from the start date and the plan covers whole weeks. Before saving, the converted
sessions must pass the session contract and `planViolations` (`packages/domain/src/plan/validation.ts`):

- every session within the plan's range, every training session with a duration of at most 5 hours;
- at most two training sessions a day, and no rest session next to training;
- in every full week: at least one rest day, at most the chosen training days, and at most the weekly hours plus 10 %;
- progression: no full week's planned time more than 10 % plus 30 minutes above the highest earlier week. Comparing
  with the highest earlier week (not the previous one) lets a plan return to its level after a recovery week but not
  jump past it.

Load is the planned training time: it is the one measure every generated session has, and the training-load model
(ADR-0006) needs thresholds the plan doesn't know. A failed check counts as invalid model output, so the runner
generates once more and then answers `ai_output_invalid`; nothing invalid is saved. Days without training get a
`rest` session, so the calendar shows rest days explicitly. Structured interval workouts and linking strength sessions
to the user's routines are left to later tasks (4.4 and follow-ups).

**Drafts (#695).** A generated plan is saved as a `draft` until the user accepts it (`POST /v1/plans/{id}/accept`,
→ `active`) or discards it (`DELETE /v1/plans/{id}`), so leaving the preview never leaves an unwanted active plan.
Every read of plans and sessions (`readPlans`, `readSessions`) leaves drafts out unless it asks for them, and with
them every edit that reads first; completion matching, the adaptation and its weekly queue use `active` plans only.
So no calendar, Today, weekly summary, Watch schedule, adaptation or coach tool sees a draft. `GET /v1/plans/draft`
serves the newest draft of the last 7 days; a new generation deletes the user's earlier drafts, stale or not.
At startup and hourly, even without an AI provider, the worker calls `app.purge_expired_plan_drafts()` (#703).
This worker-only SECURITY DEFINER function deletes up to 100 drafts created at least 7 days ago, oldest first.
It skips locked plans (including an acceptance in progress) until the next sweep. Sessions and adaptations cascade
with their plan. Only the count returns to the worker. Drafts appear in the user's data export and are removed
with the account. The coach's `create_plan`
writes `active` plans at once: the user asked for it in the chat, and its undo removes it.

### Adaptation (task 4.5)

Once a week the upcoming plan week is eased when the past week calls for it. **Rules decide, the model only words
it.** `adaptationDecision` (`packages/domain/src/plan/adaptation.ts`) reads the past plan week (the 7-day block before
the current one): the planned training time done (`done` sessions), the session RPEs of the activities and workouts in
it, and the load series (CTL/ATL/TSB, the TSS-equivalent aggregate of ADR-0006) at the week's start:

| Reason | Trigger | Volume kept | Zone cap |
| --- | --- | --- | --- |
| `missed_week` | under 25 % of the planned time done | 60 % | 2 |
| `low_completion` | under 60 % done | 80 % | none |
| `high_rpe` | average RPE ≥ 8 over at least two ratings | 85 % | 3 |
| `high_fatigue` | TSB below −max(20, 0.4 × CTL) | 80 % | 3 |

Several reasons combine to the smallest volume and the lowest cap (never below 50 %). A load series is
**low-confidence** when CTL is 0 or more than half of the 42-day window's load is estimated (estimated thresholds,
summary data) or more than half of its sessions have no load (e.g. no thresholds); it is then context only and never
triggers `high_fatigue`. Adaptation only eases: it never adds volume or intensity, and only the targets of open
sessions from today to the week's end change (duration, distance, zone; a structured workout keeps its steps with
fewer repeats and its heart-rate zones capped).

The rule-based result (`adaptSessions`) is always valid. With the `ai_coach` consent and quota left, the model gets the
reasons, the bounds and the sessions with that suggestion, rewrites the targets (e.g. keeps the long run and cuts the
intervals instead) and writes a two- or three-sentence explanation. Its rewrite must pass `withinAdaptationBounds` (no
session longer, farther or in a higher zone than planned, no zone above the cap, no target the plan doesn't set, every
target valid, the week at most its volume share plus 5 minutes); otherwise it is retried once and then the rule-based
result stands.

No lock is held during the model call. The job reads the past week and the open sessions, calls the model through the
egress gate in its own transaction (the call's usage commits there, even if the write fails), then locks the week's
sessions (`for update`), reads both again and writes in a short transaction. If anything it read has changed in between
(an edit, a move, a completion, a late sync), the rewrite is dropped and the rule-based adaptation of the current week
is written: deterministic, without a second call.

`app.plan_adaptations` holds one row per plan week, which is also the job queue: the worker queues the current week of
every active plan past its first week hourly (`app.queue_due_plan_adaptations()`, so each user's local week boundary is
caught), and `POST /v1/plans/{id}/adaptations` queues it on demand; both are idempotent per plan week. A scheduled row
is worked only 6 hours after it was queued (`ADAPTATION_GRACE_HOURS`), so a session done late on the past week's last
day can still sync before the week is judged; a requested one is worked at once, and so is a waiting scheduled one
the user asks for (it becomes `manual`). A row records
the reasons, the bounds, the explanation and each changed session's targets before and after, so the plan shows what
changed and why (`adaptation` in `GET /v1/plans/{id}`). Its reasons are derived from health data: it needs the
`health_data` consent (without it the run is `skipped` and the plan reads without it) and goes with the health-data
purge.

## Consequences

- 4.2 writes `source = 'ai'` plans through the same tables, with their prompt and model (see Generation). 4.4 adds the WorkoutKit schedule id. 4.5 reads planned vs. done sessions and `targets`.
- A restored activity (sync `restore`) isn't matched again; the user links it by hand. Accepted as rare.
- A workout matches when it is created, also while still in progress (the Watch creates it at the start).
