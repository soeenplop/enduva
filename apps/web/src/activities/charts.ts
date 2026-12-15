import type { Activity, ActivityStreams, PublicActivityShare } from '@enduva/api-client';
import { speedMps, speedToPace } from '@enduva/domain';
import { paceUnitM } from './format';
import type { ActivitySport } from './model';

export type ChartKind = 'pace' | 'speed' | 'heartRate' | 'elevation';

export interface ChartPoint {
  readonly timeS: number;
  readonly value: number;
}

export interface ChartSeries {
  readonly kind: ChartKind;
  readonly points: readonly ChartPoint[];
  readonly min: number;
  readonly max: number;
  readonly avg: number;
  /** `'activity'` when `avg` comes from the full-activity summary; `'sample'` when averaged over LTTB preview points. */
  readonly avgSource: 'activity' | 'sample';
  readonly invertY: boolean;
  readonly unitM?: number;
}

export type ActivityChartSummary = Pick<
  Activity,
  'pace' | 'avgSpeedMps' | 'distanceM' | 'movingTimeS' | 'durationS' | 'avgHeartRate'
>;

const MIN_SPEED_FOR_PACE_MPS = 0.3;
const MIN_SWIM_SPEED_MPS = 0.1;
const MAX_PACE_S_PER_KM = 1800; // 30:00 min/km
const MAX_SWIM_PACE_S_PER_100M = 600; // 10:00 min/100 m

function summarize(
  kind: ChartKind,
  points: readonly ChartPoint[],
  invertY: boolean,
  unitM?: number,
  summaryAvg?: number | null,
): ChartSeries | null {
  if (points.length < 2) return null;
  let min = Number.POSITIVE_INFINITY;
  let max = Number.NEGATIVE_INFINITY;
  let sum = 0;
  for (const p of points) {
    if (p.value < min) min = p.value;
    if (p.value > max) max = p.value;
    sum += p.value;
  }
  const hasSummaryAvg = summaryAvg !== undefined && summaryAvg !== null && Number.isFinite(summaryAvg);
  return {
    kind,
    points,
    min,
    max,
    avg: hasSummaryAvg ? summaryAvg : sum / points.length,
    avgSource: hasSummaryAvg ? 'activity' : 'sample',
    invertY,
    ...(unitM !== undefined ? { unitM } : {}),
  };
}

function summarySpeedMps(summary: ActivityChartSummary | undefined): number | null {
  if (summary === undefined) return null;
  if (summary.avgSpeedMps !== null && Number.isFinite(summary.avgSpeedMps) && summary.avgSpeedMps > 0) {
    return summary.avgSpeedMps;
  }
  const timeS = summary.movingTimeS ?? summary.durationS;
  if (summary.distanceM !== null && timeS > 0) {
    const derived = speedMps(summary.distanceM, timeS);
    return derived !== null && derived > 0 ? derived : null;
  }
  return null;
}

/**
 * Extracts chartable series from the LTTB-downsampled stream preview (`GET /v1/activities/{id}`).
 * Uses full-activity summary averages where available so LTTB shape-preserving points do not distort "Avg".
 * Power data is intentionally excluded in v1 (`docs/design/stitch/README.md`).
 */
