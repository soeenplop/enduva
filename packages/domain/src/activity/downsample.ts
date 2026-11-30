import type { Column } from './stream.js';

/**
 * Largest-Triangle-Three-Buckets downsampling (Steinarsson, "Downsampling Time Series for Visual Representation",
 * 2013) for chart previews. Returns the ascending indices of at most `threshold` points that keep the visual shape
 * of `ys` over `xs`, so the caller can pick the same samples from other columns.
 *
 * The first and last valid points are always kept. The points in between are split into `threshold - 2` equal
 * buckets; from each, the point forming the largest triangle with the previously chosen point and the average of
 * the next bucket is kept. Peaks therefore survive, unlike with plain averaging or striding. Missing samples
 * (`null`) are skipped; recording gaps stay visible as jumps in `xs` between the chosen points.
 */
export function lttb(xs: readonly number[], ys: Column, threshold: number): number[] {
  if (!Number.isInteger(threshold) || threshold < 3) throw new RangeError('threshold must be an integer >= 3');
  const valid: number[] = [];
  ys.forEach((y, i) => {
    if (y !== null && xs[i] !== undefined) valid.push(i);
  });
  const n = valid.length;
  if (n <= threshold) return valid;
  const x = (k: number) => xs[valid[k]!]!;
  const y = (k: number) => ys[valid[k]!]!;
  const buckets = threshold - 2;
  // First index of a bucket. The integer numerator keeps the edges exact: `(n - 2) / buckets * buckets` can round
  // below `n - 2` and leave the last interior point out of every bucket.
  const edge = (bucket: number) => Math.floor((bucket * (n - 2)) / buckets) + 1;
  const out = [valid[0]!];
  let a = 0;
  for (let bucket = 0; bucket < buckets; bucket++) {
    const start = edge(bucket);
    const end = edge(bucket + 1);
    const nextEnd = Math.min(edge(bucket + 2), n);
    let avgX = 0;
    let avgY = 0;
    for (let k = end; k < nextEnd; k++) {
      avgX += x(k);
      avgY += y(k);
    }
    avgX /= nextEnd - end;
    avgY /= nextEnd - end;
    let best = start;
    let bestArea = -1;
    for (let k = start; k < end; k++) {
      // Twice the triangle area; the factor doesn't change which point wins.
      const area = Math.abs((x(a) - avgX) * (y(k) - y(a)) - (x(a) - x(k)) * (avgY - y(a)));
      if (area > bestArea) {
        bestArea = area;
        best = k;
      }
    }
    out.push(valid[best]!);
    a = best;
  }
  out.push(valid[n - 1]!);
  return out;
}
