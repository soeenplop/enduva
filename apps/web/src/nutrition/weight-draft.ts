export const kgPerPound = 0.45359237;

export type WeightDraft = Readonly<{ text: string; imperial: boolean }>;

// A background profile refresh must never reinterpret a measurement already being typed.
export function editWeight(draft: WeightDraft | null, text: string, imperial: boolean): WeightDraft | null {
  return text === '' ? null : { text, imperial: draft?.imperial ?? imperial };
}

export function kilograms(draft: WeightDraft | null): number {
  return draft ? Number(draft.text.replace(',', '.')) * (draft.imperial ? kgPerPound : 1) : Number.NaN;
}
