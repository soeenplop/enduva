// Inputs of the AI food recognition fixtures (task 3.8a), shared by the unit and e2e tests.
import type { RecognitionInput, RefinementInput } from '../src/ai/prompts/nutrition-recognition.js';

/** A stand-in meal photo: the JPEG signature, then a marker. Its SHA-256 is in the photo recording. */
export const TEST_PHOTO = Uint8Array.from([
  0xff,
  0xd8,
  0xff,
  0xe0,
  ...new TextEncoder().encode('enduva-test-meal-photo'),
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
