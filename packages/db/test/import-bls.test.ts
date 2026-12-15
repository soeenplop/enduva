// The BLS 4.0 importer (task 3.1) on a fixture cut from the real release: 14 foods with the full 418-column header.
import { spawnSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

import { describe, expect, it } from 'vitest';

import {
  checkServings,
  componentValue,
  dataFile,
  englishAliases,
  parseBls,
  readSheet,
  toSql,
} from '../scripts/import-bls.mjs';

const fixture = readFileSync(new URL('fixtures/bls/BLS_4_0_fixture.xlsx', import.meta.url));
const rows = readSheet(dataFile(fixture));
const foods = parseBls(rows);
const servings = JSON.parse(readFileSync(new URL('../seed/bls/servings.json', import.meta.url), 'utf8')) as Record<
  string,
  Record<string, number>
>;

describe('readSheet', () => {
  it('reads the 418-column header and every row', () => {
    expect(rows[0]).toHaveLength(418);
    expect(rows[0]?.slice(0, 4)).toEqual([
      'BLS Code',
      'Lebensmittelbezeichnung',
      'Food name',
      'ENERCJ Energie (Kilojoule) [kJ/100g]',
    ]);
    expect(rows).toHaveLength(15);
  });
});

describe('componentValue', () => {
  it.each([
    [12.5, { value: 12.5 }],
    [0, { value: 0 }],
    ['3,25', { value: 3.25 }],
    ['TR', { value: 0, qualifier: 'TR' }],
    ['<LOD or <LOQ', { value: 0, qualifier: '<LOD or <LOQ' }],
    ['-', undefined],
    [null, undefined],
  ])('reads %j', (cell, expected) => {
    expect(componentValue(cell)).toEqual(expected);
  });

  it('refuses anything else', () => {
    expect(() => componentValue('n.a.')).toThrow(/unexpected value/);
  });
});

describe('parseBls', () => {
  it('skips foods with no recorded nutrients', () => {
    expect(parseBls([rows[0] ?? [], ['B101000', 'Brot', 'Bread']])).toEqual([]);
  });
  it('parses names, nutrients, qualifiers and notes', () => {
    expect(foods).toHaveLength(14);
    const bread = foods.find((food) => food.code === 'B101000');
    expect(bread).toMatchObject({ de: 'Vollkornbrot', en: 'Wholemeal bread', note: null });
    expect(Object.keys(bread?.values ?? {})).toEqual(expect.arrayContaining(['ENERCC', 'ENERCJ', 'PROT625', 'FAT']));
    expect(foods.some((food) => Object.values(food.qualifiers).includes('TR'))).toBe(true);
    expect(foods.find((food) => food.code === 'S151000')?.note).toBe('Enthält Maltotriose (15,9 g/100g)');
  });

  it('leaves missing values out instead of making them 0', () => {
    const counts = foods.map((food) => Object.keys(food.values).length);
    expect(Math.min(...counts)).toBeLessThan(138);
    expect(Math.max(...counts)).toBeLessThanOrEqual(138);
  });

  it('refuses another file', () => {
    expect(() => parseBls([['Code', 'Name', 'Food name']])).toThrow(/not the BLS 4.0 main data file/);
    const header = [...(rows[0] ?? [])];
    header[4] = 'ENERCJ Quelle';
    expect(() => parseBls([header])).toThrow(/unexpected column 4/);
    expect(() => parseBls([rows[0] ?? [], ['b101000', 'x', 'y']])).toThrow(/malformed BLS code/);
    expect(() => parseBls([rows[0] ?? [], rows[1] ?? [], rows[1] ?? []])).toThrow(/duplicate BLS code/);
  });
});

describe('englishAliases', () => {
  it('adds "whole grain" for "wholemeal"', () => {
    expect(englishAliases('Wholemeal rye bread')).toEqual(['Whole grain rye bread']);
    expect(englishAliases('Oat flakes')).toEqual([]);
  });

  it('finds "wholemeal" in any case and keeps the rest of the name', () => {
    expect(englishAliases('Coarse wholemeal rye bread')).toEqual(['Coarse whole grain rye bread']);
    expect(englishAliases('Rye-wholemeal crispbread, WHOLEMEAL')).toEqual(['Rye-whole grain crispbread, WHOLE GRAIN']);
  });
});

describe('the command line', () => {
  it('refuses --apply with --unpinned before reading the source', () => {
    const script = fileURLToPath(new URL('../scripts/import-bls.mjs', import.meta.url));
    const run = spawnSync(process.execPath, [script, '--apply', '--unpinned', '--source', 'does-not-exist.xlsx'], {
      encoding: 'utf8',
      env: { PATH: process.env.PATH ?? '', BLS_DATABASE_URL: 'postgres://nobody@127.0.0.1:1/none' },
    });
    expect(run.status).not.toBe(0);
    expect(run.stderr).toMatch(/--apply refuses --unpinned/);
    expect(run.stderr).not.toMatch(/ENOENT/);
  });
});

describe('servings', () => {
  it('has known units and plausible grams', () => {
    expect(() => checkServings(servings, new Set(Object.keys(servings)))).not.toThrow();
    expect(() => checkServings({ B101000: { bag: 5 } }, new Set(['B101000']))).toThrow(/unknown unit/);
    expect(() => checkServings({ B101000: { slice: 0 } }, new Set(['B101000']))).toThrow(/0 g/);
  });
});

describe('toSql', () => {
  it('matches the committed local seed (supabase/seeds/bls-fixture.sql)', () => {
    const seed = readFileSync(new URL('../../../supabase/seeds/bls-fixture.sql', import.meta.url), 'utf8');
    expect(seed).toContain(`begin;\n\n${toSql(foods, { servings })}\n\ncommit;\n`);
  });

  it('prunes only when asked', () => {
    expect(toSql(foods, { servings })).not.toMatch(/code <> all/);
    expect(toSql(foods, { servings, prune: true })).toMatch(/delete from app\.bls_foods where code <> all/);
  });

  it('quotes text safely', () => {
    const sqlText = toSql([{ code: 'B101000', de: "Bauer's Brot", en: 'x', note: null, values: {}, qualifiers: {} }]);
    expect(sqlText).toContain("'Bauer''s Brot'");
  });
});
