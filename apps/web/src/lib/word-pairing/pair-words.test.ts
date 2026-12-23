/**
 * @license BSD-3-Clause
 * Copyright (c) 2026, ッツ Reader Authors
 * All rights reserved.
 */

import { JSDOM } from 'jsdom';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import type { Subtitle } from '$lib/whispersync/lib/general';
import { matchSubtitles, resetRow, type MatchInput } from '$lib/whispersync/lib/match';
import { buildBookTextIndex } from '$lib/components/book-reader/book-search';
import { bookTextOf } from './book-text';
import { matchBook } from './match-book';
import { matchByWords } from './match-by-words';
import { placeLines } from './pair-words';
import { putBookWordsIn } from './subtitle-text';

const GLOBALS = [
  'DOMParser',
  'Node',
  'NodeFilter',
  'HTMLElement',
  'HTMLImageElement',
  'HTMLSpanElement'
] as const;
const saved: Record<string, unknown> = {};
let doc: Document;

beforeAll(() => {
  const { window } = new JSDOM('<!DOCTYPE html><html><body></body></html>');
  const target = globalThis as Record<string, unknown>;
  for (const name of GLOBALS) {
    saved[name] = target[name];
    target[name] = (window as unknown as Record<string, unknown>)[name];
  }
  doc = window.document;
});
afterAll(() => {
  const target = globalThis as Record<string, unknown>;
  for (const name of GLOBALS) target[name] = saved[name];
});

const placed = (lines: string[], text: string) =>
  placeLines(lines, text).map((p) => (p ? text.slice(p.start, p.end) : null));

const TEXT =
  'The harbour was quiet that morning. Old Zeland counted his nets twice, then a third time. ' +
  '“You are late,” said the woman on the pier. He did not answer her at once.';

describe('placeLines', () => {
  it('gives each spoken line its own words of the book, punctuation included', () => {
    expect(
      placed(
        [
          'the harbor was quiet that morning',
          'old Zealand counted his nets twice',
          'then a third time',
          'you are late said the woman on the pier',
          'he did not answer her at once'
        ],
        TEXT
      )
    ).toEqual([
      'The harbour was quiet that morning.',
      'Old Zeland counted his nets twice,',
      'then a third time.',
      '“You are late,” said the woman on the pier.',
      'He did not answer her at once.'
    ]);
  });

  it('leaves out what the book does not say, and goes on after it', () => {
    expect(
      placed(
        [
          'this is a recording from some company',
          'the harbour was quiet that morning',
          'please see the pdf that comes with it',
          'old Zeland counted his nets twice'
        ],
        TEXT
      )
    ).toEqual([
      null,
      'The harbour was quiet that morning.',
      null,
      'Old Zeland counted his nets twice,'
    ]);
  });

  // 78 Days, 2026-12-23: another translation between two placed lines took unrelated words.
  it('never gives a line words that sound nothing like it, however well the count fits', () => {
    expect(
      placed(
        [
          'the harbour was quiet that morning',
          'signs are known by the way they feel wrong to us today',
          'said the woman on the pier'
        ],
        TEXT
      )[1]
    ).toBeNull();
  });

  it('places a badly heard line between two placed ones by its letters', () => {
    const text = 'We come together to share a goal. It is dopaminergic, because we work for later.';
    expect(
      placed(
        ['we come together to share a goal', "it's dope a minergic", 'because we work for later'],
        text
      )[1]
    ).toBe('It is dopaminergic,');
  });

  it('takes a passage left out of the recording in its stride', () => {
    const skipped = Array.from({ length: 4000 }, (_, i) => `skipped${i}`).join(' ');
    const text = `The harbour was quiet that morning. ${skipped} He did not answer her at once.`;
    expect(
      placed(['the harbour was quiet that morning', 'he did not answer her at once'], text)
    ).toEqual(['The harbour was quiet that morning.', 'He did not answer her at once.']);
  });
});

