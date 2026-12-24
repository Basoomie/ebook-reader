/**
 * Word counts (English library part G, english-library-plan.md section 5; by the book's own
 * language since reader-languages.md section 18): the books whose language is in the users'
 * wordCountLanguages (English by default) get books.word_count from the same counter bundle under
 * its own word spec; every other book counts exactly as before. Length sort keeps the units apart (characters first, then words, both directions) and
 * chars:/words: each match only their own unit's books. Real counter bundle.
 */
import fs from 'fs';
import path from 'path';
import request from 'supertest';
import { afterEach, describe, expect, it } from 'vitest';
import { readCounterInfo } from '../src/counts/counter-bundle';
import { getCountRecord } from '../src/counts/count-records';
import { listUsers } from '../src/db/users';
import { CalibreRoot } from './helpers/calibre-fixture';
import { makeZip } from './helpers/epub-fixture';
import { enableLibrary, IndexerEnv, makeIndexerEnv } from './helpers/indexer-env';

const WEB_FIXTURES = path.resolve(__dirname, '..', '..', 'web', 'tests', 'fixtures');
const expected = JSON.parse(
  fs.readFileSync(path.join(WEB_FIXTURES, 'synthetic.expected.json'), 'utf8'),
) as { books: Record<string, Record<string, { characters?: number }>> };
const JA_EPUB = 'synthetic-epub3.epub';
const JA_CHARS = expected.books[JA_EPUB]['Off|restrictToAnchor=true'].characters!;

/** A small English EPUB whose chapters are `chapters` (XHTML body content). */
function englishEpub(title: string, chapters: string[]): Buffer {
  const ids = chapters.map((_, i) => `c${i + 1}`);
  const opf = `<?xml version="1.0" encoding="utf-8"?>
<package xmlns="http://www.idpf.org/2007/opf" version="3.0" unique-identifier="id">
  <metadata xmlns:dc="http://purl.org/dc/elements/1.1/">
    <dc:identifier id="id">urn:uuid:${title}</dc:identifier>
    <dc:title>${title}</dc:title>
    <dc:language>en</dc:language>
  </metadata>
  <manifest>${ids.map((id) => `<item id="${id}" href="${id}.xhtml" media-type="application/xhtml+xml"/>`).join('')}</manifest>
  <spine>${ids.map((id) => `<itemref idref="${id}"/>`).join('')}</spine>
</package>`;
  return makeZip([
    { name: 'mimetype', data: 'application/epub+zip' },
    {
      name: 'META-INF/container.xml',
      data: `<?xml version="1.0"?><container version="1.0" xmlns="urn:oasis:names:tc:opendocument:xmlns:container"><rootfiles><rootfile full-path="OEBPS/content.opf" media-type="application/oebps-package+xml"/></rootfiles></container>`,
    },
    { name: 'OEBPS/content.opf', data: opf },
    ...chapters.map((body, i) => ({
      name: `OEBPS/${ids[i]}.xhtml`,
      data: `<?xml version="1.0" encoding="utf-8"?><html xmlns="http://www.w3.org/1999/xhtml"><head><title>${ids[i]}</title></head><body>${body}</body></html>`,
    })),
  ]);
}

// 10 words: Don't, stop, well-known, café, It, costs, 3, 14, dollars, maybe.
const SHORT = englishEpub('Short', [
  "<p>Don't stop, well-known café.</p>",
  '<p>It costs 3.14 dollars—maybe.</p>',
]);
// 15 words: the ruby reading is left out, the picture and the line break separate.
const LONG = englishEpub('Long', [
  '<h1>Chapter One</h1><p>The <ruby>end<rt>reading</rt></ruby> came<br/>soon, and then <span>a</span>gain.</p>',
  '<p>One<img src="x.jpg" alt=""/>two three four five six.</p>',
]);

const envs: IndexerEnv[] = [];
afterEach(async () => {
  while (envs.length) await envs.pop()!.close();
});

