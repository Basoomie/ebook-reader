/**
 * @license BSD-3-Clause
 * Copyright (c) 2026, ッツ Reader Authors
 * All rights reserved.
 */

import type { PageDirection, PageSpread } from './page-list';

/**
 * The picture reader's views (docs/design/picture-reader.md 5.1; package 3): one page, two
 * pages, one continuous strip, wide pages split in two, the zoom and the look. Rules only: no
 * Svelte, no DOM. The reader (components/picture-reader/picture-reader.svelte) draws them.
 */

export const PICTURE_VIEWS = ['single', 'double', 'strip'] as const;
export type PictureView = (typeof PICTURE_VIEWS)[number];
/** What Settings and a book's own choice hold: a view, or "auto" (by the screen and the book). */
export type PictureViewChoice = PictureView | 'auto';

export const PICTURE_VIEW_LABELS: Record<PictureViewChoice, string> = {
  auto: 'Automatic',
  single: 'One page',
  double: 'Two pages',
  strip: 'Continuous'
};

export function viewChoiceOf(value: unknown): PictureViewChoice {
  return value === 'single' || value === 'double' || value === 'strip' ? value : 'auto';
}

/** A picture's own size in pixels. */
export interface PageSize {
  w: number;
  h: number;
}

/** A picture wider than tall by this much is two pages scanned as one (a spread). */
export const WIDE_RATIO = 1.1;
/** A picture this many times taller than wide is a piece of a long strip (a webtoon). */
export const STRIP_RATIO = 2.5;

export function isWide(size: PageSize | null | undefined): boolean {
  return !!size && size.h > 0 && size.w / size.h >= WIDE_RATIO;
}

/** Most of the pictures whose size is known are pieces of a long strip (three known at least). */
export function looksLikeStrip(sizes: readonly (PageSize | null | undefined)[]): boolean {
  let known = 0;
  let long = 0;
  for (const size of sizes) {
    if (!size || !(size.w > 0)) continue;
    known += 1;
    if (size.h / size.w >= STRIP_RATIO) long += 1;
  }
  return known >= 3 && long / known >= 0.6;
}

/**
 * The view a choice gives. Automatic: a long-strip book reads as one strip; any other book
 * shows two pages on a screen wider than tall and one page on a tall one.
 */
export function resolveView(
  choice: PictureViewChoice,
  screen: { width: number; height: number },
  stripBook: boolean
): PictureView {
  if (choice !== 'auto') return choice;
  if (stripBook) return 'strip';
  return screen.width > screen.height ? 'double' : 'single';
}

// ---------------------------------------------------------------------------
// Two pages
// ---------------------------------------------------------------------------

export interface PairFacts {
  count: number;
  /** A page of words always stands alone. */
  isText(page: number): boolean;
  /** Wide (a spread already): true; not known yet: undefined, taken as not wide. */
  wide(page: number): boolean | undefined;
  /** The file's own word on where the page lies in a spread, when it has one. */
  spread(page: number): PageSpread | undefined;
}

/**
 * Which pages share a screen in the two-page view: `starts[n]` is the first page of the
 * screen page n is on (so a page stands alone when neither neighbour shares its start).
 *
 * The cover stands alone unless `shift` (for a book whose pairs are off by one). A page of
 * words, a wide picture and a page the file calls the middle of a spread stand alone. A page
 * the file puts on the side a spread ends on never starts a pair, and one it puts on the side
 * a spread starts on never ends one: in a right-to-left book a spread starts on the right.
 * After a page that stands alone the pairing goes on from the next page, so a wide picture
 * in the middle of a book does not put every later pair off by one.
 */
export function pairStarts(facts: PairFacts, direction: PageDirection, shift: boolean): number[] {
  const starts = new Array<number>(Math.max(0, facts.count));
  const firstSide: PageSpread = direction === 'rtl' ? 'right' : 'left';
  const secondSide: PageSpread = direction === 'rtl' ? 'left' : 'right';
  const alone = (n: number) =>
    facts.isText(n) || facts.wide(n) === true || facts.spread(n) === 'center';
  let n = 0;
  while (n < facts.count) {
    const next = n + 1;
    const pairs =
      next < facts.count &&
      !(n === 0 && !shift) &&
      !alone(n) &&
      !alone(next) &&
      // Shifted, the file's left and right are not followed: the switch is also the remedy
      // for a file whose sides are wrong, and the pairs then simply start at the cover.
      (shift || (facts.spread(n) !== secondSide && facts.spread(next) !== firstSide));
    starts[n] = n;
    if (pairs) {
      starts[next] = n;
      n += 2;
    } else {
      n += 1;
    }
  }
  return starts;
}

/** The pages on the screen that holds `page`: one or two, in reading order. */
export function screenPages(starts: readonly number[], page: number): number[] {
  const first = starts[page] ?? page;
  return starts[first + 1] === first ? [first, first + 1] : [first];
}

/**
 * What a move from the screen starting at `from` to the one starting at `to` counts for the
 * reading timer: the pages of the screen left when it is the very next screen (back: those of
 * the screen gone back to, taken off), nothing for a jump. `lengthOf` gives a screen's pages.
 */
