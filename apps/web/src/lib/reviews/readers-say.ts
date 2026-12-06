/**
 * @license BSD-3-Clause
 * Copyright (c) 2026, ッツ Reader Authors
 * All rights reserved.
 */

/**
 * "What readers say" (2026-12-06, docs/design/what-readers-say.md): what the card shows in each
 * state, its lines and counts, and which reviews a point opens. Pure, so it is tested on its own.
 */
import type {
  ReadersSayPoint,
  ReadersSayTranslation,
  ReadersSayView,
  ReviewSite
} from '$lib/library/api';

/** Each state shows once, on one line; nothing at all where the book gets no card. */
export type CardShows =
  | { kind: 'nothing' }
  | { kind: 'line'; text: string; busy: boolean; alert: boolean }
  | { kind: 'card' };

export function cardShows(v: ReadersSayView | null): CardShows {
  if (!v) return { kind: 'nothing' };
  const hasCard = v.points.length > 0 || !!v.learners;
  switch (v.state) {
    case 'ok':
      return hasCard ? { kind: 'card' } : { kind: 'nothing' };
    case 'queued':
    case 'writing':
      // A card being written again stays shown (the new one replaces it when ready).
      if (hasCard) return { kind: 'card' };
      return {
        kind: 'line',
        text: v.wait ? `Writing the summary… waiting: ${v.wait}` : 'Writing the summary…',
        busy: true,
        alert: false
      };
    case 'reviews':
      return {
        kind: 'line',
        text: 'The summary is written once the reviews are read.',
        busy: true,
        alert: false
      };
    case 'failed':
      return hasCard
        ? { kind: 'card' }
        : {
            kind: 'line',
            text: v.error ?? 'The summary couldn’t be written.',
            busy: false,
            alert: true
          };
    default:
      return { kind: 'nothing' };
  }
}

/** The card keeps asking while it is being made (or waits for the reviews). */
export function shouldPoll(v: ReadersSayView | null): boolean {
  return !!v && (v.state === 'queued' || v.state === 'writing' || v.state === 'reviews');
}

/** "AI summary of 23 reviews" (+ "and 4 learners' reviews"). */
export function fromLine(v: ReadersSayView): string {
  const n = v.fromReviews;
  const parts: string[] = [];
  if (n > 0) parts.push(`${n} review${n === 1 ? '' : 's'}`);
  if (v.learners && v.fromLearners > 0)
    parts.push(`${v.fromLearners} learners’ review${v.fromLearners === 1 ? '' : 's'}`);
  return `AI summary of ${parts.join(' and ') || 'the reviews'}`;
}

/** A point's count, in the card's language: "5件", "5 reviews". */
export function countText(p: ReadersSayPoint, lang: string): string {
  const n = p.cites.length;
  if (lang.toLowerCase().startsWith('ja')) return `${n}件`;
  return `${n} review${n === 1 ? '' : 's'}`;
}

/** What a point opens: the source tab of its first cited review, and every cited review there. */
export function pointTarget(
  p: ReadersSayPoint,
  shownSites: readonly ReviewSite[]
): { site: ReviewSite; ids: string[] } | null {
  const first = p.cites.find((c) => shownSites.includes(c.site));
  if (!first) return null;
  return {
    site: first.site,
    ids: p.cites.filter((c) => c.site === first.site).map((c) => c.reviewId)
  };
}

/** The points' texts in the chosen language (a translation only of this card's text). */
export function shownTexts(
  v: ReadersSayView,
  t: ReadersSayTranslation | null
): { points: string[]; learners: string | null; translated: boolean } {
  const own = {
    points: v.points.map((p) => p.text),
    learners: v.learners?.text ?? null,
    translated: false
  };
  if (!t || t.state !== 'done' || !t.points || t.points.length !== v.points.length) return own;
  return { points: t.points, learners: v.learners ? t.learners : null, translated: true };
}

/** The book page's line: the card's first point (its learners' line when it has only that). */
export function bookPageLine(v: ReadersSayView | null): string | null {
  if (!v || cardShows(v).kind !== 'card') return null;
  return v.points[0]?.text ?? v.learners?.text ?? null;
}
