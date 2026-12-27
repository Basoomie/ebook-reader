/**
 * @license BSD-3-Clause
 * Copyright (c) 2026, ッツ Reader Authors
 * All rights reserved.
 */

import { describe, expect, it } from 'vitest';
import {
  AGAIN_TITLE,
  LINK_STEP_SWITCH,
  NONE,
  canRunAgain,
  checkListName,
  dailyTotal,
  isWorking,
  libraryHref,
  marksClosed,
  proposalWord,
  switchOptions,
  yourCheck
} from './link-steps';
import { linkChange, linkSpotRow, type LinkItem } from './links-text';
import { rdbChange, rdbSpotRow, type RdbBook } from './rdb-series-text';
import { pairCard, type SeriesPair } from './series-pairs-text';
import { sidChanges, sidSpotRow, type SidGroup } from './shared-ids-text';
import { wvChange, type WvRemoval } from './wrong-volume-text';

describe('a store-link step’s switch and “Run it again”', () => {
  it('offers Off, Preview and On with the step’s own sentences; On closed until the check passed', () => {
    const o = switchOptions('wv', false);
    expect(o.map((x) => x.label)).toEqual(['Off', 'Preview', 'On']);
    expect(o.map((x) => x.what)).toEqual(LINK_STEP_SWITCH.wv);
    expect(o.map((x) => !!x.disabled)).toEqual([false, false, true]);
    expect(switchOptions('wv').some((x) => x.disabled)).toBe(false);
  });

  it('works while a look is under way, and can run again only when it waits or is done', () => {
    expect(isWorking('analyse', 'ask')).toBe(true);
    expect(isWorking('analyse', 'spot')).toBe(false);
    expect(isWorking('on', 'done')).toBe(false);
    expect(isWorking('off', 'ask')).toBe(false);
    expect(isWorking('off', 'write', 'Waits for Calibre.')).toBe(true);
    expect(canRunAgain('on', 'done')).toBe(true);
    expect(canRunAgain('analyse', 'spot')).toBe(true);
    expect(canRunAgain('analyse', 'ask')).toBe(false);
    expect(canRunAgain('off', 'done')).toBe(false);
    expect(marksClosed('write')).toBe(true);
    expect(marksClosed('spot')).toBe(false);
  });
});

describe('“Can it be trusted?”', () => {
  const spot = { size: 8, right: 8, wrong: 0, open: 0 };

  it('says nothing without a check and without a reason', () => {
    expect(yourCheck({ ...spot, size: 0 }, false, '')).toBeNull();
  });

  it('gives the reason as it is when there is nothing to check', () => {
    expect(yourCheck({ ...spot, size: 0 }, false, `run “${AGAIN_TITLE}” once`)).toEqual({
      ok: false,
      text: `run “${AGAIN_TITLE}” once`
    });
  });

  it('is open, wrong or passed', () => {
    expect(yourCheck({ ...spot, right: 5, open: 3 }, false, '')).toEqual({
      ok: false,
      text: 'Your check: 5 of 8 marked so far. On opens when every one is marked and none is wrong.'
    });
    expect(yourCheck({ ...spot, right: 4, wrong: 1, open: 3 }, false, '')?.text).toBe(
      'Your check: 1 of 8 marked wrong. On stays closed until none is wrong.'
    );
    expect(yourCheck(spot, true, '')).toEqual({
      ok: true,
      text: 'Your check: 8 of 8 marked right.'
    });
  });

  it('allows the wrong marks a step allows', () => {
    expect(yourCheck({ ...spot, right: 7, wrong: 1 }, true, '', 'at most 1')).toEqual({
      ok: true,
      text: 'Your check: 7 of 8 marked right, 1 wrong (at most 1 may be wrong).'
    });
    expect(yourCheck({ ...spot, right: 6, wrong: 2 }, false, '', 'at most 1')?.text).toBe(
      'Your check: 2 of 8 marked wrong. On stays closed: at most 1 may be wrong.'
    );
    expect(yourCheck({ ...spot, right: 5, open: 3 }, false, '', 'at most 1')?.text).toBe(
      'Your check: 5 of 8 marked so far. On opens when every one is marked and at most 1 wrong.'
    );
  });

  it('names the check among the lists', () => {
    expect(checkListName(1, 'id', 'ids')).toBe('Your check of 1 id');
    expect(checkListName(1200, 'id', 'ids')).toBe('Your check of 1,200 ids');
  });
});

