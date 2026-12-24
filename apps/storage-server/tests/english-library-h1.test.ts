/**
 * English part H1: english-library's audiobook folder and the picker's suggestions.
 *
 * The fixture is every english-library book (2026-12-06) and every English audiobook folder with
 * its metadata.json facts, from a copy of the live ttsu.db and the NAS folder listing. Each folder
 * is built the way the scanner builds it (scan-service indexFolder). The 10 known pairs
 * (abs-overlap.md; Tufti has two ebooks, so 11 books) must rank first, and no other book may get
 * any suggestion: every other suggestion would be wrong.
 */
import BetterSqlite3 from 'better-sqlite3';
import request from 'supertest';
import { afterEach, describe, expect, it } from 'vitest';
import fixture from './fixtures/english-h1-audio.json';
import { listAudioFolders } from '../src/audio/audio-index';
import {
  absMatchFacts,
  baseName,
  entryKeys,
  extractEnglishVolume,
  extractVolume,
  isEnglish,
  notTheSameText,
  parseAbsSeries,
  rankEnglish,
  rankEntries,
  rankForLanguage,
  sameAuthor,
  type NamedEntry,
} from '../src/audio/match';
import type { AudioOptions } from '../src/audio/routes';
import { AudioScanService } from '../src/audio/scan-service';
import { updateLibrary } from '../src/calibre/libraries';
import { DEFAULT_AUDIO } from '../src/config';
import { migrate } from '../src/db/migrations';
import { ffmpegArgs } from '../src/audio/merge-service';
import { CalibreRoot } from './helpers/calibre-fixture';
import { enableLibrary, IndexerEnv, makeIndexerEnv } from './helpers/indexer-env';
import { makeTempDir } from './helpers/spawn-server';
import { m4b, write } from './helpers/audio-fixtures';

interface FixtureFolder {
  relPath: string;
  name: string;
  parentName: string | null;
  firstFile: string;
  fileCount: number;
  meta: {
    title: unknown;
    series: unknown;
    authors: unknown;
    tags: unknown;
    abridged: boolean | null;
  } | null;
}
interface FixtureBook {
  id: string;
  title: string;
  authors: string[];
  seriesName: string | null;
  seriesIndex: number | null;
}

type Entry = NamedEntry & { fileCount: number };

/** What the scanner stores for a folder (indexFolder + readAbsMetadata). */
function scanned(f: FixtureFolder): Entry {
  const series = f.meta ? parseAbsSeries(f.meta.series) : null;
  const seq = series?.sequence ?? null;
  const seqNum = seq !== null && /^\d+(\.\d+)?$/.test(seq) ? Number(seq) : null;
  const title =
    typeof f.meta?.title === 'string' && f.meta.title.trim() ? f.meta.title.trim() : null;
  return {
    relPath: f.relPath,
    name: f.name,
    parentName: f.parentName,
    ...entryKeys(f.name),
    volume: seqNum ?? extractVolume(f.name) ?? extractVolume(baseName(f.firstFile)),
    metaTitle: title,
    metaSeries: series?.name ?? null,
    metaSequence: seq,
    ...absMatchFacts(f.meta ?? {}),
    fileCount: f.fileCount,
  };
}

const folders = (fixture.folders as FixtureFolder[]).map(scanned);
const books = fixture.books as FixtureBook[];