export function screenTurnCount(
  from: number,
  to: number,
  lengthOf: (first: number) => number,
  charsOf: (page: number) => number
): { pages: number; chars: number } {
  const sum = (first: number, length: number) => {
    let chars = 0;
    for (let p = first; p < first + length; p += 1) chars += Math.max(0, charsOf(p));
    return chars;
  };
  const left = Math.max(1, lengthOf(from));
  if (to === from + left) return { pages: left, chars: sum(from, left) };
  const back = Math.max(1, lengthOf(to));
  if (from === to + back) return { pages: -back, chars: -sum(to, back) };
  return { pages: 0, chars: 0 };
}

// ---------------------------------------------------------------------------
// Zoom
// ---------------------------------------------------------------------------

export const ZOOM_MIN = 1;
export const ZOOM_MAX = 5;
/** The steps of the keys, the buttons, a double tap and every zoom on an E-ink screen. */
export const ZOOM_STEPS = [1, 1.5, 2, 3, 4, 5] as const;

export function clampZoom(zoom: number): number {
  if (!Number.isFinite(zoom)) return ZOOM_MIN;
  return Math.min(ZOOM_MAX, Math.max(ZOOM_MIN, zoom));
}

/** The next step up (`by` 1) or down (-1) from any zoom. */
export function zoomStep(zoom: number, by: 1 | -1): number {
  const at = clampZoom(zoom);
  if (by > 0) return ZOOM_STEPS.find((s) => s > at + 0.001) ?? ZOOM_MAX;
  return [...ZOOM_STEPS].reverse().find((s) => s < at - 0.001) ?? ZOOM_MIN;
}

/** The step nearest to a zoom (an E-ink screen never shows a zoom in between). */
export function nearestZoomStep(zoom: number): number {
  const at = clampZoom(zoom);
  let best: number = ZOOM_STEPS[0];
  for (const step of ZOOM_STEPS) if (Math.abs(step - at) < Math.abs(best - at)) best = step;
  return best;
}

// ---------------------------------------------------------------------------
// The look
// ---------------------------------------------------------------------------

export const DIM_MAX = 80;

export function dimOf(value: unknown): number {
  const n = Math.round(Number(value));
  if (!Number.isFinite(n)) return 0;
  return Math.min(DIM_MAX, Math.max(0, n));
}

/** The CSS filter of a page's picture, or '' for none. `dim` in percent. */
export function lookFilter(look: {
  invert: boolean;
  greyscale: boolean;
  dim: number;
  blurred: boolean;
}): string {
  const parts: string[] = [];
  if (look.invert) parts.push('invert(1)');
  if (look.greyscale) parts.push('grayscale(1)');
  const dim = dimOf(look.dim);
  if (dim > 0) parts.push(`brightness(${(100 - dim) / 100})`);
  if (look.blurred) parts.push('blur(28px)');
  return parts.join(' ');
}

// ---------------------------------------------------------------------------
// A book's own view (per device)
// ---------------------------------------------------------------------------

/** What a book keeps for itself on this device; a field left out follows the settings. */
export interface BookView {
  view?: PictureView;
  direction?: PageDirection;
  /** One-page view: a wide picture is shown as two pages, half by half. */
  split?: boolean;
  /** Two-page view: the pairs start one page earlier (the cover is not alone). */
  shift?: boolean;
}

const BOOK_VIEWS_KEY = 'pictureBookViews';
const BOOK_VIEWS_KEPT = 500;

type StoredViews = Record<string, BookView & { at: number }>;

function readAll(storage: Pick<Storage, 'getItem'>): StoredViews {
  try {
    const parsed = JSON.parse(storage.getItem(BOOK_VIEWS_KEY) || '{}');
    return parsed && typeof parsed === 'object' && !Array.isArray(parsed) ? parsed : {};
  } catch {
    return {};
  }
}

function clean(view: BookView): BookView {
  const out: BookView = {};
  if (view.view === 'single' || view.view === 'double' || view.view === 'strip') {
    out.view = view.view;
  }
  if (view.direction === 'rtl' || view.direction === 'ltr') out.direction = view.direction;
  if (view.split === true) out.split = true;
  if (view.shift === true) out.shift = true;
  return out;
}

export function readBookView(storage: Pick<Storage, 'getItem'>, bookId: string): BookView {
  const found = readAll(storage)[bookId];
  return found && typeof found === 'object' ? clean(found) : {};
}

/** Keeps a book's view; an empty one is forgotten. The newest 500 books are kept. */
export function writeBookView(
  storage: Pick<Storage, 'getItem' | 'setItem'>,
  bookId: string,
  view: BookView,
  now = Date.now()
): void {
  const all = readAll(storage);
  const kept = clean(view);
  if (Object.keys(kept).length) all[bookId] = { ...kept, at: now };
  else delete all[bookId];
  const ids = Object.keys(all);
  if (ids.length > BOOK_VIEWS_KEPT) {
    ids
      .sort((a, b) => (all[a].at || 0) - (all[b].at || 0))
      .slice(0, ids.length - BOOK_VIEWS_KEPT)
      .forEach((id) => delete all[id]);
  }
  try {
    storage.setItem(BOOK_VIEWS_KEY, JSON.stringify(all));
  } catch {
    // A full or closed storage: the view holds for this visit only.
  }
}
