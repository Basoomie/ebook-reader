/**
 * English books part D, the fix round (2026-12-06): the rules changed after stop 1's gate and the
 * change guard (only changes that mend a defect Calibre's own value shows are automatic). Each case
 * is a real book of the library's run, cut down to what the rule reads.
 */
import { describe, expect, it } from 'vitest';
import {
  cleanStoreTitle,
  decideAsin,
  decideAuthors,
  decideIsbn,
  decideSeries,
  decideTitle,
  lowerCaseSubtitle,
  nameWords,
  noPersonSubtitle,
  oneCredit,
  rightRecords,
  subtitlePrinted,
  type EnBookFacts,
  type EnHeard,
} from '../src/cleanup/stage4/en/rules';
import type { EnRecord } from '../src/cleanup/stage4/en/parse';
import {
  guardAuthors,
  guardSeries,
  guardTitle,
  printedBeside,
  titleDefect,
} from '../src/cleanup/stage4/en/change-guard';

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

const heard = (
  r: Partial<EnRecord> & Pick<EnRecord, 'source'>,
  via: EnHeard['via'],
  key?: string,
) => ({ record: rec(r), via, key }) as EnHeard;

describe('part D fixes: the ISBN and the Kindle id of this edition (Q-D1 (a))', () => {
  const book = facts({
    fileIsbns: [
      { isbn: '9780062962447', from: 'opf' },
      { isbn: '9780062962430', from: 'text' },
      { isbn: '9781111111111', from: 'name' },
    ],
  });

  it('takes the file own ISBN, one a record asked with it confirmed first', () => {
    expect(decideIsbn([], book, new Set())).toEqual({ isbn: '9780062962447', from: 'file' });
    const asked = [heard({ source: 'goodreads' }, 'isbn', '9780062962430')];
    expect(decideIsbn(asked, book, new Set())).toEqual({
      isbn: '9780062962430',
      from: 'file (confirmed)',
    });
  });

  it('never takes an ISBN from the file name, one shown to be another book, or a record', () => {
    expect(decideIsbn([], book, new Set(['9780062962447', '9780062962430']))).toBeNull();
    const nameOnly = facts({ fileIsbns: [{ isbn: '9781111111111', from: 'name' }] });
    const other = [heard({ source: 'goodreads', isbns: ['9782222222222'] }, 'search')];
    expect(decideIsbn(other, nameOnly, new Set())).toBeNull();
  });

  it('refutes an ISBN only when no source asked with it found the book (H112 Frieren)', () => {
    const b = facts({
      titles: ["Frieren: Beyond Journey's End -Prelude-, Vol. 1"],
      people: ['Kanehito Yamada'],
      fileIsbns: [{ isbn: '9798855430509', from: 'opf' }],
    });
    const frieren = rec({
      source: 'goodreads',
      title: "Frieren: Beyond Journey's End -Prelude-, Vol. 1",
      authors: ['Kanehito Yamada'],
      isbns: ['9798855430509'],
    });
    const other = rec({ source: 'openlibrary', title: 'A Cookbook', authors: ['Ann Other'] });
    const one = rightRecords(
      [
        { records: [other], via: 'isbn', key: '9798855430509' },
        { records: [frieren], via: 'isbn', key: '9798855430509' },
      ],
      b,
    );
    expect([...one.refuted]).toEqual([]);
    expect(decideIsbn(one.heard, b, one.refuted)?.isbn).toBe('9798855430509');
    const none = rightRecords([{ records: [other], via: 'isbn', key: '9798855430509' }], b);
    expect([...none.refuted]).toEqual(['9798855430509']);
    expect(decideIsbn(none.heard, b, none.refuted)).toBeNull();
  });

  it('takes a Kindle id only from the file or a record giving one of its ISBNs', () => {
    const b = facts({ fileIsbns: [{ isbn: '9781633842373', from: 'text' }] });
    // F046: Amazon's page found by the title is a 2025 reseller's edition.
    const search = heard({ source: 'amazon-dp', asin: 'B0FPGN71BD' }, 'asin', 'B0FPGN71BD');
    expect(decideAsin([search], b)).toBeNull();
    const gr = heard(
      { source: 'goodreads', isbns: ['9781633842373'], asin: 'B00M1L9Q0G' },
      'isbn',
      '9781633842373',
    );
    expect(decideAsin([search, gr], b)).toEqual({ asin: 'B00M1L9Q0G', from: 'goodreads' });
    expect(decideAsin([gr], facts({ ...b, fileAsin: 'B07F87Z1D6' }))).toEqual({
      asin: 'B07F87Z1D6',
      from: 'file',
    });
  });
});

