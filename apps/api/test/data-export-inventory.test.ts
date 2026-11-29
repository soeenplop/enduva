// The export covers every user-owned table (task 0.13c): each table in `app` with a `user_id` column is either
// exported or listed as not exported with a reason. A table added later (e.g. by 0.13a) fails here until it is.
import * as schema from '@enduva/db';
import { is } from 'drizzle-orm';
import { getTableConfig, PgTable } from 'drizzle-orm/pg-core';
import { expect, it } from 'vitest';

import { EXPORTED_TABLES, NOT_EXPORTED } from '../src/data-export/inventory.js';

it('lists every app table with a user_id as exported or not exported', () => {
  const userTables = Object.values(schema)
    .filter((value) => is(value, PgTable))
    .map((table) => getTableConfig(table))
    .filter((config) => config.schema === 'app' && config.columns.some((column) => column.name === 'user_id'))
    .map((config) => config.name)
    .sort();
  expect([...EXPORTED_TABLES, ...Object.keys(NOT_EXPORTED)].sort()).toEqual(userTables);
  expect(userTables).toContain('consents');
});
