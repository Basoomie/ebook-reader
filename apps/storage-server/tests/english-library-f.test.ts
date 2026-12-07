import { describe, expect, it } from 'vitest';
import { BY_ID } from '../src/cleanup/stage5/vocab';
import { EN_LABEL_IDS, enFormatLabel, enLabel } from '../src/cleanup/stage5/en/labels';

describe('English books part F: the English labels', () => {
  it('every English label is one Calibre tag (no comma) and unique', () => {
    const labels = [...BY_ID.values()].map((t) => t.en);
    for (const l of labels) expect(l.includes(','), l).toBe(false);
    expect(new Set(labels.map((l) => l.toLowerCase())).size).toBe(labels.length);
  });

  it('names each term in English, the same ids underneath', () => {
    expect(enLabel('nf_living')).toBe('Health & lifestyle');
    expect(enLabel('fantasy')).toBe('Fantasy');
    expect(enFormatLabel('nonfiction')).toBe('Nonfiction');
    expect(EN_LABEL_IDS.get('self-help')).toBe('nf_selfhelp');
    expect(enLabel('no_such_term')).toBeNull();
  });
});

import {
  en5BookChange,
  enOwnTerms,
  enTagChange,
  importTagGoes,
  importTagIsJunk,
  importTags,
  kindFromAnswers,
  kindsOf,
} from '../src/cleanup/stage5/en/decide';
import {
  amazonDescription,
  goodreadsDescription,
  googleDescription,
  googleSubjects,
  openLibrarySearchSubjects,
  pageStep,
  readSourceText,
} from '../src/cleanup/stage5/en/sources';
import { chooseEnDescription, enCategories, keptFormat } from '../src/cleanup/stage5/en/evidence';
import { labeledWrongIds, scoreEn5, type EnGenreLabel } from '../src/cleanup/stage5/en/gate';
import { parseStage5EnAnswer } from '../src/cleanup/stage5/en/prompt';
import type { Stage5Answer } from '../src/cleanup/stage5/prompt';
import type { EnHeard } from '../src/cleanup/stage4/en/rules';

const ans = (a: Partial<Stage5Answer>): Stage5Answer => ({
  genres: [],
  subjects: [],
  tags: [],
  anime: false,
  manga: false,
  dropped: 0,
  ...a,
});
const firstOf = (kind: string) => [...BY_ID.values()].find((t) => t.kind === kind)!.id;
const GENRE = firstOf('genre');
const SUBJECT = 'nf_psych';
const TAG = firstOf('tag');

describe('English books part F: the source readers', () => {
  it('reads Amazon, Goodreads and Google descriptions and Google subjects', () => {
    expect(
      amazonDescription(
        '<div id="bookDescription_feature_div" class="x"><div class="a-expander-content a-expander-partial-collapse-content"><span>Why some <b>leaders</b> inspire.<br>Second line &amp; more</span></div></div>',
      ),
    ).toBe('Why some leaders inspire.\nSecond line & more');
    const nd = {
      props: {
        pageProps: {
          apolloState: {
            'Contributor:1': { description: 'An author bio' },
            'Book:9': { details: {}, description: 'The <i>book</i> itself.' },
          },
        },
      },
    };
    expect(
      goodreadsDescription(`<script id="__NEXT_DATA__" type="x">${JSON.stringify(nd)}</script>`),
    ).toBe('The book itself.');
    expect(
      googleDescription('<div id=synopsistext dir=ltr class="sa"><p>Synopsis.</p></div>'),
    ).toBe('Synopsis.');
    expect(
      googleSubjects(
        '<span>Subjects</span></td><td>x<span class="metadata_label">Subjects</span><a class="primary" href="/a?gbs_metadata_r=1"><span dir=ltr>Philosophy / Buddhist</span></a></td></tr>',
      ),
    ).toEqual(['Philosophy / Buddhist']);
    expect(
      openLibrarySearchSubjects(
        JSON.stringify({
          docs: [
            { key: '/works/OL1W', subject: ['Zen'] },
            { key: '/works/OL2W', subject: ['Other'] },
          ],
        }),
        new Set(['/works/OL1W']),
      ),
    ).toEqual(['Zen']);
  });

  it('reads only the pages of records part D kept, each once', async () => {
    const rec = (source: string, extra: Record<string, unknown> = {}) =>
      ({
        record: {
          source,
          title: 't',
          authors: [],
          publisher: '',
          isbns: [],
          series: '',
          number: '',
          asin: '',
          goodreads: '',
          format: '',
          edition: true,
          ...extra,
        },
      }) as unknown as EnHeard;
    const heard = [
      { ...rec('amazon-dp'), via: 'asin', key: 'B0X' },
      { ...rec('google'), via: 'isbn', key: '978' },
      { ...rec('google'), via: 'isbn', key: '978' },
      { ...rec('amazon-search'), via: 'search' },
    ] as EnHeard[];
    expect(heard.map(pageStep)).toEqual(['amz-dp:B0X', 'gb-isbn:978', 'gb-isbn:978', null]);
    const asked: string[] = [];
    const out = await readSourceText(heard, async (s) => {
      asked.push(s);
      return s === 'gb-isbn:978'
        ? '<div id=synopsistext>A long enough synopsis.</div>>Subjects</span><a class="primary" x gbs_metadata_r=1><span dir=ltr>Psychology / General</span></a></td></tr>'
        : null;
    });
    expect(asked).toEqual(['amz-dp:B0X', 'gb-isbn:978']);
    expect(out.google).toEqual(['Psychology / General']);
    expect(out.descriptions.google).toBe('A long enough synopsis.');
  });

  it("takes Calibre's description first, then the stores'", () => {
    const base = {
      title: 'T',
      authors: [],
      format: null,
      heard: [],
      fileSubjects: ['Self-help'],
      pages: [],
      sources: {
        descriptions: { amazon: 'An Amazon description that is long enough here.' },
        google: ['Self-Help / General'],
        openlibrary: [],
      },
    };
    expect(chooseEnDescription({ ...base, comments: null }).from).toBe('amazon');
    expect(
      chooseEnDescription({
        ...base,
        comments: '<p>The publisher description, long enough to use.</p>',
      }).from,
    ).toBe('calibre');
    expect(enCategories({ ...base, comments: null })).toEqual([
      'Google Books: Self-Help / General',
      "The book's own subjects: Self-help",
    ]);
    expect(keptFormat(JSON.stringify({ kept: { format: 'nonfiction' } }))).toBe('nonfiction');
    expect(keptFormat(JSON.stringify({ kept: { format: 'poem' } }))).toBeNull();
    expect(keptFormat(null)).toBeNull();
  });
});

