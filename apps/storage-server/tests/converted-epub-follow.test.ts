/**
 * Converted EPUBs follow Calibre (epub-follow/rules.ts, epub-follow/follow.ts, cleanup.db 64):
 * the OPF rules, the first look at each converted book (the formats pass's placeholder
 * conversions and part C's embedded imports; never another conversion, a book part C has not
 * embedded yet or one whose placeholders are still open), the claim through the sidecar's embed
 * job (part C's first embeds first, Preview hands out nothing, ids above FOLLOW_BASE), the
 * answers (embedded, gone, failed three times), the formats Undo's record after an embed (only
 * when nothing but the OPF and the covers changed), a change in Calibre and its quiet wait, a
 * lease that ran out, and Off. The sidecar is played by the test: claim, the file rewritten as
 * calibre 9.18's embed_metadata does (proved in .tmp-e2e/embph/probe), done.
 */
import Database from 'better-sqlite3';
import fs from 'fs';
import path from 'path';
import request from 'supertest';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { CONVERTED_CHECK_MS } from '../src/cleanup/arrivals/converted-books';
import {
  calibreChanged,
  fileDiffers,
  langKey,
  parseOpf,
  peopleDropped,
  type CalibreValues,
  holdReason,
} from '../src/cleanup/epub-follow/rules';
import { FOLLOW_BASE, zipSignature, type EpubFollow } from '../src/cleanup/epub-follow/follow';
import { statFileSync } from '../src/calibre/source-fs';
import { type CleanupEnv, makeCleanupEnv } from './helpers/cleanup-env';
import { makeZip } from './helpers/epub-fixture';
import { addStage2Tables, setStage2Fields } from './helpers/stage2-fixture';

const auth = (t: string) => ({ Authorization: `Bearer ${t}` });
const esc = (s: string) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;');

/** calibre's OPF (2.0 as its converter and embed_metadata write it). */
function opf(m: {
  title: string;
  authors: string[];
  language: string | null;
  series?: { name: string; index: number } | null;
}): string {
  return `<?xml version="1.0" encoding="utf-8"?>
<package xmlns="http://www.idpf.org/2007/opf" unique-identifier="uuid_id" version="2.0">
  <metadata xmlns:dc="http://purl.org/dc/elements/1.1/" xmlns:opf="http://www.idpf.org/2007/opf">
    <dc:title>${esc(m.title)}</dc:title>
${m.authors.map((a) => `    <dc:creator opf:file-as="${esc(a)}" opf:role="aut">${esc(a)}</dc:creator>`).join('\n')}
    <dc:language>${m.language ?? 'und'}</dc:language>
    <dc:identifier id="uuid_id" opf:scheme="uuid">x</dc:identifier>
${m.series ? `    <meta name="calibre:series" content="${esc(m.series.name)}"/>\n    <meta name="calibre:series_index" content="${m.series.index.toFixed(1)}"/>` : ''}
    <meta name="cover" content="cover"/>
  </metadata>
  <manifest><item id="titlepage" href="titlepage.xhtml" media-type="application/xhtml+xml"/>
    <item id="p1" href="index_split_000.xhtml" media-type="application/xhtml+xml"/>
    <item id="cover" href="cover_image.jpg" media-type="image/jpeg"/></manifest>
  <spine><itemref idref="titlepage"/><itemref idref="p1"/></spine>
</package>`;
}

function epub(
  meta: Parameters<typeof opf>[0],
  cover = 'generated',
  page = '<p>本文です。</p>',
): Buffer {
  return makeZip([
    { name: 'mimetype', data: 'application/epub+zip' },
    {
      name: 'META-INF/container.xml',
      data: `<?xml version="1.0"?><container version="1.0" xmlns="urn:oasis:names:tc:opendocument:xmlns:container"><rootfiles><rootfile full-path="content.opf" media-type="application/oebps-package+xml"/></rootfiles></container>`,
    },
    { name: 'content.opf', data: opf(meta) },
    { name: 'titlepage.xhtml', data: '<html><body><img src="cover_image.jpg"/></body></html>' },
    { name: 'index_split_000.xhtml', data: `<html><body>${page}</body></html>` },
    { name: 'cover_image.jpg', data: `cover:${cover}` },
  ]);
}

