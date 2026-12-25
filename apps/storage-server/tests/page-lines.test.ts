/**
 * Picture reader, package 2: the text over the pages as the server hands it to the reader
 * (src/ocr/page-lines.ts), on three pages of a volume the real job read.
 */
import fs from 'fs';
import os from 'os';
import path from 'path';
import { describe, expect, it } from 'vitest';
import { mokuroForDownload } from '../src/ocr/ocr-download';
import { blockLines, cutInProportion, pageTextFor } from '../src/ocr/page-lines';
import type { MokuroDoc } from '../src/ocr/ocr-text';

const FIXTURE = path.join(__dirname, 'fixtures', 'page-text', 'three-pages.json');
const real = JSON.parse(fs.readFileSync(FIXTURE, 'utf8')) as {
  mokuro: MokuroDoc;
  manifest: { pages: { file: string; path: string; bytes: number }[] };
};
const picture = (p: string, bytes: number) =>
  ({ kind: 'picture', doc: null, path: p, crc32: 1, bytes }) as const;
const listOf = (pages: unknown[]) => ({ pages }) as never;

describe('a bubble on its printed lines', () => {
  it('gives the printed lines back when the kept reading is their own', () => {
    const blocks = real.mokuro.pages[2].blocks;
    expect(blockLines(blocks[0])).toEqual(['あの子誰？', 'めっちゃ可愛い．．．']);
    expect(blockLines(blocks[3])).toEqual(['やっぱお前も', 'そっちじゃん']);
  });

  it('keeps the job’s "…" for a vertical run of colons, line by line', () => {
    expect(blockLines(real.mokuro.pages[2].blocks[1])).toEqual(['あれって', '１年の…']);
  });

  it('cuts another reader’s text onto the printed lines by their length, losing nothing', () => {
    const block = real.mokuro.pages[0].blocks[1];
    const lines = blockLines(block);
    expect(lines).toHaveLength(3);
    expect(lines.join('')).toBe('She have a crush on my elder brother, maybe.');
    // The third printed line is the short "..." at the end: it gets the shortest piece.
    expect(lines[2].length).toBeLessThan(lines[0].length);
    expect(lines[2].length).toBeLessThan(lines[1].length);
  });

  it('leaves a block without printed lines as it is (a scan’s line, an older result)', () => {
    expect(blockLines({ box: [0, 0, 9, 9], lines: ['一行'] })).toEqual(['一行']);
    expect(blockLines({ box: [0, 0, 9, 9], lines: ['a', 'b'], mokuro_lines: ['a', 'b'] })).toEqual([
      'a',
      'b',
    ]);
  });

  it('cuts by whole characters and gives every character to exactly one piece', () => {
    expect(cutInProportion('あいうえおか', [2, 1])).toEqual(['あいうえ', 'おか']);
    expect(cutInProportion('𠮷野家', [1, 1, 1])).toEqual(['𠮷', '野', '家']);
    expect(cutInProportion('ab', [0, 0, 0]).join('')).toBe('ab');
    expect(cutInProportion('', [3, 1])).toEqual(['', '']);
  });
});

describe('the text of the page list’s pages', () => {
  const [a, b, c] = real.manifest.pages;

  it('puts each page’s text on the picture of the same path and size, whatever the numbers', () => {
    // The reader's list has a text page first and the pictures in another order than the job's.
    const list = listOf([
      { kind: 'text', doc: 'intro.xhtml', crc32: 1, bytes: 1, chars: 10 },
      picture(c.path, c.bytes),
      picture(a.path, a.bytes),
      picture('not-read.jpg', 5),
      picture(b.path, b.bytes),
    ]);
    const made = pageTextFor(real.mokuro, real.manifest, list);
    expect(made.read).toBe(3);
    expect(made.matched).toBe(3);
    expect(made.pages.map((p) => p.n)).toEqual([1, 2, 4]);
    expect(made.pages[0].blocks.map((x) => x.lines.map((l) => l.t).join(''))).toEqual([
      'あの子誰？めっちゃ可愛い．．．',
      'あれって１年の…',
      '．．．なんだ',
      'やっぱお前もそっちじゃん',
    ]);
    const first = made.pages[0];
    expect([first.w, first.h]).toEqual([844, 1200]);
    // Every line has its own place: four corners inside the picture.
    for (const line of first.blocks.flatMap((x) => x.lines)) {
      expect(line.q).toHaveLength(4);
      for (const [x, y] of line.q!) {
        expect(x).toBeGreaterThanOrEqual(0);
        expect(x).toBeLessThanOrEqual(844);
        expect(y).toBeGreaterThanOrEqual(0);
        expect(y).toBeLessThanOrEqual(1200);
      }
    }
    expect(first.blocks[0].vertical).toBe(true);
    expect(first.blocks[0].size).toBe(21);
  });

  it('gives no text to a picture that is no longer the one the job read', () => {
    const made = pageTextFor(real.mokuro, real.manifest, listOf([picture(a.path, a.bytes + 1)]));
    expect(made.matched).toBe(0);
    expect(made.pages).toEqual([]);
  });
});

describe('the .mokuro download', () => {
  it('carries each bubble on its printed lines, one text per line place', async () => {
    const dir = fs.mkdtempSync(path.join(fs.realpathSync(os.tmpdir()), 'ttsu-pl-'));
    try {
      fs.writeFileSync(path.join(dir, 'book.mokuro'), JSON.stringify(real.mokuro));
      const out = JSON.parse(
        (await mokuroForDownload(dir, 'Title', 'book-1', null)).toString('utf8'),
      ) as { pages: { blocks: { lines: string[]; lines_coords: unknown[] }[] }[] };
      for (const block of out.pages.flatMap((p) => p.blocks)) {
        expect(block.lines).toHaveLength(block.lines_coords.length);
        expect(block).not.toHaveProperty('mokuro_lines');
      }
      expect(out.pages[2].blocks[1].lines).toEqual(['あれって', '１年の…']);
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });
});