/** The known pairs (abs-overlap.md). The Molecule of More has two recordings of one reading. */
const PAIRS: Record<string, string[]> = {
  fb087d02: [
    'english/Andrew D. Huberman Ph.D．/Protocols： An Operating Manual for the Human Body',
  ],
  a143daf0: ["english/Cixin Liu/The Remembrance of Earth's Past/Vol 1 - The Three-Body Problem"],
  '4dfc21d9': [
    'english/Daniel Z. Lieberman MD/The Molecule of More： How a Single Chemical in Your Brain Drives Love, Sex, and Creativity - And Will Determine the Fate of the Human Race',
    'english/Daniel Z. Lieberman MD/The Molecule of More： How a Single Chemical in Your Brain Drives Love, Sex, and Creativity - And Will Determine the Fate of the Human Race (2)',
  ],
  e0c159e3: [
    'english/James Clear/Atomic Habits： An Easy & Proven Way to Build Good Habits & Break Bad Ones',
  ],
  aaac3101: [
    'english/Michael E. Long/Taming the Molecule of More： A Step-by-Step Guide to Make Dopamine Work for You',
  ],
  '0d75c13d': ['english/Vadim Zeland/78 Days Practical Transurfing'],
  '312637a8': ['english/Vadim Zeland/Reality Transurfing Steps I-V'],
  '0bc09f2f': ['english/Vadim Zeland/Reality Transurfing/Vol 1 - The Space of Variations'],
  cfb432af: ['english/Vadim Zeland/Reality Transurfing/Vol 2 - A Rustle of Morning Stars'],
  c3253afb: ['english/Vadim Zeland/Tufti the Priestess'],
  a9aa8136: ['english/Vadim Zeland/Tufti the Priestess'],
};

const forMatch = (b: FixtureBook) => ({
  title: b.title,
  seriesName: b.seriesName,
  seriesIndex: b.seriesName ? b.seriesIndex : null,
  authors: b.authors,
});

describe('English suggestions on the real library', () => {
  it('has the fixture it was measured on', () => {
    expect(books).toHaveLength(437);
    expect(folders).toHaveLength(178);
    expect(books.filter((b) => PAIRS[b.id])).toHaveLength(11);
  });

  it('ranks every known pair first, with nothing wrong above it', () => {
    for (const b of books.filter((x) => PAIRS[x.id])) {
      const ranked = rankForLanguage('en', forMatch(b), folders, 10);
      expect(ranked.length, b.title).toBeGreaterThan(0);
      expect(PAIRS[b.id], b.title).toContain(ranked[0].entry.relPath);
      // Anything else suggested is another recording of the same reading.
      for (const s of ranked) expect(PAIRS[b.id], b.title).toContain(s.entry.relPath);
    }
  });

  it('suggests nothing for the 426 books without a recording', () => {
    const wrong = books
      .filter((b) => !PAIRS[b.id])
      .map((b) => ({ b, ranked: rankForLanguage('en', forMatch(b), folders, 10) }))
      .filter((x) => x.ranked.length > 0)
      .map((x) => `${x.b.title} -> ${x.ranked.map((s) => s.entry.relPath).join(' | ')}`);
    expect(wrong).toEqual([]);
  });

  it('the title-only rules got 15 of them wrong (why the English rules exist)', () => {
    const wrong = books.filter(
      (b) => !PAIRS[b.id] && rankEntries(forMatch(b), folders, 10).length > 0,
    );
    expect(wrong.length).toBe(15);
    // Letters inside a word: "Eric" in "America", "Cell" in "Excellence".
    const titles = wrong.map((b) => b.title).join('\n');
    expect(titles).toMatch(/Rest|Breath|Cell/);
  });

  it('the author keeps another book of the same title out (Dark Psychology, Making Money)', () => {
    const dark = books.filter((b) => /^Dark Psychology/i.test(b.title));
    expect(dark.length).toBeGreaterThan(0);
    const pool = folders.filter((f) => f.relPath.startsWith('english/William Cure/'));
    expect(pool).toHaveLength(1);
    for (const b of dark) {
      expect(rankEnglish(forMatch(b), pool)).toEqual([]);
      // With the author ignored (the recording taking the book's author) it would be suggested.
      const ignored = pool.map((f) => ({ ...f, metaAuthors: b.authors }));
      expect(rankEnglish(forMatch(b), ignored)).toHaveLength(1);
    }
  });

  it('never suggests a dramatized or abridged recording, even under the same title and author', () => {
    const dramatized = folders.filter((f) => notTheSameText(f));
    expect(dramatized.length).toBe(23);
    for (const f of dramatized) {
      const book = {
        title: f.metaTitle ?? f.name,
        seriesName: f.metaSeries ?? null,
        seriesIndex:
          f.metaSequence && /^[0-9.]+$/.test(f.metaSequence) ? Number(f.metaSequence) : null,
        authors: f.metaAuthors ?? [],
      };
      expect(rankEnglish(book, folders).map((s) => s.entry.relPath)).not.toContain(f.relPath);
    }
    const plain = folders.find(
      (f) => f.relPath === 'english/Brandon Sanderson/The Mistborn Saga/Vol 1 - The Final Empire',
    )!;
    expect(notTheSameText(plain)).toBe(false);
    expect(notTheSameText({ ...plain, metaAbridged: true })).toBe(true);
    expect(notTheSameText({ ...plain, metaTags: ['Dramatised'] })).toBe(true);
    const book = {
      title: 'The Final Empire',
      seriesName: 'Mistborn',
      seriesIndex: 1,
      authors: ['Brandon Sanderson'],
    };
    expect(rankEnglish(book, [plain]).map((s) => s.tier)).toEqual(['exact']);
    expect(rankEnglish(book, [{ ...plain, metaAbridged: true }])).toEqual([]);
  });
});

