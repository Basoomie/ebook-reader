/**
 * One pipeline P2: More Bookmeter matches' two-proof rule (stage4/bookmeter-proof.ts), which the
 * daily pass writes by itself. The pin below fails when a file the rule decides with changes
 * without its version: the daily pass then lists those matches until the rule is measured again
 * (every match read, none wrong) and the new version approved.
 */
import { createHash } from 'crypto';
import { readFileSync } from 'fs';
import path from 'path';
import { describe, expect, it } from 'vitest';
import {
  BM_PROOF_APPROVED_VERSION,
  BM_PROOF_RULES_VERSION,
  compareIds,
  isbn13Of,
  listingIds,
  proveMatch,
} from '../src/cleanup/stage4/bookmeter-proof';
import type { SameBook } from '../src/cleanup/stage4/bookmeter-same';
import type { BookmeterHit } from '../src/cleanup/stage4/store-links';

/** A store list as Bookmeter sends it (links escaped as &, the Amazon link first). */
const list = (o: { dp?: string; isbn?: string; bw?: string }): string =>
  JSON.stringify({
    resources: [
      ...(o.dp
        ? [
            {
              alphabet_name: 'amazon',
              url: `https://www.amazon.co.jp/dp/${o.dp}/ref=as_li_tf_tl?camp=247&creative=1211`,
            },
          ]
        : []),
      ...(o.isbn
        ? [
            {
              alphabet_name: 'kinokuniya',
              url: `https://ck.jp.ap.valuecommerce.com/servlet/referral?sid=1&vc_url=https%3A%2F%2Fwww.kinokuniya.co.jp%2Ff%2Fdsg-01-${o.isbn}`,
            },
          ]
        : []),
      ...(o.bw ? [{ alphabet_name: 'bookwalker', url: `https://bookwalker.jp/de${o.bw}/` }] : []),
    ],
  }).replace(/&/g, '\\u0026');

const BW = '0f3c1d2e-1111-4222-8333-944455556666';
const BW2 = 'aaaaaaaa-1111-4222-8333-944455556666';
const hit = (id: string, title: string, authors: string[]): BookmeterHit =>
  ({ id, title, authors, pages: 200 }) as BookmeterHit;
const book = (title: string, authors: string[]): SameBook => ({
  title,
  authors,
  series: null,
  fmt: 'light novel',
  own: [title],
});

