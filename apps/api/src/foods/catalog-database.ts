import { createDatabase } from '@enduva/db';

import { safeError } from '../logging/safe-error.js';

export const FOOD_CATALOG_DATABASE = Symbol('enduva.food-catalog-database');

/** One optional runtime pool per process. Catalog transactions never carry a user identity. */
export function createFoodCatalogDatabase(
  connectionString: string | undefined,
  onError: (error: ReturnType<typeof safeError>) => void,
) {
  if (connectionString === undefined) return undefined;
  const db = createDatabase({
    connectionString,
    max: 5,
    connectionTimeoutMillis: 2_000,
    applicationName: 'enduva-food-catalog',
  });
  db.$client.on('error', (error) => onError(safeError(error)));
  return db;
}
