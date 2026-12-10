// Types of import-off.mjs for the tests.
import type { Readable } from 'node:stream';

export type OffProduct = Record<string, unknown> & { code: string };
export interface Picked {
  product: OffProduct;
  scans: number;
}
export const SOURCE_URL: string;
export const USER_AGENT: string;
export const DEFAULT_COUNTRIES: readonly string[];
export const DEFAULT_LIMIT: number;
export const BATCH: number;
export const BYTES_PER_PRODUCT: number;
export const FIELDS: readonly string[];
export const NUTRIENTS: readonly string[];
export const PRUNE: readonly string[];
export function validNutrient(key: string, value: unknown): boolean;
export function canonicalBarcode(code: string): string;
export function parseLimit(value: string | undefined): number;
export function sourceLabel(source: string): string;
export function pick(product: unknown, countries: Set<string>): Picked | undefined;
export class TopProducts {
  constructor(limit: number);
  readonly limit: number;
  add(item: Picked): void;
  products(): OffProduct[];
}
export function openSource(source: string): Promise<{ stream: Readable; sha256: () => string }>;
export function readProducts(
  stream: Readable,
  options: { countries: readonly string[]; limit: number },
): Promise<{
  products: OffProduct[];
  lines: number;
  malformed: number;
  matched: number;
  lastModified: string | null;
}>;
export function toSql(products: readonly OffProduct[], options?: { delta?: boolean }): string;