async function setup() {
  const root = new CalibreRoot();
  const ja = root.library('ja');
  const en = root.library('en');
  await ja.addBook({
    title: '日本語の本',
    cover: 'none',
    epub: fs.readFileSync(path.join(WEB_FIXTURES, JA_EPUB)),
  });
  await en.addBook({ title: 'Short', cover: 'none', epub: SHORT });
  await en.addBook({ title: 'Long', cover: 'none', epub: LONG });
  const e = makeIndexerEnv(
    root.dir,
    {},
    {},
    { config: { background: true, timeoutSeconds: 3600 } },
  );
  envs.push(e);
  await e.indexer.start({ timer: false });
  const jaId = enableLibrary(e.db, 'ja', 'ja');
  const enId = enableLibrary(e.db, 'en', 'en-GB');
  await e.indexer.tick();
  // As Calibre tags them (the fixture's libraries have no languages).
  const tag = (title: string, languages: string[]) =>
    e.db
      .prepare('UPDATE books SET languages = ?, updated_at = updated_at + 1 WHERE title = ?')
      .run(JSON.stringify(languages), title);
  const count = async () => {
    e.counts.wake();
    await e.counts.idle();
  };
  tag('日本語の本', ['jpn']);
  tag('Short', ['eng']);
  tag('Long', ['eng']);
  await count();
  const id = (title: string) =>
    (e.db.prepare('SELECT id FROM books WHERE title = ?').get(title) as { id: string }).id;
  const auth = { Authorization: `Bearer ${e.token()}` };
  const titles = async (query: Record<string, string>) => {
    const res = await request(e.app).get('/api/v1/books').query(query).set(auth);
    expect(res.status, JSON.stringify(res.body)).toBe(200);
    return (res.body.books as { title: string }[]).map((b) => b.title);
  };
  const user = listUsers(e.db)[0];
  let rev = 1;
  const setWordLanguages = (value: string[]) =>
    setSetting('wordCountLanguages', JSON.stringify(value));
  const setSetting = (key: string, value: string) =>
    e.db
      .prepare(
        `INSERT OR REPLACE INTO sync_records (user_id, kind, id, book_id, device_id, updated_at, deleted_at, rev, data, received_at)
         VALUES (?, 'setting', ?, NULL, 'dev', ?, NULL, ?, ?, 0)`,
      )
      .run(user.id, `global:${key}`, Date.now() + rev, rev++, JSON.stringify({ value }));
  const mark = async (title: string, language: string | null) => {
    await request(e.app)
      .post('/api/v1/devices/register')
      .set(auth)
      .send({ deviceId: '3f1c9a52-6d0e-4a7b-9b1e-2f7a5c8d9e10' });
    const now = Date.now() + rev++;
    const res = await request(e.app)
      .post('/api/v1/sync')
      .set(auth)
      .send({
        changes: [
          {
            kind: 'book-language',
            id: id(title),
            bookId: id(title),
            updatedAt: now,
            deletedAt: null,
            data: { language },
          },
        ],
      });
    expect(res.status, JSON.stringify(res.body)).toBe(200);
    await e.counts.idle();
  };
  const book = async (title: string) =>
    (
      await request(e.app)
        .get(`/api/v1/books/${id(title)}`)
        .set(auth)
    ).body;
  return {
    tag,
    count,
    mark,
    book,
    setSetting,
    root,
    ja,
    en,
    e,
    jaId,
    enId,
    id,
    titles,
    auth,
    setWordLanguages,
  };
}