describe('English books part F: the decisions', () => {
  it('takes a term only when both models give it, within the format', () => {
    const a = ans({ genres: [GENRE], subjects: [SUBJECT], tags: [TAG] });
    const b = ans({ genres: [GENRE], subjects: [SUBJECT], tags: [] });
    expect(enOwnTerms(a, b, 'novel', '').ids).toEqual([GENRE]);
    expect(enOwnTerms(a, b, 'novel', '').formatDropped).toEqual([SUBJECT]);
    expect(enOwnTerms(a, b, 'nonfiction', '').ids).toEqual([SUBJECT]);
    expect(enOwnTerms(a, b, null, '').ids).toEqual([]);
    expect(enOwnTerms(a, null, 'novel', '').asked).toBe(false);
    expect(kindsOf('manga').has('tag')).toBe(true);
  });

  it('with no decided format, takes the kind both answers agree on (rules 2)', () => {
    const fiction = ans({ genres: [GENRE], tags: [TAG] });
    const fiction2 = ans({ genres: [GENRE], tags: [TAG] });
    expect(kindFromAnswers(fiction, fiction2)).toBe('fiction');
    expect(enOwnTerms(fiction, fiction2, null, '').ids).toEqual([GENRE, TAG].sort());
    const nf = ans({ subjects: [SUBJECT] });
    expect(kindFromAnswers(nf, ans({ subjects: [SUBJECT] }))).toBe('nonfiction');
    expect(enOwnTerms(nf, ans({ subjects: [SUBJECT] }), null, '').ids).toEqual([SUBJECT]);
    // One answer gives a subject beside the genres, or one gives none: nothing counts.
    expect(kindFromAnswers(fiction, ans({ genres: [GENRE], subjects: [SUBJECT] }))).toBeNull();
    expect(kindFromAnswers(fiction, ans({}))).toBeNull();
    expect(
      enOwnTerms(fiction, ans({ genres: [GENRE], subjects: [SUBJECT] }), null, '').ids,
    ).toEqual([]);
    // A decided format still decides.
    expect(enOwnTerms(nf, ans({ subjects: [SUBJECT] }), 'novel', '').ids).toEqual([]);
    // No format: the change adds no format tag.
    expect(enTagChange([GENRE], null, [], [], [], []).add).toEqual([enLabel(GENRE)]);
  });

  it('never guesses an adaptation', () => {
    const a = ans({ anime: true });
    expect(enOwnTerms(a, a, 'light novel', 'A fantasy story.').ids).toEqual([]);
    expect(enOwnTerms(a, a, 'light novel', 'Now an anime series!').ids).toEqual(['anime']);
  });

  it("takes off only the import's own tags, never a label, custom or workflow tag", () => {
    // "Personal growth" is a story tag's label: kept like the subjects' labels.
    const current = [
      'Psychology',
      'Self-help',
      'curated',
      'mine-x',
      'Personal Growth',
      'Zen',
      'Other',
    ];
    const subjects = ['Psychology, Personal Growth, Zen', 'Self-help', 'curated', 'mine-x'];
    expect(importTags(current, subjects, ['mine-*'])).toEqual(['Zen']);
  });

  it('adds English labels and the format, takes off the other format label', () => {
    const ch = enTagChange(
      [SUBJECT],
      'nonfiction',
      ['Novel', 'Old import', 'General'],
      [],
      [],
      ['Old import', 'General'],
    );
    expect(ch.add).toEqual(['Nonfiction', 'Psychology']);
    // Rules 3: "Old import" says something nothing of ours says: it stays; junk goes.
    expect(ch.remove).toEqual(['Novel', 'General']);
    expect(ch.imported).toEqual(['General']);
    // A label the user removed after the cleanup added it is never added again.
    expect(enTagChange([SUBJECT], 'nonfiction', [], [], ['Psychology'], []).add).toEqual([
      'Nonfiction',
    ]);
    // No decided terms: nothing added; only the import's junk comes off.
    expect(
      enTagChange(null, 'nonfiction', ['Old import', 'Misc'], [], [], ['Old import', 'Misc']),
    ).toEqual({ add: [], remove: ['Misc'], imported: ['Misc'] });
  });

  it('takes off an import tag only when it is junk or another spelling of our label (rules 3)', () => {
    for (const t of ['General', 'ebook', 'format:ok', 'srcfmt:mobi', 'ISBN 9780316', 'abc12345'])
      expect(importTagIsJunk(t)).toBe(true);
    for (const t of ['Biography', 'Yoga', 'Leadership', 'Spirituality', 'Reference'])
      expect(importTagIsJunk(t)).toBe(false);
    const labels = ['Nonfiction', 'Self-help', 'Psychology'];
    expect(importTagGoes('Self Help', labels, 'nonfiction')).toBe(true);
    expect(importTagGoes('Non-Fiction', labels, 'nonfiction')).toBe(true);
    expect(importTagGoes('psychology', labels, 'nonfiction')).toBe(false);
    expect(importTagGoes('Biography', labels, 'nonfiction')).toBe(false);
    expect(importTagGoes('Fiction', ['Novel', 'Fantasy'], 'novel')).toBe(true);
    // "Fiction" beside no format label: nothing of ours says it.
    expect(importTagGoes('Fiction', ['Fantasy'], null)).toBe(false);
    // The memoir of the spot check: Biography stays, the duplicate spelling goes.
    const ch = enTagChange(
      [SUBJECT],
      'nonfiction',
      ['Biography', 'Self Help', 'Psychology'],
      [],
      [],
      ['Biography', 'Self Help'],
    );
    expect(ch.remove).toEqual([]);
    expect(
      enTagChange(
        ['nf_selfhelp'],
        'nonfiction',
        ['Biography', 'Self Help'],
        [],
        [],
        ['Biography', 'Self Help'],
      ).imported,
    ).toEqual(['Self Help']);
  });

  it('never changes a book both models have not answered', () => {
    const none = { add: [], remove: [], imported: [] };
    // Not asked (or one model's answer missing): no format tag, no import tag off.
    expect(
      en5BookChange(
        { ids: [], format: 'nonfiction', asked: false },
        ['Novel', 'Old import'],
        [],
        [],
        ['Old import'],
      ),
    ).toEqual(none);
    // Answered by both: the change as enTagChange makes it.
    expect(
      en5BookChange(
        { ids: [SUBJECT], format: 'nonfiction', asked: true },
        ['Novel', 'Old import'],
        [],
        [],
        ['Old import'],
      ),
    ).toEqual(
      enTagChange([SUBJECT], 'nonfiction', ['Novel', 'Old import'], [], [], ['Old import']),
    );
  });

  it('reads an answer given as English labels', () => {
    const a = parseStage5EnAnswer({
      genres: ['Fantasy'],
      nonfiction_subjects: ['Health & lifestyle', 'nf_psych'],
      tags: [],
      anime_adaptation: false,
      manga_adaptation: false,
    })!;
    expect(a.subjects).toEqual(['nf_living', 'nf_psych']);
  });
});

