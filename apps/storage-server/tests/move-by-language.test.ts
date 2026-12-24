/**
 * Move books by language (move-by-language.md): the language rule, cleanup.db 73, the pass in a
 * Japanese library with an English one beside it (read, decide, review, spot check, the move batch
 * through the manga move's steps, the reader keeping the same book, the book's own state following
 * it, Undo), the new arrivals' plan, English stage 5's respelling of Japanese labels and the
 * sidecar's columns. The sidecar's side is played by the test through the HTTP API; the Calibre
 * writes it would make are simulated on the fixtures. The reader's language read is a stand-in
 * (one test runs the real words bundle on a small EPUB).
 */
import { createHash } from 'crypto';
import fs from 'fs';
import os from 'os';
import path from 'path';
import request from 'supertest';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import './helpers/step-counts';
import { type MoveContext, MoveWorker, missingColumns } from '../../cleanup-apply/src/move';
import { listLibraries, updateLibrary } from '../src/calibre/libraries';
import { initCleanupDatabase } from '../src/cleanup/cleanup-db';
import { MOVE_STAGE } from '../src/cleanup/field-stages';
import { isMangaLibrary } from '../src/cleanup/format-gate';
import { findCalibreSource } from '../src/cleanup/handoff';
import {
  getLangMoveState,
  saveLangMoveProgress,
  setLangMoveMode,
} from '../src/cleanup/move/lang-state';
import {
  countScript,
  decideLanguage,
  titleKey,
  type ScriptCounts,
} from '../src/cleanup/move/language';
import { getSettings, updateSettings } from '../src/cleanup/settings';
import { enTagChange } from '../src/cleanup/stage5/en/decide';
import { enLabelOfJa } from '../src/cleanup/stage5/en/labels';
import { Stage3Worker, type Stage3Reader } from '../src/counts/book-text-worker';
import type { ScriptResult } from '../src/counts/book-text-child';
import type { LibraryFixture } from './helpers/calibre-fixture';
import { type CleanupEnv, healthyHeartbeat, makeCleanupEnv } from './helpers/cleanup-env';
import { makeTempDir } from './helpers/spawn-server';
import { makeTextEpub } from './helpers/stage3-fixture';

const sha = (b: Buffer) => createHash('sha256').update(b).digest('hex');
const S = getSettings(initCleanupDatabase(makeTempDir('mbl-s-')).db as never).langMove;

const counts = (over: Partial<ScriptCounts>): ScriptCounts => ({
  kana: 0,
  kanji: 0,
  latin: 0,
  hangul: 0,
  latinWords: 0,
  commonWords: 0,
  ...over,
});
const english = (letters = 100_000, ja = 0) =>
  counts({ latin: letters - ja, kana: ja, latinWords: letters / 5, commonWords: letters / 10 });
const input = (c: ScriptCounts, over: Partial<Parameters<typeof decideLanguage>[0]> = {}) => ({
  counts: c,
  marked: [],
  pictureBook: false,
  hasTarget: true,
  sameTitleInTarget: false,
  ...over,
});

describe('the language rule', () => {
  it('counts letters by script, English words and samples from the middle', () => {
    const c = countScript(['The', 'cat', 'sat', 'on', 'the', 'mat', 'これは', '日本語', 'です']);
    expect({ ...c, sampleEn: '', sampleJa: '' }).toMatchObject({
      kana: 5,
      kanji: 3,
      latin: 17,
      hangul: 0,
      latinWords: 6,
    });
    expect(c.commonWords).toBe(3); // the, on, the
    expect(c.sampleEn).toBe('the mat'); // from the middle word on
    expect(c.sampleJa).toBe('これは日本語です');
    expect(countScript(['한국어', 'abc']).hangul).toBe(3);
  });

  it('moves English, reviews mixed and little text and a title there, keeps Japanese and pictures', () => {
    const d = (c: ScriptCounts, over = {}) => decideLanguage(input(c, over), S);
    expect(d(english())).toMatchObject({ outcome: 'move', reason: 'english' });
    // Under 0.5 % Japanese moves; 0.5-20 % is reviewed; above stays.
    expect(d(english(100_000, 400)).outcome).toBe('move');
    expect(d(english(100_000, 600))).toMatchObject({ outcome: 'review', reason: 'bilingual' });
    expect(d(english(100_000, 30_000))).toMatchObject({ outcome: 'stays', reason: 'japanese' });
    // Marked English in Calibre: reviewed up to 50 %.
    expect(d(english(100_000, 30_000), { marked: ['eng'] }).reason).toBe('bilingual');
    expect(d(english(100_000, 60_000), { marked: ['eng'] }).reason).toBe('japanese');
    expect(d(english(4_000))).toMatchObject({ outcome: 'review', reason: 'little_text' });
    // Letters without words (a picture book's page labels "Page-1073 …", stop 1: 筆順カード, 8,615
    // letters, 3 words): too little English to decide.
    const labels = countScript(
      Array.from({ length: 2000 }, (_, i) => `Page-${i + 1}`).concat(['the', 'Page', 'end']),
    );
    expect(labels.latin).toBeGreaterThan(5000);
    expect(labels.latinWords).toBe(3);
    expect(d(labels)).toMatchObject({ outcome: 'review', reason: 'little_text' });
    expect(d(counts({ latin: 6000, latinWords: 999, commonWords: 500 })).reason).toBe(
      'little_text',
    );
    expect(d(counts({ latin: 6000, latinWords: 1000, commonWords: 500 })).outcome).toBe('move');
    expect(d(english(), { sameTitleInTarget: true }).reason).toBe('same_title');
    expect(d(english(), { pictureBook: true })).toMatchObject({
      outcome: 'stays',
      reason: 'pictures',
    });
    expect(d(english(), { yours: 'jpn' })).toMatchObject({ outcome: 'stays', reason: 'yours' });
    expect(d(english(), { yours: 'eng' }).outcome).toBe('move');
    expect(d(english(), { hasTarget: false }).reason).toBe('no_library');
    expect(d(counts({}))).toMatchObject({ outcome: 'stays', reason: 'no_text' });
    expect(d(counts({ hangul: 900, latin: 100 })).reason).toBe('hangul');
    // Latin letters whose words aren't English: listed, never moved.
    expect(d(counts({ latin: 100_000, latinWords: 20_000, commonWords: 400 })).reason).toBe(
      'other_latin',
    );
    expect(titleKey('Harry Potter: Book １')).toBe('harrypotterbook1');
  });

  it('reads a real EPUB with the words bundle (the reader processes)', async () => {
    const epub = makeTextEpub({
      title: 'A Tale',
      direction: 'ltr',
      chapters: ['It was the best of times and the worst of times', '日本語の文'],
    });
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'mbl-words-'));
    const file = path.join(dir, 'b.epub');
    fs.writeFileSync(file, epub);
    const reader = new Stage3Worker(
      {
        bundle: path.resolve(__dirname, '..', 'vendor', 'epub-words.cjs'),
        importOptions: { importHTMLFixMode: 'Off', restrictImportFixToAnchor: true },
        timeoutMs: () => 3_600_000,
        startTimeoutMs: 3_600_000,
      },
      1,
    );
    try {
      const out = await reader.script!(file);
      expect(out).toMatchObject({ ok: true });
      if (!out.ok) return;
      expect(out.data.latinWords).toBe(11);
      expect(out.data.commonWords).toBeGreaterThanOrEqual(6);
      // 日本語の文 and the chapter headings (第1章, 第2章).
      expect(out.data.kana + out.data.kanji).toBe(9);
      expect(out.data.sampleEn).toMatch(/worst of times/);
    } finally {
      reader.close();
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });
});