describe('English rules', () => {
  const entry = (relPath: string, extra: Partial<Entry> = {}): Entry => {
    const parts = relPath.split('/');
    const name = parts[parts.length - 1];
    return {
      relPath,
      name,
      parentName: parts.length > 2 ? parts[parts.length - 2] : null,
      ...entryKeys(name),
      volume: extractVolume(name),
      fileCount: 1,
      ...extra,
    };
  };

  it('compares whole words, never letters inside a word', () => {
    const eric = entry('english/Terry Pratchett/Discworld/Vol 9 - Eric', {
      metaAuthors: ['Terry Pratchett'],
    });
    expect(
      rankEnglish({ title: 'Eric', seriesName: null, seriesIndex: null, authors: [] }, [eric]),
    ).toHaveLength(1);
    expect(
      rankEnglish(
        { title: 'The Great American Novel', seriesName: null, seriesIndex: null, authors: [] },
        [eric],
      ),
    ).toEqual([]);
  });

  it('a different volume in the same series is never suggested; the series volume is the one compared', () => {
    const v2 = entry('english/Vadim Zeland/Reality Transurfing/Vol 2 - A Rustle of Morning Stars', {
      metaAuthors: ['Vadim Zeland'],
      metaSeries: 'Reality Transurfing',
      metaSequence: '2',
    });
    const book1 = {
      title: 'Reality Transurfing 1: The Space Of Variations',
      seriesName: null,
      seriesIndex: null,
      authors: ['Vadim Zeland'],
    };
    expect(rankEnglish(book1, [v2])).toEqual([]);
    // A recording in two series (Discworld #3, Witches #1): only the book's own series counts.
    const equal = entry('english/Terry Pratchett/Discworld/Vol 3 - Equal Rites', {
      metaAuthors: ['Terry Pratchett'],
      metaSeries: 'Witches',
      metaSequence: '1',
    });
    const mort = {
      title: 'Mort',
      seriesName: 'Discworld',
      seriesIndex: 1,
      authors: ['Terry Pratchett'],
    };
    expect(rankEnglish(mort, [equal])).toEqual([]);
  });

  it('names of one person agree; others do not', () => {
    expect(sameAuthor('Andrew D. Huberman Ph.D.', 'Andrew D. Huberman')).toBe(true);
    expect(sameAuthor('Daniel Z. Lieberman MD', 'Daniel Z. Lieberman')).toBe(true);
    expect(sameAuthor('Cixin Liu', 'Liu Cixin')).toBe(true);
    expect(sameAuthor('J. R. R. Tolkien', 'John Ronald Reuel Tolkien')).toBe(true);
    expect(sameAuthor('William Cure', 'Michael Cure')).toBe(false);
    expect(sameAuthor('Terry Pratchett', 'Rhianna Pratchett')).toBe(false);
  });

  it('reads printed volumes, not any number', () => {
    expect(extractEnglishVolume('Reality Transurfing 1: The Space Of Variations')).toBe(1);
    expect(extractEnglishVolume('Mistborn, Book 2')).toBe(2);
    expect(extractEnglishVolume('Transurfing in 78 Days: A Practical Course')).toBeNull();
    expect(extractEnglishVolume('11/22/63')).toBeNull();
  });

  it('only English gets the English rules', () => {
    expect(isEnglish('en')).toBe(true);
    expect(isEnglish('en-GB')).toBe(true);
    expect(isEnglish('ja')).toBe(false);
    expect(isEnglish(null)).toBe(false);
  });

  it('Japanese ranking is rankEntries itself', () => {
    const jp = [
      entry('japanese/_Unknown/スパイ教室/Vol 2 - スパイ教室02 《愛娘》のグレーテ', { volume: 2 }),
      entry('japanese/_Unknown/スパイ教室/Vol 1 - スパイ教室01 《花園》のリリィ', { volume: 1 }),
    ];
    const book = {
      title: 'スパイ教室02 《愛娘》のグレーテ',
      seriesName: 'スパイ教室',
      seriesIndex: 2,
      authors: ['竹町'],
    };
    expect(rankForLanguage('ja', book, jp)).toEqual(rankEntries(book, jp));
    expect(rankForLanguage(null, book, jp)).toEqual(rankEntries(book, jp));
  });

  it('reads authors, tags and abridged from metadata.json', () => {
    expect(
      absMatchFacts({
        authors: ['A B', { name: 'C D' }, ''],
        tags: ['Dramatized'],
        abridged: false,
      }),
    ).toEqual({ metaAuthors: ['A B', 'C D'], metaTags: ['Dramatized'], metaAbridged: false });
    expect(absMatchFacts(null)).toEqual({ metaAuthors: null, metaTags: null, metaAbridged: null });
  });
});

