/**
 * Converted books' placeholders (arrivals/converted-books.ts, placeholders/pass.ts,
 * stage4/relook.ts): "Books without an EPUB" converted pictures and text files with calibre's
 * converter, whose EPUB carries calibre's placeholder title "in", language English and a
 * generated cover. The guard (stages 2 and 4 never read them), and the pass that puts back what
 * stage 2 wrote from them, through stage 2's field batches with the real apply sidecar and the
 * stand-in calibredb: titles and languages as they were, a real cover byte for byte from the
 * cover archive, a picture book without a cover before gets its own first page, a text book
 * keeps calibre's picture, a field that is yours and a book converted with its own metadata are
 * left alone; stage 4 is told to look each book up again.
 */
import Database from 'better-sqlite3';
import { createHash } from 'crypto';
import fs from 'fs';
import http from 'http';
import type { AddressInfo } from 'net';
import path from 'path';
import sharp from 'sharp';
import { gzipSync } from 'zlib';
import request from 'supertest';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { Calibredb } from '../../cleanup-apply/src/calibredb';
import type { SidecarConfig } from '../../cleanup-apply/src/config';
import { Worker } from '../../cleanup-apply/src/worker';
import {
  blankFileFacts,
  blankRefFile,
  CONVERTED_CHECK_MS,
  convertedKinds,
  convertedUuids,
  formatPlaceholder,
  importGuess,
  importNamesKept,
  importPick,
  novelRecordOnImport,
  placeholderLookups,
  specialEditionListing,
  storeHeldOnImport,
} from '../src/cleanup/arrivals/converted-books';
import { openCleanupDatabase } from '../src/cleanup/cleanup-db';
import { imageFacts } from '../src/cleanup/file-metadata';
import {
  emptyStage4Progress,
  oneTimePassesDone,
  Stage4Analysis,
  type Stage4Progress,
} from '../src/cleanup/stage4/analysis';
import {
  blankPicture,
  PLACEHOLDER_ANALYSIS,
  type PlaceholderPass,
} from '../src/cleanup/placeholders/pass';
import type { FileFacts } from '../src/cleanup/stage2-rules';
import type { RefFile } from '../src/cleanup/stage4/ref-epub';
import {
  heldBySnapshot,
  CONVERTED_LOOKUPS_REASON,
  relookOpen,
  relookWaitsFor,
  withdrawOwnOpen,
} from '../src/cleanup/stage4/relook';
import { type CleanupEnv, makeCleanupEnv } from './helpers/cleanup-env';
import { makeZip } from './helpers/epub-fixture';
import { makeTempDir } from './helpers/spawn-server';
import {
  addStage2Tables,
  calibreRecord,
  coverImage,
  makeMetaEpub,
  setStage2Fields,
} from './helpers/stage2-fixture';

const FAKE = path.resolve(__dirname, 'fixtures', 'wp20a', 'fake-calibredb.cjs');
const PASSWORD = 'calibre-test-password';
const quiet = { info: () => {}, error: () => {} };
const auth = (t: string) => ({ Authorization: `Bearer ${t}` });
const listen = (s: http.Server) =>
  new Promise<number>((resolve) =>
    s.listen(0, '127.0.0.1', () => resolve((s.address() as AddressInfo).port)),
  );
const sha = (b: Buffer) => createHash('sha256').update(b).digest('hex');

describe("converted books' placeholders: the guard", () => {
  it('picture, text and HTML conversions carry placeholders; Kindle and HTMLZ do not', () => {
    expect(formatPlaceholder('comic', 'CBZ')).toBe(true);
    expect(formatPlaceholder('txt', 'TXT')).toBe(true);
    expect(formatPlaceholder('html', 'HTML')).toBe(true);
    expect(formatPlaceholder('convert', 'TXT')).toBe(true);
    expect(formatPlaceholder('convert', 'AZW3')).toBe(false);
    expect(formatPlaceholder('convert', 'MOBI')).toBe(false);
    expect(formatPlaceholder('htmlz', 'HTMLZ')).toBe(false);
    expect(formatPlaceholder('rebuild', 'ZIP')).toBe(false);
    expect(formatPlaceholder('extract', 'ZIP')).toBe(false);
  });

  it('a blank page is no cover (entropy below covers.blankEntropy)', async () => {
    const white = await sharp({
      create: { width: 400, height: 600, channels: 3, background: '#ffffff' },
    })
      .jpeg()
      .toBuffer();
    expect(await blankPicture(white, 1)).toBe(true);
    expect(await blankPicture(await coverImage(400, 600, 30), 1)).toBe(false);
    expect(await blankPicture(Buffer.from('not a picture'), 1)).toBe(true);
  });

  it("a placeholder's language and cover are left out too; part C's stay", () => {
    const f: FileFacts = {
      title: 'in',
      creators: [{ name: 'Unknown', role: 'aut' }],
      publishers: ['calibre'],
      languages: ['eng'],
      identifiers: ['urn:uuid:x'],
      asin: 'B0X',
      cover: {
        entry: 'cover_image.jpg',
        mediaType: 'image/jpeg',
        bytes: 1,
        sha256: 'a',
        width: 1200,
        height: 1600,
        dhash: '0',
      },
    };
    expect(blankFileFacts(f, 'placeholder')).toMatchObject({
      title: null,
      creators: [],
      publishers: [],
      identifiers: [],
      asin: null,
      languages: [],
      cover: null,
    });
    expect(blankFileFacts(f, 'import')).toMatchObject({ languages: ['eng'], cover: f.cover });
    const r = { opf_title: 'in', language: ['en'] } as unknown as RefFile;
    expect(blankRefFile(r, 'placeholder')).toMatchObject({ opf_title: null, language: [] });
    expect(blankRefFile(r, 'import')).toMatchObject({ opf_title: null, language: ['en'] });
  });
});