describe('cleanup.db 73', () => {
  it('names the manga move on batches and moves made before, and knows a language move', () => {
    const db = initCleanupDatabase(makeTempDir('mbl-db-')).db;
    // The rows below name batches and changes that aren't there.
    db.pragma('foreign_keys = OFF');
    const cols = (t: string) =>
      (db.prepare(`PRAGMA table_info(${t})`).all() as { name: string }[]).map((c) => c.name);
    expect(cols('batches')).toContain('move_kind');
    expect(cols('calibre_moves')).toContain('kind');
    expect(
      db.prepare(`SELECT mode FROM calibre_lang_move_state`).get() as { mode: string },
    ).toEqual({ mode: 'off' });
    // A language move into a library never makes it a manga library.
    db.prepare(
      `INSERT INTO calibre_moves (change_id, batch_id, from_library_id, from_calibre_id, from_uuid,
         to_library_id, to_calibre_id, to_uuid, state, moved_at, kind)
       VALUES (1, 'b', 'ja', 1, 'u', 'en', 2, 'v', 'moved', 1, 'language')`,
    ).run();
    expect(isMangaLibrary(db, 'en')).toBe(false);
    db.prepare(
      `INSERT INTO calibre_moves (change_id, batch_id, from_library_id, from_calibre_id, from_uuid,
         to_library_id, to_calibre_id, to_uuid, state, moved_at, kind)
       VALUES (2, 'b', 'ja', 3, 'w', 'ml', 4, 'x', 'moved', 1, 'manga')`,
    ).run();
    expect(isMangaLibrary(db, 'ml')).toBe(true);
    // The known books take the language move's origin.
    db.prepare(
      `INSERT INTO calibre_known_books (library_id, calibre_id, calibre_uuid, origin, added_at)
       VALUES ('en', 2, 'v', 'lang-move', 1)`,
    ).run();
  });
});

describe('English stage 5 and the labels a Japanese library wrote', () => {
  it('respells the Japanese labels the cleanup added, keeps yours and the import’s', () => {
    expect(enLabelOfJa('ファンタジー')).toBe('Fantasy');
    expect(enLabelOfJa('Fantasy')).toBeNull();
    const ch = enTagChange(
      ['fantasy'],
      'light novel',
      ['ファンタジー', 'ライトノベル', 'ミステリー・サスペンス', '自分のタグ'],
      ['自分のタグ'],
      ['ファンタジー', 'ライトノベル', 'ミステリー・サスペンス'],
      [],
    );
    // Every Japanese label the cleanup added comes off; the same terms in English go on (the
    // mystery term was the Japanese library's decision: its English label too).
    expect(ch.add).toEqual(['Fantasy', 'Light novel', 'Mystery & suspense']);
    expect([...ch.remove].sort()).toEqual(
      ['ファンタジー', 'ライトノベル', 'ミステリー・サスペンス'].sort(),
    );
    // A Japanese label you added (not the cleanup) stays.
    const yours = enTagChange(['fantasy'], null, ['ファンタジー'], [], [], []);
    expect(yours.remove).toEqual([]);
    // A Japanese format label of another format than decided only comes off.
    const other = enTagChange(['fantasy'], 'nonfiction', ['小説'], [], ['小説'], []);
    expect(other.remove).toEqual(['小説']);
    expect(other.add).not.toContain('Novel');
  });
});

