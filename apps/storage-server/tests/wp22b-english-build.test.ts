/**
 * WP22b: the English audiobook library built, switched and kept, through the same code as the
 * Japanese one (stage 6, the switch, stage 7 and the linking sidecar), with the Japanese library
 * provably untouched.
 *
 * - the plan and metadata.json for English (its folders, tags, Abridged flag, genres, series in
 *   order, Audible US/UK ids);
 * - the sidecar's writer per library: the Japanese set is exactly its old constants, the English
 *   one its own folders, and neither library's writer ever reaches the other's paths;
 * - the whole English build -> switch -> undo -> switch -> delete english-old through the real
 *   sidecar over HTTP and the reader's real scanner, with tree proofs, while the Japanese tree,
 *   its stage rows and its switch row stay exactly as they were;
 * - cleanup.db 54 keeps every Japanese row;
 * - an English daily run (Preview, then On) through the real sidecar, after the Japanese run.
 */
import { startFakeProc } from './helpers/fake-proc';
import { createHash } from 'crypto';
import fs from 'fs';
import http from 'http';
import type { AddressInfo } from 'net';
import path from 'path';
import request from 'supertest';
import Database from 'better-sqlite3';
import { afterEach, describe, expect, it } from 'vitest';
import {
  ARRIVAL_ROOTS,
  BUILD_ROOTS,
  LIBRARY_FOLDERS,
  LIBRARY_ROOT,
  LinkWriter,
  OLD_ROOT,
  READER_ROOTS,
  RENAME_PAIRS,
  WriteRefused,
} from '../../cleanup-link/src/writer';
import { LinkWorker, VERSION as SIDECAR_VERSION } from '../../cleanup-link/src/worker';
import { isHeld } from '../src/audio/audio-hold';
import { getLink, resolveLink, saveLink } from '../src/audio/audio-links';
import { AudioScanService } from '../src/audio/scan-service';
import { updateLibrary } from '../src/calibre/libraries';
import { DEFAULT_AUDIO } from '../src/config';
import { listUsers } from '../src/db/users';
import { createApplyToken } from '../src/cleanup/apply-tokens';
import { updateSettings } from '../src/cleanup/settings';
import { DiskLock } from '../src/cleanup/disk-lock';
import { DEFAULT_AI_SETTINGS } from '../src/ai/settings';
import { CLEANUP_MIGRATIONS, openCleanupDatabase } from '../src/cleanup/cleanup-db';
import { AudioCleanupService } from '../src/cleanup/audio/audio-cleanup-service';
import {
  getAudioStage,
  setAudioStageMode,
  pauseAudioStage,
  updateAudioStage,
} from '../src/cleanup/audio/audio-stages';
import { ENGLISH_AUDIO, JAPANESE_AUDIO, stageRow } from '../src/cleanup/audio/library';
import { absMetadata, asinOf, bookValues } from '../src/cleanup/audio/build-metadata';
import { loadPlanInputs, stageIds } from '../src/cleanup/audio/build-inputs';
import { planBuild } from '../src/cleanup/audio/build-plan';
import { afterRenames } from '../src/cleanup/audio/switch-remap';
import { switchReader } from '../src/cleanup/audio/switch-reader';
import { librarySwitched } from '../src/cleanup/audio/switch-state';
import { AudioStage7 } from '../src/cleanup/audio/stage7-arrivals';
import { decideUnit } from '../src/cleanup/audio/meta-decide';
import type { MetaEvidence, RecordBrief } from '../src/cleanup/audio/meta-evidence';
import { ENGLISH_META } from '../src/cleanup/audio/stage5-meta';
import { makeCleanupEnv, type CleanupEnv } from './helpers/cleanup-env';
import { makeTempDir } from './helpers/spawn-server';
import { EN_IDS, seedBuild, type BuildSeed } from './helpers/build-seed';

const sha = (b: Buffer) => createHash('sha256').update(b).digest('hex');
const audio = (n: number, size = 4000) => Buffer.alloc(size, n);

/** Every entry under a folder: kind, size, mtime, inode, content hash; and its link count. */
function treeProof(dir: string): Map<string, { line: string; nlink: number; ino: string }> {
  const out = new Map<string, { line: string; nlink: number; ino: string }>();
  if (!fs.existsSync(dir)) return out;
  const walk = (d: string) => {
    for (const name of fs.readdirSync(d).sort()) {
      const p = path.join(d, name);
      const st = fs.lstatSync(p, { bigint: true });
      const rel = path.relative(dir, p).split(path.sep).join('/');
      if (st.isDirectory()) {
        out.set(rel, { line: `D ${st.mtimeMs} ${st.ino}`, nlink: 0, ino: String(st.ino) });
        walk(p);
      } else {
        out.set(rel, {
          line: `F ${st.size} ${st.mtimeMs} ${st.dev}:${st.ino} ${sha(fs.readFileSync(p))}`,
          nlink: Number(st.nlink),
          ino: String(st.ino),
        });
      }
    }
  };
  walk(dir);
  return out;
}

/** Contents only (the switch's renames change the parent folders' mtimes, not the files). */
const contents = (m: Map<string, { line: string }>) =>
  new Map([...m].filter(([, v]) => v.line.startsWith('F ')).map(([k, v]) => [k, v.line]));

// ---------------------------------------------------------------------------------------------
// the scenarios

const EN = {
  title: 'Maskerade',
  authors: ['Terry Pratchett'],
  narrators: ['Nigel Planer'],
  series: [
    { name: 'Discworld', position: 18, label: '18' },
    { name: 'Discworld: Witches', position: 5, label: '5' },
  ],
  drama: false,
  multi_narr: false,
  abridged: false,
  genres: ['Science Fiction & Fantasy', 'Fantasy'],
  publisher: 'Isis',
  year: 1995,
  language: 'en',
  store_id: 'audible-us:B09LZ3B576',
  description: 'The Opera House.',
};

