# ADR-0006: Training load models, thresholds and CTL/ATL/TSB

- **Status:** Accepted (task 1.12a, issue [#49](https://github.com/soeenplop/enduva/issues/49); updated by task 2.12,
  issue [#645](https://github.com/soeenplop/enduva/issues/645), issue
  [#699](https://github.com/soeenplop/enduva/issues/699) and issue
  [#707](https://github.com/soeenplop/enduva/issues/707))
- **Date:** 2026-11-30 (updated 2026-12-19)
- **Decisions affected:** P9 ([`00-decisions.md`](../plan/00-decisions.md));
  [`03-domain-model.md` → Endurance](../plan/03-domain-model.md#endurance) (`activity_load`, `user_thresholds`,
  `daily_training_load`, `profiles.load_model`)

## Context

P9 asks for training load (CTL/ATL/TSB) across running, cycling, hiking, swimming and strength without power meters.
Load methods from the literature live on different scales: Banister's exponential TRIMP (`TRIMP^exp`) weights
heart-rate reserve exponentially per minute (what Apple-ecosystem tools such as HealthFit report), Foster's session RPE
is `RPE × minutes`, and the TSS family anchors one hour at threshold to 100. Whatever scale a user's chart uses, every
session of that user — heart rate, pace, swim speed or strength RPE — has to land on **that one chosen scale** so CTL
does not jump when a session is recorded without a heart-rate strap.

In [#699](https://github.com/soeenplop/enduva/issues/699) (owner decision, 2026-12-16), **Banister's `TRIMP^exp`
became the default load model** so fitness, fatigue and form align out of the box with HealthFit, while the
**TSS-equivalent scale stays selectable** in the user's profile settings on web and iOS. This ADR fixes the formulas,
constants, conversions, smoothing and edge cases that `packages/domain` implements (`src/load/`), how thresholds and
heart-rate zone boundaries are set or auto-estimated, and how switching models recomputes a user's history.

## Decision

### Load models (`profiles.load_model`)

Each user has a stored `load_model` (`trimp` by default, or `tss`), readable on `GET /v1/me` and changeable on web and
iOS via `PATCH /v1/me`:

1. **`trimp` (Banister `TRIMP^exp`, default):** sessions with heart rate are scored directly with Banister's
   sex-specific exponential TRIMP; sessions without heart rate (`srpe_if`, `rtss`, `stss`) convert their intensity
   factor and duration onto the `TRIMP^exp` scale so one hour at threshold (`IF = 1.0`) equals one hour of `TRIMP^exp`
   at lactate-threshold heart rate (~167–181 TRIMP).
2. **`tss` (TSS-equivalent):** every method produces an intensity factor `IF` (`1.0` = threshold) and a duration `h`
   in hours, with `load = 100 × h × IF²` (`100 × h × IF³` for `stss`), so one hour at `IF = 1.0` is 100 regardless of
   method.

Switching `load_model` (or `sex` or `birth_date`, which change `TRIMP^exp` coefficients or age-based threshold
fallbacks) queues a recompute from `-infinity`, refreshing all affected `activity_load` and `workout_load` rows and
rewriting `daily_training_load` from the user's first session on.

### Methods (`activity_load.method`)

| Method | Model(s) | Input | Formula / intensity factor | Duration |
| --- | --- | --- | --- | --- |
| `trimp` | `trimp` | Heart rate vs. HRmax and resting HR | `Σ Δt_min × HRr × a·e^(b·HRr)` with `HRr = clamp((HR − HRrest) / (HRmax − HRrest), 0, 1)` | Recorded time with HR |
| `hrtss` | `tss` | Heart rate vs. LTHR and resting HR | `IF = (HR − HRrest) / (LTHR − HRrest)` per sample, `100 × Σ Δt_h × IF²` | Recorded time with HR |
| `rtss` | `tss`, `trimp` (converted) | Pace vs. threshold pace | Normalised graded speed / threshold speed | Moving time |
| `stss` | `tss`, `trimp` (converted) | Swim speed vs. critical swim speed (CSS) | `(distance / elapsed time) / CSS`, **TSS = 100 × h × IF³** | Elapsed time |
| `srpe_if` | `tss`, `trimp` (converted) | Session RPE (CR10, 0-10) | `IF = 0.5 + RPE / 16` (RPE 0 → no load) | Session duration |

**`TRIMP^exp` (`trimp`).** Banister's exponential heart-rate impulse sums `Δt_min × HRr × a·e^(b·HRr)` over held HR
samples, skipping recording gaps longer than 30 s (`RECORDING_GAP_S`) just like `hrtss`. Coefficients follow Banister
(1991):

- `male`: `a = 0.64`, `b = 1.92`
- `female`: `a = 0.86`, `b = 1.67`
- `null` / unknown sex: arithmetic mean of both sets, `a = 0.75`, `b = 1.795` (`TRIMP_COEFFICIENTS_UNKNOWN`), which
  sits between the male and female curves (within ~3–4 % of either at threshold).

`TRIMP^exp` needs `HRmax` (`HRmax > HRrest`); without a known `HRrest` it uses `DEFAULT_RESTING_HR` (60 bpm) and marks
the load as an estimate. Both HR methods use the coverage rule under Estimates below. Its stored `intensity_factor` is the RMS heart-rate reserve divided by the reserve
at threshold `HRr_threshold = (LTHR − HRrest) / (HRmax − HRrest)` (falling back to `DEFAULT_HRR_AT_THRESHOLD = 0.85`
when LTHR or HRmax is unavailable), clamped to `1.5`, so `IF = 1.0` still means threshold effort.

**Converting non-HR methods onto `TRIMP^exp` (`toTrimpScale`).** Under `load_model = 'trimp'`, sessions scored by
`srpe_if`, `rtss` or `stss` map their intensity factor to the heart-rate reserve that `hrtss` would read as the same
intensity (`HRr = clamp(IF × HRr_threshold, 0, 1)`), held for the method's duration `h = load_tss / (100 × IF^k)`
(`k = 3` for `stss`, `2` otherwise):

```
load_trimp = 60 × h × HRr × a·e^(b·HRr)
```

One hour at threshold (`IF = 1.0`, e.g. RPE 8 or 1 h at CSS/threshold pace) therefore scores the same as one hour at
LTHR (`~167` male, `~176` unknown, `~181` female with the default `0.85` reserve). The stored `method` and
`is_estimate` flag stay those of the underlying method (`srpe_if`, `rtss`, `stss`) so the UI still names the actual
input.

**hrTSS.** Heart rate is mapped to an intensity factor through the heart-rate reserve: `%HRR` tracks `%VO2 reserve`
almost one to one (Swain & Leutholtz 1997), and pace and power are linear in VO2, so `HRR / HRR_at_LTHR` estimates
the same IF that pace or power would give. Squaring per sample and summing (`Σ Δt × IF²`) keeps the method on the
TSS curve. Each HR sample is held until the next one; spans longer than the recording gap (30 s, `RECORDING_GAP_S`)
are excluded from measured time. Missing active time may be estimated as described below. Standing still with a raised HR inside a recording does count,
because the body is still loaded. HR below rest gives `IF = 0`.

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
100 on the TSS scale.

**sRPE → IF.** Foster's session RPE (asked about 30 minutes after the session, CR10 scale) is mapped linearly onto
Coggan's intensity-factor bands: RPE 8 (between "very hard" and maximal: what a one-hour maximal effort feels like
afterwards) is `IF = 1.0`; RPE 5 ("hard") is 0.81, in the endurance band; RPE 2 is 0.63, recovery; RPE 10 is 1.13.
RPE must be in `(0, 10]`; 0 means rest and gives no load.

### Choosing a method per session

Methods are tried in a fixed order per sport; the first that yields a **non-estimated** value wins, otherwise the
first estimate. Under `trimp`, `trimp` takes `hrtss`'s slot and non-HR fallbacks are converted via `toTrimpScale`.
Since #699, **runs prefer heart rate over pace** (`trimp`/`hrtss` before `rtss`), because pace-based `rtss` misjudges
trails, wind, heat and steep terrain; `rtss` is the fallback when heart rate is missing.

| Sport | `trimp` order | `tss` order |
| --- | --- | --- |
| `run` | `trimp`, `rtss`, `srpe_if` | `hrtss`, `rtss`, `srpe_if` |
| `hike` | `trimp`, `rtss`, `srpe_if` | `hrtss`, `rtss`, `srpe_if` |
| `ride` | `trimp`, `srpe_if` | `hrtss`, `srpe_if` |
| `swim_pool`, `swim_open_water` | `stss`, `trimp`, `srpe_if` | `stss`, `hrtss`, `srpe_if` |
| `other` | `trimp`, `srpe_if` | `hrtss`, `srpe_if` |
| `strength` | `srpe_if` | `srpe_if` |

### Other sports (`other`, issue #645)

HealthKit workouts that are not a run, ride, hike/walk, swim or strength session are imported as the activity sport
`other`, with the concrete HealthKit type as the subtype, a stable lowercase slug (`padel`, `tennis`, `hiit`,
`soccer`, `climbing` …; an unmapped type is `other`). HealthKit has no padel type, so a workout whose brand or source
app name contains "padel" is `padel` whatever its type. Their load comes from heart rate (`trimp` or `hrtss`: stream,
else the average as an estimate), then sRPE; pace methods never apply, and they have no personal records, pace or
splits. `traditionalStrengthTraining` and `functionalStrengthTraining` stay out: strength sessions are Enduva workouts
with their own `workout_load` (below), so nothing counts twice. Workouts an earlier app version skipped are imported
once by a versioned backfill on the device (`HealthKitImportState.workoutTypesVersion`), which rescans HealthKit for
the added types only and adopts an activity the server already has for the same HealthKit id. Their loads then reach
`daily_training_load` through the normal recompute request of each import.

### Strength sessions (`workout_load`, task 2.12)

Strength workouts (`workouts`, task 2.2) are not activities, so their load has its own table `workout_load`, with
`load_value`, `method`, `intensity_factor` and `load_model`. The method is `srpe_if` with **duration = `ended_at −
started_at`** (elapsed, rests included, as Foster's sRPE uses the whole session), converted via `toTrimpScale` (using
the profile's `sex` and `DEFAULT_HRR_AT_THRESHOLD`) when `load_model = 'trimp'`. A workout in progress or without an
RPE has no load. The load is computed whenever the workout is written, and the recompute job refreshes any row whose
`workout_version` or `load_model` is behind (or on a full `-infinity` rebuild when `sex` changes under `trimp`).

Workouts logged before task 2.12 got their loads from `workout_load_backfill`. Likewise, when #699 changed the default
model, run method priority and EWMA smoothing, migration `20261216090926_trimp_load_model` inserted a one-off marker per
profile into `app.training_load_rebuild` and bumped `LOAD_RULES_VERSION` in `activity_load.thresholds_version`. Only
the updated recompute job reads `training_load_rebuild` (preventing an older worker from draining it during a rolling
deploy), refreshes every stale activity and workout load, rewrites `daily_training_load` from the start and deletes the
marker idempotently. `GET /v1/training-load` reports `pending: true` while either `training_load_recompute` or
`training_load_rebuild` holds a row for the user.

### Estimates (`activity_load.is_estimate`) and per-activity transparency

A value is an estimate when any input it used is:

- an **auto-estimated threshold** (see below), as opposed to one set by the user;
- the **default resting HR** of 60 bpm, used when no resting HR is known;
- a **summary used in whole or in part**: rTSS from average speed without grade, or `trimp`/`hrtss` from average HR.
  With explicit moving time (#710), preserve each measured interval. When the uncovered moving time exceeds 30 s
  (the recording gap), score only the deficit at the average HR. Ignore smaller deficits from sampling at the edges
  unless there are no measured intervals. Never top up to elapsed time when moving time is known. When moving time
  is unknown, use the average over elapsed time only without samples or when most intervals exceed 30 s (#707).
  HealthKit series are expanded on import. The estimate changes neither the stream nor the time in HR zones.
  Rules version 4 queues a one-time rebuild of historical loads and the daily series. Workers declare their
  version in each rebuild transaction (`enduva.load_rules_version`), so an older worker cannot consume these
  markers during deployment.

A method whose required threshold is missing entirely (no HRmax for `trimp`, no LTHR for `hrtss`, no threshold pace for
`rtss`, no CSS for `stss`, no RPE for `srpe_if`) yields **no value**, and the next method is tried. If none applies,
the session has no load (shown as unscored so the user can add an RPE).

`GET /v1/activities/:id` (and `PATCH /v1/activities/:id`) exposes `trainingLoad` (`model`, `value`, `method`,
`intensityFactor`, `isEstimate`, and `thresholds`: each threshold key, value and `isEstimate` flag that went into the
method, including the 60 bpm resting-HR fallback when used), so web and iOS show the exact method, unit and threshold
basis on every activity detail screen (#699).

### Edge cases

- **Pauses:** pace methods use moving time only (moving-time rules of task 1.2). `trimp` and `hrtss` skip recording
  gaps. `stss` deliberately keeps wall rests, as published.
- **Spikes:** `HRr` in `trimp` is clamped to `[0, 1]` per sample; `IF` is clamped to `1.5` per sample (`hrtss`) and per
  session (`trimp`, `rtss`, `stss`).
- **Very short / very long sessions:** get the formula's value without artificial minimums or caps.

### CTL, ATL, TSB and model-scaled bands

Per day (local date of the session start), `load` is the sum of all session loads. The span-based moving averages
use `λ = 2 / (N + 1)` (#714). This matches the observed rest-day decay in HealthFit. It replaces the former
`1/N` weights on both scales. Rebuild historical series from the start without rounding intermediate days.

```
CTL_d = CTL_{d−1} + (load_d − CTL_{d−1}) × 2/43      (fitness, 42-day span)
ATL_d = ATL_{d−1} + (load_d − ATL_{d−1}) × 2/8       (fatigue, 7-day span)
TSB_d = CTL_{d−1} − ATL_{d−1}                        (morning form going into day d)
```

TSB uses the previous day's values, so a hard session lowers form starting the next morning. A day without sessions has
load 0. Series start at 0 on the day of the first session unless seeded.

Because `TRIMP^exp` numbers are roughly `1.75×` larger than TSS (`LOAD_MODEL_SCALE = { tss: 1, trimp: 1.75 }`),
absolute TSB thresholds scale with the active model (`formBands(model)`):

| Consumer / Band | `tss` (`× 1.0`) | `trimp` (`× 1.75`) |
| --- | --- | --- |
| Form state: **Fresh** | `TSB > +5` | `TSB > +8.75` |
| Form state: **Balanced** | `−10 ≤ TSB ≤ +5` | `−17.5 ≤ TSB ≤ +8.75` |
| Form state: **Fatigued** | `TSB < −10` | `TSB < −17.5` |
| Plan adaptation `high_fatigue` floor | `TSB < −20` (and `< −0.4 × CTL`) | `TSB < −35` (and `< −0.4 × CTL`) |

`GET /v1/training-load` serves `model` and `formBands` alongside `days`; `GET /v1/summaries/weekly` serves
`training.loadModel`; AI context blocks and coach tool descriptions carry `scale` (`TRIMP^exp` or `TSS`); and Today,
the weekly review and the training-load views on web and iOS label values with their unit (`TRIMP` vs `TSS`).

### Interactive load forecast

When the series reaches today and no recalculation is pending, the chart extends it by 14 local calendar
days. The API groups outstanding sessions from active plans by their current local date, including moved
sessions and reopened completions. A session uses the total positive load divided by total duration for
the same sport over the preceding 90 days including today, multiplied by planned duration. Distance
is the fallback, using only activities with distance. Strength uses recorded strength workouts.
The estimate assumes a typical effort and does not model intervals or target zones. Unmatched sessions
are flagged and omitted, and days without an estimate contribute zero. Each day starts with the previous closing CTL minus ATL and uses the same span weights.
These points are display-only. The dated readout and slider include the forecast, while weekly totals and
initial selection use recorded data. Background colours apply only to form on the active model's scale.

A local simulation can replace the total on any projected day with zero or change it in ten-point
steps. The estimate for the original plan remains visible for comparison. Reset discards all overrides.
No simulated values are sent to the server or included in coaching, history or weekly totals.

### Lock ordering and stream-revision guards

Sync push, stream uploads (`PUT /v1/activities/:id/streams`) and the recompute worker (including `workout_load_backfill`
and `training_load_rebuild`) lock the user's `sync_state` row before taking consent locks or locking any activity,
workout, derived load or queue row (`app.sync_begin()`, [ADR-0004](0004-sync-protocol.md)). `refreshActivityLoad` binds
stream bytes to `activity_streams.revision` at read and write time, and defers missing Storage objects without churning
unchanged series days.

### Threshold auto-estimation, overrides and heart-rate zone boundaries (`user_thresholds`)

On iOS 27+, a consented HealthKit catch-up reads the preferred five heart-rate zones. The four lower limits
of zones 2–5 are synced on changes as dated `apple_health` rows via the threshold PUT with `appleHealth: true`.
The advanced profile settings offer Nes, Tanaka, Robergs, Haskell, Londeree, Miller, Wohlfart and observed peaks.
Formula changes queue a chronological rebuild using completed years on each activity date. Manual thresholds win.
With consent and optional HealthKit access, iOS sends daily resting averages in batches of at most 366 days,
then revisits the last 30 days for delayed samples. An empty read preserves history. The same dated Apple row
can hold both a resting average and zone boundaries. Only changed readings enqueue a rebuild.

Manual zone boundaries take precedence and suspend uploads. Removing all applicable manual boundaries restores
the last imported zones, or the derived split if none were imported. Empty or failed reads preserve the last
import. Zone boundaries affect time in zones only and never trigger a load rebuild on import.

User overrides (`source = 'user'`, dated by `valid_from` via `GET /v1/me/thresholds`, `PUT /v1/me/thresholds/:validFrom`
and `DELETE /v1/me/thresholds/:validFrom`, editable on web and iOS) always win from their `valid_from` day on; values
not set by the user fall back to `source = 'auto'` estimates and age-based formulas, and are listed in `estimated`:

| Setting | Auto-estimate (`source = auto`) | Fallback |
| --- | --- | --- |
| `hrMax` | Selected age formula (default Nes et al., `211 − 0.64 × age`), or opt-in highest 5-s rolling mean HR (100–230 bpm) over the preceding 365 days | Nes when no peak exists and age is available |
| `hrRest` | Mean of available Apple Health daily means over the previous 30 completed days | Default 60 bpm (inside `trimp` / `hrtss`, marked estimate) |
| `lthr` | 95 % of best 20-min mean HR of a run/ride reaching ≥ 80 % of reference HRmax | `0.89 ×` reference HRmax; none without a reference |
| `thresholdSpeedMps` | Best 20/30/60-min mean graded run speed scaled to 60 min with Riegel's 1.06 | None |
| `cssMps` | `(d₂ − d₁) / (t₂ − t₁)` from 200 m and 400 m swims (Wakayoshi) | None |
| `hrZoneBoundaries` | Derived 5-zone split (`[0.6, 0.7, 0.8, 0.9]` of Karvonen HRR when `hrMax` + `hrRest` exist, else `% HRmax`) | Four user-set ascending bpm boundaries `[Z1/Z2, Z2/Z3, Z3/Z4, Z4/Z5]` (`basis = 'custom'`, `isEstimate = false`) |

## Consequences

- Default fitness, fatigue and form numbers match the `TRIMP^exp` scale and span-based smoothing observed in HealthFit,
  while athletes who prefer TrainingPeaks-style TSS can switch at any time with full historical recomputation.
- Runs on hills and trails are scored by heart rate when available instead of pace-only `rtss`.
- Thresholds, custom 5-zone heart-rate boundaries and the load model have full settings parity across web and iOS
  (#696), and every activity detail screen shows the load value, unit, method, estimate status and thresholds used.

## Sources

- Banister (1991), "Modeling elite athletic performance", in *Physiological Testing of the High-Performance Athlete*
  (impulse-response model, sex-specific `TRIMP^exp`).
- Coggan & Allen, *Training and Racing with a Power Meter* (TSS, IF, normalised power, `1/τ` CTL/ATL/TSB, IF bands).
- TrainingPeaks help: "Running Training Stress Score (rTSS)", "Swim Training Stress Score (sTSS)", "Heart rate TSS
  (hrTSS)".
- Swain & Leutholtz (1997), *Med Sci Sports Exerc* 29:410-414 (%HRR vs. %VO2R).
- Minetti et al. (2002), *J Appl Physiol* 93:1039-1046 (energy cost of running on slopes).
- Foster et al. (2001), *J Strength Cond Res* 15:109-115 (session RPE).
- Riegel (1981), "Athletic records and human endurance", *American Scientist* 69:285-290.
- Tanaka, Monahan & Seals (2001), *J Am Coll Cardiol* 37:153-156 (age-predicted HRmax).
- Friel, *The Triathlete's Training Bible* (LTHR field test).
- Wakayoshi et al. (1992), *Int J Sports Med* 13:367-371 (critical swimming speed).

### Training recommendations

Overall, activity and strength analyses use the reference day and exact 7- and 28-day comparisons.
While recomputation is pending or the reference day is missing, the trend is omitted. Starting form uses
the stored TSB. Next-day form uses closing CTL minus ATL. Both are classified before rounding on the
active scale. Session analyses use comparable recorded sessions and include an easier alternative.
Overall analysis uses only aggregates. With at least two recent sessions and positive moving time for
one sport, it can use the estimated mean duration for that sport. Otherwise advice stays qualitative.
The chart's zero-load scenario is never treated as training history.