describe('More Bookmeter matches: the two-proof rule', () => {
  it('reads the ids a store list names, the Amazon link’s too (ISBN-10 as ISBN-13)', () => {
    const l = listingIds(list({ dp: '4048655450', bw: BW }));
    expect(l.amazon).toBe('4048655450');
    expect(l.isbns).toEqual(['9784048655453']);
    expect(l.stores.bookwalker).toBe(BW);
    expect(isbn13Of('4-04-865545-0')).toBe('9784048655453');
    expect(isbn13Of('B0ABCDEFGH')).toBeNull();
  });

  it('an e-book’s ASIN and a print ISBN-10 are not two answers to one question', () => {
    expect(compareIds({ asin: 'B0ABCDEFGH' }, listingIds(list({ dp: '4048655450' })))).toEqual({
      agree: [],
      differ: [],
    });
    expect(compareIds({ asin: 'B0ABCDEFGH' }, listingIds(list({ dp: 'B0ZZZZZZZZ' })))).toEqual({
      agree: [],
      differ: ['amazon'],
    });
  });

  it('proves a match: one listing names the book’s own id, the authors and volume agree', () => {
    const p = proveMatch({ bookwalker: BW }, book('ドラゴンブラッド 9', ['伊上円']), [
      { hit: hit('91', 'ドラゴンブラッド 9 竜の血', ['伊上 円']), body: list({ bw: BW }) },
      { hit: hit('92', 'ドラゴンブラッド 8', ['伊上 円']), body: list({ bw: BW2 }) },
    ]);
    expect(p?.hit.id).toBe('91');
    expect(p?.agree).toEqual(['bookwalker']);
  });

  it('refuses another author’s book of the same title that the book’s saved id points at (視線)', () => {
    expect(
      proveMatch({ bookwalker: BW }, book('視線', ['石沢英太郎']), [
        { hit: hit('5', '視線', ['永嶋 恵美']), body: list({ bw: BW }) },
      ]),
    ).toBeNull();
  });

  it('refuses another volume, two such listings, a list not read and an id that differs', () => {
    const b = book('ドラゴンブラッド 9', ['伊上円']);
    expect(
      proveMatch({ bookwalker: BW }, b, [
        { hit: hit('8', 'ドラゴンブラッド 8', ['伊上 円']), body: list({ bw: BW }) },
      ]),
    ).toBeNull();
    expect(
      proveMatch({ bookwalker: BW }, b, [
        { hit: hit('91', 'ドラゴンブラッド 9', ['伊上 円']), body: list({ bw: BW }) },
        { hit: hit('93', 'ドラゴンブラッド 9 特装版', ['伊上 円']), body: list({ bw: BW }) },
      ]),
    ).toBeNull();
    expect(
      proveMatch({ bookwalker: BW }, b, [
        { hit: hit('91', 'ドラゴンブラッド 9', ['伊上 円']), body: list({ bw: BW }) },
        { hit: hit('92', 'ドラゴンブラッド 8', ['伊上 円']), body: null },
      ]),
    ).toBeNull();
    expect(
      proveMatch({ bookwalker: BW, isbn: '9784048655453' }, b, [
        {
          hit: hit('91', 'ドラゴンブラッド 9', ['伊上 円']),
          body: list({ bw: BW, isbn: '9784040000006' }),
        },
      ]),
    ).toBeNull();
    // A book holding no id to compare is never proven.
    expect(
      proveMatch({}, b, [
        { hit: hit('91', 'ドラゴンブラッド 9', ['伊上 円']), body: list({ bw: BW }) },
      ]),
    ).toBeNull();
  });
});

const SRC = path.join(__dirname, '..', 'src', 'cleanup');
const hashOf = (files: string[]): string => {
  const h = createHash('sha256');
  for (const f of files) h.update(readFileSync(path.join(SRC, f), 'utf8').replace(/\r\n/g, '\n'));
  return h.digest('hex').slice(0, 16);
};

describe('More Bookmeter matches: the two-proof rule carries a version', () => {
  // Everything the daily pass writes by itself with: the two-proof rule, the same-title rule
  // (bookmeter-plain.ts, since version 3), the same-book check and what it reads titles,
  // authors and volumes with, and the store-list parser. A change to any of these needs
  // BM_PROOF_RULES_VERSION bumped and its hash pinned here; the daily pass then lists those
  // matches until the rule is measured again on new books (every match read, none wrong) and
  // BM_PROOF_APPROVED_VERSION follows on the user's word. A change that cannot alter a decision
  // keeps the version: re-pin its hash and say so in the commit.
  const FILES = [
    'stage4/bookmeter-proof.ts',
    'stage4/bookmeter-plain.ts',
    'stage4/bookmeter-release.ts',
    'stage4/bookmeter-same.ts',
    'stage4/bookmeter-rules.ts',
    'stage4/store-links.ts',
    'stage4/rules-v3.ts',
    'stage4/pick.ts',
    'stage4/ref-text.ts',
    'title-rules.ts',
  ];
  const PINS: Record<number, string> = {
    1: '3f1cdb5f83d7c3af',
    2: '1239d6fac28890ba',
    // Re-pinned 2026-12-22: audioListing takes an optional page check (a 「[N巻] …」 listing whose
    // own page proves it a book's); the two-proof rule passes none, so no decision changes.
    3: 'fd7c980e85dd016e',
    // bookmeter-release.ts joined (holds only).
    4: '83a3e04b34f20b63',
  };

  it('its files are those of its version', () => {
    expect(
      hashOf(FILES),
      'the two-proof rule’s files changed: bump BM_PROOF_RULES_VERSION and pin the new hash (or re-pin if no decision can change)',
    ).toBe(PINS[BM_PROOF_RULES_VERSION]);
  });

  it('writes only under the approved version', () => {
    expect(BM_PROOF_APPROVED_VERSION).toBe(4);
  });
});