/** The English library: a reading in parts, a dramatization, an abridged book, library-only files. */
function englishScenario(): BuildSeed {
  return {
    files: [
      { root: 'torrents', rel: 'Discworld/18 - Masquerade/dw18_01.mp3', bytes: audio(31) },
      { root: 'torrents', rel: 'Discworld/18 - Masquerade/dw18_02.mp3', bytes: audio(32) },
      { root: 'torrents', rel: 'Discworld/18 - Masquerade/booklet.pdf', bytes: 'pdf' },
      { root: 'torrents', rel: 'Mistborn GA/MISTBORN0101.mp3', bytes: audio(33) },
      { root: 'torrents', rel: 'Stephen King/1974 - Carrie.m4b', bytes: audio(34) },
      { root: 'torrents', rel: 'Stephen King/1974 - Carrie.epub', bytes: 'epub' },
      { root: 'library', rel: 'Terry Pratchett/Maskerade/dw18_01.mp3', bytes: audio(31) },
      { root: 'library', rel: 'Terry Pratchett/Maskerade/dw18_02.mp3', bytes: audio(32) },
      { root: 'library', rel: 'Terry Pratchett/Maskerade/booklet.pdf', bytes: 'pdf' },
      { root: 'library', rel: 'Terry Pratchett/Maskerade/metadata.json', bytes: '{}' },
      { root: 'library', rel: 'Terry Pratchett/Maskerade/cover.jpg', bytes: 'jpg' },
      { root: 'library', rel: 'Stephen King/Carrie/Carrie.m4b', bytes: audio(34) },
      { root: 'library', rel: 'Stephen King/Carrie/1974 - Carrie.epub', bytes: 'epub' },
      { root: 'library', rel: 'Lieberman/The Molecule of More/Molecule.mp3', bytes: audio(35) },
      { root: 'library', rel: 'Lieberman/The Molecule of More/notes.txt', bytes: 'notes' },
    ],
    books: [
      {
        rel: 'Discworld/18 - Masquerade',
        kind: 'folder',
        files: ['Discworld/18 - Masquerade/dw18_01.mp3', 'Discworld/18 - Masquerade/dw18_02.mp3'],
      },
      {
        rel: 'Mistborn GA/MISTBORN0101.mp3',
        kind: 'file',
        files: ['Mistborn GA/MISTBORN0101.mp3'],
      },
      {
        rel: 'Stephen King/1974 - Carrie.m4b',
        kind: 'file',
        files: ['Stephen King/1974 - Carrie.m4b'],
      },
    ],
    copies: [
      {
        key: 'en:torrents:Discworld/18 - Masquerade',
        bookKey: 'en:torrents:Discworld/18 - Masquerade',
        kind: 'parts',
        files: [
          'torrents:Discworld/18 - Masquerade/dw18_01.mp3',
          'torrents:Discworld/18 - Masquerade/dw18_02.mp3',
        ],
      },
      {
        key: 'en:torrents:Mistborn GA/MISTBORN0101.mp3',
        bookKey: 'en:torrents:Mistborn GA/MISTBORN0101.mp3',
        kind: 'file',
        files: ['torrents:Mistborn GA/MISTBORN0101.mp3'],
      },
      {
        key: 'en:torrents:Stephen King/1974 - Carrie.m4b',
        bookKey: 'en:torrents:Stephen King/1974 - Carrie.m4b',
        kind: 'file',
        files: ['torrents:Stephen King/1974 - Carrie.m4b'],
      },
      {
        key: 'en:library:Lieberman/The Molecule of More',
        bookKey: 'en:library:Lieberman/The Molecule of More',
        kind: 'library_only',
        files: ['library:Lieberman/The Molecule of More/Molecule.mp3'],
      },
    ],
    units: [
      {
        key: 'u:mask',
        kind: 'no_record',
        name: 'Maskerade',
        copies: ['en:torrents:Discworld/18 - Masquerade'],
        values: EN,
      },
      {
        key: 'u:mist',
        kind: 'no_record',
        name: 'The Final Empire',
        copies: ['en:torrents:Mistborn GA/MISTBORN0101.mp3'],
        values: {
          ...EN,
          title: 'The Final Empire',
          authors: ['Brandon Sanderson'],
          narrators: ['Cast A', 'Cast B'],
          series: [
            { name: 'The Mistborn Saga (GraphicAudio)', position: 1, label: '1' },
            { name: 'The Mistborn Saga', position: null, label: null },
          ],
          drama: true,
          multi_narr: true,
          store_id: null,
          // Rules 5: a record stage 4 did not confirm (a flagged guess) lends no ASIN either.
          '?record': 'audible-us:B0PODCAST1',
          genres: [],
        },
      },
      {
        key: 'u:carrie',
        kind: 'record',
        name: 'Carrie',
        copies: ['en:torrents:Stephen King/1974 - Carrie.m4b'],
        values: {
          ...EN,
          title: 'Carrie',
          authors: ['Stephen King'],
          narrators: ['Sissy Spacek'],
          series: [],
          abridged: true,
          store_id: 'audible-uk:B004FTW0B4',
        },
      },
      {
        key: 'u:mol',
        kind: 'record',
        name: 'The Molecule of More',
        copies: ['en:library:Lieberman/The Molecule of More'],
        values: {
          ...EN,
          title: 'The Molecule of More',
          authors: ['Daniel Z. Lieberman'],
          narrators: ['George Newbern'],
          series: [],
          store_id: 'audible-us:B07HRYH8QZ',
        },
      },
    ],
    libraryCopies: {
      'Terry Pratchett/Maskerade/dw18_01.mp3': ['Discworld/18 - Masquerade/dw18_01.mp3'],
      'Terry Pratchett/Maskerade/dw18_02.mp3': ['Discworld/18 - Masquerade/dw18_02.mp3'],
      'Stephen King/Carrie/Carrie.m4b': ['Stephen King/1974 - Carrie.m4b'],
    },
    libraryOnly: ['Lieberman/The Molecule of More/Molecule.mp3'],
  };
}

/** A small Japanese library beside it (never touched by the English work). */
function japaneseScenario(): BuildSeed {
  const v = {
    title: '本',
    authors: ['作者'],
    narrators: ['読み手'],
    series: [],
    drama: false,
    multi_narr: false,
    language: 'ja',
  };
  return {
    files: [
      { root: 'torrents', rel: 'TMW/本.m4b', bytes: audio(1) },
      { root: 'library', rel: '作者/本/本.m4b', bytes: audio(1) },
    ],
    books: [{ rel: 'TMW/本.m4b', kind: 'file', files: ['TMW/本.m4b'] }],
    copies: [
      {
        key: 'torrents:TMW/本.m4b',
        bookKey: 'torrents:TMW/本.m4b',
        kind: 'file',
        files: ['torrents:TMW/本.m4b'],
      },
    ],
    units: [
      { key: 'u:ja', kind: 'record', name: '本', copies: ['torrents:TMW/本.m4b'], values: v },
    ],
    libraryCopies: { '作者/本/本.m4b': ['TMW/本.m4b'] },
  };
}

// ---------------------------------------------------------------------------------------------
describe('the plan and metadata.json for the English library', () => {
  it('English tags, the Abridged flag, genres, several series in order, Audible US and UK ids', () => {
    const m = absMetadata(bookValues(EN, 'x'), ENGLISH_AUDIO.tags);
    expect(m).toMatchObject({
      tags: [],
      title: 'Maskerade',
      series: ['Discworld #18', 'Discworld: Witches #5'],
      genres: ['Science Fiction & Fantasy', 'Fantasy'],
      asin: 'B09LZ3B576',
      language: 'en',
      abridged: false,
    });
    const drama = absMetadata(
      bookValues({ ...EN, drama: true, multi_narr: true, abridged: true }, 'x'),
      ENGLISH_AUDIO.tags,
    );
    expect(drama.tags).toEqual(['Dramatized', 'Multiple Narrators']);
    expect(drama.abridged).toBe(true);
    expect(asinOf('audible-uk:B004FTW0B4')).toBe('B004FTW0B4');
    expect(asinOf('audible:B000000001')).toBe('B000000001');
    expect(asinOf('audiobookjp:123')).toBeNull();
    // A Japanese book's bytes are exactly as before: no abridged value, Japanese tags.
    const ja = absMetadata(bookValues({ title: 't', drama: true, multi_narr: true }, 't'));
    expect(ja.tags).toEqual(['ドラマCD', '複数ナレーター']);
    expect(ja.abridged).toBe(false);
  });

  it('builds into english-new with the English layout; the Japanese plan is as before', async () => {
    const dir = makeTempDir('wp22b-plan');
    const db = openCleanupDatabase(path.join(dir, 'cleanup.db'));
    try {
      seedBuild(db, dir, japaneseScenario());
      seedBuild(db, dir, englishScenario(), ENGLISH_AUDIO);
      const en = stageIds(db, ENGLISH_AUDIO).ids!;
      expect(en.s1).toBe(EN_IDS.s1);
      const plan = planBuild(
        await loadPlanInputs(db, en, {
          readerWritten: [],
          libraryFolder: 'english',
          lib: ENGLISH_AUDIO,
        }),
      );
      const folders = plan.books.map((b) => `${b.state}:${b.folder}`).sort();
      expect(folders).toEqual([
        'build:english-new/Brandon Sanderson/The Mistborn Saga (GraphicAudio)/Vol 1 - The Final Empire',
        'build:english-new/Stephen King/Carrie',
        'build:english-new/Terry Pratchett/Discworld/Vol 18 - Maskerade',
        'pending:english-new/Daniel Z. Lieberman/The Molecule of More',
      ]);
      const mist = plan.books.find((b) => b.title === 'The Final Empire')!;
      expect(JSON.parse(mist.metadata.toString('utf8'))).toMatchObject({
        tags: ['Dramatized', 'Multiple Narrators'],
        series: ['The Mistborn Saga (GraphicAudio) #1', 'The Mistborn Saga'],
        asin: null,
      });
      const carrie = plan.books.find((b) => b.title === 'Carrie')!;
      expect(JSON.parse(carrie.metadata.toString('utf8'))).toMatchObject({
        abridged: true,
        asin: 'B004FTW0B4',
      });
      const mask = plan.books.find((b) => b.title === 'Maskerade')!;
      expect(mask.pdfs.map((p) => p.dst)).toEqual([
        'english-new/Terry Pratchett/Discworld/Vol 18 - Maskerade/booklet.pdf',
      ]);
      expect(plan.counts.moves).toMatchObject({
        moved: 3,
        library_only_pending: 1,
        unaccounted: 0,
      });
      expect(plan.moves.every((m) => m.oldPath.startsWith('english/'))).toBe(true);
      // The Japanese plan from the same database: its own folders, its own files only.
      const ja = planBuild(
        await loadPlanInputs(db, stageIds(db).ids!, {
          readerWritten: [],
          libraryFolder: 'japanese',
        }),
      );
      expect(ja.books.map((b) => b.folder)).toEqual(['japanese-new/作者/本']);
      expect(ja.moves.map((m) => m.oldPath)).toEqual(['japanese/作者/本/本.m4b']);
    } finally {
      db.close();
    }
  });
});

