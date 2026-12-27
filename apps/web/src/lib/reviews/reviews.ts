/**
 * @license BSD-3-Clause
 * Copyright (c) 2026, ッツ Reader Authors
 * All rights reserved.
 */

/**
 * Book reviews on the book page (2026-12-02, docs/design/book-reviews.md): which tabs show, which
 * reviews are spoilers for this book now, what the strip shows, and the words around them. Pure,
 * so it is tested on its own.
 */
import type {
  BookReview,
  BookReviewsAnswer,
  GoodreadsOff,
  ReviewSet,
  ReviewSite
} from '$lib/library/api';
import type { ReviewSpoilers, ReviewStripMode } from './settings';

export const SITE_NAMES: Record<ReviewSite, string> = {
  bookmeter: '読書メーター',
  amazon_jp: 'Amazon',
  natively: 'Natively',
  goodreads: 'Goodreads',
  amazon: 'Amazon US'
};

/** English books' sources speak of spoilers in English (Japanese ones: ネタバレ). */
export function spoilerWord(site: ReviewSite): string {
  return site === 'goodreads' || site === 'amazon' ? 'spoilers' : 'ネタバレ';
}

/** Reviews shown at once in the 読書メーター tab; "Show more" adds as many. */
export const PAGE = 10;

/** The shortest review the strip shows (a "面白かった。" says little on a card). */
export const STRIP_MIN_CHARS = 30;
export const STRIP_MAX = 8;

/** The sources with reviews to show, in the device's order (shown ones only). */
export function visibleSources(
  answer: BookReviewsAnswer | null,
  order: readonly ReviewSite[]
): ReviewSite[] {
  if (!answer) return [];
  return order.filter((s) => (answer.sources[s]?.reviews.length ?? 0) > 0);
}

/** Amazon US's "Customers say" of an English book (shown beside the card, never a tab). */
export function amazonUsSummary(answer: BookReviewsAnswer | null): ReviewSet | null {
  const set = answer?.sources.amazon;
  return set && set.state === 'ok' && set.summary ? set : null;
}

/** The sources the panel has something of (the ratings menu's entry): tabs and Amazon US. */
export function reviewCount(answer: BookReviewsAnswer | null, order: readonly ReviewSite[]) {
  return visibleSources(answer, order).length + (amazonUsSummary(answer) ? 1 : 0);
}

/** "Paper quality · 36 mention it" (Amazon's topic lines, Japanese or English). */
export function aspectText(a: string): string {
  return a
    .replace(/^([\d,]+)人のお客様が「(.+)」に言及しています$/, '$2 · $1 mention it')
    .replace(/^([\d,]+) customers? mentions? "(.+)"$/, '$2 · $1 mention it');
}

/** How spoilers show for this book now: Completed books show everything. */
export function spoilerMode(setting: ReviewSpoilers, completed: boolean): ReviewSpoilers {
  if (completed) return 'show';
  return setting === 'hide' || setting === 'show' ? setting : 'blur';
}

/** The whole review is a spoiler (the site's flag or the writer's own ネタバレ). */
export function wholeSpoiler(r: BookReview): boolean {
  return r.spoiler === 'flag' || r.spoiler === 'self';
}

/** A review with any spoiler in it (Natively's marked parts too). */
export function hasSpoiler(r: BookReview): boolean {
  return r.spoiler !== 'none';
}

/** What a tab lists under a spoiler mode (hidden ones are left out). */
export function listedReviews(set: ReviewSet, mode: ReviewSpoilers): BookReview[] {
  return mode === 'hide' ? set.reviews.filter((r) => !wholeSpoiler(r)) : set.reviews;
}

export interface StripCard {
  site: ReviewSite;
  review: BookReview;
}

/**
 * The strip's cards: never a spoiler (left out, not blurred), never a very short review. 'first':
 * the first source's best; 'every': each source in turn (its best first).
 */
