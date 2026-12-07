import { describe, expect, it } from 'vitest';
import { isGtin } from '../src/nutrition/gtin';

describe('isGtin', () => {
  it.each([
    ['EAN-8', '96385074'],
    ['UPC-A', '036000291452'],
    ['UPC-A without its leading zero', '36000291452'],
    ['EAN-13', '4006381333931'],
    ['GTIN-14', '14006381333938'],
  ])('accepts a valid %s', (_, code) => {
    expect(isGtin(code)).toBe(true);
  });

  it.each([
    ['an invalid check digit', '4006381333932'],
    ['numeric text', '1000'],
    ['a long number with a wrong check digit', '12345678'],
    ['digits mixed with text', '400638133393a'],
    ['too many digits', '400638133393100'],
  ])('rejects %s', (_, input) => {
    expect(isGtin(input)).toBe(false);
  });
});
