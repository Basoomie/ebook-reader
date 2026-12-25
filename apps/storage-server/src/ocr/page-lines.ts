/**
 * Picture reader, package 2: a book's page text as the reader lays it over the pages.
 *
 * - `blockLines`: a bubble's text on its printed lines. The manga job keeps one reading per
 *   bubble (`lines` is that one string) and mokuro's own lines aside (`mokuro_lines`, one per
 *   printed line, beside `lines_coords`). Where the kept reading is mokuro's own (also after
 *   the job's rule that a vertical run of colons is "…"), its lines are given back; where
 *   another reader's text was kept, it is cut onto the printed lines in proportion to their
 *   length. Measured on a volume the job read on 2026-12-25 (196 pages, 1,309 bubbles): 1,230
 *   keep their own lines, 79 are cut. A block without printed lines (a scan's line, an older
 *   result) keeps its `lines` as they are.
 * - `pageTextFor`: the text of each page of the book's page list (pages/book-pages.ts). The
 *   job's manifest names each read page's picture by its path in the EPUB and its size; a page
 *   of the list gets the text of the picture with the same path and size, so text never lands
 *   on another picture, whatever either side's page numbers are.
 */
import type { BookPages } from '../pages/book-pages';
import type { MokuroDoc } from './ocr-text';

export interface PageTextLine {
  /** The line's text. */
  t: string;
  /** The printed line's four corners in the picture's pixels; absent: the block's box. */
  q?: number[][];
}

export interface PageTextBlock {
  /** x0, y0, x1, y1 in the picture's pixels. */
  box: number[];
  vertical: boolean;
  /** The printed size of a character, in the picture's pixels (0: unknown). */
  size: number;
  lines: PageTextLine[];
}

export interface PageText {
  /** The page's number in the book's page list, from 0. */
  n: number;
  /** The picture's size as the job read it. */
  w: number;
  h: number;
  blocks: PageTextBlock[];
}

type Block = MokuroDoc['pages'][number]['blocks'][number];

const colons = (s: string) => s.replace(/[：:]+/g, '…');

const isQuad = (q: unknown): q is number[][] =>
  Array.isArray(q) &&
  q.length >= 3 &&
  q.every((p) => Array.isArray(p) && p.length >= 2 && p.every((v) => Number.isFinite(v)));

function quadLength(q: number[][], vertical: boolean): number {
  const at = vertical ? 1 : 0;
  const values = q.map((p) => p[at]);
  return Math.max(...values) - Math.min(...values);
}

/** `text` cut into pieces whose lengths are in proportion to `weights` (whole characters). */
export function cutInProportion(text: string, weights: number[]): string[] {
  const chars = Array.from(text);
  const total = weights.reduce((sum, w) => sum + Math.max(0, w), 0);
  const out: string[] = [];
  let used = 0;
  let passed = 0;
  weights.forEach((w, i) => {
    passed += Math.max(0, w);
    const end =
      i === weights.length - 1
        ? chars.length
        : total > 0
          ? Math.round((chars.length * passed) / total)
          : Math.round((chars.length * (i + 1)) / weights.length);
    out.push(chars.slice(used, Math.max(used, end)).join(''));
    used = Math.max(used, end);
  });
  return out;
}

/** A bubble's text on its printed lines (see the top of this file). */
export function blockLines(block: Block): string[] {
  const lines = block.lines.filter((l): l is string => typeof l === 'string');
  const printed = block.mokuro_lines;
  if (!Array.isArray(printed) || printed.some((l) => typeof l !== 'string')) return lines;
  const own = printed as string[];
  if (own.length <= 1 || lines.length === own.length) return lines;
  const text = lines.join('');
  if (text === own.join('')) return own;
  if (block.vertical && text === own.map(colons).join('')) return own.map(colons);
  const coords = Array.isArray(block.lines_coords) ? (block.lines_coords as unknown[]) : [];
  const measured =
    coords.length === own.length && coords.every(isQuad)
      ? (coords as number[][][]).map((q) => quadLength(q, !!block.vertical))
      : [];
  const weights = measured.some((w) => w > 0)
    ? measured
    : own.map((l) => Array.from(l).length || 1);
  return cutInProportion(text, weights);
}

interface ManifestPage {
  file: string;
  path?: string;
  bytes?: number;
}

/** The text of each page of `list` that the job read (pages without bubbles are left out). */
export function pageTextFor(
  doc: MokuroDoc,
  manifest: { pages: ManifestPage[] },
  list: Pick<BookPages, 'pages'>,
): { pages: PageText[]; read: number; matched: number } {
  const byFile = new Map(doc.pages.map((p) => [p.img_path, p]));
  const byPath = new Map<string, { page: MokuroDoc['pages'][number]; bytes?: number }>();
  for (const m of manifest.pages) {
    const page = byFile.get(m.file);
    if (page && typeof m.path === 'string' && !byPath.has(m.path)) {
      byPath.set(m.path, { page, bytes: m.bytes });
    }
  }
  const pages: PageText[] = [];
  let matched = 0;
  list.pages.forEach((p, n) => {
    if (p.kind !== 'picture') return;
    const found = byPath.get(p.path);
    if (!found || (found.bytes !== undefined && found.bytes !== p.bytes)) return;
    matched += 1;
    const blocks: PageTextBlock[] = [];
    for (const b of found.page.blocks) {
      if (!Array.isArray(b.box) || b.box.length < 4) continue;
      const texts = blockLines(b);
      const coords = Array.isArray(b.lines_coords) ? (b.lines_coords as unknown[]) : [];
      const placed = coords.length === texts.length && coords.every(isQuad);
      const lines = texts
        .map((t, i): PageTextLine => (placed ? { t, q: coords[i] as number[][] } : { t }))
        .filter((l) => l.t.trim() !== '');
      if (lines.length === 0) continue;
      blocks.push({
        box: b.box.slice(0, 4),
        vertical: !!b.vertical,
        size: typeof b.font_size === 'number' && b.font_size > 0 ? b.font_size : 0,
        lines,
      });
    }
    if (blocks.length === 0) return;
    pages.push({
      n,
      w: Number(found.page.img_width) || 0,
      h: Number(found.page.img_height) || 0,
      blocks,
    });
  });
  return { pages, read: doc.pages.length, matched };
}
