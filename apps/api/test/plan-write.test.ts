// Plan and planned-session writes (src/plans/write.ts, #700): `deleteSession` leaves draft plans' sessions out like
// every other session read and edit, returning `not_found` (404) when no non-draft row is deleted.
import type { Transaction } from '@enduva/db';
import type { SQL } from 'drizzle-orm';
import { PgDialect } from 'drizzle-orm/pg-core';
import { describe, expect, it } from 'vitest';

import { deleteSession } from '../src/plans/write.js';
import { ProblemException } from '../src/problem/problem.js';

const dialect = new PgDialect();

function recordingTx(rowCount: number): {
  readonly tx: Transaction;
  readonly queries: { sql: string; params: unknown[] }[];
} {
  const queries: { sql: string; params: unknown[] }[] = [];
  const tx = {
    execute: async (query: SQL) => {
      const compiled = dialect.sqlToQuery(query);
      queries.push({ sql: compiled.sql.replaceAll(/\s+/g, ' ').trim(), params: compiled.params });
      return { rowCount, rows: [] };
    },
  } as unknown as Transaction;
  return { tx, queries };
}

describe('deleteSession', () => {
  const sessionId = '00000000-0000-4000-8000-000000000001';

  it('excludes draft plans from the delete and throws not_found when nothing matched', async () => {
    const { tx, queries } = recordingTx(0);
    await expect(deleteSession(tx, sessionId)).rejects.toSatisfy(
      (err) =>
        err instanceof ProblemException && err.toProblem().status === 404 && err.toProblem().code === 'not_found',
    );
    expect(queries).toEqual([
      {
        sql: "delete from app.planned_sessions s using app.training_plans p where s.id = $1 and s.user_id = app.current_user_id() and p.id = s.plan_id and p.status <> 'draft'",
        params: [sessionId],
      },
    ]);
  });

  it('resolves when a session of a non-draft plan is deleted', async () => {
    const { tx } = recordingTx(1);
    await expect(deleteSession(tx, sessionId)).resolves.toBeUndefined();
  });
});