describe('word counts (English library part G)', () => {
  it('counts words for the English books only, and leaves the Japanese counts as they were', async () => {
    const { e, id } = await setup();
    const info = readCounterInfo();
    expect(info.version).toBe(1);
    expect(info.wordVersion).toBe(1);
    expect(e.counts.spec).toBe('v1|Off|anchor');
    expect(e.counts.wordSpec).toBe('v1|Off|anchor|w1');

    const ja = getCountRecord(e.db, id('日本語の本'))!;
    expect(ja).toMatchObject({ status: 'ok', characters: JA_CHARS, spec: 'v1|Off|anchor' });
    expect(ja.words).toBeNull();
    expect(ja.wordSpec).toBeNull();

    const words = (title: string) =>
      (
        e.db.prepare('SELECT word_count FROM books WHERE id = ?').get(id(title)) as {
          word_count: number | null;
        }
      ).word_count;
    expect(words('日本語の本')).toBeNull();
    expect(words('Short')).toBe(10);
    expect(words('Long')).toBe(15);
    expect(getCountRecord(e.db, id('Short'))).toMatchObject({
      status: 'ok',
      words: 10,
      wordSpec: 'v1|Off|anchor|w1',
      spec: 'v1|Off|anchor',
    });

    // The API gives the word count beside the character count.
    const res = await request(e.app)
      .get(`/api/v1/books/${id('Short')}`)
      .set('Authorization', `Bearer ${e.token()}`);
    expect(res.body).toMatchObject({
      wordCount: 10,
      countUnit: 'words',
      charCountStatus: 'counted',
    });
    expect(res.body.charCount).toBeGreaterThan(0);
  });

  it('sorts by length with each unit on its own and searches chars:/words: by unit', async () => {
    const { titles } = await setup();
    // Characters first, then words, in both directions.
    expect(await titles({ sort: 'chars', dir: 'asc' })).toEqual(['日本語の本', 'Short', 'Long']);
    expect(await titles({ sort: 'chars', dir: 'desc' })).toEqual(['日本語の本', 'Long', 'Short']);
    expect(await titles({ q: 'words:>=1' })).toEqual(expect.arrayContaining(['Short', 'Long']));
    expect((await titles({ q: 'words:>=1' })).length).toBe(2);
    expect(await titles({ q: 'words:>11' })).toEqual(['Long']);
    expect(await titles({ q: '-words:>11' })).toEqual(['Short']);
    expect(await titles({ q: 'chars:>=1' })).toEqual(['日本語の本']);
    expect(await titles({ q: '-chars:<1' })).toEqual(['日本語の本']);
  });

  it('stops counting in words when the setting leaves the language out', async () => {
    const { e, id, titles, setWordLanguages } = await setup();
    setWordLanguages([]);
    // Searches follow the user's setting at once: the English books are character books now.
    expect(await titles({ q: 'words:>=1' })).toEqual([]);
    expect((await titles({ q: 'chars:>=1' })).sort()).toEqual(
      ['Long', 'Short', '日本語の本'].sort(),
    );
    // The next counting pass drops the word counts (the sort's unit), and keeps the characters.
    e.counts.wake();
    await e.counts.idle();
    const row = e.db
      .prepare('SELECT word_count, char_count FROM books WHERE id = ?')
      .get(id('Short')) as {
      word_count: number | null;
      char_count: number | null;
    };
    expect(row.word_count).toBeNull();
    expect(row.char_count).toBeGreaterThan(0);
    // Switched back on: counted again in words (the stored word spec still matches, no new read).
    setWordLanguages(['en']);
    e.counts.wake();
    await e.counts.idle();
    expect(
      (
        e.db.prepare('SELECT word_count FROM books WHERE id = ?').get(id('Short')) as {
          word_count: number;
        }
      ).word_count,
    ).toBe(10);
  });
});

describe('a book’s own language decides its unit', () => {
  const LONG_ENGLISH = englishEpub('Proof', [
    '<p>One</p>',
    `<p>${'The quick brown fox jumps over the lazy dog. '.repeat(200)}</p>`,
  ]);
  const LONG_JAPANESE = englishEpub('Proof', [
    '<p>一</p>',
    `<p>${'吾輩は猫である名前はまだ無い。'.repeat(500)}</p>`,
  ]);

  it('is the tag, unless the text proves another, whatever library the book is in', async () => {
    const s = await setup();
    const add = (lib: typeof s.ja, title: string, epub: Buffer) =>
      lib.addBook({ title, cover: 'none', epub });
    await add(s.ja, 'English in the Japanese library', SHORT);
    await add(s.ja, 'English tagged Dutch', LONG_ENGLISH);
    await add(s.en, 'Japanese tagged English', LONG_JAPANESE);
    await add(s.en, 'Too short to tell, tagged Dutch', SHORT);
    await add(s.en, 'Too short to tell, no tag', SHORT);
    await s.e.indexer.tick();
    s.tag('English in the Japanese library', ['eng']);
    s.tag('English tagged Dutch', ['nld']);
    s.tag('Japanese tagged English', ['eng', 'jpn']);
    s.tag('Too short to tell, tagged Dutch', ['nld']);
    await s.count();

    expect(await s.book('English in the Japanese library')).toMatchObject({
      language: 'en',
      countUnit: 'words',
      wordCount: 10,
      englishLibrary: false,
    });
    expect(await s.book('English tagged Dutch')).toMatchObject({
      language: 'en',
      countUnit: 'words',
      wordCount: 1801,
    });
    expect(await s.book('Japanese tagged English')).toMatchObject({
      language: 'ja',
      countUnit: 'chars',
      wordCount: null,
      englishLibrary: true,
    });
    expect(await s.book('Too short to tell, tagged Dutch')).toMatchObject({
      language: 'nl',
      countUnit: 'chars',
      wordCount: null,
    });
    expect(await s.book('Too short to tell, no tag')).toMatchObject({
      language: null,
      countUnit: 'chars',
      wordCount: null,
    });

    // Books with no known language: the user's setting, in the answers at once, counted after.
    s.setSetting('unknownBookLanguage', 'en');
    expect((await s.book('Too short to tell, no tag')).countUnit).toBe('words');
    await s.count();
    expect((await s.titles({ q: 'words:<11' })).sort()).toEqual([
      'English in the Japanese library',
      'Short',
      'Too short to tell, no tag',
    ]);
  });

  it('leaves a book with next to no text in characters: pictures have no words', async () => {
    const s = await setup();
    const pictures = englishEpub('Comic', ['<p>P</p>', '<p>J</p>']);
    await s.ja.addBook({ title: 'Comic tagged English', cover: 'none', epub: pictures });
    await s.e.indexer.tick();
    s.tag('Comic tagged English', ['eng']);
    await s.count();
    const comic = await s.book('Comic tagged English');
    expect(comic).toMatchObject({ language: 'en', countUnit: 'chars', wordCount: null });
    expect(comic.charCount).toBeLessThan(20);
    // The search worker's own SQL agrees.
    expect(await s.titles({ q: 'chars:<20' })).toContain('Comic tagged English');
    expect(await s.titles({ q: 'words:<20' })).not.toContain('Comic tagged English');
  });

  it('follows the user’s mark as soon as it is synced, and back', async () => {
    const s = await setup();
    await s.mark('日本語の本', 'en');
    expect(await s.book('日本語の本')).toMatchObject({ language: 'en', countUnit: 'words' });
    expect((await s.book('日本語の本')).wordCount).toBeGreaterThan(0);
    expect((await s.book('日本語の本')).charCount).toBe(JA_CHARS);
    await s.mark('日本語の本', 'ja');
    expect(await s.book('日本語の本')).toMatchObject({
      language: 'ja',
      countUnit: 'chars',
      wordCount: null,
      charCount: JA_CHARS,
    });
  });

  it('keeps a word book as it is until its text has been read (the update)', async () => {
    const s = await setup();
    // As migration 47 leaves a book of the English library whose tag is wrong.
    s.tag('Long', ['nld']);
    s.e.db.prepare('UPDATE char_counts SET text_language = NULL').run();
    const { BookLanguages } = await import('../src/counts/book-languages');
    await new BookLanguages(s.e.db, s.e.counts.wordSpec).refresh();
    expect(await s.book('Long')).toMatchObject({ language: 'en', wordCount: 15 });
    expect(await s.book('日本語の本')).toMatchObject({ language: 'ja', countUnit: 'chars' });
  });
});