describe("converted books' placeholders: the pass", () => {
  let env: CleanupEnv;
  let server: http.Server;
  let calibreServer: http.Server;
  let url: string;
  let lib: string;
  let ids: Record<string, number>;
  let uuids: Record<string, string>;
  let pass: PlaceholderPass;
  let original: Buffer;
  let firstPage: Buffer;

  /** calibre's comic conversion: a title page with its generated cover, then the pictures. */
  async function comicEpub(page: Buffer, blankFirst = false): Promise<Buffer> {
    const generated = await coverImage(1200, 1600, 7);
    const opf = `<?xml version="1.0" encoding="utf-8"?>
<package xmlns="http://www.idpf.org/2007/opf" version="2.0" unique-identifier="uid">
<metadata xmlns:dc="http://purl.org/dc/elements/1.1/"><dc:title>in</dc:title><dc:language>en</dc:language>
<dc:identifier id="uid">urn:uuid:1</dc:identifier><meta name="cover" content="cover"/></metadata>
<manifest><item id="titlepage" href="titlepage.xhtml" media-type="application/xhtml+xml"/>
<item id="p1" href="index_split_000.xhtml" media-type="application/xhtml+xml"/>
<item id="cover" href="cover_image.jpg" media-type="image/jpeg"/>
<item id="img1" href="images/00001.jpg" media-type="image/jpeg"/>
<item id="p0" href="index_split_blank.xhtml" media-type="application/xhtml+xml"/>
<item id="img0" href="images/00000.jpg" media-type="image/jpeg"/></manifest>
<spine><itemref idref="titlepage"/>${blankFirst ? '<itemref idref="p0"/>' : ''}<itemref idref="p1"/></spine></package>`;
    const page1 = (src: string) =>
      `<?xml version="1.0" encoding="utf-8"?><html xmlns="http://www.w3.org/1999/xhtml"><body><img src="${src}"/></body></html>`;
    return makeZip([
      { name: 'mimetype', data: 'application/epub+zip' },
      {
        name: 'META-INF/container.xml',
        data: `<?xml version="1.0"?><container version="1.0" xmlns="urn:oasis:names:tc:opendocument:xmlns:container"><rootfiles><rootfile full-path="content.opf" media-type="application/oebps-package+xml"/></rootfiles></container>`,
      },
      { name: 'content.opf', data: opf },
      { name: 'titlepage.xhtml', data: page1('cover_image.jpg') },
      { name: 'index_split_000.xhtml', data: page1('images/00001.jpg') },
      { name: 'cover_image.jpg', data: generated },
      { name: 'images/00001.jpg', data: page },
      { name: 'index_split_blank.xhtml', data: page1('images/00000.jpg') },
      {
        name: 'images/00000.jpg',
        data: await sharp({
          create: { width: 800, height: 1200, channels: 3, background: '#ffffff' },
        })
          .jpeg()
          .toBuffer(),
      },
    ]);
  }

  beforeEach(async () => {
    const made = await makeCleanupEnv({ leaseSeconds: 3600 });
    env = made.env;
    addStage2Tables(env.lib);
    original = await sharp(await coverImage(900, 600, 10))
      .rotate(90)
      .jpeg({ quality: 90 })
      .toBuffer();
    firstPage = await sharp(await coverImage(800, 1200, 120))
      .flop()
      .jpeg({ quality: 90 })
      .toBuffer();
    const book = (title: string, epub: Buffer, cover: 'jpeg' | 'none' = 'none') =>
      env.lib.addBook({ title, authors: ['作者'], cover, epub });
    const text = makeMetaEpub({ title: 'in', language: 'en', pages: ['<p>本文です。</p>'] });
    ids = {
      // A picture book that had a cover: stage 2 wrote "in", English and calibre's picture.
      COMIC: await book('in', await comicEpub(firstPage)),
      // A picture book without a cover before: it gets its own first page.
      // Its archive starts with a blank page: the first picture after it.
      PAGE: await book('in', await comicEpub(firstPage, true)),
      // A text file: its title back; it has no picture, so calibre's picture stays.
      TXT: await book('in', text),
      // A Kindle file's conversion carries the book's own metadata: nothing to put back.
      AZW3: await book('別の題', makeMetaEpub({ title: '別の題', language: 'ja' })),
      // The title is yours now: left as it is.
      YOURS: await book('in', await comicEpub(firstPage)),
    };
    for (let i = 0; i < 20; i++) await book(`棚の本 ${i}`, makeMetaEpub({ title: `棚の本 ${i}` }));
    const meta = new Database(path.join(env.lib.dir, 'metadata.db'));
    uuids = Object.fromEntries(
      Object.entries(ids).map(([k, id]) => [
        k,
        (meta.prepare('SELECT uuid FROM books WHERE id = ?').get(id) as { uuid: string }).uuid,
      ]),
    );
    meta.close();
    // calibre's generated picture is the cover now (each book its own: "in" on a plain page).
    const placeholders: Record<string, Buffer> = {};
    for (const k of ['COMIC', 'PAGE', 'TXT', 'YOURS']) {
      placeholders[k] = await coverImage(1200, 1600, 7);
      fs.writeFileSync(path.join(env.lib.bookDir(ids[k]), 'cover.jpg'), placeholders[k]);
      const db = new Database(path.join(env.lib.dir, 'metadata.db'));
      db.prepare('UPDATE books SET has_cover = 1 WHERE id = ?').run(ids[k]);
      db.close();
    }
    setStage2Fields(env.lib, ids.COMIC, { languages: ['eng'] });
    await made.setup();
    server = http.createServer(env.app);
    calibreServer = http.createServer((_req, res) => {
      res.setHeader('Server', 'calibre 9.18.0');
      res.end('<html></html>');
    });
    url = `http://127.0.0.1:${await listen(server)}`;
    const cport = await listen(calibreServer);
    const user = env.userToken();
    await request(env.app)
      .put('/api/v1/cleanup/settings')
      .set(auth(user))
      .send({
        contentServerUrl: `http://127.0.0.1:${cport}`,
        calibreUsername: 'u',
        pacing: {
          itemDelaySeconds: 0,
          batchSize: 500,
          maxBatchPercent: 10,
          readMbPerSecond: 0,
          lookupChunk: 2,
        },
      })
      .expect(200);
    await request(env.app)
      .put('/api/v1/cleanup/secrets/calibrePassword')
      .set(auth(user))
      .send({ value: PASSWORD })
      .expect(200);
    lib = env.libraryId();
    const db = env.cleanupDb;
    // The formats pass's conversions, written.
    const methods: Record<string, [string, string]> = {
      COMIC: ['comic', 'CBZ'],
      PAGE: ['comic', 'CBZ'],
      TXT: ['txt', 'TXT'],
      AZW3: ['convert', 'AZW3'],
      YOURS: ['comic', 'CBZ'],
    };
    for (const [k, [method, sf]] of Object.entries(methods)) {
      const change = Number(
        db
          .prepare(
            `INSERT INTO proposed_changes (stage, library_id, calibre_id, calibre_uuid, field, old_json, new_json,
               source, evidence_json, class, state, analysis_id, created_at, updated_at)
             VALUES (12, ?, ?, ?, 'epub', 'null', '{}', 'formats', '{}', 'auto', 'applied', 'formats:1', 1, 1)`,
          )
          .run(lib, ids[k], uuids[k]).lastInsertRowid,
      );
      db.prepare(
        `INSERT INTO calibre_format_books (library_id, calibre_uuid, calibre_id, run, title, source_format,
           state, result_json, change_id, updated_at) VALUES (?, ?, ?, 1, ?, ?, 'proposed', ?, ?, 1)`,
      ).run(lib, uuids[k], ids[k], k, sf, JSON.stringify({ method }), change);
    }
    // What stage 2 read from each file (as stored: before the guard) and wrote from it.
    const written = async (
      k: string,
      field: string,
      oldV: unknown,
      newV: unknown,
    ): Promise<number> => {
      const change = Number(
        db
          .prepare(
            `INSERT INTO proposed_changes (stage, library_id, calibre_id, calibre_uuid, field, old_json, new_json,
               source, evidence_json, class, state, analysis_id, created_at, updated_at)
             VALUES (2, ?, ?, ?, ?, ?, ?, 'file', '{}', 'auto', 'applied', 'arrivals:30', 1, 1)`,
          )
          .run(lib, ids[k], uuids[k], field, JSON.stringify(oldV), JSON.stringify(newV))
          .lastInsertRowid,
      );
      db.prepare(
        `INSERT INTO applied_values (library_id, calibre_uuid, field, value_json, source, batch_id, applied_at, change_id)
         VALUES (?, ?, ?, ?, 'file', 'b-30', 1, ?)`,
      ).run(lib, uuids[k], field, JSON.stringify(newV), change);
      return change;
    };
    for (const k of ['COMIC', 'PAGE', 'TXT', 'YOURS']) {
      const facts = (await imageFacts(placeholders[k]))!;
      const file: FileFacts = {
        title: 'in',
        creators: [],
        publishers: [],
        languages: ['en'],
        identifiers: [],
        asin: null,
        cover: {
          entry: 'cover_image.jpg',
          mediaType: 'image/jpeg',
          bytes: placeholders[k].length,
          sha256: sha(placeholders[k]),
          ...facts,
        },
      };
      db.prepare(
        `INSERT INTO evidence_records (library_id, calibre_uuid, kind, version, data, created_at)
         VALUES (?, ?, 'file', 1, ?, 1)`,
      ).run(lib, uuids[k], gzipSync(JSON.stringify({ v: 1, path: '', file, readAt: 1 })));
      const cover = { width: facts.width, height: facts.height, dhash: facts.dhash };
      await written(k, 'title', `${k} の本`, 'in');
      if (k === 'COMIC') {
        await written(k, 'languages', ['jpn'], ['eng']);
        const c = await written(k, 'cover', { width: 600, height: 900, dhash: 'x' }, cover);
        // The picture Calibre had, kept before the write (Stage2Batches.keepCurrentCover).
        await env.service.coverArchive.keep(
          { libraryId: lib, uuid: uuids[k], calibreId: ids[k] },
          original,
          'before',
          c,
        );
      } else {
        await written(k, 'cover', null, cover);
      }
    }
    await written('AZW3', 'title', '別の題 1', '別の題');
    db.prepare(
      `INSERT INTO user_fields (library_id, calibre_uuid, field, value_json, source, since)
       VALUES (?, ?, 'title', '"in"', 'edit', 1)`,
    ).run(lib, uuids.YOURS);
    await env.index();
    // The converted set is checked at most every CONVERTED_CHECK_MS (it was read before the rows).
    await new Promise((r) => setTimeout(r, CONVERTED_CHECK_MS + 50));
    pass = env.service.placeholdersOf(lib)!;
  });

  afterEach(async () => {
    await new Promise((r) => server.close(r));
    await new Promise((r) => calibreServer.close(r));
    await env.close();
  });

  function worker() {
    const config: SidecarConfig = {
      serverUrl: url,
      token: env.applyToken(),
      quarantineDir: makeTempDir('quarantine'),
      calibredb: process.execPath,
      minFreeMb: 1,
      calibredbTimeoutSeconds: 3600,
      checkSeconds: 3600,
      requestTimeoutSeconds: 3600,
      // An hour: no test here is about a wait running out, and the busy-Calibre retries (each a new
      // program, slow on a busy PC) must never be cut off; a book that never comes still fails the
      // test, at its hang limit.
      trashRestoreWaitSeconds: 3600,
      removeWaitSeconds: 3600,
      waitPollSeconds: 0.1,
      writeWaitSeconds: 3600,
      coverTmpDir: makeTempDir('covers'),
    };
    const calibredb = new Calibredb({
      program: process.execPath,
      prefixArgs: [FAKE],
      timeoutMs: 3_600_000,
      env: {
        FAKE_CALIBRE_LIBRARY: env.lib.dir,
        FAKE_PASSWORD: PASSWORD,
        FAKE_VERSION: '9.18.0',
        FAKE_ILLUSTRATOR: '1',
      },
      helper: null,
    });
    return new Worker({ config, calibredb, log: quiet, retryMinMs: 20, retryMaxMs: 100 });
  }

  async function drain(w: Worker) {
    for (let round = 0; round < 10; round++) {
      const more = await pass.step();
      for (let i = 0; i < 20; i++) {
        const c = await w.cycle();
        if (c === 'idle' && !env.service.batches.open()) break;
      }
      if (!more && pass.open() === 0) return;
    }
  }

  const proposals = () =>
    env.cleanupDb
      .prepare(
        `SELECT calibre_id AS id, field, old_json AS o, new_json AS n, state FROM proposed_changes
         WHERE analysis_id = ? ORDER BY calibre_id, field`,
      )
      .all(PLACEHOLDER_ANALYSIS) as {
      id: number;
      field: string;
      o: string;
      n: string;
      state: string;
    }[];

  it('counts a conversion whose write was recorded skipped (a timeout hid it; 2026-12-04)', () => {
    const db = env.cleanupDb;
    const set = (state: string, at: number) =>
      db
        .prepare(
          `UPDATE proposed_changes SET state = ?, updated_at = ?
           WHERE stage = 12 AND field = 'epub' AND calibre_uuid = ?`,
        )
        .run(state, at, uuids.COMIC);
    try {
      set('skipped', 2);
      expect(convertedKinds(db, Date.now() + 1e9).get(uuids.COMIC)).toBe('placeholder');
      set('proposed', 4);
      expect(convertedKinds(db, Date.now() + 3e9).has(uuids.COMIC)).toBe(false);
    } finally {
      set('applied', 1);
      convertedKinds(db, Date.now() + 4e9);
    }
  });

  it('finds only the placeholder conversions', () => {
    const kinds = convertedKinds(env.cleanupDb);
    expect(kinds.get(uuids.COMIC)).toBe('placeholder');
    expect(kinds.get(uuids.TXT)).toBe('placeholder');
    expect(kinds.has(uuids.AZW3)).toBe(false);
    // Part C's set (identified before the add) is not these.
    expect(convertedUuids(env.cleanupDb).size).toBe(0);
    expect(
      pass
        .books()
        .map((b) => b.calibreId)
        .sort((a, b) => a - b),
    ).toEqual([ids.COMIC, ids.PAGE, ids.TXT, ids.YOURS].sort((a, b) => a - b));
  });

  it('Preview lists what goes back; On writes it; stage 4 looks each book up again', async () => {
    expect(pass.state().mode).toBe('analyse');
    // A stage-4 proposal made from the lookups under "in".
    const stage4 = env.cleanupDb.prepare(
      `INSERT INTO proposed_changes (stage, library_id, calibre_id, calibre_uuid, field, old_json, new_json,
           source, evidence_json, class, state, analysis_id, created_at, updated_at)
         VALUES (4, ?, ?, ?, ?, 'null', '{"name":"in","index":1}', 'models', '{}', 'auto', 'proposed', ?, 1, 1)`,
    );
    stage4.run(lib, ids.COMIC, uuids.COMIC, 'series', 'a4');
    // A new-arrivals run's stage 4 looked it up the same way; another pass's proposal stays.
    stage4.run(lib, ids.TXT, uuids.TXT, 'series', 'arrivals:30');
    stage4.run(lib, ids.TXT, uuids.TXT, 'identifiers', 'series-links:2');
    while (await pass.step()) {
      /* looks at every book */
    }
    const p = proposals();
    const by = (k: string, field: string) => p.find((x) => x.id === ids[k] && x.field === field);
    const name = (id: number) => Object.keys(ids).find((k) => ids[k] === id);
    expect(p.map((x) => `${name(x.id)}:${x.field}`)).toEqual([
      'COMIC:cover',
      'COMIC:languages',
      'COMIC:title',
      'PAGE:cover',
      'PAGE:title',
      'TXT:title',
      // Only the title is yours: its cover goes back like the others'.
      'YOURS:cover',
    ]);
    expect(JSON.parse(by('COMIC', 'title')!.n)).toBe('COMIC の本');
    expect(JSON.parse(by('COMIC', 'languages')!.n)).toEqual(['jpn']);
    expect(JSON.parse(by('COMIC', 'cover')!.n)).toMatchObject({ sha256: sha(original) });
    expect(JSON.parse(by('PAGE', 'cover')!.n)).toMatchObject({ sha256: sha(firstPage) });
    // Nothing written in Preview.
    expect(calibreRecord(env.lib, ids.COMIC)!.title).toBe('in');
    // Every looked-at book is on stage 4's list; stage 4 waits for the pass's writes.
    for (const k of ['COMIC', 'PAGE', 'TXT', 'YOURS'])
      expect(relookOpen(env.cleanupDb, lib, uuids[k])).toBe(true);
    expect(relookOpen(env.cleanupDb, lib, uuids.AZW3)).toBe(false);
    expect(relookWaitsFor(env.cleanupDb, lib, uuids.COMIC, 'placeholder').done).toBe(false);
    // Stage 4's own proposals for the listed books are withdrawn at once.
    expect(
      env.cleanupDb
        .prepare(`SELECT analysis_id FROM proposed_changes WHERE stage = 4 ORDER BY analysis_id`)
        .all(),
    ).toEqual([{ analysis_id: 'series-links:2' }]);
    expect(withdrawOwnOpen(env.cleanupDb, lib, uuids.COMIC, 'a4')).toBe(0);

    pass.setMode('on');
    await drain(worker());
    expect(proposals().map((x) => x.state)).toEqual(Array(7).fill('applied'));
    const comic = calibreRecord(env.lib, ids.COMIC)!;
    expect(comic.title).toBe('COMIC の本');
    expect(comic.languages).toEqual(['jpn']);
    const coverNow = (k: string) =>
      fs.readFileSync(
        path.join(env.lib.dir, String(calibreRecord(env.lib, ids[k])!.path), 'cover.jpg'),
      );
    // The real cover back, as it was.
    expect(sha(coverNow('COMIC'))).toBe(sha(original));
    expect(sha(coverNow('PAGE'))).toBe(sha(firstPage));
    expect((await imageFacts(coverNow('COMIC')))!.dhash).toBe((await imageFacts(original))!.dhash);
    expect((await imageFacts(coverNow('PAGE')))!.dhash).toBe((await imageFacts(firstPage))!.dhash);
    expect(calibreRecord(env.lib, ids.PAGE)!.title).toBe('PAGE の本');
    expect(calibreRecord(env.lib, ids.TXT)!.title).toBe('TXT の本');
    // Yours and the Kindle conversion: as they were.
    expect(calibreRecord(env.lib, ids.YOURS)!.title).toBe('in');
    expect(calibreRecord(env.lib, ids.AZW3)!.title).toBe('別の題');
    const w = relookWaitsFor(env.cleanupDb, lib, uuids.COMIC, 'placeholder');
    expect(w.done).toBe(true);
    expect(w.after).not.toBeNull();
    expect(heldBySnapshot(null, w.after)).toBe(false);
    expect(heldBySnapshot(w.after, w.after)).toBe(true);
    const view = pass.view() as { books: number; looked: number; open: number };
    expect(view).toMatchObject({ books: 4, looked: 4, open: 0 });
  });

  it('a cover refused because another write changed the book is decided again and written', async () => {
    while (await pass.step()) {
      /* looks at every book */
    }
    // Another cleanup write (live: stage 5's tags) moves the book's last-modified time after
    // the pass decided; the reader's index takes it in.
    const meta = new Database(path.join(env.lib.dir, 'metadata.db'));
    meta
      .prepare('UPDATE books SET last_modified = ? WHERE id = ?')
      .run('2026-12-04 00:24:15.898341+00:00', ids.COMIC);
    meta.close();
    await env.index();
    // One book of this small library is over the share that holds a whole batch (live: 11 of 253).
    await request(env.app)
      .put('/api/v1/cleanup/settings')
      .set(auth(env.userToken()))
      .send({ libraryChangedPausePercent: 100 })
      .expect(200);
    pass.setMode('on');
    const w = worker();
    await drain(w);
    const comic = () =>
      proposals()
        .filter((x) => x.id === ids.COMIC)
        .sort((a, b) => `${a.field}:${a.state}`.localeCompare(`${b.field}:${b.state}`));
    // The title and language went in; the cover was refused (its check compares last-modified).
    expect(comic().map((x) => `${x.field}:${x.state}`)).toEqual([
      'cover:skipped',
      'languages:applied',
      'title:applied',
    ]);
    // Not decided again until the index holds the batch's own writes.
    expect(await pass.retryable()).toEqual([]);
    await env.index();
    expect((await pass.retryable()).map((b) => b.calibreId)).toEqual([ids.COMIC]);
    await drain(w);
    expect(comic().map((x) => `${x.field}:${x.state}`)).toEqual([
      'cover:applied',
      'cover:skipped',
      'languages:applied',
      'title:applied',
    ]);
    const cover = fs.readFileSync(
      path.join(env.lib.dir, String(calibreRecord(env.lib, ids.COMIC)!.path), 'cover.jpg'),
    );
    expect(sha(cover)).toBe(sha(original));
    // Decided again once: nothing more to do.
    await env.index();
    expect(await pass.retryable()).toEqual([]);
    expect(pass.open()).toBe(0);
  });
});

