/**
 * "Calibre metadata" (Settings > Data) and select mode's "Details": the file holds every book of
 * the library, the ones without an EPUB too, with Calibre's values as they are, read from the
 * server's copy; Calibre's database arrives byte for byte; the files go when the download ends.
 */
import { createHash } from 'crypto';
import fs from 'fs';
import path from 'path';
import request from 'supertest';
import { afterEach, describe, expect, it } from 'vitest';
import { crc32, inflateRawSync } from 'zlib';
import { snapshotFile } from '../src/calibre/indexer';
import { descriptionText, LibraryRows } from '../src/metadata-export/library-rows';
import { sharedText } from '../src/metadata-export/share';
import { CalibreRoot, fingerprint } from './helpers/calibre-fixture';
import { enableLibrary, type IndexerEnv, makeIndexerEnv } from './helpers/indexer-env';
import { addStage2Tables, setStage2Fields } from './helpers/stage2-fixture';
import { until } from './helpers/wait';

const envs: IndexerEnv[] = [];
afterEach(async () => {
  while (envs.length) await envs.pop()!.close();
});

/** Every entry of a ZIP by name, stored or deflated, its CRC checked. */
function unzip(zip: Buffer): Map<string, Buffer> {
  const out = new Map<string, Buffer>();
  const end = zip.length - 22;
  let at = zip.readUInt32LE(end + 16);
  for (let i = 0; i < zip.readUInt16LE(end + 10); i++) {
    const nameLen = zip.readUInt16LE(at + 28);
    const name = zip.subarray(at + 46, at + 46 + nameLen).toString();
    const local = zip.readUInt32LE(at + 42);
    const from = local + 30 + zip.readUInt16LE(local + 26) + zip.readUInt16LE(local + 28);
    const packed = zip.subarray(from, from + zip.readUInt32LE(at + 20));
    const data = zip.readUInt16LE(at + 10) === 8 ? inflateRawSync(packed) : packed;
    expect(crc32(data)).toBe(zip.readUInt32LE(at + 16));
    out.set(name, data);
    at += 46 + nameLen + zip.readUInt16LE(at + 30);
  }
  return out;
}

type Row = Record<string, string | number>;

/** The sheet's rows by column name; numbers stay numbers, days are Excel's day numbers. */
function readSheet(file: Buffer): Row[] {
  const sheet = unzip(file).get('xl/worksheets/sheet1.xml')!.toString();
  const plain = (s: string) =>
    s
      .replace(/&lt;/g, '<')
      .replace(/&gt;/g, '>')
      .replace(/&quot;/g, '"')
      .replace(/&amp;/g, '&');
  const rows = [...sheet.matchAll(/<row [^>]*>(.*?)<\/row>/gs)].map(
    (r) =>
      new Map(
        [
          ...r[1].matchAll(
            /<c r="([A-Z]+)\d+"[^>]*>(?:<v>(.*?)<\/v>|<is><t[^>]*>(.*?)<\/t><\/is>)<\/c>/gs,
          ),
        ].map((c) => [c[1], c[2] !== undefined ? Number(c[2]) : plain(c[3])] as const),
      ),
  );
  const [header, ...books] = rows;
  return books.map((b) => Object.fromEntries([...b].map(([c, v]) => [String(header.get(c)), v])));
}

const day = (iso: string) => (Date.parse(iso) - Date.UTC(1899, 11, 30)) / 86_400_000;

