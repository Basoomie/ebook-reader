/**
 * Picture reader, package 1: a book's pages (src/pages/book-pages.ts), the requests devices use
 * (api/page-routes.ts) and the library-wide pass (pages/page-service.ts).
 */
import fs from 'fs';
import fsp from 'fs/promises';
import path from 'path';
import request from 'supertest';
import { afterEach, describe, expect, it } from 'vitest';
import { ZipFile } from '../src/migration/zip-read';
import {
  DEFAULT_PICTURE_RULE,
  isPictureBook,
  NotAnEpub,
  type PageFacts,
  pictureRefs,
  readBookPages,
  resolveRef,
  textBlocks,
  textChars,
} from '../src/pages/book-pages';
import { PageService } from '../src/pages/page-service';
import { pictureBookAnswers, pictureRule } from '../src/pages/picture-rule';
import { listUsers } from '../src/db/users';
import { CalibreRoot, calibreDate } from './helpers/calibre-fixture';
import { locateCalibreFile } from '../src/catalog/file-hashes';
import { image, makeZip, type ZipInput } from './helpers/epub-fixture';
import { enableLibrary, type IndexerEnv, makeIndexerEnv } from './helpers/indexer-env';
import { makeTempDir } from './helpers/spawn-server';

// ------------------------------------------------------------------------------ test books

interface SpineDoc {
  id: string;
  /** Path relative to the package folder. */
  href: string;
  /** A document's body; left out for a spine entry that is a picture. */
  body?: string;
  properties?: string;
}

interface BookShape {
  title?: string;
  direction?: 'rtl' | 'ltr';
  spine: SpineDoc[];
  /** Pictures and other files, by path relative to the package folder. */
  files: Record<string, Buffer | string>;
  nav?: string;
  ncx?: string;
  /** Extra metadata lines (what Calibre rewrites). */
  metadata?: string;
  /** Each document followed by the picture it shows, as many publishers' files are laid out. */
  interleave?: boolean;
  /** Rewrites the package file (another spelling of the same book). */
  opf?: (opf: string) => string;
}

const fileEntry = (href: string, data: Buffer | string): ZipInput => ({
  name: `OEBPS/${decodeURIComponent(href)}`,
  data,
  deflate: href.endsWith('.png'),
});

function epub(shape: BookShape): Buffer {
  const manifest = [
    ...shape.spine.map(
      (d) =>
        `<item id="${d.id}" href="${d.href}" media-type="${
          d.body === undefined ? 'image/jpeg' : 'application/xhtml+xml'
        }"/>`,
    ),
    ...Object.keys(shape.files).map((href, i) => `<item id="f${i}" href="${href}"/>`),
    ...(shape.nav
      ? ['<item id="nav" href="nav.xhtml" properties="nav" media-type="application/xhtml+xml"/>']
      : []),
    ...(shape.ncx ? ['<item id="ncx" href="toc.ncx" media-type="application/x-dtbncx+xml"/>'] : []),
  ];
  const opf = `<?xml version="1.0" encoding="utf-8"?>
<package xmlns="http://www.idpf.org/2007/opf" version="3.0" unique-identifier="id">
  <metadata xmlns:dc="http://purl.org/dc/elements/1.1/">
    <dc:title>${shape.title ?? 'Book'}</dc:title>${shape.metadata ?? ''}
  </metadata>
  <manifest>${manifest.join('')}</manifest>
  <spine${shape.direction ? ` page-progression-direction="${shape.direction}"` : ''}${
    shape.ncx ? ' toc="ncx"' : ''
  }>${shape.spine
    .map((d) => `<itemref idref="${d.id}"${d.properties ? ` properties="${d.properties}"` : ''}/>`)
    .join('')}</spine>
</package>`;
  const entries: ZipInput[] = [
    { name: 'mimetype', data: 'application/epub+zip' },
    {
      name: 'META-INF/container.xml',
      data: '<?xml version="1.0"?><container><rootfiles><rootfile full-path="OEBPS/content.opf"/></rootfiles></container>',
      deflate: true,
    },
    { name: 'OEBPS/content.opf', data: shape.opf ? shape.opf(opf) : opf, deflate: true },
  ];
  const placed = new Set<string>();
  for (const [at, d] of shape.spine.entries()) {
    if (d.body === undefined) continue;
    const own = Object.keys(shape.files)[at];
    if (shape.interleave && own) placed.add(own);
    entries.push({
      name: `OEBPS/${d.href}`,
      data: `<html><head><title>${d.id}</title><style>p{color:red}</style></head><body>${d.body}</body></html>`,
      deflate: true,
    });
    if (shape.interleave && own) entries.push(fileEntry(own, shape.files[own]));
  }
  for (const [href, data] of Object.entries(shape.files)) {
    if (!placed.has(href)) entries.push(fileEntry(href, data));
  }
  if (shape.nav) entries.push({ name: 'OEBPS/nav.xhtml', data: shape.nav, deflate: true });
  if (shape.ncx) entries.push({ name: 'OEBPS/toc.ncx', data: shape.ncx, deflate: true });
  return makeZip(entries);
}

const img = (src: string) => `<p><img src="${src}" alt=""/></p>`;
const svg = (href: string) =>
  `<svg xmlns:xlink="http://www.w3.org/1999/xlink" viewBox="0 0 10 10"><image width="10" height="10" xlink:href="${href}"/></svg>`;

/** A manga of `n` single-picture pages (and an afterword of text when asked). */
function manga(n: number, extra: Partial<BookShape> = {}, seed = 0): BookShape {
  const spine: SpineDoc[] = [];
  const files: Record<string, Buffer> = {};
  for (let i = 1; i <= n; i++) {
    spine.push({
      id: `p${i}`,
      href: `text/p${i}.xhtml`,
      body: i % 2 ? svg(`../img/${i}.jpg`) : img(`../img/${i}.jpg`),
    });
    files[`img/${i}.jpg`] = image(seed + i, 300 + i);
  }
  return { direction: 'rtl', spine, files, ...extra };
}