// ---------------------------------------------------------------------------------------------
describe('the linking sidecar per library (writer.ts 1.5.0, now 1.6.0)', () => {
  it('the Japanese folder set is exactly the constants; the English one its own', () => {
    // 1.8.0: the cleanup quarantine's trim (quarantine-trim.md).
    // 1.10.0: Use the new copy (swap a book's files).
    expect(SIDECAR_VERSION).toBe('1.10.0');
    expect(LIBRARY_FOLDERS.japanese).toEqual({
      torrents: 'japanese',
      build: BUILD_ROOTS,
      pairs: RENAME_PAIRS,
      old: OLD_ROOT,
      arrival: ARRIVAL_ROOTS,
      library: LIBRARY_ROOT,
      reader: READER_ROOTS,
      inventory: true,
    });
    expect(BUILD_ROOTS).toEqual(['japanese-new', 'japanese-generated-new']);
    expect(RENAME_PAIRS).toHaveLength(6);
    expect(LIBRARY_FOLDERS.english).toEqual({
      torrents: 'english',
      build: ['english-new'],
      pairs: [
        ['english', 'english-old'],
        ['english-new', 'english'],
        ['english', 'english-new'],
        ['english-old', 'english'],
      ],
      old: 'english-old',
      arrival: ['english'],
      library: 'english',
      reader: { 'english-generated': 'AI', 'english-merged': '_merged' },
      inventory: false,
    });
  });

  it("never reaches the other library's folders", async () => {
    const dir = makeTempDir('wp22b-writer');
    const data = path.join(dir, 'data');
    const put = (rel: string, b: Buffer | string) => {
      const p = path.join(data, ...rel.split('/'));
      fs.mkdirSync(path.dirname(p), { recursive: true });
      fs.writeFileSync(p, b);
    };
    put('torrents/audiobooks/english/A/a.mp3', audio(1));
    put('torrents/audiobooks/japanese/J/j.m4b', audio(2));
    put('media/audiobooks/english/A/a.mp3', audio(1));
    put('media/audiobooks/japanese/J/j.m4b', audio(2));
    fs.mkdirSync(path.join(data, 'media/audiobooks/english-new'), { recursive: true });
    fs.mkdirSync(path.join(data, 'media/audiobooks/japanese-new'), { recursive: true });
    const en = new LinkWriter({ dataDir: data, library: 'english' });
    const ja = new LinkWriter({ dataDir: data });
    expect(en.torrents).toBe(path.join(data, 'torrents', 'audiobooks', 'english'));
    expect(ja.torrents).toBe(path.join(data, 'torrents', 'audiobooks', 'japanese'));
    // Folders: each in its own build folder only.
    await en.makeFolder('english-new/A');
    await expect(en.makeFolder('japanese-new/A')).rejects.toBeInstanceOf(WriteRefused);
    await expect(ja.makeFolder('english-new/B')).rejects.toBeInstanceOf(WriteRefused);
    expect(() => new LinkWriter({ dataDir: data, library: 'klingon' as never })).toThrow(
      WriteRefused,
    );
    // Links: an English link comes from the English torrents (its sources are relative to them).
    const st = fs.lstatSync(path.join(data, 'torrents/audiobooks/english/A/a.mp3'), {
      bigint: true,
    });
    const src = {
      rel: 'A/a.mp3',
      raw: null,
      size: Number(st.size),
      mtimeMs: Math.floor(Number(st.mtimeMs)),
      dev: Number(st.dev),
      ino: Number(st.ino),
    };
    await en.linkFile(src, 'english-new/A/a.mp3');
    expect(fs.lstatSync(path.join(data, 'media/audiobooks/english-new/A/a.mp3')).ino).toBe(
      fs.lstatSync(path.join(data, 'torrents/audiobooks/english/A/a.mp3')).ino,
    );
    await expect(ja.linkFile(src, 'japanese-new/A/a.mp3')).rejects.toThrow();
    // Renames: only the library's own pairs.
    const ino = (rel: string) =>
      Number(fs.lstatSync(path.join(data, 'media/audiobooks', rel), { bigint: true }).ino);
    await expect(en.renameRoot('japanese', 'japanese-old', ino('japanese'))).rejects.toBeInstanceOf(
      WriteRefused,
    );
    await expect(ja.renameRoot('english', 'english-old', ino('english'))).rejects.toBeInstanceOf(
      WriteRefused,
    );
    const inoEnglish = ino('english');
    await en.renameRoot('english', 'english-old', inoEnglish);
    expect(ino('english-old')).toBe(inoEnglish);
    // The Japanese folders are untouched by all of it.
    expect(fs.existsSync(path.join(data, 'media/audiobooks/japanese/J/j.m4b'))).toBe(true);
    // The inventory is the Japanese library's only; the English deletion only in english-old.
    await expect(
      en.copyInventory('needs_review.csv', { size: 1, mtimeMs: 0, dev: 0, ino: 0 }),
    ).rejects.toBeInstanceOf(WriteRefused);
    await expect(
      en.deleteOld({
        rel: 'japanese-old/x',
        raw: null,
        isDir: false,
        size: 0,
        mtimeMs: 0,
        dev: 0,
        ino: 0,
      }),
    ).rejects.toBeInstanceOf(WriteRefused);
  });

  it('a batch of an unknown library is refused before anything is touched', async () => {
    const dir = makeTempDir('wp22b-worker');
    const w = new LinkWorker(
      {
        serverUrl: 'http://x',
        token: 't',
        dataDir: path.join(dir, 'data'),
        dirMode: 0o777,
        fileMode: 0o666,
        serverTimeoutSeconds: 3600,
      },
      () => undefined,
    );
    const r = await w.process({
      id: 1,
      library: 'klingon',
      kind: 'build',
      leaseSeconds: 3600,
      ops: [{ id: 7, kind: 'folder', dst: 'klingon-new/x' }],
    } as never);
    expect(r).toEqual([{ id: 7, ok: false, error: 'No such audiobook library: klingon' }]);
    expect(fs.existsSync(path.join(dir, 'data', 'media'))).toBe(false);
  });
});

