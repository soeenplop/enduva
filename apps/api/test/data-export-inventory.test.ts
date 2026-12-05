// The export covers every user-owned table (task 0.13c): each table in `app` with a `user_id` column, or a foreign key
// to a user-owned table (`owner_user_id` of custom exercises, child tables such as their translations), is either
// exported or listed as not exported with a reason. A table added later fails here until it is.
import * as schema from '@enduva/db';
import { is } from 'drizzle-orm';
import { getTableConfig, PgTable } from 'drizzle-orm/pg-core';
import { expect, it } from 'vitest';

import { EXPORTED_TABLES, NOT_EXPORTED, OWNED_ROWS } from '../src/data-export/inventory.js';

const configs = Object.values(schema)
  .filter((value) => is(value, PgTable))
  .map((table) => getTableConfig(table))
  .filter((config) => config.schema === 'app');

const hasUserId = (config: (typeof configs)[number]) => config.columns.some((column) => column.name === 'user_id');

/** Tables with a `user_id`, then every table with a foreign key to one of them, until nothing is added. */
function userOwnedTables(): string[] {
  const owned = new Set(configs.filter(hasUserId).map((config) => config.name));
  for (let size = 0; size !== owned.size;) {
    size = owned.size;
    for (const config of configs)
      if (config.foreignKeys.some((fk) => owned.has(getTableConfig(fk.reference().foreignTable).name)))
        owned.add(config.name);
  }
  return [...owned].sort();
}

it('lists every user-owned app table as exported or not exported', () => {
  const owned = userOwnedTables();
  expect([...EXPORTED_TABLES, ...Object.keys(NOT_EXPORTED)].sort()).toEqual(owned);
  expect(owned).toEqual(expect.arrayContaining(['consents', 'exercises', 'exercise_translations']));
});

it('filters every exported table without a user_id to the user’s own rows', () => {
  const withoutUserId = configs
    .filter((config) => !hasUserId(config) && (EXPORTED_TABLES as readonly string[]).includes(config.name))
    .map((config) => config.name)
    .sort();
  expect(Object.keys(OWNED_ROWS).sort()).toEqual(withoutUserId);
});
