/**
 * English part H2: the English audiobooks' stage 8 (pairs with english-library's ebooks; genres
 * and tags passed on). The pure English rules on the labeled recordings' real names, the stage on
 * a cleanup.db per audio library (the English rows carry their library; the Japanese stage reads
 * and writes only its own), and the Japanese rules and key exactly as before.
 */
import Database from 'better-sqlite3';
import fs from 'fs';
import path from 'path';
import { afterEach, describe, expect, it } from 'vitest';
import {
  EN_EBOOK_RULES_VERSION,
  enAddToIndex,
  enCandidatesOf,
  enEbookExcludedWhy,
  enEbookTerms,
  enPairRecording,
  enTitleNamesSeries,
  type EnAudioFacts,
} from '../src/cleanup/audio/en/ebook-pair';
import { EBOOK_RULES_VERSION, type EbookFacts } from '../src/cleanup/audio/ebook-pair';
import {
  AudioStage8,
  JAPANESE_EBOOK_RULES,
  ebookRulesOf,
  type CalibreTarget,
} from '../src/cleanup/audio/stage8-ebooks';
import { ENGLISH_AUDIO, JAPANESE_AUDIO, stageRow } from '../src/cleanup/audio/library';
import { calibreLibraryForAudio } from '../src/cleanup/audio/ebook-target';
import { initCleanupDatabase } from '../src/cleanup/cleanup-db';
import { DiskLock } from '../src/cleanup/disk-lock';
import { setAudioStageMode } from '../src/cleanup/audio/audio-stages';
import { makeTempDir } from './helpers/spawn-server';

const cleanups: (() => void)[] = [];
afterEach(() => {
  while (cleanups.length) cleanups.pop()!();
});

const ST = { minWords: 2 };
function rec(title: string, authors: string[], more: Partial<EnAudioFacts> = {}): EnAudioFacts {
  return {
    unitKey: 'u',
    kind: 'record',
    title,
    otherTitles: [],
    authors,
    series: [],
    drama: false,
    abridged: null,
    ...more,
  };
}
function book(
  id: number,
  title: string,
  authors: string[],
  more: Partial<EbookFacts> = {},
): EbookFacts {
  return { id, title, authors, series: null, index: null, tags: ['Nonfiction'], ...more };
}
function pairWith(a: EnAudioFacts, books: EbookFacts[]) {
  const idx = enAddToIndex({ byAuthor: new Map(), byTitle: new Map() }, books);
  return enPairRecording(a, enCandidatesOf(a, idx), ST);
}

// english-library's ebooks the labeled pairs name (their Calibre titles, authors and tags).
const LIB: EbookFacts[] = [
  book(195, 'Protocols: An Operating Manual for the Human Body', ['Andrew D. Huberman'], {
    tags: [],
  }),
  book(201, 'Reality Transurfing 1: The Space Of Variations', ['Vadim Zeland'], {
    tags: ['Self-help', 'Nonfiction'],
  }),
  book(202, 'Reality Transurfing 2: A Rustle Of Morning Stars', ['Vadim Zeland'], {
    tags: ['Self-help', 'Philosophy', 'Nonfiction'],
  }),
  book(205, 'Reality transurfing. Steps I-V', ['Vadim Zeland']),
  book(247, 'Taming the Molecule of More: A Step-by-Step Guide to Make Dopamine Work for You', [
    'Michael E. Long',
  ]),
  book(
    326,
    'The Molecule of More: How a Single Chemical in Your Brain Drives Love, Sex, and Creativity-and Will Determine the Fate of the Human Race',
    ['Daniel Z. Lieberman'],
    { tags: ['Psychology', 'Nonfiction', 'Science & technology'] },
  ),
  book(37, 'Atomic Habits: An Easy & Proven Way to Build Good Habits & Break Bad Ones', [
    'James Clear',
  ]),
  book(371, 'The Three-Body Problem', ['Cixin Liu'], {
    series: 'The Three-Body Problem',
    index: 1,
    tags: ['Novel', 'Sci-fi'],
  }),
  book(406, 'Transurfing in 78 Days: A Practical Course in Creating Your Own Reality', [
    'Vadim Zeland',
  ]),
  book(409, 'Tufti the Priestess. Live Stroll Through A Movie', ['Vadim Zeland'], {
    tags: ['Self-help', 'Religion', 'Nonfiction'],
  }),
  book(410, 'Tufti the Priestess. Live Stroll Through A Movie', ['Vadim Zeland']),
  book(42, 'Becoming Supernatural: How Common People Are Doing the Uncommon', ['Joe Dispenza']),
  book(432, 'You Are the Placebo: Making Your Mind Matter', ['Joe Dispenza']),
  book(53, 'Breaking the Habit of Being Yourself: How to Lose Your Mind and Create a New One', [
    'Joe Dispenza',
  ]),
];

