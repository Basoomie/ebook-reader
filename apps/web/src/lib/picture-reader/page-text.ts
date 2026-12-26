/**
 * @license BSD-3-Clause
 * Copyright (c) 2026, ッツ Reader Authors
 * All rights reserved.
 */

/**
 * Text over the pages (docs/design/picture-reader.md 6, package 2): the app's own page text of
 * a picture book, laid on the printed lines so a dictionary's pointer finds it as it does in a
 * mokuro reader. The server gives it per page of the book's page list (GET /books/:id/ocr/text,
 * storage server `ocr/page-lines.ts`); it is kept on the device with the book's pages.
 *
 * Everything here is rules without a screen: where a line lies and how large its text is
 * (`layBlock`), where a picture is drawn inside its element (`drawnRect`), the page's text in
 * reading order and the search over a book's pages.
 */

export interface PageTextLine {
  /** The line's text. */
  t: string;
  /** The printed line's corners in the picture's pixels; absent: the block's box. */
  q?: number[][];
}

export interface PageTextBlock {
  /** x0, y0, x1, y1 in the picture's pixels. */
  box: number[];
  vertical: boolean;
  /** The printed size of a character in the picture's pixels (0: unknown). */
  size: number;
  lines: PageTextLine[];
}

export interface PageText {
  /** The page's number in the book's page list, from 0. */
  n: number;
  w: number;
  h: number;
  blocks: PageTextBlock[];
}

export interface PageTextInfo {
  id: number;
  kind: string;
  engine: string;
  createdAt: number;
  /** Pages the job read, and how many of them are pages of the list. */
  read: number;
  matched: number;
}

/** The server's answer. `text` null: the book's pages have not been read. */
export interface ServerPageText {
  /** The page list's version the page numbers belong to. */
  version: string;
  text: PageTextInfo | null;
  pages: PageText[];
}

/** As kept on the device. */
export interface StoredPageText extends ServerPageText {
  fetchedAt: number;
}

export const PAGE_TEXT_MODES = ['hover', 'always', 'off'] as const;
export type PageTextMode = (typeof PAGE_TEXT_MODES)[number];

export const PAGE_TEXT_MODE_LABELS: Record<PageTextMode, string> = {
  hover: 'When pointed at or tapped',
  always: 'Always',
  off: 'Off'
};

export function pageTextModeOf(value: unknown): PageTextMode {
  return PAGE_TEXT_MODES.includes(value as PageTextMode) ? (value as PageTextMode) : 'hover';
}

export const PAGE_TEXT_MIN_SIZE_DEFAULT = 0;
export const PAGE_TEXT_MIN_SIZE_MAX = 40;

export function pageTextMinSizeOf(value: unknown): number {
  const n = Math.round(Number(value));
  if (!Number.isFinite(n)) return PAGE_TEXT_MIN_SIZE_DEFAULT;
  return Math.min(PAGE_TEXT_MIN_SIZE_MAX, Math.max(0, n));
}

/** True for an answer of the shape above (anything else from a device's store is dropped). */
export function isPageText(value: unknown): value is ServerPageText {
  const v = value as Partial<ServerPageText> | null;
  return !!v && typeof v.version === 'string' && Array.isArray(v.pages) && 'text' in v;
}

/** The pages' text by page number. */
export function byPage(text: Pick<ServerPageText, 'pages'> | null): Map<number, PageText> {
  return new Map((text?.pages ?? []).map((p) => [p.n, p]));
}

export interface Rect {
  left: number;
  top: number;
  width: number;
  height: number;
}

/** How wide a character is beside a full-width one (Latin letters and digits are narrow). */
function advance(ch: string): number {
  const code = ch.codePointAt(0) ?? 0;
  if (code <= 0x20) return 0.3;
  if (code < 0x2e80 && !(code >= 0xff00 && code <= 0xffef)) return 0.55;
  return 1;
}

/** The length of `text` set at size 1, along its line. */
export function textLength(text: string, vertical: boolean): number {
  let sum = 0;
  for (const ch of text) sum += vertical ? 1 : advance(ch);
  return sum;
}

