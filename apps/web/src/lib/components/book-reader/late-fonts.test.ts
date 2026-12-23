/**
 * @license BSD-3-Clause
 * Copyright (c) 2026, ッツ Reader Authors
 * All rights reserved.
 */

import { describe, expect, it } from 'vitest';
import { LateFonts, usesFont, type FontSet } from './late-fonts';

class Face {
  status: FontFaceLoadStatus = 'unloaded';

  loaded: Promise<FontFace>;

  private settle!: { yes: (f: FontFace) => void; no: (e: Error) => void };

  constructor(readonly family: string) {
    this.loaded = new Promise((yes, no) => (this.settle = { yes, no }));
    this.loaded.catch(() => {});
  }

  land(ok = true) {
    this.status = ok ? 'loaded' : 'error';
    if (ok) this.settle.yes(this as unknown as FontFace);
    else this.settle.no(new Error('no file'));
  }
}

function setUp(...families: string[]) {
  const faces = families.map((f) => new Face(f));
  const listeners = new Map<string, () => void>();
  const fonts = {
    forEach: (cb: (f: FontFace) => void) => faces.forEach((f) => cb(f as unknown as FontFace)),
    addEventListener: (type: string, fn: () => void) => listeners.set(type, fn),
    removeEventListener: (type: string) => listeners.delete(type)
  } as FontSet;
  const screen = { at: 0 };
  const landed: (number | undefined)[] = [];
  const late = new LateFonts<number>(
    {
      uses: (family) => usesFont(family, 'Noto Serif JP', 'Noto Sans JP'),
      look: () => screen.at,
      landed: (shown) => landed.push(shown)
    },
    fonts
  );
  return {
    faces,
    screen,
    landed,
    late,
    listeners,
    emit: (type: string) => listeners.get(type)?.()
  };
}

const settled = () => new Promise((resolve) => setTimeout(resolve));

describe('a font that lands after the page was measured', () => {
  it('is reported once, with what the screen showed before it', async () => {
    const t = setUp('"Noto Serif JP"');
    const [serif] = t.faces;
    serif.status = 'loading';
    t.late.measured();
    t.screen.at = 100;
    t.late.note();
    t.screen.at = 250;
    t.late.note();

    serif.land();
    // The browser scrolls by itself before the reader hears of the font.
    expect(t.late.landing).toBe(true);
    t.screen.at = 999;
    t.late.note();
    await settled();
    t.emit('loadingdone');

    expect(t.landed).toEqual([250]);
    expect(t.late.landing).toBe(false);
  });

  it('is found when it was asked for and landed before any event', async () => {
    const t = setUp('Noto Serif JP');
    t.late.measured();
    t.faces[0].land();
    t.emit('loadingdone');
    t.emit('loadingdone');
    expect(t.landed).toEqual([undefined]);
  });

  it('is followed when it is asked for later, like the bold of a chapter', async () => {
    const t = setUp('Noto Serif JP', 'Noto Serif JP');
    const [regular, bold] = t.faces;
    regular.land();
    t.late.measured();
    t.screen.at = 40;
    bold.status = 'loading';
    t.emit('loading');
    bold.land();
    await settled();
    expect(t.landed).toEqual([40]);
  });

  it('reports the next font too, once the page was measured again', async () => {
    const t = setUp('Noto Serif JP', 'Noto Sans JP');
    const [serif, sans] = t.faces;
    serif.status = sans.status = 'loading';
    t.late.measured();
    t.screen.at = 10;
    t.late.note();
    serif.land();
    await settled();
    t.late.measured();
    t.screen.at = 20;
    t.late.note();
    sans.land();
    await settled();
    expect(t.landed).toEqual([10, 20]);
  });
});

describe('nothing is reported', () => {
  it('when every font was there, or the page was measured with it', async () => {
    const t = setUp('Noto Serif JP', 'Noto Sans JP');
    t.faces[0].land();
    t.faces[1].status = 'loading';
    t.late.measured();
    t.faces[1].land();
    t.late.measured();
    await settled();
    t.emit('loadingdone');
    expect(t.landed).toEqual([]);
  });

  it('when the file fails, for the app’s other fonts, or after the reader closed', async () => {
    const t = setUp('Noto Serif JP', 'Shippori Mincho', 'Noto Sans JP');
    for (const face of t.faces) face.status = 'loading';
    t.late.measured();
    t.faces[0].land(false);
    t.faces[1].land();
    await settled();
    t.emit('loadingdone');
    t.late.destroy();
    t.faces[2].land();
    await settled();
    expect(t.landed).toEqual([]);
    expect(t.listeners.size).toBe(0);
  });

  it('before the page was measured', () => {
    const t = setUp('Noto Serif JP');
    t.faces[0].land();
    t.emit('loadingdone');
    expect(t.landed).toEqual([]);
  });
});

it('follows a book’s own font, and the app’s fonts only when the reader uses them', () => {
  expect(usesFont('Klee One', 'Noto Serif JP', 'Noto Sans JP')).toBe(false);
  expect(usesFont('Klee One', 'Klee One', 'Noto Sans JP')).toBe(true);
  expect(usesFont('BookFont', 'Klee One', 'Noto Sans JP')).toBe(true);
});