describe('converted EPUBs follow Calibre: the rules', () => {
  it("reads calibre's OPF: title, authors (aut only), series, languages", () => {
    const v = parseOpf(
      opf({
        title: '今日も & 明日も',
        authors: ['作者 一', '作者 二'],
        language: 'ja',
        series: { name: 'シリーズ', index: 2 },
      }).replace('</metadata>', '<dc:creator opf:role="ill">絵描き</dc:creator></metadata>'),
    );
    expect(v).toEqual({
      title: '今日も & 明日も',
      authors: ['作者 一', '作者 二'],
      series: 'シリーズ',
      seriesIndex: 2,
      languages: ['ja'],
    });
    expect(parseOpf(opf({ title: 'in', authors: ['Unknown'], language: 'en' }))).toMatchObject({
      title: 'in',
      authors: ['Unknown'],
      series: null,
      seriesIndex: null,
      languages: ['en'],
    });
  });

  it('compares languages the way calibre writes them (jpn = ja; none = und)', () => {
    expect(langKey('jpn')).toBe('ja');
    expect(langKey('ja')).toBe('ja');
    expect(langKey('eng')).toBe('en');
    expect(langKey('zho')).toBe('zh');
    expect(langKey('und')).toBeNull();
    const cal: CalibreValues = {
      title: '本',
      authors: ['作者'],
      series: null,
      seriesIndex: null,
      languages: ['jpn'],
      cover: null,
    };
    expect(
      fileDiffers(cal, {
        title: '本',
        authors: ['作者'],
        series: null,
        seriesIndex: null,
        languages: ['ja'],
      }),
    ).toEqual([]);
    expect(
      fileDiffers(
        { ...cal, languages: [] },
        { title: '本', authors: ['作者'], series: null, seriesIndex: null, languages: ['und'] },
      ),
    ).toEqual([]);
    expect(
      fileDiffers(cal, {
        title: 'in',
        authors: ['Unknown'],
        series: null,
        seriesIndex: null,
        languages: ['en'],
      }),
    ).toEqual(['title', 'authors', 'languages']);
    expect(
      fileDiffers(
        { ...cal, series: 'S', seriesIndex: 3 },
        { title: '本', authors: ['作者'], series: 'S', seriesIndex: 2, languages: ['ja'] },
      ),
    ).toEqual(['series']);
  });

  it('a cover signature first known later is no change; a different one is', () => {
    const a: CalibreValues = {
      title: '本',
      authors: ['作者'],
      series: null,
      seriesIndex: null,
      languages: ['jpn'],
      cover: null,
    };
    expect(calibreChanged(a, { ...a, cover: '10:20' })).toEqual([]);
    expect(calibreChanged({ ...a, cover: '10:20' }, { ...a, cover: '11:30' })).toEqual(['cover']);
    expect(calibreChanged(a, { ...a, languages: ['eng'], seriesIndex: null })).toEqual([
      'languages',
    ]);
  });

  it("finds the people Calibre's authors leave out (calibre's Unknown is nobody)", () => {
    expect(peopleDropped(['鴨志田一', '草野ほうき'], ['鴨志田一'])).toEqual(['草野ほうき']);
    expect(peopleDropped(['藤子・Ｆ・不二雄'], ['藤子・F・不二雄'])).toEqual([]);
    expect(peopleDropped(['矢吹健太朗'], ['矢吹健太朗', '長谷見沙貴'])).toEqual([]);
    expect(peopleDropped(['Unknown'], ['橋本紡'])).toEqual([]);
    expect(peopleDropped(['Ann  Lee'], ['ann lee'])).toEqual([]);
  });

  it('holds what the cleanup knows wrong or in doubt, never an empty field (holdReason)', () => {
    const cal = {
      title: '02df1853d258f5f5',
      authors: ['Unknown'],
      series: null,
      seriesIndex: null,
      languages: ['eng'],
      cover: null,
    };
    const base = {
      kind: 'placeholder' as const,
      calibre: cal,
      fileAuthors: ['Unknown'],
      yours: new Set<string>(),
      open: [] as string[],
      confirmed: new Set<string>(),
    };
    // A placeholder conversion's title as the placeholders pass put it back: held. Calibre's
    // "Unknown" is no value to confirm.
    expect(holdReason(base)).toBe(
      "Calibre's title is still the converted file's, not confirmed by “Details from the stores” or by you",
    );
    expect(holdReason({ ...base, confirmed: new Set(['title']) })).toBeNull();
    expect(holdReason({ ...base, yours: new Set(['title']) })).toBeNull();
    const named = { ...cal, title: '漫画 1', authors: ['作者'] };
    expect(holdReason({ ...base, calibre: named, confirmed: new Set(['title']) })).toBe(
      "Calibre's authors are still the converted file's, not confirmed by “Details from the stores” or by you",
    );
    // An import's values are part C's: only open changes and dropped people hold it.
    expect(holdReason({ ...base, kind: 'import', calibre: named })).toBeNull();
    // An open change of a field Calibre holds a value of: held, any class or stage.
    expect(holdReason({ ...base, kind: 'import', calibre: named, open: ['authors'] })).toBe(
      'The cleanup has an open change of its authors: written into the EPUB once settled',
    );
    expect(
      holdReason({ ...base, kind: 'import', calibre: named, open: ['series_index', 'title'] }),
    ).toBe('The cleanup has an open change of its title: written into the EPUB once settled');
    // A change that only fills an empty field holds nothing (the embed writes no value there).
    expect(
      holdReason({
        ...base,
        kind: 'import',
        calibre: { ...named, languages: [] },
        open: ['series', 'languages'],
      }),
    ).toBeNull();
    expect(
      holdReason({
        ...base,
        kind: 'import',
        calibre: { ...named, series: '漫画', seriesIndex: 1 },
        open: ['series_index'],
      }),
    ).toBe('The cleanup has an open change of its series: written into the EPUB once settled');
    // Your field: never held for the cleanup's change of it.
    expect(
      holdReason({
        ...base,
        kind: 'import',
        calibre: named,
        open: ['title'],
        yours: new Set(['title']),
      }),
    ).toBeNull();
    // Dropped people first.
    expect(
      holdReason({
        ...base,
        kind: 'import',
        calibre: named,
        fileAuthors: ['作者', '絵師'],
        open: ['title'],
      }),
    ).toBe("Calibre's authors leave out 絵師, whom the EPUB credits");
  });

  it('the zip signature leaves out only the OPF and the covers', () => {
    const e = (name: string, crc: number) => ({ name, crc32: crc, size: 1 });
    const base = [e('content.opf', 1), e('cover_image.jpg', 2), e('a.xhtml', 3)];
    const sig = zipSignature(base, 'content.opf');
    expect(
      zipSignature(
        [e('content.opf', 9), e('cover_image.jpg', 8), e('a.xhtml', 3), e('cover.jpg', 7)],
        'content.opf',
      ),
    ).toBe(sig);
    expect(
      zipSignature([e('content.opf', 1), e('cover_image.jpg', 2), e('a.xhtml', 4)], 'content.opf'),
    ).not.toBe(sig);
  });
});