export interface LaidLine extends Rect {
  text: string;
  /** The text's size in the picture's pixels. */
  size: number;
}

export interface LaidBlock extends Rect {
  vertical: boolean;
  /** Lines in reading order, placed inside the block (left/top from the block's corner). */
  lines: LaidLine[];
}

function boundsOf(q: number[][]): Rect {
  const xs = q.map((p) => p[0]);
  const ys = q.map((p) => p[1]);
  const left = Math.min(...xs);
  const top = Math.min(...ys);
  return { left, top, width: Math.max(...xs) - left, height: Math.max(...ys) - top };
}

/**
 * A bubble as it is laid over the picture, in the picture's pixels: each line on its printed
 * line, its text as large as the print but never longer than the line.
 */
export function layBlock(block: PageTextBlock): LaidBlock {
  const [x0, y0, x1, y1] = block.box;
  const box: Rect = {
    left: x0,
    top: y0,
    width: Math.max(1, x1 - x0),
    height: Math.max(1, y1 - y0)
  };
  const lines = block.lines.map((line): LaidLine => {
    const rect = line.q && line.q.length >= 3 ? boundsOf(line.q) : box;
    const along = block.vertical ? rect.height : rect.width;
    const across = block.vertical ? rect.width : rect.height;
    const length = textLength(line.t, block.vertical) || 1;
    const printed = block.size > 0 ? block.size : across;
    const size = Math.max(1, Math.min(printed, across * 1.2, along / length));
    return {
      text: line.t,
      size,
      left: rect.left - box.left,
      top: rect.top - box.top,
      width: Math.max(1, rect.width),
      height: Math.max(1, rect.height)
    };
  });
  return { ...box, vertical: block.vertical, lines };
}

/**
 * Where a picture is drawn inside its element (CSS `object-fit` and `object-position`; the
 * reader's pictures are fitted by those). All numbers in CSS pixels of the element.
 */
export function drawnRect(
  element: { width: number; height: number },
  natural: { width: number; height: number },
  fit: string,
  position: string
): Rect {
  const { width: bw, height: bh } = element;
  const { width: nw, height: nh } = natural;
  if (!(nw > 0) || !(nh > 0)) return { left: 0, top: 0, width: bw, height: bh };
  let sx = bw / nw;
  let sy = bh / nh;
  if (fit === 'contain') sx = sy = Math.min(sx, sy);
  else if (fit === 'cover') sx = sy = Math.max(sx, sy);
  else if (fit === 'none') sx = sy = 1;
  else if (fit === 'scale-down') sx = sy = Math.min(1, sx, sy);
  const width = nw * sx;
  const height = nh * sy;
  const [px, py] = positionOf(position);
  return {
    left: offsetOf(px, bw - width),
    top: offsetOf(py, bh - height),
    width,
    height
  };
}

type Offset = { percent: number } | { px: number };

function positionOf(position: string): [Offset, Offset] {
  const parts = position.trim().split(/\s+/);
  const one = (part: string | undefined, axis: 'x' | 'y'): Offset => {
    if (!part) return { percent: 50 };
    if (part.endsWith('%')) return { percent: Number.parseFloat(part) || 0 };
    if (part.endsWith('px')) return { px: Number.parseFloat(part) || 0 };
    if (part === 'center') return { percent: 50 };
    if (part === (axis === 'x' ? 'left' : 'top')) return { percent: 0 };
    if (part === (axis === 'x' ? 'right' : 'bottom')) return { percent: 100 };
    return { percent: 50 };
  };
  return [one(parts[0], 'x'), one(parts[1], 'y')];
}

const offsetOf = (offset: Offset, free: number): number =>
  'px' in offset ? offset.px : (free * offset.percent) / 100;

/** A page's text in reading order, one bubble per line. */
export function textOfPage(page: PageText | undefined): string[] {
  return (page?.blocks ?? []).map((b) => b.lines.map((l) => l.t).join(''));
}

