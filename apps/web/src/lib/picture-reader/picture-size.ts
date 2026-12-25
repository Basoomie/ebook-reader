/**
 * @license BSD-3-Clause
 * Copyright (c) 2026, ッツ Reader Authors
 * All rights reserved.
 */

import type { PageSize } from './views';

/**
 * A picture's size read from the first bytes of its file (JPEG, PNG, GIF, WebP), without
 * decoding it: the two-page view has to know which pages are wide before they are shown, for
 * every page of the book (lib/picture-reader/views.ts `pairStarts`).
 *
 * `null`: not one of these formats. `'more'`: the size lies further into the file than the
 * bytes given.
 */
export function sizeFromHeader(bytes: Uint8Array): PageSize | null | 'more' {
  const n = bytes.length;
  if (n < 12) return 'more';
  const u16be = (at: number) => (bytes[at] << 8) | bytes[at + 1];
  const u16le = (at: number) => bytes[at] | (bytes[at + 1] << 8);
  const u24le = (at: number) => bytes[at] | (bytes[at + 1] << 8) | (bytes[at + 2] << 16);
  const u32be = (at: number) =>
    bytes[at] * 0x1000000 + ((bytes[at + 1] << 16) | (bytes[at + 2] << 8) | bytes[at + 3]);
  const ascii = (at: number, text: string) => {
    for (let i = 0; i < text.length; i += 1) {
      if (bytes[at + i] !== text.charCodeAt(i)) return false;
    }
    return true;
  };
  const sized = (w: number, h: number): PageSize | null => (w > 0 && h > 0 ? { w, h } : null);

  // PNG: the signature, then the IHDR chunk.
  if (bytes[0] === 0x89 && ascii(1, 'PNG')) {
    if (n < 24) return 'more';
    return sized(u32be(16), u32be(20));
  }
  if (ascii(0, 'GIF8')) return sized(u16le(6), u16le(8));
  if (ascii(0, 'RIFF') && ascii(8, 'WEBP')) {
    if (n < 30) return 'more';
    if (ascii(12, 'VP8 ')) return sized(u16le(26) & 0x3fff, u16le(28) & 0x3fff);
    if (ascii(12, 'VP8L')) {
      const b = [bytes[21], bytes[22], bytes[23], bytes[24]];
      const w = 1 + (((b[1] & 0x3f) << 8) | b[0]);
      const h = 1 + (((b[3] & 0x0f) << 10) | (b[2] << 2) | ((b[1] & 0xc0) >> 6));
      return sized(w, h);
    }
    if (ascii(12, 'VP8X')) return sized(1 + u24le(24), 1 + u24le(27));
    return null;
  }
  // JPEG: the first start-of-frame segment holds the size.
  if (bytes[0] === 0xff && bytes[1] === 0xd8) {
    let at = 2;
    while (at + 4 <= n) {
      if (bytes[at] !== 0xff) return null;
      const marker = bytes[at + 1];
      if (marker === 0xff) {
        at += 1;
        continue;
      }
      // Markers without a length.
      if (marker === 0x01 || (marker >= 0xd0 && marker <= 0xd8)) {
        at += 2;
        continue;
      }
      if (marker === 0xd9 || marker === 0xda) return null;
      const length = u16be(at + 2);
      if (length < 2) return null;
      const frame =
        marker >= 0xc0 && marker <= 0xcf && marker !== 0xc4 && marker !== 0xc8 && marker !== 0xcc;
      if (frame) {
        if (at + 9 > n) return 'more';
        return sized(u16be(at + 7), u16be(at + 5));
      }
      at += 2 + length;
    }
    return 'more';
  }
  return null;
}

const FIRST_READ = 64 * 1024;
const SECOND_READ = 2 * 1024 * 1024;

/**
 * A stored picture's size. Reads the start of the file; a format it does not know (or a size
 * it cannot find) is decoded by the browser where that is possible. Never throws: null when
 * the size cannot be had.
 */
export async function sizeOfBlob(blob: Blob): Promise<PageSize | null> {
  try {
    for (const length of [FIRST_READ, SECOND_READ]) {
      const bytes = new Uint8Array(await blob.slice(0, length).arrayBuffer());
      const found = sizeFromHeader(bytes);
      if (found && found !== 'more') return found;
      if (found === null || blob.size <= length) break;
    }
    if (typeof createImageBitmap === 'function') {
      const bitmap = await createImageBitmap(blob);
      const size = { w: bitmap.width, h: bitmap.height };
      bitmap.close?.();
      return size.w > 0 && size.h > 0 ? size : null;
    }
  } catch {
    // Not a picture the browser can read.
  }
  return null;
}
