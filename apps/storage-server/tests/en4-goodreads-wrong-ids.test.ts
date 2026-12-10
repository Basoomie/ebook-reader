/**
 * English stage 4 rules 4 (2026-12-10): two wrong Goodreads ids the ratings showed. Each case is a
 * real book of english-library, cut down to what the rule reads (the replay of every English book
 * from its stored answers: .tmp-e2e/goodreads/e).
 */
import { describe, expect, it } from 'vitest';
import {
  decideAll,
  printedNumberOf,
  rightRecords,
  type EnBookFacts,
} from '../src/cleanup/stage4/en/rules';
import type { EnRecord } from '../src/cleanup/stage4/en/parse';
import type { EnVia } from '../src/cleanup/stage4/en/rules';
import { followUps, olGoodreadsStep, type ParsedStep } from '../src/cleanup/stage4/en/analysis';

const facts = (f: Partial<EnBookFacts> = {}): EnBookFacts => ({
  titles: [],
  people: [],
  printed: null,
  fileTitle: null,
  fileAuthors: [],
  fileRoles: false,
  fileIsbns: [],
  fileAsin: null,
  fileSeries: null,
  filePublishers: [],
  pages: [],
  ...f,
});

const rec = (r: Partial<EnRecord> & Pick<EnRecord, 'source'>): EnRecord => ({
  title: '',
  authors: [],
  publisher: '',
  isbns: [],
  series: '',
  number: '',
  asin: '',
  goodreads: '',
  format: '',
  edition: true,
  ...r,
});

const answer = (via: EnVia, key: string | undefined, ...records: EnRecord[]) => ({
  via,
  key,
  records,
});

describe('a number right after the title’s name', () => {
  it('is the volume', () => {
    expect(printedNumberOf('Reality Transurfing 4: Ruling Reality')).toBe(4);
    expect(printedNumberOf('Reality Transurfing 5: Apples Fall to the Sky')).toBe(5);
    expect(printedNumberOf('Reality Transurfing 2')).toBe(2);
  });
  it('is never a subtitle’s, a bracket’s or a title’s first word', () => {
    expect(printedNumberOf('How to Unleash the Power of Your Subconscious Mind: A 52')).toBeNull();
    expect(printedNumberOf('Autobiography of a Yogi ( Complete edition with over 80')).toBeNull();
    expect(
      printedNumberOf('How to Analyze People with Dark Psychology: 3 Books in 1: Dark Psychology'),
    ).toBeNull();
    expect(printedNumberOf('1984')).toBeNull();
    expect(printedNumberOf('12 Rules for Life: An Antidote to Chaos')).toBeNull();
  });
});

describe('Reality Transurfing 4', () => {
  const book = facts({
    titles: ['Reality Transurfing 4: Ruling Reality', 'Reality transurfing: 4, Ruling reality'],
    people: ['Vadim Zeland'],
    printed: printedNumberOf('Reality Transurfing 4: Ruling Reality'),
  });
  it('takes volume 4’s Goodreads page, never volume 5’s', () => {
    const { heard } = rightRecords(
      [
        answer(
          'isbn',
          'isbn-a',
          rec({
            source: 'goodreads',
            title: 'Reality Transurfing 5: Apples Fall to the Sky',
            authors: ['Vadim Zeland'],
            goodreads: '12906637',
            work: '18049358',
          }),
        ),
        answer(
          'isbn',
          'isbn-b',
          rec({
            source: 'goodreads',
            title: 'Reality Transurfing 4: Ruling Reality',
            authors: ['Vadim Zeland'],
            goodreads: '12459896',
            work: '224297150',
          }),
        ),
      ],
      book,
    );
    expect(decideAll(heard, book, new Set()).goodreads).toEqual({
      id: '12459896',
      work: '224297150',
    });
  });
});

