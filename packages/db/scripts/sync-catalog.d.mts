export function plan(
  index: string,
  cursor: number,
  refresh: boolean,
): { full: boolean; boundary: number; pending: { name: string; start: number; end: number }[] };
export function ingest(
  client: { query: (sql: string, params?: string[]) => Promise<{ rows: Record<string, number>[] }> },
  source: string,
  full: boolean,
): Promise<{ lines: number; matched: number; written: number; sha256: string }>;