async function makeEnv() {
  const root = new CalibreRoot();
  const lib = root.library('japanese');
  addStage2Tables(lib);
  const first = await lib.addBook({
    title: '=SUM("魔女", 1) & <旅>',
    sort: 'マジョ',
    authors: ['白石定規', 'Smith| John'],
    series: { name: '魔女の旅々', index: 1.5 },
    tags: ['b-tag', 'a-tag'],
    publisher: 'SBクリエイティブ',
    pubdate: '2019-02-28 12:00:00+00:00',
    comments: '<p>一行目<br>二行目</p><p>「&lt;初回&gt;」 A&amp;B</p>',
    formats: ['EPUB', 'PDF'],
  });
  setStage2Fields(lib, first, {
    illustrators: ['あずーる'],
    identifiers: { isbn: '9784000000000', amazon_jp: '0123456789' },
  });
  // Only a PDF: the reader's catalog has no such book.
  await lib.addBook({ title: '\ufeffPDF only ', authors: ['著者'], formats: ['PDF'] });
  const other = root.library('manga');
  await other.addBook({ title: '漫画', authors: ['作者'], comments: 'x_x0041_ <初回限定>\r\n次' });
  const e = makeIndexerEnv(root.dir, {}, {}, {});
  envs.push(e);
  await e.indexer.start({ timer: false });
  const japanese = enableLibrary(e.db, 'japanese');
  const manga = enableLibrary(e.db, 'manga');
  await e.indexer.tick();
  const auth = { Authorization: `Bearer ${e.token()}` };
  const post = (body: object) =>
    request(e.app).post('/api/v1/metadata-export').set(auth).send(body);
  /** Starts a download and waits for it, as the page does. */
  const prepare = async (body: object) => {
    const started = await post(body);
    expect(started.status, JSON.stringify(started.body)).toBe(202);
    const url = `/api/v1/books/download-zip/${started.body.token}`;
    const done = await until('the file', async () => {
      const res = await request(e.app).get(url).set(auth);
      return res.body.state === 'preparing' ? null : res.body;
    });
    return { ...done, cancel: () => request(e.app).delete(url).set(auth) };
  };
  const fetch = async (url: string): Promise<Buffer> => {
    const res = await request(e.app)
      .get(url)
      .buffer(true)
      .parse((r, cb) => {
        const parts: Buffer[] = [];
        r.on('data', (c: Buffer) => parts.push(c));
        r.on('end', () => cb(null, Buffer.concat(parts)));
      });
    expect(res.status).toBe(200);
    expect(Number(res.headers['content-length'])).toBe((res.body as Buffer).length);
    return res.body as Buffer;
  };
  const temp = () => fs.readdirSync(path.join(e.calibre.cacheDir!, 'metadata-exports'));
  return { root, e, auth, japanese, manga, post, prepare, fetch, temp };
}

