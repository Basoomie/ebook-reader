/**
 * English books part C: stages 2 and 3 for an English library and its import, and nothing
 * Japanese changed: the language switches (stage2-lang.ts, stage3-lang.ts), the English rules
 * (src/cleanup/en/), the gates on labels named by SHA-256, and the rule set's wording.
 */
import fs from 'fs';
import os from 'os';
import path from 'path';
import { afterAll, describe, expect, it } from 'vitest';

import { decideEn } from '../src/cleanup/en/decide';
import { pageTextEn, pagesFromDocs, type EnFileEvidence } from '../src/cleanup/en/file-facts';
import { editionKindEn } from '../src/cleanup/en/kinds';
import { WORD_SAMPLE_MOD, WORD_WINDOW, wordKey, wordUnits } from '../src/cleanup/en/shingles';
import {
  englishLabelsFile,
  evaluateGateEn,
  type EnLabel,
  type EnScoredBook,
} from '../src/cleanup/en/stage2-gate';
import {
  AMAZON_US,
  authorGroupEn,
  calibreAuthorsFromFile,
  proposeStage2En,
  titleGroupEn,
} from '../src/cleanup/en/stage2-rules';
import { asLabeled, englishPairsFile, loadEnPairs, outcomeOf } from '../src/cleanup/en/stage3-gate';
import { EN_RULES, JA_RULES, noRulesMessage, partialRulesNote } from '../src/cleanup/lang/rules';
import { DEFAULT_SETTINGS } from '../src/cleanup/settings';
import { stage3RulesKey } from '../src/cleanup/stage3';
import { calibreBookKind, editionKind } from '../src/cleanup/stage3-kinds';
import type { ExtraText } from '../src/cleanup/stage3-sketch';
import { EN_STAGE2, JA_STAGE2, stage2LangOf } from '../src/cleanup/stage2-lang';
import { EN_STAGE3, JA_STAGE3, stage3LangOf } from '../src/cleanup/stage3-lang';
import {
  authorGroup,
  proposeStage2,
  titleGroup,
  type CalibreFacts,
  type FileFacts,
} from '../src/cleanup/stage2-rules';
import {
  DEFAULT_DUPLICATE_SETTINGS,
  classifyPair,
  type PairMeasure,
} from '../src/cleanup/stage3-rules';
import { containment, sketchOf, sortedUnique, windowHashes } from '../src/cleanup/stage3-sketch';

const en = (over: Partial<EnFileEvidence> = {}): EnFileEvidence => ({
  v: 1,
  titles: [],
  creators: [],
  series: null,
  pages: [],
  ...over,
});

const fileOf = (over: Partial<FileFacts> = {}): FileFacts => ({
  title: null,
  creators: [],
  publishers: [],
  languages: [],
  identifiers: [],
  asin: null,
  cover: null,
  ...over,
});

const calOf = (over: Partial<CalibreFacts> = {}): CalibreFacts => ({
  title: '',
  titleSort: null,
  authors: [],
  authorSort: null,
  tags: [],
  hasCover: false,
  cover: null,
  identifiers: {},
  publisher: null,
  languages: [],
  illustrators: [],
  ...over,
});

/** A book as the import leaves it: Calibre holds the file's own title and authors. */
function imported(file: FileFacts, over: Partial<CalibreFacts> = {}): CalibreFacts {
  return calOf({
    title: file.title ?? '',
    authors: calibreAuthorsFromFile(file.en?.creators ?? []),
    ...over,
  });
}