const novel = (chapters: number, charsEach: number): BookShape => ({
  spine: Array.from({ length: chapters }, (_, i) => ({
    id: `c${i}`,
    href: `c${i}.xhtml`,
    body: `<p>${'あ'.repeat(charsEach)}</p>`,
  })),
  files: {},
});

const tmpDirs: string[] = [];
async function pagesOf(shape: BookShape, options?: Parameters<typeof readBookPages>[1]) {
  const dir = makeTempDir('pages');
  tmpDirs.push(dir);
  const file = path.join(dir, 'book.epub');
  fs.writeFileSync(file, epub(shape));
  const zip = await ZipFile.open(file, (f) => fsp.open(f, 'r'));
  try {
    return await readBookPages(zip, options);
  } finally {
    await zip.close();
  }
}

const envs: IndexerEnv[] = [];
afterEach(async () => {
  while (envs.length) await envs.pop()!.close();
  while (tmpDirs.length) fs.rmSync(tmpDirs.pop()!, { recursive: true, force: true });
});

// -------------------------------------------------------------------------------- the rule

describe('a book’s pages, read from its EPUB', () => {
  it('names the pictures the documents show, in order, like the page reading does', () => {
    expect(
      pictureRefs(
        `<svg><image xlink:href="b.png"/></svg><img alt="x" src='a.jpg?x#y'/><img src="c.txt"/><svg:image href="d.webp"/>`,
      ),
    ).toEqual(['b.png', 'a.jpg', 'd.webp']);
    expect(resolveRef('OEBPS/text/p1.xhtml', '../img/a%20b.jpg')).toBe('OEBPS/img/a b.jpg');
    // Not UTF-8 when unquoted: the text as written, as Python's unquote(errors="strict") caller.
    expect(resolveRef('a/b.xhtml', 'x%FFy.jpg')).toBe('a/x%FFy.jpg');
    expect(resolveRef('content.opf', './p.xhtml')).toBe('p.xhtml');
  });

  it('counts text without markup, spaces or ruby readings', () => {
    expect(
      textChars(
        '<html><head><title>題</title></head><body><p>吾輩は<ruby>猫<rt>ねこ</rt></ruby>で　ある。 &amp;𠮷</p><style>x{}</style></body></html>',
      ),
    ).toBe('吾輩は猫である。&𠮷'.length - 1);
  });

  it('reads a text page as lines of words, never as markup', () => {
    const none = () => undefined;
    expect(textBlocks('<html><head><title>題</title></head><body></body></html>', none)).toEqual(
      [],
    );
    // Nested blocks, a table, a list, and text straight in the body.
    expect(
      textBlocks(
        '<body>前<div><p>一</p><ul><li>二</li><li>三</li></ul></div>' +
          '<table><tr><td>四</td><td>五</td></tr></table>後</body>',
        none,
      ).map((b) => (b.kind === 'text' ? b.runs.join('') : '')),
    ).toEqual(['前', '一', '二', '三', '四五', '後']);
    // Spaces are squeezed, entities read, emphasis kept as plain words, comments dropped.
    expect(textBlocks('<p>  A &amp;\n  <b>B</b>&#x3042;<!-- <p>x</p> -->  </p>', none)).toEqual([
      { kind: 'text', runs: ['A & Bあ'] },
    ]);
    // Ruby with fallback brackets; a ruby without a reading is plain words.
    expect(
      textBlocks('<p><ruby>漢<rp>(</rp><rt>かん</rt><rp>)</rp></ruby><ruby>字</ruby></p>', none),
    ).toEqual([{ kind: 'text', runs: [{ rb: '漢', rt: 'かん' }, '字'] }]);
    // An SVG's words are no text (as in the count); its picture is the page's.
    expect(
      textBlocks(
        '<p>上</p><svg><title>t</title><text>x</text><image xlink:href="a.jpg"/></svg><p>下</p>',
        (ref) => (ref === 'a.jpg' ? 0 : undefined),
      ),
    ).toEqual([
      { kind: 'text', runs: ['上'] },
      { kind: 'picture', k: 0 },
      { kind: 'text', runs: ['下'] },
    ]);
    // A picture that is not one of the page's (a missing file) is left out.
    expect(textBlocks('<p><img src="gone.jpg"/>字</p>', none)).toEqual([
      { kind: 'text', runs: ['字'] },
    ]);
  });

  it('gives every kind of page its place: pictures, several on one page, text, a bare picture', async () => {
    const shape = manga(3, {
      nav: `<html><body><nav epub:type="toc"><ol>
        <li><a href="text/p1.xhtml">表紙</a></li>
        <li><a href="text/p3.xhtml#x">第<ruby>一<rt>いち</rt></ruby>話</a></li>
        <li><a href="blank.xhtml">白</a></li>
        <li><a href="after.xhtml">あとがき</a></li></ol></nav></body></html>`,
    });
    shape.spine[0].properties = 'page-spread-right';
    shape.spine.push(
      { id: 'two', href: 'two.xhtml', body: img('img/a%20b.png') + img('img/3.jpg') },
      { id: 'blank', href: 'blank.xhtml', body: '<div class="bg"> </div>' },
      { id: 'after', href: 'after.xhtml', body: '<p>あとがき です</p>' },
      { id: 'bare', href: 'img/bare.jpg', properties: 'rendition:page-spread-center' },
      { id: 'gone', href: 'gone.xhtml', body: img('img/not-there.jpg') },
    );
    shape.files['img/a%20b.png'] = image(50, 500);
    shape.files['img/bare.jpg'] = image(60, 600);
    const got = await pagesOf(shape);
    expect(got.direction).toBe('rtl');
    expect(got.pages.map((p) => (p.kind === 'picture' ? p.path : `text:${p.doc}`))).toEqual([
      'OEBPS/img/1.jpg',
      'OEBPS/img/2.jpg',
      'OEBPS/img/3.jpg',
      'OEBPS/img/a b.png',
      'OEBPS/img/3.jpg',
      'text:OEBPS/after.xhtml',
      'OEBPS/img/bare.jpg',
    ]);
    const first = got.pages[0];
    expect(first).toMatchObject({ kind: 'picture', bytes: 301, spread: 'right' });
    expect(got.pages[5]).toEqual({
      kind: 'text',
      doc: 'OEBPS/after.xhtml',
      crc32: expect.any(Number),
      bytes: expect.any(Number),
      chars: 6,
    });
    expect(got.pages[6]).toMatchObject({ doc: null, bytes: 600, spread: 'center' });
    expect(got.facts).toEqual({
      docs: 8,
      singleDocs: 4,
      multiDocs: 1,
      textDocs: 1,
      mixedDocs: 0,
      emptyDocs: 2,
      picturePages: 6,
      chars: 6,
      picturesInFile: 5,
      direction: 'rtl',
      complete: true,
    } satisfies PageFacts);
    // An entry whose document shows nothing names the next page; two on one page: the first.
    expect(got.contents).toEqual([
      { label: '表紙', page: 0 },
      { label: '第一話', page: 2 },
      { label: '白', page: 5 },
    ]);
  });

  it('keeps a page with words a text page even when it shows a picture: no picture page hides text', async () => {
    // A short story in one document under its illustration, and a manga with one captioned page
    // and a page of several pictures with words (both shapes are in the library).
    const story = await pagesOf({
      spine: [
        { id: 's', href: 's.xhtml', body: img('img/1.jpg') + '<p>綾子さんは振り返った。</p>' },
      ],
      files: { 'img/1.jpg': image(1, 400) },
    });
    expect(story.pages).toEqual([
      {
        kind: 'text',
        doc: 'OEBPS/s.xhtml',
        crc32: expect.any(Number),
        bytes: expect.any(Number),
        chars: 11,
        pictures: 1,
        shows: [{ path: 'OEBPS/img/1.jpg', crc32: expect.any(Number), bytes: 400 }],
      },
    ]);
    expect(story.facts).toMatchObject({
      docs: 1,
      singleDocs: 0,
      textDocs: 1,
      mixedDocs: 1,
      picturePages: 0,
      chars: 11,
    });
    expect(isPictureBook(story.facts, DEFAULT_PICTURE_RULE)).toBe(false);

    const shape = manga(20);
    shape.spine[4].body += '<p>奥付</p>';
    shape.spine.push({
      id: 'ads',
      href: 'ads.xhtml',
      body: img('img/1.jpg') + img('img/2.jpg') + '<p>関連書籍のご紹介</p>',
    });
    const got = await pagesOf(shape);
    expect(got.pages).toHaveLength(21);
    expect(got.pages[4]).toMatchObject({
      kind: 'text',
      doc: 'OEBPS/text/p5.xhtml',
      chars: 2,
      pictures: 1,
    });
    expect(got.pages[20]).toMatchObject({ kind: 'text', chars: 8, pictures: 2 });
    expect(got.facts).toMatchObject({
      docs: 21,
      singleDocs: 19,
      multiDocs: 0,
      textDocs: 2,
      mixedDocs: 2,
      picturePages: 19,
      chars: 10,
    });
    // 19 of 21 pages are pictures alone: still a picture book, and its two pages with words stay.
    expect(isPictureBook(got.facts, DEFAULT_PICTURE_RULE)).toBe(true);
    // A picture's own label is not text (an SVG title, an alt).
    const labelled = manga(3);
    labelled.spine[0].body = `<svg xmlns:xlink="http://www.w3.org/1999/xlink"><title>表紙</title><image xlink:href="../img/1.jpg"/></svg>`;
    labelled.spine[1].body = '<p><img src="../img/2.jpg" alt="二ページ"/></p>';
    expect((await pagesOf(labelled)).facts).toMatchObject({ singleDocs: 3, textDocs: 0, chars: 0 });
  });

  it('reads a package file whose tags carry a prefix, and a picture kept under another extension', async () => {
    // Both shapes are manga of the library that an earlier reading found no page in.
    const shape = manga(4);
    const plain = await pagesOf(shape);
    const prefixed = await pagesOf({
      ...shape,
      opf: (opf) =>
        opf
          .replace(/<(\/?)(package|metadata|manifest|spine|item|itemref)\b/g, '<$1opf:$2')
          .replace(
            'xmlns="http://www.idpf.org/2007/opf"',
            'xmlns:opf="http://www.idpf.org/2007/opf"',
          ),
    });
    expect(prefixed).toEqual(plain);
    expect(prefixed.facts).toMatchObject({ docs: 4, singleDocs: 4, direction: 'rtl' });

    const converted = manga(3);
    converted.files = {
      'img/1.webp': image(1, 301),
      'img/2.webp': image(2, 302),
      // Two files of one name: the document's own name decides, and a name with two others none.
      'img/3.jpg': image(3, 303),
      'img/3.webp': image(33, 333),
    };
    converted.spine.push({ id: 'p4', href: 'text/p4.xhtml', body: img('../img/9.jpg') });
    converted.files['img/9.png'] = image(9, 309);
    converted.files['img/9.webp'] = image(99, 399);
    const got = await pagesOf(converted);
    expect(got.pages.map((p) => (p.kind === 'picture' ? `${p.path}:${p.bytes}` : p.kind))).toEqual([
      'OEBPS/img/1.webp:301',
      'OEBPS/img/2.webp:302',
      'OEBPS/img/3.jpg:303',
    ]);
    expect(got.facts).toMatchObject({ docs: 4, singleDocs: 3, emptyDocs: 1 });
  });

  it('counts a picture a page names again once (the converter’s zoomed corners)', async () => {
    const shape = manga(3);
    const plain = await pagesOf(shape);
    // Each page names its own picture five times, as Kindle Comic Converter writes them.
    for (const doc of shape.spine) doc.body = doc.body + doc.body.repeat(4);
    const repeated = await pagesOf(shape);
    expect(repeated.pages).toEqual(plain.pages);
    expect(repeated.facts).toMatchObject({ docs: 3, singleDocs: 3, multiDocs: 0, picturePages: 3 });

    // Two different pictures in one page are still two.
    shape.spine[0].body = img('../img/1.jpg') + img('../img/2.jpg') + img('../img/1.jpg');
    const two = await pagesOf(shape);
    expect(two.facts).toMatchObject({ singleDocs: 2, multiDocs: 1, picturePages: 4 });
  });

  it('reads the contents from the NCX when there is no nav file', async () => {
    const got = await pagesOf(
      manga(4, {
        ncx: `<ncx><navMap>
          <navPoint id="a"><navLabel><text>一</text></navLabel><content src="text/p2.xhtml"/></navPoint>
          <navPoint id="b"><navLabel><text>二 &amp; 三</text></navLabel><content src="text/p4.xhtml#top"/></navPoint>
        </navMap></ncx>`,
      }),
    );
    expect(got.contents).toEqual([
      { label: '一', page: 1 },
      { label: '二 & 三', page: 3 },
    ]);
  });

  it('keeps its version when only metadata changes, and changes it with a picture', async () => {
    const a = await pagesOf(manga(6));
    const b = await pagesOf(
      manga(6, { title: 'Another title', metadata: '<meta name="calibre:series" content="x"/>' }),
    );
    expect(b.version).toBe(a.version);
    const changed = manga(6);
    changed.files['img/4.jpg'] = image(999, 304);
    const c = await pagesOf(changed);
    expect(c.version).not.toBe(a.version);
    // Every other page is the same picture.
    const same = c.pages.filter((p, i) => JSON.stringify(p) === JSON.stringify(a.pages[i]));
    expect(same).toHaveLength(5);
    expect((await pagesOf(manga(6, { direction: 'ltr' }))).version).not.toBe(a.version);
  });

  it('reads the same pages whatever the order of the files inside the EPUB', async () => {
    // 150 pages: more than are read ahead together. One picture is larger than what is read
    // through, and the afterword is the last entry of the file.
    const shape = manga(150);
    shape.files['img/70.jpg'] = image(70, 1_300_000);
    shape.spine.push({ id: 'after', href: 'after.xhtml', body: '<p>あとがき</p>' });
    const apart = await pagesOf(shape);
    const mixed = await pagesOf({ ...shape, interleave: true });
    expect(mixed).toEqual(apart);
    expect(mixed.pages).toHaveLength(151);
    expect(mixed.facts).toMatchObject({ docs: 151, singleDocs: 150, textDocs: 1, chars: 4 });
  });

  it('stops reading a book of text early when asked to (the pass)', async () => {
    const whole = await pagesOf(novel(5, 300));
    expect(whole.facts).toMatchObject({ docs: 5, textDocs: 5, chars: 1500, complete: true });
    const cut = await pagesOf(novel(5, 300), { stopAfterChars: 500 });
    expect(cut.facts).toMatchObject({ docs: 2, chars: 600, complete: false });
    expect(cut.contents).toEqual([]);
  });

  it('refuses a file that is no EPUB', async () => {
    const dir = makeTempDir('pages');
    tmpDirs.push(dir);
    const file = path.join(dir, 'x.zip');
    fs.writeFileSync(file, makeZip([{ name: '0001.jpg', data: image(1) }]));
    const zip = await ZipFile.open(file, (f) => fsp.open(f, 'r'));
    await expect(readBookPages(zip)).rejects.toBeInstanceOf(NotAnEpub);
    await zip.close();
  });

  it('calls a book a picture book by its share of picture pages and its text', async () => {
    const rule = DEFAULT_PICTURE_RULE;
    expect(rule).toEqual({ minSharePercent: 90, maxChars: 2000 });
    const withAfterword = manga(9);
    withAfterword.spine.push({ id: 'a', href: 'a.xhtml', body: `<p>${'あ'.repeat(2000)}</p>` });
    const nine = (await pagesOf(withAfterword)).facts;
    expect(isPictureBook(nine, rule)).toBe(true);
    expect(isPictureBook({ ...nine, chars: 2001 }, rule)).toBe(false);
    expect(isPictureBook({ ...nine, singleDocs: 8 }, rule)).toBe(false);
    expect(isPictureBook({ ...nine, singleDocs: 8 }, { ...rule, minSharePercent: 80 })).toBe(true);
    expect(isPictureBook({ ...nine, complete: false }, rule)).toBe(false);
    expect(isPictureBook((await pagesOf(novel(3, 10))).facts, rule)).toBe(false);
    // A novel with a picture on its own page between chapters.
    const illustrated = novel(6, 400);
    illustrated.spine.push({ id: 'i', href: 'i.xhtml', body: img('i.jpg') });
    illustrated.files['i.jpg'] = image(3);
    expect(isPictureBook((await pagesOf(illustrated)).facts, rule)).toBe(false);
  });
});

