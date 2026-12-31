/**
 * Manga part D1: picture books compared by their pages.
 *
 * Unit: the pair rules (stop 0's answers), the page index's candidates against an exhaustive
 * comparison, the colour measure. End to end on a synthetic library with the reader's real
 * import code in-process: stage 3's pictures phase, the picture pairs and the copy choice, the
 * gate's labeled picture pairs and its labeled books in another library, the page route; the
 * new arrivals' picture check (a copy not added, a better copy added, a choice to look at) and
 * the "not imported" count of a folder.
 */
import Database from 'better-sqlite3';
import fs from 'fs';
import os from 'os';
import path from 'path';
import sharp from 'sharp';
import request from 'supertest';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
// Every new arrivals step these runs show has a count on the bar (run-stall-alert.md).
import './helpers/step-counts';
import { CLEANUP_MIGRATIONS } from '../src/cleanup/cleanup-db';
import { getSettings, updateSettings } from '../src/cleanup/settings';
import { chromaOfPixels, imageFactOf } from '../src/cleanup/stage3-images';
import {
  buildPictureIndex,
  classifyPictures,
  DEFAULT_PICTURE_RULES,
  editionWords,
  measurePictures,
  pictureCandidates,
  popcount32,
  titleNumbers,
  type PictureBook,
  type PictureMeasure,
} from '../src/cleanup/stage3-pictures';
import { PICTURES_VERSION } from '../src/cleanup/stage3';
import { getStage } from '../src/cleanup/stages';
import { COUNTER_BUNDLE } from '../src/counts/counter-bundle';
import { InProcessReader } from '../src/counts/book-text-worker';
import type { BookTextModule } from '../src/cleanup/stage3-work';
import { healthyHeartbeat, makeCleanupEnv, type CleanupEnv } from './helpers/cleanup-env';
import { makeZip } from './helpers/epub-fixture';
import { picture } from './helpers/stage3-fixture';
import { until } from './helpers/wait';
import { measureInThisFile } from './helpers/measuring';

const IMPORT = { importHTMLFixMode: 'Off', restrictImportFixToAnchor: true };
// eslint-disable-next-line @typescript-eslint/no-require-imports
const bundle = require(COUNTER_BUNDLE) as BookTextModule;
const auth = (t: string) => ({ Authorization: `Bearer ${t}` });

/** A picture book: one page document per picture, no text (as a manga EPUB). */
function pictureEpub(title: string, pages: Buffer[]): Buffer {
  const esc = (s: string) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;');
  const opf = `<?xml version="1.0" encoding="utf-8"?>
<package xmlns="http://www.idpf.org/2007/opf" version="3.0" unique-identifier="uid">
<metadata xmlns:dc="http://purl.org/dc/elements/1.1/"><dc:title>${esc(title)}</dc:title>
<dc:creator>作者</dc:creator><dc:language>ja</dc:language>
<dc:identifier id="uid">urn:uuid:${Buffer.from(title).toString('hex').slice(0, 32).padEnd(32, '0')}</dc:identifier></metadata>
<manifest>
${pages.map((_, i) => `<item id="p${i}" href="p${i}.xhtml" media-type="application/xhtml+xml"/>`).join('\n')}
${pages.map((_, i) => `<item id="i${i}" href="images/i${i}.jpg" media-type="image/jpeg"/>`).join('\n')}
</manifest>
<spine page-progression-direction="rtl">${pages.map((_, i) => `<itemref idref="p${i}"/>`).join('')}</spine>
</package>`;
  return makeZip([
    { name: 'mimetype', data: 'application/epub+zip' },
    {
      name: 'META-INF/container.xml',
      data: `<?xml version="1.0"?><container version="1.0" xmlns="urn:oasis:names:tc:opendocument:xmlns:container"><rootfiles><rootfile full-path="OEBPS/content.opf" media-type="application/oebps-package+xml"/></rootfiles></container>`,
    },
    { name: 'OEBPS/content.opf', data: opf, deflate: true },
    ...pages.map((_, i) => ({
      name: `OEBPS/p${i}.xhtml`,
      data: `<?xml version="1.0" encoding="utf-8"?><html xmlns="http://www.w3.org/1999/xhtml"><head><title>p</title></head><body><img src="images/i${i}.jpg" alt=""/></body></html>`,
      deflate: true,
    })),
    ...pages.map((data, i) => ({ name: `OEBPS/images/i${i}.jpg`, data })),
  ]);
}