describe('migration 41', () => {
  it('adds the three columns to audio_folders and keeps every row', () => {
    const db = new BetterSqlite3(':memory:');
    migrate(db);
    const cols = (db.prepare('PRAGMA table_info(audio_folders)').all() as { name: string }[]).map(
      (c) => c.name,
    );
    expect(cols).toEqual(expect.arrayContaining(['meta_authors', 'meta_tags', 'meta_abridged']));
    expect(db.pragma('user_version', { simple: true })).toBeGreaterThanOrEqual(41);
    db.close();
  });
});

// ---------------------------------------------------------------- an English library, end to end

const envs: IndexerEnv[] = [];
const services: AudioScanService[] = [];
afterEach(async () => {
  while (services.length) await services.pop()!.stop();
  while (envs.length) await envs.pop()!.close();
});

describe('an English library with an audiobook folder and no subtitle folder', () => {
  it('stores the recordings facts and suggests only the same text by the same author', async () => {
    const root = makeTempDir('audiobooks-en');
    const meta = (o: object) => JSON.stringify(o);
    write(
      root,
      'english/James Clear/Atomic Habits： An Easy & Proven Way to Build Good Habits & Break Bad Ones/Atomic Habits.m4b',
      m4b(1000),
    );
    write(
      root,
      'english/James Clear/Atomic Habits： An Easy & Proven Way to Build Good Habits & Break Bad Ones/metadata.json',
      meta({
        title: 'Atomic Habits',
        subtitle: 'An Easy & Proven Way',
        authors: ['James Clear'],
        tags: [],
        abridged: false,
      }),
    );
    write(
      root,
      'english/Brandon Sanderson/The Mistborn Saga (GraphicAudio)/Vol 1 - The Final Empire/a.m4b',
      m4b(1000),
    );
    write(
      root,
      'english/Brandon Sanderson/The Mistborn Saga (GraphicAudio)/Vol 1 - The Final Empire/metadata.json',
      meta({
        title: 'The Final Empire',
        series: ['The Mistborn Saga #1'],
        authors: ['Brandon Sanderson'],
        tags: ['Dramatized', 'Multiple Narrators'],
        abridged: false,
      }),
    );
    write(
      root,
      'english/Brandon Sanderson/The Mistborn Saga/Vol 1 - The Final Empire/a.m4b',
      m4b(1000),
    );
    write(
      root,
      'english/Brandon Sanderson/The Mistborn Saga/Vol 1 - The Final Empire/metadata.json',
      meta({
        title: 'The Final Empire',
        series: ['The Mistborn Saga #1'],
        authors: ['Brandon Sanderson'],
        tags: [],
        abridged: false,
      }),
    );
    write(root, 'english/Terry Pratchett/Discworld/Vol 9 - Eric/a.m4b', m4b(1000));
    // `.mp4` files are audio too (the user's "Yes, all libraries"): Tufti the Priestess.
    const tufti = 'english/Vadim Zeland/Tufti the Priestess';
    write(
      root,
      `${tufti}/Tufti the Priestess by Vadim Zeland Audiobook 1 - Reality Transurfing.mp4`,
      m4b(3687.42),
    );
    write(
      root,
      `${tufti}/Tufti the Priestess by Vadim Zeland Audiobook 2 - Reality Transurfing.mp4`,
      m4b(3713.5),
    );
    write(
      root,
      `${tufti}/metadata.json`,
      meta({ title: 'Tufti the Priestess', authors: ['Vadim Zeland'] }),
    );

    const calibre = new CalibreRoot();
    const lib = calibre.library('english-library');
    await lib.addBook({
      title: 'Atomic Habits: An Easy & Proven Way to Build Good Habits & Break Bad Ones',
      authors: ['James Clear'],
    });
    await lib.addBook({
      title: 'The Final Empire',
      authors: ['Brandon Sanderson'],
      series: { name: 'The Mistborn Saga', index: 1 },
    });
    await lib.addBook({ title: 'Eric', authors: ['Eric Metaxas'] });
    await lib.addBook({
      title: 'Tufti the Priestess. Live Stroll Through A Movie',
      authors: ['Vadim Zeland'],
    });
    const audio: AudioOptions = { service: null };
    const e = makeIndexerEnv(calibre.dir, {}, {}, {}, { audio });
    envs.push(e);
    const service = new AudioScanService({
      db: e.db,
      config: { ...DEFAULT_AUDIO, dir: root },
      otherDirs: [{ name: 'DATA_DIR', dir: e.config.dataRoot }],
      log: (m) => e.logs.push(m),
      logError: (m) => e.logs.push(`ERROR ${m}`),
    });
    services.push(service);
    audio.service = service;
    await e.indexer.start({ timer: false });
    const libId = enableLibrary(e.db, 'english-library', 'en');
    await e.indexer.tick();
    updateLibrary(e.db, libId, { audioDir: 'english' });
    await service.start({ timer: false });
    await service.idle();

    const stored = listAudioFolders(e.db, libId);
    expect(stored).toHaveLength(5);
    const drama = stored.find((f) => f.relPath.includes('GraphicAudio'))!;
    expect(drama).toMatchObject({
      metaAuthors: ['Brandon Sanderson'],
      metaTags: ['Dramatized', 'Multiple Narrators'],
      metaAbridged: false,
    });
    expect(stored.find((f) => f.name === 'Vol 9 - Eric')).toMatchObject({
      metaAuthors: null,
      metaTags: null,
      metaAbridged: null,
    });

    // Their own language, never the library's: one that says none follows the user's setting.
    e.db.prepare(`UPDATE books SET languages = '["eng"]'`).run();
    const auth = { Authorization: `Bearer ${e.token()}` };
    const bookId = (title: string) =>
      (e.db.prepare('SELECT id FROM books WHERE title = ?').get(title) as { id: string }).id;
    const get = (title: string) =>
      request(e.app)
        .get(`/api/v1/books/${bookId(title)}/audio/candidates`)
        .set(auth);

    const habits = await get(
      'Atomic Habits: An Easy & Proven Way to Build Good Habits & Break Bad Ones',
    );
    expect(habits.status).toBe(200);
    expect(habits.body.libraryHasAudio).toBe(true);
    expect(habits.body.libraryHasSubtitles).toBe(true);
    expect(
      habits.body.audio.map((a: { relPath: string; tier: string }) => [a.relPath, a.tier]),
    ).toEqual([
      [
        'english/James Clear/Atomic Habits： An Easy & Proven Way to Build Good Habits & Break Bad Ones',
        'exact',
      ],
    ]);
    expect(habits.body.subtitles).toEqual([]);

    // The unabridged reading only, never the GraphicAudio dramatization.
    const empire = await get('The Final Empire');
    expect(empire.body.audio.map((a: { relPath: string }) => a.relPath)).toEqual([
      'english/Brandon Sanderson/The Mistborn Saga/Vol 1 - The Final Empire',
    ]);

    // A manga of the same title has no text to follow: nothing is suggested.
    const manga = e.db.prepare(`INSERT INTO tags (name) VALUES ('マンガ')`).run().lastInsertRowid;
    e.db
      .prepare('INSERT INTO book_tags (book_id, tag_id) VALUES (?, ?)')
      .run(bookId('The Final Empire'), manga);
    expect((await get('The Final Empire')).body.audio).toEqual([]);

    // Discworld's Eric (Terry Pratchett) is another book than Eric Metaxas' Eric.
    expect((await get('Eric')).body.audio).toEqual([]);

    // The `.mp4` folder: indexed with its durations, suggested, and served as audio/mp4.
    const tuftiFolder = stored.find((f) => f.relPath === tufti)!;
    expect(tuftiFolder).toMatchObject({ fileCount: 2, durationSeconds: 7400.92 });
    const tuftiBook = await get('Tufti the Priestess. Live Stroll Through A Movie');
    expect(tuftiBook.body.audio.map((a: { relPath: string }) => a.relPath)).toEqual([tufti]);
    const files = (await request(e.app).get(`/api/v1/audio/folders/${tuftiFolder.id}`).set(auth))
      .body.files;
    const served = await request(e.app).get(files[0].url);
    expect(served.status).toBe(200);
    expect(served.headers['content-type']).toBe('audio/mp4');

    // Nothing is linked by asking.
    expect((e.db.prepare('SELECT COUNT(*) AS n FROM audio_links').get() as { n: number }).n).toBe(
      0,
    );

    // A wrong tag hides no recording: the tag's language has a folder of its own (here an empty
    // one), but only the text or a mark rules out the very same title elsewhere.
    const mine = e.db
      .prepare('SELECT * FROM libraries WHERE audio_dir IS NOT NULL')
      .get() as Record<string, unknown>;
    const other = {
      ...mine,
      id: 'other-library',
      calibre_library_uuid: 'other-uuid',
      folder: 'other-library',
      audio_dir: 'other',
    };
    const columns = Object.keys(other);
    e.db.prepare(`UPDATE libraries SET language = 'ja' WHERE id = ?`).run(mine.id);
    e.db
      .prepare(`INSERT INTO libraries (${columns}) VALUES (${columns.map((c) => `@${c}`)})`)
      .run(other);
    const proves = e.db.prepare(
      `INSERT INTO char_counts (book_id, status, source_key, spec, characters, counted_at, text_language) VALUES (?, 'ok', '', '', 0, 0, ?)
         ON CONFLICT (book_id) DO UPDATE SET text_language = excluded.text_language`,
    );
    const title = 'Atomic Habits: An Easy & Proven Way to Build Good Habits & Break Bad Ones';
    proves.run(bookId(title), '');
    expect((await get(title)).body.audio).toHaveLength(1);
    proves.run(bookId(title), 'en');
    expect((await get(title)).body.audio).toEqual([]);
  });
});

describe('.mp4 files with a video track', () => {
  it('a merge keeps only the audio (the video is not a cover)', () => {
    const probe = {
      duration: 3687.42,
      streams: [
        {
          index: 0,
          codecType: 'video',
          codecName: 'h264',
          sampleRate: null,
          channels: null,
          profile: null,
          attachedPic: false,
          duration: 3687.42,
        },
        {
          index: 1,
          codecType: 'audio',
          codecName: 'aac',
          sampleRate: 44100,
          channels: 2,
          profile: 'LC',
          attachedPic: false,
          duration: 3687.42,
        },
      ],
      tags: {},
      chapters: [],
    };
    for (const mode of ['copy', 'reencode'] as const) {
      const args = ffmpegArgs({
        mode,
        inputs: ['a.mp4', 'b.mp4'],
        listFile: 'l.txt',
        metaFile: 'm.txt',
        output: 'o.m4b',
        probes: [probe, probe],
        bitrate: '64k',
      });
      const maps = args.filter((_, i) => args[i - 1] === '-map');
      expect(
        maps.some((m) => /:0$/.test(m)),
        mode,
      ).toBe(false);
      expect(args.join(' '), mode).not.toContain('-c:v');
    }
  });
});