describe('a rewritten edition', () => {
  const winFriends = facts({
    titles: ['How To Win Friends and Influence People'],
    people: ['Dale Carnegie'],
  });
  const updated =
    'How to Win Friends and Influence People: Updated For the Next Generation of Leaders (Dale Carnegie Books)';
  it('is not the book (How to Win Friends: the 2022 rewrite)', () => {
    const { heard } = rightRecords(
      [
        answer(
          'isbn',
          '9781982171476',
          rec({
            source: 'goodreads',
            title: updated,
            authors: ['Dale Carnegie'],
            goodreads: '60002503',
          }),
        ),
      ],
      winFriends,
    );
    expect(decideAll(heard, winFriends, new Set()).goodreads).toBeNull();
  });
  it('takes its answer away, never the next hit in its place', () => {
    const { heard } = rightRecords(
      [
        answer(
          'search',
          undefined,
          rec({
            source: 'amazon-search',
            title: updated,
            authors: ['Dale Carnegie'],
            asin: 'B09LVWLKXB',
          }),
          rec({
            source: 'amazon-search',
            title: 'How to Win Friends and Influence People',
            authors: ['Dale Carnegie'],
            asin: 'B0HDSF45C4',
          }),
        ),
      ],
      winFriends,
    );
    expect(heard).toEqual([]);
  });
  it('is the book when it gives the file’s own ISBN (Change Your Life In Seven Days)', () => {
    const book = facts({
      titles: ['Change Your Life In Seven Days'],
      people: ['Paul McKenna'],
      fileIsbns: [{ isbn: '9781529992168', from: 'opf' }],
    });
    const { heard } = rightRecords(
      [
        answer(
          'isbn',
          '9781529992168',
          rec({
            source: 'goodreads',
            title:
              'Change Your Life In Seven Days: The #1 bestselling self help guide to success and happiness - now fully revised and updated with a new chapter',
            authors: ['Paul McKenna'],
            isbns: ['9781529992168'],
            goodreads: '244670053',
          }),
        ),
      ],
      book,
    );
    expect(decideAll(heard, book, new Set()).goodreads?.id).toBe('244670053');
  });
  it('is the book when its own titles name the rewrite', () => {
    const book = facts({
      titles: ['The 4-Hour Workweek, Expanded and Updated'],
      people: ['Timothy Ferriss'],
    });
    const { heard } = rightRecords(
      [
        answer(
          'isbn',
          '9780307465351',
          rec({
            source: 'google',
            title: 'The 4-Hour Workweek, Expanded and Updated',
            authors: ['Timothy Ferriss'],
          }),
        ),
      ],
      book,
    );
    expect(heard).toHaveLength(1);
  });
});

describe('the pages Open Library’s ISBNs found that are not the book', () => {
  it('a companion named in a bracket is not the book (Master Your Thinking’s workbook)', () => {
    const book = facts({
      titles: [
        'Master Your Thinking: A Practical Guide to Align Yourself with Reality and Achieve Tangible Results in the Real World',
      ],
      people: ['Thibaut Meurisse'],
    });
    const { heard } = rightRecords(
      [
        answer(
          'isbn',
          '9798640156089',
          rec({
            source: 'goodreads',
            title:
              'Master Your Thinking: A Practical Guide to Align Yourself with Reality and Achieve Tangible Results in the Real World (Personal Workbook) (Mastery Series Workbooks)',
            authors: ['Thibaut Meurisse'],
            goodreads: '62927840',
          }),
        ),
      ],
      book,
    );
    expect(heard).toEqual([]);
  });
  it('a series bracket alone is still the book', () => {
    const book = facts({
      titles: ['Master Your Emotions: A Practical Guide to Overcome Negativity'],
      people: ['Thibaut Meurisse'],
    });
    const { heard } = rightRecords(
      [
        answer(
          'isbn',
          '9781981089154',
          rec({
            source: 'goodreads',
            title:
              'Master Your Emotions: A Practical Guide to Overcome Negativity (Mastery Series)',
            authors: ['Thibaut Meurisse'],
            goodreads: '40532989',
          }),
        ),
      ],
      book,
    );
    expect(heard).toHaveLength(1);
  });
  it('an edition the book’s title doesn’t name is not the book (Designing the Mind, Gold Edition)', () => {
    const book = facts({
      titles: ['Designing the Mind: The Principles of Psychitecture'],
      people: ['Ryan A. Bush'],
    });
    const { heard } = rightRecords(
      [
        answer(
          'isbn',
          '9781737846222',
          rec({
            source: 'goodreads',
            title: 'Designing the Mind: The Principles of Psychitecture - Gold Edition Hardcover',
            authors: ['Ryan A Bush'],
            goodreads: '133280161',
          }),
        ),
      ],
      book,
    );
    expect(heard).toEqual([]);
  });
  it('an edition carrying the file’s own ISBN is the book', () => {
    const book = facts({
      titles: ['Designing the Mind: The Principles of Psychitecture'],
      people: ['Ryan A. Bush'],
      fileIsbns: [{ isbn: '9781737846222', from: 'opf' }],
    });
    const { heard } = rightRecords(
      [
        answer(
          'isbn',
          '9781737846222',
          rec({
            source: 'goodreads',
            title: 'Designing the Mind: The Principles of Psychitecture - Gold Edition Hardcover',
            authors: ['Ryan A Bush'],
            isbns: ['9781737846222'],
            goodreads: '133280161',
          }),
        ),
      ],
      book,
    );
    expect(heard).toHaveLength(1);
  });
});

