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
    dishes: [],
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
    dishes: [],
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

/** Dishes (#612): the descriptions of the dish recordings, by recording name. */
export const DISH_INPUTS = {
  'nutrition-recognition-dish-de': {
    locale: 'de',
    input: { text: 'Spaghetti Bolognese, ich habe die Hälfte gegessen', photo: null },
  },
  'nutrition-recognition-two-dishes-en': {
    locale: 'en',
    input: { text: 'Tomato soup as a starter, then chicken curry with rice', photo: null },
  },
  'nutrition-recognition-dish-items-de': {
    locale: 'de',
    input: { text: 'Chili con Carne mit einem Brötchen und einer Cola', photo: null },
  },
  'nutrition-recognition-plain-en': { locale: 'en', input: { text: 'Two apples and a natural yoghurt', photo: null } },
} as const satisfies Record<string, { locale: 'de' | 'en'; input: RecognitionInput }>;

/** The two dishes' first estimate as the refinement sees it, and the answer given (a large batch of curry). */
export const TWO_DISHES_REFINEMENT: RefinementInput = {
  text: 'Tomato soup as a starter, then chicken curry with rice',
  dishes: [
    {
      name: 'Tomato soup',
      eatenFraction: null,
      ingredients: [
        { name: 'Tomatoes, canned', grams: 250 },
        { name: 'Vegetable stock', grams: 150 },
        { name: 'Cream', grams: 30 },
      ],
    },
    {
      name: 'Chicken curry with rice',
      eatenFraction: null,
      ingredients: [
        { name: 'Chicken breast, cooked', grams: 150 },
        { name: 'Coconut milk', grams: 100 },
        { name: 'Curry paste', grams: 20 },
        { name: 'Basmati rice, cooked', grams: 200 },
      ],
    },
  ],
  items: [],
  answers: [{ question: 'How large was the entire batch of curry?', answer: 'Large' }],
};
