/** Converts a distance in metres to kilometres. */
export function metresToKilometres(metres: number): number {
  return metres / 1000;
}

export * from './activity/downsample.js';
export * from './activity/elevation.js';
export * from './activity/heart-rate-zones.js';
export * from './activity/moving-time.js';
export * from './activity/pace.js';
export * from './activity/personal-records.js';
export * from './activity/polyline.js';
export * from './activity/privacy-zones.js';
export * from './activity/splits.js';
export * from './activity/stream.js';
export * from './load/methods.js';
export * from './load/rtss.js';
export * from './load/session.js';
export * from './load/series.js';
export * from './load/thresholds.js';
export * from './load/trimp.js';
export * from './load/form.js';
export * from './body/trend.js';
export * from './vo2max/estimate.js';
export * from './strength/one-rep-max.js';
export * from './strength/previous-values.js';
export * from './strength/progress.js';
export * from './strength/progression.js';
export * from './strength/records.js';
export * from './strength/routine-limits.js';
export * from './strength/sets.js';
export * from './nutrition/energy.js';
export * from './plan/matching.js';
export * from './plan/validation.js';
export * from './nutrition/dish.js';
export * from './nutrition/combine.js';
export * from './plan/adaptation.js';
export * from './summary/weekly.js';