describe('the sidecar’s columns of a language move', () => {
  it('lists the move’s columns a library lacks (none when not checked)', () => {
    expect(missingColumns(null)).toEqual([]);
    expect(missingColumns(new Set(['illustrator', 'characters']))).toEqual([]);
    expect(missingColumns(new Set(['illustrator']))).toEqual(['*characters']);
  });

  it('refuses a book with a value in a column the target lacks before anything is written', async () => {
    const steps: { step: string; detail?: string }[] = [];
    const calls: string[] = [];
    const book = {
      id: 5,
      uuid: 'u-5',
      title: 'English Book',
      formats: ['EPUB'],
      last_modified: '2026-12-08T10:00:00+00:00',
    };
    const listing = (chars: number | null) =>
      new Map([[5, { uuid: 'u-5', title: 'English Book', '*characters': chars }]]);
    let chars: number | null = 12;
    const calibredb = {
      book: async () => book,
      listBooks: async (_l: unknown, _ids: number[], fields: string) => {
        calls.push(`list ${fields}`);
        return listing(chars);
      },
      ok: async (cmd: string) => {
        calls.push(cmd);
        throw new Error(`not expected: ${cmd}`);
      },
    };
    const ctx = {
      calibredb,
      libraryColumns: (lib: string) =>
        lib === 'english-library'
          ? new Set(['illustrator'])
          : new Set(['illustrator', 'characters']),
      report: async (
        _b: unknown,
        item: { state: string },
        r: { step: string; detail?: string },
      ) => {
        steps.push(r);
        item.state = r.step;
      },
    } as unknown as MoveContext;
    const w = new MoveWorker(ctx);
    const source = { libraryId: 'japanese-library' } as never;
    const target = { libraryId: 'english-library' } as never;
    const item = () =>
      ({ state: 'pending', calibreId: 5, uuid: 'u-5', lastModified: book.last_modified }) as never;
    await w.applyItem({ id: 'b' } as never, item(), source, target);
    expect(steps).toEqual([
      {
        step: 'skipped',
        detail: 'It has a value in #characters, which english-library has no column for: not moved',
      },
    ]);
    // Read with the source's columns, nothing exported or added.
    expect(calls).toHaveLength(1);
    expect(calls[0]).toMatch(/\*characters/);
    // No value: verified as before (the export comes next).
    steps.length = 0;
    chars = null;
    await expect(w.applyItem({ id: 'b' } as never, item(), source, target)).rejects.toThrow();
    expect(steps.map((s) => s.step)).toEqual(['verified']);
  });
});

/** A stand-in reader: a book's letters by the first byte of its EPUB. */
function standInReader(reads: string[]): Stage3Reader {
  const profiles: Record<string, ScriptCounts> = {
    e: english(),
    j: counts({ kana: 60_000, kanji: 40_000, latin: 200, latinWords: 40, commonWords: 5 }),
    b: english(100_000, 5_000),
    l: english(2_000),
    k: counts({ hangul: 50_000, latin: 100, latinWords: 20, commonWords: 1 }),
  };
  const fail = () => {
    throw new Error('not used');
  };
  return {
    text: fail,
    compare: fail,
    index: fail,
    close: () => {},
    async script(file: string) {
      reads.push(path.basename(path.dirname(file)));
      const c = profiles[fs.readFileSync(file).subarray(0, 1).toString()];
      if (!c) return { ok: false, code: 'unreadable', message: 'no profile' };
      const data: ScriptResult = {
        ...c,
        sampleEn: c.latinWords ? 'the cat sat' : '',
        sampleJa: c.kana ? 'ねこ' : '',
        bytesRead: 100,
        durationMs: 1,
      };
      return { ok: true, data };
    },
  };
}

