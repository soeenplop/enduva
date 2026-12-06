// Types of import-bls.mjs for the tests.
export type Cell = string | number | null;
export interface BlsFood {
  code: string;
  de: string;
  en: string;
  note: string | null;
  values: Record<string, number>;
  qualifiers: Record<string, string>;
}
export const SOURCE_URL: string;
export const XLSX_SHA256: string;
export const QUALIFIERS: readonly string[];
export const SERVING_UNITS: readonly string[];
export function readSheet(xlsx: Uint8Array): Cell[][];
export function componentValue(cell: Cell): { value: number; qualifier?: string } | undefined;
export function parseBls(rows: Cell[][]): BlsFood[];
export function englishAliases(name: string): string[];
export function checkServings(servings: Record<string, Record<string, number>>, codes: Set<string>): void;
export function toSql(
  foods: BlsFood[],
  options?: { servings?: Record<string, Record<string, number>>; prune?: boolean },
): string;
export function dataFile(buffer: Uint8Array): Uint8Array;
