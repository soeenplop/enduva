/**
 * Whether a search input is a GTIN barcode (EAN-8, UPC-A, EAN-13, GTIN-14) with a correct GS1 check digit. Like the
 * API's `normaliseBarcode`, 9–11 digit codes count as UPC-A/EAN-13 with stripped leading zeros; leading zeros don't
 * change the check digit. Anything else, numeric food names included, stays a text search.
 */
export const isGtin = (input: string): boolean => {
  if (!/^[0-9]{8,14}$/.test(input)) return false;
  const digits = input.split('').map(Number).reverse();
  // From the right, the check digit has weight 1, then the weights alternate 3, 1, 3, …
  const sum = digits.reduce((total, digit, index) => total + digit * (index % 2 === 1 ? 3 : 1), 0);
  return sum % 10 === 0;
};
