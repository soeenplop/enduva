// Inputs of the AI food recognition fixtures (task 3.8a), shared by the unit and e2e tests.
import type { RecognitionInput, RefinementInput } from '../src/ai/prompts/nutrition-recognition.js';

const segment = (marker: number, body: Uint8Array | string) => {
  const data = typeof body === 'string' ? new TextEncoder().encode(body) : body;
  return [0xff, marker, (data.length + 2) >> 8, (data.length + 2) & 0xff, ...data];
};

/**
 * A stand-in meal photo: a JPEG container with a JFIF header, EXIF with a GPS position and a camera, a comment, a
 * quantisation table and a scan. What reaches the model is `TEST_PHOTO_STRIPPED`; its SHA-256 is in the recording.
 */
export const TEST_PHOTO = Uint8Array.from([
  0xff,
  0xd8,
  ...segment(0xe0, 'JFIF\0\x01\x01\0\0\x01\0\x01\0\0'),
  ...segment(0xe1, 'Exif\0\0GPS 52.5200N 13.4050E iPhone 17 Pro 2026:12:08 12:30:00'),
  ...segment(0xfe, 'Lunch at home'),
  ...segment(0xdb, '\0enduva-test-quantisation-table'),
  ...segment(0xda, '\x01\x01\0\0\x3f\0'),
  ...new TextEncoder().encode('enduva-test-meal-photo-scan'),
  0xff,
  0xd9,
]);

/** `TEST_PHOTO` without its EXIF and comment. */
export const TEST_PHOTO_STRIPPED = Uint8Array.from([
  0xff,
  0xd8,
  ...segment(0xe0, 'JFIF\0\x01\x01\0\0\x01\0\x01\0\0'),
  ...segment(0xdb, '\0enduva-test-quantisation-table'),
  ...segment(0xda, '\x01\x01\0\0\x3f\0'),
  ...new TextEncoder().encode('enduva-test-meal-photo-scan'),
  0xff,
  0xd9,
]);

export const AUFLAUF: Record<'de' | 'en', RecognitionInput> = {
  de: { text: 'Auflauf mit Salat', photo: null },
  en: { text: 'Pasta bake with salad', photo: null },
};

/** The first estimates' items as the refinement sees them, and the answers given (cheese: lots, a big plate). */
export const AUFLAUF_REFINEMENT: Record<'de' | 'en', RefinementInput> = {
  de: {
    text: 'Auflauf mit Salat',
    items: [
      { name: 'Nudelauflauf', grams: 350 },
      { name: 'Gemischter Salat', grams: 100 },
      { name: 'Salatdressing (Essig-Öl)', grams: 20 },
    ],
    answers: [
      { question: 'War Käse auf dem Auflauf? Wenn ja, wie viel?', answer: 'Viel Käse' },
      { question: 'Wie groß war die Portion Auflauf?', answer: 'Großer Teller' },
    ],
  },
  en: {
    text: 'Pasta bake with salad',
    items: [
      { name: 'Pasta bake', grams: 350 },
      { name: 'Mixed salad', grams: 100 },
      { name: 'Salad dressing (vinaigrette)', grams: 20 },
    ],
    answers: [
      { question: 'Was there cheese on top? If so, how much?', answer: 'Lots of cheese' },
      { question: 'How big was the portion of pasta bake?', answer: 'Large plate' },
    ],
  },
};
