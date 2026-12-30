/**
 * @license BSD-3-Clause
 * Copyright (c) 2026, ッツ Reader Authors
 * All rights reserved.
 */

import { describe, expect, it } from 'vitest';
import {
  LANG_REVIEW_CHIPS,
  langBookLines,
  langWhy,
  langCanMove,
  langFactsLine,
  langMoveBar,
  langMoveLines,
  langMoveTitle,
  langReviewLine,
  langSpotLine,
  type LangMoveBook,
  type LangMoveStatus
} from './lang-move-text';

function status(over: Partial<LangMoveStatus> = {}): LangMoveStatus {
  return {
    mode: 'analyse',
    pausedReason: null,
    pausedDetail: null,
    run: 1,
    phase: 'spot',
    waiting: null,
    error: null,
    sources: [
      { id: 'j', name: 'japanese-library' },
      { id: 'm', name: 'manga-library' }
    ],
    targets: [{ id: 'e', name: 'english-library' }],
    target: { id: 'e', name: 'english-library' },
    read: { done: 10, total: 10, failed: 0, startedAt: 1, leftMs: null },
    counts: {
      books: 1200,
      move: 95,
      review: { bilingual: 12, little_text: 3 },
      other: { hangul: 2 },
      held: { too_long: 1 },
      withData: 4,
      alreadyMoved: 0
    },
    moved: 0,
    write: null,
    spot: { total: 95, right: 90, wrong: 0, open: 5 },
    spotPassed: false,
    batches: [],
    sidecarReady: true,
    ...over
  };
}

const book = (over: Partial<LangMoveBook> = {}): LangMoveBook => ({
  changeId: 1,
  libraryId: 'j',
  calibreId: 1,
  uuid: 'u',
  title: 'A Tale',
  authors: ['Charles Dickens'],
  series: null,
  tags: [],
  formats: ['EPUB'],
  marked: [],
  reason: 'bilingual',
  reasonText: 'English and Japanese text',
  hold: null,
  holdText: null,
  holdDetail: null,
  jaShare: 0.034,
  englishShare: 0.41,
  letters: 120000,
  sampleEn: '',
  sampleJa: '',
  readerBookId: null,
  readerHasData: false,
  state: 'proposed',
  klass: 'review',
  decidedBy: null,
  ...over
});

