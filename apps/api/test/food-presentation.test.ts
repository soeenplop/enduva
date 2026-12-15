import { describe, expect, it } from 'vitest';
import { barcodeDisplay, presentation } from '../src/foods/presentation.js';

describe('local food presentation', () => {
  it('keeps only selected revisions and localized names on live reads', () => {
    expect(
      barcodeDisplay({
        lang: 'de',
        generic_name: ' Müsli ',
        generic_name_en: 'Cereal',
        images: { selected: { front: { de: { rev: 42 } } }, front_en: { rev: '../photo' } },
      }),
    ).toEqual({ de: 'Müsli', en: 'Cereal', front_de: '42' });
  });
  it('selects the localized front and label without using arbitrary upstream URLs', () => {
    expect(
      presentation('8076800195033', 'de', 'Spaghettini', { de: 'Nudeln', front_de: '381', front_en: '33' }),
    ).toEqual({
      designation: 'Nudeln',
      imageUrl: 'https://tiles.enduva.de/images/products/807/680/019/5033/front_de.381.200.jpg',
    });
    expect(presentation('40594620', 'en', 'Milk', { en: 'milk', front_de: '../x', front_fr: '55' })).toEqual({
      imageUrl: 'https://tiles.enduva.de/images/products/40594620/front_fr.55.200.jpg',
    });
    expect(presentation('40594620', 'en', 'Milk', null)).toEqual({});
  });
});

it('maps markets and retailer aliases without inferring stores from brands', () => {
  expect(
    barcodeDisplay({
      countries_tags: ['en:austria', 'en:switzerland'],
      stores_tags: ['ALDI Nord', 'de:rewe'],
      stores: 'Aldi Süd, Migros',
      brands: 'Lidl',
    }),
  ).toEqual({ market_AT: '1', market_CH: '1', store_aldi: '1', store_rewe: '1', store_migros: '1' });
});
