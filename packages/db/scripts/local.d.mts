// Types of local.mjs for the tests.
export type LocalLogin =
  | 'enduva_migrator'
  | 'enduva_api_login'
  | 'enduva_worker_login'
  | 'food_catalog_app'
  | 'enduva_backup';
export declare const localPort: number;
export declare const localPasswords: Readonly<Record<LocalLogin, string>>;
export declare function localUrl(user?: LocalLogin | 'postgres', database?: string): string;