describe('part D fixes: series', () => {
  it("takes no list from Amazon's page of another Kindle book than the edition's own (F046)", () => {
    const b = facts({
      titles: ['The Power of the Spoken Word'],
      fileIsbns: [{ isbn: '9781633842373', from: 'text' }],
    });
    const dp = heard(
      {
        source: 'amazon-dp',
        title: 'The Power of the Spoken Word',
        publisher: 'Ramana classics',
        asin: 'B0FPGN71BD',
        series: 'Teachings of Florence Scovel Shinn',
        number: '1',
      },
      'asin',
      'B0FPGN71BD',
    );
    const gr = heard(
      {
        source: 'goodreads',
        publisher: 'Sublime Books',
        isbns: ['9781633842373'],
        asin: 'B00M1L9Q0G',
      },
      'isbn',
      '9781633842373',
    );
    expect(decideSeries([dp, gr], b)).toBeNull();
    // Another source naming the same list makes it the book's.
    const gr2 = heard(
      { ...gr.record, series: 'Teachings of Florence Scovel Shinn', number: '1' },
      'isbn',
      '9781633842373',
    );
    expect(decideSeries([dp, gr2], b)?.name).toBe('Teachings of Florence Scovel Shinn');
  });

  it("takes no list from Amazon's page of another publisher's edition alone (F098)", () => {
    const b = facts({ titles: ['Your Word Is Your Wand'], filePublishers: ['Sublime Books'] });
    const dp = heard(
      {
        source: 'amazon-dp',
        publisher: 'Ramana classics',
        asin: 'B0AAAAAAAA',
        series: 'Teachings',
        number: '2',
      },
      'asin',
      'B0AAAAAAAA',
    );
    expect(decideSeries([dp], b)).toBeNull();
  });

  it("keeps a publisher's list when the file's own Kindle id is another listing (Stoic Six Pack)", () => {
    const b = facts({ titles: ['Stoic Six Pack'], fileAsin: 'B07F87Z1D6' });
    const dp = heard(
      { source: 'amazon-dp', asin: 'B00POASYA4', series: 'Stoic Six Pack', number: '1' },
      'asin',
      'B00POASYA4',
    );
    expect(decideSeries([dp], b)).toMatchObject({ name: 'Stoic Six Pack', number: 1 });
  });

  it('takes no series in another script (F062)', () => {
    const b = facts({ titles: ['Talk Like TED'] });
    const gr = heard({ source: 'goodreads', series: 'Hùng Biện Kiểu TED', number: '1' }, 'search');
    expect(decideSeries([gr], b)).toBeNull();
  });

  it('guards a series: filled where Calibre has none, another one to review, the same never', () => {
    const v = { name: 'Incerto', number: 5, from: 'amazon-dp' };
    expect(guardSeries(null, null, v).kind).toBe('auto');
    expect(guardSeries('Incerto', 5, v).kind).toBe('none');
    expect(guardSeries('Incerto', 4, v).kind).toBe('review');
    expect(guardSeries('I am a Cat', 1, { ...v, name: 'Illuminatus!' }).kind).toBe('review');
  });
});

describe('part D fixes: authors', () => {
  it('reads a name without its suffix or title', () => {
    expect(nameWords('Robert H. Waterman Jr.')).toEqual(nameWords('Robert H. Waterman'));
    expect(nameWords('Thomas M. Campbell II')).toEqual(nameWords('Thomas M. Campbell'));
  });

  it('counts one person under two spellings, never two people one source lists', () => {
    const none: { people: string[] }[] = [];
    expect(oneCredit('Tony Robbins', 'Anthony Robbins', none)).toBe(true);
    expect(oneCredit('Ann Woolfolk', 'Ann Woolfold', none)).toBe(true);
    expect(oneCredit('Neville', 'Neville Goddard', none)).toBe(true);
    // The Campbells, father and son: one record credits both.
    const both = [{ people: ['T. Colin Campbell', 'Thomas M. Campbell II'] }];
    expect(oneCredit('T. Colin Campbell', 'Thomas M. Campbell II', both)).toBe(false);
    expect(oneCredit('Thomas M. Campbell', 'Thomas M. Campbell II', both)).toBe(true);
  });

  it('keeps an institute as the author when no person is credited (The Arbinger Institute)', () => {
    const b = facts({
      fileAuthors: ['The Arbinger Institute'],
      people: ['The Arbinger Institute'],
    });
    const gr = heard({ source: 'goodreads', authors: ['The Arbinger Institute'] }, 'isbn', '1');
    expect(decideAuthors([gr], b)?.authors).toEqual(['The Arbinger Institute']);
  });

  it('mends authors that are no names, keeps Calibre’s form, adds only who the title page prints', () => {
    expect(guardAuthors(['Peterson| Jordan'], ['Jordan B. Peterson']).kind).toBe('auto');
    expect(
      guardAuthors(['Ambrose Bierce', 'Edited by David E. Schultz'], ['Ambrose Bierce']).kind,
    ).toBe('auto');
    // The same person respelled or reordered: never proposed.
    expect(guardAuthors(['Zhuge Liang'], ['Liang Zhuge']).kind).toBe('none');
    // A co-author the title page prints after the title: review, in Calibre's form.
    const ctx = {
      title: 'AI Snake Oil',
      pages: ['AI SNAKE OIL / Arvind Narayanan and Sayash Kapoor'],
    };
    const g = guardAuthors(['Arvind Narayanan'], ['Arvind Narayanan', 'Sayash Kapoor'], ctx);
    expect(g).toMatchObject({ kind: 'review', value: 'Arvind Narayanan & Sayash Kapoor' });
    // Someone only the stores name (an editor of another edition): never.
    expect(guardAuthors(['Arvind Narayanan'], ['Arvind Narayanan', 'Jane Editor'], ctx).kind).toBe(
      'none',
    );
    // Someone added and someone dropped: the records credit other people.
    expect(
      guardAuthors(['Arvind Narayanan', 'Ann Other'], ['Arvind Narayanan', 'Sayash Kapoor'], ctx)
        .kind,
    ).toBe('none');
  });

  it('finds a name printed right after the main title only', () => {
    const pages = ['Copyright / The Molecule of More / Daniel Z. Lieberman and Michael E. Long'];
    expect(
      printedBeside('Michael E. Long', 'The Molecule of More: How a Single Chemical…', pages),
    ).toBe(true);
    expect(printedBeside('Ann Other', 'The Molecule of More', pages)).toBe(false);
  });
});