describe('English part H2: the pairing rules on the labeled recordings', () => {
  it('pairs the ten labeled pairs, each with its own ebook', () => {
    const cases: [EnAudioFacts, number][] = [
      [
        rec('Protocols: An Operating Manual for the Human Body', ['Andrew D. Huberman Ph.D.'], {
          otherTitles: ['Protocols'],
          abridged: false,
        }),
        195,
      ],
      [
        rec('The Space of Variations', ['Vadim Zeland'], {
          series: [{ name: 'Reality Transurfing', position: 1, label: null }],
        }),
        201,
      ],
      [
        rec('A Rustle of Morning Stars', ['Vadim Zeland'], {
          series: [{ name: 'Reality Transurfing', position: 2, label: null }],
        }),
        202,
      ],
      [rec('Reality Transurfing Steps I-V', ['Vadim Zeland'], { series: null }), 205],
      [rec('Tufti the Priestess', ['Vadim Zeland'], { series: null }), 409],
      [
        rec(
          'The Molecule of More: How a Single Chemical in Your Brain Drives Love, Sex, and Creativity - And Will Determine the Fate of the Human Race',
          ['Daniel Z. Lieberman MD', 'Michael E. Long'],
          { otherTitles: ['The Molecule of More'], abridged: false },
        ),
        326,
      ],
      [
        rec(
          'Atomic Habits: An Easy & Proven Way to Build Good Habits & Break Bad Ones',
          ['James Clear'],
          {
            otherTitles: ['Atomic Habits'],
          },
        ),
        37,
      ],
      [
        rec('The Three-Body Problem', ['Cixin Liu'], {
          series: [{ name: "The Remembrance of Earth's Past", position: 1, label: '1' }],
        }),
        371,
      ],
      [
        rec('Taming the Molecule of More: A Step-by-Step Guide to Make Dopamine Work for You', [
          'Michael E. Long',
        ]),
        247,
      ],
    ];
    for (const [a, id] of cases)
      expect(pairWith(a, LIB), a.title).toMatchObject({ class: 'auto', calibreId: id });
  });

  it('two copies of one book: the one with the most genres and tags (Tufti 409/410)', () => {
    const r = pairWith(rec('Tufti the Priestess', ['Vadim Zeland'], { series: null }), LIB);
    expect(r.reason).toMatch(/2 copies/);
  });

  it('never pairs the recordings the labels say are not the ebook', () => {
    // A 39-minute "78 Days" (part B's candidate), not Transurfing in 78 Days: review, never auto.
    expect(
      pairWith(rec('78 Days Practical Transurfing', ['Vadim Zeland'], { series: null }), LIB).class,
    ).toBe('review');
    // Three books in one recording, each its own ebook.
    expect(pairWith(rec('Joe Dispenza Collection: 3 Books Set', ['Joe Dispenza']), LIB).class).toBe(
      'none',
    );
    // Another book by the same author (a guided practice, not the book).
    expect(
      pairWith(
        rec(
          'Meditations for Breaking the Habit of Being Yourself: A 4-Week Guided Practice for Reprogramming Your Subconscious Mind and Creating a New Future',
          ['Joe Dispenza'],
          { otherTitles: ['Meditations for Breaking the Habit of Being Yourself'] },
        ),
        LIB,
      ).class,
    ).not.toBe('auto');
  });

  it('a dramatized or abridged recording is never paired automatically (Q15b)', () => {
    const drama = pairWith(rec('The Three-Body Problem', ['Cixin Liu'], { drama: true }), LIB);
    expect(drama).toMatchObject({ class: 'review', calibreId: 371 });
    expect(drama.reason).toMatch(/dramatization/);
    const abridged = pairWith(rec('Atomic Habits', ['James Clear'], { abridged: true }), LIB);
    expect(abridged).toMatchObject({ class: 'review', calibreId: 37 });
    expect(abridged.reason).toMatch(/abridged/);
  });

  it('volumes compared within a series; another author is not the book', () => {
    expect(
      pairWith(
        rec('A Rustle of Morning Stars', ['Vadim Zeland'], {
          series: [{ name: 'Reality Transurfing', position: 3, label: null }],
        }),
        LIB,
      ).class,
    ).not.toBe('auto');
    expect(pairWith(rec('Atomic Habits', ['Someone Else']), LIB).class).not.toBe('auto');
    expect(pairWith(rec('Atomic Habits', []), LIB).class).toBe('review');
  });

  it('samples, box sets, manga and image-only ebooks are never a pair', () => {
    expect(enEbookExcludedWhy(book(1, 'Atomic Habits (Free Sample)', ['James Clear']))).toMatch(
      /sample/,
    );
    expect(enEbookExcludedWhy(book(1, 'The Expanse Box Set', ['James S. A. Corey']))).toMatch(
      /several/,
    );
    expect(
      enEbookExcludedWhy(book(1, 'Frieren, Vol. 1', ['Kanehito Yamada'], { tags: ['Manga'] })),
    ).toBe('a manga');
    expect(enEbookExcludedWhy(book(1, 'Atomic Habits', ['James Clear']))).toBeNull();
  });

  it("passes the ebook's genres and tags in their English labels; nothing outside the vocabulary", () => {
    expect(enEbookTerms(['Novel', 'Sci-fi', 'TMW-collection-4', 'Psychology'])).toEqual({
      genres: ['Sci-fi', 'Psychology'],
      tags: ['Novel'],
      ids: expect.any(Array),
    });
    expect(enTitleNamesSeries('Reality Transurfing Steps I-V', 'Reality Transurfing')).toBe(true);
    expect(enTitleNamesSeries('Transurfing', 'Reality Transurfing')).toBe(false);
  });
});

