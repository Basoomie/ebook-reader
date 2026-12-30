/**
 * What the check of the suggested tags (confirm.ts) sees of a book: the book itself, whatever its
 * library or language.
 *
 * A picture book: `pages` of its pages, the first ones and the rest spread evenly to the end, eight
 * to a sheet. A text book: `words` of its text, half from the start and the rest in passages spread
 * evenly to the end. The page list and the picture-book rule are the reader's (pages/book-pages.ts).
 */
import fs from 'fs/promises';
import path from 'path';
import sharp from 'sharp';
import type { ReadOnlyOpener } from '../../migration/zip-read';
import { ZipFile } from '../../migration/zip-read';
import {
  DEFAULT_PICTURE_RULE,
  isPictureBook,
  readBookPages,
  type PicturePage,
  type PictureRule,
} from '../../pages/book-pages';
import { xhtmlText } from '../file-metadata';

// One core at a time and nothing kept, as the thumbnails.
sharp.concurrency(1);
sharp.cache(false);

export interface LookSize {
  pages: number;
  words: number;
}
export const DEFAULT_LOOK: LookSize = { pages: 24, words: 12_000 };

export type BookLook =
  | {
      kind: 'pages';
      /** The sheets' files, in order. */
      sheets: string[];
      /** The page numbers on each sheet, in reading order (1 = the book's first page). */
      shown: number[][];
      of: number;
    }
  | { kind: 'text'; text: string; words: number; of: number };

const PER_SHEET = 8;
const PER_ROW = 4;
const CELL = { width: 470, height: 680, gap: 4 };
const SHEET = {
  width: PER_ROW * (CELL.width + CELL.gap),
  height: (PER_SHEET / PER_ROW) * (CELL.height + CELL.gap),
};
const MAX_PICTURE = 64 * 1024 * 1024;
/** Passages the second half of the words is taken from. */
const PASSAGES = 8;

/** Which pages are shown (0-based): the first ten of 24 (the same share of any number), then even steps. */
export function pickPages(total: number, want: number): number[] {
  if (total <= want) return [...Array(total).keys()];
  const first = Math.round((want * 10) / 24);
  const rest = want - first;
  const out = [...Array(first).keys()];
  for (let k = 0; k < rest; k++)
    out.push(first + Math.floor(((total - 1 - first) * k) / Math.max(1, rest - 1)));
  return [...new Set(out)];
}

/** A text's words; where a language writes no spaces, two letters count as one word. */
const wordsOf = (text: string): { list: string[]; join: string } => {
  const spaced = text.split(/\s+/).filter(Boolean);
  if (spaced.length * 12 >= text.length) return { list: spaced, join: ' ' };
  return { list: text.replace(/\s+/g, ' ').match(/[\s\S]{1,2}/gu) ?? [], join: '' };
};

export function sampleText(
  text: string,
  want: number,
): { text: string; words: number; of: number } {
  const { list, join } = wordsOf(text);
  if (list.length <= want) return { text: list.join(join), words: list.length, of: list.length };
  const first = Math.floor(want / 2);
  const each = Math.floor((want - first) / PASSAGES);
  const parts = [list.slice(0, first).join(join)];
  const span = list.length - first - each;
  for (let k = 0; k < PASSAGES; k++) {
    const at = first + Math.floor((span * (k + 1)) / PASSAGES);
    parts.push(list.slice(at, at + each).join(join));
  }
  return { text: parts.join('\n[…]\n'), words: first + each * PASSAGES, of: list.length };
}

async function sheet(zip: ZipFile, pages: PicturePage[], file: string): Promise<void> {
  const cells = [];
  for (const [n, p] of pages.entries()) {
    const entry = zip.get(p.path);
    if (!entry) throw new Error(`Page picture not found: ${p.path}`);
    const { data, info } = await sharp(await zip.readBytes(entry, MAX_PICTURE))
      .rotate()
      .flatten({ background: '#fff' })
      .resize({ width: CELL.width, height: CELL.height, fit: 'inside', withoutEnlargement: true })
      .toColourspace('srgb')
      .png()
      .toBuffer({ resolveWithObject: true });
    cells.push({
      input: data,
      left: (n % PER_ROW) * (CELL.width + CELL.gap) + Math.floor((CELL.width - info.width) / 2),
      top: Math.floor(n / PER_ROW) * (CELL.height + CELL.gap),
    });
  }
  const rows = Math.ceil(pages.length / PER_ROW);
  const out = await sharp({
    create: {
      width: SHEET.width,
      height: rows * (CELL.height + CELL.gap),
      channels: 3,
      background: '#fff',
    },
  })
    .composite(cells)
    .jpeg({ quality: 80 })
    .toBuffer();
  await fs.writeFile(file, out);
}

/** Reads the book (read only) and writes its sheets to `dir` as `<name>-<n>.jpg`. */
export async function lookAtBook(
  epub: string,
  opener: ReadOnlyOpener,
  dir: string,
  name: string,
  size: LookSize = DEFAULT_LOOK,
  rule: PictureRule = DEFAULT_PICTURE_RULE,
): Promise<BookLook> {
  const zip = await ZipFile.open(epub, opener);
  try {
    const book = await readBookPages(zip);
    if (isPictureBook(book.facts, rule)) {
      const picks = pickPages(book.pages.length, size.pages);
      const pages = picks.flatMap((i) => {
        const p = book.pages[i];
        return p.kind === 'picture' ? [{ at: i + 1, p }] : [];
      });
      const sheets: string[] = [];
      const shown: number[][] = [];
      for (let k = 0; k < pages.length; k += PER_SHEET) {
        const some = pages.slice(k, k + PER_SHEET);
        const file = path.join(dir, `${name}-${sheets.length + 1}.jpg`);
        await sheet(
          zip,
          some.map((x) => x.p),
          file,
        );
        sheets.push(file);
        shown.push(some.map((x) => x.at));
      }
      return { kind: 'pages', sheets, shown, of: book.pages.length };
    }
    const parts: string[] = [];
    for (const p of book.pages) {
      if (p.kind !== 'text') continue;
      const entry = zip.get(p.doc);
      if (entry) parts.push(xhtmlText(await zip.readText(entry)));
    }
    return { kind: 'text', ...sampleText(parts.join('\n'), size.words) };
  } finally {
    await zip.close();
  }
}