/** A time after every look-again stage 4 records in these tests. */
const LATER = Date.UTC(2100, 0, 1);

describe('converted EPUBs follow Calibre: the pass', () => {
  let env: CleanupEnv;
  let lib: string;
  let ids: Record<string, number>;
  let uuids: Record<string, string>;
  let follow: EpubFollow;
  let apply: string;
  let user: string;

  const file = (k: string) => {
    const dir = env.lib.bookDir(ids[k]);
    return path.join(dir, fs.readdirSync(dir).find((f) => f.endsWith('.epub'))!);
  };
  const row = (k: string) =>
    env.cleanupDb
      .prepare('SELECT * FROM calibre_epub_follow WHERE calibre_uuid = ?')
      .get(uuids[k]) as Record<string, unknown> | undefined;
  const claim = async () =>
    (
      await request(env.app)
        .post('/api/v1/cleanup-apply/arrivals/embed/claim')
        .set(auth(apply))
        .send({})
    ).body.embed as {
      calibreLibrary: string | null;
      books: { unitId: number; calibreId: number; uuid: string }[];
    } | null;
  const done = (results: unknown[]) =>
    request(env.app)
      .post('/api/v1/cleanup-apply/arrivals/embed/done')
      .set(auth(apply))
      .send({ results })
      .expect(200);
  /** What calibre's embed_metadata does to the file: the OPF and the cover, the same time. */
  const embedAs = (k: string, meta: Parameters<typeof opf>[0], page?: string) => {
    const f = file(k);
    const before = fs.statSync(f);
    fs.writeFileSync(f, epub(meta, 'calibre', page));
    fs.utimesSync(f, before.atime, new Date(before.mtimeMs + 60_000));
  };
  async function steps() {
    await follow.lookAgain();
  }

  beforeEach(async () => {
    const made = await makeCleanupEnv({ leaseSeconds: 3600 });
    env = made.env;
    addStage2Tables(env.lib);
    const add = (
      title: string,
      e: Buffer,
      extra: Partial<{ series: { name: string; index: number }; authors: string[] }> = {},
    ) =>
      env.lib.addBook({
        title,
        authors: extra.authors ?? ['作者'],
        cover: 'jpeg',
        epub: e,
        ...(extra.series ? { series: extra.series } : {}),
      });
    const placeholder = epub({ title: 'in', authors: ['Unknown'], language: 'en' });
    ids = {
      // The formats pass's comic conversion: Calibre right, the EPUB "in".
      COMIC: await add('今日もいい天気 2', placeholder, {
        series: { name: '今日もいい天気', index: 2 },
      }),
      // A TXT conversion, Calibre without a language.
      TXT: await add('半分の月', epub({ title: 'book', authors: ['Unknown'], language: 'en' })),
      // A Kindle file's conversion has its own metadata: never followed.
      AZW3: await add('別の題', epub({ title: '別の題', authors: ['作者'], language: 'ja' })),
      // Placeholders still open: waits.
      HELD: await add('待つ本', placeholder),
      // Part C's import, embedded once: holds Calibre's values.
      IMPORT: await add('漫画 1', epub({ title: '漫画 1', authors: ['作者'], language: 'ja' })),
      // Part C's import not embedded yet: part C's own job does it first.
      FRESH: await add('漫画 2', epub({ title: 'in', authors: ['Unknown'], language: 'en' })),
    };
    setStage2Fields(env.lib, ids.COMIC, { languages: ['jpn'] });
    setStage2Fields(env.lib, ids.AZW3, { languages: ['jpn'] });
    setStage2Fields(env.lib, ids.HELD, { languages: ['jpn'] });
    setStage2Fields(env.lib, ids.IMPORT, { languages: ['jpn'] });
    setStage2Fields(env.lib, ids.FRESH, { languages: ['jpn'] });
    // Calibre's covers older than the files (the import's embed wrote its cover after).
    for (const k of Object.keys(ids)) {
      const c = path.join(env.lib.bookDir(ids[k]), 'cover.jpg');
      const old = new Date(Date.now() - 3600_000);
      fs.utimesSync(c, old, old);
    }
    const meta = new Database(path.join(env.lib.dir, 'metadata.db'));
    uuids = Object.fromEntries(
      Object.entries(ids).map(([k, id]) => [
        k,
        (meta.prepare('SELECT uuid FROM books WHERE id = ?').get(id) as { uuid: string }).uuid,
      ]),
    );
    meta.close();
    await made.setup();
    lib = env.libraryId();
    apply = env.applyToken();
    user = env.userToken();
    // The sidecar's login (the claim answers only when Calibre's content server is set), and no
    // quiet wait unless a test asks for one.
    await request(env.app)
      .put('/api/v1/cleanup/settings')
      .set(auth(user))
      .send({
        contentServerUrl: 'http://127.0.0.1:9',
        calibreUsername: 'u',
        calibreLibraryId: 'library',
        epubFollow: { quietMinutes: 0, leaseMinutes: 15 },
      })
      .expect(200);
    await request(env.app)
      .put('/api/v1/cleanup/secrets/calibrePassword')
      .set(auth(user))
      .send({ value: 'pw' })
      .expect(200);
    // The settings above woke the service's round, which runs this pass in the background. Let it
    // finish before the converted books are recorded below: a turn still running later would look at
    // them first, before a test changes their files (it did on a busy PC: the import's first look saw
    // the file before embedAs, so the test's look found nothing to hold).
    await env.service.tick();
    await env.service.lp(lib).epubFollowRunning;
    const db = env.cleanupDb;
    const methods: Record<string, [string, string]> = {
      COMIC: ['comic', 'CBZ'],
      TXT: ['txt', 'TXT'],
      AZW3: ['convert', 'AZW3'],
      HELD: ['comic', 'CBZ'],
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
      const st = statFileSync(file(k))!;
      db.prepare(
        `INSERT INTO calibre_format_writes (change_id, batch_id, library_id, kind, calibre_id, calibre_uuid, state, written_at)
         VALUES (?, 'fb-1', ?, 'convert', ?, ?, 'written', 1)`,
      ).run(change, lib, ids[k], uuids[k]);
      db.prepare(
        `INSERT INTO calibre_format_store (change_id, state, stored_size, stored_mtime, checked_at) VALUES (?, 'same', ?, ?, 1)`,
      ).run(change, st.size, st.mtimeMs);
    }
    // Stage 4 looked the placeholder conversions up again and wrote their title and authors (the
    // values Calibre holds): settled, so not held (holdReason).
    const confirm = db.prepare(
      `INSERT INTO proposed_changes (stage, library_id, calibre_id, calibre_uuid, field, old_json, new_json,
         source, evidence_json, class, state, analysis_id, created_at, updated_at)
       VALUES (4, ?, ?, ?, ?, 'null', ?, 'stage4', '{}', 'auto', 'applied', 'stage4:1', ?, ?)`,
    );
    for (const [k, title] of [
      ['COMIC', '今日もいい天気 2'],
      ['TXT', '半分の月'],
    ] as const) {
      // Written after stage 4's look again (stage4_relook.created_at, made when the book is indexed).
      confirm.run(lib, ids[k], uuids[k], 'title', JSON.stringify(title), LATER, LATER);
      confirm.run(lib, ids[k], uuids[k], 'authors', JSON.stringify(['作者']), LATER, LATER);
    }
    // The held book's placeholders still open.
    db.prepare(
      `INSERT INTO proposed_changes (stage, library_id, calibre_id, calibre_uuid, field, old_json, new_json,
         source, evidence_json, class, state, analysis_id, created_at, updated_at)
       VALUES (2, ?, ?, ?, 'title', '"in"', '"待つ本"', 'placeholders', '{}', 'auto', 'proposed', 'placeholders', 1, 1)`,
    ).run(lib, ids.HELD, uuids.HELD);
    // Part C: two converted units added to Calibre, the first embedded.
    const batch = Number(
      db
        .prepare(
          `INSERT INTO calibre_arrival_batches (library_id, kind, state, item_count, created_at, updated_at)
           VALUES (?, 'add', 'done', 2, 1, 1)`,
        )
        .run(lib).lastInsertRowid,
    );
    for (const [n, k] of (['IMPORT', 'FRESH'] as const).entries()) {
      const unit = Number(
        db
          .prepare(
            `INSERT INTO calibre_arrival_units (pair_key, kind, rel_path, signature, first_seen_at, changed_at, seen_at, state, identify_json, created_at, updated_at)
             VALUES ('p', 'folder', ?, 's', 1, 1, 1, 'converted', ?, 1, 1)`,
          )
          .run(`u${n}`, JSON.stringify(k === 'IMPORT' ? { embedded: 1 } : {})).lastInsertRowid,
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
      ).run(batch, f, n, ids[k], uuids[k]);
    }
    await env.index();
    await new Promise((r) => setTimeout(r, CONVERTED_CHECK_MS + 50));
    follow = env.service.epubFollowOf(lib)!;
  });

  afterEach(async () => {
    await env.close();
  });

  it('looks at the converted books once, in Preview, and hands nothing out', async () => {
    expect(follow.state().mode).toBe('analyse');
    expect(
      follow
        .books()
        .map((b) => b.uuid)
        .sort(),
    ).toEqual([uuids.COMIC, uuids.TXT, uuids.HELD, uuids.IMPORT].sort());
    await steps();
    expect(row('COMIC')).toMatchObject({
      state: 'due',
      reason: 'first',
      kind: 'placeholder',
      file_title: 'in',
      undoable: 1,
    });
    expect(JSON.parse(row('COMIC')!.fields_json as string)).toEqual([
      'title',
      'authors',
      'series',
      'languages',
    ]);
    // Calibre has no language: the file's "en" is a difference (embed writes "und").
    expect(JSON.parse(row('TXT')!.fields_json as string)).toEqual([
      'title',
      'authors',
      'languages',
    ]);
    expect(row('IMPORT')).toMatchObject({ state: 'same', kind: 'import' });
    expect(row('HELD')).toBeUndefined();
    expect(row('AZW3')).toBeUndefined();
    expect(row('FRESH')).toBeUndefined();
    // Part C's own first embed comes first; then nothing in Preview.
    const first = await claim();
    expect(first!.books.map((b) => b.uuid)).toEqual([uuids.FRESH]);
    await done([{ unitId: first!.books[0].unitId, outcome: 'embedded', detail: null }]);
    expect(await claim()).toBeNull();
    const view = (
      await request(env.app).get('/api/v1/cleanup/placeholders').set(auth(user)).expect(200)
    ).body;
    expect(view.epub).toMatchObject({ mode: 'analyse', books: 5, counts: { due: 2, same: 1 } });
    expect(view.epub.list.map((i: { calibreId: number }) => i.calibreId).sort()).toEqual(
      [ids.COMIC, ids.TXT].sort(),
    );
  });

  it('On: embeds, records the Undo file, follows a later change after its quiet wait', async () => {
    await steps();
    await request(env.app)
      .post('/api/v1/cleanup-apply/arrivals/embed/claim')
      .set(auth(apply))
      .send({});
    env.cleanupDb
      .prepare(`UPDATE calibre_arrival_units SET identify_json = '{"embedded":1}'`)
      .run();
    await request(env.app)
      .put('/api/v1/cleanup/placeholders/epub-mode')
      .set(auth(user))
      .send({ mode: 'on' })
      .expect(200);
    await steps();
    // FRESH is now part C's embedded import: looked at too (its file still says "in").
    expect(row('FRESH')).toMatchObject({ state: 'due', kind: 'import' });
    const job = (await claim())!;
    expect(job.books.every((b) => b.unitId > FOLLOW_BASE)).toBe(true);
    expect(job.books.map((b) => b.uuid).sort()).toEqual(
      [uuids.COMIC, uuids.TXT, uuids.FRESH].sort(),
    );
    expect(await claim()).toBeNull();
    const unitOf = (k: string) => job.books.find((b) => b.uuid === uuids[k])!.unitId;
    embedAs('COMIC', {
      title: '今日もいい天気 2',
      authors: ['作者'],
      language: 'ja',
      series: { name: '今日もいい天気', index: 2 },
    });
    // TXT: the file came back with other pages (not what an embed does): no Undo record.
    embedAs('TXT', { title: '半分の月', authors: ['作者'], language: null }, '<p>別の本文</p>');
    await done([
      { unitId: unitOf('COMIC'), outcome: 'embedded', detail: null },
      { unitId: unitOf('TXT'), outcome: 'embedded', detail: null },
      { unitId: unitOf('FRESH'), outcome: 'failed', detail: 'HTTP 500' },
    ]);
    await steps();
    expect(row('COMIC')).toMatchObject({ state: 'embedded', store_due: 0, undoable: 1, embeds: 1 });
    const store = (k: string) =>
      env.cleanupDb
        .prepare(
          `SELECT s.stored_size AS size, s.stored_mtime AS mtime, s.detail FROM calibre_format_store s
           JOIN calibre_format_writes w ON w.change_id = s.change_id WHERE w.calibre_uuid = ?`,
        )
        .get(uuids[k]) as { size: number; mtime: number; detail: string | null };
    const st = statFileSync(file('COMIC'))!;
    expect(store('COMIC')).toMatchObject({ size: st.size, mtime: st.mtimeMs });
    expect(store('COMIC').detail).toMatch(/embedded/);
    expect(row('TXT')).toMatchObject({ state: 'embedded', undoable: 0 });
    expect(row('TXT')!.detail).toMatch(/other content/);
    expect(store('TXT').mtime).not.toBe(statFileSync(file('TXT'))!.mtimeMs);
    // A failure is asked again; three give the book up.
    expect(row('FRESH')).toMatchObject({ state: 'due', tries: 1 });
    for (let i = 0; i < 2; i++) {
      const j = (await claim())!;
      expect(j.books.map((b) => b.uuid)).toEqual([uuids.FRESH]);
      await done([{ unitId: j.books[0].unitId, outcome: 'failed', detail: 'HTTP 500' }]);
    }
    expect(row('FRESH')).toMatchObject({ state: 'failed', tries: 3 });
    expect(await claim()).toBeNull();

    // Calibre's title changes in Calibre's own program (so the title is yours, as the edits'
    // attribution records it): due again once quiet.
    env.cleanupDb
      .prepare(
        `INSERT INTO user_fields (library_id, calibre_uuid, field, value_json, source, since)
         VALUES (?, ?, 'title', '"今日もいい天気 第2巻"', 'calibre', 3)`,
      )
      .run(lib, uuids.COMIC);
    const meta = new Database(path.join(env.lib.dir, 'metadata.db'));
    meta
      .prepare(
        `UPDATE books SET title = '今日もいい天気 第2巻', last_modified = '2026-12-04 10:00:00+00:00' WHERE id = ?`,
      )
      .run(ids.COMIC);
    meta.close();
    await env.index();
    await follow.lookAgain();
    expect(row('COMIC')).toMatchObject({ state: 'due', reason: 'changed' });
    expect(JSON.parse(row('COMIC')!.fields_json as string)).toEqual(['title']);
    await request(env.app)
      .put('/api/v1/cleanup/settings')
      .set(auth(user))
      .send({ epubFollow: { quietMinutes: 30, leaseMinutes: 15 } })
      .expect(200);
    expect(await claim()).toBeNull();
    env.cleanupDb
      .prepare(
        'UPDATE calibre_epub_follow SET changed_at = changed_at - 31 * 60000 WHERE calibre_uuid = ?',
      )
      .run(uuids.COMIC);
    const again = (await claim())!;
    expect(again.books.map((b) => b.uuid)).toEqual([uuids.COMIC]);
    // A lease that ran out: due again at the next look.
    env.cleanupDb
      .prepare('UPDATE calibre_epub_follow SET claimed_until = 1 WHERE calibre_uuid = ?')
      .run(uuids.COMIC);
    await follow.lookAgain();
    expect(row('COMIC')).toMatchObject({ state: 'due' });
    // Off: nothing looked at, nothing handed out.
    await request(env.app)
      .put('/api/v1/cleanup/placeholders/epub-mode')
      .set(auth(user))
      .send({ mode: 'off' })
      .expect(200);
    expect(await follow.step()).toBe(false);
    expect(await claim()).toBeNull();
  });

  it('holds a book whose Calibre authors leave out someone its EPUB credits', async () => {
    // Part C's import credits the manga artist too; Calibre names only the original author.
    embedAs('IMPORT', { title: '漫画 1', authors: ['作者', '漫画家'], language: 'ja' });
    await request(env.app)
      .put('/api/v1/cleanup/placeholders/epub-mode')
      .set(auth(user))
      .send({ mode: 'on' })
      .expect(200);
    await steps();
    expect(row('IMPORT')).toMatchObject({ state: 'held', kind: 'import' });
    expect(row('IMPORT')!.detail).toContain('漫画家');
    for (let i = 0; i < 4; i++) {
      const job = await claim();
      if (!job) break;
      expect(job.books.map((b) => b.uuid)).not.toContain(uuids.IMPORT);
    }
    expect(row('IMPORT')).toMatchObject({ state: 'held' });
    // Calibre names them again: due, with the other fields.
    const meta = new Database(path.join(env.lib.dir, 'metadata.db'));
    const author = Number(
      meta.prepare(`INSERT INTO authors (name, sort) VALUES ('漫画家', '漫画家')`).run()
        .lastInsertRowid,
    );
    meta
      .prepare('INSERT INTO books_authors_link (book, author) VALUES (?, ?)')
      .run(ids.IMPORT, author);
    meta
      .prepare(
        `UPDATE books SET title = '漫画 第1巻', last_modified = '2026-12-04 10:00:00+00:00' WHERE id = ?`,
      )
      .run(ids.IMPORT);
    meta.close();
    await env.index();
    await follow.lookAgain();
    expect(row('IMPORT')).toMatchObject({ state: 'due', detail: null });
  });

  it('a held book follows Calibre when authors is a field you set', async () => {
    embedAs('IMPORT', { title: '漫画 1', authors: ['作者', '漫画家'], language: 'ja' });
    await steps();
    expect(row('IMPORT')).toMatchObject({ state: 'held' });
    env.cleanupDb
      .prepare(
        `INSERT INTO user_fields (library_id, calibre_uuid, field, value_json, source, since)
         VALUES (?, ?, 'authors', '["作者"]', 'edit', 1)`,
      )
      .run(lib, uuids.IMPORT);
    await follow.lookAgain();
    expect(row('IMPORT')).toMatchObject({ state: 'due' });
  });

  it('a book joining the followed books is looked at the next turn, Calibre unchanged', async () => {
    await steps();
    expect(row('FRESH')).toBeUndefined();
    expect(await follow.step()).toBe(false);
    // Part C's first embed of FRESH done: it joins the followed books with no Calibre change.
    env.cleanupDb
      .prepare(`UPDATE calibre_arrival_units SET identify_json = '{"embedded":1}'`)
      .run();
    await follow.step();
    expect(row('FRESH')).toMatchObject({ kind: 'import', reason: 'first' });
    expect(await follow.step()).toBe(false);
  });

  it('a placeholder conversion waits until stage 4 has written its title and authors', async () => {
    const db = env.cleanupDb;
    db.prepare(`DELETE FROM proposed_changes WHERE stage = 4 AND calibre_uuid = ?`).run(
      uuids.COMIC,
    );
    await steps();
    expect(row('COMIC')).toMatchObject({
      state: 'held',
      detail:
        "Calibre's title and authors are still the converted file's, not confirmed by “Details from the stores” or by you",
    });
    const write = db.prepare(
      `INSERT INTO proposed_changes (stage, library_id, calibre_id, calibre_uuid, field, old_json, new_json,
         source, evidence_json, class, state, analysis_id, created_at, updated_at)
       VALUES (4, ?, ?, ?, ?, 'null', ?, 'stage4', '{}', 'auto', 'applied', 'stage4:1', ?, ?)`,
    );
    // Stage 4 looks the book up again (the placeholders pass's relook) at 3.
    db.prepare(
      `INSERT OR REPLACE INTO stage4_relook (library_id, calibre_uuid, reason, created_at, done_at, outcome)
       VALUES (?, ?, 'placeholder', 3, 4, 'reopened')`,
    ).run(lib, uuids.COMIC);
    // Written before stage 4 looked the book up again (under the file's title "in"): no proof.
    write.run(lib, ids.COMIC, uuids.COMIC, 'title', '"今日もいい天気 2"', 2, 2);
    write.run(lib, ids.COMIC, uuids.COMIC, 'authors', '["作者"]', 2, 2);
    // Written after, but not the value Calibre holds now.
    write.run(lib, ids.COMIC, uuids.COMIC, 'title', '"今日もいい天気 第2巻"', LATER, LATER);
    await follow.lookAgain();
    expect(row('COMIC')).toMatchObject({ state: 'held' });
    expect(row('COMIC')!.detail).toMatch(/^Calibre's title and authors are/);
    write.run(lib, ids.COMIC, uuids.COMIC, 'title', '"今日もいい天気 2"', LATER, LATER);
    write.run(lib, ids.COMIC, uuids.COMIC, 'authors', '["作者"]', LATER, LATER);
    await follow.lookAgain();
    expect(row('COMIC')).toMatchObject({ state: 'due', detail: null });
  });

  it('an open cleanup change holds a book, also one found when it is handed out', async () => {
    const db = env.cleanupDb;
    const open = db.prepare(
      `INSERT INTO proposed_changes (stage, library_id, calibre_id, calibre_uuid, field, old_json, new_json,
         source, evidence_json, class, state, analysis_id, created_at, updated_at)
       VALUES (4, ?, ?, ?, ?, 'null', ?, 'stage4', '{}', ?, 'proposed', 'stage4:2', 5, 5)`,
    );
    // A review of the comic's title; a series for the TXT, which has none: holds nothing.
    const review = Number(
      open.run(lib, ids.COMIC, uuids.COMIC, 'title', '"今日もいい天気（2）"', 'review')
        .lastInsertRowid,
    );
    open.run(lib, ids.TXT, uuids.TXT, 'series', '{"name":"半分の月","index":1}', 'review');
    await steps();
    expect(row('COMIC')).toMatchObject({
      state: 'held',
      detail: 'The cleanup has an open change of its title: written into the EPUB once settled',
    });
    expect(row('TXT')).toMatchObject({ state: 'due' });
    db.prepare(`UPDATE proposed_changes SET state = 'skipped' WHERE id = ?`).run(review);
    await follow.lookAgain();
    expect(row('COMIC')).toMatchObject({ state: 'due', detail: null });
    // A change opened after the last look: the claim leaves the book out and holds it.
    open.run(lib, ids.COMIC, uuids.COMIC, 'authors', '["別の作者"]', 'auto');
    await request(env.app)
      .put('/api/v1/cleanup/placeholders/epub-mode')
      .set(auth(user))
      .send({ mode: 'on' })
      .expect(200);
    db.prepare(`UPDATE calibre_arrival_units SET identify_json = '{"embedded":1}'`).run();
    const job = (await claim())!;
    expect(job.books.map((b) => b.uuid)).toEqual([uuids.TXT]);
    expect(row('COMIC')).toMatchObject({
      state: 'held',
      detail: 'The cleanup has an open change of its authors: written into the EPUB once settled',
    });
  });

  it('a book gone from Calibre is never handed out', async () => {
    await steps();
    await request(env.app)
      .put('/api/v1/cleanup/placeholders/epub-mode')
      .set(auth(user))
      .send({ mode: 'on' })
      .expect(200);
    env.cleanupDb
      .prepare(`UPDATE calibre_arrival_units SET identify_json = '{"embedded":1}'`)
      .run();
    const meta = new Database(path.join(env.lib.dir, 'metadata.db'));
    meta.prepare('DELETE FROM books WHERE id = ?').run(ids.TXT);
    meta.close();
    await env.index();
    await follow.lookAgain();
    expect(row('TXT')).toMatchObject({ state: 'gone' });
    const job = (await claim())!;
    expect(job.books.map((b) => b.uuid)).not.toContain(uuids.TXT);
    // The formats Undo withdrew the comic's conversion: no longer followed, never handed out.
    env.cleanupDb
      .prepare(`UPDATE proposed_changes SET state = 'undone' WHERE stage = 12 AND calibre_uuid = ?`)
      .run(uuids.COMIC);
    // Its claim from the job above runs out (the sidecar never answered).
    env.cleanupDb
      .prepare('UPDATE calibre_epub_follow SET claimed_until = 1 WHERE calibre_uuid = ?')
      .run(uuids.COMIC);
    await new Promise((r) => setTimeout(r, CONVERTED_CHECK_MS + 50));
    await follow.lookAgain();
    expect(row('COMIC')).toMatchObject({
      state: 'gone',
      detail: 'No longer a converted book here',
    });
  });
});
