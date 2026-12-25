/**
 * One pipeline P3 (the user's "Start P3", 2026-12-16): Series from RanobeDB and Bookmeter links
 * on the daily run. Their rules carry a version, and the daily pass writes only under the version
 * whose whole-library spot check the user passed: the pins below fail when a rules file changes
 * without its version. Bookmeter links' daily pass is tested beside its card
 * (tests/bookmeter-listing.test.ts: the same decisions as the card's own run, listed, written
 * only under approved rules); Series from RanobeDB's on a copy of the live library
 * (scripts/pipeline-whole.ts daily / compare: decisions.md "One pipeline P3").
 */
import { createHash } from 'crypto';
import { readFileSync } from 'fs';
import path from 'path';
import { describe, expect, it } from 'vitest';
import { RDB_RULES_VERSION } from '../src/cleanup/rdb-series/pass';
import { BL_RULES_VERSION } from '../src/cleanup/stage4/bookmeter-listing';

const SRC = path.join(__dirname, '..', 'src', 'cleanup');
/** One hash over the files, line endings aside (the checkout is CRLF on Windows). */
const hashOf = (files: string[]): string => {
  const h = createHash('sha256');
  for (const f of files) h.update(readFileSync(path.join(SRC, f), 'utf8').replace(/\r\n/g, '\n'));
  return h.digest('hex').slice(0, 16);
};

describe('one pipeline P3: the two cards’ rules carry a version', () => {
  // What each card decides with. A change to any of these files needs the card's version bumped
  // (RDB_RULES_VERSION / BL_RULES_VERSION) and its new hash added here: the daily pass then only
  // lists that card's changes until the user passes a whole-library spot check under the new
  // version. A change that cannot alter a decision (a comment, the card's display) keeps the
  // version: replace the hash of the current version instead, and say so in the commit.
  const RDB_FILES = ['rdb-series/rules.ts', 'rdb-series/pass.ts'];
  const BL_FILES = [
    'stage4/bookmeter-listing.ts',
    'stage4/bookmeter-same.ts',
    'stage4/bookmeter-rules.ts',
    'stage4/store-links.ts',
    'stage4/listing-publisher.ts',
    'stage4/listing-edition.ts',
    'stage4/imprint.ts',
  ];
  const RDB_PINS: Record<number, string> = {
    1: '655ecdf9f94baf0d',
    // Re-pinned 2026-12-22: a look that leaves nothing to write and nothing waiting stands in
    // for the spot check (pipeline/empty-look.ts); no decision changes.
    // Re-pinned 2026-12-25: a title that prints its own count of a list that starts again is held
    // (countsAnew). Hold only: over all 55,896 books of japanese-library no decision changes.
    2: 'ce98087654b3b60a',
  };
  const BL_PINS: Record<number, string> = {
    1: '12b8197f03c99084',
    2: 'bb00843c1379f6bf',
    3: 'a894b7aca5abd3f6',
    // Re-pinned 2026-12-22: the held-listing guard only keeps a saved listing (never picks another),
    // and a look that leaves nothing to write and nothing waiting stands in for the spot check
    // (pipeline/empty-look.ts); no decision changes.
    4: '97a1c6c4a9db7bdd',
    // A revised edition keeps its own listing, put back only on a listing a store sells
    // (2026-12-22).
    5: '3e39e3c82fac1188',
    6: 'ce6e5396390079e4',
    // A 「[N巻] …」 listing is an audiobook's only until its own page proves it a book's
    // (format and publisher; KADOKAWA's own e-book listings, 2026-12-22).
    7: 'f31d4f0aa36bba7c',
    // A link never moves to another publisher's edition (listing-publisher.ts, 2026-12-24); the
    // publisher rules' files are pinned from here on.
    8: 'a9e280689d219ac5',
  };

  it('Series from RanobeDB: its files are those of its version', () => {
    expect(
      hashOf(RDB_FILES),
      'the card’s rule files changed: bump RDB_RULES_VERSION and pin the new hash (or re-pin if no decision can change)',
    ).toBe(RDB_PINS[RDB_RULES_VERSION]);
  });

  it('Bookmeter links: its files are those of its version', () => {
    expect(
      hashOf(BL_FILES),
      'the card’s rule files changed: bump BL_RULES_VERSION and pin the new hash (or re-pin if no decision can change)',
    ).toBe(BL_PINS[BL_RULES_VERSION]);
  });
});