describe('stage 4 looks the listed books up again (stage4/relook.ts)', () => {
  const LIB = 'lib';
  let dir: string;
  let open: { close: () => void } | null = null;
  afterEach(() => {
    open?.close();
    fs.rmSync(dir, { recursive: true, force: true });
  });

  it('reads every due book before its lookups; a book with a write to come waits; a gone one is done', async () => {
    dir = makeTempDir('stage4-relook-');
    const db = openCleanupDatabase(path.join(dir, 'cleanup.db'));
    open = db;
    const analysis = new Stage4Analysis({
      libraryId: LIB,
      cleanup: db,
      main: null as never,
      calibreDir: '',
      cacheDir: dir,
      dbDir: null,
      queue: null as never,
    });
    const uuids = Array.from({ length: 30 }, (_, i) => `u${String(i).padStart(2, '0')}`);
    const list = db.prepare(
      `INSERT INTO stage4_relook (library_id, calibre_uuid, reason, created_at) VALUES (?, ?, 'placeholder', ?)`,
    );
    uuids.forEach((u, i) => list.run(LIB, u, i));
    list.run(LIB, 'u-gone', 99);
    // u00's title is still to be put back: it waits.
    db.prepare(
      `INSERT INTO proposed_changes (stage, library_id, calibre_id, calibre_uuid, field, old_json, new_json,
         source, evidence_json, class, state, analysis_id, created_at, updated_at)
       VALUES (2, ?, 1, 'u00', 'title', '"in"', '"本"', 'placeholders', '{}', 'auto', 'proposed', 'placeholders', 1, 1)`,
    ).run(LIB);
    const books = new Map(
      uuids.map((u, i) => [
        u,
        {
          uuid: u,
          calibreId: i + 1,
          filePath: `${u}.epub`,
          lastModified: '2026-12-03 00:00:00+00:00',
        },
      ]),
    );
    const read: string[] = [];
    Object.assign(analysis, {
      byUuid: books,
      loadSnapshotAsync: async () => ({ books }),
      libraryDir: () => dir,
      readBook: async (_p: unknown, _d: string, _l: string, b: { uuid: string }) => {
        read.push(b.uuid);
        return { ev: { file: { chars: 1000 } }, read: true };
      },
      log: () => undefined,
    });
    const p = {
      ...emptyStage4Progress(LIB),
      analysisId: 'lib-analysis',
      phase: 'done',
      finishedAt: 9,
    } as unknown as Stage4Progress;
    expect(analysis.relookPending(LIB)).toBe(true);
    const step = (
      analysis as unknown as { relookStep: (p: Stage4Progress) => Promise<void> }
    ).relookStep.bind(analysis);
    await step(p);
    // The first 25 read; the analysis stays done until every due book is read.
    expect(p.phase).toBe('done');
    await step(p);
    expect(p.phase).toBe('lookups');
    expect(p.finishedAt).toBeNull();
    expect(read.sort()).toEqual(uuids.slice(1));
    const outcome = (u: string) =>
      (
        db.prepare('SELECT outcome FROM stage4_relook WHERE calibre_uuid = ?').get(u) as {
          outcome: string;
        }
      ).outcome;
    expect(outcome('u00')).toBe('waiting');
    expect(outcome('u-gone')).toBe('gone');
    expect(outcome('u29')).toBe('reopened');
    expect(relookOpen(db, LIB, 'u00')).toBe(true);
    expect(relookOpen(db, LIB, 'u29')).toBe(false);
    expect(db.prepare(`SELECT COUNT(*) AS n FROM stage4_books WHERE state = 'read'`).get()).toEqual(
      { n: 29 },
    );
  });

  it('lists the converted books looked up under the converter’s title once, their proposals withdrawn', async () => {
    dir = makeTempDir('stage4-conv-lookups-');
    const db = openCleanupDatabase(path.join(dir, 'cleanup.db'));
    open = db;
    const batch = Number(
      db
        .prepare(
          `INSERT INTO calibre_arrival_batches (library_id, kind, state, item_count, created_at, updated_at)
           VALUES (?, 'add', 'done', 3, 1, 1)`,
        )
        .run(LIB).lastInsertRowid,
    );
    const titles: Record<string, string> = { tainted: 'in', sound: '狼と香辛料 15', plain: 'in' };
    for (const [n, uuid] of Object.keys(titles).entries()) {
      db.prepare(
        `INSERT INTO stage4_books (library_id, calibre_uuid, calibre_id, analysis_id, labeled, state, pending, updated_at)
         VALUES (?, ?, ?, 'arrivals:23', 0, 'proposed', 0, 1)`,
      ).run(LIB, uuid, n + 1);
      db.prepare(
        `INSERT INTO proposed_changes (stage, library_id, calibre_id, calibre_uuid, field, old_json, new_json,
           source, evidence_json, class, state, analysis_id, created_at, updated_at)
         VALUES (4, ?, ?, ?, 'title', '"本"', '"In These Words 4"', 'ai:rules_guess', '{}', 'review', 'proposed', 'lib-analysis', 1, 1)`,
      ).run(LIB, n + 1, uuid);
      // "plain" was not converted: a book really titled "in" is not this pass's.
      if (uuid === 'plain') continue;
      const unit = Number(
        db
          .prepare(
            `INSERT INTO calibre_arrival_units (pair_key, kind, rel_path, signature, first_seen_at, changed_at, seen_at, state, identify_json, created_at, updated_at)
             VALUES ('p', 'folder', ?, 's', 1, 1, 1, 'converted', '{}', 1, 1)`,
          )
          .run(`u${n}`).lastInsertRowid,
      );
      const f = Number(
        db
          .prepare(
            `INSERT INTO calibre_arrival_files (pair_key, rel_path, size, mtime_ms, first_seen_at, seen_at, kind, unit_id)
             VALUES ('p', ?, 1, 1, 1, 1, 'epub', ?)`,
          )
          .run(`f${n}`, unit).lastInsertRowid,
      );
      db.prepare(
        `INSERT INTO calibre_arrival_batch_items (batch_id, file_id, position, state, calibre_id, calibre_uuid, updated_at)
         VALUES (?, ?, ?, 'added', ?, ?, 1)`,
      ).run(batch, f, n, n + 1, uuid);
    }
    const analysis = new Stage4Analysis({
      libraryId: LIB,
      cleanup: db,
      main: null as never,
      calibreDir: '',
      cacheDir: dir,
      dbDir: null,
      queue: null as never,
    });
    Object.assign(analysis, {
      loadOnline: (_l: string, u: string) => ({ query: { title: titles[u] } }),
    });
    // The rest of a finished analysis is done: only this pass is left of its one-time passes.
    const p = {
      ...emptyStage4Progress(LIB),
      analysisId: 'lib-analysis',
      phase: 'done',
      finishedAt: 9,
      convertedLookups: undefined,
    } as unknown as Stage4Progress;
    const a = analysis as unknown as {
      progress: () => Stage4Progress;
      save: () => void;
    };
    a.progress = () => p;
    a.save = () => undefined;
    expect(oneTimePassesDone(p)).toBe(false);
    await analysis.step(() => false);
    expect(oneTimePassesDone(p)).toBe(true);
    expect(p.convertedLookups?.listed).toBe(1);
    expect(db.prepare('SELECT calibre_uuid AS u, reason FROM stage4_relook').all()).toEqual([
      { u: 'tainted', reason: CONVERTED_LOOKUPS_REASON },
    ]);
    // Nothing of a placeholder's guess is left on offer.
    expect(
      db
        .prepare(
          `SELECT calibre_uuid AS u FROM proposed_changes WHERE state = 'proposed' ORDER BY u`,
        )
        .all(),
    ).toEqual([{ u: 'plain' }, { u: 'sound' }]);
    // No write to wait for: it is looked up again at the next step.
    expect(relookWaitsFor(db, LIB, 'tainted', CONVERTED_LOOKUPS_REASON).done).toBe(true);
    expect(analysis.relookPending(LIB)).toBe(true);
    // The check every card makes before it adds an id: no shop link on the converted book.
    Object.assign(analysis, { holdersOf: () => [], otherEditionIds: () => ({}) });
    const held = (u: string, key: string) => analysis.heldElsewhere(LIB, u)(key, '1');
    expect([held('sound', 'honto'), held('sound', 'isbn')]).toEqual([true, false]);
    expect(held('plain', 'honto')).toBe(false);
  });
});