// --------------------------------------------------------------------- the server's requests

async function env(books: Record<string, BookShape>, background = false) {
  const root = new CalibreRoot();
  const lib = root.library('a');
  const calibreIds: Record<string, number> = {};
  for (const [title, shape] of Object.entries(books)) {
    const id = await lib.addBook({ title, cover: 'none' });
    lib.replaceEpub(id, epub(shape));
    calibreIds[title] = id;
  }
  const e = makeIndexerEnv(root.dir, { maxMissingPercent: 100, pagesBackground: background });
  envs.push(e);
  await e.indexer.start({ timer: false });
  enableLibrary(e.db, 'a');
  await e.indexer.tick();
  const auth = { Authorization: `Bearer ${e.token()}` };
  const list = (await request(e.app).get('/api/v1/books').set(auth)).body.books as {
    id: string;
    title: string;
  }[];
  const idOf = (title: string) => list.find((b) => b.title === title)!.id;
  return { e, lib, calibreIds, auth, idOf };
}

interface ListedPage {
  n: number;
  kind: 'picture' | 'text';
  url?: string;
  crc32?: number;
  bytes?: number;
  chars?: number;
}

describe('a book’s pages, asked for by a device', () => {
  it('lists a book’s pages and sends each picture as it is in the EPUB', async () => {
    const shape = manga(10);
    shape.spine.push({ id: 'after', href: 'after.xhtml', body: '<p>おわり</p>' });
    const { e, auth, idOf } = await env({ 漫画: shape, 小説: novel(4, 900) });
    const id = idOf('漫画');
    const res = await request(e.app).get(`/api/v1/books/${id}/pages`).set(auth);
    expect(res.status).toBe(200);
    expect(res.headers['cache-control']).toBe('private, no-store');
    expect(res.body).toMatchObject({ direction: 'rtl', pictureBook: true });
    expect(res.body.version).toMatch(/^[0-9a-f]{16}$/);
    expect(res.body.facts).toMatchObject({ docs: 11, singleDocs: 10, textDocs: 1, chars: 3 });
    const pages = res.body.pages as ListedPage[];
    expect(pages.map((p) => p.n)).toEqual([0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10]);
    expect(pages[10]).toEqual({
      n: 10,
      kind: 'text',
      url: expect.stringContaining(`/pages/${res.body.version}/10?`),
      crc32: expect.any(Number),
      bytes: expect.any(Number),
      chars: 3,
    });
    // No path inside the file is sent: the picture is known by its checksum and size.
    expect(Object.keys(pages[0]).sort()).toEqual(['bytes', 'crc32', 'kind', 'n', 'url']);

    // The signed address needs no token (a plain <img>), and gives the picture's own bytes.
    for (const n of [0, 1, 9]) {
      const pic = await request(e.app).get(pages[n].url!).buffer(true);
      expect(pic.status).toBe(200);
      expect(pic.headers['content-type']).toBe('image/jpeg');
      expect(pic.headers['cache-control']).toBe('private, max-age=31536000, immutable');
      expect(pic.headers['x-content-type-options']).toBe('nosniff');
      expect(Buffer.compare(pic.body as Buffer, shape.files[`img/${n + 1}.jpg`] as Buffer)).toBe(0);
      expect((pic.body as Buffer).length).toBe(pages[n].bytes);
    }
    const bare = `/api/v1/books/${id}/pages/${res.body.version}`;
    expect((await request(e.app).get(`${bare}/0`)).status).toBe(401);
    expect((await request(e.app).get(`${bare}/0?u=someone&s=00`)).status).toBe(401);
    expect((await request(e.app).get(`${bare}/0`).set(auth)).status).toBe(200);
    // A text page gives its words; it has no picture of its own, and no page lies past the end.
    const words = await request(e.app).get(pages[10].url!);
    expect(words.status).toBe(200);
    expect(words.headers['cache-control']).toBe('private, max-age=31536000, immutable');
    expect(words.body).toEqual({ kind: 'text', blocks: [{ kind: 'text', runs: ['おわり'] }] });
    expect((await request(e.app).get(`${bare}/10/0`).set(auth)).status).toBe(404);
    expect((await request(e.app).get(`${bare}/0/0`).set(auth)).status).toBe(404);
    expect((await request(e.app).get(`${bare}/11`).set(auth)).status).toBe(404);
    // Another book's signature does not open this one.
    const other = idOf('小説');
    const stolen = pages[0].url!.replace(id, other);
    expect((await request(e.app).get(stolen)).status).toBe(401);

    const text = await request(e.app).get(`/api/v1/books/${other}/pages`).set(auth);
    expect(text.body).toMatchObject({ pictureBook: false, direction: null });
    expect(text.body.facts).toMatchObject({ docs: 4, textDocs: 4, chars: 3600, complete: true });
    expect((await request(e.app).get('/api/v1/books/nope/pages').set(auth)).status).toBe(404);
    expect((await request(e.app).get(`/api/v1/books/${id}/pages`)).status).toBe(401);

    // Asking for a list keeps the book's facts.
    expect(e.pages.facts(id)).toMatchObject({ status: 'ok', singleDocs: 10, complete: true });
    expect(e.logs.filter((l) => l.startsWith('ERROR'))).toEqual([]);
  });

  it('gives a text page its words in order and the pictures that stand among them', async () => {
    const shape = manga(10);
    shape.spine.push({
      id: 'after',
      href: 'text/after.xhtml',
      body:
        '<h2>あとがき</h2>' +
        '<p>読んでくれて<ruby>有難<rt>ありがと</rt></ruby>う。<br/>また来月。</p>' +
        '<script>alert(1)</script><div><img src="../img/ex.png" onerror="x()" alt="絵"/></div>' +
        '<p onclick="x()">奥付 &amp; <a href="http://example.com/">出版社</a></p>' +
        '<p> </p><p><img src="../img/ex.jpg"/><img src="../img/1.jpg"/></p>',
    });
    // The page names ex.png where the file holds ex.webp (as two books of the library do).
    shape.files['img/ex.webp'] = image(77, 500);
    const { e, auth, idOf } = await env({ 漫画: shape });
    const id = idOf('漫画');
    const res = await request(e.app).get(`/api/v1/books/${id}/pages`).set(auth);
    const page = res.body.pages[10] as {
      kind: string;
      url: string;
      pictures: number;
      shows: { url: string; crc32: number; bytes: number }[];
    };
    expect(page).toMatchObject({ kind: 'text', pictures: 2 });
    expect(page.shows.map((x) => x.bytes)).toEqual([500, 301]);
    // No path inside the file is sent for a text page's pictures either.
    expect(Object.keys(page.shows[0]).sort()).toEqual(['bytes', 'crc32', 'url']);

    const words = await request(e.app).get(page.url);
    expect(words.status).toBe(200);
    expect(words.body.blocks).toEqual([
      { kind: 'text', level: 2, runs: ['あとがき'] },
      { kind: 'text', runs: ['読んでくれて', { rb: '有難', rt: 'ありがと' }, 'う。'] },
      { kind: 'text', runs: ['また来月。'] },
      { kind: 'picture', k: 0 },
      { kind: 'text', runs: ['奥付 & 出版社'] },
      // ex.jpg is the same one picture under another extension; 1.jpg is the page's second.
      { kind: 'picture', k: 0 },
      { kind: 'picture', k: 1 },
    ]);
    // Nothing of the file's markup reaches a device: no tag, no attribute, no script.
    expect(JSON.stringify(words.body)).not.toMatch(/<|onerror|onclick|alert|href|example\.com/);

    const first = await request(e.app).get(page.shows[0].url).buffer(true);
    expect(first.status).toBe(200);
    expect(first.headers['content-type']).toBe('image/webp');
    expect(Buffer.compare(first.body as Buffer, shape.files['img/ex.webp'] as Buffer)).toBe(0);
    const second = await request(e.app).get(page.shows[1].url).buffer(true);
    expect(Buffer.compare(second.body as Buffer, shape.files['img/1.jpg'] as Buffer)).toBe(0);
    const bare = `/api/v1/books/${id}/pages/${res.body.version}`;
    expect((await request(e.app).get(`${bare}/10/0`)).status).toBe(401);
    expect((await request(e.app).get(`${bare}/10/2`).set(auth)).status).toBe(404);
    expect(e.logs.filter((l) => l.startsWith('ERROR'))).toEqual([]);
  });

  it('answers with your own two numbers', async () => {
    const shape = manga(8);
    shape.spine.push(
      { id: 't1', href: 't1.xhtml', body: '<p>あいう</p>' },
      { id: 't2', href: 't2.xhtml', body: '<p>えお</p>' },
    );
    const { e, auth, idOf } = await env({ 漫画: shape });
    const id = idOf('漫画');
    const ask = async () =>
      (await request(e.app).get(`/api/v1/books/${id}/pages`).set(auth)).body.pictureBook as boolean;
    // 8 of 10 pages are pictures: under the 90 the rule starts with.
    expect(await ask()).toBe(false);
    const user = listUsers(e.db)[0].id;
    const set = (key: string, value: string, rev: number) =>
      e.db
        .prepare(
          `INSERT INTO sync_records (user_id, kind, id, book_id, device_id, updated_at, deleted_at, rev, data, received_at)
           VALUES (?, 'setting', ?, NULL, 'd1', 1, NULL, ?, ?, 1)
           ON CONFLICT(user_id, kind, id) DO UPDATE SET data = excluded.data, rev = excluded.rev`,
        )
        .run(user, `global:${key}`, rev, JSON.stringify({ value }));
    set('pictureBookMinSharePercent', '80', 900001);
    expect(pictureRule(e.db, user)).toEqual({ minSharePercent: 80, maxChars: 2000 });
    expect(await ask()).toBe(true);
    set('pictureBookMaxChars', '4', 900002);
    expect(await ask()).toBe(false);
    // Out of range: the number the rule starts with.
    set('pictureBookMaxChars', '999999', 900003);
    set('pictureBookMinSharePercent', '10', 900004);
    expect(pictureRule(e.db, user)).toEqual(DEFAULT_PICTURE_RULE);
  });

  it('gives a new list when the file changes, and keeps the pages that did not', async () => {
    const shape = manga(6);
    const { e, lib, calibreIds, auth, idOf } = await env({ 漫画: shape });
    const id = idOf('漫画');
    const before = (await request(e.app).get(`/api/v1/books/${id}/pages`).set(auth)).body;
    const oldUrl = before.pages[2].url as string;
    expect((await request(e.app).get(oldUrl)).status).toBe(200);

    // Calibre rewrites the book's metadata: another file, the same pages.
    lib.replaceEpub(
      calibreIds['漫画'],
      epub(manga(6, { title: 'Renamed', metadata: '<meta name="a" content="b"/>' })),
    );
    await e.indexer.tick();
    const rewritten = (await request(e.app).get(`/api/v1/books/${id}/pages`).set(auth)).body;
    expect(rewritten.version).toBe(before.version);
    const again = await request(e.app).get(oldUrl).buffer(true);
    expect(again.status).toBe(200);
    expect(Buffer.compare(again.body as Buffer, shape.files['img/3.jpg'] as Buffer)).toBe(0);

    // A page's picture is replaced: the old list is refused, the new one keeps the other pages.
    const changed = manga(6);
    changed.files['img/3.jpg'] = image(777, 4000);
    lib.replaceEpub(calibreIds['漫画'], epub(changed));
    await e.indexer.tick();
    const stale = await request(e.app).get(oldUrl);
    expect(stale.status).toBe(409);
    expect(stale.body.error.code).toBe('changed');
    const after = (await request(e.app).get(`/api/v1/books/${id}/pages`).set(auth)).body;
    expect(after.version).not.toBe(before.version);
    const key = (p: ListedPage) => `${p.crc32}-${p.bytes}`;
    expect(
      (after.pages as ListedPage[]).filter((p, i) => key(p) === key(before.pages[i])),
    ).toHaveLength(5);
    const fresh = await request(e.app).get(after.pages[2].url).buffer(true);
    expect(Buffer.compare(fresh.body as Buffer, changed.files['img/3.jpg'] as Buffer)).toBe(0);
  });
});