// ---------------------------------------------------------------------------------------------
describe('cleanup.db 54', () => {
  it('keeps every Japanese row and adds the English rows', () => {
    const dir = makeTempDir('wp22b-mig');
    const file = path.join(dir, 'cleanup.db');
    const db = new Database(file);
    // Up to 53 (main's last), then a Japanese switch row, covers row, run, archive, review and ledger book.
    db.pragma('foreign_keys = ON');
    for (const m of CLEANUP_MIGRATIONS.filter((x) => x.version <= 53)) {
      db.exec(m.sql);
      db.pragma(`user_version = ${m.version}`);
    }
    db.prepare(`UPDATE audio_switch SET state = 'deleted', progress_json = '{"runId":"r"}'`).run();
    db.prepare(`UPDATE audio_covers_state SET state = 'done'`).run();
    db.prepare(
      `INSERT INTO audio_arrival_runs (trigger, mode, state, phase, started_at, progress_json) VALUES ('now', 'on', 'done', 'report', 1, '{}')`,
    ).run();
    db.prepare(
      `INSERT INTO audio_archives (rel, size, mtime_ms, dev, ino, state, updated_at) VALUES ('a.zip', 1, 1, 1, 1, 'listed', 1)`,
    ).run();
    db.prepare(
      `INSERT INTO audio_archive_entries (archive_id, seq, name, kind, size) VALUES (1, 0, 'x.mp3', 'file', 1)`,
    ).run();
    db.prepare(
      `INSERT INTO audio_arrival_reviews (review_key, kind, title, detail_json, first_run_id, last_run_id) VALUES ('archive:1', 'archive', 't', '{}', 1, 1)`,
    ).run();
    db.prepare(
      `INSERT INTO audio_library_books (folder, base_folder, area, origin_ref, files_json, metadata, decided, updated_at) VALUES ('japanese/a', 'japanese/a', 'main', 'b:1', '[]', x'7b7d', x'7b7d', 1)`,
    ).run();
    db.prepare(
      `INSERT INTO audio_switch_files (run_id, kind, lib_rel, size, state) VALUES ('r', 'pdf', 'a.pdf', 1, 'same')`,
    ).run();
    const dump = (t: string) => db.prepare(`SELECT * FROM ${t} ORDER BY rowid`).all();
    const before = Object.fromEntries(
      [
        'audio_switch',
        'audio_covers_state',
        'audio_arrival_runs',
        'audio_archives',
        'audio_archive_entries',
        'audio_arrival_reviews',
        'audio_library_books',
        'audio_switch_files',
        'audio_stages',
      ].map((t) => [t, dump(t)]),
    );
    db.close();
    const after = openCleanupDatabase(file);
    try {
      // Every migration after 53 ran (54 is WP22b's; main's later ones follow it).
      expect(after.pragma('user_version', { simple: true })).toBe(
        Math.max(...CLEANUP_MIGRATIONS.map((m) => m.version)),
      );
      expect(after.pragma('foreign_key_check')).toEqual([]);
      const strip = (rows: unknown[], ...cols: string[]) =>
        (rows as Record<string, unknown>[]).map((r) => {
          const o = { ...r };
          for (const c of cols) delete o[c];
          return o;
        });
      expect(dump2(after, 'audio_switch').filter((r) => r.id === 1)).toEqual(before.audio_switch);
      expect(dump2(after, 'audio_switch').find((r) => r.id === 2)).toMatchObject({ state: 'none' });
      expect(dump2(after, 'audio_covers_state').filter((r) => r.id === 1)).toEqual(
        before.audio_covers_state,
      );
      for (const t of [
        'audio_arrival_runs',
        'audio_archives',
        'audio_arrival_reviews',
        'audio_library_books',
      ]) {
        const rows = dump2(after, t);
        expect(
          rows.every((r) => r.library === 'japanese'),
          t,
        ).toBe(true);
        expect(strip(rows, 'library'), t).toEqual(before[t]);
      }
      expect(dump2(after, 'audio_archive_entries')).toEqual(before.audio_archive_entries);
      expect(dump2(after, 'audio_switch_files')).toEqual(before.audio_switch_files);
      expect(dump2(after, 'audio_stages')).toEqual(before.audio_stages);
      expect(
        after
          .prepare(
            `SELECT stage FROM audio_library_stages WHERE library = 'english' ORDER BY stage`,
          )
          .all()
          .map((r) => (r as { stage: number }).stage),
        // English part H2 (cleanup.db 72) adds stage 8.
      ).toEqual([1, 2, 3, 4, 5, 6, 7, 8]);
      // The same archive path in both libraries is two rows now.
      after
        .prepare(
          `INSERT INTO audio_archives (library, rel, size, mtime_ms, dev, ino, state, updated_at) VALUES ('english', 'a.zip', 1, 1, 1, 1, 'new', 1)`,
        )
        .run();
    } finally {
      after.close();
    }
  });
});

function dump2(db: Database.Database, t: string): Record<string, unknown>[] {
  return db.prepare(`SELECT * FROM ${t} ORDER BY rowid`).all() as Record<string, unknown>[];
}

