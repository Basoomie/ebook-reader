/**
 * @license BSD-3-Clause
 * Copyright (c) 2026, ッツ Reader Authors
 * All rights reserved.
 */

import { describe, expect, it } from 'vitest';
import type { BookReview, BookReviewsAnswer, ReviewSet } from '$lib/library/api';
import { reviewOrder } from './settings';
import {
  amazonUsSummary,
  aspectText,
  goodreadsMissingText,
  listedReviews,
  readingMoreText,
  reviewCount,
  reviewUrl,
  settingText,
  spoilerMode,
  spoilerWord,
  stripCards,
  tabLine,
  visibleSources
} from './reviews';

const review = (id: string, spoiler: BookReview['spoiler'] = 'none', text = `${id} `.repeat(12)) =>
  ({
    id,
    author: 'a',
    date: null,
    stars: null,
    nice: 1,
    favorites: null,
    spoiler,
    title: null,
    text,
    parts: null,
    verified: false
  }) as BookReview;

const set = (site: ReviewSet['site'], reviews: BookReview[], extra: Partial<ReviewSet> = {}) =>
  ({
    site,
    siteId: 'x',
    state: 'ok',
    total: reviews.length,
    readCount: reviews.length,
    pagesRead: 1,
    pagesWanted: 1,
    setting: 1,
    summary: null,
    aspects: [],
    checkedAt: 0,
    fails: 0,
    error: null,
    reading: false,
    reviews,
    ...extra
  }) as ReviewSet;

const answer: BookReviewsAnswer = {
  sources: {
    bookmeter: set('bookmeter', [review('b1'), review('b2', 'flag'), review('b3'), review('b4')]),
    amazon_jp: set('amazon_jp', [
      review('a1', 'self'),
      review('a2'),
      review('a3', 'none', 'short')
    ]),
    natively: set('natively', [])
  },
  ids: { bookmeter: 'x', amazon_jp: 'x', natively: 'x' },
  refreshing: false
};

describe('book reviews on the book page', () => {
  it('shows the sources with reviews in the device order, hidden ones left out', () => {
    expect(visibleSources(answer, ['amazon_jp', 'bookmeter', 'natively'])).toEqual([
      'amazon_jp',
      'bookmeter'
    ]);
    expect(visibleSources(answer, ['bookmeter'])).toEqual(['bookmeter']);
    expect(visibleSources(null, ['bookmeter'])).toEqual([]);
  });

  it('shows every review of a Completed book; else blurs or hides spoilers as set', () => {
    expect(spoilerMode('blur', true)).toBe('show');
    expect(spoilerMode('hide', true)).toBe('show');
    expect(spoilerMode('blur', false)).toBe('blur');
    expect(spoilerMode('hide', false)).toBe('hide');
    expect(spoilerMode('show', false)).toBe('show');
    const bm = answer.sources.bookmeter!;
    expect(listedReviews(bm, 'hide').map((r) => r.id)).toEqual(['b1', 'b3', 'b4']);
    expect(listedReviews(bm, 'blur').map((r) => r.id)).toEqual(['b1', 'b2', 'b3', 'b4']);
  });

  it('never puts a spoiler or a very short review in the strip', () => {
    expect(stripCards(answer, ['bookmeter', 'amazon_jp'], 'off')).toEqual([]);
    expect(stripCards(answer, ['bookmeter', 'amazon_jp'], 'first').map((c) => c.review.id)).toEqual(
      ['b1', 'b3', 'b4']
    );
    expect(stripCards(answer, ['amazon_jp', 'bookmeter'], 'first').map((c) => c.review.id)).toEqual(
      ['a2']
    );
    expect(
      stripCards(answer, ['bookmeter', 'amazon_jp'], 'every').map((c) => [c.site, c.review.id])
    ).toEqual([
      ['bookmeter', 'b1'],
      ['amazon_jp', 'a2'],
      ['bookmeter', 'b3'],
      ['bookmeter', 'b4']
    ]);
    expect(stripCards(answer, ['bookmeter', 'amazon_jp'], 'every', 2)).toHaveLength(2);
  });

  it('says what each tab lists and how far a round has read', () => {
    expect(tabLine(set('bookmeter', [review('b')], { total: 27, readCount: 27 }))).toBe(
      'Most ナイス of all 27 reviews'
    );
    expect(tabLine(set('bookmeter', [review('b')], { total: 1033, readCount: 40 }))).toBe(
      'Most ナイス of the newest 40 of 1,033'
    );
    expect(tabLine(set('amazon_jp', [review('a'), review('b')]))).toBe(
      'The 2 reviews on Amazon’s page, in Amazon’s order'
    );
    expect(
      readingMoreText(set('bookmeter', [], { reading: true, pagesRead: 3, pagesWanted: 10 }))
    ).toBe('Reading more: 3 of 10 pages');
    expect(readingMoreText(set('bookmeter', [], { reading: false }))).toBeNull();
    expect(settingText(1)).toBe('the newest 40');
    expect(settingText(0)).toBe('every review');
  });

  it('links each review to its own page on its site', () => {
    expect(reviewUrl('bookmeter', '11578024', review('139336698'))).toBe(
      'https://bookmeter.com/reviews/139336698'
    );
    expect(reviewUrl('amazon_jp', 'B00CRFBIIY', review('R2SN9JTS1MEHN5'))).toBe(
      'https://www.amazon.co.jp/gp/customer-reviews/R2SN9JTS1MEHN5'
    );
    expect(reviewUrl('natively', 'b4ca9f0024', review('x'))).toBe(
      'https://learnnatively.com/book/b4ca9f0024/'
    );
  });
});