export function stripCards(
  answer: BookReviewsAnswer | null,
  order: readonly ReviewSite[],
  mode: ReviewStripMode,
  max = STRIP_MAX
): StripCard[] {
  if (mode === 'off' || !answer) return [];
  const lists = visibleSources(answer, order).map((site) => ({
    site,
    reviews: (answer.sources[site]?.reviews ?? []).filter(
      (r) => !hasSpoiler(r) && r.text.trim().length >= STRIP_MIN_CHARS
    )
  }));
  const usable = lists.filter((l) => l.reviews.length > 0);
  if (!usable.length) return [];
  if (mode === 'first') {
    const l = usable[0];
    return l.reviews.slice(0, max).map((review) => ({ site: l.site, review }));
  }
  const out: StripCard[] = [];
  for (let i = 0; out.length < max; i++) {
    let any = false;
    for (const l of usable) {
      if (i < l.reviews.length && out.length < max) {
        out.push({ site: l.site, review: l.reviews[i] });
        any = true;
      }
    }
    if (!any) break;
  }
  return out;
}

/** Where Goodreads' switch is. */
export const GOODREADS_SWITCH_HREF = '/settings?tab=library#setting-store-ratings';

/** Why Goodreads isn't asked, in words (null: it is). */
export function goodreadsOffText(off: GoodreadsOff | undefined): string | null {
  if (off === 'switch')
    return 'Goodreads isn’t asked for reviews: “Also fetch Goodreads and Amazon US” is off.';
  if (off === 'queue') return 'Goodreads can’t be asked for reviews: the fetch container is off.';
  return null;
}

/** The panel's line when an English book has no Goodreads reviews because it isn't asked. */
export function goodreadsMissingText(
  answer: BookReviewsAnswer | null,
  order: readonly ReviewSite[]
): string | null {
  if (!answer || !order.includes('goodreads') || answer.refreshing) return null;
  if (!answer.ids.goodreads || answer.sources.goodreads) return null;
  return goodreadsOffText(answer.goodreadsOff);
}

const fmt = (n: number) => n.toLocaleString('en-US');

/** The line over a tab's list: what was read and how it is ordered. */
export function tabLine(set: ReviewSet): string {
  if (set.site === 'bookmeter') {
    const total = set.total ?? set.readCount;
    if (set.readCount >= total) return `Most ナイス of all ${fmt(total)} reviews`;
    return `Most ナイス of the newest ${fmt(set.readCount)} of ${fmt(total)}`;
  }
  if (set.site === 'amazon_jp')
    return `The ${set.reviews.length} reviews on Amazon’s page, in Amazon’s order`;
  if (set.site === 'goodreads')
    return `The ${set.reviews.length} English reviews on Goodreads’ page, in Goodreads’ order`;
  return 'Learners’ reviews';
}

/** "Reading more: 3 of 10 pages", while a 読書メーター round reads its later pages. */
export function readingMoreText(set: ReviewSet): string | null {
  if (set.site !== 'bookmeter' || !set.reading || set.pagesRead >= set.pagesWanted) return null;
  return `Reading more: ${set.pagesRead} of ${set.pagesWanted} pages`;
}

/** The 読書メーター setting in words ("newest 40", "every review"). */
export function settingText(pages: number | null): string {
  if (pages === null) return '';
  return pages === 0 ? 'every review' : `the newest ${fmt(pages * 40)}`;
}

/** "Read 2 Dec 2026". */
export function readOnText(at: number): string {
  return `Read ${new Date(at).toLocaleDateString('en-GB', {
    day: 'numeric',
    month: 'short',
    year: 'numeric'
  })}`;
}

/** The review's own page on its site (Natively: the book's page). */
export function reviewUrl(site: ReviewSite, siteId: string, r: BookReview): string {
  if (site === 'bookmeter') return `https://bookmeter.com/reviews/${encodeURIComponent(r.id)}`;
  if (site === 'amazon_jp')
    return `https://www.amazon.co.jp/gp/customer-reviews/${encodeURIComponent(r.id)}`;
  // Goodreads' page data names no link of a review: its book's page (the reviews are there).
  if (site === 'goodreads')
    return `https://www.goodreads.com/book/show/${encodeURIComponent(siteId)}`;
  if (site === 'amazon') return `https://www.amazon.com/dp/${encodeURIComponent(siteId)}`;
  return `https://learnnatively.com/book/${encodeURIComponent(siteId)}/`;
}

/** Spoken and shown counts on a tab ("27", "1,033"). */
export function tabCount(set: ReviewSet): string {
  return fmt(set.total ?? set.reviews.length);
}