describe('stats messages with books counted in words', () => {
  it('adds the Words lines only when the period has word reading', async () => {
    const { lineKeys, reportLine } = await import('../src/notifications/stats-report');
    const base = {
      seconds: 3600,
      chars: 12_000,
      speed: 20_000,
      lookups: 3,
      booksCompleted: 0,
      daysRead: 1,
      manualChars: 0,
    };
    expect(lineKeys(base)).toEqual(['chars', 'seconds', 'speed', 'lookups']);
    const withWords = { ...base, words: 4000, wordSpeed: 200, manualWords: 0, wordSeconds: 1200 };
    expect(lineKeys(withWords)).toEqual([
      'chars',
      'seconds',
      'speed',
      'words',
      'wordSpeed',
      'lookups',
    ]);
    expect(reportLine('words', withWords, base, 'plain')).toBe(
      '• Words: 4,000 (+4,000, none then)',
    );
    expect(reportLine('wordSpeed', withWords, null, 'markdown')).toBe(
      '- **Words per minute:** 200 wpm',
    );
  });

  it('adds the Pages lines only when the period has reading in the picture reader', async () => {
    const { lineKeys, reportLine, noReading } = await import('../src/notifications/stats-report');
    const base = {
      seconds: 3600,
      chars: 12_000,
      speed: 20_000,
      lookups: 3,
      booksCompleted: 0,
      daysRead: 1,
      manualChars: 0,
    };
    const withPages = { ...base, pages: 180, pageSpeed: 240, pageSeconds: 2700, pageChars: 0 };
    expect(lineKeys(withPages)).toEqual([
      'chars',
      'seconds',
      'speed',
      'pages',
      'pageSpeed',
      'lookups',
    ]);
    expect(
      lineKeys({ ...withPages, words: 4000, wordSpeed: 200, manualWords: 0, wordSeconds: 600 }),
    ).toEqual(['chars', 'seconds', 'speed', 'words', 'wordSpeed', 'pages', 'pageSpeed', 'lookups']);
    expect(reportLine('pages', withPages, base, 'plain')).toBe('• Pages: 180 (+180, none then)');
    expect(reportLine('pageSpeed', withPages, null, 'markdown')).toBe(
      '- **Pages an hour:** 240 pages / h',
    );
    // A period with only a "Complete book" in the picture reader is not "no reading".
    const empty = { ...base, seconds: 0, chars: 0, speed: 0, lookups: 0, daysRead: 0 };
    expect(noReading(empty)).toBe(true);
    expect(noReading({ ...empty, pages: 30, pageSpeed: 0, pageSeconds: 0, pageChars: 0 })).toBe(
      false,
    );
  });
});