describe('English part H2: the Japanese rules unchanged', () => {
  it('keeps the Japanese version, settings and fields byte for byte', () => {
    expect(EBOOK_RULES_VERSION).toBe(2);
    expect(EN_EBOOK_RULES_VERSION).toBe(1);
    expect(ebookRulesOf(JAPANESE_AUDIO)).toBe(JAPANESE_EBOOK_RULES);
    expect(
      JAPANESE_EBOOK_RULES.settings({
        ebookTitleScore: 0.9,
        ebookTitleMinChars: 3,
        ebookTitleMinShare: 0.25,
        ebookEnMinWords: 2,
      } as never),
    ).toEqual({ titleScore: 0.9, titleMinChars: 3, titleMinShare: 0.25 });
    expect(JAPANESE_EBOOK_RULES.fields).not.toContain('abridged');
  });
});

// ---------------------------------------------------------------------------------------------
// The stage per audio library on one cleanup.db

function makeCalibre(
  file: string,
  books: {
    id: number;
    title: string;
    authors: string[];
    series?: string;
    index?: number;
    tags?: string[];
  }[],
) {
  const db = new Database(file);
  db.exec(`
    CREATE TABLE books (id INTEGER PRIMARY KEY, uuid TEXT, title TEXT, author_sort TEXT, series_index REAL DEFAULT 1, has_cover INTEGER DEFAULT 0, path TEXT, last_modified TEXT);
    CREATE TABLE authors (id INTEGER PRIMARY KEY, name TEXT UNIQUE, sort TEXT);
    CREATE TABLE books_authors_link (id INTEGER PRIMARY KEY, book INTEGER, author INTEGER);
    CREATE TABLE series (id INTEGER PRIMARY KEY, name TEXT UNIQUE);
    CREATE TABLE books_series_link (id INTEGER PRIMARY KEY, book INTEGER, series INTEGER);
    CREATE TABLE tags (id INTEGER PRIMARY KEY, name TEXT UNIQUE);
    CREATE TABLE books_tags_link (id INTEGER PRIMARY KEY, book INTEGER, tag INTEGER);
    CREATE TABLE comments (id INTEGER PRIMARY KEY, book INTEGER, text TEXT);
  `);
  const upsert = (table: string, name: string) => {
    db.prepare(`INSERT OR IGNORE INTO ${table} (name) VALUES (?)`).run(name);
    return (db.prepare(`SELECT id FROM ${table} WHERE name = ?`).get(name) as { id: number }).id;
  };
  for (const b of books) {
    db.prepare(
      'INSERT INTO books (id, uuid, title, author_sort, series_index, path, last_modified) VALUES (?, ?, ?, ?, ?, ?, ?)',
    ).run(
      b.id,
      `uuid-${b.id}`,
      b.title,
      b.authors.join(' & '),
      b.index ?? 1,
      `${b.authors[0]}/${b.title} (${b.id})`,
      '2026-11-01 00:00:00+00:00',
    );
    for (const a of b.authors)
      db.prepare('INSERT INTO books_authors_link (book, author) VALUES (?, ?)').run(
        b.id,
        upsert('authors', a),
      );
    if (b.series)
      db.prepare('INSERT INTO books_series_link (book, series) VALUES (?, ?)').run(
        b.id,
        upsert('series', b.series),
      );
    for (const t of b.tags ?? [])
      db.prepare('INSERT INTO books_tags_link (book, tag) VALUES (?, ?)').run(
        b.id,
        upsert('tags', t),
      );
  }
  db.close();
}