/** Characters of the page's text (no spaces), as the reading speed counts them. */
export function pageTextChars(page: PageText | undefined): number {
  let sum = 0;
  for (const bubble of textOfPage(page)) sum += Array.from(bubble.replace(/\s/g, '')).length;
  return sum;
}

/**
 * A page of words as the search reads it: one piece of text per paragraph, the readings over
 * the kanji left out (the words as printed). Never laid over a page: its box is empty.
 */
export function wordPageText(
  n: number,
  blocks: ({ kind: 'text'; runs: (string | { rb: string; rt: string })[] } | { kind: 'picture' })[]
): PageText {
  const out: PageTextBlock[] = [];
  for (const block of blocks) {
    if (block.kind !== 'text') continue;
    const t = block.runs.map((run) => (typeof run === 'string' ? run : run.rb)).join('');
    if (t.trim() === '') continue;
    out.push({ box: [0, 0, 0, 0], vertical: false, size: 0, lines: [{ t }] });
  }
  return { n, w: 0, h: 0, blocks: out };
}

/** A long piece of text cut to what stands around the match (a bubble is shown whole). */
export function hitSnippet(
  hit: Pick<PageTextHit, 'text' | 'start' | 'end'>,
  around = 30,
  whole = 80
): { before: string; match: string; after: string } {
  const before = hit.text.slice(0, hit.start);
  const after = hit.text.slice(hit.end);
  const match = hit.text.slice(hit.start, hit.end);
  if (Array.from(hit.text).length <= whole) return { before, match, after };
  const b = Array.from(before);
  const a = Array.from(after);
  return {
    before: (b.length > around ? '…' : '') + b.slice(-around).join(''),
    match,
    after: a.slice(0, around).join('') + (a.length > around ? '…' : '')
  };
}

export interface PageTextHit {
  /** The page, from 0. */
  n: number;
  /** The bubble's place on the page, from 0. */
  block: number;
  /** The bubble's text and where the match lies in it. */
  text: string;
  start: number;
  end: number;
}

/** Folds what a search should not tell apart: width, case and the kana's two forms. */
export function fold(text: string): string {
  let out = '';
  for (const ch of text.normalize('NFKC').toLowerCase()) {
    const code = ch.codePointAt(0) ?? 0;
    out += code >= 0x30a1 && code <= 0x30f6 ? String.fromCodePoint(code - 0x60) : ch;
  }
  return out;
}

/**
 * Every place the words stand in the book's page text, in reading order (`limit` at most). A
 * match is inside one bubble: bubbles are separate sentences. Spaces in the query are ignored,
 * as the page text has none between Japanese words.
 */
export function searchPageText(
  text: Pick<ServerPageText, 'pages'> | null,
  query: string,
  limit = 200
): PageTextHit[] {
  const wanted = fold(query).replace(/\s+/g, '');
  const hits: PageTextHit[] = [];
  if (!wanted || !text) return hits;
  const pages = [...text.pages].sort((a, b) => a.n - b.n);
  for (const page of pages) {
    const bubbles = textOfPage(page);
    for (let block = 0; block < bubbles.length; block++) {
      // Folded character by character, so a place in the folded text is a place in the text.
      const chars = Array.from(bubbles[block]);
      const folded = chars.map((ch) => {
        const f = fold(ch);
        return /\s/.test(ch) ? '' : f;
      });
      const joined = folded.join('');
      let from = 0;
      for (;;) {
        const at = joined.indexOf(wanted, from);
        if (at < 0) break;
        let start = 0;
        let passed = 0;
        while (start < chars.length && passed + folded[start].length <= at) {
          passed += folded[start].length;
          start += 1;
        }
        let end = start;
        let covered = passed;
        while (end < chars.length && covered < at + wanted.length) {
          covered += folded[end].length;
          end += 1;
        }
        const before = chars.slice(0, start).join('').length;
        hits.push({
          n: page.n,
          block,
          text: bubbles[block],
          start: before,
          end: before + chars.slice(start, end).join('').length
        });
        if (hits.length >= limit) return hits;
        from = at + wanted.length;
      }
    }
  }
  return hits;
}