describe('nothing Japanese changes', () => {
  it('names today’s functions and constants as the Japanese switches', () => {
    expect(stage2LangOf('ja')).toBe(JA_STAGE2);
    expect(stage2LangOf(null)).toBe(JA_STAGE2);
    expect(stage2LangOf('')).toBe(JA_STAGE2);
    // The Japanese proposals are proposeStage2's, whatever the source file is called.
    const jaFile = fileOf({
      title: '本のタイトル',
      creators: [{ name: '作者', role: 'aut' }] as never,
    });
    const jaCal = calOf({ title: 'Unknown', authors: ['Unknown'] });
    expect(JA_STAGE2.propose(jaCal, jaFile, { calibreId: 7 }, 'a file name.epub')).toEqual(
      proposeStage2(jaCal, jaFile, { calibreId: 7 }),
    );
    expect(JA_STAGE2.titleGroup).toBe(titleGroup);
    expect(JA_STAGE2.authorGroup).toBe(authorGroup);
    expect(JA_STAGE2.extra).toBeUndefined();
    expect(JA_STAGE2.labels).toBe('calibre-id');
    // Every stored Japanese file fact stays current: nothing is read again.
    expect(JA_STAGE2.factsCurrent({} as FileFacts)).toBe(true);

    expect(stage3LangOf('ja')).toBe(JA_STAGE3);
    expect(stage3LangOf(null)).toBe(JA_STAGE3);
    expect(JA_STAGE3).toMatchObject({
      unit: 'characters',
      minRun: 100,
      minContext: 500,
      minOmnibusUnits: 10_000,
      rulesKey: '',
      labels: 'calibre-id',
    });
    expect(JA_STAGE3.kind).toBe(editionKind);
    // The pair rules read the settings as they are, with no options, and no source name.
    expect(JA_STAGE3.pairSettings(DEFAULT_DUPLICATE_SETTINGS)).toBe(DEFAULT_DUPLICATE_SETTINGS);
    expect(JA_STAGE3.pairOptions).toEqual({});
    expect(JA_STAGE3.sourceNameKind).toBe(false);
    expect(JA_STAGE3.imageOnlyMax(DEFAULT_DUPLICATE_SETTINGS)).toBe(
      DEFAULT_DUPLICATE_SETTINGS.imageOnlyMaxChars,
    );
  });

  it('keeps stage 3’s rules key for Japanese; English has its own', () => {
    const d = DEFAULT_DUPLICATE_SETTINGS;
    expect(stage3RulesKey(d, JA_STAGE3)).toBe(stage3RulesKey(d));
    expect(stage3RulesKey(d, EN_STAGE3)).toBe(
      `${stage3RulesKey({ ...d, bothWays: d.bothWaysWords })}|en2`,
    );
    // English settings are no part of a Japanese library's key.
    expect(stage3RulesKey({ ...d, imageOnlyMaxWords: 999 })).toBe(stage3RulesKey(d));
    expect(stage3RulesKey({ ...d, bothWaysWords: 0.9 })).toBe(stage3RulesKey(d));
    // English's key follows its own limit.
    expect(stage3RulesKey({ ...d, bothWaysWords: 0.9 }, EN_STAGE3)).not.toBe(
      stage3RulesKey(d, EN_STAGE3),
    );
  });

  it('keeps the Japanese rule set; English gets stages 2 and 3 and the import (part D: 4)', () => {
    expect(JA_RULES.stages).toEqual([2, 3, 4, 5]);
    expect(JA_RULES.pauseScope).toBe('');
    expect(EN_RULES).toMatchObject({
      stages: [2, 3, 4],
      arrivals: true,
      passes: false,
      pauseScope: 'lang:en',
      ai: null,
    });
    expect(partialRulesNote('ja', JA_RULES)).toBeNull();
    expect(partialRulesNote('en', EN_RULES)).toBe(
      'The cleanup has no rules for stage 5 of English books yet: only stages 1, 2, 3 and 4 (stage 4 as Preview only), new arrivals and the safety checks run in this library',
    );
    // Part A's words for a language without any rules are as they were.
    expect(noRulesMessage('fr', 'Stage 2')).toBe(
      'Stage 2 has no rules for French books yet: only stage 1 (identical files) and the safety checks run in this library',
    );
    expect(noRulesMessage('en', 'Stage 5', EN_RULES.stages)).toBe(
      'Stage 5 has no rules for English books yet: only stages 1, 2, 3 and 4 and the safety checks run in this library',
    );
  });
});