describe('English books part F: the gate', () => {
  it('names the terms a labeled book has that its label does not allow', () => {
    const label: EnGenreLabel = {
      id: 'H9',
      half: 'held',
      kind: 'nonfiction',
      genres: [[SUBJECT], ['nf_history']],
      tags: [[TAG], []],
    };
    expect(labeledWrongIds(label, [SUBJECT, 'nf_history', TAG])).toEqual([]);
    expect(labeledWrongIds(label, [SUBJECT, 'nf_essay'])).toEqual(['nf_essay']);
    // A label without tags judges no story tag.
    expect(labeledWrongIds({ ...label, tags: undefined }, [SUBJECT, firstOf('tag')])).toEqual([]);
  });

  it('scores each half on its own; the bars apply to the held-out half', () => {
    const label = (id: string, h: 'build' | 'held', core: string[]): EnGenreLabel => ({
      id,
      half: h,
      kind: 'nonfiction',
      genres: [core, []],
    });
    const labeled = new Map([
      ['u1', label('B1', 'build', [SUBJECT])],
      ['u2', label('H1', 'held', [SUBJECT])],
    ]);
    const r = scoreEn5(labeled, (u) => new Set(u === 'u1' ? [SUBJECT] : ['nf_history']), {
      genresRight: 95,
      genresFound: 85,
      tagsRight: 95,
      tagsFound: 70,
    });
    expect(r.build.genres.rightPercent).toBe(100);
    expect(r.held.genres.rightPercent).toBe(0);
    expect(r.held_fields.genres).toBe(true);
    expect(r.held_fields.tags).toBe(false);
  });
});