export function buildChartSeries(
  preview: ActivityStreams['preview'] | undefined,
  sport: ActivitySport,
  summary?: ActivityChartSummary,
): ChartSeries[] {
  if (preview === undefined) return [];
  const out: ChartSeries[] = [];

  const speed = preview['speed'];
  if (speed !== undefined) {
    const unitM = paceUnitM(sport);
    const activitySpeed = summarySpeedMps(summary);
    if (unitM === null) {
      const points: ChartPoint[] = [];
      for (let i = 0; i < Math.min(speed.time.length, speed.values.length); i++) {
        const t = speed.time[i]!;
        const v = speed.values[i]!;
        if (Number.isFinite(t) && Number.isFinite(v) && v >= 0) points.push({ timeS: t, value: v * 3.6 });
      }
      const series = summarize('speed', points, false, undefined, activitySpeed !== null ? activitySpeed * 3.6 : null);
      if (series !== null) out.push(series);
    } else {
      const isSwim = sport === 'swim_pool' || sport === 'swim_open_water';
      const minMps = isSwim ? MIN_SWIM_SPEED_MPS : MIN_SPEED_FOR_PACE_MPS;
      const maxPace = isSwim ? MAX_SWIM_PACE_S_PER_100M : MAX_PACE_S_PER_KM;
      const points: ChartPoint[] = [];
      for (let i = 0; i < Math.min(speed.time.length, speed.values.length); i++) {
        const t = speed.time[i]!;
        const v = speed.values[i]!;
        if (!Number.isFinite(t) || !Number.isFinite(v) || v < minMps) continue;
        const paceS = speedToPace(v, unitM);
        if (paceS !== null && Number.isFinite(paceS) && paceS <= maxPace) points.push({ timeS: t, value: paceS });
      }
      const summaryPace =
        summary?.pace !== null && summary?.pace !== undefined && summary.pace.unitM === unitM
          ? summary.pace.seconds
          : activitySpeed !== null
            ? speedToPace(activitySpeed, unitM)
            : null;
      const series = summarize('pace', points, true, unitM, summaryPace);
      if (series !== null) out.push(series);
    }
  }

  const hr = preview['heartRate'];
  if (hr !== undefined) {
    const points: ChartPoint[] = [];
    for (let i = 0; i < Math.min(hr.time.length, hr.values.length); i++) {
      const t = hr.time[i]!;
      const v = hr.values[i]!;
      if (Number.isFinite(t) && Number.isFinite(v) && v > 0 && v <= 300) points.push({ timeS: t, value: v });
    }
    const series = summarize('heartRate', points, false, undefined, summary?.avgHeartRate ?? null);
    if (series !== null) out.push(series);
  }

  const altitude = preview['altitude'];
  if (altitude !== undefined) {
    const points: ChartPoint[] = [];
    for (let i = 0; i < Math.min(altitude.time.length, altitude.values.length); i++) {
      const t = altitude.time[i]!;
      const v = altitude.values[i]!;
      if (Number.isFinite(t) && Number.isFinite(v)) points.push({ timeS: t, value: v });
    }
    const series = summarize('elevation', points, false);
    if (series !== null) out.push(series);
  }

  return out;
}

export interface ChartBox {
  readonly width: number;
  readonly height: number;
  readonly left: number;
  readonly right: number;
  readonly top: number;
  readonly bottom: number;
}

export interface ChartGeometry {
  readonly linePath: string;
  readonly areaPath: string;
  readonly plotted: readonly { readonly x: number; readonly y: number; readonly point: ChartPoint }[];
  readonly yTicks: readonly { readonly y: number; readonly value: number }[];
  readonly xTicks: readonly { readonly x: number; readonly timeS: number }[];
}

/** Projects a `ChartSeries` (or any series of timed points, like the weight trend) into SVG coordinates, paths and axis ticks. */
export function buildChartGeometry(
  series: Pick<ChartSeries, 'points' | 'min' | 'max' | 'invertY'>,
  box: ChartBox,
): ChartGeometry {
  const plotW = Math.max(1, box.width - box.left - box.right);
  const plotH = Math.max(1, box.height - box.top - box.bottom);
  const firstT = series.points[0]!.timeS;
  const lastT = series.points.at(-1)!.timeS;
  const spanT = Math.max(lastT - firstT, 1);

  // Pad flat series slightly so a constant line sits in the middle instead of on an edge.
  const rawSpan = series.max - series.min;
  const pad = rawSpan < 1e-6 ? Math.max(Math.abs(series.min) * 0.05, 1) : rawSpan * 0.08;
  const domainMin = series.min - pad;
  const domainMax = series.max + pad;
  const domainSpan = domainMax - domainMin;

  const yOf = (value: number) => {
    const ratio = (value - domainMin) / domainSpan;
    const normalized = series.invertY ? ratio : 1 - ratio;
    return Number((box.top + normalized * plotH).toFixed(1));
  };

  const plotted = series.points.map((point) => ({
    x: Number((box.left + ((point.timeS - firstT) / spanT) * plotW).toFixed(1)),
    y: yOf(point.value),
    point,
  }));

  const linePath = plotted.map((p, i) => `${i === 0 ? 'M' : 'L'}${p.x} ${p.y}`).join(' ');
  const baselineY = box.top + plotH;
  const areaPath = `${linePath} L${plotted.at(-1)!.x} ${baselineY} L${plotted[0]!.x} ${baselineY} Z`;

  const topValue = series.invertY ? domainMin : domainMax;
  const midValue = (domainMin + domainMax) / 2;
  const bottomValue = series.invertY ? domainMax : domainMin;
  const yTicks = [
    { y: box.top, value: topValue },
    { y: box.top + plotH / 2, value: midValue },
    { y: baselineY, value: bottomValue },
  ];

  const xTicks = [
    { x: box.left, timeS: firstT },
    { x: box.left + plotW / 2, timeS: firstT + spanT / 2 },
    { x: box.left + plotW, timeS: lastT },
  ];

  return { linePath, areaPath, plotted, yTicks, xTicks };
}