describe('part D fixes: titles', () => {
  it('cleans store notes off a title', () => {
    expect(cleanStoreTitle('Ishmael: A Bantam/Turner Book')).toBe('Ishmael');
    expect(cleanStoreTitle('So Much for That: A Novel')).toBe('So Much for That');
    expect(cleanStoreTitle('The City of Ember: Book 1')).toBe('The City of Ember');
    expect(cleanStoreTitle('The Total Money Makeover: Fully Revised and Updated for 2018')).toBe(
      'The Total Money Makeover',
    );
    expect(cleanStoreTitle('Kino™ (Light Novel) Vol. 1')).toBe('Kino Vol. 1');
  });

  it("reads a catalogue's lower-case subtitle and an author's name in the subtitle's place", () => {
    expect(
      lowerCaseSubtitle('The 7 Habits of Highly Effective People: restoring the character ethic'),
    ).toBe(true);
    expect(lowerCaseSubtitle('Deep Work: Rules for Focused Success in a Distracted World')).toBe(
      false,
    );
    expect(
      noPersonSubtitle('Success Through a Positive Mental Attitude: Napoleon Hill', [
        'Napoleon Hill',
      ]),
    ).toBe('Success Through a Positive Mental Attitude');
  });

  it('counts a subtitle printed right after the title, never the same words in the text (135)', () => {
    const cip = ['Mlodinow, Leonard. / Subliminal : how your unconscious mind rules your behavior'];
    expect(subtitlePrinted('Subliminal: How Your Unconscious Mind Rules Your Behavior', cip)).toBe(
      true,
    );
    const text = [
      "IT'S ALL IN YOUR HEAD. Copyright © 2019",
      '… and your dream will unfold. / Get out of your way.',
    ];
    expect(subtitlePrinted("It's All in Your Head: Get Out of Your Way", text)).toBe(false);
    const b = facts({
      fileTitle: "It's All In Your Head",
      titles: ["It's All In Your Head"],
      pages: text,
    });
    const ol = heard(
      { source: 'openlibrary', title: "It's All in Your Head: Get Out of Your Way" },
      'isbn',
      '9780062962430',
    );
    const gb = heard({ source: 'google', title: "It's All in Your Head" }, 'isbn', '9780062962430');
    expect(decideTitle([ol, gb], b)?.title).toBe("It's All In Your Head");
  });

  it('guards a title: a defect mended automatically, a subtitle added to review, a respelling never', () => {
    expect(titleDefect('Peterson, Jordan - 12 Rules for Life', [])).not.toBeNull();
    expect(
      guardTitle(
        'Peterson, Jordan - 12 Rules for Life',
        '12 Rules for Life: An Antidote to Chaos',
        ['Jordan B. Peterson'],
      ).kind,
    ).toBe('auto');
    expect(guardTitle('Breath', 'Breath: The New Science of a Lost Art', []).kind).toBe('review');
    expect(guardTitle("The Hero's Journey", 'The Hero’s Journey', []).kind).toBe('none');
    expect(guardTitle('Ishmael', 'Ishmael: A Novel', []).kind).toBe('none');
    // A catalogue's lower-case subtitle and an omnibus' list of works are never proposed.
    expect(guardTitle('Habits', 'Habits: restoring the character ethic', []).kind).toBe('none');
    expect(
      guardTitle(
        'The Power of Positive Thought',
        'The Power of Positive Thought: Your Word Is Your Wand, The Secret Door to Success, The Game of Life, The Power of the Spoken Word',
        [],
      ).kind,
    ).toBe('none');
  });
});
