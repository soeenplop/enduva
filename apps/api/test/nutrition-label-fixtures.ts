// Stand-in photos of the nutrition label fixtures (#472): JPEG containers without metadata, so what reaches the model
// is the bytes themselves; their SHA-256 is in the recordings.
const segment = (marker: number, body: string) => {
  const data = new TextEncoder().encode(body);
  return [0xff, marker, (data.length + 2) >> 8, (data.length + 2) & 0xff, ...data];
};

const photo = (scan: string) =>
  Uint8Array.from([
    0xff,
    0xd8,
    ...segment(0xe0, 'JFIF\0\x01\x01\0\0\x01\0\x01\0\0'),
    ...segment(0xdb, '\0enduva-test-quantisation-table'),
    ...segment(0xda, '\x01\x01\0\0\x3f\0'),
    ...new TextEncoder().encode(scan),
    0xff,
    0xd9,
  ]);

/** A German oat flakes package: per 100 g, the fibre value blurred. */
export const LABEL_PHOTO_DE = photo('enduva-test-label-haferflocken-de');
/** A US peanut butter jar: values per serving (2 tbsp, 32 g), sodium instead of salt, no brand or barcode visible. */
export const LABEL_PHOTO_EN = photo('enduva-test-label-peanut-butter-en');
