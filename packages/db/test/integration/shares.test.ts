// Public activity share lookup and privacy zone rules (task 1.10a): app.public_activity_share runs via
// withPublicApiTx without weakening RLS, enforces consent, deletion and field allowlist inside SQL, and cannot be
// shadowed by temporary types.
import { sql } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { type Database, withPublicApiTx, withUserTx } from '../../src/index.js';
import { apiUrl, attempt, claimsFor, openDatabase, pgCode, rolledBack, ROUTES, USER_A } from './support.js';

const SEED_TOKEN_A = 'seed_share_token_user_a_0000000000000000001';
const SEED_ACTIVITY_A = '0000000a-0000-4000-8000-0000000000a4';

describe.each(ROUTES)('public shares via %s', (route) => {
  let api: Database;
  beforeAll(() => {
    api = openDatabase(apiUrl(route));
  });
  afterAll(async () => {
    await api.$client.end();
  });

  it('looks up an active share through withPublicApiTx without seeing any own_rows tables', async () => {
    const result = await withPublicApiTx(api, async (tx) => {
      const sharesVisible = (await tx.execute(sql`select 1 from app.activity_shares`)).rowCount ?? 0;
      const zonesVisible = (await tx.execute(sql`select 1 from app.privacy_zones`)).rowCount ?? 0;
      const { rows } = await tx.execute<{ data: Record<string, unknown> | null }>(
        sql`select app.public_activity_share(${SEED_TOKEN_A}) as data`,
      );
      const { rows: missing } = await tx.execute<{ data: Record<string, unknown> | null }>(
        sql`select app.public_activity_share('nonexistent_token_0000000000000000000000000') as data`,
      );
      return { sharesVisible, zonesVisible, data: rows[0]?.data, missing: missing[0]?.data };
    });

    expect(result.sharesVisible).toBe(0);
    expect(result.zonesVisible).toBe(0);
    expect(result.missing).toBeNull();
    expect(result.data).toMatchObject({
      includeRoute: false,
      includeHeartRate: false,
      sport: 'run',
      title: 'Seed run A',
      avgHeartRate: null,
      maxHeartRate: null,
      routePolyline: null,
      privacyZones: [],
    });
    expect(result.data).not.toHaveProperty('privateNotes');
    expect(result.data).not.toHaveProperty('device');
    expect(result.data).not.toHaveProperty('externalId');
    expect(result.data).not.toHaveProperty('userId');
  });

  it('projects only explicitly allowlisted split keys in SQL', async () => {
    const splitWithExtra = [
      {
        index: 0,
        startS: 0,
        endS: 300,
        elapsedS: 300,
        movingS: 295,
        distanceM: 1000,
        avgHeartRate: 145,
        maxHeartRate: 162,
        internalSecret: 'never-expose',
      },
    ];
    const [withoutHr, withHr] = await rolledBack(
      (fn) => withUserTx(api, claimsFor(USER_A), fn),
      async (tx) => {
        await tx.execute(
          sql`update app.activity_streams set splits = ${JSON.stringify(splitWithExtra)}::jsonb
              where activity_id = ${SEED_ACTIVITY_A}`,
        );
        const resNoHr = await tx.execute<{ data: { splits: Record<string, unknown>[] } }>(
          sql`select app.public_activity_share(${SEED_TOKEN_A}) as data`,
        );
        await tx.execute(
          sql`update app.activity_shares set include_heart_rate = true where activity_id = ${SEED_ACTIVITY_A}`,
        );
        const resWithHr = await tx.execute<{ data: { splits: Record<string, unknown>[] } }>(
          sql`select app.public_activity_share(${SEED_TOKEN_A}) as data`,
        );
        return [resNoHr.rows[0]!.data.splits, resWithHr.rows[0]!.data.splits];
      },
    );
    expect(withoutHr).toEqual([{ index: 0, startS: 0, endS: 300, elapsedS: 300, movingS: 295, distanceM: 1000 }]);
    expect(withHr).toEqual([
      {
        index: 0,
        startS: 0,
        endS: 300,
        elapsedS: 300,
        movingS: 295,
        distanceM: 1000,
        avgHeartRate: 145,
        maxHeartRate: 162,
      },
    ]);
  });

  it('returns null after consent withdrawal, activity deletion, or account deletion request', async () => {
    const withdrawn = await rolledBack(
      (fn) => withUserTx(api, claimsFor(USER_A), fn),
      async (tx) => {
        await tx.execute(sql`update app.consents set revoked_at = now() where purpose = 'health_data'`);
        const { rows } = await tx.execute<{ data: unknown }>(
          sql`select app.public_activity_share(${SEED_TOKEN_A}) as data`,
        );
        return rows[0]?.data;
      },
    );
    expect(withdrawn).toBeNull();

    const deletedActivity = await rolledBack(
      (fn) => withUserTx(api, claimsFor(USER_A), fn),
      async (tx) => {
        await tx.execute(sql`select app.sync_begin()`);
        await tx.execute(sql`update app.activities set deleted_at = now() where id = ${SEED_ACTIVITY_A}`);
        const { rows } = await tx.execute<{ data: unknown }>(
          sql`select app.public_activity_share(${SEED_TOKEN_A}) as data`,
        );
        return rows[0]?.data;
      },
    );
    expect(deletedActivity).toBeNull();

    const deletedAccount = await rolledBack(
      (fn) => withUserTx(api, claimsFor(USER_A), fn),
      async (tx) => {
        await tx.execute(sql`insert into app.account_deletions (user_id) values (${USER_A})`);
        const { rows } = await tx.execute<{ data: unknown }>(
          sql`select app.public_activity_share(${SEED_TOKEN_A}) as data`,
        );
        return rows[0]?.data;
      },
    );
    expect(deletedAccount).toBeNull();
  });

  it('forbids updating an existing share token and enforces privacy zone bounds', async () => {
    const tokenUpdate = await attempt(() =>
      rolledBack(
        (fn) => withUserTx(api, claimsFor(USER_A), fn),
        async (tx) =>
          (
            await tx.execute(
              sql`update app.activity_shares set token = 'replacement_token_0000000000000000000000000'
                  where activity_id = ${SEED_ACTIVITY_A}`,
            )
          ).rowCount ?? 0,
      ),
    );
    expect(tokenUpdate).toEqual({ denied: true });

    const invalidRadius = await rolledBack(
      (fn) => withUserTx(api, claimsFor(USER_A), fn),
      async (tx) => {
        try {
          await tx.execute(
            sql`insert into app.privacy_zones (user_id, label, center_lat, center_lng, radius_m)
                values (${USER_A}, 'Too small', 52.52, 13.4, 50)`,
          );
          return 'no error';
        } catch (error) {
          return pgCode(error);
        }
      },
    );
    expect(invalidRadius).toBe('23514');
  });

  if (route === 'direct') {
    it("can't have app.public_activity_share shadowed by caller temporary types", async () => {
      const result = await rolledBack(
        (fn) => withPublicApiTx(api, fn),
        async (tx) => {
          for (const type of ['uuid', 'jsonb', 'bool', 'text'])
            await tx.execute(sql.raw(`create domain pg_temp.${type} as pg_catalog.text check (false)`));
          const { rows } = await tx.execute<{ data: Record<string, unknown> | null }>(
            sql`select app.public_activity_share(${SEED_TOKEN_A}) as data`,
          );
          return rows[0]?.data;
        },
      );
      expect(result).toMatchObject({ sport: 'run', title: 'Seed run A' });
    });
  }
});
