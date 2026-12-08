// Nutrition label scans (#472) end to end, against a stand-in for the model provider with a recorded answer: "From
// photo" on the new-food form uploads the photo, pre-fills the fields (an unreadable value stays empty), offers the
// Open Food Facts product of the barcode the browser decoded, and nothing is saved until the user saves.
import { once } from 'node:events';
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';

import { consentVersions } from '@enduva/contracts';
import { afterAll, describe, expect, it } from 'vitest';
import { stack, strengthApp, type User } from './strength-app';

/** The model's transcription of a German oat flakes label: fibre blurred, no barcode legible. */
const LABEL = {
  name: 'Kernige Haferflocken',
  brand: 'Kölln',
  basis: 'g',
  valuesPer: '100',
  values: {
    energyKcal: 372,
    energyKj: 1573,
    fat: 7,
    saturatedFat: 1.3,
    carbohydrate: 58.7,
    sugar: 0.7,
    fibre: null,
    protein: 13.5,
    salt: 0.02,
    sodiumMg: null,
  },
  serving: { amount: 40, unit: 'g' },
  barcode: null,
};

/** A JPEG container the API accepts; the stand-in model doesn't look at it. */
const PHOTO = Buffer.from([
  0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10, 0x4a, 0x46, 0x49, 0x46, 0x00, 0x01, 0x01, 0x00, 0x00, 0x01, 0x00, 0x01, 0x00,
  0x00, 0xff, 0xda, 0x00, 0x08, 0x01, 0x01, 0x00, 0x00, 0x3f, 0x00, 0x6c, 0x61, 0x62, 0x65, 0x6c, 0xff, 0xd9,
]);

// The OpenAI Responses API as the API's provider SDK reads it.
const provider = createServer((req, res) => {
  req.resume();
  res.writeHead(200, { 'content-type': 'application/json' }).end(
    JSON.stringify({
      id: 'resp_e2e',
      created_at: 0,
      model: 'e2e-model',
      output: [
        {
          type: 'message',
          role: 'assistant',
          id: 'msg_e2e',
          content: [{ type: 'output_text', text: JSON.stringify(LABEL), annotations: [] }],
        },
      ],
      usage: { input_tokens: 1300, output_tokens: 140 },
    }),
  );
});
provider.listen(0, '127.0.0.1');
await once(provider, 'listening');
afterAll(() => void provider.close());

const app = strengthApp({
  OPENAI_API_KEY: 'e2e',
  OPENAI_BASE_URL: `http://127.0.0.1:${(provider.address() as AddressInfo).port}/v1`,
  AI_MODEL_FAST: 'e2e-model',
  AI_MODEL_SMART: 'e2e-model',
  AI_MODEL_VISION: 'e2e-model',
});

/** The browser "decodes" the seeded Nutella barcode from any photo. */
const BARCODE_DETECTOR = `
  window.BarcodeDetector = class {
    static async getSupportedFormats() { return ['ean_13', 'ean_8', 'upc_a']; }
    async detect() { return [{ rawValue: '3017620422003' }]; }
  };
  window.createImageBitmap = async () => ({ close() {} });
`;

async function consent(user: User, ...purposes: ('health_data' | 'ai_nutrition')[]) {
  for (const purpose of purposes)
    await app.call(user, 'PUT', `/me/consents/${purpose}`, {
      granted: true,
      consentVersion: consentVersions[purpose],
      source: 'web',
    });
}

describe.skipIf(stack === undefined)(
  `nutrition label scan (local Supabase${stack ? '' : ': SKIPPED, not running'})`,
  () => {
    it('pre-fills a new food from a label photo, offers the OFF product and saves only on Save', async () => {
      const user = await app.newUser();
      await consent(user, 'health_data', 'ai_nutrition');
      const { page, errors, close } = await app.open(user);
      await page.addInitScript(BARCODE_DETECTOR);
      await page.goto(`${app.origin()}/nutrition/custom-foods/new`);
      await page.getByRole('heading', { level: 1, name: 'New food' }).waitFor();

      await page.getByLabel('From photo').setInputFiles({ name: 'label.jpg', mimeType: 'image/jpeg', buffer: PHOTO });
      await page.getByText('Filled in from the photo.', { exact: false }).waitFor();
      expect(await page.getByLabel('Name').inputValue()).toBe('Kernige Haferflocken');
      expect(await page.getByLabel('Brand (optional)').inputValue()).toBe('Kölln');
      expect(await page.getByLabel('Energy (kcal)').inputValue()).toBe('372');
      expect(await page.getByLabel('Fat (g)').inputValue()).toBe('7');
      // Blurred on the label: left empty, not guessed.
      expect(await page.getByLabel('Fibre (g)').inputValue()).toBe('');

      const offer = page.getByText('This product is in Open Food Facts: Nutella.');
      await offer.waitFor();
      expect(await page.getByRole('link', { name: 'Use it instead' }).getAttribute('href')).toBe(
        '/nutrition/foods/off/3017620422003',
      );
      // Nothing is saved yet.
      expect(await app.call(user, 'GET', '/custom-foods')).toEqual({ items: [] });

      await page.getByRole('button', { name: 'Save' }).click();
      await page.waitForURL(/\/nutrition\/custom-foods$/);
      const { items } = (await app.call(user, 'GET', '/custom-foods')) as { items: Record<string, unknown>[] };
      expect(items).toMatchObject([
        {
          name: 'Kernige Haferflocken',
          brand: 'Kölln',
          basis: 'g',
          nutrients: { energyKcal: 372, energyKj: 1573, fat: 7, fibre: null, salt: 0.02 },
          servings: [{ unit: 'portion', grams: 40 }],
        },
      ]);
      expect(errors).toEqual([]);
      await close();
    });

    it('asks for the AI consent in German', async () => {
      const user = await app.newUser();
      await consent(user, 'health_data');
      const { page, errors, close } = await app.open(user, 'de-DE');
      await page.goto(`${app.origin()}/nutrition/custom-foods/new`);
      await page.getByLabel('Aus Foto').setInputFiles({ name: 'etikett.jpg', mimeType: 'image/jpeg', buffer: PHOTO });
      await page.getByText('Einwilligung zur „KI-Erkennung von Mahlzeiten“', { exact: false }).waitFor();
      expect(await page.getByLabel('Name').inputValue()).toBe('');
      expect(errors).toEqual([]);
      await close();
    });
  },
);