function seed(
  db: Database.Database,
  lib: typeof JAPANESE_AUDIO,
  analysisId: string,
  units: {
    key: string;
    title: string;
    authors: string[];
    series?: unknown;
    seriesSource?: string;
    abridged?: boolean;
  }[],
) {
  const progress = JSON.stringify({
    analysisId,
    stage4Id: 'a4',
    phase: 'done',
    rulesKey: 'r',
    askKey: 'k',
  });
  if (lib.primary)
    db.prepare('UPDATE audio_stages SET progress_json = ? WHERE stage = 5').run(progress);
  else
    db.prepare(
      'UPDATE audio_library_stages SET progress_json = ? WHERE library = ? AND stage = 5',
    ).run(progress, lib.key);
  const now = Date.now();
  for (const u of units) {
    db.prepare(
      "INSERT INTO audio_meta_units (analysis_id, unit_key, name, kind, state, updated_at) VALUES (?, ?, ?, 'record', 'decided', ?)",
    ).run(analysisId, u.key, u.title, now);
    const put = db.prepare(
      'INSERT INTO ai_values (stage, item_key, field, value_json, source, flagged, rules_json, decided_at) VALUES (?, ?, ?, ?, ?, 0, NULL, ?)',
    );
    put.run(lib.aiStage, u.key, 'title', JSON.stringify(u.title), 'rules', now);
    put.run(lib.aiStage, u.key, 'authors', JSON.stringify(u.authors), 'rules', now);
    put.run(
      lib.aiStage,
      u.key,
      'series',
      JSON.stringify(u.series ?? []),
      u.seriesSource ?? 'rules',
      now,
    );
    put.run(lib.aiStage, u.key, 'drama', 'false', 'rules', now);
    if (u.abridged !== undefined)
      put.run(lib.aiStage, u.key, 'abridged', JSON.stringify(u.abridged), 'rules', now);
  }
}

async function runPass(s8: AudioStage8, runId = 1) {
  s8.begin(runId);
  for (let i = 0; i < 500; i++) {
    const r = await s8.step(() => false, null);
    if (r === 'done') return;
    if (typeof r === 'object') throw new Error(r.stop);
  }
  throw new Error('the pass did not finish');
}

