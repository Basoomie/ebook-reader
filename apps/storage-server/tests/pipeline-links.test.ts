/**
 * One pipeline P2 (the user's plan, 2026-12-13): the link cards on the daily run. Their rules
 * carry a version, and the daily run writes only under the version whose whole-library spot check
 * the user passed: the pins below fail when a rules file changes without its version.
 * The daily passes themselves are tested beside their cards (tests/link-discovery.test.ts,
 * tests/series-links.test.ts: the same answers as the card's own run, listed, written only when
 * told to).
 */
import { createHash } from 'crypto';
import { readFileSync } from 'fs';
import path from 'path';
import { describe, expect, it } from 'vitest';
import { SL_RULES_VERSION } from '../src/cleanup/series-links/pass';
import { LD_RULES_VERSION } from '../src/cleanup/stage4/link-discovery';

const SRC = path.join(__dirname, '..', 'src', 'cleanup');
/** One hash over the files, line endings aside (the checkout is CRLF on Windows). */
const hashOf = (files: string[]): string => {
  const h = createHash('sha256');
  for (const f of files) h.update(readFileSync(path.join(SRC, f), 'utf8').replace(/\r\n/g, '\n'));
  return h.digest('hex').slice(0, 16);
};

describe('one pipeline P2: the link cards’ rules carry a version', () => {
  // What each card decides with. A change to any of these files needs the card's version bumped
  // (LD_RULES_VERSION / SL_RULES_VERSION) and its new hash added here: the daily run then only
  // lists that card's links until the user passes a whole-library spot check under the new
  // version. A change that cannot alter a decision (a comment, the card's display) keeps the
  // version: replace the hash of the current version instead, and say so in the commit.
  const LD_FILES = ['stage4/link-rules.ts', 'stage4/link-discovery.ts'];
  const SL_FILES = [
    'series-links/pass.ts',
    'series-links/natively-series.ts',
    'stage4/link-rules.ts',
    'stage4/store-links.ts',
  ];
  const LD_PINS: Record<number, string> = {
    1: 'a0572253818e996e',
    2: '77b1a68de7976b42',
    3: 'd0ed9e28cdc9c329',
    // Re-pinned 2026-12-21: link-discovery.ts lets a look that listed nothing be switched On
    // (emptyLook); no link is decided differently.
    // Re-pinned 2026-12-22: a look that leaves nothing to write and nothing waiting stands in
    // for the spot check (pipeline/empty-look.ts); no decision changes.
    4: '4a1c283da92d43f3',
  };
  const SL_PINS: Record<number, string> = {
    1: 'ea1331f6ab2aa24f',
    2: 'ea8f278e2041f048',
    // Re-pinned 2026-12-21, twice: link-rules.ts gained the RanobeDB-on-manga rule and then the
    // BOOK☆WALKER novels' list rule; this card's only call (seriesEntries and seriesPick for Amazon,
    // without a site) reaches neither.
    3: 'b2d7c5cb2ed8e0a4',
    // 2026-12-21: a volume picked by its number is found only when its own Natively page names an
    // id the book holds, never across editions cut into other volumes, never the other form for a
    // book with no format tag.
    // Re-pinned 2026-12-22: a look that leaves nothing to write and nothing waiting stands in
    // for the spot check (pipeline/empty-look.ts); no decision changes.
    // Re-pinned 2026-12-22 again: audioListing takes an optional page check that this card never
    // passes; no decision changes.
    // Re-pinned 2026-12-25: status() also says whether the look waits for stage 4; no decision changed.
    4: 'd9e77947ddfb0618',
  };

  it('More direct links: its files are those of its version', () => {
    expect(
      hashOf(LD_FILES),
      'the links card’s rule files changed: bump LD_RULES_VERSION and pin the new hash (or re-pin if no decision can change)',
    ).toBe(LD_PINS[LD_RULES_VERSION]);
  });

  it('Store links in a series: its files are those of its version', () => {
    expect(
      hashOf(SL_FILES),
      'the series-links card’s rule files changed: bump SL_RULES_VERSION and pin the new hash (or re-pin if no decision can change)',
    ).toBe(SL_PINS[SL_RULES_VERSION]);
  });
});