describe('Calibre metadata download', () => {
  it('Excel: every book of the ticked libraries with its values, from the copy only', async () => {
    const t = await makeEnv();
    const before = fingerprint(t.root.dir);
    const list = await request(t.e.app).get('/api/v1/metadata-export/libraries').set(t.auth);
    expect(list.body.libraries).toMatchObject([
      // Every format counts, also of the book without an EPUB (the fixture's files: 1234 bytes).
      { id: t.japanese, books: 2, bytes: 3 * 1234, behind: false, copiedAt: expect.any(Number) },
      { id: t.manga, books: 1, bytes: 1234 },
    ]);
    const made = await t.prepare({ format: 'xlsx', libraries: [t.japanese, t.manga] });
    expect(made).toMatchObject({ state: 'ready', count: 3, skipped: [] });
    expect(made.fileName).toMatch(/^Calibre metadata \d{4}-\d\d-\d\d\.xlsx$/);
    const rows = readSheet(await t.fetch(made.url));
    expect(rows.map((r) => r.Title)).toEqual(['=SUM("魔女", 1) & <旅>', '\ufeffPDF only ', '漫画']);
    const [name] = Object.keys(rows[0]).filter((k) => /illustrator/i.test(k));
    expect(rows[0]).toMatchObject({
      Authors: '白石定規 & Smith, John',
      Series: '魔女の旅々',
      'Series number': 1.5,
      [name]: 'あずーる',
      Publisher: 'SBクリエイティブ',
      Published: day('2019-02-28'),
      Tags: 'a-tag, b-tag',
      Formats: 'EPUB, PDF',
      Description: '一行目\n二行目\n「<初回>」 A&B',
      'ID: isbn': '9784000000000',
      'ID: amazon_jp': '0123456789',
      'Title sort': 'マジョ',
      Library: 'japanese',
      'Calibre ID': 1,
    });
    // A book of no series has no number; Calibre's "no date" stays empty.
    expect(rows[1]).not.toHaveProperty('Series number');
    expect(rows[1]).not.toHaveProperty('Published');
    // Excel would read "_x0041_" as "A": the writer escapes it.
    expect(rows[2].Description).toBe('x_x005F_x0041_ <初回限定>\n次');
    expect(fingerprint(t.root.dir)).toEqual(before);
  });

  it('CSV of the selected books only; a book taken out of Calibre is named', async () => {
    const t = await makeEnv();
    const id = (title: string) =>
      t.e.db.prepare('SELECT id FROM books WHERE title = ?').pluck().get(title) as string;
    const first = id('=SUM("魔女", 1) & <旅>');
    const plan = await request(t.e.app)
      .post('/api/v1/books/download-plan')
      .set(t.auth)
      .send({ ids: [first] });
    expect(plan.body.details).toBe(1);
    const made = await t.prepare({ format: 'csv', descriptions: false, ids: [first] });
    expect(made.fileName).toMatch(/^Calibre metadata - 1 book \d{4}-\d\d-\d\d\.csv$/);
    const csv = (await t.fetch(made.url)).toString();
    const lines = csv.split('\r\n');
    expect(lines).toHaveLength(3); // the header, one book, the end
    expect(lines[0]).toMatch(/^\ufeffTitle,Authors,Series,/);
    expect(lines[0]).not.toContain('Description');
    expect(lines[1]).toMatch(/^"=SUM\(""魔女"", 1\) & <旅>","白石定規 & Smith, John",/);
    expect(lines[1]).toContain(',2019-02-28,');
    expect(lines[1]).toContain(',0123456789,');

    // The copy no longer holds this record: said, never swapped for another book.
    t.e.db.prepare('UPDATE book_sources SET calibre_id = 2 WHERE book_id = ?').run(first);
    const both = await t.prepare({ format: 'csv', ids: [first, id('漫画')] });
    expect(both).toMatchObject({ state: 'ready', count: 1, skipped: ['=SUM("魔女", 1) & <旅>'] });
  });

  it('a copy to share holds only what is on its lists', async () => {
    const t = await makeEnv();
    const lib = t.root.library('own');
    addStage2Tables(lib);
    const own = await lib.addBook({
      title: '本',
      authors: ['人'],
      tags: ['TMW-collection-1', 'my_rip', 'ファンタジー', 'Self-help', 'Romance', 'Read'],
    });
    const uuid = 'c7e65b2e-c75f-4b53-9e6d-43053fbb9b85';
    setStage2Fields(lib, own, {
      illustrators: ['絵師'],
      identifiers: {
        isbn: uuid,
        amazon_jp: 'B00HIKI6ME',
        bookwalker: uuid,
        'mobi-asin': 'B006QV7YN8',
        'book-hacker': '1',
        url: 'https://a.example/1',
      },
    });
    await t.e.indexer.tick();
    const id = enableLibrary(t.e.db, 'own');
    await t.e.indexer.tick();
    const made = await t.prepare({ format: 'xlsx', share: true, libraries: [id, t.japanese] });
    expect(made.fileName).toMatch(/^Calibre metadata \(to share\) \d{4}-\d\d-\d\d\.xlsx$/);
    const rows = readSheet(await t.fetch(made.url));
    const book = rows.find((r) => r.Title === '本')!;
    const { Tags, ...rest } = book;
    expect(String(Tags).split(', ').sort()).toEqual(['Romance', 'Self-help', 'ファンタジー']);
    const [name] = Object.keys(rest).filter((k) => /illustrator/i.test(k));
    expect(rest).toMatchObject({
      Authors: '人',
      [name]: '絵師',
      'ID: amazon_jp': 'B00HIKI6ME',
      'ID: bookwalker': uuid,
    });
    // Every other book's columns too: nothing about the user's own copy.
    expect([...new Set(rows.flatMap((r) => Object.keys(r)))].sort()).toEqual(
      [
        'Title',
        'Authors',
        'Series',
        'Series number',
        name,
        'Publisher',
        'Published',
        'Languages',
        'Tags',
        'Description',
        'ID: isbn',
        'ID: amazon_jp',
        'ID: bookwalker',
        'Title sort',
        'Author sort',
      ]
        .filter((c) => rows.some((r) => c in r))
        .sort(),
    );
    expect(rows.find((r) => r.Title !== '本' && 'ID: isbn' in r)).toMatchObject({
      'ID: isbn': '9784000000000',
      Series: '魔女の旅々',
    });
    expect((await t.post({ format: 'calibre', share: true, libraries: [id] })).status).toBe(400);
    // Notes about the file go from a title or description; other text is left as it is.
    expect(sharedText('文法 (Akane) (z-library.sk, 1lib.sk, z-lib.sk)')).toBe('文法 (Akane)');
    expect(sharedText('A story.\nJun 2023 - epub format revised by x.\nMore.')).toBe(
      'A story.\n\nMore.',
    );
    expect(sharedText(' EPUBの本 (第1巻) ')).toBe(' EPUBの本 (第1巻) ');
  });

  it("Calibre's database is the copy byte for byte, and goes when the download ends", async () => {
    const t = await makeEnv();
    const made = await t.prepare({ format: 'calibre', libraries: [t.japanese, t.manga] });
    expect(made.fileName).toMatch(/^Calibre database \d{4}-\d\d-\d\d\.zip$/);
    const one = await t.prepare({ format: 'calibre', libraries: [t.manga] });
    expect(one.fileName).toMatch(/^Calibre database - manga \d{4}-\d\d-\d\d\.zip$/);
    await one.cancel();
    const table = await t.prepare({ format: 'csv', libraries: [t.manga] });
    expect(table.fileName).toMatch(/^Calibre metadata - manga \d{4}-\d\d-\d\d\.csv$/);
    await table.cancel();
    await until('only the first files', async () => (t.temp().length === 2 ? true : null));
    const files = unzip(await t.fetch(made.url));
    expect([...files.keys()].sort()).toEqual(['japanese/metadata.db', 'manga/metadata.db']);
    const hash = (b: Buffer) => createHash('sha256').update(b).digest('hex');
    for (const [folder, id] of [
      ['japanese', t.japanese],
      ['manga', t.manga],
    ]) {
      expect(hash(files.get(`${folder}/metadata.db`)!)).toBe(
        hash(fs.readFileSync(snapshotFile(t.e.calibre.cacheDir!, id))),
      );
    }
    expect(t.temp()).toHaveLength(2);
    expect((await made.cancel()).status).toBe(204);
    await until('the files gone', async () => (t.temp().length ? null : true));
  });

  it('refuses what it cannot make, with the reason', async () => {
    const t = await makeEnv();
    expect((await t.post({ format: 'pdf', libraries: [t.japanese] })).status).toBe(400);
    expect((await t.post({ format: 'xlsx', libraries: [] })).status).toBe(400);
    expect((await t.post({ format: 'calibre', ids: [] })).status).toBe(400);
    expect((await request(t.e.app).post('/api/v1/metadata-export').send({})).status).toBe(401);
    fs.rmSync(snapshotFile(t.e.calibre.cacheDir!, t.manga));
    expect(await t.prepare({ format: 'xlsx', libraries: [t.manga] })).toMatchObject({
      state: 'failed',
      error: 'manga has not been read from Calibre yet.',
    });
    expect(await t.prepare({ format: 'xlsx', ids: [] })).toMatchObject({
      state: 'failed',
      error: 'None of the selected books is in Calibre.',
    });
  });

  it('a day is the one the reader shows, in its time zone', async () => {
    const t = await makeEnv();
    const source = {
      id: 'x',
      name: 'x',
      file: snapshotFile(t.e.calibre.cacheDir!, t.japanese),
      copiedAt: null,
    };
    const rows = new LibraryRows(source);
    const shape = { custom: [], idTypes: [], descriptions: false };
    const published = (zone: string) => rows.rows([1], shape, zone)[0][5];
    expect(published('Asia/Tokyo')).toEqual({ day: '2019-02-28' });
    expect(published('Pacific/Auckland')).toEqual({ day: '2019-03-01' });
    rows.close();
    // Text without HTML is left alone, its blank lines too.
    expect(descriptionText(' 一\n\n\n二 ')).toBe(' 一\n\n\n二 ');
    expect(descriptionText('5 < 6 <b>だ</b>&#12290; &unknown;')).toBe('5 < 6 だ。 &unknown;');
  });
});
