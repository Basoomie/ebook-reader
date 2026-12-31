/**
 * WP22a: the English audiobook library (stages 1-5, analysis only) on the same pipeline as the
 * Japanese one. The English rules (english-audiobooks.md U1-U6, T1-T9, N1-N5, S1-S4, D, genres),
 * cleanup.db 46 on a Japanese database, the two libraries side by side (files, stage rows, keys,
 * the disk), the routes' ?library=, the fetcher's Audible US/UK hosts and the queue's version
 * gate. Every WP21 test file runs unchanged beside this one (the Japanese library's proof).
 */
import Database from 'better-sqlite3';
import express from 'express';
import fs from 'fs';
import http from 'http';
import type { AddressInfo } from 'net';
import path from 'path';
import { afterEach, describe, expect, it } from 'vitest';
import { allowedUrl } from '../../cleanup-fetch/src/hosts';
import { VERSION as FETCHER_VERSION } from '../../cleanup-fetch/src/fetcher';
import {
  getAudioStage,
  listAudioStages,
  setAudioStageMode,
  updateAudioStage,
} from '../src/cleanup/audio/audio-stages';
import { AudioCleanupService, yieldingLock } from '../src/cleanup/audio/audio-cleanup-service';
import { buildUnits } from '../src/cleanup/audio/book-units';
import { importDryRun } from '../src/cleanup/audio/dry-run';
import { EVERY_FIELD_PAUSED } from '../src/cleanup/stage2-batches';
import { WAITING_FOR_STAGE4 } from '../src/cleanup/cleanup-service';
import { makeCleanupEnv } from './helpers/cleanup-env';
import { seedStage4 } from './helpers/audio-meta-seed';
import { englishFolderGroups, partMark, siblingFolderParts } from '../src/cleanup/audio/en/units';
import {
  authorOf,
  idsInNamesEn,
  nameFacts,
  narratorOf,
  personKeyEn,
  productionTitleKey,
  seriesNameEn,
  storeTitleFacts,
  subtitleIsSeriesOrGenre,
  withoutSeriesInFront,
  withoutShelfMark,
} from '../src/cleanup/audio/en/names';
import {
  evaluateEn,
  exactTitleEn,
  foreignLanguage,
  pickLender,
  sameProduction,
} from '../src/cleanup/audio/en/match';
import {
  genresOf,
  labelAgreesEn,
  META_SPEC_EN,
  metaRulesEn,
  multiNarratorsEn,
  parseMetaAnswerEn,
} from '../src/cleanup/audio/en/meta';
import { ENGLISH_AUDIO, JAPANESE_AUDIO, stageOfRow, stageRow } from '../src/cleanup/audio/library';
import { META_SPEC } from '../src/cleanup/audio/meta-prompt';
import { nameGroups } from '../src/cleanup/audio/meta-names';
import { EvidenceBuilder } from '../src/cleanup/audio/meta-evidence';
import type { MetaEvidence, RecordBrief } from '../src/cleanup/audio/meta-evidence';
import type { StoreRecord } from '../src/cleanup/audio/online-pages';
import { parseAudibleProduct } from '../src/cleanup/audio/online-pages';
import { audibleIntlProduct, audibleIntlSearch } from '../src/cleanup/audio/online-requests';
import { AudioStage1 } from '../src/cleanup/audio/stage1-identity';
import { walkRoots } from '../src/cleanup/audio/walk';
import { SHARED_RULES, systemPrompt } from '../src/cleanup/ai-decide/prompt-blocks';
import {
  AUDIO_LIBRARIES_VERSION,
  CLEANUP_MIGRATIONS,
  CLEANUP_SCHEMA_VERSION,
  initCleanupDatabase,
  openCleanupDatabase,
} from '../src/cleanup/cleanup-db';
import { DiskLock } from '../src/cleanup/disk-lock';
import { createCleanupRouter } from '../src/cleanup/routes';
import { errorHandler } from '../src/api/errors';
import { getSettings } from '../src/cleanup/settings';
import { stage4SettingsKey } from '../src/cleanup/audio/stage4-online';
import { FetchQueue, versionAtLeast } from '../src/cleanup/stage4/queue';
import { makeTempDir } from './helpers/spawn-server';

function freshDb(): Database.Database {
  const s = initCleanupDatabase(makeTempDir('wp22a-db'));
  if (!s.ok) throw new Error(s.error);
  return s.db;
}

function put(root: string, rel: string, data: Buffer | string): string {
  const p = path.join(root, ...rel.split('/'));
  fs.mkdirSync(path.dirname(p), { recursive: true });
  fs.writeFileSync(p, data);
  return p;
}

const min = (m: number) => m * 60;

// ---------------------------------------------------------------------------------------
describe('books from files (U1-U5)', () => {
  it('reads the part marks of English file names', () => {
    expect(partMark('It (1 of 2)')).toMatchObject({ n: 1, kind: 'explicit', rest: 'It' });
    expect(partMark('The Final Empire (Part 2 of 3) [GraphicAudio]')).toMatchObject({
      n: 2,
      kind: 'explicit',
    });
    expect(partMark('Misery Part 2')).toMatchObject({ n: 2, kind: 'explicit', rest: 'Misery' });
    expect(partMark('The Stand (2)')).toMatchObject({ n: 2, kind: 'bare', rest: 'The Stand' });
    expect(partMark('Cujo - 02')).toMatchObject({ n: 2, kind: 'bare', rest: 'Cujo' });
    // A book number of a series is not a file mark.
    expect(partMark('The Dark Tower, Book 1 of 7')?.kind).not.toBe('explicit');
    expect(partMark('Carrie')).toBeNull();
  });

  it("splits Stephen King's folder into books and joins each book's parts", () => {
    const files = [
      { name: 'It (1 of 2)', seconds: min(1000), disc: null },
      { name: 'It (2 of 2)', seconds: min(900), disc: null },
      { name: 'Carrie', seconds: min(400), disc: null },
      { name: 'Mile 81', seconds: min(80), disc: null },
      { name: 'The Stand (1)', seconds: min(1000), disc: null },
      { name: 'The Stand (2)', seconds: min(850), disc: null },
      { name: 'The Eyes of the Dragon (1)', seconds: min(600), disc: null },
      { name: 'The Eyes of the Dragon (2)', seconds: min(601), disc: null },
    ];
    const g = englishFolderGroups(files, 120, 60, 3);
    const byTitle = new Map(g.map((x) => [x.title, x]));
    expect(byTitle.get('It')).toMatchObject({ files: [0, 1], kind: 'parts' });
    expect(byTitle.get('The Stand')).toMatchObject({ files: [4, 5], kind: 'parts' });
    expect(byTitle.get('Carrie')).toMatchObject({ files: [2], kind: 'single' });
    // Short among other titles: its own book, not parts of the folder.
    expect(byTitle.get('Mile 81')).toMatchObject({ files: [3], kind: 'single' });
    // Numbered only and about as long: still the parts of one book (decision 5; Pet Sematary).
    expect(byTitle.get('The Eyes of the Dragon')).toMatchObject({ files: [6, 7], kind: 'parts' });
    expect(g.reduce((a, x) => a + x.files.length, 0)).toBe(files.length);
  });

  it('joins GraphicAudio parts per novel, keeps disc folders and chapter files whole', () => {
    const ga = englishFolderGroups(
      [1, 2, 3].map((n) => ({
        name: `Mistborn 1 - The Final Empire (Part ${n} of 3) [GraphicAudio-256]`,
        seconds: min(360),
        disc: null,
      })),
      120,
      60,
      3,
    );
    expect(ga).toHaveLength(1);
    expect(ga[0]).toMatchObject({ kind: 'parts', files: [0, 1, 2] });
    expect(
      englishFolderGroups(
        [
          { name: 'Part A', seconds: min(300), disc: '1' },
          { name: 'Part B', seconds: min(300), disc: '2' },
        ],
        120,
        60,
        3,
      ),
    ).toHaveLength(1);
    const chapters = englishFolderGroups(
      [1, 2, 3, 4].map((n) => ({ name: `0${n} - Chapter ${n}`, seconds: min(40), disc: null })),
      120,
      60,
      3,
    );
    expect(chapters).toEqual([expect.objectContaining({ kind: 'parts', files: [0, 1, 2, 3] })]);
  });

  it('never joins files that each name their own ASIN', () => {
    const g = englishFolderGroups(
      [
        { name: 'Book (1 of 2) [B00AAAAAAA]', seconds: min(500), disc: null },
        { name: 'Book (2 of 2) [B00BBBBBBB]', seconds: min(500), disc: null },
      ],
      120,
      60,
      3,
    );
    expect(g.map((x) => x.kind)).toEqual(['single', 'single']);
  });

  it('finds ASINs: B0… anywhere, the 10-digit form only in brackets', () => {
    expect(
      idsInNamesEn(['Atomic Habits B07RFSSYBH', 'Dune [0593372301]', '1984 1234567890']).asins,
    ).toEqual(['B07RFSSYBH', '0593372301']);
  });
});