describe('English stage 3: words, not letters', () => {
  it('folds case and the apostrophe’s shape, and keeps a word’s letters', () => {
    expect(WORD_WINDOW).toBe(8);
    expect(WORD_SAMPLE_MOD).toBe(32);
    expect(wordKey('Don’t')).toBe(wordKey("DON'T"));
    expect(wordKey('café')).toBe('café');
    expect(Array.from(wordUnits(['The', 'QUICK']))).toEqual(
      Array.from(wordUnits(['the', 'quick'])),
    );
    expect(wordUnits(['a', 'b', 'c']).length).toBe(3);
    expect(wordUnits(['night'])[0]).not.toBe(wordUnits(['knight'])[0]);
  });

  it('finds the same text in two books by their 8-word windows, and none in other text', () => {
    // Words drawn by a small fixed generator (the same words every run).
    const words = (seed: number, n: number) => {
      let x = seed * 2654435761;
      return Array.from({ length: n }, () => {
        x = (Math.imul(x ^ (x >>> 15), 2246822519) + 0x9e3779b9) | 0;
        return `w${(x >>> 0) % 5003}`;
      });
    };
    const a = words(1, 4000);
    // The same book with a foreword of its own before the text.
    const b = [...words(2, 400), ...a];
    const other = words(3, 4000);
    const set = (ws: string[]) => sortedUnique(windowHashes(wordUnits(ws)));
    const same = containment(set(a), set(b));
    expect(same.aInB).toBeGreaterThan(0.99);
    expect(same.bInA).toBeGreaterThan(0.88);
    expect(same.bInA).toBeLessThan(0.93);
    const none = containment(set(a), set(other));
    expect(none.aInB).toBeLessThan(0.01);
    // The 1-in-32 sample keeps about that share of the windows.
    const sketch = sketchOf(windowHashes(wordUnits(a)), WORD_SAMPLE_MOD);
    expect(sketch.length).toBeGreaterThan(4000 / 32 / 2);
    expect(sketch.length).toBeLessThan((4000 / 32) * 2);
  });

  it('counts its limits in words', () => {
    expect(EN_STAGE3).toMatchObject({
      unit: 'words',
      minRun: 20,
      minContext: 100,
      minOmnibusUnits: 2000,
      labels: 'sha256',
    });
    expect(EN_STAGE3.imageOnlyMax(DEFAULT_DUPLICATE_SETTINGS)).toBe(
      DEFAULT_DUPLICATE_SETTINGS.imageOnlyMaxWords,
    );
    expect(DEFAULT_SETTINGS.duplicates.imageOnlyMaxWords).toBe(200);
  });

  it('reads the English kind words from a title', () => {
    const kind = (t: string) => editionKindEn([t]).kind;
    expect(kind('Mistborn (sample file, only includes up through chapter 5)')).toBe('sample');
    expect(kind('The Books of Ember Omnibus')).toBe('omnibus');
    expect(kind('3 Books in 1')).toBe('omnibus');
    expect(kind('Harry Potter Books 1-3')).toBe('omnibus');
    expect(kind('Dune + Dune Messiah')).toBe('omnibus');
    expect(kind('The Hunger Games Trilogy')).toBe('omnibus');
    // One volume of a trilogy is a book.
    expect(kind('The Hunger Games Trilogy, Book 1')).toBe('full');
    expect(kind('Reminiscences of a Stock Operator: Annotated Edition')).toBe('special');
    expect(kind('The Odyssey (Penguin Classics Deluxe Edition)')).toBe('special');
    // A later or revised edition is the book's text.
    expect(kind('Deep Work, Second Edition')).toBe('full');
    expect(kind('Atomic Habits')).toBe('full');
    expect(kind('Excerpt from a diary')).toBe('full');
    // Any title of the file counts (the OPF's and the file's name).
    expect(editionKindEn(['Atomic Habits', null, 'Atomic Habits (Free Preview)']).kind).toBe(
      'sample',
    );
    // The Japanese words are not read for English, nor the English ones for Japanese.
    expect(kind('試し読み増量版')).toBe('full');
    expect(editionKind(['The Books of Ember Omnibus']).kind).toBe('full');
  });

  it('applies stage 3’s own pair rules to the English kinds', () => {
    const d = DEFAULT_DUPLICATE_SETTINGS;
    const m = (aInB: number, bInA: number): PairMeasure => ({
      aInB,
      bInA,
      extraA: null,
      extraB: null,
    });
    const book = (id: number, kind: ReturnType<typeof editionKindEn>['kind']) => ({
      calibreId: id,
      kind,
      chars: 80_000,
    });
    expect(classifyPair(book(1, 'full'), book(2, 'full'), m(0.99, 0.97), d).cls).toBe('duplicate');
    // A single book inside an omnibus: both stay.
    expect(classifyPair(book(1, 'omnibus'), book(2, 'full'), m(0.28, 0.997), d).cls).toBe('never');
    // An annotated edition with twice the text: never removed by itself.
    expect(classifyPair(book(1, 'full'), book(2, 'special'), m(0.968, 0.527), d).cls).toBe(
      'review',
    );
    expect(classifyPair(book(1, 'sample'), book(2, 'full'), m(0.99, 0.05), d).cls).toBe('never');
    expect(classifyPair(book(1, 'full'), book(2, 'full'), m(0.02, 0.02), d).cls).toBe('different');
  });

  it('needs 95 % both ways for the same text (editions with their own index stay apart)', () => {
    const d = DEFAULT_DUPLICATE_SETTINGS;
    const en = EN_STAGE3.pairSettings(d);
    expect(en.bothWays).toBe(0.95);
    expect(d.bothWays).toBe(0.8);
    const book = (id: number) => ({ calibreId: id, kind: 'full' as const, chars: 80_000 });
    // B024/B025 (two editions of Games People Play): 86.3 % / 89.1 % in common.
    const m: PairMeasure = { aInB: 0.863, bInA: 0.891, extraA: null, extraB: null };
    expect(classifyPair(book(1), book(2), m, d).cls).toBe('duplicate');
    expect(classifyPair(book(1), book(2), m, en, EN_STAGE3.pairOptions).cls).toBe('review');
  });

  it('keeps the copy holding everything when the other has no text of its own', () => {
    const d = { ...DEFAULT_DUPLICATE_SETTINGS, spreadKeepBoth: 0.08, spreadIgnore: 0.01 };
    const en = EN_STAGE3.pairSettings(d);
    const extra = (runs: number[], interleaved: number, length: number): ExtraText => ({
      extraChars: runs.reduce((x, y) => x + y, 0),
      runs: runs.map((r, i) => ({ start: i * 1000, length: r, interleaved: i < interleaved })),
      interleavedRuns: interleaved,
      interleavedChars: runs.slice(0, interleaved).reduce((x, y) => x + y, 0),
      interleavedShare: runs.slice(0, interleaved).reduce((x, y) => x + y, 0) / length,
      chaptersTouched: interleaved ? 1 : 0,
    });
    const book = (id: number, chars: number) => ({ calibreId: id, kind: 'full' as const, chars });
    // H093/H094 (The Paradox of Choice): H093 has a P.S. section inside; H094 nothing of its own.
    const m: PairMeasure = {
      aInB: 0.9565,
      bInA: 0.999,
      extraA: extra([2260, 327, 246], 3, 76_460),
      extraB: extra([], 0, 73_114),
    };
    const v = classifyPair(book(1, 76_460), book(2, 73_114), m, en, EN_STAGE3.pairOptions);
    expect(v).toMatchObject({ cls: 'superset', rule: 'holds_all', container: 'a' });
    // The same pair without the option (Japanese): the extra text sends it to review, as before.
    expect(classifyPair(book(1, 76_460), book(2, 73_114), m, en).rule).toBe('spread_borderline');
    // Both copies with text of their own (Deep Work: a 182-word run in the shorter): review.
    const both: PairMeasure = { ...m, extraB: extra([182, 84], 0, 73_114) };
    expect(
      classifyPair(book(1, 76_460), book(2, 73_114), both, en, EN_STAGE3.pairOptions).rule,
    ).toBe('spread_borderline');
  });

  it('reads a preview from the name of the file the import added it from', () => {
    expect(EN_STAGE3.sourceNameKind).toBe(true);
    const book = {
      title: 'Behold a Pale Horse',
      filePath: 'William Cooper/Behold a Pale Horse (12)/Behold a Pale Horse - William Cooper.epub',
    };
    expect(calibreBookKind(null, book, null, EN_STAGE3.kind).kind).toBe('full');
    expect(
      calibreBookKind(null, book, null, EN_STAGE3.kind, ['Behold a Pale Horse (sample file)']).kind,
    ).toBe('sample');
    // Japanese: the names it read before, nothing more.
    expect(calibreBookKind(null, book, null)).toEqual(
      editionKind([null, book.title, 'Behold a Pale Horse - William Cooper', null]),
    );
  });
});

