# ADR-0006: Training load on one comparable scale

- **Status:** Proposed (task 1.12a, issue [#49](https://github.com/soeenplop/enduva/issues/49)). Becomes Accepted when
  the PR merges under the normal merge rules ([`AGENTS.md` → Merging](../../AGENTS.md#merging), W12).
- **Date:** 2026-11-30
- **Decisions affected:** P9 ([`00-decisions.md`](../plan/00-decisions.md));
  [`03-domain-model.md` → Endurance](../plan/03-domain-model.md#endurance) (`activity_load`, `user_thresholds`,
  `daily_training_load`)

## Context

P9 asks for training load (CTL/ATL/TSB) across running, cycling, hiking, swimming and strength without power meters.
Load methods from the literature live on different scales: Banister's TRIMP is in arbitrary units that grow
exponentially with heart rate, Foster's session RPE is RPE × minutes (a 60-minute session at RPE 7 is 420), and only
the TSS family is anchored to a physiological reference. Summing them would make CTL depend on which sensor happened
to record a session. Every method therefore has to land on **one scale**: the TSS scale, where **one hour at
threshold is 100**. This ADR fixes the formulas, constants and edge cases that `packages/domain` implements
(`src/load/`), and how thresholds are estimated when the user has not entered them.

## Decision

### The common scale

Every method produces an **intensity factor** `IF` (1.0 = threshold) and a duration `h` in hours, and

```
load = 100 × h × IF²
```

so one hour at `IF = 1` is 100 regardless of method. The one exception is sTSS, which keeps the published cube
(below); it shares the anchor. Raw TRIMP or raw sRPE never enters `activity_load` or the aggregates.

### Methods (`activity_load.method`)

| Method | Input | Intensity factor | Duration |
| --- | --- | --- | --- |
| `hrtss` | Heart rate vs. LTHR and resting HR | `(HR − HRrest) / (LTHR − HRrest)` per sample, load summed per sample | Recorded time with HR |
| `rtss` | Pace vs. threshold pace | Normalised graded speed / threshold speed | Moving time |
| `stss` | Swim speed vs. critical swim speed (CSS) | `(distance / elapsed time) / CSS`, **load = 100 × h × IF³** | Elapsed time |
| `srpe_if` | Session RPE (CR10, 0-10) | `0.5 + RPE / 16` (RPE 0 → no load) | Session duration |

**hrTSS.** Heart rate is mapped to an intensity factor through the heart-rate reserve: `%HRR` tracks `%VO2 reserve`
almost one to one (Swain & Leutholtz 1997), and pace and power are linear in VO2, so `HRR / HRR_at_LTHR` estimates
the same IF that pace or power would give. Squaring per sample and summing (`Σ Δt × IF²`) keeps the method on the
common curve. Normalised Banister TRIMP (TRIMP / TRIMP of one hour at LTHR × 100) was rejected: it shares the anchor
but its exponential weighting rates easy sessions about 10 % lower and hard ones higher than pace does for the same
effort, which breaks method independence. Each HR sample is held until the next one; spans longer than the recording
gap (30 s, `RECORDING_GAP_S`) count nothing, so auto-pauses and dropouts add no load. Standing still with a raised HR
inside a recording does count, because the body is still loaded. HR below rest gives `IF = 0`.

**rTSS** (TrainingPeaks' normalised graded pace). Over moving intervals only:

1. Grade per interval from altitude smoothed like the elevation metrics, divided by distance; intervals under 1 m
   have grade 0. Grades are clamped to ±45 %, the range of the measurements below.
2. Graded speed = speed × `C(grade) / C(0)`, with Minetti et al. (2002)'s energy cost of running
   `C(i) = 155.4i⁵ − 30.4i⁴ − 43.3i³ + 46.3i² + 19.5i + 3.6` J/(kg·m). Uphill counts more, moderate downhill less.
3. Resampled to 1 s of moving time, 30 s rolling mean, then the fourth-power mean (as normalised power), giving the
   normalised graded speed. Under 30 s of moving time the plain mean is used.
4. `IF = NGS / threshold speed`, `load = 100 × moving h × IF²`.

**sTSS** (TrainingPeaks). Normalised swim speed is total distance over total time including rests; the published
formula uses `IF³`, because drag makes the cost of swimming grow with roughly the cube of speed. One hour at CSS is
still 100.

**sRPE → IF.** Foster's session RPE (asked about 30 minutes after the session, CR10 scale) is mapped linearly onto
Coggan's intensity-factor bands: RPE 8 (between "very hard" and maximal: what a one-hour maximal effort feels like
afterwards) is `IF = 1.0`; RPE 5 ("hard") is 0.81, in the endurance band; RPE 2 is 0.63, recovery; RPE 10 is 1.13.
So one hour at RPE 8 is 100 and one hour at RPE 5 is 66, instead of 480 and 300 raw sRPE units. RPE must be in
`(0, 10]`; 0 means rest and gives no load.

### Choosing a method per session

Methods are tried in a fixed order per sport; the first that yields a **non-estimated** value wins, otherwise the
first estimate. The chosen method is stored with every value.

| Sport | Order |
| --- | --- |
| `run` | `rtss`, `hrtss`, `srpe_if` |
| `hike` | `hrtss`, `rtss`, `srpe_if` (walking pace understates steep climbs even after grading) |
| `ride` | `hrtss`, `srpe_if` (no power in scope; speed depends on terrain, wind and bike) |
| `swim_pool`, `swim_open_water` | `stss`, `hrtss`, `srpe_if` (wrist HR in water is sparse and unreliable) |
| `other` | `hrtss`, `srpe_if` (no pace method: padel, tennis, HIIT … have no meaningful pace) |
| `strength` | `srpe_if` |

### Other sports (`other`, issue #645)

HealthKit workouts that are not a run, ride, hike/walk, swim or strength session are imported as the activity sport
`other`, with the concrete HealthKit type as the subtype, a stable lowercase slug (`padel`, `tennis`, `hiit`,
`soccer`, `climbing` …; an unmapped type is `other`). HealthKit has no padel type, so a workout whose brand or source
app name contains "padel" is `padel` whatever its type. Their load is hrTSS from the heart rate (stream, else the
average as an estimate), then sRPE; pace methods never apply, and they have no personal records, pace or splits.
`traditionalStrengthTraining` and `functionalStrengthTraining` stay out: strength sessions are Enduva workouts with
their own `workout_load` (below), so nothing counts twice. Workouts an earlier app version skipped are imported once by
a versioned backfill on the device (`HealthKitImportState.workoutTypesVersion`), which rescans HealthKit for the added
types only and adopts an activity the server already has for the same HealthKit id. Their loads then reach
`daily_training_load` through the normal recompute request of each import.

### Strength sessions (`workout_load`, task 2.12)

Strength workouts (`workouts`, task 2.2) are not activities, so their load has its own table `workout_load`, with the
same `load_value`, `method` and `intensity_factor` columns as `activity_load`. The only method is `srpe_if`: the
workout's session RPE with **duration = `ended_at − started_at`** (elapsed, rests included, as Foster's sRPE uses
the whole session). A workout in progress or without an RPE has no load, like any session no method applies to. The
load is computed whenever the workout is written (sync push, REST delete), and the recompute job refreshes a row whose
`workout_version` is behind. It uses no thresholds or stream, so a threshold change leaves it alone. The daily series
sums activity and workout loads on the workout's local start day (sport `strength`), and the stored method labels
each session. Set-level RPE/RIR and heart rate are not used (yet).

Workouts logged before this task get their loads from a one-off marker per user (`workout_load_backfill`), not from a
`training_load_recompute` request: migrations run before the new images, so the old worker would drain such a request
without knowing workout loads. Only the strength-aware job reads the marker; it computes every missing or stale
workout load, including ones the old API wrote during the deploy, and rewrites the series from the user's first workout
or earliest stored workout load on (so a workout the old API moved later leaves its old day), even when all loads are
current, since the old worker may have drained a request of the new API and written a series without strength
sessions. Without health-data consent it reads no health data and turns the marker into a
recompute request from the start, worked after a new grant. A workout the old API saved after the worker had already
worked that user's marker is caught by a later migration (`…_workout_load_catch_up`, #396), which re-inserts the
marker for every user with a missing or stale workout load.

### Estimates (`activity_load.is_estimate`)

A value is an estimate when any input it used is:

- an **auto-estimated threshold** (see below), as opposed to one set by the user;
- the **default resting HR** of 60 bpm, used when no resting HR is known;
- a **summary instead of a stream**: rTSS from average speed without grade, or hrTSS from average HR. The latter
  underestimates (the mean of squares is at least the square of the mean) and is used only when the stream has no HR
  sample at all; a stream whose samples are all split by recording gaps scores 0, so the gaps are never counted
  through the average.

A method whose threshold is missing entirely (no LTHR for hrTSS, no threshold pace for rTSS, no CSS for sTSS, no RPE
for sRPE) yields **no value**, and the next method is tried. If none applies, the session has no load. It is not
counted as zero; the UI shows it as "no load" so the user can add an RPE.

### Edge cases

- **Pauses:** pace methods use moving time only (moving-time rules of task 1.2). hrTSS skips recording gaps. sTSS
  deliberately keeps wall rests, as published.
- **Spikes:** IF is clamped to 1.5 per sample (hrTSS) and per session (rTSS, sTSS). Nobody holds 150 % of threshold
  for more than a few seconds, so anything above is a sensor or GPS glitch.
- **Very short sessions** get the formula's value; there is no minimum. HR lags at the start, so hrTSS of a 5-minute
  session is low, which is acceptable at that size.
- **Very long sessions** are not capped. A 10-hour hike at IF 0.6 is 360, which is the intended behaviour of the
  scale (an ultra is a large load).

### CTL, ATL, TSB

Per day (local date of the session start), `load` is the sum of all session loads. With
`λ = 1 − e^(−1/τ)`:

```
CTL_d = CTL_{d−1} + λ_42 × (load_d − CTL_{d−1})     (fitness, τ = 42 days)
ATL_d = ATL_{d−1} + λ_7  × (load_d − ATL_{d−1})     (fatigue, τ = 7 days)
TSB_d = CTL_{d−1} − ATL_{d−1}                        (form going into day d)
```

The exponential form is Banister's impulse-response decay and what GoldenCheetah uses; TrainingPeaks' `1/τ` gives a factor
about 1 % higher for CTL and 7 % higher for ATL. TSB uses the previous day's values (as TrainingPeaks and GoldenCheetah do), so a hard session lowers form
from the next day. A day without sessions has load 0. Series start at 0 on the day of the first session unless seeded.
Breakdowns by method and sport, plus the share that is estimated, are plain sums over a date range.

Sync push, stream uploads (`PUT /v1/activities/:id/streams`) and the recompute worker, including the workout
backfill, lock the user's `sync_state` row before taking consent locks or locking any activity, workout, derived load
or recompute queue row. Sync push and uploads use `app.sync_begin()` ([ADR-0004](0004-sync-protocol.md)). The worker
locks the existing row without advancing the sequence and uses `app.sync_begin()` to initialize the feed if a
threshold change queued work before the first synced write. The lock lasts through commit, so a sync edit cannot hold
a session row while the worker holds its derived load or the user's queue row, a push editing several activities
cannot hold the queue row while waiting for an activity an upload holds `for share`, and concurrent recompute workers
for the same user serialize on it (including workout backfills, which re-check their marker under the lock) so an
older worker cannot overwrite `daily_training_load` with a calculation from before a newer worker's commit. An upload
therefore waits for a running recompute of the same user, including its Storage reads, and vice versa.

`refreshActivityLoad` still binds stream bytes to the `activity_streams.revision` read before fetching from Storage
and checks that expected revision at write time, as a guard for any writer outside that order: it never stamps an
earlier revision's calculation as a newer revision, and the worker then re-checks whether the row is still stale.
When a live activity's `activity_streams` row points to a missing Storage object (confirmed against the database after
the miss), the worker emits a diagnostic warning (counts only in logs), leaves the stale load row untouched, refreshes
the remaining sessions and series, and keeps the user's recompute request queued from the earliest affected day at the
back of the queue so restoring or replacing the stream repairs the series on a later run. Unchanged days of the series
are not rewritten, so such a request causes no write churn while it waits.

### Threshold auto-estimation (`user_thresholds.source = auto`)

User values always win; auto values are labelled as estimates.

| Threshold | Estimate | Fallback |
| --- | --- | --- |
| HRmax | Highest 5-s rolling mean HR of the given sessions (values outside 100-230 bpm ignored) | Tanaka: `208 − 0.7 × age` |
| HRrest | Median of HealthKit resting-HR samples (caller passes the last 30 days) | Default 60 bpm (only inside hrTSS) |
| LTHR | 95 % of the best 20-minute mean HR of a run or ride (Friel), if that effort reached 80 % of the reference HRmax (below) | `0.89 ×` reference HRmax; no estimate without a reference |
| Threshold pace | Best 20, 30 and 60-minute mean graded speeds of runs (moving time), each scaled to one hour with Riegel's exponent 1.06 (`v₆₀ = v_t × (t / 3600)^(0.06/1.06)`); the highest wins | None |
| CSS | `(d₂ − d₁) / (t₂ − t₁)` from a 200 m and 400 m test swim (Wakayoshi) | None |

Best efforts from training underestimate thresholds unless the athlete went hard, which overstates load. The LTHR gate
therefore uses a **reference HRmax the same sessions cannot lower**: the user's HRmax if set, otherwise the higher of
the observed and the age-predicted HRmax. An easy-only history then fails the gate and falls back to 89 % of the
reference instead of producing a very low LTHR. Without a user HRmax and without an age (no birth date) there is no
reference and no LTHR estimate; hrTSS is skipped until the user enters an LTHR, HRmax or birth date. Best windows are
time-weighted over continuous recording and consider windows that start or end at any sample. Re-estimation and
validity dates are task 1.12b.

## Consequences

- Loads from different sensors are comparable, so CTL does not jump when a user switches from a chest strap to pace,
  and strength sessions add load in the same units as runs (task 2.12).
- The sRPE mapping and the HR-reserve IF are our own calibrations onto the TSS scale, not published TSS variants.
  The mixed fixture week in the tests checks that one hour at threshold gives about 100 via every method.
- Everything is pure functions in `packages/domain`; storing values, recomputing on threshold changes and late
  imports, and the API are task 1.12b.

## Sources

- Coggan & Allen, *Training and Racing with a Power Meter* (TSS, IF, normalised power, CTL/ATL/TSB, IF bands).
- TrainingPeaks help: "Running Training Stress Score (rTSS)", "Swim Training Stress Score (sTSS)", "Heart rate TSS
  (hrTSS)".
- Banister (1991), "Modeling elite athletic performance" (impulse-response model, TRIMP).
- Swain & Leutholtz (1997), *Med Sci Sports Exerc* 29:410-414 (%HRR vs. %VO2R).
- Minetti et al. (2002), *J Appl Physiol* 93:1039-1046 (energy cost of running on slopes).
- Foster et al. (2001), *J Strength Cond Res* 15:109-115 (session RPE).
- Riegel (1981), "Athletic records and human endurance", *American Scientist* 69:285-290.
- Tanaka, Monahan & Seals (2001), *J Am Coll Cardiol* 37:153-156 (age-predicted HRmax).
- Friel, *The Triathlete's Training Bible* (LTHR field test).
- Wakayoshi et al. (1992), *Int J Sports Med* 13:367-371 (critical swimming speed).
- GoldenCheetah PMC implementation (exponential decay, previous-day stress balance).