// ---------------------------------------------------------------------------------------------
describe('the English build and switch through the sidecar and the reader', () => {
  let close: (() => Promise<void>) | null = null;
  afterEach(async () => {
    await close?.();
    close = null;
  });

  async function setup() {
    // disk1's /proc, moving (the deletion waits for its commits: disk1-paced-deletes.md).
    const proc = startFakeProc();
    process.env.ZFS_PROC_DIR = proc.dir;
    const dir = makeTempDir('wp22b-switch');
    const data = path.join(dir, 'data');
    const media = path.join(data, 'media', 'audiobooks');
    const roots = (folder: string) => ({
      torrents: path.join(data, 'torrents', 'audiobooks', folder),
      library: path.join(media, folder),
      media,
    });
    const common = {
      readerWrittenFiles: () => [],
      readerState: () => 'reader',
      readLabels: () => ({ text: JSON.stringify({ books: [] }), error: null }),
    };
    const { env, setup: indexSetup } = await makeCleanupEnv({
      audio: { roots: roots('japanese'), ...common },
      english: { roots: roots('english'), ...common },
    });
    await indexSetup();
    const ja = seedBuild(env.cleanupDb, dir, japaneseScenario());
    const en = seedBuild(env.cleanupDb, dir, englishScenario(), ENGLISH_AUDIO);
    updateSettings(env.cleanupDb, {
      audiobooks: {
        buildBatchOps: 5,
        buildPreflightOps: 10,
        buildRehashSample: 3,
        deleteBatchOps: 4,
      },
    });
    const server = http.createServer(env.app);
    await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
    const port = (server.address() as AddressInfo).port;
    const token = createApplyToken(env.cleanupDb, 'link sidecar', Date.now(), 'link').token;
    const worker = new LinkWorker(
      {
        serverUrl: `http://127.0.0.1:${port}`,
        token,
        dataDir: data,
        dirMode: 0o777,
        fileMode: 0o666,
        serverTimeoutSeconds: 3600,
      },
      () => undefined,
    );
    let absLibs: { name: string | null; folders: string[] }[] | null = [];
    (env.english as unknown as { absLibraries: () => Promise<unknown> }).absLibraries = async () =>
      absLibs;
    // The reader: one library whose audio folder is english (no Japanese links in this test).
    updateLibrary(env.db, env.libraryId(), { audioDir: 'english' });
    const scan = new AudioScanService({
      db: env.db,
      config: { ...DEFAULT_AUDIO, dir: media },
      otherDirs: [],
    });
    await scan.start({ timer: false });
    await scan.idle();
    env.english!.attachReader(
      switchReader({ db: env.db, scan, resumeMerges: () => undefined, dbDir: env.dbDir }),
    );
    close = async () => {
      await scan.stop();
      await new Promise<void>((r) => server.close(() => r()));
      await env.close();
      proc.stop();
    };
    const user = { Authorization: `Bearer ${env.userToken()}` };
    return { env, ja, en, media, worker, user, setAbs: (l: typeof absLibs) => (absLibs = l) };
  }

  async function build(env: CleanupEnv, w: LinkWorker, user: Record<string, string>) {
    const s6 = env.english!.stage6!;
    for (const mode of ['analyse', 'on'] as const) {
      await request(env.app)
        .put('/api/v1/cleanup/audio/stages/6?library=english')
        .set(user)
        .send({ mode })
        .expect(200);
      const want = mode === 'analyse' ? 'planned' : 'done';
      for (let i = 0; i < 800 && s6.progress()?.phase !== want; i++) {
        await s6.step(() => false, mode, {});
        await w.cycle().catch(() => undefined);
      }
      expect(s6.progress()?.phase).toBe(want);
    }
    expect(s6.progress()!.check!.passed, JSON.stringify(s6.progress()!.check)).toBe(true);
  }

  async function drive(env: CleanupEnv, w: LinkWorker, until: () => boolean, max = 1500) {
    const sw = env.english!.switcher!;
    for (let i = 0; i < max && !until(); i++) {
      if (sw.isRunning() && !sw.pause()) await sw.step(() => false);
      await w.cycle().catch(() => undefined);
      if (sw.pause()) break;
    }
    expect(sw.pause(), JSON.stringify(sw.pause())).toBeNull();
    expect(until()).toBe(true);
  }

  const start = (env: CleanupEnv, user: Record<string, string>, action: string) =>
    request(env.app)
      .post('/api/v1/cleanup/audio/switch/start?library=english')
      .set(user)
      .send({ action });

  it('builds english-new, switches, undoes, switches again and deletes english-old; Japanese untouched', async () => {
    const { env, ja, en, media, worker, user, setAbs } = await setup();
    const sw = env.english!.switcher!;
    const uid = listUsers(env.db)[0].id;
    const japanese0 = treeProof(path.join(path.dirname(ja.torrents), '..', '..'));
    const jaRows = () => ({
      stages: env.cleanupDb.prepare('SELECT * FROM audio_stages ORDER BY stage').all(),
      switch: env.cleanupDb.prepare('SELECT * FROM audio_switch WHERE id = 1').get(),
      covers: env.cleanupDb.prepare('SELECT * FROM audio_covers_state WHERE id = 1').get(),
      values: env.cleanupDb.prepare(`SELECT * FROM ai_values WHERE stage = 'audio5'`).all(),
    });
    const ja0 = jaRows();
    // A reader link into the English library (Maskerade's first part).
    saveLink(env.db, uid, {
      bookId: 'mask',
      state: 'linked',
      folderRelPath: 'english/Terry Pratchett/Maskerade',
      fileName: 'dw18_01.mp3',
      subtitleState: null,
      subtitleRelPath: null,
      source: 'library',
      confirmedAt: 4242,
    });

    // The build (stage 6 for English).
    await build(env, worker, user);
    expect(fs.existsSync(path.join(media, 'english-new'))).toBe(true);
    expect(fs.existsSync(path.join(media, 'japanese-new'))).toBe(false);
    const meta = JSON.parse(
      fs.readFileSync(
        path.join(media, 'english-new/Terry Pratchett/Discworld/Vol 18 - Maskerade/metadata.json'),
        'utf8',
      ),
    ) as Record<string, unknown>;
    expect(meta).toMatchObject({
      title: 'Maskerade',
      series: ['Discworld #18', 'Discworld: Witches #5'],
    });
    expect(
      fs.lstatSync(
        path.join(media, 'english-new/Terry Pratchett/Discworld/Vol 18 - Maskerade/dw18_01.mp3'),
      ).ino,
    ).toBe(fs.lstatSync(path.join(en.torrents, 'Discworld/18 - Masquerade/dw18_01.mp3')).ino);
    const torrents0 = treeProof(en.torrents);
    const library0 = treeProof(en.library);
    const ino = (rel: string) => String(fs.lstatSync(path.join(media, rel), { bigint: true }).ino);
    const inoEnglish = ino('english');
    const inoNew = ino('english-new');

    // Refused while Audiobookshelf has a library on the English folders.
    setAbs([{ name: 'English Audiobooks', folders: ['/audiobooks/english'] }]);
    let r = await start(env, user, 'switch');
    expect(r.status).toBe(409);
    expect(r.body.error.message).toMatch(/English Audiobooks.*delete that library/);
    // The Japanese library's ABS library is not one of the English switch's folders.
    setAbs([{ name: 'Japanese Audiobooks', folders: ['/audiobooks/japanese'] }]);

    // 1. The switch.
    r = await start(env, user, 'switch');
    expect(r.status, JSON.stringify(r.body)).toBe(200);
    expect(isHeld(env.db, 'switch')).toBe(true);
    const phases: string[] = [];
    await drive(env, worker, () => {
      const ph = sw.progress()?.phase ?? '';
      if (!phases.includes(ph)) phases.push(ph);
      return sw.state() === 'switched';
    });
    expect(phases).toEqual([
      'hold',
      'late',
      'from_library',
      'check',
      'links',
      'snapshot',
      'rename',
      'remap',
      'rescan',
      'verify',
      'release',
    ]);
    expect(sw.progress()!.check!.passed).toBe(true);
    expect(isHeld(env.db, 'switch')).toBe(false);
    // The Japanese merge wait is the Japanese switch's: the English one never set it.
    expect(isHeld(env.db, 'merge_wait')).toBe(false);
    expect(librarySwitched(env.cleanupDb, ENGLISH_AUDIO)).toBe(true);
    expect(librarySwitched(env.cleanupDb, JAPANESE_AUDIO)).toBe(false);
    expect(ino('english-old')).toBe(inoEnglish);
    expect(ino('english')).toBe(inoNew);
    // The torrents: unchanged but for _from-library (the library-only audio and the file
    // without a torrent twin; ABS's own files and files with a twin stay where they are).
    const torrents1 = treeProof(en.torrents);
    for (const [rel, e] of torrents0) expect(torrents1.get(rel)?.line, rel).toBe(e.line);
    expect([...torrents1.keys()].filter((k) => !torrents0.has(k)).sort()).toEqual([
      '_from-library',
      '_from-library/The Molecule of More',
      '_from-library/The Molecule of More/Molecule.mp3',
      '_from-library/The Molecule of More/notes.txt',
    ]);
    expect(torrents1.get('_from-library/The Molecule of More/Molecule.mp3')!.ino).toBe(
      library0.get('Lieberman/The Molecule of More/Molecule.mp3')!.ino,
    );
    // The library-only book is in the new library with its metadata.json.
    expect(
      fs.existsSync(
        path.join(media, 'english/Daniel Z. Lieberman/The Molecule of More/Molecule.mp3'),
      ),
    ).toBe(true);
    // The reader's link follows its file (confirmed_at kept) and resolves.
    const link = getLink(env.db, uid, 'mask')!;
    expect(link.confirmedAt).toBe(4242);
    expect(`${link.folderRelPath}/${link.fileName}`).toBe(
      afterRenames('english-new/Terry Pratchett/Discworld/Vol 18 - Maskerade/dw18_01.mp3'),
    );
    expect(resolveLink(env.db, link).status).toBe('ok');

    // 2. Undo, then the switch again.
    setAbs([]);
    r = await start(env, user, 'undo');
    expect(r.status, JSON.stringify(r.body)).toBe(200);
    await drive(env, worker, () => sw.state() === 'none');
    expect(ino('english')).toBe(inoEnglish);
    expect(ino('english-new')).toBe(inoNew);
    expect(getLink(env.db, uid, 'mask')!.folderRelPath).toBe('english/Terry Pratchett/Maskerade');
    r = await start(env, user, 'switch');
    expect(r.status, JSON.stringify(r.body)).toBe(200);
    await drive(env, worker, () => sw.state() === 'switched');

    // 3. Delete english-old: every non-audio file read again against its twin (the PDF, the
    // EPUB) or its _from-library name (notes.txt); ABS's own files go with it.
    r = await start(env, user, 'delete');
    expect(r.status, JSON.stringify(r.body)).toBe(200);
    await drive(env, worker, () => sw.state() === 'deleted');
    const p = sw.progress()!;
    expect(p.files).toMatchObject({ total: 3, same: 3, different: 0, noTwin: 0, unreadable: 0 });
    expect(p.inventory).toEqual({ copied: [] });
    expect(fs.existsSync(path.join(media, 'english-old'))).toBe(false);
    expect(resolveLink(env.db, getLink(env.db, uid, 'mask')!).status).toBe('ok');
    // The torrents keep every file (each now with one name fewer: the old library's).
    expect(contents(treeProof(en.torrents))).toEqual(contents(torrents1));

    // The Japanese library: its files, stage rows, switch and covers rows and values as before.
    const japanese1 = treeProof(path.join(path.dirname(ja.torrents), '..', '..'));
    const jaFiles = (m: Map<string, { line: string }>) =>
      new Map([...contents(m)].filter(([k]) => /(^|\/)japanese(\/|$)/.test(k)));
    expect(jaFiles(japanese1)).toEqual(jaFiles(japanese0));
    expect(jaRows()).toEqual(ja0);
  });

  it("the English switch waits while the Japanese one runs (the reader's hold is one)", async () => {
    const { env, user } = await setup();
    env.cleanupDb.prepare(`UPDATE audio_switch SET state = 'running' WHERE id = 1`).run();
    const r = await start(env, user, 'switch');
    expect(r.status).toBe(409);
    expect(r.body.error.message).toMatch(/other library’s switch is working/);
  });
});

