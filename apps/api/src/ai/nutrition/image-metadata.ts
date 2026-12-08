// Strips metadata from a meal photo before it leaves for the AI provider (task 3.8a, docs/privacy/ai-data-flows.md):
// EXIF (GPS position, capture time, camera and device), XMP, text chunks and comments. Only the container is rewritten;
// the image data is copied byte for byte, so nothing is re-encoded and no image library is needed.
//
// Orientation lives in EXIF, so it goes too: a photo taken sideways reaches the model sideways, which a vision model
// reads well enough to recognise food. Clients that want an upright image normalise the orientation before upload.

/** The photo without its metadata, or `undefined` if its container is malformed. */
export function stripImageMetadata(bytes: Uint8Array, mediaType: string): Uint8Array | undefined {
  switch (mediaType) {
    case 'image/jpeg':
      return stripJpeg(bytes);
    case 'image/png':
      return stripPng(bytes);
    case 'image/webp':
      return stripWebp(bytes);
    default:
      return undefined;
  }
}

const concat = (parts: readonly Uint8Array[]) => {
  const out = new Uint8Array(parts.reduce((sum, part) => sum + part.length, 0));
  let offset = 0;
  for (const part of parts) {
    out.set(part, offset);
    offset += part.length;
  }
  return out;
};
const ascii = (bytes: Uint8Array, start: number, length: number) =>
  String.fromCharCode(...bytes.subarray(start, start + length));

/**
 * JPEG: keeps every segment up to the scan but APP1–APP15 (EXIF, XMP, ICC, maker data) and COM, and APP0 only as JFIF.
 * From the start of scan on, the entropy-coded data and what follows are copied as they are.
 */
function stripJpeg(bytes: Uint8Array): Uint8Array | undefined {
  if (bytes[0] !== 0xff || bytes[1] !== 0xd8) return undefined;
  const parts: Uint8Array[] = [bytes.subarray(0, 2)];
  let offset = 2;
  while (offset + 4 <= bytes.length) {
    if (bytes[offset] !== 0xff) return undefined;
    const marker = bytes[offset + 1]!;
    // Fill bytes before a marker.
    if (marker === 0xff) {
      offset++;
      continue;
    }
    // Start of scan: the rest is image data.
    if (marker === 0xda) {
      parts.push(bytes.subarray(offset));
      return concat(parts);
    }
    const length = (bytes[offset + 2]! << 8) | bytes[offset + 3]!;
    const end = offset + 2 + length;
    if (length < 2 || end > bytes.length) return undefined;
    const jfif = marker === 0xe0 && ascii(bytes, offset + 4, 5) === 'JFIF\0';
    const metadata = (marker >= 0xe0 && marker <= 0xef && !jfif) || marker === 0xfe;
    if (!metadata) parts.push(bytes.subarray(offset, end));
    offset = end;
  }
  return undefined;
}

const PNG_SIGNATURE = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a];
/** Text, EXIF and timestamp chunks. */
const PNG_METADATA = new Set(['eXIf', 'tEXt', 'iTXt', 'zTXt', 'tIME']);

/** PNG: copies every chunk up to `IEND` but the metadata ones. */
function stripPng(bytes: Uint8Array): Uint8Array | undefined {
  if (!PNG_SIGNATURE.every((value, i) => bytes[i] === value)) return undefined;
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const parts: Uint8Array[] = [bytes.subarray(0, 8)];
  let offset = 8;
  while (offset + 12 <= bytes.length) {
    const length = view.getUint32(offset);
    const type = ascii(bytes, offset + 4, 4);
    const end = offset + 12 + length;
    if (end > bytes.length) return undefined;
    if (!PNG_METADATA.has(type)) parts.push(bytes.subarray(offset, end));
    if (type === 'IEND') return concat(parts);
    offset = end;
  }
  return undefined;
}

/** WebP: copies every chunk but `EXIF` and `XMP `, clears their flags in `VP8X` and rewrites the RIFF size. */
function stripWebp(bytes: Uint8Array): Uint8Array | undefined {
  if (ascii(bytes, 0, 4) !== 'RIFF' || ascii(bytes, 8, 4) !== 'WEBP') return undefined;
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const riffEnd = Math.min(8 + view.getUint32(4, true), bytes.length);
  const parts: Uint8Array[] = [];
  let offset = 12;
  while (offset + 8 <= riffEnd) {
    const type = ascii(bytes, offset, 4);
    const size = view.getUint32(offset + 4, true);
    const end = offset + 8 + size + (size % 2);
    if (offset + 8 + size > riffEnd) return undefined;
    if (type === 'VP8X') {
      const chunk = bytes.slice(offset, Math.min(end, riffEnd));
      // Flags: 0x08 EXIF, 0x04 XMP.
      chunk[8] = chunk[8]! & ~0x0c;
      parts.push(chunk);
    } else if (type !== 'EXIF' && type !== 'XMP ') parts.push(bytes.subarray(offset, Math.min(end, riffEnd)));
    offset = end;
  }
  if (offset < riffEnd) return undefined;
  const body = concat(parts);
  const header = new Uint8Array(12);
  header.set(bytes.subarray(0, 12));
  new DataView(header.buffer).setUint32(4, 4 + body.length, true);
  return concat([header, body]);
}
