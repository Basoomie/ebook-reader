/**
 * @license BSD-3-Clause
 * Copyright (c) 2026, ッツ Reader Authors
 * All rights reserved.
 */

/**
 * Store ratings on the book page and the Library cards (2026-11-25, docs/design/store-ratings.md):
 * what other readers thought, from the stores the book's links point at. The book page shows one
 * summary line, stars and a number (design 2026-11-25, the user's choice of the redesign's
 * option A: the earlier numbers-only line crowded the page); your own rating sits beside it as
 * "You ★ 3". Elsewhere a number, how many rated it and the store's name.
 *
 * - The pooled figure (Amazon and BOOK☆WALKER together, weighted by their counts) heads the line;
 *   each store's own figure follows, then 読書メーター's readers (only once the server switches
 *   読書メーター on: its links are being fixed) and Natively's learners.
 * - A Library card shows the figure only while the list is sorted by Rating, Most rated or Most
 *   read.
 * - English books (2026-12-08, goodreads-hardcover.md part A): the pooled figure is Goodreads and
 *   Amazon US together (the answer's `group` 'en'); the breakdown names each, Goodreads with how
 *   many are reading it now and want to read it.
 *
 * Pure apart from the features store, so it is tested on its own.
 */
import { writable } from 'svelte/store';
import { writableArrayLocalStorageSubject } from '$lib/data/internal/writable-object-local-storage-subject';
import type { BookRatingsAnswer, RatingFigure } from './api';
import type { CatalogBook, CatalogGroup } from './types';
import { DEFAULT_SCORE_PARAMS, type ScoreParams } from './series-figures';

export type RatingPart =
  | 'pooled'
  | 'amazon_jp'
  | 'bookwalker'
  | 'bookmeter'
  | 'natively'
  | 'goodreads'
  | 'amazon';
export const RATING_PARTS: readonly RatingPart[] = [
  'pooled',
  'amazon_jp',
  'bookwalker',
  'bookmeter',
  'natively'
];

/** Per device (Settings › Library › Book page › Ratings): the parts the book page shows. */
export const bookRatingParts$ = writableArrayLocalStorageSubject<RatingPart>()('bookRatingParts', [
  ...RATING_PARTS
]);

/** English books' stores (2026-12-08), shown unless this device hides them. */
export const ENGLISH_RATING_PARTS: readonly RatingPart[] = ['goodreads', 'amazon'];

/**
 * Per device: the English stores the book page hides (a list of hidden ones, so a device that
 * saved its shown parts before English books came shows them).
 */
export const bookRatingPartsHiddenEn$ = writableArrayLocalStorageSubject<RatingPart>()(
  'bookRatingPartsHiddenEn',
  []
);

/** The parts the book page shows: the saved ones and the English stores not hidden. */
export function shownRatingParts(
  saved: readonly RatingPart[],
  hiddenEn: readonly RatingPart[]
): RatingPart[] {
  return [...saved, ...ENGLISH_RATING_PARTS.filter((p) => !hiddenEn.includes(p))];
}

export const PART_LABELS: Record<RatingPart, string> = {
  pooled: 'Readers’ rating (the stores together)',
  amazon_jp: 'Amazon',
  bookwalker: 'BOOK☆WALKER',
  bookmeter: '読書メーター readers',
  natively: 'Natively',
  goodreads: 'Goodreads',
  amazon: 'Amazon US'
};

/**
 * What the server shows (GET /ratings/features); 読書メーター off until it says so. `score`: the
 * Rating score's pull (the offline Library's author figures; series-figures.ts), kept on this
 * device so it is there offline.
 */
export const ratingFeatures$ = writable<{ bookmeter: boolean }>({ bookmeter: false });

const SCORE_KEY = 'storeRatingScoreParams';