/** The pages of a volume: seeded pictures (the same seed = the same page at any size). */
const pages = (from: number, count: number, width: number, quality: number) =>
  Promise.all(Array.from({ length: count }, (_, i) => picture(from + i, width, quality)));

/** A coloured copy of a page (the same drawing, tinted: its pHash stays close). */
const tinted = (bytes: Buffer) =>
  sharp(bytes).tint({ r: 230, g: 90, b: 60 }).jpeg({ quality: 90 }).toBuffer();

// ---------------------------------------------------------------- unit

function measure(over: Partial<PictureMeasure> = {}): PictureMeasure {
  return {
    pagesA: 100,
    pagesB: 100,
    matched: 100,
    aInB: 1,
    bInA: 1,
    unmatchedA: [],
    unmatchedB: [],
    extraAt: { a: 'none', b: 'none' },
    sharper: { a: 0, b: 0, tradeoff: 0 },
    byDistance: [],
    sideA: 1600,
    sideB: 1600,
    ...over,
  };
}

measureInThisFile();

describe('manga D1: the picture pair rules', () => {
  const R = DEFAULT_PICTURE_RULES;
  const known = { a: 0, b: 0 };

  it('the same pages at the same quality: a duplicate, either copy (stage 1’s tie rule picks)', () => {
    const v = classifyPictures(['X 1'], ['X 1'], measure(), measure(), R, known);
    expect(v).toMatchObject({
      cls: 'duplicate',
      rule: 'same_pages',
      keep: 'tie',
      colourKnown: true,
    });
  });

  it('the copy with every page that is sharper stays; extra pages at the end are fine', () => {
    const v = classifyPictures(
      ['X 1'],
      ['X 1'],
      measure({ aInB: 0.99, matched: 199, pagesA: 200, pagesB: 199 }),
      measure({
        unmatchedA: [199],
        extraAt: { a: 'ends', b: 'none' },
        sharper: { a: 0, b: 0, tradeoff: 0 },
      }),
      R,
      known,
    );
    expect(v).toMatchObject({ cls: 'duplicate', keep: 'a' });
    const sharper = classifyPictures(
      ['X'],
      ['X'],
      measure(),
      measure({ sharper: { a: 0, b: 40, tradeoff: 0 } }),
      R,
      known,
    );
    expect(sharper).toMatchObject({ cls: 'duplicate', rule: 'better_copy', keep: 'b' });
  });

  it('each copy better somewhere, or each lacking a page of the other: review', () => {
    expect(
      classifyPictures(
        ['X'],
        ['X'],
        measure(),
        measure({ sharper: { a: 0, b: 0, tradeoff: 3 } }),
        R,
        known,
      ).rule,
    ).toBe('tradeoff');
    expect(
      classifyPictures(
        ['X'],
        ['X'],
        measure(),
        measure({ sharper: { a: 2, b: 5, tradeoff: 0 } }),
        R,
        known,
      ).rule,
    ).toBe('tradeoff');
    expect(
      classifyPictures(
        ['X'],
        ['X'],
        measure(),
        measure({ unmatchedA: [3], unmatchedB: [7] }),
        R,
        known,
      ).rule,
    ).toBe('pages_split');
    // The fuller copy is less sharp: no copy has everything.
    expect(
      classifyPictures(
        ['X'],
        ['X'],
        measure(),
        measure({ unmatchedA: [3], sharper: { a: 0, b: 9, tradeoff: 0 } }),
        R,
        known,
      ).rule,
    ).toBe('pages_split');
    // The fuller copy's extra pages inside the book (answer 2).
    expect(
      classifyPictures(
        ['X'],
        ['X'],
        measure(),
        measure({ unmatchedA: [50], extraAt: { a: 'inside', b: 'none' } }),
        R,
        known,
      ).rule,
    ).toBe('extra_inside');
  });

  it('editions stay side by side (answer 1); parts and omnibus volumes too (answer 2)', () => {
    for (const [a, b] of [
      ['葬送のフリーレン 14', '葬送のフリーレン 特別短編小説付き特装版 14'],
      ['猛獣性少年少女 1巻', '猛獣性少年少女 新装版 1巻'],
      ['ノ・ゾ・キ・ア・ナ 1', 'ノ・ゾ・キ・ア・ナ フルカラー 1'],
      ['シスターは今日もセーブができない 1', 'シスターは今日もセーブができない【合本版】'],
      ['ディス魔トピア 6', 'ディス魔トピア 【分冊版】006 話'],
    ])
      expect(classifyPictures([a], [b], measure(), measure(), R, known)).toMatchObject({
        cls: 'never',
        rule: 'edition',
      });
    expect(editionWords('【改訂版】お金の大学')).toEqual(editionWords('改訂版 お金の大学'));
  });

  it('a colour and a black-and-white copy of the same pages are two editions', () => {
    expect(
      classifyPictures(['X'], ['X'], measure(), measure(), R, { a: 0.95, b: 0 }),
    ).toMatchObject({
      cls: 'never',
      rule: 'colour',
    });
    // Not known (facts read before the colour measure): still a duplicate, marked unknown.
    expect(
      classifyPictures(['X'], ['X'], measure(), measure(), R, { a: null, b: 0 }).colourKnown,
    ).toBe(false);
  });

  it('the same pages under titles that print other numbers: review (a mislabeled volume)', () => {
    const v = classifyPictures(
      ['HファイルNo.32'],
      ['HファイルNo.31'],
      measure(),
      measure(),
      R,
      known,
    );
    expect(v).toMatchObject({ cls: 'review', rule: 'numbers' });
    expect(titleNumbers('怨獄紅 【完全版】 上')).toEqual(['上']);
  });

  it('one holds the other and much more: review; little in common or too few pages: different', () => {
    expect(
      classifyPictures(['X'], ['X'], measure({ aInB: 1, bInA: 0.4 }), measure(), R, known).rule,
    ).toBe('holds_other');
    expect(
      classifyPictures(['X'], ['X'], measure({ aInB: 0.3, bInA: 0.2 }), measure(), R, known).cls,
    ).toBe('different');
    expect(
      classifyPictures(
        ['X'],
        ['X'],
        measure({ matched: 9, pagesA: 9, pagesB: 9 }),
        measure(),
        R,
        known,
      ).cls,
    ).toBe('different');
  });
});

