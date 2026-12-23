import type { ActivityDuplicates, DuplicateRecording, MergeActivities } from '@enduva/contracts';
import type { Transaction } from '@enduva/db';
import { sql } from 'drizzle-orm';
import * as z from 'zod';
import { transferCompletion } from '../plans/completion.js';
import { resourceEtag } from '../me/etag.js';
import { ProblemException } from '../problem/problem.js';
import { refreshActivityLoad } from '../training-load/activity-load.js';

const limit = 25;

// Compare elapsed time, not moving time. Cap the relative tolerances for long events.
// The start range uses the per-user activity index and works across midnight and time zones.
const matches = sql`a.user_id = app.current_user_id() and b.user_id = a.user_id
  and a.deleted_at is null and b.deleted_at is null
  and a.source <> b.source and a.source <> 'manual' and b.source <> 'manual'
  and a.sport = b.sport and (a.sport <> 'other' or (a.sub_type is not null and a.sub_type = b.sub_type))
  and b.started_at between a.started_at - interval '60 seconds' and a.started_at + interval '60 seconds'
  and least(a.duration_s,b.duration_s) >= 60
  and abs(a.duration_s-b.duration_s) <= least(120,0.03*least(a.duration_s,b.duration_s))
  and a.distance_m > 0 and b.distance_m > 0
  and abs(a.distance_m-b.distance_m) <= least(250,0.02*least(a.distance_m,b.distance_m))`;

type Recording = Omit<DuplicateRecording, 'tag'> & { version: number; revision: string | null };
function comparison(name: 'a' | 'b') {
  const a = sql.identifier(name);
  const s = sql.identifier(name + '_stream');
  return sql`jsonb_build_object('id',${a}.id,'version',${a}.version,'revision',${s}.revision,
 'sport',${a}.sport,'source',${a}.source,'device',${a}.device,'startedAt',${a}.started_at,
 'durationS',${a}.duration_s,'distanceM',${a}.distance_m,'laps',jsonb_array_length(${a}.laps),
 'samples',coalesce(${s}.sample_count,0),'channels',coalesce(cardinality(${s}.channels),0),
 'route',${s}.route_polyline is not null,'metrics',num_nonnulls(${a}.moving_time_s,${a}.elevation_gain_m,
 ${a}.avg_heart_rate,${a}.max_heart_rate,${a}.avg_speed_mps,${a}.max_speed_mps,${a}.avg_cadence,${a}.energy_kcal))`;
}

function recording({ version, revision, ...item }: Recording): DuplicateRecording {
  return { ...item, tag: resourceEtag('activity', item.id, version, revision ?? 'none') };
}

/** Prefer actual detail over file format. Use FIT only as a tie-breaker. */
export function preferRecording(a: DuplicateRecording, b: DuplicateRecording) {
  return (
    (Number(a.route) - Number(b.route) ||
      a.channels - b.channels ||
      a.samples - b.samples ||
      a.laps - b.laps ||
      a.metrics - b.metrics ||
      Number(a.source === 'fit') - Number(b.source === 'fit') ||
      a.id.localeCompare(b.id)) > 0
  );
}

const Cursor = z.tuple([z.iso.datetime({ offset: true }), z.uuid(), z.uuid()]);
function decode(token: string) {
  try {
    return Cursor.parse(JSON.parse(Buffer.from(token, 'base64url').toString('utf8')));
  } catch {
    throw new ProblemException('bad_request');
  }
}

async function pairs(tx: Transaction, selection?: MergeActivities, cursor?: string) {
  const after = cursor ? decode(cursor) : undefined;
  const { rows } = await tx.execute<{ first: Recording; second: Recording }>(sql`
  select ${comparison('a')} as first,${comparison('b')} as second
  from app.activities a join app.activities b on ${matches}
  left join app.activity_streams a_stream on a_stream.activity_id=a.id
  left join app.activity_streams b_stream on b_stream.activity_id=b.id
  where ${selection ? sql`a.id=${selection.keepId} and b.id=${selection.removeId}` : sql`(a.started_at,a.id) > (b.started_at,b.id)`}
  ${after ? sql`and (a.started_at,a.id,b.id)<(${after[0]}::timestamptz,${after[1]}::uuid,${after[2]}::uuid)` : sql``}
  order by a.started_at desc,a.id desc,b.id desc limit ${limit + 1}`);
  return rows.map(({ first, second }) => ({ a: recording(first), b: recording(second) }));
}

export async function listDuplicates(tx: Transaction, cursor?: string): Promise<ActivityDuplicates> {
  const rows = await pairs(tx, undefined, cursor);
  const last = rows[limit - 1];
  return {
    nextCursor:
      rows.length > limit && last
        ? Buffer.from(JSON.stringify([last.a.startedAt, last.a.id, last.b.id])).toString('base64url')
        : null,
    pairs: rows
      .slice(0, limit)
      .map(({ a, b }) =>
        preferRecording(a, b) ? { recommended: a, alternative: b } : { recommended: b, alternative: a },
      ),
  };
}

/** Under the feed lock, revalidate the reviewed pair and transfer compatible annotations and completion. */
export async function prepareMerge(tx: Transaction, input: MergeActivities) {
  const { keepId, removeId } = input;
  const locked = await tx.execute(sql`select id from app.activities where id in (${keepId},${removeId})
  and user_id=app.current_user_id() and deleted_at is null order by id for update`);
  if (locked.rows.length !== 2) throw new ProblemException('not_found');
  const [pair] = await pairs(tx, input);
  if (!pair || pair.a.tag !== input.keepTag || pair.b.tag !== input.removeTag)
    throw new ProblemException('precondition_failed');
  // No silent change to an already published activity, or loss of a public link.
  const blocked = await tx.execute(sql`select 1 from app.activity_shares where activity_id in (${keepId},${removeId})
 union all select 1 from app.activities a,app.activities b where a.id=${keepId} and b.id=${removeId} and
 (a.private_notes<>b.private_notes or a.description<>b.description or a.rpe<>b.rpe)`);
  if (blocked.rows.length) throw new ProblemException('precondition_failed');
  await transferCompletion(tx, removeId, keepId);
  const updated = await tx.execute(sql`update app.activities a set title=coalesce(a.title,b.title),
 description=coalesce(a.description,b.description),private_notes=coalesce(a.private_notes,b.private_notes),
 rpe=coalesce(a.rpe,b.rpe) from app.activities b where a.id=${keepId} and b.id=${removeId}
 and ((a.title is null and b.title is not null) or (a.description is null and b.description is not null)
 or (a.private_notes is null and b.private_notes is not null) or (a.rpe is null and b.rpe is not null))`);
  if (updated.rowCount) await refreshActivityLoad(tx, keepId);
}