describe('English books (Goodreads part B)', () => {
  const english: BookReviewsAnswer = {
    sources: {
      goodreads: set('goodreads', [review('g1'), review('g2')]),
      amazon: set('amazon', [], { summary: 'Customers praise the prose.', aspects: [] })
    },
    readersSay: null
  } as unknown as BookReviewsAnswer;

  it('orders Japanese sources first, then the English, each only from its own list', () => {
    expect(reviewOrder(['natively', 'bookmeter', 'goodreads'], ['goodreads', 'amazon_jp'])).toEqual(
      ['natively', 'bookmeter', 'goodreads']
    );
    expect(reviewOrder(['bookmeter'], [])).toEqual(['bookmeter']);
  });

  it("counts Amazon US's summary as something to show, never as a tab", () => {
    const order = reviewOrder(['bookmeter', 'amazon_jp', 'natively'], ['goodreads']);
    expect(visibleSources(english, order)).toEqual(['goodreads']);
    expect(amazonUsSummary(english)?.summary).toBe('Customers praise the prose.');
    expect(reviewCount(english, order)).toBe(2);
    expect(reviewCount(answer, order)).toBe(visibleSources(answer, order).length);
    expect(amazonUsSummary(null)).toBeNull();
  });

  it("reads Amazon's topic lines in either language", () => {
    expect(aspectText('36 customers mention "Paper quality"')).toBe(
      'Paper quality · 36 mention it'
    );
    expect(aspectText('1 customer mentions "Value"')).toBe('Value · 1 mention it');
    expect(aspectText('12人のお客様が「読みやすさ」に言及しています')).toBe(
      '読みやすさ · 12 mention it'
    );
    expect(aspectText('plain')).toBe('plain');
  });

  it("words Goodreads' tab, spoilers and links in English", () => {
    expect(tabLine(english.sources.goodreads!)).toBe(
      'The 2 English reviews on Goodreads’ page, in Goodreads’ order'
    );
    expect(spoilerWord('goodreads')).toBe('spoilers');
    expect(spoilerWord('bookmeter')).toBe('ネタバレ');
    expect(reviewUrl('goodreads', '27221494', review('kca://review:x'))).toBe(
      'https://www.goodreads.com/book/show/27221494'
    );
    expect(reviewUrl('amazon', 'B000000E01', review('r'))).toBe(
      'https://www.amazon.com/dp/B000000E01'
    );
  });
});

describe('an English book without Goodreads reviews', () => {
  const english: BookReviewsAnswer = {
    sources: {},
    ids: { goodreads: '1' },
    refreshing: false,
    goodreadsOff: 'switch'
  };
  it('says why Goodreads isn’t asked, only when that is why', () => {
    expect(goodreadsMissingText(english, ['goodreads'])).toMatch(/Also fetch Goodreads.*is off/);
    expect(goodreadsMissingText({ ...english, refreshing: true }, ['goodreads'])).toBeNull();
    expect(goodreadsMissingText({ ...english, goodreadsOff: null }, ['goodreads'])).toBeNull();
    expect(goodreadsMissingText({ ...english, ids: {} }, ['goodreads'])).toBeNull();
    // Goodreads hidden on this device, or its reviews are there.
    expect(goodreadsMissingText(english, [])).toBeNull();
    const sources = { goodreads: set('goodreads', [review('a')]) };
    expect(goodreadsMissingText({ ...english, sources }, ['goodreads'])).toBeNull();
  });
});