describe('bookTextOf', () => {
  it('keeps a word in pieces together and two paragraphs apart, without furigana', () => {
    const root = doc.createElement('div');
    root.innerHTML = '<p><b>T</b>he end</p><p>Start <ruby>x<rt>furi</rt></ruby>y</p>';
    expect(bookTextOf(root).text).toBe('The end\nStart xy\n');
  });
});

function line(id: number, text: string): Subtitle {
  return {
    id: `${id}`,
    originalStartSeconds: id,
    startSeconds: id,
    startTime: '',
    originalEndSeconds: id + 1,
    endSeconds: id + 1,
    endTime: '',
    originalText: text,
    text,
    subIndex: id - 1
  };
}
const input = (elementHtml: string, lines: string[]): MatchInput => ({
  elementHtml,
  subtitles: lines.map((l, n) => line(n + 1, l)),
  subtitleFileName: () => 'book.srt',
  settings: { ignoreRp: () => false, similarityThreshold: () => 0.85, maxAttempts: () => 50 },
  signal: new AbortController().signal,
  doc
});
const BOOK =
  '<div id="ttu-1"><p>The harbour was <i>quiet</i> that morning.</p><p>Old Zeland counted</p> <p>his nets twice.</p></div>';

describe('matchByWords', () => {
  it("writes whispersync's spans, stamps and figures and changes no letter of the book", async () => {
    const r = await matchByWords(
      input(BOOK, [
        'the harbour was quiet that morning',
        'not in it',
        'old Zeland counted his nets'
      ])
    );
    const first = r.bookHTML.firstElementChild as HTMLElement;
    expect(first.dataset.ttuWhispersyncMatchedBy).toBe('book.srt');
    expect(r.lineMatchRate).toBe('2 / 3 (66.67%)');
    expect(r.unmatchedSubtitles.map((s) => s.id)).toEqual(['2']);
    expect(first.innerHTML).toMatchInlineSnapshot(
      `"<p><span class="ttu-whispersync-line-highlight-1">The harbour was </span><i><span class="ttu-whispersync-line-highlight-1">quiet</span></i><span class="ttu-whispersync-line-highlight-1"> that morning.</span></p><p><span class="ttu-whispersync-line-highlight-3">Old Zeland counted</span></p> <p><span class="ttu-whispersync-line-highlight-3">his nets</span> twice.</p>"`
    );
    const plain = doc.createElement('div');
    plain.innerHTML = BOOK;
    expect(r.bookHTML.textContent).toBe(plain.textContent);
  });

  it('starts from the original text again after Reset', async () => {
    const lines = ['the harbour was quiet that morning'];
    const once = await matchByWords(input(BOOK, lines));
    const row = { elementHtml: once.bookHTML.innerHTML, htmlBackup: BOOK, lastBookModified: 1 };
    expect(resetRow(row, 2).elementHtml).toBe(BOOK);
  });

  it('stops when asked to', async () => {
    const stop = new AbortController();
    stop.abort();
    await expect(
      matchByWords({ ...input(BOOK, ['the harbour']), signal: stop.signal })
    ).rejects.toThrow();
  });
});

