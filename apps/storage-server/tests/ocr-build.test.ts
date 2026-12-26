/**
 * Manga part E (ocr/): the OCR job end to end on the server, played by the test as the PC
 * through the worker routes; the stored files (new files only), the record, the count rule
 * (the reader's own), the count shown "estimated from the pages", migration 38, and the queue
 * (bulk OCR last, read-aloud makes it yield).
 */
import fs from 'fs';
import os from 'os';
import path from 'path';
import request from 'supertest';
import { afterEach, describe, expect, it } from 'vitest';
import { migrate } from '../src/db/migrations';
import Database from 'better-sqlite3';
import { OcrJobService } from '../src/ocr/ocr-jobs';
import { besideTimeLeft, OcrBulk } from '../src/ocr/ocr-bulk';
import { DEFAULT_OCR_SETTINGS, OcrSettingsStore } from '../src/ocr/ocr-settings';

const M = DEFAULT_OCR_SETTINGS.mangaSecondsEach;
const S = DEFAULT_OCR_SETTINGS.otherSecondsEach;
import { setCatalogTimeZone } from '../src/catalog/search-sql';

const clock = { now: Date.UTC(2026, 11, 2, 10) };
import { checkUpload, OcrCheckError, OcrStore } from '../src/ocr/ocr-store';
import { countText, NOT_JAPANESE } from '../src/ocr/ocr-text';
import { hangLimits } from './helpers/limits';
import { GUIN, HITSUJI, SPY, jobEnv, type Track } from './helpers/worker-env';

const track: Track = { envs: [], services: [] };
afterEach(async () => {
  for (const s of track.services.splice(0)) await s.stop();
  for (const e of track.envs.splice(0)) e.close();
});

const SHA = (c: string) => c.repeat(64);

function upload(kind = 'manga', pages = 2, extra: Record<string, unknown> = {}) {
  const files = Array.from({ length: pages }, (_, i) => `${String(i + 1).padStart(4, '0')}.jpg`);
  return {
    kind,
    engine: kind === 'manga' ? 'mokuro-vote' : 'ndlocr',
    manifest: {
      epub_sha256: SHA('a'),
      manifest_sha256: SHA('b'),
      pages: files.map((file, i) => ({ page: i + 1, file, sha256: SHA('c'), doc: `p${i}.xhtml` })),
    },
    record: { pc: { worker: '1.5.0' }, seconds: 12 },
    mokuro: {
      version: '0.2.5',
      pages: files.map((img_path, i) => ({
        img_path,
        img_width: 800,
        img_height: 1200,
        blocks: [
          { box: [0, 0, 10, 10], vertical: true, lines: [i === 0 ? 'こんにちは…！' : '漢字ABC'] },
        ],
      })),
    },
    ...extra,
  };
}

async function setup() {
  const t = await jobEnv(track);
  const data = fs.mkdtempSync(path.join(os.tmpdir(), 'ttsu-ocr-'));
  const ocr = new OcrJobService(
    t.e.db,
    t.jobs,
    new OcrStore(t.e.db, data, () => Date.UTC(2026, 11, 2, 10)),
    new OcrSettingsStore(t.e.db),
    () => t.now(),
    () => {},
  );
  ocr.bulk = new OcrBulk(
    t.e.db,
    ocr,
    () => clock.now,
    () => {},
  );
  t.audio.ocr = ocr;
  const claim = async (kinds = ['ocr_book']) =>
    (await request(t.app).post('/api/v1/worker/claim').set(t.worker).send({ kinds })).body.job;
  const sendResult = (id: number, body: unknown) =>
    request(t.app)
      .put(`/api/v1/worker/jobs/${id}/ocr/result`)
      .set(t.worker)
      .set('Content-Type', 'application/octet-stream')
      .send(Buffer.from(JSON.stringify(body), 'utf8'));
  const setEpubCount = (book: string, n: number) => {
    t.e.db
      .prepare(
        `INSERT INTO char_counts (book_id, status, source_key, spec, characters, counted_at)
         VALUES (?, 'ok', 'k', 's', ?, 1) ON CONFLICT(book_id) DO UPDATE SET characters = excluded.characters`,
      )
      .run(t.bookId(book), n);
    t.e.db.prepare('UPDATE books SET char_count = ? WHERE id = ?').run(n, t.bookId(book));
  };
  const book = (b: string) =>
    t.e.db
      .prepare('SELECT char_count, char_count_ocr FROM books WHERE id = ?')
      .get(t.bookId(b)) as {
      char_count: number | null;
      char_count_ocr: number;
    };
  track.envs.push({ close: () => fs.rmSync(data, { recursive: true, force: true }) } as never);
  return { ...t, ocr, data, claim, sendResult, setEpubCount, book };
}

describe('the count rule', () => {
  it("is the reader's own regex", () => {
    const web = fs.readFileSync(
      path.join(__dirname, '../../web/src/lib/functions/get-character-count.ts'),
      'utf8',
    );
    const m = /const isNotJapaneseRegex =\s*(\/.+\/[a-z]*);/s.exec(web);
    expect(m?.[1]).toBe(NOT_JAPANESE.toString());
  });
  it('counts Japanese, digits and Latin letters, not punctuation', () => {
    expect(countText('こんにちは…！')).toBe(5);
    expect(countText('漢字ABC 12')).toBe(7);
    expect(countText('𠮟る')).toBe(2);
  });
});

describe('checking a result', () => {
  it('accepts a good one and refuses broken ones', () => {
    expect(checkUpload(upload(), 100).kind).toBe('manga');
    const bad: [unknown, string][] = [
      [{ ...upload(), kind: 'comic' }, 'kind'],
      [{ ...upload(), mokuro: { pages: upload().mokuro.pages.slice(1) } }, 'pages'],
      [
        { ...upload(), mokuro: { pages: [upload().mokuro.pages[0], upload().mokuro.pages[0]] } },
        'not in the page list',
      ],
      [{ ...upload(), manifest: { ...upload().manifest, epub_sha256: 'x' } }, 'fingerprint'],
      [{ ...upload(), record: undefined }, 'record'],
    ];
    for (const [b] of bad) expect(() => checkUpload(b, 100)).toThrow(OcrCheckError);
    expect(() => checkUpload(upload('manga', 5), 4)).toThrow(/5 pages/);
  });
});

