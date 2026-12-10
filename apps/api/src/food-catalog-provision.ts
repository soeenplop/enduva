// The one-shot compose service provisions the catalog before the API and worker start.
import { provisionFoodCatalog } from './foods/provision.js';

const ownerUrl = process.env['FOOD_CATALOG_OWNER_URL'];
const appPassword = process.env['FOOD_CATALOG_APP_PASSWORD'];
if (!ownerUrl || !appPassword) {
  process.stderr.write('FOOD_CATALOG_OWNER_URL and FOOD_CATALOG_APP_PASSWORD must be set\n');
  process.exit(1);
}

try {
  const directory = process.env['FOOD_CATALOG_MIGRATIONS_DIR'];
  await provisionFoodCatalog({
    ownerUrl,
    appPassword,
    ...(directory === undefined ? {} : { migrations: new URL(directory, 'file:///') }),
  });
  process.stdout.write('Food catalog provisioned\n');
} catch (error) {
  // Connection and DDL error messages can include credentials. Report the error class and SQLSTATE only.
  const { name, code } = error as { name?: unknown; code?: unknown };
  process.stderr.write(
    JSON.stringify({ service: 'food-catalog-provision', msg: 'provisioning failed', name, code }) + '\n',
  );
  process.exit(1);
}