/** The last pull the server gave (DEFAULT_SCORE_PARAMS before any). */
export function scoreParamsNow(): ScoreParams {
  try {
    const raw = typeof localStorage === 'undefined' ? null : localStorage.getItem(SCORE_KEY);
    const v = raw ? (JSON.parse(raw) as Partial<ScoreParams>) : null;
    if (v && Number.isFinite(v.m) && Number.isFinite(v.c)) return { m: v.m!, c: v.c! };
  } catch {
    // A bad value: the defaults.
  }
  return DEFAULT_SCORE_PARAMS;
}
let featuresAsked: Promise<void> | null = null;

/** Asks the server once per page load (a failure keeps the defaults). */
export function loadRatingFeatures(
  ask: () => Promise<{ bookmeter: boolean; score?: ScoreParams | null }>
): Promise<void> {
  featuresAsked ??= ask()
    .then((f) => {
      ratingFeatures$.set({ bookmeter: f.bookmeter === true });
      if (f.score && Number.isFinite(f.score.m) && Number.isFinite(f.score.c)) {
        try {
          localStorage.setItem(SCORE_KEY, JSON.stringify({ m: f.score.m, c: f.score.c }));
        } catch {
          // Storage full or off: the defaults offline.
        }
      }
    })
    .catch(() => {
      featuresAsked = null;
    });
  return featuresAsked;
}

const NUMBER = new Intl.NumberFormat('en-US');

export function formatCount(n: number): string {
  return NUMBER.format(n);
}

/** Stars to one decimal ("4.0"). */
export function formatStars(avg: number): string {
  return (Math.round(avg * 10) / 10).toFixed(1);
}

export interface RatingPiece {
  part: RatingPart;
  /** The store's name ('' for the pooled figure). */
  label: string;
  /** "4.3 · 201 ratings", "12,850 read it" (読書メーター's 感想 count is left to a later review showcase). */
  text: string;
  /** For the hover: "as of 25 Nov 2026". */
  checkedAt: number | null;
  /** The figure's stars (null for 読書メーター's readers). */
  avg: number | null;
  /** How many rated it, or 読書メーター's readers. */
  count: number;
  /** A line under the figure in the breakdown (Goodreads: "6,148 reading · 37,249 want to"). */
  note?: string;
}

/** Goodreads' shelves under its figure: "6,148 reading now · 37,249 want to read". */
export function goodreadsNote(f: RatingFigure): string | undefined {
  const parts: string[] = [];
  const x = f.extra;
  if (x?.currentlyReading !== undefined)
    parts.push(`${formatCount(x.currentlyReading)} reading now`);
  if (x?.wantToRead !== undefined) parts.push(`${formatCount(x.wantToRead)} want to read`);
  return parts.length ? parts.join(' · ') : undefined;
}

/** What the pooled figure is made of, by the book's language group. */
export function pooledSites(group: 'ja' | 'en' | undefined): readonly RatingPart[] {
  return group === 'en' ? ENGLISH_RATING_PARTS : ['amazon_jp', 'bookwalker'];
}

/** The breakdown's note on the pooled figure. */
export function pooledNoteText(group: 'ja' | 'en' | undefined): string {
  return group === 'en'
    ? "The top figure is Goodreads and Amazon US together, weighted by how many rated each, with Amazon US's stars put on Goodreads' scale (Amazon US rates the same books about half a star higher)."
    : 'The top figure is Amazon and BOOK☆WALKER together, weighted by how many rated each.';
}

function siteText(part: RatingPart, f: RatingFigure): string | null {
  if (f.state === 'gone') return null;
  if (part === 'bookmeter') {
    if (f.count === null) return null;
    return `${formatCount(f.count)} read it`;
  }
  if (f.avg === null || !f.count) return null;
  return `${formatStars(f.avg)} · ${formatCount(f.count)} ${f.count === 1 ? 'rating' : 'ratings'}`;
}