describe('moving books in English to the English library', () => {
  let env: CleanupEnv;
  let en: LibraryFixture;
  let userAuth = '';
  let apply = '';
  const reads: string[] = [];

  const lib = () => env.libraryId();
  const enId = () => listLibraries(env.db).find((l) => l.folder === 'english-library')!.id;
  const indexEn = async () => {
    en.age();
    await env.indexer.checkLibrary(listLibraries(env.db).find((l) => l.id === enId())!);
  };
  const heartbeat = (version = '1.9.3', langOk = true) =>
    request(env.app)
      .post('/api/v1/cleanup-apply/heartbeat')
      .set('Authorization', apply)
      .send({
        ...healthyHeartbeat(),
        version,
        libraries: ['japanese-library', 'english-library'],
        checks: [
          ...healthyHeartbeat().checks,
          { name: 'lang_move_target', ok: langOk, detail: 'english-library' },
        ],
      })
      .expect(200);
  const one = (sql: string, ...p: unknown[]) => env.cleanupDb.prepare(sql).get(...p);

  beforeEach(async () => {
    reads.length = 0;
    const made = await makeCleanupEnv({
      service: { stage3WordsReader: standInReader(reads), wordsBuild: 'words-test' },
    });
    env = made.env;
    await made.setup();
    en = env.root.library('english-library');
    await env.indexer.discover();
    updateLibrary(env.db, enId(), { language: 'en', enabled: true });
    await indexEn();
    updateSettings(env.cleanupDb, { libraries: [lib(), enId()] });
    userAuth = `Bearer ${env.userToken()}`;
    apply = `Bearer ${env.applyToken()}`;
    await request(env.app)
      .put('/api/v1/cleanup/settings')
      .set('Authorization', userAuth)
      .send({
        contentServerUrl: 'http://calibre:8081',
        calibreLibraryId: 'japanese-library',
        calibreUsername: 'u',
      })
      .expect(200);
    await request(env.app)
      .put('/api/v1/cleanup/secrets/calibrePassword')
      .set('Authorization', userAuth)
      .send({ value: 'pw' })
      .expect(200);
    await heartbeat();
  });

  afterEach(async () => {
    await env.close();
  });

  async function addBooks() {
    const epub = (profile: string, n: number) => Buffer.alloc(n, profile);
    const add = async (title: string, profile: string, n: number, tags: string[] = []) => {
      const data = epub(profile, n);
      const id = await env.lib.addBook({ title, authors: ['Writer'], tags, epub: data });
      return { id, data };
    };
    const E = await add('A Tale of Two Cities', 'e', 4101);
    const J = await add('吾輩は猫である', 'j', 4102);
    const B = await add('Bilingual Reader', 'b', 4103);
    const M = await add('English Comic', 'e', 4104, ['マンガ']);
    const T = await add('Same Title Here', 'e', 4105);
    const L = await add('Short Note', 'l', 4106);
    const K = await add('한국 소설', 'k', 4107);
    await en.addBook({ title: 'Same Title Here', authors: ['Other'], epub: epub('e', 999) });
    await indexEn();
    await env.index();
    const book = (x: { id: number; data: Buffer }) => {
      const uuid = (
        env.lib['open']().prepare('SELECT uuid FROM books WHERE id = ?').get(x.id) as {
          uuid: string;
        }
      ).uuid;
      return { ...x, uuid, bookId: findCalibreSource(env.db, lib(), uuid)!.bookId };
    };
    return {
      E: book(E),
      J: book(J),
      B: book(B),
      M: book(M),
      T: book(T),
      L: book(L),
      K: book(K),
    };
  }

  async function runPass(max = 40) {
    for (let i = 0; i < max; i++) {
      const r = await env.service.langMove.step();
      if (r === 'idle' || r === 'wait') return r;
    }
    return 'more';
  }

  async function claimAndSave() {
    const claim = await request(env.app)
      .post('/api/v1/cleanup-apply/claim')
      .set('Authorization', apply)
      .expect(200);
    const batch = claim.body.batch;
    if (!batch) return { batch: null, wait: claim.body.wait as string };
    if (!batch.snapshotSaved) {
      const snap = await request(env.app)
        .get(`/api/v1/cleanup-apply/batches/${batch.id}/metadata-snapshot`)
        .set('Authorization', apply)
        .buffer(true)
        .parse((res, cb) => {
          const chunks: Buffer[] = [];
          res.on('data', (c: Buffer) => chunks.push(c));
          res.on('end', () => cb(null, Buffer.concat(chunks)));
        })
        .expect(200);
      await request(env.app)
        .post(`/api/v1/cleanup-apply/batches/${batch.id}/snapshot-saved`)
        .set('Authorization', apply)
        .send({ sha256: sha(snap.body as Buffer) })
        .expect(200);
    }
    return { batch, wait: null };
  }

  const report = (batchId: string, itemId: number, body: Record<string, unknown>) =>
    request(env.app)
      .post(`/api/v1/cleanup-apply/batches/${batchId}/items/${itemId}`)
      .set('Authorization', apply)
      .send(body)
      .expect(200);

  it('reads, decides, spot-checks, moves a book keeping its reader book and state, and moves it back', async () => {
    const { E, J, B, M, T, L, K } = await addBooks();
    const now = Date.now();
    // The book's own state (follows it) and a Japanese stage's open proposal (withdrawn).
    env.cleanupDb
      .prepare(
        `INSERT INTO user_fields (library_id, calibre_uuid, field, source, since) VALUES (?, ?, 'title', 'edit', ?)`,
      )
      .run(lib(), E.uuid, now);
    env.cleanupDb
      .prepare(
        `INSERT INTO applied_values (library_id, calibre_uuid, field, value_json, source, applied_at) VALUES (?, ?, 'tags', '["ファンタジー"]', 'stage5', ?)`,
      )
      .run(lib(), E.uuid, now);
    env.cleanupDb
      .prepare(
        `INSERT INTO proposed_changes (stage, library_id, calibre_id, calibre_uuid, field, old_json, new_json, source, class, state, analysis_id, created_at, updated_at)
         VALUES (4, ?, ?, ?, 'publisher', 'null', '"Penguin"', 'rules', 'auto', 'proposed', 'x', ?, ?)`,
      )
      .run(lib(), E.id, E.uuid, now, now);
    env.cleanupDb
      .prepare(
        `INSERT INTO ai_values (stage, item_key, field, value_json, source, decided_at) VALUES ('calibre4', ?, 'title', '"x"', 'rules', ?)`,
      )
      .run(`${lib()}:${E.uuid}`, now);
    env.addReaderData(E.bookId);

    // Preview.
    env.service.langMove.setMode('analyse');
    await runPass();
    const st = getLangMoveState(env.cleanupDb);
    expect(st.progress.phase).toBe('spot');
    // The picture book is never read; every other book with an EPUB once.
    expect(reads).toHaveLength(6);
    expect(st.progress.read).toMatchObject({ done: 6, total: 6, failed: 0 });
    expect(st.progress.counts.move).toBe(1);
    expect(st.progress.counts.review).toEqual({ bilingual: 1, same_title: 1, little_text: 1 });
    expect(st.progress.counts.other).toEqual({ hangul: 1 });
    expect(st.progress.counts.withData).toBe(1);
    const proposal = (uuid: string) =>
      one(
        `SELECT class, state, analysis_id FROM proposed_changes WHERE stage = ? AND calibre_uuid = ?`,
        MOVE_STAGE,
        uuid,
      );
    expect(proposal(E.uuid)).toEqual({
      class: 'auto',
      state: 'proposed',
      analysis_id: 'lang-move:1',
    });
    for (const x of [B, T, L]) expect(proposal(x.uuid)).toMatchObject({ class: 'review' });
    for (const x of [J, M, K]) expect(proposal(x.uuid)).toBeUndefined();
    const review = env.service.langMove.reviewList(st.progress.run);
    expect(review.books.map((b) => [b.uuid, b.reason]).sort()).toEqual(
      [
        [B.uuid, 'bilingual'],
        [T.uuid, 'same_title'],
        [L.uuid, 'little_text'],
      ].sort(),
    );
    expect(env.service.langMove.otherList().books.map((b) => b.uuid)).toEqual([K.uuid]);
    // Unchanged books are never read again.
    env.service.langMove.again();
    await runPass();
    expect(reads).toHaveLength(6);

    // The spot check: every automatic move while there are few.
    const spot = env.service.langMove.spotList();
    expect(spot.map((b) => b.uuid)).toEqual([E.uuid]);
    expect(() => env.service.langMove.setMode('on')).toThrow(/spot check/);
    env.service.langMove.setVerdict(E.uuid, 'right');
    // Keep the bilingual book, leave the others for later.
    const bChange = env.service.langMove
      .reviewList(getLangMoveState(env.cleanupDb).progress.run)
      .books.find((b) => b.uuid === B.uuid)!.changeId;
    env.service.langMove.choose(bChange, 'keep');
    env.service.langMove.setMode('on');

    // An older sidecar never gets a language batch; nor while the target's check fails.
    await heartbeat('1.9.2');
    await runPass();
    expect(getLangMoveState(env.cleanupDb).progress.write.waiting).toMatch(/1\.9\.3/);
    await heartbeat('1.9.3', false);
    await runPass();
    expect(getLangMoveState(env.cleanupDb).progress.write.waiting).toMatch(
      /english|English|target/,
    );
    await heartbeat();
    await runPass();
    const { batch, wait } = await claimAndSave();
    expect(wait).toBeNull();
    expect(batch.stage).toBe(MOVE_STAGE);
    expect(batch.calibreLibrary).toBe('japanese-library');
    expect(batch.targetCalibreLibrary).toBe('english-library');
    expect(batch.items.map((i: { uuid: string }) => i.uuid)).toEqual([E.uuid]);
    expect(one('SELECT move_kind FROM batches WHERE id = ?', batch.id)).toEqual({
      move_kind: 'language',
    });
    // The bar counts what is left to write, not the Preview's count on top of what moved.
    const bar = () =>
      (env.service.langMoveStatus() as { write: { done: number; total: number } | null }).write;
    expect(bar()).toMatchObject({ done: 0, total: 1 });
    const item = batch.items[0];
    await report(batch.id, item.itemId, { step: 'verified' });
    await report(batch.id, item.itemId, {
      step: 'exported',
      quarantineDir: '/quarantine/x/1',
      exportSha256: sha(E.data),
    });
    const row = env.lib['open']()
      .prepare('SELECT title, sort FROM books WHERE id = ?')
      .get(E.id) as {
      title: string;
      sort: string;
    };
    const copyId = await en.addBook({
      title: row.title,
      sort: row.sort,
      authors: ['Writer'],
      epub: E.data,
    });
    const copyUuid = (
      en['open']().prepare('SELECT uuid FROM books WHERE id = ?').get(copyId) as { uuid: string }
    ).uuid;
    const check = await request(env.app)
      .post(`/api/v1/cleanup-apply/batches/${batch.id}/items/${item.itemId}/move-check`)
      .set('Authorization', apply)
      .send({ calibreId: copyId, uuid: copyUuid })
      .expect(200);
    expect(check.body).toMatchObject({ ok: true, problems: [] });
    await report(batch.id, item.itemId, {
      step: 'tagged',
      calibreId: copyId,
      uuid: copyUuid,
      fields: { title: row.title },
    });
    env.lib.trashBook(E.id);
    await report(batch.id, item.itemId, { step: 'removed' });
    await request(env.app)
      .post(`/api/v1/cleanup-apply/batches/${batch.id}/finish`)
      .set('Authorization', apply)
      .send({})
      .expect(200);
    // Done: the bar shows the one book moved, or is gone once the pass has finished.
    expect([null, '1/1']).toContain(bar() && `${bar()!.done}/${bar()!.total}`);

    // The reader keeps the same book (with its data), now in the English library.
    expect(findCalibreSource(env.db, enId(), copyUuid)?.bookId).toBe(E.bookId);
    expect(findCalibreSource(env.db, lib(), E.uuid)).toBeNull();
    // The book's own state followed it; the Japanese stages' state stays as history; their open
    // proposal is withdrawn; the move is a language move (the English library is no manga one).
    expect(
      one(
        'SELECT field FROM user_fields WHERE library_id = ? AND calibre_uuid = ?',
        enId(),
        copyUuid,
      ),
    ).toEqual({ field: 'title' });
    expect(
      one(
        'SELECT field FROM applied_values WHERE library_id = ? AND calibre_uuid = ?',
        enId(),
        copyUuid,
      ),
    ).toEqual({ field: 'tags' });
    expect(one('SELECT source FROM ai_values WHERE item_key = ?', `${lib()}:${E.uuid}`)).toEqual({
      source: 'rules',
    });
    expect(
      one(
        `SELECT COUNT(*) AS n FROM proposed_changes WHERE stage = 4 AND calibre_uuid IN (?, ?)`,
        E.uuid,
        copyUuid,
      ),
    ).toEqual({ n: 0 });
    expect(one('SELECT kind, state FROM calibre_moves WHERE from_uuid = ?', E.uuid)).toEqual({
      kind: 'language',
      state: 'moved',
    });
    expect(isMangaLibrary(env.cleanupDb, enId())).toBe(false);
    expect(
      one(
        'SELECT origin FROM calibre_known_books WHERE library_id = ? AND calibre_uuid = ?',
        enId(),
        copyUuid,
      ),
    ).toEqual({ origin: 'lang-move' });
    expect(env.service.langMove.movedCount()).toBe(1);
    await env.index();
    await indexEn();
    await env.service.tick();
    expect(findCalibreSource(env.db, enId(), copyUuid)?.missingAt).toBeNull();

    // Undo: the book comes back with its own state; it is never moved again by itself.
    await request(env.app)
      .post(`/api/v1/cleanup/batches/${batch.id}/undo`)
      .set('Authorization', userAuth)
      .expect(200);
    fs.mkdirSync(path.join(env.root.dir, 'japanese-library', '.caltrash', 'b', String(E.id)), {
      recursive: true,
    });
    const u = await claimAndSave();
    expect(u.batch.items[0].move.movedCopy).toEqual({ calibreId: copyId, uuid: copyUuid });
    env.lib.trashRestore(E.id);
    en.trashBook(copyId);
    await report(u.batch.id, u.batch.items[0].itemId, {
      step: 'restored',
      method: 'trash',
      calibreId: E.id,
      uuid: E.uuid,
    });
    await request(env.app)
      .post(`/api/v1/cleanup-apply/batches/${u.batch.id}/finish`)
      .set('Authorization', apply)
      .send({})
      .expect(200);
    expect(findCalibreSource(env.db, lib(), E.uuid)?.bookId).toBe(E.bookId);
    expect(
      one('SELECT field FROM user_fields WHERE library_id = ? AND calibre_uuid = ?', lib(), E.uuid),
    ).toEqual({ field: 'title' });
    expect(
      one(
        'SELECT field FROM applied_values WHERE library_id = ? AND calibre_uuid = ?',
        lib(),
        E.uuid,
      ),
    ).toEqual({ field: 'tags' });
    expect(one('SELECT state FROM calibre_moves WHERE from_uuid = ?', E.uuid)).toEqual({
      state: 'undone',
    });
    await env.index();
    await indexEn();
    await env.service.batches.checkIngested();
    env.service.langMove.again();
    await runPass();
    expect(
      one(
        `SELECT COUNT(*) AS n FROM proposed_changes WHERE stage = ? AND calibre_uuid = ? AND state = 'proposed'`,
        MOVE_STAGE,
        E.uuid,
      ),
    ).toEqual({ n: 0 });
  });

  it('holds a book with a value in a column the English library lacks (never sent to the sidecar)', async () => {
    const { E, T } = await addBooks();
    // #characters in japanese-library (as on the NAS), a value on the English book; english-library
    // has no such column.
    const db = env.lib['open']();
    db.exec(`CREATE TABLE IF NOT EXISTS custom_columns (id INTEGER PRIMARY KEY, label TEXT NOT NULL,
      name TEXT NOT NULL DEFAULT '', datatype TEXT NOT NULL DEFAULT 'int', normalized BOOL NOT NULL DEFAULT 0)`);
    db.prepare(
      `INSERT INTO custom_columns (id, label, normalized) VALUES (7, 'characters', 0)`,
    ).run();
    db.exec(`CREATE TABLE custom_column_7 (id INTEGER PRIMARY KEY, book INTEGER, value INT)`);
    db.prepare(`INSERT INTO custom_column_7 (book, value) VALUES (?, 4321)`).run(E.id);
    await env.index();

    env.service.langMove.setMode('analyse');
    await runPass();
    const st = getLangMoveState(env.cleanupDb);
    expect(st.progress.counts.move).toBe(0);
    expect(st.progress.counts.held).toEqual({ no_column: 1 });
    const held = env.service.langMove.reviewList(st.progress.run, 0, 50, 'no_column').books;
    expect(held.map((b) => [b.uuid, b.hold, b.holdDetail])).toEqual([
      [E.uuid, 'no_column', '#characters'],
    ]);
    expect(env.service.langMove.spotList()).toEqual([]);
    expect(() => env.service.langMove.choose(held[0].changeId, 'move')).toThrow(/#characters/);
    // A book without a value is decided as before.
    const t = env.service.langMove
      .reviewList(st.progress.run)
      .books.find((b) => b.uuid === T.uuid)!;
    expect([t.reason, t.hold]).toEqual(['same_title', null]);
  });

  it('a book the user marks with another language after the selection is not moved', async () => {
    const { E } = await addBooks();
    env.service.langMove.setMode('analyse');
    await runPass();
    env.service.langMove.setVerdict(env.service.langMove.spotList()[0].uuid, 'right');
    env.service.langMove.setMode('on');
    const { run } = getLangMoveState(env.cleanupDb).progress;
    env.cleanupDb
      .prepare(
        `INSERT INTO user_fields (library_id, calibre_uuid, field, source, since, value_json)
         VALUES (?, ?, 'languages', 'edit', ?, '["jpn"]')`,
      )
      .run(lib(), E.uuid, Date.now());
    const made = await env.service.batches.moves.plan(
      lib(),
      enId(),
      `lang-move:${run}`,
      () => false,
      'language',
    );
    // Not a sign of a changed library either: the move is not paused.
    expect(made).toEqual({ batch: null, reason: null });
    expect(
      one(
        'SELECT state, review_reason FROM proposed_changes WHERE stage = ? AND calibre_uuid = ?',
        MOVE_STAGE,
        E.uuid,
      ),
    ).toEqual({ state: 'skipped', review_reason: 'You marked it with another language' });
  });

  it('a run’s books: the plan writes nothing, decides the run’s books only', async () => {
    const { E, J, B, M } = await addBooks();
    env.service.langMove.setMode('analyse');
    const r = await env.service.langMove.arrivalBooks(lib(), [E.id, J.id, B.id, M.id], () => false);
    expect(r).toMatchObject({ left: 0, total: 4 });
    expect(reads).toHaveLength(3);
    const plan = env.service.langMove.arrivalPlan(lib(), r.decided);
    expect(plan).toMatchObject({ checked: 3, auto: [E.uuid], review: 1, already: 0 });
    expect(plan.other).toEqual({ japanese: 1 });
    expect(one(`SELECT COUNT(*) AS n FROM proposed_changes WHERE stage = ?`, MOVE_STAGE)).toEqual({
      n: 0,
    });
  });

  it('leaves a book to the new-arrivals run that hasn’t finished with it, and takes it after that run', async () => {
    // Found in the e2e (2026-12-08): with the rule On, the library-wide pass moved a book added by
    // hand while japanese-library's arrivals run was taking it in, so the run found it "already"
    // moved and its own move step had nothing to do.
    const { E, J, B, M, T, L, K } = await addBooks();
    env.service.arrivals.setMode('on');
    const now = Date.now();
    const known = env.cleanupDb.prepare(
      `INSERT INTO calibre_known_books (library_id, calibre_id, calibre_uuid, origin, added_at, run_id)
       VALUES (?, ?, ?, ?, ?, ?)`,
    );
    known.run(lib(), J.id, J.uuid, 'baseline', now, null);
    for (const x of [B, M, T, L, K]) known.run(lib(), x.id, x.uuid, 'baseline', now, null);
    // E was added by hand; a run has taken it in and is still going.
    const runId = Number(
      env.cleanupDb
        .prepare(
          `INSERT INTO calibre_arrival_runs (trigger, mode, state, phase, started_at, progress_json, library_id)
           VALUES ('hand', 'on', 'running', 'stage2', ?, '{}', ?)`,
        )
        .run(now, lib()).lastInsertRowid,
    );
    known.run(lib(), E.id, E.uuid, 'hand', now, runId);

    setLangMoveMode(env.cleanupDb, 'analyse');
    await runPass();
    let p = getLangMoveState(env.cleanupDb).progress;
    expect(p.phase).not.toBe('read');
    expect(p.counts.forArrivals).toBe(1);
    expect(p.counts.move).toBe(0);
    const proposedFor = () =>
      (
        env.cleanupDb
          .prepare(
            `SELECT calibre_uuid FROM proposed_changes WHERE stage = ? ORDER BY calibre_uuid`,
          )
          .all(MOVE_STAGE) as { calibre_uuid: string }[]
      ).map((r) => r.calibre_uuid);
    expect(proposedFor()).not.toContain(E.uuid);
    expect(
      (await request(env.app).get('/api/v1/cleanup/lang-move').set('Authorization', userAuth)).body
        .counts.forArrivals,
    ).toBe(1);

    // The pass as it is after an On round (done; Preview stays at the spot check and looks at no
    // new book until it is set On or looked at again): nothing new while the run goes on.
    const atDone = () => {
      const q = getLangMoveState(env.cleanupDb).progress;
      q.phase = 'done';
      saveLangMoveProgress(env.cleanupDb, q);
    };
    atDone();
    await runPass();
    expect(getLangMoveState(env.cleanupDb).progress.phase).toBe('done');
    expect(proposedFor()).not.toContain(E.uuid);

    // A Preview run finishing: looked at again, still held (the first On run takes it in again).
    env.cleanupDb
      .prepare(
        `UPDATE calibre_arrival_runs SET mode = 'analyse', state = 'done', finished_at = ? WHERE id = ?`,
      )
      .run(now + 1, runId);
    await runPass();
    expect(proposedFor()).not.toContain(E.uuid);
    expect(getLangMoveState(env.cleanupDb).progress.counts.forArrivals).toBe(1);
    atDone();

    // An On run done with it: the pass looks again and decides it like every other book.
    const run2 = Number(
      env.cleanupDb
        .prepare(
          `INSERT INTO calibre_arrival_runs (trigger, mode, state, phase, started_at, finished_at, progress_json, library_id)
           VALUES ('now', 'on', 'done', 'report', ?, ?, '{}', ?)`,
        )
        .run(now + 2, now + 3, lib()).lastInsertRowid,
    );
    env.cleanupDb
      .prepare(
        'UPDATE calibre_known_books SET run_id = ? WHERE library_id = ? AND calibre_uuid = ?',
      )
      .run(run2, lib(), E.uuid);
    await runPass();
    p = getLangMoveState(env.cleanupDb).progress;
    expect(p.counts.forArrivals).toBe(0);
    expect(proposedFor()).toContain(E.uuid);
    expect(reads.length).toBeGreaterThan(0);
  });

  it('holds nothing for the new arrivals while they are Off', async () => {
    const { E } = await addBooks();
    env.cleanupDb
      .prepare(
        `INSERT INTO calibre_known_books (library_id, calibre_id, calibre_uuid, origin, added_at)
         VALUES (?, ?, ?, 'hand', ?)`,
      )
      .run(lib(), E.id, E.uuid, Date.now());
    setLangMoveMode(env.cleanupDb, 'analyse');
    await runPass();
    const p = getLangMoveState(env.cleanupDb).progress;
    expect(p.counts.forArrivals).toBe(0);
    expect(p.counts.move).toBe(1);
  });

  it('a book held in the manga move’s review waits for your answer there; "Keep it here" lets it move', async () => {
    // Found in the NAS rehearsal (2026-12-08): 74180, an English novel, had an open review item of
    // the manga move (held when it carried 画像のみ, which stage 5 took off later), so the rule
    // proposed nothing and said nothing; a "Keep it here" there would have blocked it for good.
    // The user: "Keep it here" means "not to manga-library" only.
    const { E } = await addBooks();
    const now = Date.now();
    const mangaItem = Number(
      env.cleanupDb
        .prepare(
          `INSERT INTO proposed_changes (stage, library_id, calibre_id, calibre_uuid, field, old_json,
             new_json, source, evidence_json, class, review_reason, state, analysis_id, created_at, updated_at)
           VALUES (?, ?, ?, ?, 'book', '"japanese-library"', '"manga-library"', 'move', ?, 'review',
             'Its character count shows real text', 'proposed', 'move:2', ?, ?)`,
        )
        .run(
          MOVE_STAGE,
          lib(),
          E.id,
          E.uuid,
          JSON.stringify({ title: 'A Tale of Two Cities', epubPath: 'x.epub', hold: 'real_text' }),
          now,
          now,
        ).lastInsertRowid,
    );
    const language = () =>
      env.cleanupDb
        .prepare(
          `SELECT class, state FROM proposed_changes WHERE stage = ? AND calibre_uuid = ? AND source = 'language'`,
        )
        .all(MOVE_STAGE, E.uuid) as { class: string; state: string }[];

    setLangMoveMode(env.cleanupDb, 'analyse');
    await runPass();
    let p = getLangMoveState(env.cleanupDb).progress;
    expect(language()).toEqual([]);
    expect(p.counts.forManga).toBe(1);
    expect(p.mangaWaits).toEqual([{ lib: lib(), uuid: E.uuid, title: 'A Tale of Two Cities' }]);
    const status = (
      await request(env.app).get('/api/v1/cleanup/lang-move').set('Authorization', userAuth)
    ).body;
    expect(status.counts.forManga).toBe(1);
    expect(status.mangaWaits[0].title).toBe('A Tale of Two Cities');

    // Done, no answer yet: nothing new.
    p.phase = 'done';
    saveLangMoveProgress(env.cleanupDb, p);
    await runPass();
    expect(getLangMoveState(env.cleanupDb).progress.phase).toBe('done');
    expect(language()).toEqual([]);

    // "Keep it here" on the manga card: the rule looks again and proposes the move.
    env.service.move.choose(mangaItem, 'keep');
    await runPass();
    p = getLangMoveState(env.cleanupDb).progress;
    expect(language()).toEqual([{ class: 'auto', state: 'proposed' }]);
    expect(p.counts.forManga).toBe(0);
    expect(p.mangaWaits).toEqual([]);

    // Never two open moves of one book: the manga card's "Move it anyway" is refused now.
    expect(() => env.service.move.choose(mangaItem, 'move')).toThrow(
      /moving to the English library by its language/,
    );
  });

  it('a new-arrivals run: the Japanese stages leave an English book, the run moves it', async () => {
    const { E, J, B } = await addBooks();
    env.service.arrivals.setMode('on');
    /** A run of the new arrivals at its language step, with these books as its own. */
    const startRun = (ids: number[]) => {
      const now = Date.now();
      const p = {
        phase: 'language',
        phaseStartedAt: now,
        phaseStartDone: 0,
        times: {},
        counts: {},
        waiting: null,
        pairs: [],
        libraryId: lib(),
        scope: { import: ids, hand: [] },
        betterOf: {},
        reviews: 0,
        stage4: null,
        ai: null,
        s5: null,
        jGate: null,
        writes: {},
        check: null,
        cost: 0,
      };
      const id = Number(
        env.cleanupDb
          .prepare(
            `INSERT INTO calibre_arrival_runs (trigger, mode, state, phase, started_at, progress_json, library_id)
             VALUES ('now', 'on', 'running', 'language', ?, ?, ?)`,
          )
          .run(now, JSON.stringify(p), lib()).lastInsertRowid,
      );
      env.cleanupDb
        .prepare('UPDATE calibre_arrivals_state SET current_run = ? WHERE library_id = ?')
        .run(id, lib());
      return id;
    };
    const arrivals = env.service.arrivals as unknown as {
      stageUuids(p: unknown, lib: string): string[];
    };
    const stepTo = async (phase: string) => {
      for (let i = 0; i < 10; i++) {
        if (env.service.arrivals.currentRun()?.p.phase === phase) return;
        await env.service.arrivals.step();
      }
    };

    // The move in Preview: the run only counts the books; they go through the stages here.
    setLangMoveMode(env.cleanupDb, 'analyse');
    const run1 = startRun([E.id, J.id, B.id]);
    await stepTo('stage2');
    let p = env.service.arrivals.currentRun()!.p;
    expect(p.lang).toMatchObject({ checked: 3, auto: [E.uuid], review: 1, skip: false });
    expect(p.lang!.note).toMatch(/Preview/);
    expect(arrivals.stageUuids(p, lib()).sort()).toEqual([E.uuid, J.uuid, B.uuid].sort());
    env.cleanupDb
      .prepare(`UPDATE calibre_arrival_runs SET state = 'stopped' WHERE id = ?`)
      .run(run1);
    env.cleanupDb
      .prepare('UPDATE calibre_arrivals_state SET current_run = NULL WHERE library_id = ?')
      .run(lib());

    // The move On: the stages leave the English book, and the run moves it.
    setLangMoveMode(env.cleanupDb, 'on');
    const run2 = startRun([E.id, J.id, B.id]);
    await stepTo('stage2');
    p = env.service.arrivals.currentRun()!.p;
    expect(p.lang).toMatchObject({ auto: [E.uuid], skip: true, note: null });
    expect(arrivals.stageUuids(p, lib()).sort()).toEqual([J.uuid, B.uuid].sort());
    // Straight to the run's move step.
    p.phase = 'langmove';
    env.cleanupDb
      .prepare(`UPDATE calibre_arrival_runs SET phase = 'langmove', progress_json = ? WHERE id = ?`)
      .run(JSON.stringify(p), run2);
    expect(await env.service.arrivals.step()).toBe('wait');
    const rows = env.cleanupDb
      .prepare(
        `SELECT calibre_uuid, class, batch_id FROM proposed_changes WHERE stage = ? AND analysis_id = ?
         ORDER BY calibre_uuid`,
      )
      .all(MOVE_STAGE, `lang-move:arrivals:${run2}`) as {
      calibre_uuid: string;
      class: string;
      batch_id: string | null;
    }[];
    expect(rows.map((r) => [r.calibre_uuid, r.class]).sort()).toEqual(
      [
        [E.uuid, 'auto'],
        [B.uuid, 'review'],
      ].sort(),
    );
    const batchId = rows.find((r) => r.calibre_uuid === E.uuid)!.batch_id;
    expect(batchId).not.toBeNull();
    expect(one('SELECT move_kind, target_library_id FROM batches WHERE id = ?', batchId)).toEqual({
      move_kind: 'language',
      target_library_id: enId(),
    });
    // The review item is on the language card's list.
    expect(
      env.service.langMove
        .reviewList(getLangMoveState(env.cleanupDb).progress.run)
        .books.map((b) => b.uuid),
    ).toEqual([B.uuid]);
  });

  it('refuses On with no English library, and the libraries list keeps the target while On', async () => {
    updateSettings(env.cleanupDb, { libraries: [lib()] });
    const res = await request(env.app)
      .put('/api/v1/cleanup/lang-move/mode')
      .set('Authorization', userAuth)
      .send({ mode: 'analyse' })
      .expect(409);
    expect(JSON.stringify(res.body)).toMatch(/English|english/);
    updateSettings(env.cleanupDb, { libraries: [lib(), enId()] });
    await request(env.app)
      .put('/api/v1/cleanup/lang-move/mode')
      .set('Authorization', userAuth)
      .send({ mode: 'analyse' })
      .expect(200);
    const off = await request(env.app)
      .put('/api/v1/cleanup/settings')
      .set('Authorization', userAuth)
      .send({ libraries: [lib()] });
    expect(off.status).toBeGreaterThanOrEqual(400);
    const status = await request(env.app)
      .get('/api/v1/cleanup/lang-move')
      .set('Authorization', userAuth)
      .expect(200);
    expect(status.body).toMatchObject({ mode: 'analyse', target: { id: enId() } });
  });
});
