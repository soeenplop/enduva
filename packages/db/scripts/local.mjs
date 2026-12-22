// The local application database (db/compose.yaml). Its passwords are public development values.
export const localPort = Number(process.env.ENDUVA_DB_PORT ?? 54340);

export const localPasswords = {
  enduva_migrator: 'enduva-local-migrator',
  enduva_api_login: 'enduva-local-api',
  enduva_worker_login: 'enduva-local-worker',
  food_catalog_app: 'enduva-local-catalog',
  enduva_backup: 'enduva-local-backup',
};

/** The URL of a local database as `user`, the superuser by default. */
export function localUrl(user = 'postgres', database = 'enduva') {
  const password = user === 'postgres' ? 'enduva-local-postgres' : localPasswords[user];
  return `postgresql://${user}:${password}@127.0.0.1:${localPort}/${database}`;
}