describe('English stage 2: the pages the rules read', () => {
  it('reads a document’s text a line per block, as part B cut it', () => {
    expect(
      pageTextEn(
        '<html><head><title>x</title><style>p{}</style></head><body><h1>Deep&nbsp;Work</h1>' +
          '<p>Cal&#160;Newport &amp; Co &#151; &#x2019;s</p><div>a<br/>b</div><script>1</script></body></html>',
      ),
    ).toBe('Deep Work\nCal Newport & Co — ’s\na\nb');
  });

  it('keeps the front pages, then the copyright pages, each document once', () => {
    const pages = pagesFromDocs(
      [
        { name: 'a', text: 'Title page' },
        { name: 'b', text: 'Copyright © 2016. All rights reserved.' },
        { name: 'c', text: 'x'.repeat(7000) },
        { name: 'd', text: 'never read: past the front' },
      ],
      [{ name: 'z', text: 'First published 2016 ISBN 978' }],
    );
    expect(pages.length).toBe(4);
    expect(pages[0]).toBe('Title page');
    expect(pages[1]).toBe('Copyright © 2016. All rights reserved.');
    // A page is cut at 3,000 characters; the fourth document is past the front's 6,000.
    expect(pages[2]).toBe('x'.repeat(3000));
    expect(pages[3]).toBe('First published 2016 ISBN 978');
  });
});

