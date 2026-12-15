/**
 * Manga part C: picture books converted on import (manga-library.md "C", stop 0 2026-11-29).
 *
 * Unit: what becomes one book (the shapes listed in torrents/manga on 2026-11-30), what a name
 * says, the stored ZIP (the same bytes every time, read by the reader's own ZIP code), the
 * sidecar's allowlist (the add with identified values, a converted book's other formats), an
 * archive's volumes. End to end on a synthetic library with a temp source folder (the reader's
 * real import in-process, the sidecar's conversion played through its routes): the Preview plans,
 * converts, checks and compares every picture book (a copy of a library book found by its pages,
 * a folder held, one too short), adds nothing; On adds the new ones with their originals.
 */
import { createHash } from 'crypto';
import fs from 'fs';
import os from 'os';
import path from 'path';
import { PassThrough } from 'stream';
import { brotliCompressSync } from 'zlib';
import sharp from 'sharp';
import request from 'supertest';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
// Every new arrivals step these runs show has a count on the bar (run-stall-alert.md).
import './helpers/step-counts';
import { addOptionsOk, buildArgs } from '../../cleanup-apply/src/calibredb';
import { addMetaArgs, arrivalFormatFile } from '../../cleanup-apply/src/arrivals';
import { archiveVolumes, pictureFolders } from '../../cleanup-apply/src/convert';
import { convertArgs } from '../../cleanup-apply/src/formats';
import {
  bookNames,
  garbledName,
  parseName,
  repairName,
} from '../src/cleanup/arrivals/identify-names';
import {
  naturalCompare,
  pagesOrdered,
  planUnits,
  titleHintOf,
  type UnitFile,
} from '../src/cleanup/arrivals/units';
import { storedZipSize, writeStoredZip, type ZipEntry } from '../src/cleanup/arrivals/zip-write';
import { archiveFormat } from '../src/cleanup/arrivals/convert';
import { decideExtras, pageHashes } from '../src/cleanup/arrivals/extras';
import { getSettings, updateSettings } from '../src/cleanup/settings';
import { CONVERTED_CHECK_MS } from '../src/cleanup/arrivals/converted-books';
import { ARRIVAL_PICTURES_VERSION } from '../src/cleanup/arrivals/run';
import { IDENTIFY_VERSION } from '../src/cleanup/arrivals/identify-pictures';
import {
  EVIDENCE_VERSION,
  loadEvidence,
  saveEvidence,
  type FileEvidence,
} from '../src/cleanup/stage2';
import { ZipFile } from '../src/migration/zip-read';
import { openSourceFile } from '../src/calibre/source-fs';
import { COUNTER_BUNDLE } from '../src/counts/counter-bundle';
import { InProcessReader } from '../src/counts/book-text-worker';
import type { BookTextModule } from '../src/cleanup/stage3-work';
import { healthyHeartbeat, makeCleanupEnv, type CleanupEnv } from './helpers/cleanup-env';
import { makeZip } from './helpers/epub-fixture';
import { chaptersOf, makeTextEpub, picture } from './helpers/stage3-fixture';
import { growth, GROWTH_LIMIT } from './helpers/growth';

const IMPORT = { importHTMLFixMode: 'Off', restrictImportFixToAnchor: true };
// eslint-disable-next-line @typescript-eslint/no-require-imports
const bundle = require(COUNTER_BUNDLE) as BookTextModule;
const sha = (b: Buffer) => createHash('sha256').update(b).digest('hex');
const auth = (t: string) => ({ Authorization: `Bearer ${t}` });

const files = (rels: string[], size = 100): UnitFile[] =>
  rels.map((rel, i) => ({ rel, size: size + i, mtime: 1000, firstSeen: 1000 }));
const pagesOf = (dir: string, n: number, ext = 'jpg') =>
  Array.from({ length: n }, (_, i) => `${dir}/${String(i + 1).padStart(3, '0')}.${ext}`);

// ---------------------------------------------------------------- what becomes one book

describe('manga C: what becomes one book (units.ts)', () => {
  it('a folder of pictures is one book; a series folder gives one per volume folder', async () => {
    const u = await planUnits(
      files([
        ...pagesOf('old/Yotsuba/[あずまきよひこ] よつばと 第14巻', 5),
        ...pagesOf('old/Yotsuba/[あずまきよひこ] よつばと 第13巻', 5),
        'old/Yotsuba/.DS_Store',
      ]),
      3,
    );
    expect(u.map((x) => [x.kind, x.rel, x.pages, x.hold ?? null, x.listed ?? null])).toEqual([
      ['folder', 'old/Yotsuba/[あずまきよひこ] よつばと 第13巻', 5, null, null],
      ['folder', 'old/Yotsuba/[あずまきよひこ] よつばと 第14巻', 5, null, null],
    ]);
    expect(u[0].files.map(([f]) => f)).toEqual(
      pagesOf('old/Yotsuba/[あずまきよひこ] よつばと 第13巻', 5),
    );
  });

  it('a volume’s non-volume subfolders are its extras (単ページ, 特典 even a long one), never books of their own', async () => {
    const vol = 'old/Spice and Wolf/[支倉凍砂×小梅けいと] 狼と香辛料 第10巻';
    const yuru = 'old/Yuru Yuri/ゆるゆり 第11巻';
    const u = await planUnits(
      files([
        ...pagesOf(vol, 6),
        ...pagesOf(`${vol}/単ページ`, 2),
        ...pagesOf(yuru, 5),
        ...pagesOf(`${yuru}/特典`, 4),
      ]),
      3,
    );
    expect(
      u.map((x) => [x.rel, x.hold ?? null, x.listed ?? null, x.pages, x.extras?.length ?? 0]),
    ).toEqual([
      [vol, null, null, 6, 2],
      [yuru, null, null, 5, 4],
    ]);
    expect(u[0].extras!.map(([f]) => f)).toEqual(pagesOf(`${vol}/単ページ`, 2));
    // A changed extra is a new version of the volume.
    const again = await planUnits(
      files([
        ...pagesOf(vol, 6),
        ...pagesOf(`${vol}/単ページ`, 3),
        ...pagesOf(yuru, 5),
        ...pagesOf(`${yuru}/特典`, 4),
      ]),
      3,
    );
    expect(again[0].signature).not.toBe(u[0].signature);
  });

  it('subfolders that are volumes of their own stay books; the loose pages beside them are one too (NTR Netsuzou Trap)', async () => {
    const top = 'old/NTR Netsuzou Trap';
    const u = await planUnits(
      files([
        ...pagesOf(top, 5),
        ...pagesOf(`${top}/[コダマナオコ] 捏造トラップ−NTR− 1`, 4),
        ...pagesOf(`${top}/Netsuzou Trap NTR v05`, 4),
      ]),
      3,
    );
    expect(u.map((x) => [x.rel, x.hold ?? null, x.extras?.length ?? 0])).toEqual([
      [top, null, 0],
      [`${top}/[コダマナオコ] 捏造トラップ−NTR− 1`, null, 0],
      [`${top}/Netsuzou Trap NTR v05`, null, 0],
    ]);
  });

  it('pictures loose in a series folder are one book (Doraemon Plus), beside its archives', async () => {
    const u = await planUnits(
      files([...pagesOf('old/Doraemon Plus', 4), 'old/Doraemon Plus/x.rar']),
      3,
    );
    expect(u).toHaveLength(1);
    expect(u[0]).toMatchObject({
      kind: 'folder',
      rel: 'old/Doraemon Plus',
      titleHint: 'Doraemon Plus',
    });
  });

  it('a mokuro volume carries its .mokuro; its _ocr folder is no book; a volume-only name takes its parent', async () => {
    const u = await planUnits(
      files([
        ...pagesOf('Discord/たぶん世界一わかりやすい日本史/上巻', 4),
        'Discord/たぶん世界一わかりやすい日本史/上巻.mokuro',
        'Discord/たぶん世界一わかりやすい日本史/上巻.html',
        'Discord/たぶん世界一わかりやすい日本史/_ocr/上巻/001.json',
      ]),
      3,
    );
    expect(u).toHaveLength(1);
    expect(u[0]).toMatchObject({
      kind: 'mokuro',
      mokuroRel: 'Discord/たぶん世界一わかりやすい日本史/上巻.mokuro',
      titleHint: 'たぶん世界一わかりやすい日本史 上巻',
    });
  });

  it('calibre’s HTML output is a book held before its add; an unpacked EPUB is zipped back', async () => {
    const u = await planUnits(
      files([
        'Discord/世界八番目の不思議1/dbx4dimg.html',
        ...pagesOf('Discord/世界八番目の不思議1/dbx4dimg_files/images', 4, 'jpeg'),
        'Discord/世界八番目の不思議1/dbx4dimg_files/text/part0000.html',
        'Discord/あたしの！ 1.zip/OPS/standard.opf',
        'Discord/あたしの！ 1.zip/OPS/text/p1.xhtml',
        ...pagesOf('Discord/あたしの！ 1.zip/OPS/images', 4),
      ]),
      3,
    );
    expect(u.map((x) => [x.kind, x.rel, x.hold ?? null, x.titleHint])).toEqual([
      ['epub_folder', 'Discord/あたしの！ 1.zip', null, 'あたしの！ 1'],
      ['webpage', 'Discord/世界八番目の不思議1', 'webpage', '世界八番目の不思議1'],
    ]);
    expect(u[0].entry).toBe('Discord/あたしの！ 1.zip/OPS/standard.opf');
  });

  it('pages in natural order; scrambled names are held; generic names are never titles', () => {
    expect(['10.jpg', '2.jpg', '1.jpg'].sort(naturalCompare)).toEqual(['1.jpg', '2.jpg', '10.jpg']);
    expect(pagesOrdered(['a.jpg', 'b.jpg', 'c.jpg', 'd.jpg', 'e.jpg'])).toBe(false);
    expect(pagesOrdered(['p001.jpg', 'p002.jpg', 'cover.jpg', 'p003.jpg'])).toBe(true);
    expect(titleHintOf('Discord/世界八番目の不思議1/dbx4dimg_files/images')).toBe(
      '世界八番目の不思議1',
    );
    expect(titleHintOf('Discord/Osoraku Kanojo wa Ore no Aniki wo Neratteru/v01')).toBe(
      'Osoraku Kanojo wa Ore no Aniki wo Neratteru v01',
    );
  });

  it('plans 120,000 pictures with work that grows only with their number (old/ holds 119,333 files)', async () => {
    const make = (series: number) => {
      const many: string[] = [];
      for (let s = 0; s < series; s++)
        for (let v = 0; v < 15; v++) many.push(...pagesOf(`old/S${s}/V${v}`, 170));
      return files(many);
    };
    expect(await planUnits(make(48), 40)).toHaveLength(48 * 15);
    // 6 -> 48 series (122,400 pictures): every picture against every other is 64 times.
    expect(await growth(make, (f) => planUnits(f, 40), 6)).toBeLessThan(GROWTH_LIMIT);
  });
});