describe('the rows of the lists', () => {
  it('counts the daily runs’ rows, and knows a server that can’t list them', async () => {
    expect(
      await dailyTotal(['a', 'b'], async (p) => ({ total: p === 'a' ? 2 : 3, run: 'new' }))
    ).toBe(5);
    expect(await dailyTotal(['a'], async () => ({ total: 9 }))).toBeNull();
  });

  it('links to the library only when the server names the reader’s book', () => {
    expect(libraryHref({ calibreId: 4 })).toBeNull();
    expect(libraryHref({ readerBookId: 'b 1' })).toBe('/library/book?id=b%201');
    expect(proposalWord('applied')).toBe('written');
    expect(proposalWord('proposed')).toBe('to write');
    expect(proposalWord(null)).toBe('');
  });

  it('an id of another volume: the id struck out, nothing in its place, the record as the source', () => {
    const b = {
      uuid: 'u',
      calibreId: 7,
      title: '本 2',
      series: '本',
      bookNumber: 2,
      isbn: '9784000000017',
      recordTitle: '本 1',
      recordNumber: 1,
      why: '',
      removals: { isbn: '9784000000017' },
      outcome: 'proposed'
    } as unknown as WvRemoval;
    const row = wvChange(b, 'lib');
    expect(row.book).toMatchObject({ title: '本 2', library: 'lib', calibreId: 7, href: null });
    // The title names the book: no Calibre id under it; the authors where the server sends them.
    expect(row.book.lines).toEqual(['本 2']);
    expect(wvChange({ ...b, authors: ['著者'] } as unknown as WvRemoval, 'lib').book.lines).toEqual(
      ['著者 · 本 2']
    );
    expect(wvChange({ ...b, title: '' } as unknown as WvRemoval, 'lib').book.title).toBe(
      'Calibre #7'
    );
    expect(row).toMatchObject({ field: 'ISBN', old: '9784000000017', now: NONE });
    expect(row.source).toMatch(/to write$/);
  });

  it('a shared id: one row per book that loses it, naming the book that keeps it', () => {
    const g: SidGroup = {
      key: 'bookmeter',
      value: '123',
      outcome: 'settled',
      how: 'record',
      why: null,
      record: ['本 1'],
      books: [
        {
          uuid: 'a',
          calibreId: 1,
          title: '本 1',
          series: null,
          number: null,
          keeps: true,
          proposal: null
        },
        {
          uuid: 'b',
          calibreId: 2,
          title: '本 2',
          series: null,
          number: null,
          keeps: false,
          proposal: 'applied'
        }
      ],
      elsewhere: []
    };
    const rows = sidChanges(g, null);
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ old: '123', now: NONE });
    expect(rows[0].book.title).toBe('本 2');
    expect(rows[0].source).toMatch(/^stays on “本 1”/);
    expect(rows[0].source).toMatch(/written$/);
    // A check row whose id is no longer listed can still be marked.
    expect(sidSpotRow({ uuid: 'x', key: 'isbn', verdict: null, group: null }, null).text).toMatch(
      /no longer listed/
    );
    expect(sidSpotRow({ uuid: 'b', key: 'bookmeter', verdict: null, group: g }, null).text).toBe(
      '読書メーター 123 is not this book’s, and is taken off; it stays on “本 1”'
    );
  });

  it('a new link reads none → the id; a saved one that differs is a sentence, never a change', () => {
    const m = {
      uuid: 'u',
      calibreId: 3,
      labeled: false,
      site: 'amazon',
      how: 'record',
      state: 'ok',
      book: { title: '本', authors: ['著者'], series: null, number: null, decidedTitle: null },
      store: {
        id: 'B000000001',
        title: '本 (Kindle)',
        url: 'https://www.amazon.co.jp/dp/B000000001'
      },
      saved: null,
      proposal: null,
      verdict: null
    } as unknown as LinkItem;
    expect(linkChange(m, null)).toMatchObject({ field: 'Amazon', old: NONE, now: 'B000000001' });
    const saved = { ...m, state: 'saved', saved: { id: 'B000000002', url: 'x' } } as LinkItem;
    const row = linkChange(saved, null);
    expect(row.old).toBeNull();
    expect(row.now).toBeNull();
    expect(row.text).toBe('Saved: B000000002. Its series’ list has B000000001.');
    expect(linkSpotRow(m, null).text).toBe('Amazon B000000001 is this book’s page');
  });

  it('a series from RanobeDB: the series now → the one it lists', () => {
    const b = {
      uuid: 'u',
      calibreId: 5,
      title: '本 外伝',
      series: '本',
      index: 3,
      outcome: 'move',
      name: '本 外伝',
      number: 1,
      why: 'a side story',
      entry: { sid: '1', bid: '2', list: '本 外伝', title: '本 外伝 1' },
      proposal: 'applied'
    } as unknown as RdbBook;
    const row = rdbChange(b, null);
    expect(row.field).toBe('Series');
    expect(row.old).toContain('本');
    expect(row.now).toContain('本 外伝');
    expect(row.source).toBe('a side story · written');
    expect(row.links.map((l) => l.url)).toEqual([
      'https://ranobedb.org/book/2',
      'https://ranobedb.org/series/1'
    ]);
    expect(rdbSpotRow({ uuid: 'u', verdict: null, book: null }, null).text).toMatch(
      /no longer listed/
    );
  });

  it('a pair of series names: a card with both names, the choices, and the user’s choice', () => {
    const book = (calibreId: number, title: string) => ({
      uuid: `u${calibreId}`,
      calibreId,
      title,
      authors: ['著者'],
      index: 1,
      kind: 'novel',
      links: calibreId === 2 ? [{ site: 'Amazon', url: 'https://example.com/2' }] : []
    });
    const p = {
      id: 9,
      short: '本',
      long: '本 新装版',
      group: 'g',
      added: '',
      kept: '本',
      shortBooks: 2,
      longBooks: 1,
      answer: 'review',
      rule: null,
      held: null,
      note: null,
      signals: {
        collisions: 0,
        collisionsWithin: 0,
        collisionExamples: [],
        sharedAuthors: ['著者'],
        longWithShortAuthor: 0,
        ranobedb: 'none',
        amazon: 'none',
        storeNamesOther: false,
        spinoff: null,
        mixed: null
      },
      books: { short: [book(1, '本 1'), book(2, '本 2')], long: [book(3, '本 新装版 1')] },
      decision: null,
      merge: {}
    } as unknown as SeriesPair;
    const card = pairCard(p, 'lib', (name) => `/library?q=${name}`);
    expect(card.sides.map((s) => s.side)).toEqual(['「本」 · 2 books', '「本 新装版」 · 1 book']);
    expect(card.sides[0]).toMatchObject({
      title: '本 1',
      calibreId: 1,
      library: 'lib',
      href: '/library?q=本',
      linkLabel: 'Open the series'
    });
    expect(card.sides[0].lines).toEqual(['#1 · 著者', '#1 本 2 — 著者']);
    // Each listed book keeps the links to its store pages, on its own line.
    expect(card.sides[0].lineLinks).toEqual([
      [],
      [{ label: 'Amazon', url: 'https://example.com/2' }]
    ]);
    expect(card.choices.map((c) => c.label)).toEqual(['Merge', 'Keep separate']);
    expect(card.chosen).toBeNull();
    expect(card.why).toContain('kept name if merged: 「本」');

    const mine = pairCard(
      { ...p, decision: { decision: 'different', by: 'you', note: null, at: 1 } },
      null,
      () => null
    );
    expect(mine.chosen).toBe('Keep separate');

    // Two books would share a number: Merge is not offered, and the card says why.
    const clash = pairCard(
      { ...p, signals: { ...p.signals, collisions: 1 } } as SeriesPair,
      null,
      () => null
    );
    expect(clash.choices.map((c) => c.label)).toEqual(['Keep separate']);
    expect(clash.why).toMatch(/Merge is not offered: two books would share a number/);
  });
});
