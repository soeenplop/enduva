import * as z from 'zod';

import { AiRecognitionNutrients } from './ai.js';

// Nutrition label scans (#472): a photo of a package's nutrition facts table pre-fills the custom-food form. The photo
// goes through a signed upload into the private meal-photo bucket like a 3.8a recognition; the scan reads it once
// (synchronously, the user waits) and deletes it. Nothing is saved: the user reviews the values and saves the custom
// food through the custom-food API. What the model can't read stays `null`; it never estimates.

export const NutritionLabelScanUpload = z
  .object({
    id: z.uuid().meta({ description: 'The scan; submit it after the upload' }),
    upload: z.object({
      url: z.url().meta({ description: 'Send the photo with `PUT` to this URL, as the raw body. Single use' }),
      maxBytes: z.int().meta({ description: 'Largest photo Storage accepts' }),
      contentTypes: z.array(z.string()).meta({ description: 'The `Content-Type`s Storage accepts' }),
    }),
  })
  .meta({ id: 'NutritionLabelScanUpload' });
export type NutritionLabelScanUpload = z.output<typeof NutritionLabelScanUpload>;

export const NutritionLabel = z
  .object({
    name: z.string().nullable().meta({ description: 'The product name as printed, if visible' }),
    brand: z.string().nullable().meta({ description: 'The brand as printed, if visible' }),
    // Nullable enum fields use their value lists inline: a nullable `$ref` becomes `anyOf`, which Swift drops.
    basis: z
      .enum(['g', 'ml'])
      .nullable()
      .meta({ description: 'Whether the values are per 100 g or per 100 ml; `null` if the label doesn’t say' }),
    nutrients: AiRecognitionNutrients.meta({
      description: 'Per 100 g or ml, as printed (or converted from a printed serving); `null`: not readable',
    }),
    serving: z
      .object({ amount: z.number().gt(0), unit: z.enum(['g', 'ml']) })
      .nullable()
      .meta({ description: 'The serving size, if printed' }),
    barcode: z
      .string()
      .nullable()
      .meta({ description: 'The barcode digits, if visible and a valid GTIN (EAN-8, UPC-A, EAN-13, GTIN-14)' }),
    prompt: z.string().meta({ description: 'The prompt that read it, `<id>@<version>`' }),
    model: z.string().meta({ description: 'The model that read it' }),
  })
  .meta({ id: 'NutritionLabel' });
export type NutritionLabel = z.output<typeof NutritionLabel>;