// ---------------------------------------------------------------- what a name says

describe('manga C: a volume’s extras, page by page (extras.ts)', () => {
  it('sets aside the halves of a joined spread and a spread of two of its pages; keeps a new page', async () => {
    const [p1, p2, p3, p4] = await Promise.all([1, 2, 3, 4].map((k) => picture(k * 101, 500, 90)));
    const bonus = await picture(999, 500, 90);
    // The volume: page 1, the spread of pages 2 and 3 joined (1,000 × 700), page 4.
    const spread = await sharp({
      create: { width: 1000, height: 700, channels: 3, background: '#fff' },
    })
      .composite([
        { input: p2, left: 0, top: 0 },
        { input: p3, left: 500, top: 0 },
      ])
      .jpeg()
      .toBuffer();
    // The extras: the spread's two single pages (単ページ), pages 1 and 4 side by side, a bonus page.
    const pair = await sharp({
      create: { width: 1000, height: 700, channels: 3, background: '#fff' },
    })
      .composite([
        { input: p1, left: 0, top: 0 },
        { input: p4, left: 500, top: 0 },
      ])
      .jpeg()
      .toBuffer();
    const volume = await Promise.all([p1, spread, p4].map(pageHashes));
    const extras = await Promise.all(
      [await sharp(p2).jpeg({ quality: 70 }).toBuffer(), p3, pair, bonus].map(pageHashes),
    );
    const d = decideExtras(volume, extras, 4);
    expect(d.keep).toEqual([3]);
    expect(d.same.map((m) => [m.index, m.page, m.half])).toEqual([
      [0, 1, 'left'],
      [1, 1, 'right'],
      [2, 0, null],
    ]);
    // A colour version of a black-and-white volume page takes its place (even identical in grey);
    // a page far from every page is added.
    const tinted = await sharp(p4).tint({ r: 255, g: 90, b: 90 }).jpeg().toBuffer();
    const colourVol = await sharp(p1).tint({ r: 90, g: 90, b: 255 }).jpeg().toBuffer();
    const vol2 = await Promise.all([colourVol, spread, p4].map(pageHashes));
    const ex2 = await Promise.all(
      [tinted, await sharp(p1).tint({ r: 255, g: 255, b: 90 }).jpeg().toBuffer(), bonus].map(
        pageHashes,
      ),
    );
    expect(ex2[0].chroma).toBeGreaterThanOrEqual(20);
    expect(vol2[2].chroma).toBeLessThan(15);
    const c = decideExtras(vol2, ex2, 4, { swapBits: 14, chroma: 20, bwChroma: 15 });
    expect(c.swap.map((x) => [x.index, x.page])).toEqual([[0, 2]]);
    // The page identical in grey to a volume page that is itself in colour is already there.
    expect(c.keep).toEqual([2]);
    expect(c.same.map((m) => m.index)).toEqual([1]);
    // Without the colour rule nothing is swapped (the colour page is added).
    expect(decideExtras(vol2, ex2, 4).swap).toEqual([]);
    // A picture that can't be read is never "already there": it is kept.
    const broken = await pageHashes(Buffer.from('not a picture'));
    expect(decideExtras(volume, [broken], 4).keep).toEqual([0]);
  });
});

describe('manga C: what a name says (identify-names.ts)', () => {
  it('reads the scanners’ and the stores’ forms', () => {
    const p = (n: string) => {
      const r = parseName(n);
      return [r.title, r.volume, r.authors, r.label];
    };
    expect(p('(一般コミック) [竹宮ゆゆこ×絶叫] とらドラ！ 第01巻')).toEqual([
      'とらドラ!',
      1,
      ['竹宮ゆゆこ', '絶叫'],
      null,
    ]);
    expect(p('【一般コミック】 藤子・F・不二雄 「ドラえもん 第01巻」')).toEqual([
      'ドラえもん',
      1,
      ['藤子・F・不二雄'],
      null,
    ]);
    expect(p('かぐや様は告らせたい～天才たちの恋愛頭脳戦～ 第1巻')).toEqual([
      'かぐや様は告らせたい~天才たちの恋愛頭脳戦~',
      1,
      [],
      null,
    ]);
    expect(p('[渋谷 圭一郎] 瑠璃の宝石 3 (HARTA COMIX)')).toEqual([
      '瑠璃の宝石',
      3,
      ['渋谷 圭一郎'],
      'HARTA COMIX',
    ]);
    expect(p('ジュミドロ（３）')).toEqual(['ジュミドロ', 3, [], null]);
    expect(p('To LOVEる ダークネス [第01巻].zip')).toEqual(['To LOVEる ダークネス', 1, [], null]);
    expect(p('[朱子すず] 狐狸の花盗り 第参巻 (あすかコミックスDX)')).toEqual([
      '狐狸の花盗り',
      3,
      ['朱子すず'],
      'あすかコミックスDX',
    ]);
    expect(
      p(
        '転生大魔女の異世界暮らし～古代ローマ風国家で始める魔法研究～@COMIC 第1巻 - 藤田麓 & 灰猫さんきち & Saraki.zip.001',
      ),
    ).toEqual([
      '転生大魔女の異世界暮らし~古代ローマ風国家で始める魔法研究~@COMIC',
      1,
      ['藤田麓', '灰猫さんきち', 'Saraki'],
      null,
    ]);
    expect(p('FAIRYTAIL 41ª')).toEqual(['FAIRYTAIL', 41, [], null]);
    expect(p('The Promised Neverland v10')).toEqual(['The Promised Neverland', 10, [], null]);
    expect(parseName('MANGA-ZIP.INFO_Angel Beats Heaven Door vol 01-10.rar').range).toEqual([
      1, 10,
    ]);
    expect(parseName('Pandora Hearts 17').japanese).toBe(false);
    expect(parseName('ゆりでなるｖえすぽわーる（１）【電子限定特典ペーパー付き】').marks).toEqual([
      '電子限定特典ペーパー付き',
    ]);
  });

  it('a volume-only name takes the title from its parent; a garbled one is used only for its number', () => {
    // 上/中/下 is a part mark: its series number is stage 4's (two parts or three).
    expect(bookNames(['たぶん世界一わかりやすい日本史', '上巻'])).toMatchObject({
      title: 'たぶん世界一わかりやすい日本史',
      part: '上',
      volume: null,
    });
    // old/'s Yamada-kun names: Shift_JIS bytes read one by one (C1 controls among them).
    const bytes = [
      0x5b, 0x8b, 0x67, 0x89, 0xcd, 0x94, 0xfc, 0x8a, 0xf3, 0x5d, 0x20, 0x91, 0xe6, 0x30, 0x31,
      0x8a, 0xaa,
    ];
    const mojibake = String.fromCharCode(...bytes);
    expect(repairName(mojibake)).toBe('[吉河美希] 第01巻');
    expect(parseName(mojibake)).toMatchObject({ authors: ['吉河美希'], volume: 1 });
    expect(repairName('Kiss×sis 第02巻')).toBe('Kiss×sis 第02巻');
    expect(garbledName('[gÏüö] Rc ñ€7Ï æ01ª')).toBe(true);
    expect(bookNames(['Yamada-kun and the Seven Witches', '[gÏüö] Rc ñ€7Ï æ01ª'])).toMatchObject({
      title: 'Yamada-kun and the Seven Witches',
      volume: 1,
      authors: [],
    });
  });
});

// ---------------------------------------------------------------- the stored ZIP