// ---------------------------------------------------------------------------------------
describe('titles and names (T1-T9, N1-N5)', () => {
  it('takes rip markers, years, series prefixes, authors and narrators out of names', () => {
    const a = nameFacts(
      'Brandon Sanderson - Mistborn 01 - The Final Empire (Unabridged) [V0] {Michael Kramer}',
    );
    expect(a).toMatchObject({
      title: 'The Final Empire',
      author: 'Brandon Sanderson',
      narrator: 'Michael Kramer',
      series: { name: 'Mistborn', number: '1' },
      unabridged: true,
    });
    const b = nameFacts('The Stand (1978) [64k] ReRip');
    expect(b.title).toBe('The Stand');
    expect(b.years).toEqual(['1978']);
    const c = nameFacts('Wyrd Sisters (Discworld, Book 6) BBC Radio 4 Dramatisation');
    expect(c.series).toEqual({ name: 'Discworld', number: '6' });
    expect(c.dramatized).toBe(true);
    expect(c.producer).toBe('BBC Radio');
    expect(nameFacts('The Way of Kings [GraphicAudio-256]')).toMatchObject({
      title: 'The Way of Kings',
      dramatized: true,
      producer: 'GraphicAudio',
    });
    expect(nameFacts('Meditations (Abridged)').abridged).toBe(true);
  });

  it("keeps a store's real subtitle, drops series lines and genre lines", () => {
    expect(
      subtitleIsSeriesOrGenre('An Easy & Proven Way to Build Good Habits & Break Bad Ones'),
    ).toBe(false);
    expect(subtitleIsSeriesOrGenre('Mistborn, Book 1')).toBe(true);
    expect(subtitleIsSeriesOrGenre('A Discworld Novel')).toBe(true);
    expect(subtitleIsSeriesOrGenre('A Novel')).toBe(true);
    expect(storeTitleFacts('Mistborn (Dramatized Adaptation)')).toMatchObject({
      title: 'Mistborn',
      dramatized: true,
    });
    expect(storeTitleFacts('Wyrd Sisters (Abridged)')).toMatchObject({
      title: 'Wyrd Sisters',
      abridged: true,
    });
  });

  it('keeps authors as printed and drops translators, editors and producers', () => {
    expect(authorOf('J.K. Rowling')).toBe('J.K. Rowling');
    expect(authorOf('Gregory Hays - translator')).toBeNull();
    expect(authorOf('GraphicAudio')).toBeNull();
    expect(narratorOf('Full Cast')).toBeNull();
    expect(narratorOf('Michael Kramer')).toBe('Michael Kramer');
    expect(personKeyEn('J. K. Rowling')).toBe(personKeyEn('J.K. Rowling'));
    expect(personKeyEn('Anne Brontë')).toBe(personKeyEn('Anne Bronte'));
  });

  it('spells one person one way: most recordings, else dotted initials without spaces', () => {
    const g = nameGroups(
      [
        { key: 'a', authors: ['J. K. Rowling'], narrators: null },
        { key: 'b', authors: ['J.K. Rowling'], narrators: null },
      ],
      personKeyEn,
    );
    expect([...g.values()][0].canonical).toBe('J.K. Rowling');
  });
});

// ---------------------------------------------------------------------------------------
const rec = (over: Partial<StoreRecord>): StoreRecord => ({
  source: 'audible-us',
  id: 'B002V0QCYU',
  title: 'The Final Empire',
  subtitle: null,
  authors: ['Brandon Sanderson'],
  narrators: ['Michael Kramer'],
  seconds: min(1479),
  publisher: 'Macmillan Audio',
  releaseDate: '2009-01-01',
  series: [
    { name: 'The Mistborn Saga', sequence: '1', sort: null, id: 'S1' },
    { name: 'The Cosmere', sequence: '', sort: null, id: 'S2' },
  ],
  extra: {},
  ...over,
});
const facts = {
  title: 'The Final Empire',
  otherTitles: [],
  seriesTitles: [],
  authors: ['Brandon Sanderson'],
  narrators: ['Michael Kramer'],
  volume: '1',
  drama: null,
  seconds: min(1479.5),
  files: 1,
  titleBracket: null,
  fullTitle: 'The Final Empire',
};
const M = { runtimeMinutes: 2, titleScore: 0.8, titleMinChars: 3, titleMinShare: 0.25 };