describe('English stage 2: what is proposed', () => {
  const deepWork = fileOf({
    title: 'Deep Work',
    en: en({
      titles: [{ text: 'Deep Work', type: null }],
      creators: [{ name: 'Newport, Cal', role: 'aut', fileAs: null }],
      pages: ['Deep Work\nRules for Focused Success in a Distracted World\nCal Newport'],
    }),
  });

  it('decides the title in the decided form and the author as "First Last"', () => {
    const d = decideEn(deepWork.title, deepWork.en!.creators, deepWork.en!, null);
    expect(d.title.title).toBe('Deep Work: Rules for Focused Success in a Distracted World');
    expect(d.people.authors).toEqual(['Cal Newport']);
  });

  it('writes them over what Calibre took from the file, and lets Calibre sort the author', () => {
    const cal = imported(deepWork);
    expect(cal.authors).toEqual(['Newport, Cal']);
    expect(titleGroupEn(cal, deepWork)).toBe('agree');
    expect(authorGroupEn(cal, deepWork)).toBe('agree');
    const ps = proposeStage2En(cal, deepWork);
    const title = ps.find((p) => p.field === 'title')!;
    expect(title).toMatchObject({
      new: 'Deep Work: Rules for Focused Success in a Distracted World',
      class: 'auto',
      group: 'agree',
    });
    const authors = ps.find((p) => p.field === 'authors')!;
    expect(authors).toMatchObject({ new: ['Cal Newport'], class: 'auto', group: 'agree' });
    // Sent empty, Calibre computes "Newport, Cal" itself.
    expect(authors.extra).toEqual({ author_sort: { old: null, new: '' } });
    // No series is written by stage 2, and nothing without a file is.
    expect(ps.some((p) => (p.field as string) === 'series')).toBe(false);
    expect(proposeStage2En(cal, fileOf({ title: 'Deep Work' }))).toEqual([]);
  });

  it('never changes a title or an author that is Calibre’s own, and shows only a real difference', () => {
    // Yours, spelled another way: nothing.
    const respelled = calOf({
      title: 'DEEP WORK - Rules for focused success in a distracted world',
      authors: ['Cal Newport'],
    });
    expect(titleGroupEn(respelled, deepWork)).toBe('conflict');
    expect(proposeStage2En(respelled, deepWork).filter((p) => p.field === 'title')).toEqual([]);
    // Another title altogether: shown for review, never written by itself.
    const other = calOf({ title: 'So Good They Can’t Ignore You', authors: ['Someone Else'] });
    const ps = proposeStage2En(other, deepWork);
    expect(ps.find((p) => p.field === 'title')).toMatchObject({
      class: 'review',
      group: 'conflict',
    });
    expect(ps.find((p) => p.field === 'authors')).toMatchObject({
      class: 'review',
      group: 'conflict',
    });
    // A later stage's value is never proposed over.
    const owned = imported(deepWork, { owned: ['title', 'authors'] });
    expect(
      proposeStage2En(owned, deepWork).filter((p) => p.field === 'title' || p.field === 'authors'),
    ).toEqual([]);
  });

  it('treats the value stage 2 itself wrote as the file’s own (better rules may write again)', () => {
    const cal = calOf({
      title: 'Deep Work - an older rule’s title',
      authors: ['Cal Newport'],
      wroteHere: ['title'],
    });
    expect(titleGroupEn(cal, deepWork)).toBe('agree');
    expect(proposeStage2En(cal, deepWork).find((p) => p.field === 'title')).toMatchObject({
      class: 'auto',
      new: 'Deep Work: Rules for Focused Success in a Distracted World',
    });
  });

  it('writes the file’s ASIN as amazon; another one already there goes to review', () => {
    const file = { ...deepWork, asin: 'B00X47ZVXM' };
    const add = proposeStage2En(imported(file), file).find((p) => p.field === 'identifiers')!;
    expect(AMAZON_US).toBe('amazon');
    expect(add).toMatchObject({ class: 'auto', new: { amazon: 'B00X47ZVXM' } });
    const has = imported(file, { identifiers: { amazon: 'B000000000', isbn: '9781455586660' } });
    const clash = proposeStage2En(has, file).find((p) => p.field === 'identifiers')!;
    expect(clash.class).toBe('review');
    expect(clash.new).toEqual({ amazon: 'B00X47ZVXM', isbn: '9781455586660' });
    const same = imported(file, { identifiers: { amazon: 'b00x47zvxm' } });
    expect(proposeStage2En(same, file).some((p) => p.field === 'identifiers')).toBe(false);
    // Another book carries the same id (run 43: a volume carried its omnibus's): review only.
    const shared = proposeStage2En(imported(file), file, {
      amazonElsewhere: (a) => a === 'B00X47ZVXM',
    }).find((p) => p.field === 'identifiers')!;
    expect(shared.class).toBe('review');
    expect(shared.reason).toMatch(/Another book/);
  });

  it('fills the publisher and the language only where Calibre has none', () => {
    const file = { ...deepWork, publishers: ['Grand Central Publishing'], languages: ['en-US'] };
    const empty = proposeStage2En(imported(file), file);
    expect(empty.find((p) => p.field === 'publisher')).toMatchObject({
      new: 'Grand Central Publishing',
      class: 'auto',
    });
    expect(empty.find((p) => p.field === 'languages')).toMatchObject({
      new: ['eng'],
      class: 'auto',
    });
    const set = proposeStage2En(imported(file, { publisher: 'Piatkus', languages: ['eng'] }), file);
    expect(set.some((p) => p.field === 'publisher' || p.field === 'languages')).toBe(false);
  });

  it('never proposes a code that names no language ("und": Calibre refuses it)', () => {
    for (const code of ['und', 'UND', 'zxx', 'mul', 'mis']) {
      const file = { ...deepWork, languages: [code] };
      expect(proposeStage2En(imported(file), file).some((p) => p.field === 'languages')).toBe(
        false,
      );
    }
    const mixed = { ...deepWork, languages: ['und', 'en'] };
    expect(
      proposeStage2En(imported(mixed), mixed).find((p) => p.field === 'languages'),
    ).toMatchObject({
      new: ['eng'],
    });
  });

  it('sends a name Calibre would split in two to review', () => {
    const file = fileOf({
      title: 'A Book',
      en: en({
        titles: [{ text: 'A Book', type: null }],
        creators: [{ name: 'Simon and Schuster Staff', role: 'aut', fileAs: null }],
        pages: ['A Book\nSimon and Schuster Staff'],
      }),
    });
    const authors = proposeStage2En(calOf({ title: 'A Book', authors: [] }), file).find(
      (p) => p.field === 'authors',
    );
    if (authors) expect(authors.class).toBe('review');
  });
});

