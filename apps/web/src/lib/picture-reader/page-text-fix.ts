/**
 * @license BSD-3-Clause
 * Copyright (c) 2026, ッツ Reader Authors
 * All rights reserved.
 */

/**
 * A wrong reading fixed by hand (docs/design/picture-reader.md 6, package 7): the user's own
 * text for one bubble of a picture book's page text. Record kind "page-text-fix", id
 * `<bookId>:<uuid>`, synced like a bookmark.
 *
 * A fix names its bubble by the page's picture (checksum and size, as the page list gives
 * them) and the bubble's box in the picture's pixels: never by a page number or by the
 * reading it was made on. So it stays on its bubble when the book's pages are read again, and
 * when the page list numbers its pages anew. The page text kept on the device and on the
 * server is never changed: the fixes are laid over it when it is shown (`withFixes`), and
 * everything that uses the text (the layer over the page, lookups, Anki, search, the
 * characters counted) takes the result.
 */

import { randomId } from '$lib/functions/secure-context';
import type { LocalRecord } from '$lib/sync/sync-db';
import type { SyncEngine } from '$lib/sync/sync-engine';
import type { PageText, PageTextBlock } from './page-text';

export const PAGE_TEXT_FIX_KIND = 'page-text-fix';
/** The server's limit (kinds.ts MAX_PAGE_TEXT_FIX), in characters. */
export const MAX_PAGE_TEXT_FIX = 2000;
/** How much of two boxes must be shared for them to be the same bubble (0 to 1). */
export const SAME_BUBBLE = 0.5;

export interface Picture {
  crc32: number;
  bytes: number;
}

export interface PageTextFix extends Picture {
  id: string;
  /** x0, y0, x1, y1 in the picture's pixels. */
  box: number[];
  /** The user's text; a line break ends a printed line. */
  text: string;
  /** The reading it replaced. */
  was: string;
  createdAt: number;
  updatedAt: number;
}

const isBox = (v: unknown): v is number[] =>
  Array.isArray(v) && v.length === 4 && v.every((n) => typeof n === 'number' && isFinite(n));

/** A record as a fix; null for a deleted one or one of another shape. */
export function fixOf(record: LocalRecord): PageTextFix | null {
  if (record.kind !== PAGE_TEXT_FIX_KIND || record.deletedAt !== null) return null;
  const d = record.data;
  if (
    typeof d.crc32 !== 'number' ||
    typeof d.bytes !== 'number' ||
    !isBox(d.box) ||
    typeof d.text !== 'string' ||
    !d.text.trim()
  ) {
    return null;
  }
  return {
    id: record.id,
    crc32: d.crc32,
    bytes: d.bytes,
    box: d.box,
    text: d.text,
    was: typeof d.was === 'string' ? d.was : '',
    createdAt: typeof d.createdAt === 'number' ? d.createdAt : record.updatedAt,
    updatedAt: record.updatedAt
  };
}

/** The shared part of two boxes over the area both cover (0: apart, 1: the same box). */
export function overlap(a: readonly number[], b: readonly number[]): number {
  const w = Math.min(a[2], b[2]) - Math.max(a[0], b[0]);
  const h = Math.min(a[3], b[3]) - Math.max(a[1], b[1]);
  if (w <= 0 || h <= 0) return 0;
  const shared = w * h;
  const all = (a[2] - a[0]) * (a[3] - a[1]) + (b[2] - b[0]) * (b[3] - b[1]) - shared;
  return all > 0 ? shared / all : 0;
}

/**
 * The fix of each bubble of a page, by the bubble's number. A fix goes to the one bubble its
 * box fits best (never to two), and only when they share at least `SAME_BUBBLE`; of two fixes
 * for one bubble the newer counts.
 */
export function fixesOfPage(
  blocks: readonly Pick<PageTextBlock, 'box'>[],
  fixes: readonly PageTextFix[]
): Map<number, PageTextFix> {
  const out = new Map<number, PageTextFix>();
  for (const fix of fixes) {
    let best = -1;
    let share = 0;
    blocks.forEach((block, index) => {
      const s = overlap(block.box, fix.box);
      if (s > share) {
        share = s;
        best = index;
      }
    });
    if (best < 0 || share < SAME_BUBBLE) continue;
    const held = out.get(best);
    if (!held || fix.updatedAt > held.updatedAt) out.set(best, fix);
  }
  return out;
}

/** The typed text as lines: trimmed, without empty lines. */
export function typedLines(text: string): string[] {
  return text
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter((l) => l !== '');
}

function lengthOf(q: number[][] | undefined, vertical: boolean): number {
  if (!q || q.length < 3) return 0;
  const values = q.map((p) => p[vertical ? 1 : 0]);
  return Math.max(...values) - Math.min(...values);
}

/**
 * A fix's text on the bubble's printed lines: as typed when it has as many lines as the bubble;
 * else spread over the lines in proportion to their printed length (their old text's length
 * where a line has no place of its own), in whole characters. The server's rule for a reading
 * that no longer splits into its lines (storage server `ocr/page-lines.ts`).
 */
