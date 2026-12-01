import {
  type ActivityStreamFile,
  ActivityStreamFile as ActivityStreamFileSchema,
  streamChannels,
} from '@enduva/contracts';

/**
 * Whether a stream is what ADR-0003 → Limits allows: the schema (columns, value ranges, sample limit), every column as
 * long as `time`, `time` strictly increasing, positions with both coordinates, and the cumulative distance never
 * decreasing over its present samples (packages/domain → ActivityStream).
 */
export function isValidStream(stream: ActivityStreamFile): boolean {
  if (!ActivityStreamFileSchema.safeParse(stream).success) return false;
  const { time } = stream;
  for (let i = 1; i < time.length; i++) if (time[i]! <= time[i - 1]!) return false;
  for (const channel of streamChannels) {
    const values = stream[channel];
    if (values !== undefined && values.length !== time.length) return false;
  }
  if ((stream.lat === undefined) !== (stream.lng === undefined)) return false;
  let last = -Infinity;
  for (const value of stream.distance ?? []) {
    if (value === null) continue;
    if (value < last) return false;
    last = value;
  }
  return true;
}