describe('manga C: the stored ZIP (zip-write.ts)', () => {
  it('is the same bytes every time, as long as said, and read by the reader’s ZIP code', async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ttsu-mc-zip-'));
    try {
      const pics = [await picture(1, 200, 60), await picture(2, 200, 60)];
      const entries: ZipEntry[] = pics.map((p, i) => {
        const f = path.join(dir, `${i}.jpg`);
        fs.writeFileSync(f, p);
        return { name: `000${i + 1}-${i}.jpg`, file: f, size: p.length };
      });
      const write = async (es: ZipEntry[]) => {
        const out = new PassThrough();
        const parts: Buffer[] = [];
        out.on('data', (c: Buffer) => parts.push(c));
        const n = await writeStoredZip(es, out);
        out.end();
        return { n, bytes: Buffer.concat(parts) };
      };
      const a = await write(entries);
      const b = await write(entries);
      expect(a.n).toBe(storedZipSize(entries));
      expect(a.bytes.length).toBe(a.n);
      expect(sha(a.bytes)).toBe(sha(b.bytes));
      const file = path.join(dir, 'out.cbz');
      fs.writeFileSync(file, a.bytes);
      const zip = await ZipFile.open(file, openSourceFile);
      try {
        expect(zip.entries.map((e) => e.name)).toEqual(['0001-0.jpg', '0002-1.jpg']);
        expect(Buffer.compare(await zip.readBytes(zip.entries[1], 1e9), pics[1])).toBe(0);
      } finally {
        await zip.close();
      }
      // An EPUB's mimetype first, its CRC in the header.
      const epub = await write([
        { name: 'mimetype', data: Buffer.from('application/epub+zip'), size: 20 },
        ...entries,
      ]);
      expect(epub.bytes.subarray(30, 38).toString('latin1')).toBe('mimetype');
      expect(epub.bytes.readUInt16LE(6) & 0x0008).toBe(0);
      // A file that changed while it was read stops the stream.
      fs.appendFileSync(entries[0].file!, 'x');
      await expect(write(entries)).rejects.toThrow(/changed while it was read/);
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  it('names an archive’s format, a split set’s by the name before .001', () => {
    expect(archiveFormat('a/b.cbz')).toBe('CBZ');
    expect(archiveFormat('a/b.rar')).toBe('RAR');
    expect(archiveFormat('a/b.zip.001')).toBe('ZIP');
    expect(archiveFormat('a/b.7z.001')).toBe('7Z');
  });
});

// ---------------------------------------------------------------- the sidecar (1.9.0)

describe('manga C: the apply sidecar 1.9.0', () => {
  const login = {
    contentServerUrl: 'http://calibre:8081',
    username: 'u',
    password: 'pw',
    libraryId: 'manga',
  };
  const item = '/tmp/ttsu-arrival-7/book.epub';

  it('adds a converted book with its identified values, plain values only', () => {
    const meta = addMetaArgs({
      authors: ['あずまきよひこ', 'A & B'],
      series: 'よつばと!',
      seriesIndex: 14,
      languages: 'jpn',
      identifiers: { amazon_jp: 'B00ABCDEF1', 'bad key': 'x' },
    });
    expect(meta).toEqual([
      '--authors',
      'あずまきよひこ',
      '--series',
      'よつばと!',
      '--series-index',
      '14',
      '--languages',
      'jpn',
      '--identifier',
      'amazon_jp:B00ABCDEF1',
    ]);
    expect(
      buildArgs('add', login, ['--duplicates', '--title', 'よつばと! 14', ...meta, item]),
    ).toContain(item);
    expect(addOptionsOk(['--authors', 'a, b'])).toBe(false);
    expect(addOptionsOk(['--series-index', '3'])).toBe(false);
    expect(addOptionsOk(['--title', '-x'])).toBe(false);
    expect(addOptionsOk(['--tags', 'x'])).toBe(false);
    expect(() => buildArgs('add', login, ['--duplicates', '--tags', 'x', item])).toThrow();
  });

  it('adds a converted book’s other formats from its own item folder only, never replacing', () => {
    const f = arrivalFormatFile('/tmp', 7, 1, 'book.cbz').replace(/\\/g, '/');
    expect(f).toBe('/tmp/ttsu-arrival-7/format-1.cbz');
    expect(buildArgs('add_format', login, ['--dont-replace', '12', f])).toContain('--dont-replace');
    expect(
      buildArgs('add_format', login, [
        '--dont-replace',
        '12',
        '/tmp/ttsu-arrival-7/format-2.mokuro',
      ]),
    ).toContain('12');
    expect(() => buildArgs('add_format', login, ['12', f])).toThrow();
    expect(() =>
      buildArgs('add_format', login, ['--dont-replace', '12', '/torrents/x.cbz']),
    ).toThrow();
    expect(buildArgs('remove_format', login, ['12', 'MOKURO'])).toContain('MOKURO');
  });

  it('writes Calibre’s metadata into one book’s EPUB only (1.9.1), nothing else', () => {
    const args = buildArgs('embed_epub', login, ['12']);
    expect(args[0]).toBe('embed_metadata');
    expect(args.slice(-3)).toEqual(['--only-formats', 'EPUB', '12']);
    expect(args).toContain('--with-library');
    expect(() => buildArgs('embed_epub', login, ['12', '13'])).toThrow();
    expect(() => buildArgs('embed_epub', login, ['all'])).toThrow();
    expect(() => buildArgs('embed_epub', login, [])).toThrow();
  });

  it('converts picture books without calibre’s generated title cover, in Japanese; the formats pass keeps its own form', () => {
    const w = path.resolve('/w');
    const args = convertArgs('comic-import', path.join(w, 'in.cbz'), path.join(w, 'out.epub'), w);
    expect(args.slice(2)).toEqual([
      '--no-process',
      '--dont-grayscale',
      '--keep-aspect-ratio',
      '--no-default-epub-cover',
      '--language',
      'ja',
    ]);
    expect(
      convertArgs('comic', path.join(w, 'in.cbz'), path.join(w, 'out.epub'), w).slice(2),
    ).toEqual(['--no-process', '--dont-grayscale', '--keep-aspect-ratio']);
    expect(() =>
      convertArgs('comic-import', '/elsewhere/in.cbz', path.join(w, 'out.epub'), w),
    ).toThrow();
  });

  it('an archive of several volume folders is one book per folder (folders below the least left out)', () => {
    const e = (n: string) => ({ name: n, size: 1 });
    const two = [
      ...Array.from({ length: 5 }, (_, i) => e(`Angel Beats vol 01/${i}.jpg`)),
      ...Array.from({ length: 5 }, (_, i) => e(`Angel Beats vol 10/${i}.jpg`)),
      ...Array.from({ length: 5 }, (_, i) => e(`Angel Beats vol 02/${i}.jpg`)),
      e('cover.jpg'),
      e('__MACOSX/._x.jpg'),
    ];
    expect(archiveVolumes(two, 3)).toEqual([
      'Angel Beats vol 01',
      'Angel Beats vol 02',
      'Angel Beats vol 10',
    ]);
    expect(pictureFolders(two).get('')).toEqual(['cover.jpg']);
    expect(
      archiveVolumes([...Array.from({ length: 5 }, (_, i) => e(`v1/${i}.jpg`))], 3),
    ).toBeNull();
  });
});

// ---------------------------------------------------------------- a run end to end

/** A picture book: one page document per picture (as calibre's comic output). */
function pictureEpub(title: string, pages: Buffer[]): Buffer {
  const esc = (s: string) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;');
  const opf = `<?xml version="1.0" encoding="utf-8"?>
<package xmlns="http://www.idpf.org/2007/opf" version="3.0" unique-identifier="uid">
<metadata xmlns:dc="http://purl.org/dc/elements/1.1/"><dc:title>${esc(title)}</dc:title>
<dc:language>ja</dc:language><dc:identifier id="uid">urn:uuid:${sha(Buffer.from(title)).slice(0, 32)}</dc:identifier></metadata>
<manifest>
${pages.map((_, i) => `<item id="p${i}" href="p${i}.xhtml" media-type="application/xhtml+xml"/>`).join('\n')}
${pages.map((_, i) => `<item id="i${i}" href="images/i${i}.jpg" media-type="image/jpeg"/>`).join('\n')}
</manifest>
<spine>${pages.map((_, i) => `<itemref idref="p${i}"/>`).join('')}</spine>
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

const pages = (from: number, count: number, width = 600, quality = 80) =>
  Promise.all(Array.from({ length: count }, (_, i) => picture(from + i, width, quality)));

/** The entries of a stored or deflated ZIP in memory (the stand-in sidecar's reading). */
async function zipEntries(bytes: Buffer): Promise<{ name: string; data: Buffer }[]> {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ttsu-mc-z-'));
  const file = path.join(dir, 'z.zip');
  fs.writeFileSync(file, bytes);
  const zip = await ZipFile.open(file, openSourceFile);
  try {
    const out: { name: string; data: Buffer }[] = [];
    for (const e of zip.entries)
      if (!e.name.endsWith('/')) out.push({ name: e.name, data: await zip.readBytes(e, 1e9) });
    return out;
  } finally {
    await zip.close();
    fs.rmSync(dir, { recursive: true, force: true });
  }
}

describe('manga C: a run end to end (Preview, then On)', () => {
  let env: CleanupEnv;
  let sources: string;
  let src: string;
  let apply: string;
  const libPages: Buffer[] = [];
  const mokuroPages: Buffer[] = [];
  const pageNumber = (n: string) => n;

  const settle = async () => {
    for (let i = 0; i < 600 && env.service.libraryBusy(); i++)
      await new Promise((r) => setTimeout(r, 50));
  };
  /** The linking sidecar: lists archives; picture archives hold no EPUB. */
  const playArchives = async () => {
    env.cleanupDb
      .prepare(
        `INSERT INTO link_sidecar_status (id, version, last_seen_at) VALUES (1, '1.4.2', ?)
         ON CONFLICT(id) DO UPDATE SET version = '1.4.2', last_seen_at = excluded.last_seen_at`,
      )
      .run(Date.now());
    for (let i = 0; i < 10; i++) {
      const b = env.service.arrivals.archiveClaim() as { id: number; kind: string } | null;
      if (!b) return;
      env.service.arrivals.archiveReport(b.id, [
        { id: b.id, ok: true, entries: [], encoding: 'utf8', others: 10 } as never,
      ]);
    }
  };
  /** The apply sidecar's conversion: the source read, a picture EPUB made of its pictures. */
  const playConverts = async () => {
    for (let n = 0; n < 50; n++) {
      const claim = await request(env.app)
        .post('/api/v1/cleanup-apply/arrivals/convert/claim')
        .set(auth(apply))
        .send({});
      const job = claim.body.job as { id: number; kind: string; size: number; name: string } | null;
      if (!job) return;
      const got = await request(env.app)
        .get(`/api/v1/cleanup-apply/arrivals/convert/jobs/${job.id}/source`)
        .set(auth(apply))
        .buffer(true)
        .parse((res, cb) => {
          const parts: Buffer[] = [];
          res.on('data', (c: Buffer) => parts.push(c));
          res.on('end', () => cb(null, Buffer.concat(parts)));
        });
      expect(got.status).toBe(200);
      const source = got.body as Buffer;
      expect(source.length).toBe(job.size);
      const put = (what: string, part: number | null, data: Buffer) =>
        request(env.app)
          .put(
            `/api/v1/cleanup-apply/arrivals/convert/jobs/${job.id}/${what}${part !== null ? `?part=${part}` : ''}`,
          )
          .set(auth(apply))
          .set('x-sha256', sha(data))
          .set('content-type', 'application/octet-stream')
          .send(data)
          .expect(200);
      const base = {
        sourceSize: source.length,
        sourceSha256: sha(source),
        sourceChars: null,
        epubChars: null,
        ms: 5,
        entries: null,
      };
      if (job.kind === 'kindle') {
        await put('epub', null, source);
        await request(env.app)
          .post(`/api/v1/cleanup-apply/arrivals/convert/jobs/${job.id}/done`)
          .set(auth(apply))
          .send({
            ...base,
            outcome: 'converted',
            kind: 'plain',
            method: 'convert',
            sourceChars: 5000,
            epubChars: 5000,
            sourceImages: null,
            epubSha256: sha(source),
            epubSize: source.length,
          })
          .expect(200);
        continue;
      }
      const entries = await zipEntries(source);
      const pics = entries.filter((e) => /\.(jpe?g|png)$/i.test(e.name));
      const folders = new Map<string, Buffer[]>();
      for (const e of pics) {
        const d = e.name.includes('/') ? e.name.slice(0, e.name.lastIndexOf('/')) : '';
        folders.set(d, [...(folders.get(d) ?? []), e.data]);
      }
      if (job.kind === 'archive' && folders.size >= 2) {
        const parts = [];
        let i = 0;
        for (const [d, ps] of [...folders].sort()) {
          i++;
          const cbz = makeZip(ps.map((data, k) => ({ name: `${k}.jpg`, data })));
          const epub = pictureEpub('in', ps);
          await put('epub', i, epub);
          await put('cbz', i, cbz);
          parts.push({
            n: i,
            prefix: d,
            images: ps.length,
            epubSha256: sha(epub),
            epubSize: epub.length,
            cbzSha256: sha(cbz),
            cbzSize: cbz.length,
          });
        }
        await request(env.app)
          .post(`/api/v1/cleanup-apply/arrivals/convert/jobs/${job.id}/done`)
          .set(auth(apply))
          .send({
            ...base,
            outcome: 'converted',
            kind: 'volumes',
            method: 'comic',
            sourceImages: pics.length,
            epubSha256: null,
            epubSize: null,
            parts,
          })
          .expect(200);
        continue;
      }
      const epub = pictureEpub(
        job.kind === 'webpage' ? '世界' : 'in',
        pics.map((p) => p.data),
      );
      await put('epub', null, epub);
      await request(env.app)
        .post(`/api/v1/cleanup-apply/arrivals/convert/jobs/${job.id}/done`)
        .set(auth(apply))
        .send({
          ...base,
          outcome: 'converted',
          kind: 'images',
          method: 'comic',
          sourceImages: pics.length,
          epubSha256: sha(epub),
          epubSize: epub.length,
        })
        .expect(200);
    }
  };
  /**
   * The fetch container: BOOK☆WALKER's search finds a record only for 日本史 上 (its cover is
   * the volume's first page); every other book has none (it waits for you).
   */
  const MOKURO_RECORD = '7a1c3d4e-0000-4000-8000-0000000000aa';
  // The fetcher's clock runs ahead (each claim a minute later), so the sites' pace never holds it.
  let fetchClock = Date.now();
  // 12b: openBD's answer (the test sets it), and the fetcher's version (openBD from 1.8.0).
  let openbdAnswer = '[]';
  let fetcherVersion = '1.7.0';
  const playFetch = async () => {
    const q = env.service.fetchQueue;
    for (let i = 0; i < 20; i++) {
      fetchClock = Math.max(fetchClock, Date.now()) + 60_000;
      const got = q.claim(fetchClock, 0, fetcherVersion).requests;
      if (!got.length) return;
      for (const c of got) {
        const u = decodeURIComponent(c.url);
        let body: Buffer | string = '';
        if (u.includes('api.openbd.jp')) body = openbdAnswer;
        else if (u.includes('/search/'))
          body = u.includes('word=日本史 上')
            ? `<a href="https://bookwalker.jp/de${MOKURO_RECORD}/" class="m-book-item__title" title="たぶん世界一わかりやすい日本史 上">x</a>`
            : '<html></html>';
        else if (u.includes(MOKURO_RECORD))
          body = `<html><head><meta property="og:image" content="https://c.bookwalker.jp/9/t_700x780.jpg"><script type="application/ld+json">{"name":"たぶん世界一わかりやすい日本史 上","image":"https://rimg.bookwalker.jp/9/c.jpg"}</script></head><body><dl class="t-c-product-main-data__authors"><dt>著者</dt><dd><a href="https://bookwalker.jp/author/9/">山﨑圭一</a></dd></dl></body></html>`;
        else if (u.includes('rimg.bookwalker.jp'))
          body = await sharp(mokuroPages[0]).resize(300).jpeg({ quality: 70 }).toBuffer();
        q.report(
          c.id,
          c.leaseToken,
          {
            status: 200,
            ms: 1,
            error: null,
            body: brotliCompressSync(typeof body === 'string' ? Buffer.from(body) : body),
            encoding: 'br',
          },
          fetchClock,
        );
      }
    }
  };
  const steps = async (max = 300) => {
    for (let i = 0; i < max; i++) {
      await settle();
      await playArchives();
      await settle();
      await playConverts();
      await playFetch();
      const r = await env.service.arrivals.step();
      if (r === 'idle') return;
      if (r === 'wait') {
        const run = env.service.arrivals.currentRun();
        if (!run) return;
        // An add batch waits for the sidecar (played by the test after the run).
        if (run.p.phase === 'add' || run.p.phase === 'index') return;
        await new Promise((res) => setTimeout(res, 20));
      }
    }
  };
  const units = () =>
    env.cleanupDb
      .prepare(
        `SELECT u.kind, u.rel_path, u.entry_prefix, u.state, u.detail, u.pages, f.outcome, f.detail AS file_detail,
           json_extract(f.facts_json, '$.title') AS title
         FROM calibre_arrival_units u LEFT JOIN calibre_arrival_files f ON f.id = u.file_id
         WHERE u.gone_at IS NULL ORDER BY u.rel_path, u.entry_prefix`,
      )
      .all() as {
      kind: string;
      rel_path: string;
      entry_prefix: string;
      state: string;
      detail: string | null;
      outcome: string | null;
      file_detail: string | null;
      title: string | null;
    }[];

  beforeAll(async () => {
    void pageNumber;
    sources = fs.mkdtempSync(path.join(os.tmpdir(), 'ttsu-mc-'));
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
    libPages.push(...(await pages(300, 12)));
    // A manga of the library (tagged マンガ, in its series): volume 14's names find its series.
    await env.lib.addBook({
      title: 'よつばと! 13',
      authors: ['あずまきよひこ'],
      series: { name: 'よつばと!', index: 13 },
      tags: ['マンガ'],
      epub: pictureEpub('よつばと! 13', libPages),
    });
    await made.setup();
    apply = env.applyToken();
    const user = env.userToken();
    await request(env.app)
      .put('/api/v1/cleanup/settings')
      .set(auth(user))
      .send({
        contentServerUrl: 'http://calibre:8081',
        calibreLibraryId: 'japanese-library',
        calibreUsername: 'u',
      })
      .expect(200);
    await request(env.app)
      .put('/api/v1/cleanup/secrets/calibrePassword')
      .set(auth(user))
      .send({ value: 'pw' })
      .expect(200);
    await request(env.app)
      .post('/api/v1/cleanup-apply/heartbeat')
      .set(auth(apply))
      .send({ ...healthyHeartbeat(), version: '1.9.0' })
      .expect(200);
    updateSettings(env.cleanupDb, {
      arrivals: {
        ...getSettings(env.cleanupDb).arrivals,
        pairs: [{ id: 'mg', source: 'manga', libraryId: env.libraryId(), convert: true }],
        settleMinutes: 0,
        handCheckMinutes: 0,
      },
      convert: { ...getSettings(env.cleanupDb).convert, minPages: 4 },
      ai: { ...getSettings(env.cleanupDb).ai, booksArrivalsDesign: 'E' },
    });
    env.cleanupDb.prepare(`UPDATE stages SET mode = 'analyse' WHERE stage BETWEEN 1 AND 5`).run();
    const put = (rel: string, data: Buffer | string) => {
      const f = path.join(src, rel);
      fs.mkdirSync(path.dirname(f), { recursive: true });
      fs.writeFileSync(f, data);
    };
    // Volume 13 again (the library's pages, smaller): a copy; volume 14: new.
    const v13 = await pages(300, 12, 500, 70);
    v13.forEach((p, i) =>
      put(`Yotsuba/[あずまきよひこ] よつばと 第13巻/${String(i + 1).padStart(3, '0')}.jpg`, p),
    );
    const v14 = await pages(400, 12);
    v14.forEach((p, i) =>
      put(`Yotsuba/[あずまきよひこ] よつばと 第14巻/${String(i + 1).padStart(3, '0')}.jpg`, p),
    );
    // Copies the pages don't show (other scans): volume 15 scanned twice (spreads joined or not),
    // and another scan of volume 13, which the library has. Identified, then held for you.
    for (const [rel, seed] of [
      ['Yotsuba/[あずまきよひこ] よつばと 第15巻 [単ページ]', 1000],
      ['Yotsuba/[あずまきよひこ] よつばと 第15巻 [見開き結合]', 1100],
      ['Yotsuba/[あずまきよひこ] よつばと 第13巻 [見開き結合]', 1200],
    ] as const)
      (await pages(seed, 12)).forEach((p, i) =>
        put(`${rel}/${String(i + 1).padStart(3, '0')}.jpg`, p),
      );
    // A volume with a joined spread, and a 単ページ folder: the spread's two single pages and a
    // bonus page. The book gets the bonus page only; the original keeps all three.
    const nestedPages = await pages(500, 6);
    nestedPages.forEach((p, i) => put(`Nested/vol/${i}.jpg`, p));
    // …and the first page in colour (the book reads it in colour, in its place).
    put(
      'Nested/vol/単ページ/4.jpg',
      await sharp(nestedPages[0]).tint({ r: 255, g: 90, b: 90 }).jpeg().toBuffer(),
    );
    const [half1, half2] = await pages(540, 2);
    put(
      'Nested/vol/6.jpg',
      await sharp({ create: { width: 1200, height: 840, channels: 3, background: '#fff' } })
        .composite([
          { input: half1, left: 0, top: 0 },
          { input: half2, left: 600, top: 0 },
        ])
        .jpeg()
        .toBuffer(),
    );
    put('Nested/vol/単ページ/1.jpg', half1);
    put('Nested/vol/単ページ/2.jpg', half2);
    put('Nested/vol/単ページ/3.jpg', await picture(560, 600, 80));
    // A mokuro volume.
    mokuroPages.push(...(await pages(600, 6)));
    mokuroPages.forEach((p, i) => put(`日本史/上巻/${String(i + 1).padStart(3, '0')}.jpg`, p));
    put('日本史/上巻.mokuro', '{"version":"0.2.1","pages":[]}');
    // A CBZ, and a zip of two volume folders (no EPUB: the archives phase leaves it).
    put(
      'Discord/その男 1.cbz',
      makeZip((await pages(700, 6)).map((data, i) => ({ name: `${i}.jpg`, data }))),
    );
    const a1 = await pages(800, 5);
    const a2 = await pages(900, 5);
    put(
      'Angel Beats vol 01-02.zip',
      makeZip([
        ...a1.map((data, i) => ({ name: `vol 01/${i}.jpg`, data })),
        ...a2.map((data, i) => ({ name: `vol 02/${i}.jpg`, data })),
      ]),
    );
    // An unpacked EPUB in a folder named .zip; a Kindle file (an EPUB's bytes here).
    put(
      'あたしの！ 1.zip/OPS/standard.opf',
      `<?xml version="1.0"?><package xmlns="http://www.idpf.org/2007/opf" version="3.0" unique-identifier="u"><metadata xmlns:dc="http://purl.org/dc/elements/1.1/"><dc:title>あたしの！ 1</dc:title><dc:language>ja</dc:language><dc:identifier id="u">x</dc:identifier></metadata><manifest><item id="c" href="c.xhtml" media-type="application/xhtml+xml"/><item id="d" href="d.xhtml" media-type="application/xhtml+xml"/></manifest><spine><itemref idref="c"/><itemref idref="d"/></spine></package>`,
    );
    put(
      'あたしの！ 1.zip/OPS/d.xhtml',
      `<?xml version="1.0" encoding="utf-8"?><html xmlns="http://www.w3.org/1999/xhtml"><head><title>d</title></head><body><p>${'二章の文章もあります。'.repeat(300)}</p></body></html>`,
    );
    put(
      'あたしの！ 1.zip/OPS/c.xhtml',
      `<?xml version="1.0" encoding="utf-8"?><html xmlns="http://www.w3.org/1999/xhtml"><head><title>c</title></head><body><p>${'あたしの本の文章です。'.repeat(400)}</p></body></html>`,
    );
    put(
      '三ツ星カラーズ_1.azw3',
      makeTextEpub({ title: '三ツ星カラーズ 1', chapters: chaptersOf(21) }),
    );
    put('scan.pdf', '%PDF-1.4');
  });

  afterAll(async () => {
    await env?.close();
    fs.rmSync(sources, { recursive: true, force: true });
  });

  it('Preview: plans, converts, checks and compares every picture book; adds nothing', async () => {
    // The last fetcher to report is an older one (fetch2, 1.4.0): AniList is still asked.
    env.cleanupDb
      .prepare(
        `INSERT OR REPLACE INTO fetcher_status (id, fetcher_id, last_seen_at, version, updated_at)
         VALUES (1, 'ttsu-cleanup-fetch2', 1, '1.4.0', 1)`,
      )
      .run();
    env.service.arrivals.setMode('analyse');
    env.service.arrivals.requestRun();
    await steps();
    const u = units();
    if (process.env.MC_DEBUG)
      console.log(
        JSON.stringify(u.map((x) => [x.rel_path, x.entry_prefix, x.state, x.outcome, x.detail])),
        env.service.arrivals.currentRun()?.p.phase,
        env.service.arrivals.currentRun()?.p.waiting,
        env.logs.slice(-8),
      );
    const by = (rel: string, prefix = '') =>
      u.find((x) => x.rel_path === rel && x.entry_prefix === prefix);
    expect(by('Yotsuba/[あずまきよひこ] よつばと 第13巻')).toMatchObject({
      kind: 'folder',
      state: 'converted',
      outcome: 'duplicate',
    });
    expect(by('Yotsuba/[あずまきよひこ] よつばと 第14巻')).toMatchObject({
      state: 'converted',
      outcome: 'new',
      // Identified by the library's series (a manga tagged マンガ): its name and people.
      title: 'よつばと! 14',
    });
    // The volume with extras: the spread's single pages already there, the bonus page added.
    expect(by('Nested/vol')).toMatchObject({ state: 'converted', pages: 8 });
    expect(u.some((x) => x.rel_path.startsWith('Nested/vol/'))).toBe(false);
    const nestedUnit = env.cleanupDb
      .prepare(`SELECT file_id, meta_json FROM calibre_arrival_units WHERE rel_path = 'Nested/vol'`)
      .get() as { file_id: number; meta_json: string };
    const nm = JSON.parse(nestedUnit.meta_json) as {
      extrasKept: string[];
      extrasSame: { rel: string; half: string }[];
    };
    expect(nm.extrasKept).toEqual(['Nested/vol/単ページ/3.jpg']);
    expect(
      (nm as unknown as { extrasSwap: { rel: string; page: string }[] }).extrasSwap.map((x) => [
        x.rel,
        x.page,
      ]),
    ).toEqual([['Nested/vol/単ページ/4.jpg', 'Nested/vol/0.jpg']]);
    // The book's source: the colour page first, in the black-and-white page's place.
    const bookSrc = env.service.arrivals.conversions.sourceOf(
      env.service.arrivals.conversions.unitOfFile(nestedUnit.file_id)!,
    );
    const bsink = new PassThrough();
    const bchunks: Buffer[] = [];
    bsink.on('data', (c: Buffer) => bchunks.push(c));
    await bookSrc.write(bsink);
    const bookEntries = await zipEntries(Buffer.concat(bchunks));
    expect(bookEntries.map((e) => e.name)).toEqual([
      '0001-4.jpg',
      '0002-1.jpg',
      '0003-2.jpg',
      '0004-3.jpg',
      '0005-4.jpg',
      '0006-5.jpg',
      '0007-6.jpg',
      '0008-3.jpg',
    ]);
    expect(nm.extrasSame.map((x) => [x.rel, x.half])).toEqual([
      ['Nested/vol/単ページ/1.jpg', 'left'],
      ['Nested/vol/単ページ/2.jpg', 'right'],
    ]);
    // The original kept beside the EPUB has every picture, extras too.
    const original = env.service.arrivals.conversions.formatSource(nestedUnit.file_id, 1);
    const sink = new PassThrough();
    const chunks: Buffer[] = [];
    sink.on('data', (c: Buffer) => chunks.push(c));
    await original.write(sink);
    const kept = await zipEntries(Buffer.concat(chunks));
    expect(kept.length).toBe(11);
    expect(Buffer.concat(chunks).length).toBe(original.size);
    // Identified by BOOK☆WALKER: a record of that title and volume whose cover is its first page.
    expect(by('日本史/上巻')).toMatchObject({
      kind: 'mokuro',
      outcome: 'new',
      title: 'たぶん世界一わかりやすい日本史 上',
    });
    expect(by('Discord/その男 1.cbz')).toMatchObject({ kind: 'archive', outcome: 'new' });
    expect(by('Angel Beats vol 01-02.zip')).toMatchObject({
      kind: 'archive',
      state: 'converted',
      outcome: null,
    });
    expect(by('Angel Beats vol 01-02.zip', 'vol 01')).toMatchObject({
      kind: 'archive_part',
      outcome: 'new',
    });
    expect(by('Angel Beats vol 01-02.zip', 'vol 02')).toMatchObject({
      kind: 'archive_part',
      outcome: 'new',
    });
    expect(by('あたしの！ 1.zip')).toMatchObject({ kind: 'epub_folder', outcome: 'new' });
    expect(by('三ツ星カラーズ_1.azw3')).toMatchObject({ kind: 'kindle', outcome: 'new' });
    // Nothing was added; the PDF stays not imported; the CBZ and the zip are not.
    expect(
      env.cleanupDb.prepare(`SELECT COUNT(*) AS n FROM calibre_arrival_batches`).get(),
    ).toEqual({ n: 0 });
    const notImported = (
      env.cleanupDb
        .prepare(
          `SELECT rel_path FROM calibre_arrival_files WHERE outcome = 'not_imported' AND gone_at IS NULL`,
        )
        .all() as { rel_path: string }[]
    ).map((r) => r.rel_path);
    expect(notImported).toEqual(['scan.pdf']);
    const review = env.cleanupDb
      .prepare(`SELECT kind, unit_id FROM calibre_arrival_reviews WHERE kind = 'convert'`)
      .all();
    // No volume with extras is held any more (decided 2026-11-30: page by page).
    expect(review).toHaveLength(0);
    // The books no store record names wait for you (never added by themselves).
    const identify = env.cleanupDb
      .prepare(`SELECT COUNT(*) AS n FROM calibre_arrival_reviews WHERE kind = 'identify'`)
      .get() as { n: number };
    if (process.env.MC_DEBUG)
      console.log(
        JSON.stringify(
          env.cleanupDb
            .prepare(
              `SELECT u.rel_path, f.outcome, json_extract(f.facts_json, '$.held') AS held, json_extract(f.facts_json, '$.idKeys') AS k, json_extract(u.identify_json, '$.held') AS why FROM calibre_arrival_units u JOIN calibre_arrival_files f ON f.id = u.file_id WHERE u.rel_path LIKE 'Yotsuba%'`,
            )
            .all(),
        ),
      );
    // + the volume with extras (its names give no store record).
    expect(identify.n).toBe(9);
    // An English name asks AniList for the Japanese title, whatever fetcher reported last (the
    // queue gives the request only to 1.7.0; stop 2: one row, fetch2's 1.4.0, had stopped it).
    const anilist = env.cleanupDb
      .prepare(`SELECT key FROM fetch_requests WHERE site = 'anilist'`)
      .all() as { key: string }[];
    expect(anilist.map((r) => r.key).some((k) => /angel ?beats/i.test(k))).toBe(true);
    const why = (
      env.cleanupDb
        .prepare(`SELECT detail_json FROM calibre_arrival_reviews WHERE kind = 'identify'`)
        .all() as { detail_json: string }[]
    ).map((r) => (JSON.parse(r.detail_json) as { why: string }).why);
    expect(why.filter((w) => /same volume/.test(w))).toHaveLength(2);
    // Both books of the pair say why in the Picture books list.
    const twinUnits = env.cleanupDb
      .prepare(
        `SELECT json_extract(identify_json, '$.held') AS held FROM calibre_arrival_units WHERE rel_path LIKE '%第15巻%'`,
      )
      .all() as { held: string | null }[];
    expect(twinUnits.map((u) => /same volume/.test(u.held ?? ''))).toEqual([true, true]);
    expect(
      why.filter((w) => /library has this volume already \(よつばと! 13/.test(w)),
    ).toHaveLength(1);
    const status = await request(env.app)
      .get('/api/v1/cleanup/arrivals')
      .set(auth(env.userToken()));
    // The folder's line counts only what On would add: no held or unidentified picture book.
    expect(status.body.pairs[0].wouldAdd).toBe(status.body.pairs[0].pictures.wouldAdd);
    expect(status.body.pairs[0].pictures).toMatchObject({
      held: 0,
      wouldAdd: 2,
      notIdentified: 9,
      copies: 1,
    });
    const list = await request(env.app)
      .get('/api/v1/cleanup/arrivals/lists/pictures?limit=50')
      .set(auth(env.userToken()));
    expect(list.body.total).toBe(u.length);
    // /torrents unchanged: nothing written under the source folder.
    expect(fs.readdirSync(src).sort()).toEqual(
      [
        'Angel Beats vol 01-02.zip',
        'Discord',
        'Nested',
        'Yotsuba',
        'scan.pdf',
        'あたしの！ 1.zip',
        '三ツ星カラーズ_1.azw3',
        '日本史',
      ].sort(),
    );
  }, 300_000);

  it('a book decided "not identified" by earlier rules (IDENTIFY_VERSION) is looked at again once; a decided review stays', async () => {
    for (let i = 0; i < 100 && env.service.arrivals.currentRun(); i++) await steps(50);
    expect(env.service.arrivals.currentRun()).toBeNull();
    const held = env.cleanupDb
      .prepare(
        `SELECT r.id, r.unit_id, json_extract(r.detail_json, '$.why') AS why FROM calibre_arrival_reviews r
         WHERE r.kind = 'identify' AND r.decision IS NULL ORDER BY r.unit_id`,
      )
      .all() as { id: number; unit_id: number; why: string }[];
    expect(held.length).toBe(9);
    // Two books as decided before the fix (no version); one of them decided by you.
    const [mine, old] = held.filter((h) => !/same volume|already/.test(h.why));
    for (const h of [mine, old])
      env.cleanupDb
        .prepare(
          `UPDATE calibre_arrival_units SET identify_json = json_remove(identify_json, '$.v') WHERE id = ?`,
        )
        .run(h.unit_id);
    env.cleanupDb
      .prepare(`UPDATE calibre_arrival_reviews SET decision = 'leave', decided_at = 1 WHERE id = ?`)
      .run(mine.id);
    env.service.arrivals.requestRun();
    await steps();
    for (let i = 0; i < 100 && env.service.arrivals.currentRun(); i++) await steps(50);
    const v = (unit: number) =>
      (
        env.cleanupDb
          .prepare(
            `SELECT json_extract(identify_json, '$.v') AS v FROM calibre_arrival_units WHERE id = ?`,
          )
          .get(unit) as { v: number | null }
      ).v;
    // Looked at again: decided anew under the current version, its review made again (same reason here).
    expect(v(old.unit_id)).toBe(IDENTIFY_VERSION);
    const again = env.cleanupDb
      .prepare(`SELECT id, decision FROM calibre_arrival_reviews WHERE review_key = ?`)
      .get(`identify:${old.unit_id}`) as { id: number; decision: string | null };
    expect(again.id).not.toBe(old.id);
    expect(again.decision).toBeNull();
    // Yours stays as you decided it.
    expect(v(mine.unit_id)).toBeNull();
    expect(
      env.cleanupDb
        .prepare(`SELECT id, decision FROM calibre_arrival_reviews WHERE id = ?`)
        .get(mine.id),
    ).toEqual({ id: mine.id, decision: 'leave' });
  }, 300_000);

  it('a choice not applied yet is listed and can be taken back; taking back an "add" holds the book again', async () => {
    for (let i = 0; i < 100 && env.service.arrivals.currentRun(); i++) await steps(50);
    const item = env.cleanupDb
      .prepare(
        `SELECT r.id, u.file_id FROM calibre_arrival_reviews r JOIN calibre_arrival_units u ON u.id = r.unit_id
         WHERE r.kind = 'identify' AND r.decision IS NULL ORDER BY r.id LIMIT 1`,
      )
      .get() as { id: number; file_id: number };
    const held = () =>
      (
        env.cleanupDb
          .prepare(
            `SELECT json_extract(facts_json, '$.held') AS h FROM calibre_arrival_files WHERE id = ?`,
          )
          .get(item.file_id) as { h: string | null }
      ).h;
    const list = async (name: string) =>
      (
        await request(env.app)
          .get(`/api/v1/cleanup/arrivals/lists/${name}?limit=200`)
          .set(auth(env.userToken()))
      ).body as { items: { id: number; decision?: string }[] };
    await request(env.app)
      .post(`/api/v1/cleanup/arrivals/reviews/${item.id}`)
      .set(auth(env.userToken()))
      .send({ decision: 'add' })
      .expect(200);
    expect(held()).toBeNull();
    expect((await list('chosen')).items.find((x) => x.id === item.id)?.decision).toBe('add');
    expect((await list('reviews')).items.some((x) => x.id === item.id)).toBe(false);
    await request(env.app)
      .post(`/api/v1/cleanup/arrivals/reviews/${item.id}`)
      .set(auth(env.userToken()))
      .send({ decision: 'clear' })
      .expect(200);
    // Held again (before: no hold, so the next On run would have added it), back on the list.
    expect(held()).toBe('identify');
    expect((await list('chosen')).items.some((x) => x.id === item.id)).toBe(false);
    expect((await list('reviews')).items.some((x) => x.id === item.id)).toBe(true);
  }, 300_000);

  it('plans A, C, E: a later run’s copy meets the waiting books; two layouts both stay; a better copy isn’t held', async () => {
    for (let i = 0; i < 100 && env.service.arrivals.currentRun(); i++) await steps(50);
    const fileOf = (rel: string, prefix = '') =>
      env.cleanupDb
        .prepare(
          `SELECT f.id, f.outcome, f.detail, f.facts_json FROM calibre_arrival_units u
             JOIN calibre_arrival_files f ON f.unit_id = u.id
           WHERE u.rel_path = ? AND u.entry_prefix = ? AND u.gone_at IS NULL ORDER BY f.id DESC LIMIT 1`,
        )
        .get(rel, prefix) as {
        id: number;
        outcome: string;
        detail: string | null;
        facts_json: string;
      };
    const folder = fileOf('Yotsuba/[あずまきよひこ] よつばと 第15巻 [単ページ]');
    expect(folder.outcome).toBe('new');
    // Its own zip, the same pages smaller (not the same bytes), found by a later run.
    const smaller = await pages(1000, 12, 500, 70);
    // Plan C: volume 16 as single pages, and with its last two pages joined into one spread.
    const v16 = await pages(1300, 12);
    const put16 = (dir: string, files: Buffer[]) => {
      fs.mkdirSync(path.join(src, dir), { recursive: true });
      files.forEach((p, i) =>
        fs.writeFileSync(path.join(src, `${dir}/${String(i + 1).padStart(3, '0')}.jpg`), p),
      );
    };
    const spread = await sharp({
      create: { width: 1200, height: 840, channels: 3, background: '#fff' },
    })
      .composite([
        { input: await sharp(v16[10]).resize(600, 840).toBuffer(), left: 0, top: 0 },
        { input: await sharp(v16[11]).resize(600, 840).toBuffer(), left: 600, top: 0 },
      ])
      .jpeg()
      .toBuffer();
    put16('Yotsuba/[あずまきよひこ] よつばと 第16巻 [単ページ]', v16);
    put16('Yotsuba/[あずまきよひこ] よつばと 第16巻 [単ページ+見開き結合]', [
      ...v16.slice(0, 10),
      spread,
    ]);
    // Plan E: a sharper copy of the library's volume 13 (its pages, larger): a better copy by its
    // pages, so the library's hold doesn't hold it.
    const sharper = await pages(300, 12, 900, 92);
    fs.mkdirSync(path.join(src, 'Yotsuba/[あずまきよひこ] よつばと 第13巻 [単ページ]'), {
      recursive: true,
    });
    sharper.forEach((p, i) =>
      fs.writeFileSync(
        path.join(
          src,
          `Yotsuba/[あずまきよひこ] よつばと 第13巻 [単ページ]/${String(i + 1).padStart(3, '0')}.jpg`,
        ),
        p,
      ),
    );
    fs.writeFileSync(
      path.join(src, 'Yotsuba/[あずまきよひこ] よつばと 第15巻 [単ページ].zip'),
      makeZip(smaller.map((data, i) => ({ name: `${String(i + 1).padStart(3, '0')}.jpg`, data }))),
    );
    // A run may already be going (the folder's state); the zip is then taken by the next one.
    for (let i = 0; i < 100 && env.service.arrivals.currentRun(); i++) await steps(50);
    try {
      env.service.arrivals.requestRun();
    } catch {
      // one is starting: its steps below take the zip
    }
    await steps();
    for (let i = 0; i < 100 && env.service.arrivals.currentRun(); i++) await steps(50);
    const zip = fileOf('Yotsuba/[あずまきよひこ] よつばと 第15巻 [単ページ].zip');
    // A copy of the folder, which stays new (its pages are as sharp or sharper).
    expect(zip.outcome).toBe('duplicate');
    expect(zip.detail).toContain(String(folder.id));
    const again = fileOf('Yotsuba/[あずまきよひこ] よつばと 第15巻 [単ページ]');
    expect(again.outcome).toBe('new');
    expect(JSON.parse(again.facts_json).picturesV).toBe(ARRIVAL_PICTURES_VERSION);
    // Held for you no more: a copy is never added, so there is nothing to look at.
    const zipUnit = env.cleanupDb
      .prepare(`SELECT unit_id FROM calibre_arrival_files WHERE id = ?`)
      .get(zip.id) as { unit_id: number };
    const review = env.cleanupDb
      .prepare(`SELECT decision FROM calibre_arrival_reviews WHERE review_key = ?`)
      .get(`identify:${zipUnit.unit_id}`);
    expect(review).toBeUndefined();
    const better = fileOf('Yotsuba/[あずまきよひこ] よつばと 第13巻 [単ページ]');
    expect(better.outcome).toBe('better');
    expect(JSON.parse(better.facts_json).held).toBeUndefined();
    // Both layouts of volume 16 stay, neither held as "the same volume".
    for (const dir of ['[単ページ]', '[単ページ+見開き結合]']) {
      const f = fileOf(`Yotsuba/[あずまきよひこ] よつばと 第16巻 ${dir}`);
      expect(f.outcome).toBe('new');
      const fx = JSON.parse(f.facts_json) as { held?: string; verdicts: { rule: string }[] };
      expect(fx.verdicts.map((v) => v.rule)).toContain('pictures:layout');
      expect(fx.held).toBeUndefined();
    }
    // Out of the way of the next tests (gone from the sources: never added).
    for (const dir of ['第13巻 [単ページ]', '第16巻 [単ページ]', '第16巻 [単ページ+見開き結合]'])
      fs.rmSync(path.join(src, `Yotsuba/[あずまきよひこ] よつばと ${dir}`), {
        recursive: true,
        force: true,
      });
  }, 300_000);

  it('On with the folder’s conversion switched off adds no converted book; the folder line promises none', async () => {
    for (let i = 0; i < 100 && env.service.arrivals.currentRun(); i++) await steps(50);
    const setConvert = (on: boolean) =>
      updateSettings(env.cleanupDb, {
        arrivals: {
          ...getSettings(env.cleanupDb).arrivals,
          pairs: [{ id: 'mg', source: 'manga', libraryId: env.libraryId(), convert: on }],
        },
      });
    setConvert(false);
    const status = await request(env.app)
      .get('/api/v1/cleanup/arrivals')
      .set(auth(env.userToken()));
    expect(status.body.pairs[0].wouldAdd).toBe(0);
    env.service.arrivals.setMode('on');
    env.service.arrivals.requestRun();
    await steps();
    for (let i = 0; i < 100 && env.service.arrivals.currentRun(); i++) await steps(50);
    const added = env.cleanupDb
      .prepare(
        `SELECT COUNT(*) AS n FROM calibre_arrival_batch_items i JOIN calibre_arrival_files f ON f.id = i.file_id
         WHERE f.unit_id IS NOT NULL`,
      )
      .get() as { n: number };
    expect(added.n).toBe(0);
    // Your choices made before this On run were acted on by it: no longer "not applied yet"
    // (run 34, 2026-12-01: nothing ever set applied_at, so the list kept every choice).
    const onRun = env.cleanupDb
      .prepare(`SELECT started_at FROM calibre_arrival_runs ORDER BY id DESC LIMIT 1`)
      .get() as { started_at: number };
    const chosenBefore = env.cleanupDb
      .prepare(
        `SELECT COUNT(*) AS n, SUM(applied_at IS NULL) AS open FROM calibre_arrival_reviews
         WHERE decision IS NOT NULL AND decided_at < ?`,
      )
      .get(onRun.started_at) as { n: number; open: number };
    expect(chosenBefore.n).toBeGreaterThan(0);
    expect(chosenBefore.open).toBe(0);
    const chosen = await request(env.app)
      .get('/api/v1/cleanup/arrivals/lists/chosen?limit=200')
      .set(auth(env.userToken()));
    expect(chosen.body.total ?? chosen.body.items.length).toBe(0);
    setConvert(true);
    env.service.arrivals.setMode('analyse');
  }, 300_000);

  it('On: the new books are added with their names, each with its original as another format', async () => {
    // The folder's first run (the Preview) is done: an On run adds.
    for (let i = 0; i < 100 && env.service.arrivals.currentRun(); i++) await steps(50);
    expect(env.service.arrivals.currentRun()).toBeNull();
    env.service.arrivals.setMode('on');
    env.service.arrivals.requestRun();
    await steps();
    const claim = await request(env.app)
      .post('/api/v1/cleanup-apply/arrivals/claim')
      .set(auth(apply))
      .send({});
    const batch = claim.body.batch as {
      id: number;
      items: {
        itemId: number;
        title: string;
        addTitle: string | null;
        formats?: { n: number; name: string; size: number; sha256: string | null }[];
        meta?: {
          series?: string;
          seriesIndex?: number;
          languages?: string;
          authors?: string[];
        } | null;
      }[];
    };
    expect(batch).toBeTruthy();
    expect(batch.items.map((i) => i.title).sort()).toEqual(
      ['たぶん世界一わかりやすい日本史 上', 'よつばと! 14'].sort(),
    );
    const yotsuba = batch.items.find((i) => i.title === 'よつばと! 14')!;
    expect(yotsuba.addTitle).toBe('よつばと! 14');
    expect(yotsuba.meta).toMatchObject({
      series: 'よつばと!',
      seriesIndex: 14,
      languages: 'jpn',
      authors: ['あずまきよひこ'],
    });
    expect(yotsuba.formats?.map((f) => f.name)).toEqual(['book.cbz']);
    const mok = batch.items.find((i) => i.title === 'たぶん世界一わかりやすい日本史 上')!;
    expect(mok.meta).toMatchObject({
      authors: ['山﨑圭一'],
      identifiers: { bookwalker: MOKURO_RECORD },
    });
    expect(mok.formats?.map((f) => f.name)).toEqual(['book.cbz', 'book.mokuro']);
    // The CBZ handed to the add is the very file that was converted (same SHA-256).
    const got = await request(env.app)
      .get(`/api/v1/cleanup-apply/arrivals/items/${yotsuba.itemId}/formats/1`)
      .set(auth(apply))
      .buffer(true)
      .parse((res, cb) => {
        const parts: Buffer[] = [];
        res.on('data', (c: Buffer) => parts.push(c));
        res.on('end', () => cb(null, Buffer.concat(parts)));
      });
    expect(got.status).toBe(200);
    expect(sha(got.body as Buffer)).toBe(yotsuba.formats![0].sha256);
    const mokuro = await request(env.app)
      .get(`/api/v1/cleanup-apply/arrivals/items/${mok.itemId}/formats/2`)
      .set(auth(apply));
    expect(mokuro.status).toBe(200);
    // A volume of the split archive (not identified: it waits) keeps the CBZ the sidecar made of
    // its folder, for when you add it.
    const part = env.cleanupDb
      .prepare(
        `SELECT file_id FROM calibre_arrival_units WHERE kind = 'archive_part' AND entry_prefix = 'vol 01'`,
      )
      .get() as { file_id: number };
    expect(env.service.arrivals.conversions.extraFormats(part.file_id).map((f) => f.name)).toEqual([
      'book.cbz',
    ]);
  }, 300_000);

  it('a converted book in Calibre: its placeholder metadata is never read, and what it caused is withdrawn once (stop 3)', async () => {
    const lib = env.libraryId();
    // The claimed batch's books, added (the sidecar's report, as live).
    const items = env.cleanupDb
      .prepare(
        `SELECT i.id, f.unit_id FROM calibre_arrival_batch_items i JOIN calibre_arrival_files f ON f.id = i.file_id
         WHERE f.unit_id IS NOT NULL`,
      )
      .all() as { id: number; unit_id: number }[];
    expect(items.length).toBeGreaterThan(0);
    for (const it of items)
      env.cleanupDb
        .prepare(
          `UPDATE calibre_arrival_batch_items SET state = 'added', calibre_uuid = ?, updated_at = ? WHERE id = ?`,
        )
        .run(`conv-${it.id}`, Date.now(), it.id);
    const conv = `conv-${items[0].id}`;
    // Stage 2's evidence of the converted EPUB: calibre's placeholder; another book's as read.
    const ev = (): FileEvidence => ({
      v: EVIDENCE_VERSION,
      path: 'x/in.epub',
      size: 1,
      mtimeMs: 1,
      file: {
        title: 'in',
        creators: [{ name: 'Unknown', role: null, fileAs: null }] as never,
        publishers: ['p'],
        languages: ['ja'],
        identifiers: ['x'],
        asin: null,
        cover: null,
      },
      error: null,
      cover: null,
      readAt: 1,
    });
    // The set of converted books is looked at again at most every few seconds.
    await new Promise((r) => setTimeout(r, CONVERTED_CHECK_MS + 100));
    saveEvidence(env.cleanupDb, lib, conv, ev());
    saveEvidence(env.cleanupDb, lib, 'other-book', ev());
    const got = loadEvidence(env.cleanupDb, lib, conv)!.file!;
    expect(got).toMatchObject({ title: null, creators: [], publishers: [], languages: ['ja'] });
    expect(loadEvidence(env.cleanupDb, lib, 'other-book')!.file!.title).toBe('in');
    // The proposals the placeholder caused, and three that stay: an auto one from the file's
    // pages, one you decided, and another book's.
    const add = env.cleanupDb.prepare(
      `INSERT INTO proposed_changes (stage, library_id, calibre_id, calibre_uuid, field, old_json, new_json,
         source, evidence_json, class, review_reason, state, analysis_id, decided_by, created_at, updated_at)
       VALUES (?, ?, 1, ?, ?, NULL, ?, ?, '{}', ?, NULL, 'proposed', 'arrivals:9', ?, 1, 1)`,
    );
    const junk = [
      add.run(2, lib, conv, 'title', '"in"', 'file-unconfirmed', 'review', null).lastInsertRowid,
      add.run(4, lib, conv, 'title', '"In These Words"', 'ai:secondary_guess', 'review', null)
        .lastInsertRowid,
      add.run(4, lib, conv, 'authors', '["Guilt|Pleasure"]', 'ai:secondary_guess', 'review', null)
        .lastInsertRowid,
      add.run(4, lib, conv, 'series', '{"name":null}', 'ai:secondary_guess', 'review', null)
        .lastInsertRowid,
      add.run(4, lib, conv, 'authors', '["Unknown"]', 'ai:rules_guess', 'review', null)
        .lastInsertRowid,
    ];
    const kept = [
      add.run(4, lib, conv, 'kind', '"manga"', 'file', 'auto', null).lastInsertRowid,
      // What both models agree on (live: the joins of とらドラ! and とらドラ！), and an author
      // sort read from the identified people.
      add.run(
        4,
        lib,
        conv,
        'series',
        '{"name":"とらドラ!","index":5}',
        'ai:both_models',
        'review',
        null,
      ).lastInsertRowid,
      add.run(4, lib, conv, 'author_sort', '"タニガワ, ナガル"', 'generated', 'review', null)
        .lastInsertRowid,
      add.run(2, lib, conv, 'title', '"in"', 'file-unconfirmed', 'review', 'you').lastInsertRowid,
      add.run(2, lib, 'other-book', 'title', '"in"', 'file-unconfirmed', 'review', null)
        .lastInsertRowid,
    ];
    const arrivals = env.service.arrivals as unknown as {
      withdrawPlaceholderProposals(keys: string[], lib: string): void;
    };
    arrivals.withdrawPlaceholderProposals(['mg|manga'], lib);
    const left = (ids: (number | bigint)[]) =>
      ids.filter((id) =>
        env.cleanupDb.prepare('SELECT 1 FROM proposed_changes WHERE id = ?').get(id),
      ).length;
    expect(left(junk)).toBe(0);
    expect(left(kept)).toBe(kept.length);
    // Once: a proposal made later (from clean evidence) is never withdrawn by it.
    const later = add.run(
      4,
      lib,
      conv,
      'title',
      '"よつばと! 14"',
      'ai:secondary_guess',
      'review',
      null,
    ).lastInsertRowid;
    arrivals.withdrawPlaceholderProposals(['mg|manga'], lib);
    expect(left([later])).toBe(1);
  });

  it('a converted book in Calibre gets Calibre’s metadata in its EPUB, once (sidecar 1.9.1)', async () => {
    const items = env.cleanupDb
      .prepare(
        `SELECT i.id, i.batch_id, f.unit_id FROM calibre_arrival_batch_items i JOIN calibre_arrival_files f ON f.id = i.file_id
         WHERE f.unit_id IS NOT NULL AND i.state = 'added' ORDER BY i.id`,
      )
      .all() as { id: number; batch_id: number; unit_id: number }[];
    expect(items.length).toBe(2);
    items.forEach((it, n) =>
      env.cleanupDb
        .prepare('UPDATE calibre_arrival_batch_items SET calibre_id = ? WHERE id = ?')
        .run(500 + n, it.id),
    );
    // Never beside an add batch: the claimed one is open.
    const claim = () =>
      request(env.app).post('/api/v1/cleanup-apply/arrivals/embed/claim').set(auth(apply)).send({});
    expect((await claim()).body.embed).toBeNull();
    env.cleanupDb
      .prepare(`UPDATE calibre_arrival_batches SET state = 'done' WHERE id = ?`)
      .run(items[0].batch_id);
    const job = (await claim()).body.embed as {
      calibreLibrary: string | null;
      books: { unitId: number; calibreId: number; uuid: string }[];
    };
    expect(job.books.map((b) => [b.unitId, b.calibreId, b.uuid])).toEqual(
      items.map((it, n) => [it.unit_id, 500 + n, `conv-${it.id}`]),
    );
    const done = (results: unknown[]) =>
      request(env.app)
        .post('/api/v1/cleanup-apply/arrivals/embed/done')
        .set(auth(apply))
        .send({ results })
        .expect(200);
    // The first embedded; the second fails, and is given up after three tries.
    await done([
      { unitId: items[0].unit_id, outcome: 'embedded', detail: null },
      { unitId: items[1].unit_id, outcome: 'failed', detail: 'HTTP 500' },
    ]);
    expect(((await claim()).body.embed.books as { unitId: number }[]).map((b) => b.unitId)).toEqual(
      [items[1].unit_id],
    );
    for (let i = 0; i < 2; i++)
      await done([{ unitId: items[1].unit_id, outcome: 'failed', detail: 'HTTP 500' }]);
    expect((await claim()).body.embed).toBeNull();
    const st = (unit: number) =>
      JSON.parse(
        (
          env.cleanupDb
            .prepare('SELECT identify_json FROM calibre_arrival_units WHERE id = ?')
            .get(unit) as { identify_json: string }
        ).identify_json,
      ) as { embedded?: unknown; embedTries?: number };
    expect(st(items[0].unit_id).embedded).toBe(1);
    expect(st(items[1].unit_id)).toMatchObject({ embedded: 'failed', embedTries: 3 });
  });

  it('12b: a held book’s first and last pages are read once; the ISBN they print identifies it when openBD agrees', async () => {
    // Preview, so no run waits for the sidecar's adds (the On runs above are done with).
    env.service.arrivals.stopRun();
    env.service.arrivals.setMode('analyse');
    await steps();
    env.service.arrivals.stopRun();
    const heldUnits = () =>
      env.cleanupDb
        .prepare(
          `SELECT r.unit_id, u.kind, u.identify_json FROM calibre_arrival_reviews r JOIN calibre_arrival_units u ON u.id = r.unit_id
           WHERE r.kind = 'identify' AND r.decision IS NULL ORDER BY r.unit_id`,
        )
        .all() as { unit_id: number; kind: string; identify_json: string }[];
    // The PC's page reading, played: every request kept; read at once.
    const asked = new Map<string, { name: string; data: Buffer }[]>();
    const ISBN = '9784088742786';
    let target = -1;
    const fake = {
      requestPages: async (key: string, pages: { name: string; data: Buffer }[]) => {
        asked.set(key, pages);
        return asked.size;
      },
      pagesState: (key: string) =>
        asked.has(key)
          ? { state: 'read' as const, jobId: 1, dir: key }
          : { state: 'none' as const },
      store: {
        pagesResult: (key: string) => ({
          pages: [
            {
              img_path: '0001.jpg',
              blocks: [
                {
                  box: [0, 0, 1, 1],
                  lines:
                    key === `unit-${target}` ? [`ISBN978-4-08-874278-6 C9979`] : ['発行所 某社'],
                },
              ],
            },
          ],
        }),
      },
    };
    // The held folder the stores could not identify (an earlier test decided it: taken back).
    env.cleanupDb
      .prepare(
        `UPDATE calibre_arrival_reviews SET decision = NULL, decided_at = NULL WHERE kind = 'identify' AND decision IS NOT NULL`,
      )
      .run();
    const unidentified = () =>
      (
        env.cleanupDb
          .prepare(
            `SELECT u.id FROM calibre_arrival_units u JOIN calibre_arrival_files f ON f.unit_id = u.id
             WHERE json_extract(f.facts_json, '$.identified') = 'no' AND f.gone_at IS NULL AND u.kind IN ('folder', 'mokuro')
               AND json_extract(f.facts_json, '$.held') = 'identify'`,
          )
          .all() as { id: number }[]
      ).map((r) => r.id);
    const sent = unidentified().map((id) => ({ unit_id: id }));
    expect(sent.length).toBeGreaterThan(0);
    target = sent[0].unit_id;
    const names = JSON.parse(
      (
        env.cleanupDb
          .prepare('SELECT identify_json AS j FROM calibre_arrival_units WHERE id = ?')
          .get(target) as { j: string }
      ).j,
    ).names as { title: string; volume: number | null };
    openbdAnswer = JSON.stringify([
      {
        summary: {
          isbn: ISBN,
          title: names.volume !== null ? `${names.title} ${names.volume}` : names.title,
          volume: '',
          series: '',
          author: '作者,太郎',
        },
      },
    ]);
    fetcherVersion = '1.8.0';
    (env.service.arrivals as unknown as { deps: { ocrPages: () => typeof fake } }).deps.ocrPages =
      () => fake;
    try {
      // Run 1: the held books' pages are sent to be read (folders and mokuro volumes only).
      env.service.arrivals.requestRun();
      await steps();
      for (let i = 0; i < 100 && env.service.arrivals.currentRun(); i++) await steps(50);
      expect([...asked.keys()].sort()).toEqual(sent.map((h) => `unit-${h.unit_id}`).sort());
      for (const pages of asked.values()) {
        expect(pages.length).toBeGreaterThan(0);
        expect(pages.every((p) => /^\d{4}\.(jpg|png|webp)$/.test(p.name))).toBe(true);
      }
      // Run 2: their text is in: the one whose pages print its ISBN is identified, the rest wait
      // with what their pages showed.
      env.service.arrivals.requestRun();
      await steps();
      for (let i = 0; i < 100 && env.service.arrivals.currentRun(); i++) await steps(50);
      const st = JSON.parse(
        (
          env.cleanupDb
            .prepare('SELECT identify_json AS j FROM calibre_arrival_units WHERE id = ?')
            .get(target) as { j: string }
        ).j,
      );
      expect(st.identity?.how).toBe('pages');
      expect(st.identity?.identifiers).toEqual({ isbn: ISBN });
      expect(st.identity?.authors).toEqual(['作者太郎']);
      expect(
        env.cleanupDb
          .prepare(
            'SELECT 1 FROM calibre_arrival_reviews WHERE review_key = ? AND decision IS NULL',
          )
          .get(`identify:${target}`),
      ).toBeUndefined();
      expect(unidentified()).not.toContain(target);
      const still = heldUnits().filter((h) => sent.some((x) => x.unit_id === h.unit_id));
      expect(still.length).toBe(sent.length - 1);
      for (const h of still)
        expect(JSON.parse(h.identify_json).held).toMatch(/\(its pages print no ISBN\)$/);
      // Asked once: a third run sends no page again.
      const n = asked.size;
      env.service.arrivals.requestRun();
      await steps();
      for (let i = 0; i < 100 && env.service.arrivals.currentRun(); i++) await steps(50);
      expect(asked.size).toBe(n);
    } finally {
      (env.service.arrivals as unknown as { deps: { ocrPages?: unknown } }).deps.ocrPages =
        undefined;
      fetcherVersion = '1.7.0';
      openbdAnswer = '[]';
    }
  }, 300_000);
});
