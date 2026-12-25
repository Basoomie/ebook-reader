/**
 * @license BSD-3-Clause
 * Copyright (c) 2026, ッツ Reader Authors
 * All rights reserved.
 */

import { describe, expect, it } from 'vitest';
import { sizeFromHeader } from './picture-size';

const bytes = (...parts: (number[] | string)[]) =>
  Uint8Array.from(
    parts.flatMap((p) => (typeof p === 'string' ? [...p].map((c) => c.charCodeAt(0)) : p))
  );
const zeros = (n: number) => new Array<number>(n).fill(0);

describe('a picture’s size from the start of its file', () => {
  it('reads a PNG', () => {
    const png = bytes(
      [0x89],
      'PNG',
      [0x0d, 0x0a, 0x1a, 0x0a],
      [0, 0, 0, 13],
      'IHDR',
      [0, 0, 0x05, 0x78, 0, 0, 0x08, 0x00]
    );
    expect(sizeFromHeader(png)).toEqual({ w: 1400, h: 2048 });
  });

  it('reads a GIF', () => {
    expect(sizeFromHeader(bytes('GIF89a', [0x20, 0x03, 0x58, 0x02], zeros(4)))).toEqual({
      w: 800,
      h: 600
    });
  });

  it('reads a JPEG whose frame comes after other segments', () => {
    const app0 = [0xff, 0xe0, 0x00, 0x10, ...zeros(14)];
    const quant = [0xff, 0xdb, 0x00, 0x05, 1, 2, 3];
    const frame = [0xff, 0xc2, 0x00, 0x11, 8, 0x08, 0x00, 0x05, 0x78, 3, ...zeros(9)];
    expect(sizeFromHeader(bytes([0xff, 0xd8], app0, quant, frame))).toEqual({ w: 1400, h: 2048 });
  });

  it('asks for more of a JPEG whose frame lies further in', () => {
    const big = [0xff, 0xe1, 0xff, 0xf0, ...zeros(40)];
    expect(sizeFromHeader(bytes([0xff, 0xd8], big))).toBe('more');
  });

  it('reads the three kinds of WebP', () => {
    const riff = (kind: string, rest: number[]) => bytes('RIFF', zeros(4), 'WEBP', kind, rest);
    // Lossy: chunk size, frame tag, start code, then width and height.
    expect(
      sizeFromHeader(
        riff('VP8 ', [...zeros(4), 0, 0, 0, 0x9d, 0x01, 0x2a, 0x78, 0x05, 0x00, 0x08, ...zeros(4)])
      )
    ).toEqual({ w: 1400, h: 2048 });
    // Lossless: 14 bits of width - 1, then 14 bits of height - 1.
    const w = 1400 - 1;
    const h = 2048 - 1;
    const packed = w | (h << 14);
    expect(
      sizeFromHeader(
        riff('VP8L', [
          ...zeros(4),
          0x2f,
          packed & 0xff,
          (packed >> 8) & 0xff,
          (packed >> 16) & 0xff,
          (packed >> 24) & 0xff,
          ...zeros(6)
        ])
      )
    ).toEqual({ w: 1400, h: 2048 });
    // Extended: the canvas size, each less one, in three bytes.
    expect(
      sizeFromHeader(riff('VP8X', [...zeros(4), 0, 0, 0, 0, 0x77, 0x05, 0, 0xff, 0x07, 0, 0]))
    ).toEqual({ w: 1400, h: 2048 });
  });

  it('says so when the file is none of these', () => {
    expect(sizeFromHeader(bytes('<svg xmlns="http://www.w3.org/2000/svg">'))).toBeNull();
    expect(sizeFromHeader(bytes([1, 2, 3]))).toBe('more');
  });
});