describe('manga D1: the page index', () => {
  /** Seeded random 64-bit hashes; a copy flips up to `flips` bits of each page. */
  function books(n: number, pagesEach: number, copies: number, flips: number): PictureBook[] {
    let s = 12345;
    const rnd = () => (s = (Math.imul(s, 1103515245) + 12345) >>> 0);
    const hex = (hi: number, lo: number) =>
      hi.toString(16).padStart(8, '0') + lo.toString(16).padStart(8, '0');
    const out: PictureBook[] = [];
    for (let b = 0; b < n; b++) {
      const pages = Array.from({ length: pagesEach }, () => [rnd(), rnd()]);
      out.push({
        id: out.length,
        pictures: pages.map(([h, l]) => ({ phash: hex(h, l), side: 1000, quant: null })),
      });
      if (b < copies) {
        out.push({
          id: out.length,
          pictures: pages.map(([h, l]) => {
            let hh = h;
            for (let f = 0; f < flips; f++) hh ^= 1 << rnd() % 32;
            return { phash: hex(hh >>> 0, l), side: 1200, quant: null };
          }),
        });
      }
    }
    return out;
  }

  it('finds every pair an exhaustive comparison finds (within 4 bits)', () => {
    const all = books(120, 30, 40, 3);
    const index = buildPictureIndex(all, { commonBooks: 50 });
    const found = new Set(
      pictureCandidates(index, { minShared: 3, maxDistance: 4 }).map((c) => `${c.a}:${c.b}`),
    );
    const dist = (x: string, y: string) =>
      popcount32((parseInt(x.slice(0, 8), 16) ^ parseInt(y.slice(0, 8), 16)) >>> 0) +
      popcount32((parseInt(x.slice(8), 16) ^ parseInt(y.slice(8), 16)) >>> 0);
    let expected = 0;
    for (let i = 0; i < all.length; i++) {
      for (let j = i + 1; j < all.length; j++) {
        let shared = 0;
        for (const p of all[i].pictures)
          if (all[j].pictures.some((q) => dist(p.phash, q.phash) <= 4)) shared++;
        if (shared >= 3) {
          expected++;
          expect(found.has(`${i}:${j}`)).toBe(true);
        }
      }
    }
    expect(expected).toBe(40);
    const m = measurePictures(all[0], all[1], index, { maxDistance: 4 });
    expect(m).toMatchObject({ matched: 30, aInB: 1, bInA: 1 });
  });

  it('a page found in more than commonBooks books (a blank page, an ad) is left out', () => {
    const ad = { phash: '0123456789abcdef', side: 1000, quant: null };
    const all: PictureBook[] = Array.from({ length: 60 }, (_, i) => ({
      id: i,
      pictures: [ad, { phash: (i + 1).toString(16).padStart(16, '7'), side: 1000, quant: null }],
    }));
    const index = buildPictureIndex(all, { commonBooks: 50 });
    expect(index.commonPages).toBe(60);
    expect(pictureCandidates(index, { minShared: 1, maxDistance: 4 })).toEqual([]);
  });
});