// ---------------------------------------------------------------------------------------------
/** A whole audiobook the reader made, under its original name in the torrents. */
const READER_MADE = 'AI/Daniel Z. Lieberman/The Molecule of More/The Molecule of More.m4b';

describe('the English daily run (stage 7)', () => {
  const cleanups: (() => void)[] = [];
  afterEach(() => {
    for (const c of cleanups.splice(0)) c();
  });

  function setup(
    other: { running: boolean; off: boolean; lastScheduledDay: string | null } | null,
    readerMade = false,
  ) {
    const dir = makeTempDir('wp22b-run');
    const db = openCleanupDatabase(path.join(dir, 'cleanup.db'));
    cleanups.push(() => db.close());
    seedBuild(db, dir, japaneseScenario());
    const full = englishScenario();
    // After the switch: the library is the built one (hard links; the library-only book is
    // left out here); one new torrent book.
    const seed: BuildSeed = {
      ...full,
      files: full.files.filter((f) => f.root === 'torrents'),
      copies: full.copies.filter((c) => c.kind !== 'library_only'),
      units: full.units.filter((u) => u.key !== 'u:mol'),
      libraryCopies: {},
      libraryOnly: [],
    };
    seed.files.push({ root: 'torrents', rel: 'New/Small Gods.m4b', bytes: audio(40) });
    seed.books.push({ rel: 'New/Small Gods.m4b', kind: 'file', files: ['New/Small Gods.m4b'] });
    seed.copies.push({
      key: 'en:torrents:New/Small Gods.m4b',
      bookKey: 'en:torrents:New/Small Gods.m4b',
      kind: 'file',
      files: ['torrents:New/Small Gods.m4b'],
    });
    seed.units.push({
      key: 'u:sg',
      kind: 'record',
      name: 'Small Gods',
      copies: ['en:torrents:New/Small Gods.m4b'],
      values: {
        ...EN,
        title: 'Small Gods',
        series: [{ name: 'Discworld', position: 13, label: '13' }],
      },
    });
    if (readerMade) {
      seed.files.push({ root: 'torrents', rel: READER_MADE, bytes: audio(41) });
      seed.books.push({ rel: READER_MADE, kind: 'file', files: [READER_MADE] });
      seed.copies.push({
        key: `en:torrents:${READER_MADE}`,
        bookKey: `en:torrents:${READER_MADE}`,
        kind: 'file',
        files: [`torrents:${READER_MADE}`],
        ai: true,
      });
      seed.units.push({
        key: 'u:made',
        kind: 'ai',
        name: 'The Molecule of More',
        copies: [`en:torrents:${READER_MADE}`],
        values: { ...EN, title: 'The Molecule of More', authors: ['Daniel Z. Lieberman'] },
      });
    }
    const disk = seedBuild(db, dir, seed, ENGLISH_AUDIO);
    if (readerMade) {
      // The reader's file, and the original name the library changes of the day before gave it.
      const made = path.join(disk.media, 'english-generated', READER_MADE.slice('AI/'.length));
      fs.mkdirSync(path.dirname(made), { recursive: true });
      fs.linkSync(path.join(disk.torrents, READER_MADE), made);
      db.prepare(
        `INSERT INTO audio_library_ops (run_id, seq, kind, src_rel, dst, state)
         VALUES (63, 1, 'reader_link', ?, ?, 'done')`,
      ).run(READER_MADE.replace(/^AI/, 'english-generated'), READER_MADE);
    }
    // The English library as stage 6 built it: Maskerade's files linked in their new folder.
    fs.rmSync(disk.library, { recursive: true, force: true });
    const book = path.join(disk.library, 'Terry Pratchett', 'Discworld', 'Vol 18 - Maskerade');
    fs.mkdirSync(book, { recursive: true });

    for (const f of ['dw18_01.mp3', 'dw18_02.mp3']) {
      fs.linkSync(path.join(disk.torrents, 'Discworld/18 - Masquerade', f), path.join(book, f));
      const st = fs.lstatSync(path.join(book, f));
      db.prepare(
        `INSERT INTO audio_files (library, root, rel_path, ext, kind, size, mtime_ms, dev, ino, nlink, first_seen_at, seen_at)
         VALUES ('english', 'library', ?, '.mp3', 'audio', ?, ?, ?, ?, 2, 0, 0)`,
      ).run(
        `Terry Pratchett/Discworld/Vol 18 - Maskerade/${f}`,
        st.size,
        Math.floor(st.mtimeMs),
        st.dev,
        st.ino,
      );
    }
    fs.writeFileSync(path.join(book, 'metadata.json'), '{}\n');
    db.prepare(`UPDATE audio_switch SET state = 'deleted' WHERE id = 2`).run();
    updateAudioStage(db, stageRow(ENGLISH_AUDIO, 6), {
      progress: { analysisId: 'b6en', phase: 'done' },
    });
    for (const rel of [
      'Discworld/18 - Masquerade/dw18_01.mp3',
      'Discworld/18 - Masquerade/dw18_02.mp3',
      'Mistborn GA/MISTBORN0101.mp3',
      'Stephen King/1974 - Carrie.m4b',
    ])
      db.prepare(
        `INSERT INTO audio_build_manifest (analysis_id, phase, root, rel, is_dir, size, mtime_ms, dev, ino, nlink)
         VALUES ('b6en', 'before', 'torrents', ?, 0, 1, 0, 0, 0, 1)`,
      ).run(rel);
    // The build linked them (their inodes are "already in the library").
    for (const rel of ['Mistborn GA/MISTBORN0101.mp3', 'Stephen King/1974 - Carrie.m4b']) {
      const st = fs.lstatSync(path.join(disk.torrents, rel));
      db.prepare(
        `INSERT INTO audio_build_ops (analysis_id, kind, dst, dev, ino, state) VALUES ('b6en', 'link', ?, ?, ?, 'done')`,
      ).run(`english-new/x/${path.basename(rel)}`, st.dev, st.ino);
    }
    const old = new Date('2020-01-01T00:00:00Z');
    for (const r of db
      .prepare(`SELECT id, root, rel_path FROM audio_files WHERE library = 'english'`)
      .all() as { id: number; root: string; rel_path: string }[]) {
      const p = path.join(
        r.root === 'torrents' ? disk.torrents : disk.library,
        ...r.rel_path.split('/'),
      );
      if (!fs.existsSync(p)) continue;
      fs.utimesSync(p, old, old);
      db.prepare('UPDATE audio_files SET mtime_ms = ? WHERE id = ?').run(
        Math.floor(fs.lstatSync(p).mtimeMs),
        r.id,
      );
    }
    for (const s of [1, 2, 3, 4, 5]) setAudioStageMode(db, stageRow(ENGLISH_AUDIO, s), 'analyse');
    db.prepare(
      `INSERT OR REPLACE INTO link_sidecar_status (id, sidecar_id, version, last_seen_at) VALUES (1, 's', '1.6.1', ?)`,
    ).run(Date.now() + 3_600_000);
    let n = 0;
    const reanalyse = (stage: 1 | 2) => {
      n++;
      const row = stageRow(ENGLISH_AUDIO, stage);
      const id = `${EN_IDS[stage === 1 ? 's1' : 's2']}-${n}`;
      updateAudioStage(db, row, {
        progress: { ...(getAudioStage(db, row).progress as object), analysisId: id, phase: 'done' },
      });
      const r3 = stageRow(ENGLISH_AUDIO, 3);
      updateAudioStage(db, r3, {
        progress: {
          ...(getAudioStage(db, r3).progress as object),
          [stage === 1 ? 'stage1Id' : 'stage2Id']: id,
        },
      });
    };
    const fetchImpl = (async (url: string) => {
      const u = new URL(url);
      const json = (v: unknown) => new Response(JSON.stringify(v), { status: 200 });
      if (u.pathname === '/api/libraries')
        return json({
          libraries: [
            {
              id: 'ja',
              name: 'Japanese Audiobooks',
              folders: [{ fullPath: '/audiobooks/japanese' }],
            },
            {
              id: 'en',
              name: 'English Audiobooks',
              folders: [{ fullPath: '/audiobooks/english' }],
            },
          ],
        });
      if (u.pathname === '/api/libraries/en')
        return json({ settings: { metadataPrecedence: ['folderStructure', 'absMetadata'] } });
      if (u.pathname === '/api/libraries/en/items')
        return json({
          results: [
            { id: 'i0', relPath: 'Terry Pratchett/Discworld/Vol 18 - Maskerade' },
            { id: 'i1', relPath: 'Terry Pratchett/Discworld/Vol 13 - Small Gods' },
          ],
          total: 2,
        });
      if (u.pathname === '/api/items/i1')
        return json({
          media: {
            metadata: {
              title: 'Small Gods',
              authors: [{ name: 'Terry Pratchett' }],
              narrators: ['Nigel Planer'],
              series: [{ name: 'Discworld', sequence: '13' }],
              asin: 'B09LZ3B576',
            },
          },
        });
      return new Response('{}', { status: 404 });
    }) as typeof fetch;
    const stage7 = new AudioStage7({
      db,
      library: ENGLISH_AUDIO,
      otherRun: () => other,
      aiSettings: () => structuredClone(DEFAULT_AI_SETTINGS),
      roots: { torrents: disk.torrents, library: disk.library, media: disk.media },
      lock: new DiskLock(5),
      reanalyse,
      abs: () => ({ baseUrl: 'http://abs.test', apiKey: 'k', timeoutMs: 3_600_000 }),
      fetchImpl,
      timeZone: 'UTC',
    });
    const worker = new LinkWorker(
      {
        serverUrl: 'http://x',
        token: 'ttsu_x',
        dataDir: disk.data,
        dirMode: 0o777,
        fileMode: 0o666,
        serverTimeoutSeconds: 3600,
        bsdtar: 'bsdtar',
        archiveCharset: 'CP932',
      },
      () => undefined,
    );
    return { db, disk, stage7, worker };
  }

  async function drive(t: ReturnType<typeof setup>, limit = 400) {
    for (let i = 0; i < limit; i++) {
      const b = t.stage7.claim();
      if (b) {
        expect((b as { library?: string }).library).toBe('english');
        t.stage7.report(b.id, (await t.worker.process(b as never)) as never);
      }
      const r = await t.stage7.step(() => false);
      if (r === 'done') return;
    }
    throw new Error(`stage 7 did not finish: ${JSON.stringify(t.stage7.current()?.phase)}`);
  }

  it('Preview plans the new book in english/ and writes nothing; On adds it as a hard link', async () => {
    const t = setup(null);
    const jaRows = t.db.prepare('SELECT * FROM audio_stages ORDER BY stage').all();
    setAudioStageMode(t.db, stageRow(ENGLISH_AUDIO, 7), 'analyse');
    t.stage7.requestRun();
    expect(t.stage7.maybeStart()).not.toBeNull();
    await drive(t);
    expect(t.stage7.lastRun()!.report).toMatchObject({ mode: 'analyse', added: 0, planned: 1 });
    expect(t.stage7.list('plan').items.map((b) => (b as { folder: string }).folder)).toEqual([
      'english/Terry Pratchett/Discworld/Vol 13 - Small Gods',
    ]);
    expect(t.stage7.list('runs').total).toBe(1);
    // The Japanese library's runs: none.
    expect(
      t.db.prepare(`SELECT COUNT(*) AS n FROM audio_arrival_runs WHERE library = 'japanese'`).get(),
    ).toEqual({ n: 0 });

    setAudioStageMode(t.db, stageRow(ENGLISH_AUDIO, 7), 'on');
    t.stage7.requestRun();
    t.stage7.maybeStart();
    await drive(t);
    const run = t.stage7.lastRun()!;
    expect(run.progress.check?.passed, JSON.stringify(run.progress.check)).toBe(true);
    expect(run.report).toMatchObject({ mode: 'on', added: 1 });
    const linked = path.join(
      t.disk.library,
      'Terry Pratchett/Discworld/Vol 13 - Small Gods/Small Gods.m4b',
    );
    expect(fs.lstatSync(linked).ino).toBe(
      fs.lstatSync(path.join(t.disk.torrents, 'New/Small Gods.m4b')).ino,
    );
    expect(t.db.prepare('SELECT * FROM audio_stages ORDER BY stage').all()).toEqual(jaRows);
  });

  it('the reader’s own audiobook is not added to english/ (run 65, 2026-12-26)', async () => {
    const t = setup(null, true);
    setAudioStageMode(t.db, stageRow(ENGLISH_AUDIO, 7), 'on');
    t.stage7.requestRun();
    t.stage7.maybeStart();
    await drive(t);
    expect(t.stage7.lastRun()!.report).toMatchObject({ mode: 'on', added: 1 });
    expect(fs.readdirSync(t.disk.library)).toEqual(['Terry Pratchett']);
    expect(fs.lstatSync(path.join(t.disk.torrents, READER_MADE)).nlink).toBe(2);
    // Nor is it asked about with the new arrivals' stronger AI pair.
    expect([...t.stage7.designsFor(EN_IDS.s4).keys()]).not.toContain('u:made');
  });

  it('the scheduled English run waits for the day’s Japanese run; Run now waits while it runs', () => {
    const day = new Date().toISOString().slice(0, 10);
    const waiting = setup({ running: false, off: false, lastScheduledDay: null });
    setAudioStageMode(waiting.db, stageRow(ENGLISH_AUDIO, 7), 'analyse');
    updateSettings(waiting.db, {
      audiobooks: { arrivalsTime: '00:00', arrivalsQuietStart: '23:59', arrivalsQuietEnd: '23:59' },
    });
    expect(waiting.stage7.maybeStart()).toBeNull();
    const running = setup({ running: true, off: false, lastScheduledDay: day });
    setAudioStageMode(running.db, stageRow(ENGLISH_AUDIO, 7), 'analyse');
    running.stage7.requestRun();
    expect(running.stage7.maybeStart()).toBeNull();
    const done = setup({ running: false, off: false, lastScheduledDay: day });
    setAudioStageMode(done.db, stageRow(ENGLISH_AUDIO, 7), 'analyse');
    done.stage7.requestRun();
    expect(done.stage7.maybeStart()).not.toBeNull();
  });

  it('a run paused with nothing half done holds nobody up; resumed, it waits for a newer run', async () => {
    const other = {
      running: false,
      runId: null as number | null,
      off: false,
      lastScheduledDay: null,
    };
    const t = setup(other);
    const row = stageRow(ENGLISH_AUDIO, 7);
    setAudioStageMode(t.db, row, 'analyse');
    t.stage7.requestRun();
    const run = t.stage7.maybeStart()!;
    expect(t.stage7.brief()).toMatchObject({ running: true, runId: run.runId });
    pauseAudioStage(t.db, row, 'check', 'test');
    expect(t.stage7.brief()).toMatchObject({ running: false, runId: null });
    t.stage7.resume();
    Object.assign(other, { running: true, runId: run.runId + 1 });
    expect(await t.stage7.step(() => false)).toBe('wait');
    expect(t.stage7.current()?.waiting).toContain('other library');
    // While it only waits it reads nothing: the other run's stages must not wait for it.
    const reading = () =>
      AudioCleanupService.prototype.readingNow.call({
        library: ENGLISH_AUDIO,
        running7: Promise.resolve(),
        stage7: t.stage7,
      } as unknown as AudioCleanupService);
    expect(reading()).toBeNull();
    // An older run does not make it wait.
    Object.assign(other, { runId: run.runId - 1 });
    await t.stage7.step(() => false);
    expect(t.stage7.current()?.waiting ?? '').not.toContain('other library');
    expect(reading()).toContain('stage 7');
  });

  it('a paused daily run counts as one that won’t run today: the other library doesn’t wait for it', () => {
    // Found live 2026-11-30: the Japanese run paused on stage 8's gate since 2026-11-25 held
    // every English scheduled run.
    const t = setup({ running: false, off: false, lastScheduledDay: null });
    const row = stageRow(ENGLISH_AUDIO, 7);
    setAudioStageMode(t.db, row, 'analyse');
    expect(t.stage7.brief().off).toBe(false);
    pauseAudioStage(t.db, row, 'ebook_gate', 'test');
    expect(t.stage7.brief().off).toBe(true);
    setAudioStageMode(t.db, row, 'off');
    expect(t.stage7.brief().off).toBe(true);
    // And the English run starts on schedule when the other one reports so.
    const free = setup({ running: false, off: true, lastScheduledDay: null });
    setAudioStageMode(free.db, stageRow(ENGLISH_AUDIO, 7), 'analyse');
    updateSettings(free.db, {
      audiobooks: { arrivalsTime: '00:00', arrivalsQuietStart: '23:59', arrivalsQuietEnd: '23:59' },
    });
    expect(free.stage7.maybeStart()).not.toBeNull();
  });
});