describe('Goodreads by Open Library’s ISBN', () => {
  const book = facts({
    titles: ['How To Win Friends and Influence People'],
    people: ['Dale Carnegie'],
  });
  const updated = rec({
    source: 'goodreads',
    title:
      'How to Win Friends and Influence People: Updated For the Next Generation of Leaders (Dale Carnegie Books)',
    authors: ['Dale Carnegie'],
    goodreads: '60002503',
  });
  const ol = rec({
    source: 'openlibrary-search',
    title: 'How to Win Friends and Influence People',
    authors: ['Dale Carnegie'],
    isbns: ['9787111124849', '9781514755372', '9780671027032'],
    edition: false,
  });
  const parsed = (...extra: ParsedStep[]): ParsedStep[] => [
    { step: 'gr-isbn:9781982171476', via: 'isbn', key: '9781982171476', records: [updated] },
    { step: 'ol-s', via: 'search', records: [ol] },
    ...extra,
  ];
  const asked = (p: ParsedStep[]) => new Set(p.map((x) => x.step));

  it('asks Goodreads by its first English ISBN when no Goodreads page is the book', () => {
    const p = parsed();
    expect(followUps([], p, book, asked(p))).toContain('gr-isbn:9781514755372');
  });
  it('asks the next one when that page is not the book either', () => {
    const p = parsed({
      step: 'gr-isbn:9781514755372',
      via: 'isbn',
      key: '9781514755372',
      records: [],
    });
    expect(followUps([], p, book, asked(p))).toContain('gr-isbn:9780671027032');
  });
  it('asks nothing once a Goodreads page is the book', () => {
    const p = parsed({
      step: 'gr-isbn:9781514755372',
      via: 'isbn',
      key: '9781514755372',
      records: [
        rec({
          source: 'goodreads',
          title: 'How to Win Friends and Influence People',
          authors: ['Dale Carnegie'],
          goodreads: '4865',
        }),
      ],
    });
    expect(followUps([], p, book, asked(p)).filter((s) => s.startsWith('gr-'))).toEqual([]);
  });
  it('has its own limit, whatever rounds are left: at most three of Open Library’s ISBNs', () => {
    const many = rec({
      ...ol,
      isbns: ['9781514755372', '9780671027032', '9780732264031', '9780671675707'],
    });
    const heard = (n: number) =>
      rightRecords([{ via: 'search' as const, records: [many] }], book).heard.slice(0, n + 1);
    const askedOf = (...isbns: string[]) => new Set(isbns.map((i) => `gr-isbn:${i}`));
    expect(olGoodreadsStep(heard(1), book, askedOf())).toBe('gr-isbn:9781514755372');
    expect(olGoodreadsStep(heard(1), book, askedOf('9781514755372', '9780671027032'))).toBe(
      'gr-isbn:9780732264031',
    );
    expect(
      olGoodreadsStep(heard(1), book, askedOf('9781514755372', '9780671027032', '9780732264031')),
    ).toBeNull();
  });
  it('never asks by the book’s own file ISBN again, nor counts it', () => {
    const own = facts({ ...book, fileIsbns: [{ isbn: '9781514755372', from: 'opf' }] });
    const { heard } = rightRecords([{ via: 'search', records: [ol] }], own);
    expect(olGoodreadsStep(heard, own, new Set(['gr-isbn:9781514755372']))).toBe(
      'gr-isbn:9780671027032',
    );
  });
});