describe('manga D1: the colour measure', () => {
  it('a grey page measures near 0, a coloured one far more', async () => {
    const grey = await picture(5, 400, 90);
    const colour = await tinted(grey);
    expect((await imageFactOf(grey))!.chroma).toBeLessThan(1);
    expect((await imageFactOf(colour))!.chroma).toBeGreaterThan(DEFAULT_PICTURE_RULES.colourChroma);
    expect(chromaOfPixels(Buffer.from([10, 10, 10, 200, 50, 50]), 3)).toBe(75);
  });
});

// ---------------------------------------------------------------- stage 3 end to end

describe('manga D1: stage 3 compares picture books by their pages', () => {
  let env: CleanupEnv;
  const ids: Record<string, number> = {};
  const uuids: Record<string, string> = {};
  let user: string;

  const settle = async () => {
    await until("stage 3's analysis ready or failed", async () => {
      await env.service.tick();
      const st = getStage(env.cleanupDb, env.libraryId(), 3).state;
      return st === 'ready' || st === 'failed' ? st : null;
    });
  };
  const pair = (x: string, y: string) => {
    const [a, b] = ids[x] < ids[y] ? [ids[x], ids[y]] : [ids[y], ids[x]];
    return env.cleanupDb
      .prepare(`SELECT * FROM content_pairs WHERE source = 'pictures' AND a_id = ? AND b_id = ?`)
      .get(a, b) as { class: string; rule: string; keep_id: number | null; id: number } | undefined;
  };

  beforeAll(async () => {
    const made = await makeCleanupEnv({
      service: { stage3Reader: new InProcessReader(bundle, IMPORT), counterBuild: 'test' },
    });
    env = made.env;
    const lo = await pages(100, 12, 600, 70);
    const hi = await pages(100, 12, 1000, 90);
    const other = await pages(300, 12, 800, 80);
    const colour = await Promise.all(hi.map(tinted));
    const add = (key: string, title: string, epub: Buffer, year = 2020) =>
      env.lib
        .addBook({ title, authors: ['作者'], epub, timestamp: `${year}-01-01 00:00:00+00:00` })
        .then((id) => (ids[key] = id));
    await add('LO', 'まんが 1', pictureEpub('まんが 1', lo), 2019);
    await add('HI', 'まんが 1', pictureEpub('まんが 1', hi), 2021);
    await add('SAME', 'まんが (1)', pictureEpub('まんが (1)', lo), 2022);
    await add('NEW', 'まんが 新装版 1', pictureEpub('まんが 新装版 1', hi));
    await add('COL', 'まんが 1', pictureEpub('まんが 1', colour));
    await add('V2', 'まんが 2', pictureEpub('まんが 2', other));
    await made.setup();
    const mdb = new Database(env.lib.dbFile, { readonly: true });
    for (const [k, id] of Object.entries(ids))
      uuids[k] = (
        mdb.prepare('SELECT uuid FROM books WHERE id = ?').get(id) as { uuid: string }
      ).uuid;
    mdb.close();
    user = env.userToken();
    const ref = path.join(env.dbDir, 'cleanup', 'reference-sample');
    fs.mkdirSync(ref, { recursive: true });
    fs.writeFileSync(
      path.join(ref, 'manga-picture-pairs.json'),
      JSON.stringify({
        pairs: [
          { aUuid: uuids.LO, bUuid: uuids.HI, truth: 'remove_a' },
          { aUuid: uuids.HI, bUuid: uuids.NEW, truth: 'stay' },
          { aUuid: uuids.HI, bUuid: uuids.V2, truth: 'stay' },
        ],
      }),
    );
    fs.writeFileSync(path.join(ref, 'gold800.json'), JSON.stringify({}));
    fs.writeFileSync(path.join(ref, 'stage3-pairs.json'), JSON.stringify({ pairs: [] }));
    await request(env.app)
      .put('/api/v1/cleanup/settings')
      .set(auth(user))
      .send({
        gate: {
          labeledBooksFile: path.join(ref, 'gold800.json'),
          duplicatePairsFile: path.join(ref, 'stage3-pairs.json'),
          picturePairsFile: path.join(ref, 'manga-picture-pairs.json'),
        },
      })
      .expect(200);
  });

  afterAll(async () => {
    await env?.close();
  });

  it('Preview: the copies by their pages, editions apart, the sharper copy kept, the gate passed', async () => {
    env.cleanupDb.prepare(`UPDATE stages SET mode = 'analyse' WHERE stage IN (1, 2, 3)`).run();
    await settle();
    const p = getStage(env.cleanupDb, env.libraryId(), 3).progress as Record<string, unknown>;
    expect(p.phase).toBe('done');
    expect(p.picturesVersion).toBe(PICTURES_VERSION);
    expect(p.picturesRead).toBe(6);
    // The low-resolution copies go, the sharper one stays.
    expect(pair('LO', 'HI')).toMatchObject({ class: 'duplicate', keep_id: ids.HI });
    expect(pair('SAME', 'HI')).toMatchObject({ class: 'duplicate', keep_id: ids.HI });
    // The same pages at the same quality: the older record stays.
    expect(pair('LO', 'SAME')).toMatchObject({ class: 'duplicate', keep_id: ids.LO });
    // Another edition, and the colour copy: both stay.
    expect(pair('HI', 'NEW')).toMatchObject({ class: 'never', rule: 'edition' });
    expect(pair('HI', 'COL')).toMatchObject({ class: 'never', rule: 'colour' });
    expect(pair('HI', 'V2')).toBeUndefined();
    const removed = env.cleanupDb
      .prepare(
        `SELECT calibre_id, source FROM proposed_changes WHERE stage = 3 AND state = 'proposed' ORDER BY calibre_id`,
      )
      .all() as { calibre_id: number; source: string }[];
    expect(removed).toEqual(
      [ids.LO, ids.SAME]
        .sort((x, y) => x - y)
        .map((id) => ({ calibre_id: id, source: 'stage3:pictures' })),
    );
    const gate = p.gate as {
      passed: boolean;
      pictures: { checked: number; right: number; wrong: unknown[] };
    };
    expect((gate as unknown as { problems: string[] }).problems).toEqual([]);
    expect(gate.passed).toBe(true);
    expect(gate.pictures).toMatchObject({ checked: 3, right: 3, wrong: [] });
    // Nothing written to Calibre.
    expect(env.cleanupDb.prepare('SELECT COUNT(*) AS n FROM batches').get()).toEqual({ n: 0 });
  });

  it('the review row’s page: a small JPEG of the copy’s picture', async () => {
    const x = pair('LO', 'HI')!;
    const res = await request(env.app)
      .get(`/api/v1/cleanup/stage3/pairs/${x.id}/page?side=b&at=3`)
      .set(auth(user))
      .buffer(true)
      .parse((r, cb) => {
        const parts: Buffer[] = [];
        r.on('data', (c: Buffer) => parts.push(c));
        r.on('end', () => cb(null, Buffer.concat(parts)));
      });
    expect(res.status).toBe(200);
    expect(res.headers['content-type']).toBe('image/jpeg');
    expect((await sharp(res.body as Buffer).metadata()).height).toBe(300);
    // Kept only in CACHE_DIR/cleanup/pages, never beside the Calibre library.
    const kept = fs.readdirSync(path.join(env.cacheDir, 'cleanup', 'pages'));
    expect(kept).toHaveLength(1);
    expect(kept[0]).toMatch(/^[0-9a-f]{40}\.jpg$/);
    const jpgs: string[] = [];
    const walk = (d: string) => {
      for (const e of fs.readdirSync(d, { withFileTypes: true }))
        if (e.isDirectory()) walk(path.join(d, e.name));
        else if (e.name.endsWith('.jpg') && e.name !== 'cover.jpg') jpgs.push(e.name);
    };
    walk(env.root.dir);
    expect(jpgs).toEqual([]);
    const pairs = await request(env.app)
      .get('/api/v1/cleanup/stage3/pairs?view=pictures')
      .set(auth(user));
    expect(pairs.body.items[0].pictures.same.pagesA).toBe(12);
  });

  it('a finished analysis made before the picture rules reads only what it lacks and makes the pairs again', async () => {
    const p = getStage(env.cleanupDb, env.libraryId(), 3).progress as Record<string, unknown>;
    env.cleanupDb
      .prepare(
        `UPDATE stages SET progress_json = json_set(progress_json, '$.picturesVersion', 0) WHERE stage = 3`,
      )
      .run();
    env.cleanupDb.prepare(`DELETE FROM content_pairs WHERE source = 'pictures'`).run();
    await settle();
    const after = getStage(env.cleanupDb, env.libraryId(), 3).progress as Record<string, unknown>;
    expect(after.analysisId).toBe(p.analysisId);
    expect(after.picturesVersion).toBe(PICTURES_VERSION);
    expect(after.picturesRead).toBe(0);
    expect(pair('LO', 'HI')).toMatchObject({ class: 'duplicate', keep_id: ids.HI });
  });

  it('page facts read before the colour measure: the colour of sampled pages, the file hash kept', async () => {
    // As the 3,914 books stage 3's Preview hashed: pages and file hash, no colour.
    const strip = env.cleanupDb.prepare(
      `UPDATE text_facts SET images_json = (SELECT json_group_array(json_remove(value, '$.chroma'))
         FROM json_each(text_facts.images_json)) WHERE calibre_id = ?`,
    );
    for (const k of ['LO', 'HI', 'COL']) strip.run(ids[k]);
    const sha = (k: string) =>
      (
        env.cleanupDb.prepare('SELECT sha256 FROM text_facts WHERE calibre_id = ?').get(ids[k]) as {
          sha256: string;
        }
      ).sha256;
    const before = sha('HI');
    expect(before).toMatch(/^[0-9a-f]{64}$/);
    env.cleanupDb
      .prepare(
        `UPDATE stages SET progress_json = json_set(progress_json, '$.picturesVersion', 0) WHERE stage = 3`,
      )
      .run();
    await settle();
    expect(pair('LO', 'HI')).toMatchObject({ class: 'duplicate', keep_id: ids.HI });
    expect(pair('HI', 'COL')).toMatchObject({ class: 'never', rule: 'colour' });
    const chroma = JSON.parse(
      (
        env.cleanupDb
          .prepare('SELECT images_json FROM text_facts WHERE calibre_id = ?')
          .get(ids.HI) as {
          images_json: string;
        }
      ).images_json,
    ) as { chroma?: number }[];
    expect(chroma.filter((c) => typeof c.chroma === 'number').length).toBe(12);
    expect(sha('HI')).toBe(before);
  });

  it('stage 3’s labeled books count only in their own library (an id in another library is another book)', async () => {
    // A label naming book LO's id as an omnibus: in its own library (the primary) it counts.
    const ref = path.join(env.dbDir, 'cleanup', 'reference-sample', 'gold800.json');
    fs.writeFileSync(ref, JSON.stringify({ [ids.LO]: { kind: 'omnibus', fmt: 'manga' } }));
    env.cleanupDb
      .prepare(
        `UPDATE stages SET progress_json = json_set(progress_json, '$.picturesVersion', 0) WHERE stage = 3`,
      )
      .run();
    await settle();
    const gate = (
      getStage(env.cleanupDb, env.libraryId(), 3).progress as {
        gate: { kinds: { missed: unknown[] } };
      }
    ).gate;
    expect(gate.kinds.missed).toHaveLength(1);
    // Moved out to another library: no longer this library's label.
    env.cleanupDb.pragma('foreign_keys = OFF');
    env.cleanupDb
      .prepare(
        `INSERT INTO calibre_moves (change_id, batch_id, from_library_id, from_calibre_id, from_uuid,
           to_library_id, to_calibre_id, to_uuid, source_row_id, state, moved_at)
         VALUES (1, 'b', ?, ?, ?, 'other-library', 1, 'u', 's', 'moved', 1)`,
      )
      .run(env.libraryId(), ids.LO, uuids.LO);
    env.cleanupDb.pragma('foreign_keys = ON');
    env.cleanupDb
      .prepare(
        `UPDATE stages SET progress_json = json_set(progress_json, '$.picturesVersion', 0) WHERE stage = 3`,
      )
      .run();
    await settle();
    const again = (
      getStage(env.cleanupDb, env.libraryId(), 3).progress as {
        gate: { kinds: { missed: unknown[] } };
      }
    ).gate;
    expect(again.kinds.missed).toHaveLength(0);
  });
});