export function linesFor(block: PageTextBlock, text: string): string[] {
  const typed = typedLines(text);
  const count = block.lines.length;
  if (count <= 1) return [typed.join('')];
  if (typed.length === count) return typed;
  const chars = Array.from(typed.join(''));
  const measured = block.lines.map((l) => lengthOf(l.q, block.vertical));
  const weights = measured.every((w) => w > 0)
    ? measured
    : block.lines.map((l) => Array.from(l.t).length || 1);
  const total = weights.reduce((sum, w) => sum + w, 0);
  const out: string[] = [];
  let used = 0;
  let passed = 0;
  weights.forEach((w, i) => {
    passed += w;
    const end = i === count - 1 ? chars.length : Math.round((chars.length * passed) / total);
    out.push(chars.slice(used, Math.max(used, end)).join(''));
    used = Math.max(used, end);
  });
  return out;
}

/** A bubble as "Text of this page" lists it. */
export interface PageTextBubble {
  /** Its lines as shown (with the user's fix, when it has one). */
  lines: string[];
  /** Its lines as the pages were read. */
  reading: string[];
  fixed: boolean;
}

export interface FixedText<T> {
  /** The text with every fix laid in (the same object when no fix applies). */
  text: T;
  /** Per page number: the fixed bubbles' numbers with their fix. */
  fixed: Map<number, Map<number, PageTextFix>>;
}

/**
 * `text` with the book's fixes laid in. `pictureOf` gives a page's picture (undefined for a
 * page of words). Bubbles and lines keep their number and their places; only line texts change.
 */
export function withFixes<T extends { pages: PageText[] }>(
  text: T | null,
  fixes: readonly PageTextFix[],
  pictureOf: (n: number) => Picture | undefined
): FixedText<T | null> {
  const fixed = new Map<number, Map<number, PageTextFix>>();
  if (!text || fixes.length === 0) return { text, fixed };
  const byPicture = new Map<string, PageTextFix[]>();
  for (const fix of fixes) {
    const key = `${fix.crc32}:${fix.bytes}`;
    byPicture.set(key, [...(byPicture.get(key) ?? []), fix]);
  }
  let changed = false;
  const pages = text.pages.map((page) => {
    const picture = pictureOf(page.n);
    const mine = picture ? byPicture.get(`${picture.crc32}:${picture.bytes}`) : undefined;
    if (!mine) return page;
    const found = fixesOfPage(page.blocks, mine);
    if (found.size === 0) return page;
    fixed.set(page.n, found);
    changed = true;
    return {
      ...page,
      blocks: page.blocks.map((block, index) => {
        const fix = found.get(index);
        if (!fix) return block;
        const lines = linesFor(block, fix.text);
        return { ...block, lines: block.lines.map((l, i) => ({ ...l, t: lines[i] ?? '' })) };
      })
    };
  });
  return changed ? { text: { ...text, pages }, fixed } : { text, fixed };
}

/** The book's fixes on this device. */
export async function loadFixes(engine: SyncEngine, bookId: string): Promise<PageTextFix[]> {
  const out: PageTextFix[] = [];
  for (const record of await engine.getForBook(bookId)) {
    const fix = fixOf(record);
    if (fix) out.push(fix);
  }
  return out;
}

export type FixResult = 'saved' | 'removed' | 'same' | 'empty' | 'long' | 'failed';

/**
 * Saves the user's text for a bubble. `block` is the bubble as the reading has it (without
 * any fix), `held` its fix so far. Text equal to the reading takes the fix away; text equal to
 * what is shown changes nothing.
 */
export async function saveFix(
  engine: SyncEngine,
  bookId: string,
  picture: Picture,
  block: PageTextBlock,
  held: PageTextFix | undefined,
  typed: string,
  now = Date.now()
): Promise<FixResult> {
  const lines = typedLines(typed);
  const text = lines.join('\n');
  if (!text) return 'empty';
  if (Array.from(text).length > MAX_PAGE_TEXT_FIX) return 'long';
  const reading = block.lines.map((l) => l.t);
  const sameAsReading =
    lines.join('') === reading.join('') &&
    (lines.length === reading.length
      ? lines.every((l, i) => l === reading[i])
      : lines.length === 1);
  if (sameAsReading) {
    if (!held) return 'same';
    return (await engine.remove(PAGE_TEXT_FIX_KIND, held.id)) ? 'removed' : 'failed';
  }
  if (held && held.text === text) return 'same';
  const saved = await engine.put(
    PAGE_TEXT_FIX_KIND,
    held?.id ?? `${bookId}:${randomId()}`,
    {
      crc32: picture.crc32,
      bytes: picture.bytes,
      box: block.box.slice(0, 4),
      text,
      was: Array.from(reading.join('')).slice(0, MAX_PAGE_TEXT_FIX).join(''),
      createdAt: held?.createdAt ?? now
    },
    { bookId }
  );
  return saved ? 'saved' : 'failed';
}

/** Takes a fix away: the bubble shows its reading again. */
export async function removeFix(engine: SyncEngine, fix: PageTextFix): Promise<FixResult> {
  return (await engine.remove(PAGE_TEXT_FIX_KIND, fix.id)) ? 'removed' : 'failed';
}