/**
 * Converts a pointer's viewport coordinates into the SVG viewBox's X coordinate.
 * Uses the inverse SVG screen transform when available, with an exact `xMidYMid meet` letterboxing
 * fallback so pointer tracking stays accurate even when the SVG box is wider or taller than its viewBox.
 */
export function clientPointToSvgX(
  clientX: number,
  clientY: number,
  rect: Pick<DOMRectReadOnly, 'left' | 'width' | 'height'>,
  viewBoxWidth: number,
  viewBoxHeight: number,
  screenCTM: DOMMatrix | null,
): number | null {
  if (screenCTM !== null && screenCTM.a !== 0) {
    const inv = screenCTM.inverse();
    const x = inv.a * clientX + inv.c * clientY + inv.e;
    if (Number.isFinite(x)) return x;
  }
  if (rect.width <= 0 || rect.height <= 0) return null;
  const scale = Math.min(rect.width / viewBoxWidth, rect.height / viewBoxHeight);
  if (scale <= 0) return null;
  const contentWidth = viewBoxWidth * scale;
  const offsetX = (rect.width - contentWidth) / 2;
  return (clientX - rect.left - offsetX) / scale;
}

/** Finds the plotted point closest in X to `targetX`. */
export function nearestPointIndex(plotted: readonly { readonly x: number }[], targetX: number): number {
  let best = 0;
  let bestDist = Number.POSITIVE_INFINITY;
  for (let i = 0; i < plotted.length; i++) {
    const dist = Math.abs(plotted[i]!.x - targetX);
    if (dist < bestDist) {
      bestDist = dist;
      best = i;
    }
  }
  return best;
}

export interface SegmentRow {
  readonly key: string;
  readonly index: number;
  readonly distanceM: number | null;
  readonly durationS: number;
  readonly speedMpsValue: number | null;
  readonly avgHeartRate: number | null;
  /** Relative bar width (20..100%) scaled to the fastest segment, or `null` without speed. */
  readonly barPercent: number | null;
  readonly isFastest: boolean;
}

function attachSpeedBars(
  rows: readonly Omit<SegmentRow, 'barPercent' | 'isFastest'>[],
  minFullDistanceM: number,
): SegmentRow[] {
  const speeds = rows.map((r) => r.speedMpsValue).filter((v): v is number => v !== null && v > 0);
  if (speeds.length === 0) return rows.map((r) => ({ ...r, barPercent: null, isFastest: false }));
  const maxSpeed = Math.max(...speeds);
  const minSpeed = Math.min(...speeds);
  const fullIndices = rows
    .map((r, i) => ({ r, i }))
    .filter(({ r }) => r.speedMpsValue !== null && r.speedMpsValue > 0 && (r.distanceM ?? 0) >= minFullDistanceM);
  const candidates =
    fullIndices.length >= 2
      ? fullIndices
      : rows.map((r, i) => ({ r, i })).filter(({ r }) => r.speedMpsValue !== null && r.speedMpsValue > 0);
  const fastestIndex =
    candidates.length >= 2
      ? candidates.reduce((best, cur) => (cur.r.speedMpsValue! > best.r.speedMpsValue! ? cur : best)).i
      : -1;

  return rows.map((r, i) => {
    const v = r.speedMpsValue;
    let barPercent: number | null = null;
    if (v !== null && v > 0) {
      const span = maxSpeed - minSpeed;
      barPercent = span < 1e-6 ? 100 : Math.round(28 + ((v - minSpeed) / span) * 72);
    }
    return { ...r, barPercent, isFastest: i === fastestIndex };
  });
}