// ---------------------------------------------------------------- the new arrivals

describe('manga D1: new picture books are checked by their pages before they are added', () => {
  let env: CleanupEnv;
  let sources: string;
  let src: string;

  const settle = async () => {
    await until('the library not busy', () => !env.service.libraryBusy());
  };
  const steps = async (max = 300) => {
    for (let i = 0; i < max; i++) {
      await settle();
      const r = await env.service.arrivals.step();
      if (r === 'idle' || r === 'wait') return;
    }
  };
  const outcome = (rel: string) =>
    env.cleanupDb
      .prepare(
        `SELECT outcome, detail FROM calibre_arrival_files WHERE rel_path = ? AND gone_at IS NULL`,
      )
      .get(rel) as { outcome: string; detail: string | null };

  beforeAll(async () => {
    sources = fs.mkdtempSync(path.join(os.tmpdir(), 'ttsu-d1-'));
    src = path.join(sources, 'manga');
    fs.mkdirSync(src, { recursive: true });
    const made = await makeCleanupEnv({
      service: {
        stage3Reader: new InProcessReader(bundle, IMPORT),
        counterBuild: 'test',
        bookSourcesDir: sources,
        bookSourcesReadOnly: false,
      },
    });
    env = made.env;
    const mid = await pages(500, 12, 800, 80);
    const third = await pages(700, 12, 800, 80);
    await env.lib.addBook({
      title: 'ぶっく 1',
      authors: ['作者'],
      epub: pictureEpub('ぶっく 1', mid),
    });
    await env.lib.addBook({
      title: 'ぶっく 3',
      authors: ['作者'],
      epub: pictureEpub('ぶっく 3', third),
    });
    await made.setup();
    const user = env.userToken();
    await request(env.app)
      .post('/api/v1/cleanup-apply/heartbeat')
      .set(auth(env.applyToken()))
      .send(healthyHeartbeat())
      .expect(200);
    updateSettings(env.cleanupDb, {
      arrivals: {
        ...getSettings(env.cleanupDb).arrivals,
        pairs: [{ id: 'mg', source: 'manga', libraryId: env.libraryId() }],
        settleMinutes: 0,
        handCheckMinutes: 0,
      },
      ai: { ...getSettings(env.cleanupDb).ai, booksArrivalsDesign: 'E' },
    });
    env.cleanupDb.prepare(`UPDATE stages SET mode = 'analyse' WHERE stage BETWEEN 1 AND 5`).run();
    void user;
    // A smaller copy of volume 1 (not added), a sharper one (added, the old one removed after),
    // a copy larger but more compressed on every page (to look at), a new volume (added), a PDF.
    fs.writeFileSync(
      path.join(src, 'small 1.epub'),
      pictureEpub('ぶっく 1', await pages(500, 12, 600, 70)),
    );
    fs.writeFileSync(
      path.join(src, 'sharp 1.epub'),
      pictureEpub('ぶっく 1', await pages(500, 12, 1200, 92)),
    );
    fs.writeFileSync(
      path.join(src, 'mixed 3.epub'),
      pictureEpub('ぶっく 3', await pages(700, 12, 1200, 30)),
    );
    fs.writeFileSync(
      path.join(src, 'vol 2.epub'),
      pictureEpub('ぶっく 2', await pages(600, 12, 800, 80)),
    );
    fs.writeFileSync(path.join(src, 'scan.pdf'), '%PDF-1.4');
  });

  afterAll(async () => {
    await env?.close();
    fs.rmSync(sources, { recursive: true, force: true });
  });

  it('Preview: a copy is not added, a better one is, a choice waits; the folder’s not-imported count', async () => {
    // The library's stage 3 reads its picture books first (the run waits for its analysis).
    env.service.arrivals.setMode('analyse');
    env.service.arrivals.requestRun();
    await steps();
    expect(outcome('small 1.epub')).toMatchObject({ outcome: 'duplicate' });
    expect(outcome('small 1.epub').detail).toMatch(/same pages/);
    expect(outcome('sharp 1.epub').outcome).toBe('better');
    expect(outcome('mixed 3.epub')).toMatchObject({ outcome: 'better_review' });
    expect(outcome('vol 2.epub').outcome).toBe('new');
    expect(outcome('scan.pdf').outcome).toBe('not_imported');
    const review = env.cleanupDb
      .prepare(`SELECT kind, detail_json FROM calibre_arrival_reviews`)
      .all() as { kind: string; detail_json: string }[];
    expect(review.map((r) => r.kind)).toEqual(['better_copy']);
    const status = await request(env.app)
      .get('/api/v1/cleanup/arrivals')
      .set(auth(env.userToken()));
    expect(status.body.pairs[0].notImported).toBe(1);
    const csv = await request(env.app)
      .get(`/api/v1/cleanup/arrivals/not-imported.csv?library=${env.libraryId()}`)
      .set(auth(env.userToken()));
    expect(csv.text).toContain('scan.pdf');
  });
});