describe('the OCR job', () => {
  it('runs: claim, EPUB, result kept as new files, count estimated for a book with no text', async () => {
    const t = await setup();
    t.setEpubCount(HITSUJI, 0);
    const queued = await request(t.app)
      .post(`/api/v1/books/${t.bookId(HITSUJI)}/ocr-job`)
      .set(t.auth)
      .send({ kind: 'manga' });
    expect(queued.status).toBe(201);
    await t.heartbeat({ version: '1.5.0' });
    const job = await t.claim();
    expect(job.kind).toBe('ocr_book');
    expect(job.tts.ocr.kind).toBe('manga');
    expect(job.tts.ocr.pipeline.engine).toBe('mokuro-vote');
    // Qwen reads one bubble at a time, only where its reading can change the vote.
    expect(job.tts.ocr.pipeline.qwen).toMatchObject({ batch: 1, whereNeeded: true });
    const res = await t.sendResult(job.id, upload());
    expect(res.status).toBe(200);
    expect(res.body.state).toBe('done');
    const cur = t.ocr.store.current(t.bookId(HITSUJI))!;
    expect(cur.charCount).toBe(5 + 5);
    const dir = path.join(t.data, 'ocr', cur.dir);
    expect(fs.readdirSync(dir).sort()).toEqual(['book.mokuro', 'manifest.json', 'record.ocr.json']);
    const record = JSON.parse(fs.readFileSync(path.join(dir, 'record.ocr.json'), 'utf8'));
    expect(record.pc.worker).toBe('1.5.0');
    expect(record.server.pipeline.qwen.revision).toMatch(/^[0-9a-f]{40}$/);
    expect(t.book(HITSUJI)).toEqual({ char_count: 10, char_count_ocr: 1 });
    const page = await request(t.app)
      .get(`/api/v1/books/${t.bookId(HITSUJI)}`)
      .set(t.auth);
    expect(page.body.book?.charCountEstimated ?? page.body.charCountEstimated).toBe(true);
  });

  it('never replaces the count of a book whose EPUB has text; a second result is a new folder', async () => {
    const t = await setup();
    t.setEpubCount(SPY, 81234);
    for (let i = 0; i < 2; i += 1) {
      t.ocr.enqueue(
        (t.e.db.prepare('SELECT id FROM users').get() as { id: string }).id,
        t.bookId(SPY),
        'scan',
      );
      await t.heartbeat({ version: '1.5.0' });
      const job = await t.claim();
      expect(
        (await t.sendResult(job.id, upload('scan', 2, { raw: { pages: [] } }))).body.state,
      ).toBe('done');
    }
    expect(t.book(SPY)).toEqual({ char_count: 81234, char_count_ocr: 0 });
    const rows = t.e.db
      .prepare('SELECT dir, current FROM ocr_files WHERE book_id = ? ORDER BY id')
      .all(t.bookId(SPY)) as { dir: string; current: number }[];
    expect(rows.map((r) => r.current)).toEqual([0, 1]);
    expect(rows[0].dir).not.toBe(rows[1].dir);
    expect(fs.existsSync(path.join(t.data, 'ocr', rows[1].dir, 'ndlocr.json'))).toBe(true);
  });

  it('refuses a result for another kind and fails the job; an old PC program waits', async () => {
    const t = await setup();
    const owner = (t.e.db.prepare('SELECT id FROM users').get() as { id: string }).id;
    t.ocr.enqueue(owner, t.bookId(GUIN), 'manga');
    await t.heartbeat({ version: '1.4.0' });
    expect(await t.claim()).toBeNull();
    await t.heartbeat({ version: '1.5.0' });
    const job = await t.claim();
    const res = await t.sendResult(job.id, upload('scan'));
    expect(res.status).toBe(400);
    expect(t.jobs.get(job.id)!.state).toBe('failed');
  });

  it('puts bulk OCR jobs after every other waiting job', async () => {
    const t = await setup();
    const owner = (t.e.db.prepare('SELECT id FROM users').get() as { id: string }).id;
    t.ocr.enqueue(owner, t.bookId(GUIN), 'manga', true);
    t.ocr.enqueue(owner, t.bookId(SPY), 'manga', false);
    await t.heartbeat({ version: '1.5.0' });
    const first = await t.claim();
    expect(t.jobs.get(first.id)!.bookId).toBe(t.bookId(SPY));
  });
});

describe('migration 38', () => {
  it('keeps the existing jobs and accepts the new kind', () => {
    const db = new Database(':memory:');
    const log = console.log;
    console.log = () => {};
    try {
      migrate(db);
    } finally {
      console.log = log;
    }
    expect(() =>
      db
        .prepare(
          "INSERT INTO worker_jobs (user_id, book_id, kind, state, created_at, updated_at) VALUES ('u', 'b', 'ocr_book', 'queued', 1, 1)",
        )
        .run(),
    ).toThrow(/FOREIGN KEY|constraint/i);
    const sql = (
      db.prepare("SELECT sql FROM sqlite_master WHERE name = 'worker_jobs'").get() as {
        sql: string;
      }
    ).sql;
    expect(sql).toContain("'ocr_book'");
    expect(db.prepare("SELECT 1 FROM sqlite_master WHERE name = 'ocr_files'").get()).toBeTruthy();
  });
});