export type SplitInput = ActivityStreams['splits'][number] | PublicActivityShare['splits'][number];

/** Normalizes derived 1 km stream splits into table rows with relative speed bars and fastest highlight. */
export function buildSplitRows(splits: readonly SplitInput[]): SegmentRow[] {
  const base = splits.map((s) => ({
    key: `split-${s.index}`,
    index: s.index + 1,
    distanceM: s.distanceM,
    durationS: s.movingS > 0 ? s.movingS : s.elapsedS,
    speedMpsValue: speedMps(s.distanceM, s.movingS > 0 ? s.movingS : s.elapsedS),
    avgHeartRate: s.avgHeartRate ?? null,
  }));
  return attachSpeedBars(base, 800);
}

type Lap = Activity['laps'][number];

/** Watch workouts can contain two simultaneous sequences, each with its own short final lap.
 * Only hide the mile series when both cover the same interval and distance. Keep manual markers. */
export function metricRunLaps(laps: readonly Lap[]): readonly Lap[] {
  const end = (lap: Lap) => lap.startOffsetS + lap.durationS;
  const series = (unit: number) => {
    const chain: Lap[] = [];
    let cursor = 0;
    for (const lap of laps) {
      if (lap.distanceM === null || lap.durationS <= 0 || Math.abs(lap.startOffsetS - cursor) > 2) continue;
      if (Math.abs(lap.distanceM - unit) > 50) continue;
      chain.push(lap);
      cursor = end(lap);
    }
    return chain;
  };
  const km = series(1000);
  const miles = series(1609.344);
  if (!km.length || !miles.length) return laps;
  const finish = Math.max(...laps.map(end));
  function complete(chain: Lap[], unit: number) {
    const last = chain.at(-1);
    if (!last) return false;
    const cursor = end(last);
    if (Math.abs(cursor - finish) <= 2) return true;
    const tail = laps.find(
      (lap) =>
        Math.abs(lap.startOffsetS - cursor) <= 2 &&
        Math.abs(end(lap) - finish) <= 2 &&
        lap.distanceM !== null &&
        lap.distanceM > 0 &&
        lap.distanceM < unit,
    );
    if (!tail) return false;
    chain.push(tail);
    return true;
  }
  if (!complete(km, 1000) || !complete(miles, 1609.344)) return laps;
  if (km.length < 2 || miles.length < 2) return laps;
  const total = (chain: Lap[]) => chain.reduce((sum, lap) => sum + (lap.distanceM ?? 0), 0);
  if (Math.abs(total(km) - total(miles)) > 0.02 * total(km)) return laps;
  const redundant = new Set(miles.filter((lap) => !km.includes(lap)));
  return laps.filter((lap) => !redundant.has(lap)).map((lap, index) => ({ ...lap, index }));
}

/** Normalizes device/pool laps into table rows with relative speed bars and fastest highlight. */
export function buildLapRows(laps: readonly Activity['laps'][number][]): SegmentRow[] {
  const base = laps.map((l) => {
    const derivedSpeed = l.avgSpeedMps ?? (l.distanceM !== null ? speedMps(l.distanceM, l.durationS) : null);
    return {
      key: `lap-${l.index}`,
      index: l.index + 1,
      distanceM: l.distanceM,
      durationS: l.durationS,
      speedMpsValue: derivedSpeed,
      avgHeartRate: l.avgHeartRate,
    };
  });
  return attachSpeedBars(base, 0);
}