describe('English stage-5 rules 5 (stop 1)', () => {
  const rec = (over: Partial<RecordBrief> = {}): RecordBrief => ({
    id: 'audible-us:B08JJN74LL',
    source: 'audible-us',
    title: 'The Eric Metaxas Show',
    subtitle: null,
    authors: ['Metaxas Media'],
    narrators: [],
    minutes: 60,
    publisher: 'Metaxas Media',
    releaseDate: '2023-01-01',
    language: 'english',
    format: 'unabridged',
    categories: ['Religion & Spirituality > Spirituality'],
    series: [],
    description: 'The Official podcast for Eric Metaxas!',
    cover: 'https://m.media-amazon.com/images/I/41EKAUUbsNL._SL500_.jpg',
    fromSearchPage: false,
    ...over,
  });
  const evOf = (record: RecordBrief, cls: 'auto' | 'review'): MetaEvidence => ({
    kind: 'record',
    name: '09 - Eric',
    minutes: 400,
    files: 1,
    copies: 1,
    stage4: { class: cls, reason: cls === 'review' ? 'runtime' : null, detail: null },
    title: 'Eric',
    otherTitles: [],
    seriesTitles: [],
    volume: 9,
    drama: false,
    dramaNumber: null,
    nameAuthors: [],
    tagNarrators: [],
    paths: ['Discworld/09 - Eric/01.mp3'],
    tags: null,
    record,
    candidates: [],
  });
  const none = { primary: null, secondary: null };
  it('a record stage 4 did not confirm lends nothing in the English library', () => {
    const e = evOf(rec(), 'review');
    const f = decideUnit(e, none, 'x', { multiNarratorMin: 2, rules: ENGLISH_META.rules }).fields;
    for (const k of [
      'store_id',
      'cover',
      'description',
      'genres',
      'categories',
      'year',
      'publisher',
    ])
      expect([k, f[k].decision.value]).toEqual([k, null]);
    expect(f.store_id.decision.reason).toMatch(/not confirmed/);
    expect(f.language.decision).toMatchObject({ value: 'en', source: 'rules', flagged: false });
  });
  it('a confirmed record still lends its fields; the Japanese design is unchanged', () => {
    const e = evOf(rec({ title: 'Eric', authors: ['Terry Pratchett'] }), 'auto');
    const f = decideUnit(e, none, 'x', { multiNarratorMin: 2, rules: ENGLISH_META.rules }).fields;
    expect(f.store_id.decision).toMatchObject({ value: 'audible-us:B08JJN74LL', flagged: false });
    const ja = decideUnit(evOf(rec(), 'review'), none, 'x', { multiNarratorMin: 2 }).fields;
    expect(ja.description.decision).toMatchObject({
      value: 'The Official podcast for Eric Metaxas!',
      source: 'rules_guess',
      flagged: true,
    });
  });
});