describe('matchBook', () => {
  const strip = (html: string) => html.replace(/matched-on="\d+"/, '');

  it('gives a Japanese book, and a text that proves nothing, exactly what whispersync gives', async () => {
    vi.spyOn(console, 'log').mockImplementation(() => undefined);
    const japanese = `<div id="ttu-1">${'<p>今日は晴れでした。昨日は雨が降っていました。</p>'.repeat(300)}</div>`;
    for (const [html, lines] of [
      [japanese, ['今日は晴れでした。', '昨日は雨が降っていました。']],
      [BOOK, ['The harbour was quiet that morning.', 'Old Zeland counted']]
    ] as [string, string[]][]) {
      const ours = await matchBook(input(html, lines));
      const theirs = await matchSubtitles(input(html, lines));
      expect(strip(ours.bookHTML.innerHTML)).toBe(strip(theirs.bookHTML.innerHTML));
      expect(ours.lineMatchRate).toBe(theirs.lineMatchRate);
    }
    vi.restoreAllMocks();
  });

  it('leaves no text of only spaces between lines, so the reader keeps its words apart', async () => {
    const html = `<div id="ttu-1"><p>${TEXT}</p></div>`;
    const shown = (root: Node) => buildBookTextIndex(root).display.join('');
    const plain = doc.createElement('div');
    plain.innerHTML = html;
    const r = await matchByWords(
      input(html, ['the harbour was quiet that morning', 'old zeland counted his nets twice'])
    );
    expect(r.matchedSubtitles).toBe(2);
    expect(shown(r.bookHTML)).toBe(shown(plain));
  });

  it('matches a book whose text proves English by words', async () => {
    const filler = Array.from(
      { length: 400 },
      (_, i) => `He was at the pier for ${i} of the days.`
    );
    const html = `<div id="ttu-1"><p>${filler.join(' ')}</p><p>${TEXT}</p></div>`;
    const r = await matchBook(
      input(html, ['he was at the pier for 37 of the days', 'you are late said the woman'])
    );
    expect(r.matchedSubtitles).toBe(2);
  });
});

describe('Words found % and the warning for a recording that does not fit', () => {
  const html = `<div id="ttu-1"><p>${TEXT}</p></div>`;
  const right = ['the harbour was quiet that morning', 'you are late said the woman on the pier'];
  const wrong = ['a different tale entirely', 'about ships of glass', 'and seven lost kings'];
  const settings = (wordsFound: number) => ({
    settings: {
      ignoreRp: () => false,
      similarityThreshold: () => 0.9,
      maxAttempts: () => 50,
      wordsFound: () => wordsFound
    }
  });

  it('places a line once enough of its words are found', async () => {
    // Four of its eight words are in the book, together.
    const half = ['the harbour was quiet when seven kings came', right[1]];
    const at = async (n: number) =>
      (await matchByWords({ ...input(html, half), ...settings(n) })).matchedSubtitles;
    expect([await at(40), await at(60)]).toEqual([2, 1]);
  });

  it('warns with the share found, whatever the setting', async () => {
    const lines = [right[0], ...wrong];
    expect((await matchByWords(input(html, lines))).poorFit).toBe(25);
    expect((await matchByWords({ ...input(html, lines), ...settings(100) })).poorFit).toBe(25);
  });

  it('warns below the share that is set, and never at 0', async () => {
    const at = async (warnBelow: number) => {
      const given = input(html, [right[0], ...wrong]);
      const own = { ...given.settings, warnBelow: () => warnBelow };
      return (await matchByWords({ ...given, settings: own })).poorFit;
    };
    expect([await at(0), await at(25), await at(30)]).toEqual([undefined, undefined, 25]);
  });

  it('says nothing about a recording that fits, also with a late start point', async () => {
    expect(await matchByWords(input(html, right))).not.toHaveProperty('poorFit');
    const two = `<div id="ttu-1"><p>${TEXT}</p></div><div id="ttu-2"><p>The end of it.</p></div>`;
    const late = await matchByWords({
      ...input(two, right),
      hint: () => ({ nodeContent: 'The end of it.', parentId: 'ttu-2' })
    });
    expect(late.matchedSubtitles).toBe(0);
    expect(late).not.toHaveProperty('poorFit');
  });
});

describe('putBookWordsIn', () => {
  it("puts the book's words in, keeps the times and what is not in the book", () => {
    const srt =
      '1\n00:00:01,000 --> 00:00:02,000\nthis is a recording\n\n' +
      '2\n00:00:02,000 --> 00:00:04,000\nold Zealand counted\nhis nets twice\n\n';
    expect(putBookWordsIn(srt, TEXT)).toEqual({
      srt:
        '1\n00:00:01,000 --> 00:00:02,000\nthis is a recording\n\n' +
        '2\n00:00:02,000 --> 00:00:04,000\nOld Zeland counted his nets twice,\n\n',
      lines: 2,
      inBook: 1
    });
  });
});
