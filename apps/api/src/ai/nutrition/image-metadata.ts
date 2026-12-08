// Strips metadata from a meal photo before it leaves for the AI provider (task 3.8a, docs/privacy/ai-data-flows.md):
// EXIF (GPS position, capture time, camera and device), XMP, text chunks and comments. Only the container is rewritten;
// the image data is copied byte for byte, so nothing is re-encoded and no image library is needed.
//
// The parsers fail closed: a container they can't walk from start to end (a bad signature, a length out of bounds, a
// missing end marker, trailing bytes) or without any image data (no non-empty JPEG scan, no non-empty PNG IDAT) is
// refused, never sent.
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

const isRst = (marker: number) => marker >= 0xd0 && marker <= 0xd7;

/** JFIF APP0 length field without a thumbnail: itself (2), `JFIF\0` (5), version (2), units (1), density (4), size (2). */
const JFIF_HEADER_LENGTH = 16;

/** APP0 with the JFIF identifier, version, units and density of `fields` (12 bytes) and no thumbnail. */
function minimalJfif(fields: Uint8Array): Uint8Array {
  const out = new Uint8Array(2 + JFIF_HEADER_LENGTH);
  out.set([0xff, 0xe0, 0, JFIF_HEADER_LENGTH]);
  out.set(fields, 4);
  // Thumbnail width and height 0 (the last two bytes stay zero).
  return out;
}

/**
 * JPEG: walks every segment from SOI to EOI, the entropy-coded data after each start of scan included (stuffed
 * `FF 00` and restart markers, with any fill bytes before them, belong to it; any other marker ends it), so segments
 * between the scans of a progressive or multi-scan file are seen too. Drops APP1–APP15 (EXIF, XMP, ICC, maker data)
 * and COM wherever they are. A JFIF APP0 is rewritten to its fixed 16-byte header without a thumbnail (version, units
 * and density kept, thumbnail size 0); any other APP0 is dropped. Bytes after EOI (camera trailers, e.g. a depth map)
 * are dropped, not sent.
 */
function stripJpeg(bytes: Uint8Array): Uint8Array | undefined {
  if (bytes[0] !== 0xff || bytes[1] !== 0xd8) return undefined;
  const parts: Uint8Array[] = [bytes.subarray(0, 2)];
  let offset = 2;
  let scans = 0;
  while (offset + 2 <= bytes.length) {
    if (bytes[offset] !== 0xff) return undefined;
    const marker = bytes[offset + 1]!;
    // Fill bytes before a marker.
    if (marker === 0xff) {
      offset++;
      continue;
    }
    if (marker === 0xd9) {
      if (scans === 0) return undefined;
      parts.push(bytes.subarray(offset, offset + 2));
      return concat(parts);
    }
    // Markers without a length: TEM and stray restart markers. Anything else without a length (a second SOI, `FF 00`
    // outside a scan) is malformed.
    if (marker === 0x01 || isRst(marker)) {
      parts.push(bytes.subarray(offset, offset + 2));
      offset += 2;
      continue;
    }
    if (marker === 0x00 || marker === 0xd8 || offset + 4 > bytes.length) return undefined;
    const length = (bytes[offset + 2]! << 8) | bytes[offset + 3]!;
    const end = offset + 2 + length;
    if (length < 2 || end > bytes.length) return undefined;
    if (marker === 0xe0 && length >= JFIF_HEADER_LENGTH && ascii(bytes, offset + 4, 5) === 'JFIF\0') {
      parts.push(minimalJfif(bytes.subarray(offset + 4, offset + 4 + 12)));
    } else if (!(marker >= 0xe0 && marker <= 0xef) && marker !== 0xfe) {
      parts.push(bytes.subarray(offset, end));
    }
    offset = end;
    if (marker === 0xda) {
      // The scan's entropy-coded data, up to the next marker other than a restart marker.
      let next = offset;
      // Restart markers alone are no image data: a scan counts once it has an entropy-coded byte.
      let data = false;
      for (;;) {
        if (next + 1 >= bytes.length) return undefined;
        if (bytes[next] !== 0xff) {
          data = true;
          next++;
          continue;
        }
        if (bytes[next + 1] === 0x00) {
          data = true;
          next += 2;
          continue;
        }
        // Fill bytes (`FF FF …`) may precede a marker; a restart marker after them still belongs to the scan.
        let marked = next + 1;
        while (marked < bytes.length && bytes[marked] === 0xff) marked++;
        if (marked >= bytes.length) return undefined;
        if (!isRst(bytes[marked]!)) break;
        next = marked + 1;
      }
      if (data) scans++;
      parts.push(bytes.subarray(offset, next));
      offset = next;
    }
  }
  return undefined;
}

const PNG_SIGNATURE = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a];
/**
 * The chunks that are sent: the critical ones, transparency, colour space without an embedded profile, and pixel
 * size. Everything else is dropped: text, EXIF, time, ICC profiles (`iCCP`, like ICC in JPEG), animation and private
 * chunks, which may carry opaque metadata.
 */
const PNG_KEPT = new Set(['IHDR', 'PLTE', 'IDAT', 'IEND', 'tRNS', 'gAMA', 'cHRM', 'sRGB', 'sBIT', 'pHYs']);
const isChunkType = (type: string) => /^[A-Za-z]{4}$/.test(type);
/** Sample count per pixel by IHDR colour type: grey, RGB, palette index, grey + alpha, RGBA. */
const PNG_CHANNELS: ReadonlyMap<number, number> = new Map([
  [0, 1],
  [2, 3],
  [3, 3],
  [4, 2],
  [6, 4],
]);