/** The book page's pieces in order, for the parts the device shows. Empty: nothing to show. */
export function ratingPieces(
  answer: BookRatingsAnswer,
  shown: readonly RatingPart[],
  features: { bookmeter: boolean }
): RatingPiece[] {
  const out: RatingPiece[] = [];
  const show = new Set(shown);
  const sites = pooledSites(answer.group).filter((s) => {
    const f = answer.sites[s as keyof BookRatingsAnswer['sites']];
    return f && siteText(s, f) !== null;
  });
  // The pooled figure leads only when it says more than the one store it is made of.
  if (show.has('pooled') && answer.pooled && sites.length !== 1) {
    const { avg, count } = answer.pooled;
    const latest = Math.max(
      ...sites.map((s) => answer.sites[s as keyof BookRatingsAnswer['sites']]?.checkedAt ?? 0)
    );
    out.push({
      part: 'pooled',
      label: '',
      text: `${formatStars(avg)} · ${formatCount(count)} ${count === 1 ? 'rating' : 'ratings'}`,
      checkedAt: latest > 0 ? latest : null,
      avg,
      count
    });
  }
  for (const part of [
    'goodreads',
    'amazon',
    'amazon_jp',
    'bookwalker',
    'bookmeter',
    'natively'
  ] as const) {
    if (!show.has(part)) continue;
    if (part === 'bookmeter' && !features.bookmeter) continue;
    const f = answer.sites[part];
    if (!f) continue;
    const text = siteText(part, f);
    if (text === null) continue;
    out.push({
      part,
      label: PART_LABELS[part],
      text,
      checkedAt: f.checkedAt > 0 ? f.checkedAt : null,
      avg: part === 'bookmeter' ? null : f.avg,
      count: f.count ?? 0,
      ...(part === 'goodreads' && goodreadsNote(f) ? { note: goodreadsNote(f) } : {})
    });
  }
  return out;
}

/**
 * The book page's summary (design 2026-11-25, "one summary line, breakdown on tap"): stars and
 * one figure up front, 読書メーター's readers beside it, and every store in the breakdown. The
 * headline is the pooled figure when the pieces have it, else the first store with stars (named,
 * since it is one store's); the breakdown lists the stores (the pooled figure is the headline
 * and its note).
 */
export interface RatingSummary {
  headline: RatingPiece | null;
  readers: RatingPiece | null;
  rows: RatingPiece[];
  /** The newest of the figures' dates (the breakdown's last line). */
  checkedAt: number | null;
}

export function ratingSummary(pieces: readonly RatingPiece[]): RatingSummary {
  const headline =
    pieces.find((p) => p.part === 'pooled') ??
    pieces.find((p) => p.avg !== null && p.part !== 'natively') ??
    pieces.find((p) => p.avg !== null) ??
    null;
  const readers = pieces.find((p) => p.part === 'bookmeter') ?? null;
  // Every store with stars first, so the stars line up; 読書メーター's readers last.
  const rows = pieces
    .filter((p) => p.part !== 'pooled')
    .sort((a, b) => Number(a.avg === null) - Number(b.avg === null));
  const latest = Math.max(0, ...pieces.map((p) => p.checkedAt ?? 0));
  return { headline, readers, rows, checkedAt: latest > 0 ? latest : null };
}

/** A store's name in the breakdown (its rows say what the figure counts). */
export function breakdownLabel(piece: RatingPiece): string {
  if (piece.part === 'bookmeter') return '読書メーター';
  return piece.label;
}

const COMPACT = new Intl.NumberFormat('en-US', { notation: 'compact', maximumFractionDigits: 1 });

/** "87.1K": the summary line's numbers when the full ones don't fit on one line. */
export function formatCompact(n: number): string {
  return n < 1000 ? formatCount(n) : COMPACT.format(n);
}

/** "4,731 ratings", "1 rating". */
export function ratingsCountText(count: number): string {
  return `${formatCount(count)} ${count === 1 ? 'rating' : 'ratings'}`;
}

/** "as of 25 Nov 2026" for a piece's hover. */
export function asOfText(checkedAt: number | null): string {
  if (!checkedAt) return '';
  const d = new Date(checkedAt);
  return `as of ${d.toLocaleDateString('en-GB', { day: 'numeric', month: 'short', year: 'numeric' })}`;
}

/**
 * The series page's line for volume 1 (later volumes rate higher: only the fans remain), e.g.
 * "Volume 1: 4.2 · 310 ratings · 5,120 read it"; null without a figure.
 */