describe('the English stage-2 gate on labels named by SHA-256', () => {
  const settings = DEFAULT_SETTINGS;
  const label = (id: string, title: string, author: string): EnLabel => ({
    id,
    half: 'build',
    title,
    authors: [author],
  });
  /** A labeled book whose file gives `fileTitle`, and stage 2 proposes `proposed` (or nothing). */
  const scored = (i: number, right: boolean, fileRight: boolean): EnScoredBook => {
    const title = `Book ${i}: A Subtitle of Its Own`;
    const fileTitle = fileRight ? title : `Book ${i}`;
    const file = fileOf({
      title: fileTitle,
      en: en({
        titles: [{ text: fileTitle, type: null }],
        creators: [{ name: `Author ${i}`, role: 'aut', fileAs: null }],
      }),
    });
    const cal = imported(file);
    return {
      id: `sha${i}`,
      gold: label(`B${i}`, title, `Author ${i}`),
      cal,
      file,
      proposals:
        right && !fileRight
          ? [
              {
                field: 'title',
                old: cal.title,
                new: title,
                class: 'auto',
                source: 'file-unconfirmed',
                group: 'agree',
                reason: null,
              },
            ]
          : [],
    };
  };

  it('sits beside the Japanese labels', () => {
    expect(englishLabelsFile(path.join('x', 'reference-sample', 'gold800.json'))).toBe(
      path.join('x', 'reference-sample', 'english', 'books.json'),
    );
    expect(englishPairsFile(path.join('x', 'reference-sample', 'gold800.json'))).toBe(
      path.join('x', 'reference-sample', 'english', 'pairs.json'),
    );
    expect(englishPairsFile(null)).toBeNull();
  });

  it('passes when the title is right often enough and clearly better than the file’s', () => {
    // 100 books: 92 right after stage 2, 60 of them already right in the file.
    const books = Array.from({ length: 100 }, (_, i) => scored(i, i < 92, i < 60));
    const g = evaluateGateEn(books, 0, settings);
    expect(g.labeled).toBe(100);
    expect(g.score.title.agree).toMatchObject({ n: 100, applied: 92, file: 60 });
    expect(g.fields.title).toEqual({ ok: true, reason: null });
    expect(g.fields.authors.ok).toBe(true);
  });

  it('pauses the title below its bar, and when it is not clearly better than the file’s', () => {
    const low = evaluateGateEn(
      Array.from({ length: 100 }, (_, i) => scored(i, i < 80, i < 40)),
      0,
      settings,
    );
    expect(low.fields.title.ok).toBe(false);
    expect(low.fields.title.reason).toMatch(/80\.0 % right on the labeled books, below 85 %/);
    const close = evaluateGateEn(
      Array.from({ length: 100 }, (_, i) => scored(i, i < 92, i < 75)),
      0,
      settings,
    );
    expect(close.fields.title.ok).toBe(false);
    expect(close.fields.title.reason).toMatch(/only 17\.0 points better .* \(75\.0 %\); needs 20/);
    // The margin is the setting, not a constant.
    const looser = { ...settings, gate: { ...settings.gate, marginPoints: 15 } };
    expect(
      evaluateGateEn(
        Array.from({ length: 100 }, (_, i) => scored(i, i < 92, i < 75)),
        0,
        looser,
      ).fields.title.ok,
    ).toBe(true);
  });

  it('decides nothing on too few labeled books', () => {
    const few = evaluateGateEn(
      Array.from({ length: 3 }, (_, i) => scored(i, false, false)),
      0,
      settings,
    );
    expect(few.fields.title.ok).toBe(true);
  });
});

