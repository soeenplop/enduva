/**
 * Whether a search input is a GTIN barcode with a correct GS1 check digit (the shared check in the contracts).
 * Anything else, numeric food names included, stays a text search.
 */
export { isGtin } from '@enduva/contracts';