describe('manga D1: migration 45', () => {
  it('opens again the picture books decided "new" before their pages were compared', () => {
    const m = CLEANUP_MIGRATIONS.find((x) => x.version === 45)!;
    const db = new Database(':memory:');
    db.exec(`CREATE TABLE content_pairs (id INTEGER PRIMARY KEY, analysis_id TEXT, source TEXT, class TEXT);
      CREATE TABLE calibre_arrival_files (id INTEGER PRIMARY KEY, outcome TEXT, gone_at INTEGER, facts_json TEXT);`);
    const put = db.prepare(
      'INSERT INTO calibre_arrival_files (outcome, gone_at, facts_json) VALUES (?, ?, ?)',
    );
    put.run('new', null, JSON.stringify({ compared: true, text: { imageOnly: true } }));
    put.run('new', null, JSON.stringify({ compared: true, text: { imageOnly: false } }));
    put.run('added', null, JSON.stringify({ compared: true, text: { imageOnly: true } }));
    put.run(
      'new',
      null,
      JSON.stringify({ compared: true, pictures: 'matched', text: { imageOnly: true } }),
    );
    db.exec(m.sql);
    const compared = (
      db
        .prepare(
          `SELECT json_extract(facts_json, '$.compared') AS c FROM calibre_arrival_files ORDER BY id`,
        )
        .all() as {
        c: number | null;
      }[]
    ).map((r) => r.c);
    expect(compared).toEqual([null, 1, 1, 1]);
  });
});