describe('stage 4 on an imported picture book', () => {
  it('knows lookups made under the converter’s title', () => {
    const q = (title: string) => placeholderLookups({ query: { title } } as never);
    expect(q('in')).toBe(true);
    expect(q('book')).toBe(true);
    expect(q('In These Words 4')).toBe(false);
    expect(placeholderLookups(null)).toBe(false);
  });

  it('an unconfirmed guess never stands against what its pages proved; anything else is as for any book', () => {
    const x = (field: string, cls: string, source: string) =>
      importGuess({ field, class: cls, source });
    for (const f of ['title', 'authors', 'series']) {
      expect(x(f, 'review', 'ai:secondary_guess')).toBe(true);
      expect(x(f, 'review', 'ai:rules_guess')).toBe(true);
      expect(x(f, 'review', 'ai:both_models')).toBe(false);
      expect(x(f, 'auto', 'ai:rules_guess')).toBe(false);
    }
    expect(x('identifiers', 'review', 'ai:rules_guess')).toBe(false);
  });
});

describe('an imported comic never takes the novel or a special edition (2026-12-24)', () => {
  // The real answers of Amazon's search for the manga とらドラ！5.
  const five: [string, string][] = [
    ['B00GOO61V8', 'とらドラ5！ とらドラ！ (電撃文庫)'],
    ['B00FMI2UPI', 'とらドラ！(5) (電撃コミックス)'],
    ['B0GWYSNXKB', 'とらドラ！(12) (電撃コミックス)'],
    ['B00GOO62CQ', 'とらドラ！ (電撃文庫)'],
  ];
  it('picks the comic volume of the same number over the novel', () => {
    expect(importPick('とらドラ！5', five, false)?.[0]).toBe('B00FMI2UPI');
    // Without that comic volume in the results the pick stands, and its record is held.
    expect(importPick('とらドラ！5', [five[0], five[2]], false)?.[0]).toBe('B00GOO61V8');
    expect(
      importPick('のんのんびより 1', [['A', 'のんのんびより 1 (MFコミックス)']], false)?.[0],
    ).toBe('A');
  });
  it('holds what rests on a light novel record, never the form', () => {
    const novel = ['本', 'コミック・ラノベ・BL', 'ライトノベル'];
    for (const f of ['identifiers', 'authors', 'description', 'series', 'cover'])
      expect(novelRecordOnImport(f, novel)).toBe(true);
    for (const f of ['format', 'kind']) expect(novelRecordOnImport(f, novel)).toBe(false);
    expect(novelRecordOnImport('identifiers', ['Kindle本', 'マンガ'])).toBe(false);
    expect(novelRecordOnImport('identifiers', null)).toBe(false);
  });
  it('holds a special edition listing the title does not name, unless its ids are the book’s', () => {
    const listing = 'ゆるゆり (10) 特装版 (IDコミックス 百合姫コミックス)';
    const stores = { isbn: '9784758072526' };
    const book = (title: string, identifiers = {}) => ({ title, identifiers });
    expect(specialEditionListing(listing, stores, book('ゆるゆり 10'))).toBe(true);
    expect(specialEditionListing(listing, stores, book('ゆるゆり 10 特装版'))).toBe(false);
    expect(specialEditionListing(listing, stores, book('ゆるゆり 10', stores))).toBe(false);
    expect(specialEditionListing('ゆるゆり 11', stores, book('ゆるゆり 11'))).toBe(false);
  });
});