describe('English part H2: stage 8 per audio library', () => {
  function setup() {
    const dir = makeTempDir('h2');
    cleanups.push(() => fs.rmSync(dir, { recursive: true, force: true }));
    const s = initCleanupDatabase(dir);
    if (!s.ok) throw new Error(s.error);
    const db = s.db;
    cleanups.push(() => db.close());
    const lock = new DiskLock();
    const make = (lib: typeof JAPANESE_AUDIO, id: string) => {
      const snap = path.join(dir, `${id}.db`);
      const libDir = path.join(dir, 'calibre', id);
      fs.mkdirSync(libDir, { recursive: true });
      const target: CalibreTarget = { libraryId: id, snapshotFile: snap, libraryDir: libDir };
      const s8 = new AudioStage8({
        db,
        lock,
        calibre: () => target,
        readLabels: () => ({ text: JSON.stringify({ books: [] }), error: null }),
        library: lib.primary ? undefined : lib,
      });
      return { snap, s8 };
    };
    return { db, ja: make(JAPANESE_AUDIO, 'jl'), en: make(ENGLISH_AUDIO, 'el') };
  }

  it('the English stage has its own stage row (18)', () => {
    expect(ENGLISH_AUDIO.stages).toContain(8);
    expect(stageRow(ENGLISH_AUDIO, 8)).toBe(18);
    const { db } = setup();
    expect(
      db
        .prepare("SELECT mode FROM audio_library_stages WHERE library = 'english' AND stage = 8")
        .get(),
    ).toEqual({ mode: 'off' });
  });

  it('pairs each library with its own ebooks; each reads and writes only its own rows', async () => {
    const { db, ja, en } = setup();
    makeCalibre(ja.snap, [{ id: 1, title: '人間失格', authors: ['太宰治'], tags: ['小説'] }]);
    makeCalibre(en.snap, [
      {
        id: 37,
        title: 'Atomic Habits: An Easy & Proven Way to Build Good Habits & Break Bad Ones',
        authors: ['James Clear'],
        tags: ['Self-help', 'Psychology', 'Nonfiction'],
      },
      {
        id: 371,
        title: 'The Three-Body Problem',
        authors: ['Cixin Liu'],
        series: 'The Three-Body Problem',
        index: 1,
        tags: ['Novel', 'Sci-fi'],
      },
      {
        id: 900,
        title: 'A Short History of Nearly Everything',
        authors: ['Bill Bryson'],
        tags: ['Nonfiction'],
      },
    ]);
    seed(db, JAPANESE_AUDIO, 'a5', [{ key: 'u1', title: '人間失格', authors: ['太宰治'] }]);
    seed(db, ENGLISH_AUDIO, 'a5en', [
      { key: 'en:u1', title: 'Atomic Habits', authors: ['James Clear'], abridged: false },
      {
        key: 'en:u2',
        title: 'The Three-Body Problem',
        authors: ['Cixin Liu'],
        series: [],
        seriesSource: 'unknown',
      },
      {
        key: 'en:u3',
        title: 'A Short History of Nearly Everything',
        authors: ['Bill Bryson'],
        abridged: true,
      },
    ]);
    setAudioStageMode(db, 8, 'analyse');
    setAudioStageMode(db, 18, 'analyse');
    await runPass(ja.s8);
    const jaRows = db.prepare('SELECT * FROM audio_ebook_pairs ORDER BY unit_key').all();
    await runPass(en.s8);
    // The Japanese rows are exactly as the Japanese pass left them.
    expect(
      db
        .prepare("SELECT * FROM audio_ebook_pairs WHERE library = 'japanese' ORDER BY unit_key")
        .all(),
    ).toEqual(jaRows);
    const pairs = db
      .prepare(
        'SELECT library, unit_key, class, calibre_id FROM audio_ebook_pairs ORDER BY library, unit_key',
      )
      .all();
    expect(pairs).toEqual([
      { library: 'english', unit_key: 'en:u1', class: 'auto', calibre_id: 37 },
      { library: 'english', unit_key: 'en:u2', class: 'auto', calibre_id: 371 },
      { library: 'english', unit_key: 'en:u3', class: 'review', calibre_id: 900 },
      { library: 'japanese', unit_key: 'u1', class: 'auto', calibre_id: 1 },
    ]);
    // What the English pairs pass: genres and tags in English, the series only where it was open.
    const v = en.s8.values();
    expect(v.get('en:u1')).toEqual({
      genres: ['Self-help', 'Psychology'],
      ebook_tags: ['Nonfiction'],
    });
    expect(v.get('en:u2')).toMatchObject({
      genres: ['Sci-fi'],
      ebook_tags: ['Novel'],
      series: [{ name: 'The Three-Body Problem', position: 1 }],
      series_from: 'ebook',
    });
    expect(v.has('en:u3')).toBe(false);
    expect([...ja.s8.values().keys()]).toEqual(['u1']);
    // The lists are per library too.
    expect(en.s8.list('review').items.map((i) => i.unitKey)).toEqual(['en:u3']);
    expect(ja.s8.list('review').items).toEqual([]);
    // A choice on one library never reaches the other's.
    en.s8.choose('en:u3', 'pair', null);
    expect(db.prepare('SELECT library, unit_key FROM audio_ebook_choices').all()).toEqual([
      { library: 'english', unit_key: 'en:u3' },
    ]);
  });
});

describe('English part H2: the Calibre library of an audio library', () => {
  it('is the one reader library whose audiobook folder is this one', () => {
    const dir = makeTempDir('h2t');
    cleanups.push(() => fs.rmSync(dir, { recursive: true, force: true }));
    const db = new Database(path.join(dir, 't.db'));
    cleanups.push(() => db.close());
    db.exec(`CREATE TABLE libraries (id TEXT PRIMARY KEY, folder TEXT, name TEXT, audio_dir TEXT)`);
    const add = db.prepare('INSERT INTO libraries VALUES (?, ?, ?, ?)');
    add.run('a', 'english-library', 'english-library', 'english');
    add.run('b', 'japanese-library', 'japanese-library', 'japanese/');
    add.run('c', 'manga-library', 'manga-library', null);
    expect(calibreLibraryForAudio(db, 'english')?.id).toBe('a');
    expect(calibreLibraryForAudio(db, 'japanese')?.id).toBe('b');
    expect(calibreLibraryForAudio(db, 'other')).toBeNull();
    // Two reader libraries naming one folder: none (never a guess).
    add.run('d', 'english-2', 'english-2', 'english');
    expect(calibreLibraryForAudio(db, 'english')).toBeNull();
  });
});