/**
 * Whether a kept chunk has the length the PNG spec gives it for `colourType`, so no kept chunk can carry extra bytes.
 * `IDAT` is image data of any length.
 */
function validPngLength(type: string, length: number, colourType: number): boolean {
  switch (type) {
    case 'IHDR':
      return length === 13;
    case 'IEND':
      return length === 0;
    case 'sRGB':
      return length === 1;
    case 'gAMA':
      return length === 4;
    case 'cHRM':
      return length === 32;
    case 'pHYs':
      return length === 9;
    case 'sBIT':
      // One byte per channel; a palette image gives the palette's RGB.
      return length === PNG_CHANNELS.get(colourType);
    case 'tRNS':
      // A grey or RGB sample value (2 bytes per channel), or up to one alpha per palette entry; none with alpha.
      return colourType === 0 ? length === 2 : colourType === 2 ? length === 6 : colourType === 3 && length <= 256;
    case 'PLTE':
      return length > 0 && length <= 768 && length % 3 === 0;
    default:
      return true;
  }
}
/** Critical chunks have an uppercase first letter; a decoder can't skip an unknown one. */
const isCritical = (type: string) => type.charCodeAt(0) < 0x61;

/**
 * PNG: copies only the allowlisted chunks. Strict: the signature, `IHDR` first with a known colour type, every chunk
 * within the file with a letter type, every kept chunk with its spec length, no unknown critical chunk, at least one
 * non-empty `IDAT`, an empty `IEND` last and nothing after it. The palette fits the colour type: none for greyscale,
 * required before the data of an indexed image with at most 2^bitDepth entries, and no more `tRNS` alphas than entries.
 */
function stripPng(bytes: Uint8Array): Uint8Array | undefined {
  if (bytes.length < 8 || !PNG_SIGNATURE.every((value, i) => bytes[i] === value)) return undefined;
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const parts: Uint8Array[] = [bytes.subarray(0, 8)];
  let offset = 8;
  let idat = false;
  let colourType = -1;
  let bitDepth = 0;
  /** Entries of the `PLTE` seen so far; 0 before it. */
  let paletteEntries = 0;
  while (offset + 12 <= bytes.length) {
    const length = view.getUint32(offset);
    const type = ascii(bytes, offset + 4, 4);
    const end = offset + 12 + length;
    if (length > 0x7fffffff || end > bytes.length || !isChunkType(type)) return undefined;
    if ((offset === 8) !== (type === 'IHDR')) return undefined;
    if (type === 'IHDR' && length === 13) {
      bitDepth = bytes[offset + 8 + 8]!;
      colourType = bytes[offset + 8 + 9]!;
      if (!PNG_CHANNELS.has(colourType)) return undefined;
    }
    if (PNG_KEPT.has(type) && !validPngLength(type, length, colourType)) return undefined;
    if (type === 'PLTE') {
      if (colourType === 0 || colourType === 4 || paletteEntries > 0) return undefined;
      paletteEntries = length / 3;
      if (colourType === 3 && paletteEntries > 2 ** bitDepth) return undefined;
    }
    // An indexed image's palette precedes its transparency and its data.
    if (type === 'tRNS' && colourType === 3 && length > paletteEntries) return undefined;
    if (type === 'IDAT' && colourType === 3 && paletteEntries === 0) return undefined;
    if (PNG_KEPT.has(type)) parts.push(bytes.subarray(offset, end));
    else if (isCritical(type)) return undefined;
    if (type === 'IDAT' && length > 0) idat = true;
    if (type === 'IEND') return end === bytes.length && idat ? concat(parts) : undefined;
    offset = end;
  }
  return undefined;
}

const isFourCc = (type: string) => /^[\x20-\x7e]{4}$/.test(type);

/**
 * WebP: copies every chunk but `EXIF` and `XMP `, clears their flags in `VP8X` and rewrites the RIFF size. Strict: the
 * RIFF size is the file's, and the chunks (padded to even sizes) fill it exactly.
 */
function stripWebp(bytes: Uint8Array): Uint8Array | undefined {
  if (bytes.length < 20 || ascii(bytes, 0, 4) !== 'RIFF' || ascii(bytes, 8, 4) !== 'WEBP') return undefined;
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  if (8 + view.getUint32(4, true) !== bytes.length) return undefined;
  const parts: Uint8Array[] = [];
  let offset = 12;
  while (offset < bytes.length) {
    if (offset + 8 > bytes.length) return undefined;
    const type = ascii(bytes, offset, 4);
    const size = view.getUint32(offset + 4, true);
    const end = offset + 8 + size + (size % 2);
    if (!isFourCc(type) || end > bytes.length) return undefined;
    if (type === 'VP8X') {
      if (size < 10) return undefined;
      const chunk = bytes.slice(offset, end);
      // Flags: 0x08 EXIF, 0x04 XMP.
      chunk[8] = chunk[8]! & ~0x0c;
      parts.push(chunk);
    } else if (type !== 'EXIF' && type !== 'XMP ') parts.push(bytes.subarray(offset, end));
    offset = end;
  }
  const body = concat(parts);
  const header = new Uint8Array(12);
  header.set(bytes.subarray(0, 12));
  new DataView(header.buffer).setUint32(4, 4 + body.length, true);
  return concat([header, body]);
}