describe("stage 4's checks (Audible US and UK)", () => {
  it('passes the right record, fails another book, length or narrator', () => {
    expect(evaluateEn(facts, rec({}), M).pass).toBe(true);
    expect(evaluateEn({ ...facts, volume: '2' }, rec({}), M).failed).toContain('volume');
    expect(evaluateEn(facts, rec({ seconds: min(300) }), M).failed).toContain('runtime');
    expect(evaluateEn(facts, rec({ narrators: ['Someone Else'] }), M).failed).toEqual(['narrator']);
    // "Atomic Habits" agrees with the store's title and subtitle.
    expect(
      evaluateEn(
        { ...facts, title: 'Atomic Habits', volume: null, authors: [], narrators: [] },
        rec({
          title: 'Atomic Habits',
          subtitle: 'An Easy & Proven Way to Build Good Habits & Break Bad Ones',
          series: [],
        }),
        M,
      ).checks.title.ok,
    ).toBe(true);
  });

  it('counts a US and a UK record of one production as one edition', () => {
    expect(sameProduction(rec({}), rec({ source: 'audible-uk', id: 'B0UKUKUKUK' }))).toBe(true);
    expect(sameProduction(rec({}), rec({ narrators: ['Other Reader'] }))).toBe(false);
    // Stop 1: US and UK 2 min apart with their titles in another order; a Booktrack edition of
    // the same reading is another product.
    const us = rec({
      title: 'Judgment Day',
      subtitle: 'Science of Discworld IV',
      seconds: 737 * 60,
    });
    const uk = rec({
      source: 'audible-uk',
      id: 'B00CAXOQKK',
      title: 'The Science of Discworld IV',
      subtitle: 'Judgement Day',
      seconds: 735 * 60,
    });
    expect(sameProduction(us, uk)).toBe(true);
    const lady = rec({ title: 'The Lady of the Lake', subtitle: null, seconds: 1218 * 60 });
    const ladyUk = rec({
      source: 'audible-uk',
      id: 'B01N3NNVAN',
      title: 'Lady of the Lake',
      subtitle: 'The Witcher, Book 5',
      seconds: 1216 * 60,
    });
    const booktrack = rec({
      id: 'B0BBSMK6C3',
      title: 'The Lady of the Lake: Booktrack Edition',
      subtitle: null,
      seconds: 1218 * 60,
    });
    expect(sameProduction(lady, ladyUk)).toBe(true);
    expect(sameProduction(booktrack, ladyUk)).toBe(false);
    expect(sameProduction(lady, rec({ ...ladyUk, seconds: 1220 * 60 }))).toBe(true);
    expect(sameProduction(lady, rec({ ...ladyUk, seconds: 1221 * 60 }))).toBe(false);
    expect(exactTitleEn(facts, rec({}))).toBe(true);
  });

  it('asks the US and UK hosts with the regional sites', () => {
    expect(audibleIntlProduct('us', 'B002V0QCYU')).toMatchObject({ site: 'audible-us' });
    expect(audibleIntlProduct('uk', '1427213651').url).toMatch(/^https:\/\/api\.audible\.co\.uk\//);
    expect(audibleIntlSearch('us', { title: 'The Stand', author: 'Stephen King' }).url).toContain(
      'title=The+Stand&author=Stephen+King',
    );
    expect(() => audibleIntlProduct('us', 'not-an-asin')).toThrow();
    const r = parseAudibleProduct(
      JSON.stringify({ product: { asin: 'B002V0QCYU', title: 'The Final Empire' } }),
      'audible-uk',
    );
    expect(r?.source).toBe('audible-uk');
  });
});

// ---------------------------------------------------------------------------------------
const brief = (over: Partial<RecordBrief>): RecordBrief => ({
  id: 'audible-us:B002V0QCYU',
  source: 'audible-us',
  title: 'The Final Empire',
  subtitle: 'Mistborn, Book 1',
  authors: ['Brandon Sanderson'],
  narrators: ['Michael Kramer'],
  minutes: 1479,
  publisher: 'Macmillan Audio',
  releaseDate: '2009-01-01',
  language: 'english',
  format: 'unabridged',
  categories: [
    'Science Fiction & Fantasy > Fantasy > Epic',
    'Literature & Fiction > Genre Fiction > Epic',
  ],
  series: [
    { name: 'The Mistborn Saga', sequence: '1', sort: null, id: 'S1' },
    { name: 'The Cosmere', sequence: '', sort: null, id: 'S2' },
  ],
  description: '',
  cover: null,
  fromSearchPage: false,
  ...over,
});
const ev = (over: Partial<MetaEvidence> = {}): MetaEvidence => ({
  kind: 'record',
  name: 'The Final Empire',
  minutes: 1479,
  files: 1,
  copies: 1,
  stage4: { class: 'auto', reason: null, detail: null },
  title: 'The Final Empire',
  otherTitles: [],
  seriesTitles: [],
  volume: '1',
  drama: false,
  dramaNumber: null,
  nameAuthors: [],
  tagNarrators: [],
  paths: [],
  tags: null,
  record: brief({}),
  candidates: [],
  ...over,
});

describe("stage 5's rules (S1-S4, D, genres)", () => {
  it('takes the printed numbers, every series, and the title without its series subtitle', () => {
    const r = metaRulesEn(ev(), brief({}), true);
    expect(r.title).toMatchObject({ value: 'The Final Empire', auto: true });
    expect(r.series.value).toEqual([
      { name: 'The Mistborn Saga', position: 1, label: '1' },
      { name: 'The Cosmere', position: null, label: null },
    ]);
    expect(r.series.final).toBe(true);
    expect(r.drama).toMatchObject({ value: false, auto: true });
  });

  it("files an abridged recording in the main series, a dramatization in its producer's", () => {
    const ab = metaRulesEn(
      ev(),
      brief({ series: [{ name: 'Discworld (abridged)', sequence: '6', sort: null, id: 'D' }] }),
      true,
    );
    expect(ab.series.value).toEqual([{ name: 'Discworld', position: 6, label: '6' }]);
    const ga = metaRulesEn(
      ev({
        en: {
          names: { ...nameFacts('The Final Empire [GraphicAudio]') },
          searchAuthor: null,
        },
      }),
      brief({ publisher: 'GraphicAudio' }),
      true,
    );
    expect(ga.drama).toMatchObject({ value: true, final: true });
    expect(ga.series.value).toEqual([
      { name: 'The Mistborn Saga (GraphicAudio)', position: 1, label: '1' },
      { name: 'The Mistborn Saga', position: null, label: null },
      { name: 'The Cosmere (GraphicAudio)', position: null, label: null },
      { name: 'The Cosmere', position: null, label: null },
    ]);
  });

  it('gives the first and the last name of each category path as genres', () => {
    expect(genresOf(brief({}).categories)).toEqual([
      'Science Fiction & Fantasy',
      'Epic',
      'Literature & Fiction',
    ]);
    expect(multiNarratorsEn(['A'], brief({ narrators: ['Full Cast'] }), 2)).toBe(true);
    expect(multiNarratorsEn(['A'], brief({}), 2)).toBe(false);
  });

  it('asks the models in English, without the Japanese name blocks', () => {
    expect(META_SPEC_EN.stage).toBe('audio5en');
    expect(META_SPEC_EN.system).not.toContain('Japanese names without spaces');
    expect(META_SPEC_EN.system).toContain('Never invent');
    expect(parseMetaAnswerEn({ dramatized: true, series: [] })).toMatchObject({ drama: true });
    expect(labelAgreesEn('authors', { authors: ['J. K. Rowling'] }, ['J.K. Rowling'])).toBe(true);
    expect(labelAgreesEn('title', { title: 'The Stand' }, 'Stand')).toBe(true);
  });
});

// ---------------------------------------------------------------------------------------
describe('the Japanese library is unchanged', () => {
  it('keeps its keys, stage rows, prompt and names', () => {
    expect(buildUnits('torrents', [{ fileId: 1, rel: 'A/b.m4b' }])[0].bookKey).toBe('torrents:A');
    expect(
      buildUnits('torrents', [{ fileId: 1, rel: 'A/b.m4b' }], ENGLISH_AUDIO.keyPrefix)[0].bookKey,
    ).toBe('en:torrents:A');
    for (const n of [0, 1, 2, 3, 4, 5, 6, 7, 8]) expect(stageRow(JAPANESE_AUDIO, n)).toBe(n);
    expect(stageOfRow(13)).toEqual({ library: ENGLISH_AUDIO, stage: 3 });
    expect(META_SPEC.stage).toBe('audio5');
    // The default system prompt is the one every Japanese answer was asked with.
    expect(META_SPEC.system).toContain(SHARED_RULES[0]);
    expect(systemPrompt({ intro: 'x', rules: [], answerFormat: 'y' })).toBe(
      systemPrompt({ intro: 'x', rules: [], answerFormat: 'y', shared: SHARED_RULES }),
    );
  });
});

// ---------------------------------------------------------------------------------------
describe('cleanup.db 46', () => {
  it('keeps every Japanese row of a v45 file and adds the English library', () => {
    const dir = makeTempDir('wp22a-mig');
    const file = path.join(dir, 'cleanup.db');
    const v45 = new Database(file);
    for (const m of CLEANUP_MIGRATIONS.filter((x) => x.version < AUDIO_LIBRARIES_VERSION)) {
      v45.exec(m.sql);
      v45.pragma(`user_version = ${m.version}`);
    }
    v45.pragma('foreign_keys = ON');
    v45
      .prepare(
        `UPDATE audio_stages SET mode = 'analyse', progress_json = '{"x":1}' WHERE stage = 4`,
      )
      .run();
    for (let i = 1; i <= 3; i++)
      v45
        .prepare(
          `INSERT INTO audio_files (id, root, rel_path, ext, kind, size, mtime_ms, dev, ino, nlink,
             sha256, first_seen_at, seen_at) VALUES (?, 'torrents', ?, '.m4b', 'audio', ?, 1, 1, ?, 1, ?, 1, 1)`,
        )
        .run(i, `B/${i}.m4b`, 100 * i, i, `sha${i}`);
    v45
      .prepare(
        `INSERT INTO audio_identity (analysis_id, file_id, class) VALUES ('a', 2, 'original')`,
      )
      .run();
    v45
      .prepare(
        `INSERT INTO audio_file_health (file_id, size, mtime_ms, header_ok, checked_at) VALUES (3, 300, 1, 1, 1)`,
      )
      .run();
    const before = {
      files: v45.prepare('SELECT * FROM audio_files ORDER BY id').all(),
      stages: v45.prepare('SELECT * FROM audio_stages ORDER BY stage').all(),
    };
    v45.close();
    const db = openCleanupDatabase(file);
    expect(db.pragma('user_version', { simple: true })).toBe(CLEANUP_SCHEMA_VERSION);
    const files = db.prepare('SELECT * FROM audio_files ORDER BY id').all() as Record<
      string,
      unknown
    >[];
    expect(files.map(({ library, ...rest }) => ({ library, rest }))).toEqual(
      before.files.map((r) => ({ library: 'japanese', rest: r })),
    );
    expect(db.prepare('SELECT * FROM audio_stages ORDER BY stage').all()).toEqual(before.stages);
    expect(db.pragma('foreign_key_check')).toEqual([]);
    expect(db.pragma('foreign_keys', { simple: true })).toBe(1);
    expect(listAudioStages(db, ENGLISH_AUDIO).map((s) => [s.stage, s.mode])).toEqual([
      [11, 'off'],
      [12, 'off'],
      [13, 'off'],
      [14, 'off'],
      [15, 'off'],
      // WP22b (cleanup.db 54): the English build and daily run.
      [16, 'off'],
      [17, 'off'],
      // English part H2 (cleanup.db 72): the English stage 8, Off.
      [18, 'off'],
    ]);
    // The same path in both libraries is two rows.
    db.prepare(
      `INSERT INTO audio_files (library, root, rel_path, ext, kind, size, mtime_ms, dev, ino, nlink,
         first_seen_at, seen_at) VALUES ('english', 'torrents', 'B/1.m4b', '.m4b', 'audio', 1, 1, 1, 9, 1, 1, 1)`,
    ).run();
    expect(db.prepare('SELECT COUNT(*) AS n FROM audio_files').get()).toEqual({ n: 4 });
    db.close();
  });
});

// ---------------------------------------------------------------------------------------
describe('two libraries in one cleanup.db', () => {
  it("keeps each library's stage rows: modes, progress and the refusals", () => {
    const db = freshDb();
    setAudioStageMode(db, stageRow(ENGLISH_AUDIO, 1), 'analyse');
    updateAudioStage(db, stageRow(ENGLISH_AUDIO, 1), { progress: { analysisId: 'en1' } });
    expect(getAudioStage(db, 11)).toMatchObject({ stage: 11, mode: 'analyse' });
    expect(getAudioStage(db, 1).mode).toBe('off');
    expect(getAudioStage(db, 1).progress).toEqual({});
    expect(() => setAudioStageMode(db, 11, 'on')).toThrow(/switched on/);
    // WP22b: the English library has stages 6 and 7 (On allowed); English part H2: and 8.
    expect(getAudioStage(db, 16)).toMatchObject({ stage: 16, mode: 'off' });
    setAudioStageMode(db, 16, 'on');
    expect(getAudioStage(db, 16).mode).toBe('on');
    expect(getAudioStage(db, 6).mode).toBe('off');
    expect(getAudioStage(db, 18)).toMatchObject({ stage: 18, mode: 'off' });
    expect(getAudioStage(db, 8).mode).toBe('off');
    expect(() => getAudioStage(db, 19)).toThrow(/No audiobook stage/);
    expect(listAudioStages(db).map((s) => s.stage)).toEqual([0, 1, 2, 3, 4, 5, 6, 7, 8]);
  });

  it("walks each library's roots into its own rows and never marks the other's gone", async () => {
    const db = freshDb();
    const base = makeTempDir('wp22a-roots');
    const ja = { torrents: path.join(base, 'jt'), library: path.join(base, 'jl') };
    const en = { torrents: path.join(base, 'et'), library: path.join(base, 'el') };
    put(ja.torrents, 'X/a.m4b', 'japanese a');
    put(ja.library, 'X/a.m4b', 'japanese a');
    put(en.torrents, 'X/a.m4b', 'english a, another file');
    put(en.torrents, 'Y/b.m4b', 'english b');
    put(en.library, 'Stephen King/It (1 of 2).m4b', 'english it 1');
    await walkRoots(db, ja, { library: 'japanese' });
    await walkRoots(db, en, { library: 'english', decodeNames: false });
    // A second English walk with a file gone marks only the English file.
    fs.rmSync(path.join(en.torrents, 'X', 'a.m4b'));
    await new Promise((r) => setTimeout(r, 10));
    await walkRoots(db, en, { library: 'english', decodeNames: false });
    const rows = db
      .prepare(
        'SELECT library, root, rel_path, gone_at IS NOT NULL AS gone FROM audio_files ORDER BY library, root, rel_path',
      )
      .all();
    expect(rows).toEqual([
      { library: 'english', root: 'library', rel_path: 'Stephen King/It (1 of 2).m4b', gone: 0 },
      { library: 'english', root: 'torrents', rel_path: 'X/a.m4b', gone: 1 },
      { library: 'english', root: 'torrents', rel_path: 'Y/b.m4b', gone: 0 },
      { library: 'japanese', root: 'library', rel_path: 'X/a.m4b', gone: 0 },
      { library: 'japanese', root: 'torrents', rel_path: 'X/a.m4b', gone: 0 },
    ]);
  });

  it("finds each library's copies by hashing only its own files", async () => {
    const db = freshDb();
    const base = makeTempDir('wp22a-s1');
    const en = { torrents: path.join(base, 'et'), library: path.join(base, 'el') };
    put(en.torrents, 'King/Carrie.m4b', 'carrie audio bytes');
    put(en.library, 'Stephen King/Carrie.m4b', 'carrie audio bytes');
    const s1 = new AudioStage1({ db, roots: en, lock: new DiskLock(5), library: ENGLISH_AUDIO });
    s1.restart();
    while (!(await s1.step(() => false)));
    const p = s1.progress()!;
    expect(p.counts).toMatchObject({ 'library.copy': 1, 'torrents.original': 1 });
    expect(getAudioStage(db, 1).progress).toEqual({});
    expect(
      db.prepare(`SELECT COUNT(*) AS n FROM audio_identity WHERE library = 'english'`).get(),
    ).toEqual({ n: 2 });
  });

  it("lists only each library's own files on the Files lists", async () => {
    const db = freshDb();
    const base = makeTempDir('wp22a-files');
    const ja = { torrents: path.join(base, 'jt'), library: path.join(base, 'jl') };
    const en = { torrents: path.join(base, 'et'), library: path.join(base, 'el') };
    put(ja.torrents, 'X/broken.m4b', 'japanese broken');
    put(ja.library, 'X/ok.m4b', 'japanese ok');
    put(en.torrents, 'Y/broken.m4b', 'english broken');
    put(en.library, 'Y/ok.m4b', 'english ok');
    await walkRoots(db, ja, { library: 'japanese' });
    await walkRoots(db, en, { library: 'english', decodeNames: false });
    db.prepare(
      `INSERT INTO audio_file_health (file_id, size, mtime_ms, header_ok, error, checked_at)
       SELECT id, size, 0, 0, 'unreadable', 0 FROM audio_files WHERE rel_path LIKE '%broken%'`,
    ).run();
    const files = (library: typeof ENGLISH_AUDIO) =>
      (
        AudioCleanupService.prototype.files.call(
          { db, stage1: null, library } as never,
          'unreadable',
        ) as { total: number; items: { rel_path: string }[] }
      ).items.map((i) => i.rel_path);
    expect(files(JAPANESE_AUDIO)).toEqual(['X/broken.m4b']);
    expect(files(ENGLISH_AUDIO)).toEqual(['Y/broken.m4b']);
  });

  it('gives the disk to the other library first, as to Calibre', async () => {
    const base = new DiskLock(5);
    let other: string | null = "the Japanese library's stage 1";
    const view = yieldingLock(base, () => other);
    expect(view.calibreBusy()).toBe(true);
    expect(view.tryAcquire('en1', 'audio')).toBe(false);
    const got = view.acquire('en1', 'audio');
    await new Promise((r) => setTimeout(r, 30));
    expect(base.holds('en1')).toBe(false);
    other = null;
    expect(await got).toBe(true);
    expect(view.shouldYield('en1')).toBe(false);
    other = "the Japanese library's stage 3";
    expect(view.shouldYield('en1')).toBe(true);
    view.release('en1');
    expect(base.state().holder).toBeNull();
  });
});

// ---------------------------------------------------------------------------------------
describe('the routes pick the library', () => {
  let server: http.Server | null = null;
  afterEach(() => {
    server?.close();
    server = null;
  });

  it('?library=english reaches the English service; the ebook pass is refused there', async () => {
    const calls: string[] = [];
    const fake = (name: string) =>
      ({
        status: () => ({ library: name }),
        statusSliced: async () => ({ library: name }),
        warmLinks: () => undefined,
        reanalyse: (n: number) => calls.push(`${name}:analyse:${n}`),
      }) as never;
    const app = express();
    app.use(express.json());
    app.use(
      '/api/v1',
      createCleanupRouter({
        service: null,
        audio: fake('japanese'),
        audioLibraries: { english: fake('english') },
      }),
    );
    app.use(errorHandler);
    server = app.listen(0);
    const port = (server.address() as AddressInfo).port;
    const get = async (p: string) => {
      const r = await fetch(`http://127.0.0.1:${port}/api/v1${p}`);
      return { status: r.status, body: (await r.json()) as Record<string, unknown> };
    };
    expect((await get('/cleanup/audio/status')).body).toMatchObject({
      library: 'japanese',
      libraries: ['japanese', 'english'],
    });
    expect((await get('/cleanup/audio/status?library=english')).body).toMatchObject({
      library: 'english',
    });
    expect((await get('/cleanup/audio/status?library=klingon')).status).toBe(400);
    // WP22b: the build, switch and daily run are the English library's too; stage 8 is not.
    expect((await get('/cleanup/audio/ebooks?library=english')).status).toBe(400);
    const r = await fetch(
      `http://127.0.0.1:${port}/api/v1/cleanup/audio/stages/2/analyse?library=english`,
      {
        method: 'POST',
      },
    );
    expect(r.status).toBe(200);
    expect(calls).toEqual(['english:analyse:2']);
  });
});

// ---------------------------------------------------------------------------------------
describe('the fetch container 1.6.0 and the queue', () => {
  it('allows Audible US and UK and is version 1.6.0 or later (1.7.0: manga part C)', () => {
    expect(versionAtLeast(FETCHER_VERSION, '1.6.0')).toBe(true);
    expect(allowedUrl('https://api.audible.com/1.0/catalog/products/B002V0QCYU')).not.toBeNull();
    expect(allowedUrl('https://api.audible.co.uk/1.0/catalog/products?title=x')).not.toBeNull();
    expect(allowedUrl('https://www.audible.com/pd/x')).toBeNull();
  });

  it('gives the Audible US and UK requests only to fetcher 1.6.0 or later', () => {
    const db = freshDb();
    const q = new FetchQueue(db, makeTempDir('wp22a-cache'), () => getSettings(db).fetch);
    q.enqueue(
      { site: 'audible-us', key: 'k1', url: 'https://api.audible.com/1.0/x', accept: '*/*' },
      null,
    );
    q.enqueue(
      { site: 'audible', key: 'k2', url: 'https://api.audible.co.jp/1.0/x', accept: '*/*' },
      null,
    );
    const older = q.claim(Date.now(), 0, '1.5.0').requests.map((r) => r.site);
    expect(older).toEqual(['audible']);
    const newer = q.claim(Date.now() + 60_000, 0, '1.6.0').requests.map((r) => r.site);
    expect(newer).toContain('audible-us');
  });
});

describe('WP22a units from the live rehearsal (U2b, U2c)', () => {
  it('joins files whose names mark nothing by their title tags (Mistborn 3 GraphicAudio)', () => {
    const g = englishFolderGroups(
      ['MISTBORN0302', 'MISTBORN0301', 'MISTBORN0303'].map((name, i) => ({
        name,
        seconds: 26000,
        disc: null,
        tagTitle: `Mistborn 3 - The Hero of Ages (${[2, 1, 3][i]} of 3)`,
      })),
      120,
      60,
      3,
    );
    expect(g).toHaveLength(1);
    expect(g[0].kind).toBe('parts');
    expect(g[0].files).toEqual([1, 0, 2]);
    expect(g[0].title).toBe('Mistborn 3 - The Hero of Ages');
  });
  it('leaves files apart when their tags are different books', () => {
    const g = englishFolderGroups(
      [
        { name: 'Carrie', seconds: 26000, disc: null, tagTitle: 'Carrie' },
        { name: 'Cujo', seconds: 40000, disc: null, tagTitle: 'Cujo' },
      ],
      120,
      60,
      3,
    );
    expect(g.map((x) => x.kind)).toEqual(['single', 'single']);
  });
  it('joins sibling folders that are the parts 1..N of one book, and nothing else', () => {
    const names = [
      'Mistborn 1 - The Final Empire (2 of 3)',
      'Mistborn 1 - The Final Empire (1 of 3)',
      'Mistborn 1 - The Final Empire (3 of 3)',
      'Other (1 of 2)',
      'Extras',
    ];
    expect(siblingFolderParts(names)).toEqual([[1, 0, 2]]);
    expect(siblingFolderParts(['A (1 of 3)', 'A (3 of 3)'])).toEqual([]);
  });
});

describe('WP22a stage 2 on the database (U2b, U2c)', () => {
  it('joins full-length files by their title tags and sibling part folders into one book', async () => {
    const { AudioStage2 } = await import('../src/cleanup/audio/stage2-books');
    const db = freshDb();
    const fileRow = db.prepare(
      `INSERT INTO audio_files (id, library, root, rel_path, ext, kind, size, mtime_ms, dev, ino,
         nlink, first_seen_at, seen_at) VALUES (?, 'english', 'torrents', ?, '.mp3', 'audio', 1, 1, 1, ?, 1, 1, 1)`,
    );
    const health = db.prepare(
      `INSERT INTO audio_file_health (file_id, size, mtime_ms, duration, tags_json, checked_at)
       VALUES (?, 1, 1, ?, ?, 1)`,
    );
    const book = db.prepare(
      `INSERT INTO audio_books (id, analysis_id, book_key, root, unit_rel_path, unit_kind, source,
         name_raw, file_count, library) VALUES (?, 'a', ?, 'torrents', ?, 'folder', 'other', ?, ?, 'english')`,
    );
    const link = db.prepare(
      'INSERT INTO audio_book_files (book_id, file_id, position, disc) VALUES (?, ?, ?, NULL)',
    );
    // Mistborn 3: names mark nothing, the title tags mark the parts; each file full length.
    const m3 = 'GA/Mistborn 03';
    book.run(1, `en:torrents:${m3}`, m3, 'Mistborn 03', 3);
    for (const n of [1, 2, 3]) {
      fileRow.run(n, `${m3}/MISTBORN030${n}.mp3`, n);
      health.run(n, 26000, JSON.stringify({ title: `Mistborn 3 - The Hero of Ages (${n} of 3) ` }));
      link.run(1, n, n - 1);
    }
    // Mistborn 1: three sibling folders "(N of 3)" of short files, nothing else in the parent.
    const m1 = 'GA/1 Mistborn - The Final Empire';
    for (const n of [1, 2, 3]) {
      const dir = `${m1}/Mistborn 1 - The Final Empire (${n} of 3)`;
      book.run(10 + n, `en:torrents:${dir}`, dir, `Mistborn 1 - The Final Empire (${n} of 3)`, 2);
      for (const k of [1, 2]) {
        const id = 100 + n * 10 + k;
        fileRow.run(id, `${dir}/P0${k}.mp3`, id);
        health.run(id, 3600, '{}');
        link.run(10 + n, id, k - 1);
      }
    }
    const self = {
      deps: { db },
      library: ENGLISH_AUDIO,
      namedParts: new Set<number>(),
      groupReasons: new Map(),
    };
    const p = { analysisId: 'a' } as never;
    (
      AudioStage2.prototype as unknown as {
        groupEnglishFolders: (this: unknown, p: unknown, f: number, m: number, c: number) => void;
      }
    ).groupEnglishFolders.call(self, p, 120, 60, 3);
    const books = db
      .prepare('SELECT book_key, unit_rel_path, file_count FROM audio_books ORDER BY book_key')
      .all();
    expect(books).toEqual([
      { book_key: `en:torrents:${m1}`, unit_rel_path: m1, file_count: 6 },
      { book_key: `en:torrents:${m3}`, unit_rel_path: m3, file_count: 3 },
    ]);
  });
});

describe('WP22a stop 1: an English library never takes a translation', () => {
  const rec = (language: string | undefined) => ({
    source: 'audible-uk' as const,
    id: 'B00TVP8DNQ',
    title: 'The Stand',
    subtitle: 'Das letzte Gefecht',
    authors: ['Stephen King'],
    narrators: ['David Nathan'],
    seconds: 3249 * 60,
    publisher: null,
    releaseDate: null,
    series: [],
    extra: language === undefined ? {} : { language },
  });
  it('names the language of a non-English record only', () => {
    expect(foreignLanguage(rec('german'))).toBe('german');
    expect(foreignLanguage(rec('english'))).toBeNull();
    expect(foreignLanguage(rec('en-GB'))).toBeNull();
    expect(foreignLanguage(rec(undefined))).toBeNull();
  });
  it("fails the German edition's title check although its length agrees", () => {
    const unit = {
      title: 'The Stand',
      otherTitles: [],
      seriesTitles: [],
      authors: ['Stephen King'],
      narrators: [],
      volume: null,
      drama: null,
      seconds: 3248 * 60,
      files: 5,
      titleBracket: null,
      fullTitle: 'The Stand',
    };
    const m = {
      titleScore: 0.8,
      titleMinChars: 3,
      titleMinShare: 0.25,
      runtimeMinutes: 2,
    } as never;
    const ev = evaluateEn(unit as never, rec('german') as never, m);
    expect(ev.pass).toBe(false);
    expect(ev.checks.title.detail).toBe('the record is the german edition');
    expect(evaluateEn(unit as never, rec('english') as never, m).checks.title.ok).toBe(true);
  });
});

describe('WP22a stop 1: same production with a genre line', () => {
  it("drops a trailing genre line from the titles it compares, never an edition's words", () => {
    const base = {
      authors: ['Terry Pratchett'],
      narrators: ['Michael Fenton Stevens', 'Stephen Briggs'],
      publisher: null,
      releaseDate: null,
      series: [],
      extra: {},
    };
    const us = {
      ...base,
      source: 'audible-us' as const,
      id: 'B018GXCNZ2',
      title: 'Judgment Day',
      subtitle: 'Science of Discworld IV: A Novel',
      seconds: 737 * 60,
    };
    const uk = {
      ...base,
      source: 'audible-uk' as const,
      id: 'B00CAXOQKK',
      title: 'The Science of Discworld IV',
      subtitle: 'Judgement Day',
      seconds: 735 * 60,
    };
    expect(sameProduction(us, uk)).toBe(true);
    const bt = { ...us, id: 'B0BT', title: 'Judgment Day: Booktrack Edition', subtitle: null };
    expect(sameProduction(bt, { ...uk, subtitle: null, title: 'Judgment Day' })).toBe(false);
  });
});

describe('WP22a stop 1: another edition lends its series (the user)', () => {
  const rec = (o: Partial<StoreRecord>): StoreRecord => ({
    source: 'audible-us',
    id: 'B0BRIGGS05',
    title: 'Sourcery',
    subtitle: 'Discworld, Book 5',
    authors: ['Terry Pratchett'],
    narrators: ['Stephen Briggs'],
    seconds: 400 * 60,
    publisher: 'Isis',
    releaseDate: null,
    series: [
      { name: 'Discworld', sequence: '5', sort: null, id: 'S1' },
      { name: 'Discworld: Rincewind', sequence: '3', sort: null, id: 'S2' },
    ],
    extra: { format_type: 'unabridged', language: 'english' },
    ...o,
  });
  const facts = (o: object) =>
    ({
      title: 'Sourcery',
      otherTitles: ['Discworld'],
      seriesTitles: [],
      authors: [],
      narrators: ['Nigel Planer'],
      volume: '5',
      drama: null,
      seconds: 500 * 60,
      files: 10,
      titleBracket: null,
      fullTitle: 'Sourcery',
      ...o,
    }) as never;
  it('lends from the same title in the folder series with the same number', () => {
    expect(pickLender(facts({}), null, [rec({})]).rec?.id).toBe('B0BRIGGS05');
  });
  it('refuses another number, another author, an abridged or a foreign record', () => {
    expect(pickLender(facts({ volume: '6' }), null, [rec({})]).rec).toBeNull();
    // Another author: refused unless the folder's series and the printed number prove the book.
    expect(
      pickLender(facts({ authors: ['Jonathan Bossenger'], volume: null }), null, [rec({})]).rec,
    ).toBeNull();
    expect(
      pickLender(facts({ authors: ['Jonathan Bossenger'], otherTitles: [] }), null, [rec({})]).rec,
    ).toBeNull();
    expect(
      pickLender(facts({}), null, [rec({ extra: { format_type: 'abridged' } })]).rec,
    ).toBeNull();
    expect(pickLender(facts({}), null, [rec({ extra: { language: 'german' } })]).rec).toBeNull();
    expect(pickLender(facts({ otherTitles: [] }), null, [rec({})]).rec).toBeNull();
  });
  it("the fullest edition lends when its series hold every other edition's", () => {
    const penguin = rec({
      id: 'B0C6R933XT',
      series: [{ name: 'Discworld', sequence: '5', sort: null, id: 'S1' }],
    });
    expect(pickLender(facts({}), null, [penguin, rec({})]).rec?.id).toBe('B0BRIGGS05');
  });
  it('lends nothing when two editions disagree, and prefers US when they agree', () => {
    const other = rec({
      id: 'B0OTHER',
      // a sub-series the first edition lacks: neither list holds the other
      series: [
        { name: 'Discworld', sequence: '5', sort: null, id: 'S1' },
        { name: 'Discworld: Wizards', sequence: '2', sort: null, id: 'S3' },
      ],
    });
    const r = pickLender(facts({}), null, [rec({}), other]);
    expect(r.rec).toBeNull();
    expect(r.note).toMatch(/disagree/);
    const uk = rec({ source: 'audible-uk', id: 'B0UK' });
    expect(pickLender(facts({}), null, [uk, rec({})]).rec?.id).toBe('B0BRIGGS05');
  });
  it('reads people only as authors ("GraphicAudio" is none) and a folder series inside the store one', () => {
    const kramer = rec({
      id: 'B0KRAMER4',
      title: 'The Alloy of Law',
      subtitle: 'A Mistborn Novel',
      authors: ['Brandon Sanderson'],
      series: [
        { name: 'The Mistborn Saga', sequence: '4', sort: null, id: 'M' },
        { name: 'The Cosmere', sequence: '', sort: null, id: 'C' },
      ],
    });
    const ga = facts({
      title: 'The Alloy of Law',
      otherTitles: ['Mistborn'],
      authors: ['GraphicAudio'],
      volume: '4',
    });
    expect(pickLender(ga, null, [kramer]).rec?.id).toBe('B0KRAMER4');
  });
});

describe('WP22a stop 1: lenders, second look', () => {
  const discworld = (o: Partial<StoreRecord>): StoreRecord => ({
    source: 'audible-us',
    id: 'B09LZ1JBL7',
    title: 'Sourcery',
    subtitle: 'Discworld, Book 5',
    authors: ['Terry Pratchett'],
    narrators: ['Stephen Briggs'],
    seconds: 400 * 60,
    publisher: null,
    releaseDate: null,
    series: [
      { name: 'Discworld', sequence: '5', sort: null, id: 'S1' },
      { name: 'Discworld: Rincewind', sequence: '3', sort: null, id: 'S2' },
    ],
    extra: { format_type: 'unabridged', language: 'english' },
    ...o,
  });
  const facts = (o: object) =>
    ({
      title: 'Sourcery',
      otherTitles: ['Discworld', 'DW05 SOURCERY by Terry Pratchett'],
      seriesTitles: [],
      authors: ['Nigel Planer'],
      narrators: [],
      volume: '5',
      drama: null,
      seconds: 500 * 60,
      files: 10,
      titleBracket: null,
      fullTitle: 'Sourcery',
      ...o,
    }) as never;
  it('a narrator read as the author: the folder series and the printed number prove the book', () => {
    expect(pickLender(facts({}), null, [discworld({})]).rec?.id).toBe('B09LZ1JBL7');
    // without the number the author guard holds
    expect(pickLender(facts({ volume: null }), null, [discworld({})]).rec).toBeNull();
  });
  it('a name "1 Mistborn - The Final Empire" gives its title and its series', () => {
    const kramer = discworld({
      id: 'B002UZMLXM',
      title: 'Mistborn',
      subtitle: 'The Final Empire',
      authors: ['Brandon Sanderson'],
      series: [
        { name: 'The Mistborn Saga', sequence: '1', sort: null, id: 'M' },
        { name: 'The Cosmere', sequence: '', sort: null, id: 'C' },
      ],
    });
    const f = facts({
      title: '1 Mistborn - The Final Empire',
      otherTitles: ['Mistborn 1 - The Final Empire'],
      authors: [],
      volume: null,
    });
    expect(pickLender(f, null, [kramer]).rec?.id).toBe('B002UZMLXM');
  });
});

describe('WP22a stop 2: the live run takes over the rehearsal', () => {
  it("takes the English library's files, hashes, checks and cached comparisons, not the Japanese", () => {
    const rehearsal = freshDb();
    const now = Date.now();
    const file = rehearsal.prepare(
      `INSERT INTO audio_files (library, root, rel_path, ext, kind, size, mtime_ms, dev, ino, nlink,
         sha256, hashed_at, first_seen_at, seen_at)
       VALUES (?, 'torrents', ?, '.m4b', 'audio', 100, 5, 1, ?, 1, ?, ?, ?, ?)`,
    );
    const en = Number(
      file.run('english', 'Stephen King/It.m4b', 7, 'abc', now, now, now).lastInsertRowid,
    );
    file.run('japanese', '本/本.m4b', 8, 'def', now, now, now);
    rehearsal
      .prepare(
        `INSERT INTO audio_file_health (file_id, size, mtime_ms, header_ok, duration, checked_ms, checked_at)
         VALUES (?, 100, 5, 1, 3600, 10, ?)`,
      )
      .run(en, now);
    rehearsal
      .prepare(
        `INSERT INTO audio_fingerprints (win_key, files_sig, items, made_at) VALUES ('w1', 's', 0, ?)`,
      )
      .run(now);
    const dir = makeTempDir('wp22a-take');
    const copy = path.join(dir, 'cleanup.db');
    rehearsal.prepare('VACUUM INTO ?').run(copy);
    const live = freshDb();
    const out = importDryRun(live, copy, 'english');
    expect(out).toMatchObject({ files: 1, hashes: 1, checks: 1, cached: 1 });
    const rows = live.prepare('SELECT library, rel_path, sha256 FROM audio_files').all();
    expect(rows).toEqual([{ library: 'english', rel_path: 'Stephen King/It.m4b', sha256: 'abc' }]);
    expect(live.prepare('SELECT COUNT(*) AS n FROM audio_file_health').get()).toEqual({ n: 1 });
    expect(live.prepare('SELECT COUNT(*) AS n FROM audio_fingerprints').get()).toEqual({ n: 1 });
  });
});

describe('WP22a stop 2: a Calibre stage held entirely by paused fields does not hold the disk', () => {
  it('stage 5 On with changes left that its planner holds is not "between batches"', async () => {
    const { env, setup } = await makeCleanupEnv();
    try {
      await setup();
      const db = env.cleanupDb;
      db.prepare(
        `UPDATE stages SET mode = 'on', state = 'ready', progress_json = ? WHERE stage = 5`,
      ).run(JSON.stringify({ analysisId: 'a5', phase: 'done' }));
      db.prepare(
        `INSERT INTO proposed_changes (stage, library_id, calibre_id, calibre_uuid, field, source,
           class, state, analysis_id, created_at, updated_at)
         VALUES (5, ?, 1, 'u1', 'tags', 'rules', 'auto', 'proposed', 'a5', 0, 0)`,
      ).run(env.libraryId());
      expect(env.service.calibreApplying()).toBe('Calibre stage 5 (between batches)');
      // The planner's last answer for the library: every change left is held by a paused field.
      (env.service as unknown as { lp(t: string): { waiting5: string | null } }).lp(
        env.libraryId(),
      ).waiting5 = EVERY_FIELD_PAUSED;
      expect(env.service.calibreApplying()).toBeNull();
      // Waiting for stage 4's analysis and AI check: nothing read either (2026-12-02, run 19).
      (env.service as unknown as { lp(t: string): { waiting5: string | null } }).lp(
        env.libraryId(),
      ).waiting5 = WAITING_FOR_STAGE4;
      expect(env.service.calibreApplying()).toBeNull();
      // A field resumes: the planner writes again and the stage holds the disk as before.
      (env.service as unknown as { lp(t: string): { waiting5: string | null } }).lp(
        env.libraryId(),
      ).waiting5 = 'A batch is being applied';
      expect(env.service.calibreApplying()).toBe('Calibre stage 5 (between batches)');
    } finally {
      await env.close();
    }
  });
});

describe('WP22a stop 2: the US record lends, as the user chose (no "Wizarding World")', () => {
  const base = {
    authors: ['J.K. Rowling'],
    narrators: ['Stephen Fry'],
    seconds: 723 * 60,
    publisher: null,
    releaseDate: null,
    extra: { format_type: 'unabridged', language: 'english' },
  };
  const us: StoreRecord = {
    ...base,
    source: 'audible-us',
    id: 'B0D1CW8W56',
    title: 'Harry Potter and the Prisoner of Azkaban',
    subtitle: null,
    series: [
      {
        name: 'Harry Potter (Narrated by Stephen Fry)',
        sequence: '3',
        sort: '3',
        id: 'B0D22KHBM5',
      },
    ],
  };
  const uk: StoreRecord = {
    ...base,
    source: 'audible-uk',
    id: 'B017WGLLXO',
    title: 'Harry Potter and the Prisoner of Azkaban',
    subtitle: null,
    series: [
      { name: 'Wizarding World', sequence: '3', sort: '3', id: 'B07CMBYBM8' },
      { name: 'Harry Potter', sequence: '3', sort: '3', id: 'B0182T3A0C' },
    ],
  };
  const facts = {
    title: 'Harry Potter and the Prisoner of Azkaban',
    otherTitles: ['Harry Potter (by J.K. Rowling) - The Complete Story (read by Stephen Fry) [V0]'],
    seriesTitles: [],
    authors: ['Stephen Fry'],
    narrators: ['J.K. Rowling'],
    volume: '3',
    drama: null,
    seconds: 723 * 60,
    files: 22,
    titleBracket: null,
    fullTitle: 'Harry Potter and the Prisoner of Azkaban',
  } as never;
  it('reads "Harry Potter (Narrated by Stephen Fry)" as the series "Harry Potter"', () => {
    expect(seriesNameEn('Harry Potter (Narrated by Stephen Fry)')).toBe('Harry Potter');
    expect(seriesNameEn('Discworld (abridged)')).toBe('Discworld');
    expect(seriesNameEn('Wizarding World')).toBe('Wizarding World');
  });
  it('the US record of the same reading lends, not the UK one with its umbrella series', () => {
    expect(pickLender(facts, null, [uk, us]).rec?.id).toBe('B0D1CW8W56');
  });
});

describe("WP22a: the English library's own stage-4 rules version", () => {
  it('leaves the Japanese key byte-identical and gives the English its own', () => {
    const s = getSettings(freshDb()).audiobooks;
    expect(stage4SettingsKey(s, JAPANESE_AUDIO)).toBe(stage4SettingsKey(s));
    expect(stage4SettingsKey(s, ENGLISH_AUDIO)).not.toBe(stage4SettingsKey(s));
  });
});

describe('WP22a stop 2: one production on both stores is the US record, also for the models', () => {
  const base = {
    authors: ['J.K. Rowling'],
    narrators: ['Stephen Fry'],
    seconds: 723 * 60,
    publisher: 'Pottermore Publishing',
    releaseDate: null,
    extra: { format_type: 'unabridged', language: 'english' },
  };
  const us: StoreRecord = {
    ...base,
    source: 'audible-us',
    id: 'B0D1CW8W56',
    title: 'Harry Potter and the Prisoner of Azkaban (Narrated by Stephen Fry)',
    subtitle: null,
    series: [
      { name: 'Harry Potter (Narrated by Stephen Fry)', sequence: '3', sort: '3', id: 'S1' },
    ],
  };
  const uk: StoreRecord = {
    ...base,
    source: 'audible-uk',
    id: 'B017WGLLXO',
    title: 'Harry Potter and the Prisoner of Azkaban, Book 3',
    subtitle: null,
    series: [
      { name: 'Wizarding World', sequence: '3', sort: '3', id: 'S2' },
      { name: 'Harry Potter', sequence: '3', sort: '3', id: 'S3' },
    ],
  };
  const seed = (english: boolean) => {
    const db = freshDb();
    seedStage4(db, [
      {
        key: 'u:hp3',
        name: 'Book 3 - Harry Potter and the Prisoner of Azkaban',
        path: 'Harry Potter/Book 3 - Harry Potter and the Prisoner of Azkaban/Chapter 01.mp3',
        minutes: 723,
        cls: 'review',
        reason: 'author',
        record: us,
        candidates: [{ record: uk, verdict: 'pass' }],
      },
    ]);
    if (english)
      db.prepare(
        "UPDATE audio_online_units SET inputs_json = json_set(inputs_json, '$.en', json(?))",
      ).run(JSON.stringify({ names: { title: 'x', series: null }, searchAuthor: null }));
    const u = EvidenceBuilder.units(db, 's4-test')[0];
    return new EvidenceBuilder(db).build(u);
  };

  it('knows the US and UK titles of one production ("(Narrated by …)", ", Book 3")', () => {
    expect(productionTitleKey(us.title)).toBe(productionTitleKey(uk.title));
    expect(sameProduction(us, uk)).toBe(true);
    expect(storeTitleFacts(us.title).title).toBe('Harry Potter and the Prisoner of Azkaban');
    // Another book of the series is not the same production.
    expect(
      sameProduction(us, { ...uk, title: 'Harry Potter and the Goblet of Fire, Book 4' }),
    ).toBe(false);
  });

  it('the English evidence shows the models no UK twin and no store narrator mark', () => {
    const ev = seed(true);
    expect(ev.candidates.map((c) => c.record.id)).toEqual(['audible-us:B0D1CW8W56']);
    expect(ev.record?.title).toBe('Harry Potter and the Prisoner of Azkaban');
    expect(ev.record?.series.map((x) => x.name)).toEqual(['Harry Potter']);
  });

  it('a Japanese evidence record stays as it was', () => {
    const ev = seed(false);
    expect(ev.candidates.map((c) => c.record.id)).toEqual([
      'audible-us:B0D1CW8W56',
      'audible-uk:B017WGLLXO',
    ]);
    expect(ev.record?.title).toBe(us.title);
  });
});

describe('WP22a stop 2: stage 5 starts over when stage 4 decides again', () => {
  const run = (s5: Record<string, unknown> | null, s4Rules: string | null) => {
    const db = freshDb();
    setAudioStageMode(db, 4, 'analyse');
    setAudioStageMode(db, 5, 'analyse');
    updateAudioStage(db, 4, {
      progress: { analysisId: 'a4', phase: 'done', error: null, rulesKey: s4Rules },
    });
    let p = s5 ? { ...s5 } : null;
    const calls: string[] = [];
    const stage5 = {
      prof: {},
      progress: () => p,
      noteStage4Rules: (k: string | null) => {
        calls.push(`note:${k}`);
        if (p) p = { ...p, stage4Rules: k };
      },
      restart: (k?: string | null) => {
        calls.push(`restart:${k}`);
        p = { analysisId: 'a5new', phase: 'evidence', stage4Id: null, stage4Rules: k };
        return p;
      },
      refreshGate: () => calls.push('gate'),
    };
    const self = {
      db,
      stage5,
      running5: null,
      r: (n: number) => n,
      log: (m: string) => calls.push(`log:${m}`),
      run5: (id: string, k: string | null) => calls.push(`run5:${id}:${k}`),
      waiting5Text: () => 'Analysing',
      held: () => false,
    };
    (AudioCleanupService.prototype as unknown as { round5(this: unknown): void }).round5.call(self);
    return calls;
  };
  const done = { analysisId: 'a5', phase: 'done', stage4Id: 'a4', error: null };

  it('starts over when stage 4 decided again with other rules', () => {
    const calls = run({ ...done, stage4Rules: 'old' }, 'new');
    expect(calls).toContain('restart:new');
    expect(calls).toContain('run5:a4:new');
  });

  it('only records the key on an analysis made before it was kept (no restart at the deploy)', () => {
    const calls = run({ ...done }, 'k1');
    expect(calls).toContain('note:k1');
    expect(calls.some((c) => c.startsWith('restart'))).toBe(false);
  });

  it('leaves a finished analysis alone when stage 4 is as it was', () => {
    const calls = run({ ...done, stage4Rules: 'k1' }, 'k1');
    expect(calls.some((c) => c.startsWith('restart') || c.startsWith('run5'))).toBe(false);
  });
});

describe('names and records with something in front of the title', () => {
  it('a shelf year or a short code goes; a title that is one stays', () => {
    expect(withoutShelfMark('1988 - The Long Road')).toBe('The Long Road');
    expect(withoutShelfMark('AB2 - The Second Gate')).toBe('The Second Gate');
    for (const t of [
      '1984',
      '1984 - 1985',
      'The Long Road',
      'Catch 22 - A Novel',
      '300 - Spartans',
    ])
      expect(withoutShelfMark(t)).toBeNull();
  });

  it("the record's own series and number go from its title, nothing else", () => {
    const s = [{ name: 'The Dark Gate', sequence: '3' }];
    expect(withoutSeriesInFront('The Dark Gate III: The Dry Lands', s)).toBe('The Dry Lands');
    expect(withoutSeriesInFront('Dark Gate, Book 3: The Dry Lands', s)).toBe('The Dry Lands');
    expect(withoutSeriesInFront('Dark Gate 3 - The Dry Lands', s)).toBe('The Dry Lands');
    for (const t of [
      'The Dark Gate IV: The Dry Lands',
      'Henry III: The Dry Lands',
      'The Dark Gate',
    ])
      expect(withoutSeriesInFront(t, s)).toBe(t);
    expect(withoutSeriesInFront('The Dark Gate III: The Dry Lands', [])).toContain('III');
  });

  it('a podcast is never the recording, even with the title and length right', () => {
    const r = rec({ extra: { content_type: 'Podcast' } });
    expect(evaluateEn(facts, r, M).failed).toEqual(['author']);
  });
});