// --------------------------------------------------------------------------------- the pass

describe('the pass over the library', () => {
  it('reads every book once after an index, and only a changed file again', async () => {
    const { e, lib, calibreIds, auth, idOf } = await env(
      { 漫画: manga(12), 小説: novel(40, 1000), 絵本: manga(3, { direction: 'ltr' }, 100) },
      true,
    );
    await e.pages.idle();
    const mangaId = idOf('漫画');
    expect(await e.pages.status()).toEqual({
      total: 3,
      read: 3,
      failed: 0,
      running: false,
      background: true,
    });
    expect(e.pages.progress()).toBeNull();
    expect(e.pages.facts(mangaId)).toMatchObject({
      status: 'ok',
      docs: 12,
      singleDocs: 12,
      chars: 0,
      direction: 'rtl',
      complete: true,
    });
    // A book of text is left once its text passes the most the rule can allow.
    const text = e.pages.facts(idOf('小説'))!;
    expect(text).toMatchObject({ status: 'ok', singleDocs: 0, complete: false });
    expect(text.docs).toBeLessThan(40);
    expect(text.chars).toBeGreaterThan(20000);
    expect(e.logs.some((l) => /^Pages: read 3 books in /.test(l))).toBe(true);
    // A picture book's list is kept by the pass, ready for its first open; a book of text's is not.
    const kept = (id: string) =>
      fs.existsSync(path.join(e.calibre.cacheDir, 'pages', id.slice(0, 2), `${id}.json`));
    expect([kept(mangaId), kept(idOf('絵本')), kept(idOf('小説'))]).toEqual([true, true, false]);
    const status = await request(e.app).get('/api/v1/pages/status').set(auth);
    expect(status.body).toEqual({
      total: 3,
      read: 3,
      failed: 0,
      running: false,
      background: true,
    });

    // Nothing to do: the next index reads no book.
    const readAt = e.pages.facts(mangaId)!.readAt;
    e.logs.length = 0;
    await e.indexer.tick();
    await e.pages.idle();
    expect(e.logs.filter((l) => l.startsWith('Pages:'))).toEqual([]);

    // Calibre touches a book's record (a title): the same file keeps its facts, unread.
    lib.setTitle(calibreIds['漫画'], '漫画 改');
    await e.indexer.tick();
    await e.pages.idle();
    expect(e.logs.filter((l) => l.startsWith('Pages:'))).toEqual([
      expect.stringMatching(/^Pages: read 0 books, 1 unchanged files kept their facts in /),
    ]);
    expect(e.pages.facts(mangaId)!.readAt).toBe(readAt);
    expect((await e.pages.status()).read).toBe(3);

    // A new file is read again.
    e.logs.length = 0;
    lib.replaceEpub(calibreIds['絵本'], epub(manga(5, { direction: 'ltr' }, 100)));
    await e.indexer.tick();
    await e.pages.idle();
    expect(e.logs.filter((l) => l.startsWith('Pages:'))).toEqual([
      expect.stringMatching(/^Pages: read 1 books in /),
    ]);
    expect(e.pages.facts(idOf('絵本'))).toMatchObject({ docs: 5, direction: 'ltr' });
    expect(e.logs.filter((l) => l.startsWith('ERROR'))).toEqual([]);
  });

  it('records a file it cannot read, and does not try it again until it changes', async () => {
    const { e, lib, calibreIds, idOf } = await env({ 壊: manga(2) }, true);
    await e.pages.idle();
    lib.replaceEpub(calibreIds['壊'], Buffer.from('this is not a zip file at all, not even close'));
    await e.indexer.tick();
    await e.pages.idle();
    expect(e.pages.facts(idOf('壊'))).toMatchObject({ status: 'error', docs: 0 });
    expect(await e.pages.status()).toMatchObject({ total: 1, read: 1, failed: 1, running: false });
    e.logs.length = 0;
    await e.indexer.tick();
    await e.pages.idle();
    expect(e.logs.filter((l) => l.startsWith('Pages:'))).toEqual([]);
  });

  it('never goes through a library that is already here: only a new book and a listed one are looked at', async () => {
    const { e, lib, idOf } = await env(
      { 古い漫画: manga(6), 古い小説: novel(3, 500), 無印: manga(4, {}, 50) },
      true,
    );
    await e.pages.idle();
    // As on a server that already had its library when the step ran: the pass begins after the
    // newest book there is, and nothing of it has been looked at.
    e.db
      .prepare('UPDATE page_look_state SET since_added_at = (SELECT MAX(added_at) FROM books)')
      .run();
    e.db.prepare('DELETE FROM book_page_facts').run();
    const idByTitle = (title: string) =>
      (e.db.prepare('SELECT id FROM books WHERE title = ?').get(title) as { id: string }).id;

    // A book arrives: it is looked at, the library before it is not.
    const arrived = await lib.addBook({
      title: '新刊',
      cover: 'none',
      timestamp: calibreDate(new Date(Date.now() + 60_000)),
    });
    lib.replaceEpub(arrived, epub(manga(5, {}, 200)));
    e.logs.length = 0;
    await e.indexer.tick();
    await e.pages.idle();
    expect(e.logs.filter((l) => l.startsWith('Pages:'))).toEqual([
      expect.stringMatching(/^Pages: read 1 books in /),
    ]);
    expect(e.pages.facts(idByTitle('新刊'))).toMatchObject({ status: 'ok', docs: 5 });
    expect(
      [idOf('古い漫画'), idOf('古い小説'), idOf('無印')].map((id) => e.pages.facts(id)),
    ).toEqual([null, null, null]);

    // A picture book the cleanup has not labelled is listed (cli pages want): the pass looks at
    // it after the next index, by its id, and at no other book.
    e.db
      .prepare('INSERT INTO page_look_wanted (book_id, asked_at) VALUES (?, ?)')
      .run(idOf('無印'), Date.now());
    e.logs.length = 0;
    await e.indexer.tick();
    await e.pages.idle();
    expect(e.logs.filter((l) => l.startsWith('Pages:'))).toEqual([
      expect.stringMatching(/^Pages: read 1 books in /),
    ]);
    expect(e.pages.facts(idOf('無印'))).toMatchObject({ status: 'ok', docs: 4, singleDocs: 4 });
    expect([e.pages.facts(idOf('古い漫画')), e.pages.facts(idOf('古い小説'))]).toEqual([
      null,
      null,
    ]);

    // Nothing left: the next index reads nothing.
    e.logs.length = 0;
    await e.indexer.tick();
    await e.pages.idle();
    expect(e.logs.filter((l) => l.startsWith('Pages:'))).toEqual([]);
    expect(e.logs.filter((l) => l.startsWith('ERROR'))).toEqual([]);
  });

  it('reads a book from the disk’s own path when the file is there, and waits while the server lags', async () => {
    const { e, idOf } = await env({ 漫画: manga(4) });
    const id = idOf('漫画');
    // A second root holding the same file under the same folders, as CALIBRE_DISK_DIR does.
    // Its file there has seven pages here, so the test can tell which one was read.
    const disk = makeTempDir('pages-disk');
    fs.cpSync(e.calibre.dir, disk, { recursive: true });
    const file = e.db
      .prepare(
        `SELECT l.folder || '/' || s.file_path AS p FROM book_sources s
           JOIN libraries l ON l.id = s.library_id WHERE s.book_id = ?`,
      )
      .get(id) as { p: string };
    fs.writeFileSync(path.join(disk, file.p), epub(manga(7)));
    const opened: string[] = [];
    let lag = 900;
    let asked = 0;
    const pass = new PageService({
      db: e.db,
      cacheDir: e.calibre.cacheDir,
      calibreDir: () => e.calibre.dir,
      uploads: null,
      diskDir: disk,
      pauseAtLagMs: 500,
      lagMs: () => {
        asked++;
        const now = lag;
        lag = 0; // the lag ends after the first look
        return now;
      },
      locateFile: async (root, location) => {
        const found = await locateCalibreFile(root, location);
        if (found) opened.push(found.file);
        return found;
      },
    });
    expect(await pass.runPass()).toEqual({ read: 1, kept: 0, failed: 0 });
    // It looked at the lag twice: once over the limit (it waited), once under (it read).
    expect(asked).toBe(2);
    expect(e.pages.facts(id)).toMatchObject({ status: 'ok', docs: 7 });
    // The same book with the disk's copy gone: read through the library's own path.
    fs.rmSync(disk, { recursive: true, force: true });
    e.db.prepare('DELETE FROM book_page_facts').run();
    const again = new PageService({
      db: e.db,
      cacheDir: e.calibre.cacheDir,
      calibreDir: () => e.calibre.dir,
      uploads: null,
      diskDir: disk,
    });
    expect(await again.runPass()).toEqual({ read: 1, kept: 0, failed: 0 });
    expect(e.pages.facts(id)).toMatchObject({ status: 'ok', docs: 4 });
    expect(opened).toHaveLength(1);
  });

  it('does not run when it is switched off; a list still learns the book’s facts', async () => {
    const { e, auth, idOf } = await env({ 漫画: manga(4) });
    await e.pages.idle();
    expect(e.pages.facts(idOf('漫画'))).toBeNull();
    expect(await e.pages.status()).toMatchObject({ total: 1, read: 0, background: false });
    await request(e.app)
      .get(`/api/v1/books/${idOf('漫画')}/pages`)
      .set(auth);
    expect(e.pages.facts(idOf('漫画'))).toMatchObject({ status: 'ok', docs: 4 });
    expect((await e.pages.status()).read).toBe(1);
  });
});