export function volumeOneText(
  tile: { storeRating?: CatalogBook['storeRating']; readers?: number | null } | null | undefined,
  features: { bookmeter: boolean }
): string | null {
  if (!tile) return null;
  const parts: string[] = [];
  if (tile.storeRating) {
    const n = tile.storeRating.count;
    parts.push(
      `${formatStars(tile.storeRating.avg)} · ${formatCount(n)} ${n === 1 ? 'rating' : 'ratings'}`
    );
  }
  if (features.bookmeter && tile.readers !== null && tile.readers !== undefined) {
    parts.push(`${formatCount(tile.readers)} read it`);
  }
  return parts.length ? `Volume 1: ${parts.join(' · ')}` : null;
}

/**
 * A Library card's figure while the list is sorted by a store ratings' sort ('rating', 'ratings',
 * 'readers'); null under any other sort or without a value.
 */
export function cardRatingText(
  book: Pick<CatalogBook, 'storeRating' | 'readers'>,
  sortKey: string | null | undefined
): string | null {
  const parts = cardRatingParts(book, sortKey);
  return parts ? parts.main + parts.extra : null;
}

/**
 * cardRatingText in two parts (2026-12-22): `main` always shows; `extra` is left out on
 * covers too narrow for both badges on one row (the sort already says what the number is).
 */
export function cardRatingParts(
  book: Pick<CatalogBook, 'storeRating' | 'readers'>,
  sortKey: string | null | undefined
): { main: string; extra: string } | null {
  if (sortKey === 'rating' && book.storeRating) {
    return {
      main: formatStars(book.storeRating.avg),
      extra: ` · ${formatCount(book.storeRating.count)}`
    };
  }
  if (sortKey === 'ratings' && book.storeRating) {
    const n = book.storeRating.count;
    return { main: formatCount(n), extra: n === 1 ? ' rating' : ' ratings' };
  }
  if (sortKey === 'readers' && book.readers !== null && book.readers !== undefined) {
    return { main: formatCount(book.readers), extra: ' read it' };
  }
  return null;
}

/**
 * A Series or Authors card's figure while the tab is sorted by a figure (series-figures.ts):
 * a series' volume 1 ("Vol 1: 4.2 · 310"), an author's works ("4.3 · 1,234"), or "Went on to
 * vol 2: 69 %"; null under any other sort or without a value.
 */
export function groupFigureText(
  group: Pick<CatalogGroup, 'by' | 'figures'>,
  sortKey: string | null | undefined
): string | null {
  const f = group.figures;
  if (!f || (group.by !== 'series' && group.by !== 'author')) return null;
  const vol = group.by === 'series' ? 'Vol 1: ' : '';
  if (sortKey === 'rating' && f.rating) {
    return `${vol}${formatStars(f.rating.avg)} · ${formatCount(f.rating.count)}`;
  }
  if (sortKey === 'ratings' && f.rating) {
    const n = f.rating.count;
    return `${vol}${formatCount(n)} ${n === 1 ? 'rating' : 'ratings'}`;
  }
  if (sortKey === 'readers' && f.readers !== null) return `${vol}${formatCount(f.readers)} read it`;
  if (sortKey === 'kept' && group.by === 'series' && f.kept !== null) {
    return `Went on to vol 2: ${f.kept} %`;
  }
  return null;
}

/** The refresher's time left: hours and minutes, days from two days on. */
export function refreshLeftText(seconds: number | null): string {
  if (seconds === null) return 'working out the time left';
  if (!Number.isFinite(seconds) || seconds <= 0) return '';
  if (seconds < 60) return 'less than a minute left';
  const minutes = Math.round(seconds / 60);
  if (minutes < 60) return `about ${minutes} min left`;
  const hours = Math.round(minutes / 60);
  if (hours >= 48) return `about ${Math.round(hours / 24)} days left`;
  const h = Math.floor(minutes / 60);
  const m = minutes % 60;
  return m ? `about ${h} h ${m} min left` : `about ${h} h left`;
}