describe('the English stage-3 labels', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ttsu-enc-'));
  afterAll(() => fs.rmSync(dir, { recursive: true, force: true }));

  it('reads the pairs file and says why when it can’t', () => {
    const file = path.join(dir, 'pairs.json');
    expect(loadEnPairs(file).error).toMatch(/^Not found/);
    fs.writeFileSync(file, '{"books":[]}');
    expect(loadEnPairs(file).error).toMatch(/has no "pairs" list/);
    fs.writeFileSync(
      file,
      JSON.stringify({
        pairs: [
          {
            key: 'B005 B006',
            relation: 'copy',
            expected: 'remove',
            aSha256: 'a',
            bSha256: 'b',
            half: 'build',
          },
        ],
      }),
    );
    expect(loadEnPairs(file).pairs).toHaveLength(1);
  });

  it('compares a pair with its label by what happens to the copies', () => {
    expect(outcomeOf('duplicate')).toBe('remove');
    expect(outcomeOf('review')).toBe('review');
    for (const c of ['never', 'different', 'keep_both', null]) expect(outcomeOf(c)).toBe('none');
    // A copy is as labeled only when one copy goes.
    expect(asLabeled({ expected: 'remove' }, 'remove')).toBe(true);
    expect(asLabeled({ expected: 'remove' }, 'review')).toBe(false);
    // Both stay: no action or review, never a removal.
    expect(asLabeled({ expected: 'stay' }, 'none')).toBe(true);
    expect(asLabeled({ expected: 'stay' }, 'review')).toBe(true);
    expect(asLabeled({ expected: 'stay' }, 'remove')).toBe(false);
  });

  it('labels English stage-2 books by their files', () => {
    expect(EN_STAGE2.labels).toBe('sha256');
    expect(EN_STAGE2.importFacts).toBe(true);
    expect(EN_STAGE2.factsCurrent(fileOf())).toBe(false);
    expect(EN_STAGE2.factsCurrent(fileOf({ en: en() }))).toBe(true);
    expect(EN_STAGE2.factsCurrent(fileOf({ en: en({ v: 0 }) }))).toBe(false);
  });
});