describe('the library’s rows say which books are picture books (Automatic)', () => {
  type Row = { id: string; title: string; pictureBook?: boolean };
  const rows = async (e: { app: unknown }, auth: Record<string, string>) =>
    (
      await request(e.app as never)
        .get('/api/v1/books')
        .set(auth)
    ).body.books as Row[];

  it('only for a book whose pages were read: every other row is as it was', async () => {
    const { e, auth, idOf } = await env({ 漫画: manga(12), 小説: novel(3, 300) });
    // Nothing read yet (the pass is off): no row carries the field at all.
    for (const row of await rows(e, auth)) expect('pictureBook' in row, row.title).toBe(false);
    const detail = async (title: string) =>
      (
        await request(e.app)
          .get(`/api/v1/books/${idOf(title)}`)
          .set(auth)
      ).body as Row;
    expect('pictureBook' in (await detail('漫画'))).toBe(false);
    // One book's pages are read (a device asked for its list): that row alone gets its answer.
    await request(e.app)
      .get(`/api/v1/books/${idOf('漫画')}/pages`)
      .set(auth);
    const after = await rows(e, auth);
    expect(after.find((r) => r.title === '漫画')!.pictureBook).toBe(true);
    expect('pictureBook' in after.find((r) => r.title === '小説')!).toBe(false);
    expect((await detail('漫画')).pictureBook).toBe(true);
  });

  it('follows the pass and your two numbers, with no file read', async () => {
    const shape = manga(8);
    shape.spine.push(
      { id: 't1', href: 't1.xhtml', body: '<p>あいう</p>' },
      { id: 't2', href: 't2.xhtml', body: '<p>えお</p>' },
    );
    const { e, auth, idOf } = await env(
      { 漫画: manga(12), 小説: novel(3, 300), 八割: shape },
      true,
    );
    await e.pages.idle();
    const answers = async () =>
      Object.fromEntries((await rows(e, auth)).map((r) => [r.title, r.pictureBook]));
    expect(await answers()).toEqual({ 漫画: true, 小説: false, 八割: false });
    const user = listUsers(e.db)[0].id;
    expect(pictureBookAnswers(e.db, user, [idOf('漫画'), idOf('小説'), 'no-such-book'])).toEqual(
      new Map([
        [idOf('漫画'), true],
        [idOf('小説'), false],
      ]),
    );
    expect(pictureBookAnswers(e.db, user, [])).toEqual(new Map());
    // 8 of its 10 pages are pictures: a picture book once the share asked for is 80.
    e.db
      .prepare(
        `INSERT INTO sync_records (user_id, kind, id, book_id, device_id, updated_at, deleted_at, rev, data, received_at)
         VALUES (?, 'setting', 'global:pictureBookMinSharePercent', NULL, 'd1', 1, NULL, 900001, ?, 1)`,
      )
      .run(user, JSON.stringify({ value: '80' }));
    e.logs.length = 0;
    expect(await answers()).toEqual({ 漫画: true, 小説: false, 八割: true });
    expect(e.logs.filter((l) => l.startsWith('Pages:'))).toEqual([]);
  });

  it('a file that could not be read is no picture book', async () => {
    const { e, lib, calibreIds, auth } = await env({ 壊れ: manga(4) }, true);
    await e.pages.idle();
    lib.replaceEpub(calibreIds['壊れ'], Buffer.from('this is no zip file at all'));
    await e.indexer.tick();
    await e.pages.idle();
    expect((await rows(e, auth))[0].pictureBook).toBe(false);
  });
});