describe('the store', () => {
  it('only creates files (no rename, delete or overwrite in its source)', () => {
    const src = fs
      .readFileSync(path.join(__dirname, '../src/ocr/ocr-store.ts'), 'utf8')
      .replace(/\/\*[\s\S]*?\*\//g, '')
      .replace(/\/\/.*$/gm, '');
    for (const banned of ['unlink', 'rename', 'rmSync', 'fsp.rm(', 'rmdir', 'copyFile']) {
      expect(src.includes(banned), banned).toBe(false);
    }
    expect(src.match(/writeFile\(/g)?.length).toBe(1);
    expect(src).toContain("flag: 'wx'");
  });
});

// ---------------------------------------------------------------- the PC program (1.5.0)

import type { AddressInfo } from 'net';
import { ServerApi } from '../../gpu-worker/src/api';
import { DEFAULTS, type WorkerSettings } from '../../gpu-worker/src/config';
import { memoryLogger } from '../../gpu-worker/src/log';
import { Worker } from '../../gpu-worker/src/worker';

const FAKE_OCR_DOCKER = path.join(__dirname, 'fixtures', 'ocr', 'fake-ocr-docker.cjs');

async function pcEnv(mode = 'ok') {
  const t = await setup();
  const server = t.app.listen(0, '127.0.0.1');
  await new Promise((r) => server.once('listening', r));
  const state = fs.mkdtempSync(path.join(os.tmpdir(), 'ttsu-ocr-docker-'));
  fs.writeFileSync(path.join(state, 'mode'), mode);
  process.env.FAKE_DOCKER_STATE = state;
  const work = fs.mkdtempSync(path.join(os.tmpdir(), 'ttsu-ocr-work-'));
  track.envs.push({
    close: () => {
      server.close();
      delete process.env.FAKE_DOCKER_STATE;
      for (const d of [state, work]) fs.rmSync(d, { recursive: true, force: true });
    },
  } as never);
  const s: WorkerSettings = {
    ...hangLimits(DEFAULTS),
    serverUrl: `http://127.0.0.1:${(server.address() as AddressInfo).port}`,
    token: t.worker.Authorization.slice('Bearer '.length),
    workDir: path.join(work, 'work'),
    logDir: path.join(work, 'logs'),
    dockerPath: process.execPath,
    dockerPrefixArgs: [FAKE_OCR_DOCKER],
    reportSeconds: 0.05,
    idleWaitSeconds: 0,
    ocrModelsDir: path.join(work, 'models'),
  };
  const log = memoryLogger();
  const worker = new Worker({
    settings: s,
    api: new ServerApi(s),
    log,
    freeBytes: async () => null,
  });
  const calls = () =>
    fs
      .readFileSync(path.join(state, 'calls.jsonl'), 'utf8')
      .trim()
      .split('\n')
      .map((l) => JSON.parse(l) as string[]);
  const owner = (t.e.db.prepare('SELECT id FROM users').get() as { id: string }).id;
  return { ...t, worker, log, calls, s, owner };
}

describe('the PC program runs OCR jobs', () => {
  it('lists the pages as before when the server has no page list to give', async () => {
    const t = await pcEnv();
    t.setEpubCount(HITSUJI, 0);
    const job = t.ocr.enqueue(t.owner, t.bookId(HITSUJI), 'manga');
    await t.worker.tick();
    expect(t.jobs.get(job.id)!.state).toBe('done');
    const first = t.calls().filter((c) => c[0] === 'run')[0];
    // This server runs without the page service: the request answers 404 and no list is handed on.
    const args = first.slice(first.indexOf('--name') + 2).join(' ');
    expect(args.endsWith('/opt/ttsu/pages.py /work/book.epub /work/book')).toBe(true);
  });

  it('manga: pages, mokuro, the bubble vote on the GPU; the text kept, the count estimated', async () => {
    const t = await pcEnv();
    t.setEpubCount(HITSUJI, 0);
    const job = t.ocr.enqueue(t.owner, t.bookId(HITSUJI), 'manga');
    await t.worker.tick();
    expect(t.jobs.get(job.id)!.state).toBe('done');
    const runs = t.calls().filter((c) => c[0] === 'run');
    expect(runs.map((c) => c.slice(c.indexOf('--name') + 2).join(' '))).toEqual([
      expect.stringContaining('/opt/ttsu/pages.py /work/book.epub /work/book'),
      expect.stringContaining('ttsu-ocr:4 mokuro /work/book/pages /work/mokuro.json'),
      expect.stringContaining(
        'ttsu-ocr:4 vote /work/book/pages /work/mokuro.json /work/result.mokuro',
      ),
    ]);
    const gpu = runs[1];
    expect(gpu).toEqual(
      expect.arrayContaining([
        '--gpus',
        'all',
        'ttsu-ocr-models:/fast:ro',
        'OCR_DETECTOR_SIZE=1024',
        'OCR_QWEN_BATCH=1',
        'OCR_QWEN_WHERE_NEEDED=1',
        // 1.5.4: two manga-ocr readers on the book's pages at once.
        'OCR_MOKURO_READERS=2',
      ]),
    );
    expect(gpu).toContain(
      'OCR_MANGA_OCR=/models/manga-ocr-base/aa6573bd10b0d446cbf622e29c3e084914df9741',
    );
    const cur = t.ocr.store.current(t.bookId(HITSUJI))!;
    expect(cur.engine).toBe('mokuro-vote');
    expect(cur.charCount).toBe(2 * 6);
    expect(t.book(HITSUJI)).toEqual({ char_count: 12, char_count_ocr: 1 });
    const record = JSON.parse(
      fs.readFileSync(path.join(t.data, 'ocr', cur.dir, 'record.ocr.json'), 'utf8'),
    );
    expect(record.pc.worker).toBe('1.5.4');
    expect(record.pc.mokuroReaders).toBe(2);
    expect(fs.readdirSync(t.s.workDir)).toEqual([]);
  });

  it('1.5.4: a book of text pages queued beside a manga is read while the manga is', async () => {
    const t = await pcEnv();
    t.setEpubCount(HITSUJI, 0);
    const manga = t.ocr.enqueue(t.owner, t.bookId(HITSUJI), 'manga', true);
    const scan = t.ocr.enqueue(t.owner, t.bookId(SPY), 'scan', true, 'cpu');
    await t.worker.tick();
    await t.worker.besideRun();
    expect(t.jobs.get(manga.id)!.state).toBe('done');
    expect(t.jobs.get(scan.id)!.state).toBe('done');
    const names = t
      .calls()
      .filter((c) => c[0] === 'run')
      .map((c) => c[c.indexOf('--name') + 1]);
    expect(new Set(names)).toEqual(new Set([`ttsu-ocr-${manga.id}`, `ttsu-ocr-${scan.id}`]));
    expect(t.ocr.store.current(t.bookId(SPY))!.engine).toBe('ndlocr');
    expect(fs.readdirSync(t.s.workDir)).toEqual([]);
  });

  it('scan and art: NDLOCR on the processor; art also runs mokuro to confirm lines', async () => {
    const t = await pcEnv();
    const scan = t.ocr.enqueue(t.owner, t.bookId(SPY), 'scan');
    await t.worker.tick();
    expect(t.jobs.get(scan.id)!.state).toBe('done');
    const art = t.ocr.enqueue(t.owner, t.bookId(GUIN), 'art');
    await t.worker.tick();
    expect(t.jobs.get(art.id)!.state).toBe('done');
    const runs = t
      .calls()
      .filter((c) => c[0] === 'run')
      .map((c) => c.join(' '));
    expect(
      runs
        .filter((r) => r.includes('--sourcedir'))
        .every((r) => r.includes('--cpus 8') && !r.includes('--gpus')),
    ).toBe(true);
    expect(runs.some((r) => r.includes('book.py ndl art') && r.endsWith('/work/mokuro.json'))).toBe(
      true,
    );
    expect(
      fs.existsSync(
        path.join(t.data, 'ocr', t.ocr.store.current(t.bookId(SPY))!.dir, 'ndlocr.json'),
      ),
    ).toBe(true);
  });

  it('a failed step fails the job with plain words and its last lines', async () => {
    const t = await pcEnv('fail-vote');
    const job = t.ocr.enqueue(t.owner, t.bookId(HITSUJI), 'manga');
    await t.worker.tick();
    const j = t.jobs.get(job.id)!;
    expect(j.state).toBe('failed');
    expect(j.error).toMatch(/Reading the speech bubbles again \(1 of 2\) failed \(exit code 1\)/);
    expect(t.ocr.store.current(t.bookId(HITSUJI))).toBeNull();
  });
});

describe('the whole-library run', () => {
  function tag(t: Awaited<ReturnType<typeof setup>>, book: string, name: string) {
    t.e.db.prepare('INSERT OR IGNORE INTO tags (name) VALUES (?)').run(name);
    t.e.db
      .prepare('INSERT INTO book_tags (book_id, tag_id) SELECT ?, id FROM tags WHERE name = ?')
      .run(t.bookId(book), name);
  }
  async function bulkEnv() {
    const t = await setup();
    tag(t, HITSUJI, 'マンガ');
    tag(t, SPY, '画像のみ');
    t.setEpubCount(HITSUJI, 0);
    t.setEpubCount(SPY, 40);
    t.setEpubCount(GUIN, 0); // no picture-book tag: never read
    const lib = (
      t.e.db.prepare('SELECT library_id FROM books WHERE id = ?').get(t.bookId(HITSUJI)) as {
        library_id: string;
      }
    ).library_id;
    const owner = (t.e.db.prepare('SELECT id FROM users').get() as { id: string }).id;
    const api = (m: 'get' | 'put', url: string) =>
      request(t.app)
        [m](`/api/v1${url}${url.includes('?') ? '&' : '?'}library=${lib}`)
        .set(t.auth);
    return { ...t, lib, owner, api };
  }

  it('Off lists the tagged books with their method and queues nothing', async () => {
    const t = await bulkEnv();
    const r = await t.api('put', '/ocr/bulk/mode').send({ mode: 'off' });
    expect(r.status).toBe(200);
    expect(r.body.counts).toMatchObject({ toRead: 2, manga: 1, other: 1, done: 0 });
    expect(
      Object.fromEntries(r.body.next.map((b: { id: string; kind: string }) => [b.id, b.kind])),
    ).toEqual({
      [t.bookId(HITSUJI)]: 'manga',
      [t.bookId(SPY)]: 'scan',
    });
    expect(r.body.secondsLeft).toBe(M + S);
    expect(t.e.db.prepare('SELECT COUNT(*) AS n FROM worker_jobs').get()).toEqual({ n: 0 });
    // The time left follows the books read since: manga read before PC program 1.5.4 are not
    // counted.
    const read = t.e.db.prepare(
      `INSERT INTO ocr_files (book_id, kind, engine, dir, epub_sha256, manifest_sha256, pages,
         char_count, record, created_at) VALUES ('gone', 'manga', 'mokuro-vote', ?, '', '', 1, 1, ?, 0)`,
    );
    for (let i = 0; i < 3; i++)
      read.run(`old${i}`, JSON.stringify({ pc: { worker: '1.5.2' }, seconds: 1500 }));
    expect((await t.api('get', '/ocr/bulk')).body.secondsLeft).toBe(M + S);
    for (let i = 0; i < 3; i++)
      read.run(`mid${i}`, JSON.stringify({ pc: { worker: '1.5.3' }, seconds: 640 }));
    expect((await t.api('get', '/ocr/bulk')).body.secondsLeft).toBe(M + S);
    for (let i = 0; i < 3; i++)
      read.run(`new${i}`, JSON.stringify({ pc: { worker: '1.5.4' }, seconds: 300 }));
    expect((await t.api('get', '/ocr/bulk')).body.secondsLeft).toBe(300 + S);
  });

  it('On queues one book at a time, only while the PC has nothing else; pause and the window hold it', async () => {
    const t = await bulkEnv();
    await t.api('put', '/ocr/bulk/mode').send({ mode: 'on' });
    const queued = () =>
      t.e.db
        .prepare(
          "SELECT book_id, json_extract(params, '$.bulk') AS bulk FROM worker_jobs ORDER BY id",
        )
        .all();
    expect(queued()).toHaveLength(1);
    t.ocr.bulk!.tick();
    expect(queued()).toHaveLength(1);
    // The PC reads it; the next one is queued only after (paused here: none).
    await t.heartbeat({ version: '1.5.0' });
    const job = await t.claim();
    await t.api('put', '/ocr/bulk/paused').send({ paused: true });
    await t.sendResult(job.id, upload(job.tts.ocr.kind === 'manga' ? 'manga' : 'scan'));
    t.ocr.bulk!.tick();
    expect(queued()).toHaveLength(1);
    setCatalogTimeZone('UTC');
    t.ocr.settings.update({ windowFrom: '22:00', windowTo: '06:00' });
    const s = await t.api('put', '/ocr/bulk/paused').send({ paused: false });
    expect(s.body.waiting).toMatch(/time window/);
    expect(queued()).toHaveLength(1);
    clock.now = Date.UTC(2026, 11, 2, 23);
    t.ocr.bulk!.tick();
    expect(queued()).toHaveLength(2);
    clock.now = Date.UTC(2026, 11, 2, 10);
    t.ocr.settings.update({ windowFrom: '', windowTo: '' });
    const st = (await t.api('get', '/ocr/bulk')).body;
    expect(st.counts.done).toBe(1);
    expect(st.counts.toRead).toBe(0);
    expect(st.running.bookId).toBeTruthy();
  });

  it('queues the next book as soon as the PC sends the text of one', async () => {
    const t = await bulkEnv();
    await t.api('put', '/ocr/bulk/mode').send({ mode: 'on' });
    await t.heartbeat({ version: '1.5.0' });
    const job = await t.claim();
    await t.sendResult(job.id, upload(job.tts.ocr.kind === 'manga' ? 'manga' : 'scan'));
    const states = t.e.db.prepare('SELECT state FROM worker_jobs ORDER BY id').all();
    expect(states).toEqual([{ state: 'done' }, { state: 'queued' }]);
  });

  it('1.5.4: a book of text pages beside each manga; beside it only a manga starts', async () => {
    const t = await bulkEnv();
    tag(t, GUIN, 'マンガ');
    // The newest first: HITSUJI, then GUIN (manga), SPY (text pages).
    const added = t.e.db.prepare('UPDATE books SET added_at = ? WHERE id = ?');
    added.run(3000, t.bookId(HITSUJI));
    added.run(2000, t.bookId(GUIN));
    added.run(1000, t.bookId(SPY));
    await t.heartbeat({ version: '1.5.4' });
    await t.api('put', '/ocr/bulk/mode').send({ mode: 'on' });
    const lane = (book: string) =>
      t.e.db
        .prepare(
          "SELECT state, json_extract(params, '$.lane') AS lane FROM worker_jobs WHERE book_id = ? ORDER BY id DESC",
        )
        .get(t.bookId(book));
    expect(lane(HITSUJI)).toEqual({ state: 'queued', lane: null });
    const cpuClaim = async () =>
      (
        await request(t.app)
          .post('/api/v1/worker/claim')
          .set(t.worker)
          .send({ kinds: ['ocr_book'], lane: 'cpu' })
      ).body.job;
    // Nothing beside a queued manga; the manga runs, then the text pages are queued beside it.
    expect(await cpuClaim()).toBeNull();
    const m1 = await t.claim();
    expect(m1.tts.ocr.kind).toBe('manga');
    t.ocr.bulk!.tick();
    expect(lane(SPY)).toEqual({ state: 'queued', lane: 'cpu' });
    // The usual claim leaves it to the PC's second lane.
    expect(await t.claim()).toBeNull();
    const s1 = await cpuClaim();
    expect(s1.tts.ocr.kind).toBe('scan');
    expect(await cpuClaim()).toBeNull();
    let st = (await t.api('get', '/ocr/bulk')).body;
    expect(st.running.bookId).toBe(t.bookId(HITSUJI));
    expect(st.beside.bookId).toBe(t.bookId(SPY));
    // Read beside each other until one kind runs out, then the rest alone.
    expect(st.secondsLeft).toBe(
      Math.round(
        besideTimeLeft(st.counts.manga, st.counts.other, {
          manga: M,
          mangaBeside: DEFAULT_OCR_SETTINGS.mangaBesideSecondsEach,
          other: S,
          otherBeside: DEFAULT_OCR_SETTINGS.otherBesideSecondsEach,
        }),
      ),
    );
    // The manga's text arrives: the next manga is queued at once and starts beside the scan.
    await t.sendResult(m1.id, upload('manga'));
    expect(lane(GUIN)).toEqual({ state: 'queued', lane: null });
    const m2 = await t.claim();
    expect(m2.tts.ocr.kind).toBe('manga');
    // A heartbeat naming both jobs keeps both; one naming only the manga gives the scan back.
    await t.heartbeat({ version: '1.5.4', currentJobIds: [m2.id, s1.id] });
    expect(t.jobs.get(s1.id)!.state).toBe('running');
    await t.heartbeat({ version: '1.5.4', currentJobId: m2.id });
    expect(t.jobs.get(s1.id)!.state).toBe('queued');
    expect(t.jobs.get(m2.id)!.state).toBe('running');
    st = (await t.api('get', '/ocr/bulk')).body;
    expect(st.running.bookId).toBe(t.bookId(GUIN));
  });

  it('beside a book of text pages, any job but a manga waits for it to end', async () => {
    const t = await bulkEnv();
    await t.heartbeat({ version: '1.5.4' });
    const m = t.ocr.enqueue(t.owner, t.bookId(HITSUJI), 'manga', true);
    const s1 = t.ocr.enqueue(t.owner, t.bookId(SPY), 'scan', true, 'cpu');
    expect((await t.claim()).id).toBe(m.id);
    const side = (
      await request(t.app)
        .post('/api/v1/worker/claim')
        .set(t.worker)
        .send({ kinds: ['ocr_book'], lane: 'cpu' })
    ).body.job;
    expect(side.id).toBe(s1.id);
    t.tick(100_000);
    await t.sendResult(m.id, upload('manga'));
    // The record says how much of the manga's time a scan was read beside it.
    const rec = (id: number) =>
      JSON.parse(
        (
          t.e.db.prepare('SELECT record FROM ocr_files WHERE job_id = ?').get(id) as {
            record: string;
          }
        ).record,
      );
    expect(rec(m.id).server.besideShare).toBe(1);
    // Your own job (text pages of another book) waits until the scan beside is done.
    const yours = t.ocr.enqueue(t.owner, t.bookId(GUIN), 'scan');
    expect(await t.claim()).toBeNull();
    expect(t.jobs.get(yours.id)!.state).toBe('queued');
    await t.sendResult(s1.id, upload('scan'));
    expect(rec(s1.id).server.lane).toBe('cpu');
    expect((await t.claim()).id).toBe(yours.id);
  });

  it('without scansBesideManga (or before PC program 1.5.4) nothing is queued beside', async () => {
    const t = await bulkEnv();
    tag(t, GUIN, 'マンガ');
    const added = t.e.db.prepare('UPDATE books SET added_at = ? WHERE id = ?');
    added.run(3000, t.bookId(HITSUJI));
    await t.heartbeat({ version: '1.5.3' });
    await t.api('put', '/ocr/bulk/mode').send({ mode: 'on' });
    const m = await t.claim();
    t.ocr.bulk!.tick();
    const n = () =>
      (
        t.e.db
          .prepare(
            "SELECT COUNT(*) AS n FROM worker_jobs WHERE json_extract(params, '$.lane') = 'cpu'",
          )
          .get() as { n: number }
      ).n;
    expect(n()).toBe(0);
    // One after the other: the two left (GUIN, SPY) add up.
    expect((await t.api('get', '/ocr/bulk')).body.secondsLeft).toBe(M + S);
    await t.heartbeat({ version: '1.5.4', currentJobId: m.id });
    t.ocr.settings.update({ scansBesideManga: false });
    t.ocr.bulk!.tick();
    expect(n()).toBe(0);
    t.ocr.settings.update({ scansBesideManga: true });
    t.ocr.bulk!.tick();
    expect(n()).toBe(1);
  });

  it('the time left beside: side by side until one kind runs out, then the rest alone', () => {
    const secs = { manga: 500, mangaBeside: 800, other: 200, otherBeside: 300 };
    // 2 manga (1,600 s beside) and 10 scans (3,000 s beside): the manga run out at 1,600 s, then
    // the scans left (10 - 1,600/300) are read alone at 200 s.
    expect(besideTimeLeft(2, 10, secs)).toBeCloseTo(1600 + (10 - 1600 / 300) * 200);
    // 10 manga, 2 scans: the scans run out at 600 s, the rest of the manga alone.
    expect(besideTimeLeft(10, 2, secs)).toBeCloseTo(600 + (10 - 600 / 800) * 500);
    expect(besideTimeLeft(3, 0, secs)).toBe(1500);
    expect(besideTimeLeft(0, 3, secs)).toBe(600);
  });

  it('a book whose run failed is listed, not tried again', async () => {
    const t = await bulkEnv();
    await t.api('put', '/ocr/bulk/mode').send({ mode: 'on' });
    await t.heartbeat({ version: '1.5.0' });
    const job = await t.claim();
    await t.sendResult(job.id, { nonsense: true });
    const st = (await t.api('get', '/ocr/bulk')).body;
    expect(st.counts.failed).toBe(1);
    expect(st.failedBooks[0].id).toBe(job.bookId ?? st.failedBooks[0].id);
    expect(st.counts.toRead).toBe(1);
  });

  it('settings are checked', async () => {
    const t = await bulkEnv();
    expect(
      (await t.api('put', '/ocr/settings').send({ windowFrom: '25:00', windowTo: '' })).status,
    ).toBe(400);
    expect((await t.api('put', '/ocr/settings').send({ windowFrom: '22:00' })).status).toBe(400);
    expect(
      (await t.api('put', '/ocr/settings').send({ pictureBookMaxChars: 10 })).body
        .pictureBookMaxChars,
    ).toBe(10);
    // A copy saved before the measured times (the old keys) is not used for the time left.
    t.e.db
      .prepare(
        "UPDATE ocr_settings SET json = json_set(json, '$.mangaSecondsPerBook', 183, '$.mangaBookSeconds', 1590, '$.mangaSeconds', 640, '$.otherBookSeconds', 200) WHERE id = 1",
      )
      .run();
    expect(new OcrSettingsStore(t.e.db).get()).toMatchObject({
      mangaSecondsEach: M,
      otherSecondsEach: S,
    });
  });
});

describe('the pipelines', () => {
  it('names every model each kind runs', async () => {
    const { PIPELINES } = await import('../src/ocr/ocr-jobs');
    for (const kind of ['manga', 'art'] as const) {
      const p = PIPELINES[kind] as { mangaOcr?: { revision?: string } };
      expect(p.mangaOcr?.revision, kind).toMatch(/^[0-9a-f]{40}$/);
    }
  });
});

describe('the pages and text for a mokuro reader', () => {
  it('downloads the read pages as a CBZ named as the .mokuro names them, and the .mokuro', async () => {
    const { ZipFile } = await import('../src/migration/zip-read');
    const { createHash } = await import('crypto');
    const t = await setup();
    const id = t.bookId(HITSUJI);
    // The book's file in the test library becomes a small EPUB with two pictures.
    const { getBookFileFor } = await import('../src/catalog/queries');
    const { locateCalibreFile } = await import('../src/catalog/file-hashes');
    const { writeStoredZip } = await import('../src/cleanup/arrivals/zip-write');
    const loc = getBookFileFor(t.e.db, { id: 'x' }, id)!;
    const epub = (await locateCalibreFile(t.calibreDir, loc))!.file;
    const pics = [Buffer.from('picture one'), Buffer.from('picture two')];
    const ws = fs.createWriteStream(epub);
    await writeStoredZip(
      [
        { name: 'mimetype', data: Buffer.from('application/epub+zip'), size: 20 },
        ...pics.map((d, i) => ({ name: `OEBPS/i${i}.jpg`, data: d, size: d.length })),
      ],
      ws,
    );
    await new Promise((r) => ws.end(r));
    const zip = await ZipFile.open(epub, (f) => fs.promises.open(f, 'r'));
    const picks = zip.entries.filter((e) => e.name.endsWith('.jpg'));
    const datas = await Promise.all(picks.map((e) => zip.readBytes(e, 1e8)));
    await zip.close();
    const u = upload('manga', 2);
    u.manifest.pages = picks.map((e, i) => ({
      page: i + 1,
      file: `${String(i + 1).padStart(4, '0')}.jpg`,
      path: e.name,
      sha256: createHash('sha256').update(datas[i]).digest('hex'),
      doc: 'x',
    })) as never;
    t.ocr.enqueue((t.e.db.prepare('SELECT id FROM users').get() as { id: string }).id, id, 'manga');
    await t.heartbeat({ version: '1.5.0' });
    const job = await t.claim();
    expect((await t.sendResult(job.id, u)).body.state).toBe('done');
    const bin = (url: string) =>
      request(t.app)
        .get(url)
        .set(t.auth)
        .buffer(true)
        .parse((res, cb) => {
          const c: Buffer[] = [];
          res.on('data', (d: Buffer) => c.push(d));
          res.on('end', () => cb(null, Buffer.concat(c)));
        });
    const cbz = await bin(`/api/v1/books/${id}/ocr/download/cbz`);
    expect(cbz.status).toBe(200);
    expect(Number(cbz.headers['content-length'])).toBe((cbz.body as Buffer).length);
    const out = path.join(t.data, 'out.cbz');
    fs.writeFileSync(out, cbz.body as Buffer);
    const back = await ZipFile.open(out, (f) => fs.promises.open(f, 'r'));
    expect(back.entries.map((e) => e.name)).toEqual(['0001.jpg', '0002.jpg']);
    expect(await back.readBytes(back.get('0002.jpg')!, 1e8)).toEqual(datas[1]);
    await back.close();
    const mk = await request(t.app).get(`/api/v1/books/${id}/ocr/download/mokuro`).set(t.auth);
    const doc = JSON.parse(mk.text);
    expect(doc.pages.map((p: { img_path: string }) => p.img_path)).toEqual([
      '0001.jpg',
      '0002.jpg',
    ]);
    expect(doc.volume).toBeTruthy();
    expect(doc.volume_uuid).toMatch(/^[0-9a-f]{8}-[0-9a-f]{4}-4/);
    expect(Object.keys(doc.pages[0].blocks[0]).sort()).toEqual([
      'box',
      'font_size',
      'lines',
      'lines_coords',
      'vertical',
    ]);
    // A page that changed since the reading is refused.
    t.e.db.prepare('UPDATE ocr_files SET dir = dir WHERE 1').run();
    const man = path.join(t.data, 'ocr', t.ocr.store.current(id)!.dir, 'manifest.json');
    fs.chmodSync(man, 0o666);
    const m = JSON.parse(fs.readFileSync(man, 'utf8'));
    m.pages[0].sha256 = 'f'.repeat(64);
    fs.writeFileSync(man, JSON.stringify(m));
    expect((await bin(`/api/v1/books/${id}/ocr/download/cbz`)).status).toBe(409);
  });
});

describe('12b: reading some pages of a book not in the library', () => {
  it('queues the pages, waits for PC program 1.5.1, hands over the pictures and keeps the text', async () => {
    const { ZipFile } = await import('../src/migration/zip-read');
    const t = await setup();
    const pages = [
      { name: '0001.jpg', data: Buffer.from('front') },
      { name: '0190.jpg', data: Buffer.from('back') },
    ];
    const id = await t.ocr.requestPages('unit-7', pages);
    expect(await t.ocr.requestPages('unit-7', pages)).toBe(id);
    expect(t.ocr.pagesState('unit-7')).toEqual({ state: 'waiting', jobId: id });
    await t.heartbeat({ version: '1.5.0' });
    expect(await t.claim()).toBeNull();
    await t.heartbeat({ version: '1.5.1' });
    const job = await t.claim();
    expect(job.id).toBe(id);
    expect(job.tts.ocr).toMatchObject({ kind: 'scan', pagesOnly: true });
    const zipRes = await request(t.app)
      .get(`/api/v1/worker/jobs/${id}/ocr/pages`)
      .set(t.worker)
      .buffer(true)
      .parse((res, cb) => {
        const c: Buffer[] = [];
        res.on('data', (d: Buffer) => c.push(d));
        res.on('end', () => cb(null, Buffer.concat(c)));
      });
    expect(zipRes.status).toBe(200);
    const file = path.join(t.data, 'p.zip');
    fs.writeFileSync(file, zipRes.body as Buffer);
    const z = await ZipFile.open(file, (f) => fs.promises.open(f, 'r'));
    expect(z.entries.map((e) => e.name)).toEqual(['0001.jpg', '0190.jpg']);
    await z.close();
    const u = upload('scan', 2);
    u.manifest.pages[1].file = '0190.jpg';
    u.mokuro.pages[1].img_path = '0190.jpg';
    u.mokuro.pages[1].blocks[0].lines = ['ISBN978-4-08-874278-6'];
    expect((await t.sendResult(id, u)).body.state).toBe('done');
    const st = t.ocr.pagesState('unit-7');
    expect(st.state).toBe('read');
    const doc = t.ocr.store.pagesResult((st as { dir: string }).dir)!;
    expect(doc.pages[1].blocks[0].lines).toEqual(['ISBN978-4-08-874278-6']);
    // No book was given the text, no count changed.
    expect(t.e.db.prepare('SELECT COUNT(*) AS n FROM ocr_files').get()).toEqual({ n: 0 });
  });
});

// ---- 1.10.1: the page listing the job runs, and a book one script draws ----------------------

import { spawnSync } from 'child_process';
import { stagePagesProgram } from '../../gpu-worker/src/ocr';
import { image, makeZip, type ZipInput } from './helpers/epub-fixture';

describe('the page listing the PC job runs', () => {
  const PAGES_PY = path.join(__dirname, '..', '..', 'gpu-worker', 'ocr', 'pages.py');
  const python = ['python', 'python3'].find(
    (p) => spawnSync(p, ['--version'], { windowsHide: true }).status === 0,
  );
  const dirs: string[] = [];
  const temp = () => {
    const d = fs.mkdtempSync(path.join(os.tmpdir(), 'ttsu-pagespy-'));
    dirs.push(d);
    return d;
  };
  afterEach(() => {
    for (const d of dirs.splice(0)) fs.rmSync(d, { recursive: true, force: true });
  });

  it('is the copy installed beside the program, else the one built into the image', async () => {
    const job = temp();
    const app = temp();
    expect(await stagePagesProgram(job, app)).toBe('/opt/ttsu/pages.py');
    expect(fs.existsSync(path.join(job, 'pages.py'))).toBe(false);
    fs.mkdirSync(path.join(app, 'ocr'));
    fs.writeFileSync(path.join(app, 'ocr', 'pages.py'), '# the listing\n');
    expect(await stagePagesProgram(job, app)).toBe('/work/pages.py');
    expect(fs.readFileSync(path.join(job, 'pages.py'), 'utf8')).toBe('# the listing\n');
  });

  const list = (entries: ZipInput[]) => {
    const dir = temp();
    fs.writeFileSync(path.join(dir, 'book.epub'), makeZip(entries));
    const r = spawnSync(python!, [PAGES_PY, path.join(dir, 'book.epub'), path.join(dir, 'out')], {
      windowsHide: true,
      encoding: 'utf8',
    });
    expect(r.status, r.stderr).toBe(0);
    return JSON.parse(fs.readFileSync(path.join(dir, 'out', 'manifest.json'), 'utf8')) as {
      opf: string;
      pages: { page: number; path: string; doc: string | null; file: string }[];
    };
  };
  const container = (files: string[]) =>
    `<?xml version="1.0"?><container><rootfiles>${files
      .map((f) => `<rootfile full-path="${f}" media-type="application/oebps-package+xml"/>`)
      .join('')}</rootfiles></container>`;
  const pictures: ZipInput[] = [1, 2, 3].map((i) => ({
    name: `OPS/images/${i}.jpg`,
    data: image(i, 400 + i),
  }));

  it.skipIf(!python)('lists the pages of a book one script draws from its second package', () => {
    const advanced = `<package><manifest><item id="pages" href="pages.xhtml" media-type="application/xhtml+xml"/></manifest><spine><itemref idref="pages"/></spine></package>`;
    const standard = `<package><manifest>${[1, 2, 3]
      .map((i) => `<item id="i${i}" href="images/${i}.jpg" media-type="image/jpeg"/>`)
      .join(
        '',
      )}</manifest><spine><itemref idref="i2"/><itemref idref="i1"/><itemref idref="i3"/></spine></package>`;
    const m = list([
      { name: 'mimetype', data: 'application/epub+zip' },
      {
        name: 'META-INF/container.xml',
        data: container(['OPS/advanced.opf', 'OPS/standard.opf']),
      },
      { name: 'OPS/advanced.opf', data: advanced, deflate: true },
      { name: 'OPS/standard.opf', data: standard, deflate: true },
      {
        name: 'OPS/pages.xhtml',
        data: '<html><body><canvas id="c"></canvas><script src="content.js"></script></body></html>',
        deflate: true,
      },
      ...pictures,
    ]);
    expect(m.opf).toBe('OPS/standard.opf');
    expect(m.pages.map((p) => [p.page, p.path, p.doc, p.file])).toEqual([
      [1, 'OPS/images/2.jpg', null, '0001.jpg'],
      [2, 'OPS/images/1.jpg', null, '0002.jpg'],
      [3, 'OPS/images/3.jpg', null, '0003.jpg'],
    ]);
  });

  it.skipIf(!python)('keeps to the first package when it shows a page', () => {
    const first = `<package><manifest><item id="p" href="p.xhtml" media-type="application/xhtml+xml"/><item id="i3" href="images/3.jpg" media-type="image/jpeg"/></manifest><spine><itemref idref="p"/><itemref idref="i3"/></spine></package>`;
    const second = `<package><manifest><item id="i1" href="images/1.jpg" media-type="image/jpeg"/></manifest><spine><itemref idref="i1"/></spine></package>`;
    const m = list([
      { name: 'mimetype', data: 'application/epub+zip' },
      { name: 'META-INF/container.xml', data: container(['OPS/a.opf', 'OPS/b.opf']) },
      { name: 'OPS/a.opf', data: first, deflate: true },
      { name: 'OPS/b.opf', data: second, deflate: true },
      { name: 'OPS/p.xhtml', data: '<html><body><img src="images/2.jpg"/></body></html>' },
      ...pictures,
    ]);
    expect(m.opf).toBe('OPS/a.opf');
    expect(m.pages.map((p) => [p.path, p.doc])).toEqual([['OPS/images/2.jpg', 'OPS/p.xhtml']]);
  });
});

describe('the page listing takes the pictures of the reader’s own page list', () => {
  const PAGES_PY = path.join(__dirname, '..', '..', 'gpu-worker', 'ocr', 'pages.py');
  const python = ['python', 'python3'].find(
    (p) => spawnSync(p, ['--version'], { windowsHide: true }).status === 0,
  );
  const dirs: string[] = [];
  afterEach(() => {
    for (const d of dirs.splice(0)) fs.rmSync(d, { recursive: true, force: true });
  });
  const list = (entries: ZipInput[], pictures?: unknown) => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ttsu-pagespy-'));
    dirs.push(dir);
    fs.writeFileSync(path.join(dir, 'book.epub'), makeZip(entries));
    const args = [PAGES_PY, path.join(dir, 'book.epub'), path.join(dir, 'out')];
    if (pictures !== undefined) {
      fs.writeFileSync(path.join(dir, 'list.json'), JSON.stringify({ pictures }));
      args.push(path.join(dir, 'list.json'));
    }
    const r = spawnSync(python!, args, { windowsHide: true, encoding: 'utf8' });
    expect(r.status, r.stderr).toBe(0);
    const m = JSON.parse(fs.readFileSync(path.join(dir, 'out', 'manifest.json'), 'utf8')) as {
      manifest_sha256: string;
      pages: { page: number; path: string; doc: string | null; file: string }[];
    };
    return { m, files: fs.readdirSync(path.join(dir, 'out', 'pages')).sort() };
  };
  // Page 1 names its picture; page 2's picture is its background (named only by the stylesheet).
  const book: ZipInput[] = [
    { name: 'mimetype', data: 'application/epub+zip' },
    {
      name: 'META-INF/container.xml',
      data: '<?xml version="1.0"?><container><rootfiles><rootfile full-path="OPS/c.opf" media-type="application/oebps-package+xml"/></rootfiles></container>',
    },
    {
      name: 'OPS/c.opf',
      data: '<package><manifest><item id="a" href="a.xhtml" media-type="application/xhtml+xml"/><item id="b" href="b.xhtml" media-type="application/xhtml+xml"/></manifest><spine><itemref idref="a"/><itemref idref="b"/></spine></package>',
      deflate: true,
    },
    { name: 'OPS/a.xhtml', data: '<html><body><img src="images/1.jpg"/></body></html>' },
    {
      name: 'OPS/b.xhtml',
      data: '<html><head><link rel="stylesheet" href="s.css"/></head><body><div class="p2"></div></body></html>',
    },
    { name: 'OPS/s.css', data: '.p2 { background-image: url(images/2.jpg); }' },
    ...[1, 2, 3].map((i) => ({ name: `OPS/images/${i}.jpg`, data: image(i, 400 + i) })),
  ];

  it.skipIf(!python)('adds the pictures it did not find itself, after its own pages', () => {
    const alone = list(book);
    expect(alone.m.pages.map((p) => p.path)).toEqual(['OPS/images/1.jpg']);
    const withList = list(book, ['OPS/images/1.jpg', 'OPS/images/2.jpg', 'OPS/none.jpg', 7]);
    expect(withList.m.pages.map((p) => [p.page, p.path, p.doc, p.file])).toEqual([
      [1, 'OPS/images/1.jpg', 'OPS/a.xhtml', '0001.jpg'],
      [2, 'OPS/images/2.jpg', null, '0002.jpg'],
    ]);
    expect(withList.files).toEqual(['0001.jpg', '0002.jpg']);
  });

  it.skipIf(!python)('changes nothing when the list names only pictures it found', () => {
    const alone = list(book);
    const same = list(book, ['OPS/images/1.jpg']);
    expect(same.m).toEqual(alone.m);
    expect(same.files).toEqual(alone.files);
  });
});