describe('English stage 2: what the first On run wrote wrong (run 43, 2026-12-05)', () => {
  const dec = (
    title: string,
    creators: { name: string; role: string | null }[],
    pages: string[],
    source: string | null = null,
    titles: { text: string; type: string | null }[] = [],
  ) => decideEn(title, creators, en({ titles, creators, pages }), source);
  const aut = (name: string) => ({ name, role: 'aut' });

  it('never reads a contents page’s chapters as the subtitle', () => {
    const d = dec(
      'Lord Of The Flies',
      [aut('Golding, William')],
      [
        'LORD OF THE FLIES\nWILLIAM GOLDING\nLORD OF THE FLIES\n_\n1\nCHAPTER ONE The Sound of the Shell\n1\nCHAPTER TWO Fire on the Mountain',
      ],
    );
    expect(d.title.title).toBe('Lord Of The Flies');
  });

  it('closes the title at the author’s given name set on a line of its own', () => {
    const d = dec(
      'The Perennial Philosophy (P.S.)',
      [aut('Aldous Huxley')],
      ['The\nPERENNIAL\nPHILOSOPHY\nALDOUS\nHUXLEY'],
    );
    expect(d.title.title).toBe('The Perennial Philosophy');
  });

  it('never takes a reviewer’s quotation on a praise page as the subtitle', () => {
    const d = dec(
      "What They Don't Teach You at Harvard Business School",
      [aut('Mark H. McCormack')],
      [
        'Praise for\nWhat They Don’t Teach You at Harvard Business School\n“Clear, concise, and informative…Like a good mentor, this book will be a valuable aid throughout your business career.”\n—The Wall Street Journal',
      ],
    );
    expect(d.title.title).toBe("What They Don't Teach You at Harvard Business School");
  });

  it('keeps the article the file’s title has when the pages set it on a line of its own', () => {
    const d = dec(
      "The Complete Software Developer's Career Guide",
      [aut('John Z. Sonmez')],
      ['The\nComplete\nSoftware\nDeveloper’s\nCareer Guide\nJohn Sonmez'],
    );
    expect(d.title.title).toBe("The Complete Software Developer's Career Guide");
  });

  it('writes a subtitle printed in brackets without them', () => {
    const d = dec(
      'Feeling Is the Secret ( Metaphysical Pocket Book )',
      [aut('Neville Goddard')],
      ['FEELING IS THE SECRET\n(THE ART OF REALIZING YOUR DESIRES)\nNeville Goddard\n(1905-1972)'],
    );
    expect(d.title.title).toBe('Feeling Is the Secret: The Art of Realizing Your Desires');
  });

  it('takes the title from the source name when the file’s is a document’s file name', () => {
    const d = dec(
      'Microsoft Word - Getty.doc',
      [aut('scott')],
      ['HOW\nTO BE\nRICH\nJ.\nPAUL\nGETTY\nCONTENTS\nPREFACE By J. Paul Getty\nvi'],
      'How To Be Rich - -- J_ Paul Getty -- 2009 -- ed1afc8b1f24c76ad4fad915827cc3f5 .epub',
      [{ text: 'Microsoft Word - Getty.doc', type: null }],
    );
    expect(d.title.title).toBe('How To Be Rich');
    expect(d.title.problem).toBeNull();
    // The word processor's user is nobody's author.
    expect(d.people.authors).not.toContain('scott');
    // Not printed: the title stays a problem (review).
    const n = dec('Microsoft Word - Getty.doc', [aut('scott')], ['Something else'], null);
    expect(n.title.problem).toBe("The file's title is a document's file name");
  });

  it('never joins a name into a web address’s handle the pages print beside it', () => {
    const d = dec(
      'The Millionaire Fastlane',
      [aut('MJ DeMarco')],
      [
        'by MJ DeMarco\nCopyright 2011 MJ DeMarco, All rights reserved.',
        'Fastlane Articles\nhttp://www.FastlaneEntrepreneurs.com\nMJDeMarco\nhttp://www.MJDeMarco.com',
      ],
    );
    expect(d.people.authors).toEqual(['MJ DeMarco']);
  });

  it('reads a role note after a name in the author field ("(FRW)" wrote the foreword)', () => {
    const d = dec(
      'Wim Hof Method : Activate Your Full Human Potential (9781683644101)',
      [{ name: 'Hof, Wim; Epel, Elissa (FRW)', role: null }],
      ['© 2020 Wim Hof\nForeword © 2020 Elissa Epel'],
    );
    expect(d.people.authors).toEqual(['Wim Hof']);
    expect(d.people.dropped).toEqual([{ name: 'Elissa Epel', credit: 'other' }]);
    const ill = dec('X Y Z', [{ name: 'Ann Lee; Bo Kim (ill.)', role: null }], []);
    expect(ill.people.authors).toEqual(['Ann Lee']);
    expect(ill.people.illustrators).toEqual(['Bo Kim']);
  });
});
