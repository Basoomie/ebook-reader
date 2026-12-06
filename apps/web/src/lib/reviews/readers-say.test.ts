/**
 * @license BSD-3-Clause
 * Copyright (c) 2026, ッツ Reader Authors
 * All rights reserved.
 */

import { describe, expect, it } from 'vitest';
import type { ReadersSayPoint, ReadersSayView } from '$lib/library/api';
import {
  bookPageLine,
  cardShows,
  countText,
  fromLine,
  pointTarget,
  shouldPoll,
  shownTexts
} from './readers-say';

const point = (text: string, cites: ReadersSayPoint['cites']): ReadersSayPoint => ({
  kind: 'liked',
  text,
  cites
});

const view = (o: Partial<ReadersSayView> = {}): ReadersSayView => ({
  state: 'ok',
  lang: 'ja',
  points: [
    point('絵が綺麗', [
      { site: 'amazon_jp', reviewId: 'a1' },
      { site: 'bookmeter', reviewId: 'b1' },
      { site: 'amazon_jp', reviewId: 'a2' }
    ]),
    point('テンポが良い', [{ site: 'bookmeter', reviewId: 'b2' }])
  ],
  learners: null,
  fromReviews: 23,
  fromLearners: 0,
  madeAt: 1,
  wait: null,
  error: null,
  ...o
});

describe('What readers say', () => {
  it('shows nothing where the book gets no card', () => {
    for (const state of ['off', 'below', 'none'] as const)
      expect(cardShows(view({ state, points: [] })).kind).toBe('nothing');
    expect(cardShows(null).kind).toBe('nothing');
  });

  it('says each state once, on one line', () => {
    expect(cardShows(view({ state: 'writing', points: [] }))).toEqual({
      kind: 'line',
      text: 'Writing the summary…',
      busy: true,
      alert: false
    });
    expect(
      cardShows(
        view({ state: 'queued', points: [], wait: 'the monthly AI spending limit is reached' })
      )
    ).toMatchObject({
      text: 'Writing the summary… waiting: the monthly AI spending limit is reached'
    });
    expect(cardShows(view({ state: 'failed', points: [], error: 'X refused' }))).toMatchObject({
      text: 'X refused',
      alert: true
    });
    // A card written again (or whose rewrite failed) stays shown.
    expect(cardShows(view({ state: 'writing' })).kind).toBe('card');
    expect(cardShows(view({ state: 'failed' })).kind).toBe('card');
    expect(shouldPoll(view({ state: 'reviews' }))).toBe(true);
    expect(shouldPoll(view())).toBe(false);
  });

  it('counts in the card’s language and says what it was made from', () => {
    expect(countText(view().points[0], 'ja')).toBe('3件');
    expect(countText(view().points[1], 'en')).toBe('1 review');
    expect(fromLine(view())).toBe('AI summary of 23 reviews');
    expect(
      fromLine(
        view({ learners: point('易しい', [{ site: 'natively', reviewId: 'n' }]), fromLearners: 4 })
      )
    ).toBe('AI summary of 23 reviews and 4 learners’ reviews');
  });

  it('opens the first cited review’s tab with every cited review there', () => {
    expect(pointTarget(view().points[0], ['bookmeter', 'amazon_jp'])).toEqual({
      site: 'amazon_jp',
      ids: ['a1', 'a2']
    });
    expect(pointTarget(view().points[0], ['bookmeter'])).toEqual({
      site: 'bookmeter',
      ids: ['b1']
    });
    expect(pointTarget(view().points[0], [])).toBeNull();
  });

  it('shows a translation only when it matches the card', () => {
    const v = view();
    expect(shownTexts(v, null).translated).toBe(false);
    const t = {
      lang: 'en',
      state: 'done' as const,
      points: ['Art', 'Pace'],
      learners: null,
      error: null
    };
    expect(shownTexts(v, t)).toEqual({ points: ['Art', 'Pace'], learners: null, translated: true });
    expect(shownTexts(v, { ...t, points: ['Art'] }).translated).toBe(false);
  });

  it('gives the book page its first point', () => {
    expect(bookPageLine(view())).toBe('絵が綺麗');
    expect(bookPageLine(view({ state: 'none', points: [] }))).toBeNull();
  });
});
