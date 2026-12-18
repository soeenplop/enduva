import { lttb } from '@enduva/domain';

export interface TimeWindow {
  readonly startS: number;
  readonly endS: number;
}

/**
 * Downsamples `points` to at most `threshold` items using Largest-Triangle-Three-Buckets (`@enduva/domain`),
 * preserving first/last samples and visual peaks/valleys.
 */
export function downsampleLttb<T>(
  points: readonly T[],
  threshold: number,
  xOf: (point: T) => number,
  yOf: (point: T) => number,
): readonly T[] {
  const cap = Math.floor(threshold);
  if (cap < 3 || points.length <= cap) return points;
  const xs = points.map(xOf);
  const ys = points.map((p) => {
    const y = yOf(p);
    return Number.isFinite(y) ? y : null;
  });
  const indices = lttb(xs, ys, cap);
  return indices.map((i) => points[i]!);
}

/** Target LTTB bucket count scaled to the rendered plot width so narrow screens stay crisp and fast. */
export function targetPointsForWidth(widthPx: number, min = 96, max = 480): number {
  if (!Number.isFinite(widthPx) || widthPx <= 0) return 240;
  return Math.max(min, Math.min(max, Math.round(widthPx * 0.75)));
}

/** Filters timed samples to an inclusive `[startS, endS]` zoom window when active. */
export function sliceTimeWindow<T extends { readonly timeS: number }>(
  points: readonly T[],
  window: TimeWindow | null | undefined,
): readonly T[] {
  if (window === null || window === undefined || points.length === 0) return points;
  const lo = Math.min(window.startS, window.endS);
  const hi = Math.max(window.startS, window.endS);
  const sliced = points.filter((p) => p.timeS >= lo && p.timeS <= hi);
  return sliced;
}

/**
 * Computes a zoomed `[startS, endS]` window within `[minS, maxS]` by scaling the current span by `factor`
 * (`< 1` zooms in, `> 1` zooms out) around `anchorS` (or the window midpoint). Returns `null` when zoomed all the way out.
 */
export function stepZoomWindow(
  bounds: TimeWindow,
  current: TimeWindow | null,
  factor: number,
  anchorS?: number | null,
  minSpanS = 10,
): TimeWindow | null {
  const fullSpan = bounds.endS - bounds.startS;
  if (fullSpan <= minSpanS) return null;
  const active = current ?? bounds;
  const currentSpan = active.endS - active.startS;
  const nextSpan = Math.max(minSpanS, Math.min(fullSpan, currentSpan * factor));
  if (nextSpan >= fullSpan - 0.5) return null;
  const center =
    anchorS !== undefined && anchorS !== null && Number.isFinite(anchorS)
      ? Math.max(active.startS, Math.min(active.endS, anchorS))
      : (active.startS + active.endS) / 2;
  const ratio = currentSpan > 0 ? (center - active.startS) / currentSpan : 0.5;
  let startS = center - ratio * nextSpan;
  let endS = startS + nextSpan;
  if (startS < bounds.startS) {
    startS = bounds.startS;
    endS = startS + nextSpan;
  }
  if (endS > bounds.endS) {
    endS = bounds.endS;
    startS = Math.max(bounds.startS, endS - nextSpan);
  }
  return { startS: Number(startS.toFixed(1)), endS: Number(endS.toFixed(1)) };
}