describe('an imported comic keeps the names it already has right (live Preview, 2026-12-24)', () => {
  const kept = (x: { field: string; old: unknown; new: unknown }[], authors: string[], mates = 5) =>
    importNamesKept(x, { authors }, mates).map((p) => p.field);
  it('a title written another way is no change; another title is', () => {
    for (const [a, b] of [
      ['ゆるゆり 1', 'ゆるゆり: 1'],
      ['夏目友人帳 2巻', '夏目友人帳 2'],
      ['その男、沼につき。 1', 'その男、沼につき。（1）'],
    ])
      expect(kept([{ field: 'title', old: a, new: b }], [])).toEqual([]);
    expect(kept([{ field: 'title', old: 'ゆるゆり 1', new: 'ゆるゆり 11' }], [])).toEqual([
      'title',
    ]);
  });
  it('people: one is never dropped, nor its sort name; one is added', () => {
    const sort = { field: 'author_sort', old: 'a', new: 'b' };
    const own = ['竹宮ゆゆこ', '絶叫'];
    expect(kept([{ field: 'authors', old: own, new: ['絶叫'] }, sort], own)).toEqual([]);
    expect(
      kept([{ field: 'authors', old: ['支倉凍砂'], new: ['支倉凍砂', '小梅けいと'] }, sort], []),
    ).toEqual(['authors', 'author_sort']);
    const ill = { field: 'illustrator', old: [], new: ['ツガノガク'] };
    expect(kept([ill], ['谷川流', 'ツガノガク'])).toEqual([]);
    expect(kept([ill], ['谷川流'])).toEqual(['illustrator']);
  });
  it('takes the ISBN and BOOK☆WALKER of a listing, no shop link that nothing proves', () => {
    const stores = ['isbn', 'bookwalker', 'ebookjapan', 'honto', 'rakuten', 'unext'];
    const kept = (kind: 'import' | 'placeholder' | null) =>
      stores.filter((s) => !storeHeldOnImport(kind, s));
    expect(kept('import')).toEqual(['isbn', 'bookwalker']);
    expect(kept('placeholder')).toEqual(stores);
    expect(kept(null)).toEqual(stores);
  });
  it('a series name never takes the book from the others of its series', () => {
    const s = (name: string | null, index: number) => ({ name, index });
    const p = [
      { field: 'series', old: s('桜蘭高校ホスト部', 1), new: s('桜蘭高校ホスト部(クラブ)', 1) },
    ];
    expect(kept(p, [], 17)).toEqual([]);
    expect(kept(p, [], 0)).toEqual(['series']);
    expect(kept([{ field: 'series', old: s('A', 1), new: s('A', 2) }], [], 9)).toEqual(['series']);
    expect(kept([{ field: 'series', old: s(null, 1), new: s('A', 2) }], [], 0)).toEqual(['series']);
  });
});