describe('the language move card', () => {
  it('names the target from the libraries', () => {
    expect(langMoveTitle(status())).toBe('Move books in English to english-library');
    expect(langMoveTitle(null)).toBe('Move books in English to the English library');
  });

  it('says what was found, and what is missing', () => {
    const lines = langMoveLines(status());
    expect(lines).toContain('Reads the books of japanese-library and manga-library.');
    expect(lines).toContain(
      '1,200 books decided: 95 in English to move, 16 for you to look at, 2 listed only.'
    );
    expect(lines.join(' ')).toMatch(/4 of them have your reading data/);
    expect(lines).toContain('Your check: 90 of 95 marked. Mark every book before On.');
    expect(langMoveLines(status({ targets: [], target: null, mode: 'off' }))[0]).toMatch(
      /No cleanup library is in English/
    );
    expect(langMoveLines(status({ mode: 'on', sidecarReady: false })).join(' ')).toMatch(/1\.9\.3/);
  });

  it('names the books waiting on the manga move’s review', () => {
    const base = status();
    expect(langMoveLines(base).join(' ')).not.toMatch(/Manga held back/);
    const one = status({
      counts: { ...base.counts, forManga: 1 },
      mangaWaits: [{ title: 'The Last Children of Tokyo', library: 'japanese-library' }]
    });
    expect(langMoveLines(one)).toContain(
      '1 book waits for your answer in “Manga held back” (the step “Move manga to the manga library”): “The Last Children of Tokyo”. “Keep it here” there lets it move to english-library.'
    );
    const many = status({
      counts: { ...base.counts, forManga: 7 },
      mangaWaits: Array.from({ length: 7 }, (_, i) => ({ title: `B${i}`, library: 'j' }))
    });
    expect(langMoveLines(many).join(' ')).toMatch(
      /7 books wait .*“B0”, “B1”, “B2”, “B3”, “B4” and 2 more\. “Keep it here” there lets them move/
    );
  });

  it('the spot check line', () => {
    expect(
      langSpotLine(status({ spotPassed: true, spot: { total: 95, right: 95, wrong: 0, open: 0 } }))
    ).toBe('Your check passed: 95 of 95 marked right.');
    expect(langSpotLine(status({ spot: { total: 95, right: 93, wrong: 2, open: 0 } }))).toMatch(
      /2 marked wrong/
    );
  });

  it('the bar of the read and of the moves', () => {
    expect(
      langMoveBar(
        status({
          phase: 'read',
          read: { done: 50, total: 200, failed: 0, startedAt: 1, leftMs: 60_000 }
        })
      )
    ).toMatchObject({ label: 'Reading the books: 50 of 200', fraction: 0.25 });
    expect(
      langMoveBar(status({ phase: 'write', write: { done: 3, total: 95, startedAt: 1 } }))
    ).toMatchObject({ label: 'Moving the books: 3 of 95' });
    expect(langMoveBar(status({ mode: 'off' }))).toBeNull();
  });

  it('a book’s facts and its review line', () => {
    expect(langFactsLine(book({ marked: ['eng'] }))).toBe(
      '120,000 letters · Japanese 3.4 % · common English words 41.0 % · Calibre’s language: eng'
    );
    expect(langFactsLine(book({ jaShare: 0.004 }))).toMatch(/Japanese 0\.40 %/);
    expect(langReviewLine(book())).toBe('English and Japanese text');
    expect(
      langReviewLine(book({ hold: 'too_long', holdText: 'Name too long', holdDetail: '260 bytes' }))
    ).toBe('Name too long: 260 bytes');
    expect(langReviewLine(book({ state: 'kept' }))).toBe('Kept here (your choice)');
    expect(langReviewLine(book({ decidedBy: 'you', klass: 'auto' }))).toBe('To move (your choice)');
  });

  it('a book’s lines, its reason as a sentence, and the chips', () => {
    expect(langBookLines(book({ sampleEn: 'Once upon a time', sampleJa: 'むかし' }))).toEqual([
      expect.any(String),
      langFactsLine(book()),
      '“Once upon a time”',
      '「むかし」'
    ]);
    expect(langWhy(book())).toBe('English and Japanese text.');
    expect(
      langWhy(book({ hold: 'too_long', holdText: 'Name too long', holdDetail: '260 bytes' }))
    ).toBe('Name too long: 260 bytes.');
    expect(LANG_REVIEW_CHIPS[0].map((c) => c.label)).toEqual([
      'All',
      'English and Japanese',
      'Little text',
      'Same title there',
      'Name too long',
      'Not in the reader',
      'A column not there'
    ]);
  });

  it('offers "Move it" only for an EPUB nothing holds', () => {
    expect(langCanMove({ formats: ['EPUB'], hold: null })).toBe(true);
    expect(langCanMove({ formats: ['PDF'], hold: null })).toBe(false);
    for (const hold of ['too_long', 'not_in_reader', 'no_column'])
      expect(langCanMove({ formats: ['EPUB'], hold })).toBe(false);
  });
});

describe('the books that could not be read', () => {
  it('once decided, counts every unreadable book, not only the last pass after a restart', () => {
    const s = status({
      read: { done: 51_142, total: 51_142, failed: 143, startedAt: 1, leftMs: null },
      counts: { ...status().counts, other: { unreadable: 173, other_latin: 18 } }
    });
    const lines = langMoveLines(s);
    expect(lines).toContain('173 books couldn’t be read (listed only).');
    expect(lines.join('\n')).not.toContain('143');
  });
  it('during the read, says the count is this pass so far', () => {
    const s = status({
      phase: 'read',
      read: { done: 50, total: 200, failed: 3, startedAt: 1, leftMs: 60_000 }
    });
    expect(langMoveLines(s)).toContain(
      '3 books couldn’t be read so far in this pass (listed only).'
    );
  });
});
