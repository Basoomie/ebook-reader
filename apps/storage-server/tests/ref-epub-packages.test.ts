/**
 * Stage 4's file reader (ref-epub.ts) on packages written another way (2026-12-02): tags with a
 * namespace prefix (「<opf:itemref>」: のうりん4, 異世界混浴物語) and attributes in single quotes
 * (「idref='p-001'」: ブッダ物語) read as having no pages, so 94 novels were decided "image-only".
 */
import fs from 'fs';
import os from 'os';
import path from 'path';
import { PassThrough } from 'stream';
import { describe, expect, it } from 'vitest';
import { writeStoredZip, type ZipEntry } from '../src/cleanup/arrivals/zip-write';
import { readRefEpub } from '../src/cleanup/stage4/ref-epub';

async function epub(dir: string, name: string, files: Record<string, string>): Promise<string> {
  const entries: ZipEntry[] = Object.entries(files).map(([n, t]) => {
    const data = Buffer.from(t, 'utf8');
    return { name: n, data, size: data.length };
  });
  const out = new PassThrough();
  const parts: Buffer[] = [];
  out.on('data', (c: Buffer) => parts.push(c));
  await writeStoredZip(entries, out);
  out.end();
  const f = path.join(dir, name);
  fs.writeFileSync(f, Buffer.concat(parts));
  return f;
}

const page = (text: string) =>
  `<?xml version="1.0"?><html xmlns="http://www.w3.org/1999/xhtml"><head><title>t</title></head><body><p>${text}</p></body></html>`;

describe('stage 4 reads the pages of every package form', () => {
  it('tags with a namespace prefix', async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ttsu-ref-'));
    try {
      const f = await epub(dir, 'a.epub', {
        mimetype: 'application/epub+zip',
        'META-INF/container.xml': `<container><rootfiles><rootfile full-path="content.opf"/></rootfiles></container>`,
        'content.opf': `<opf:package xmlns:opf="http://www.idpf.org/2007/opf"><opf:metadata><dc:title>本</dc:title></opf:metadata>
          <opf:manifest><opf:item id="c1" href="OEBPS/c1.xhtml" media-type="application/xhtml+xml" /></opf:manifest>
          <opf:spine><opf:itemref idref="c1" /></opf:spine></opf:package>`,
        'OEBPS/c1.xhtml': page('吾輩は猫である。名前はまだ無い。'),
      });
      const r = await readRefEpub(f);
      expect(r.chars).toBeGreaterThan(10);
      expect(r.front_text).toContain('吾輩は猫である');
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  it('attributes in single quotes', async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ttsu-ref-'));
    try {
      const f = await epub(dir, 'b.epub', {
        mimetype: 'application/epub+zip',
        'META-INF/container.xml': `<container><rootfiles><rootfile full-path='item/standard.opf'/></rootfiles></container>`,
        'item/standard.opf': `<package><metadata><dc:title>ブッダ物語</dc:title></metadata>
          <manifest><item media-type='application/xhtml+xml' id='p-001' href='xhtml/p-001.xhtml'/></manifest>
          <spine><itemref linear='yes' idref='p-001'/></spine></package>`,
        'item/xhtml/p-001.xhtml': page('出家'),
      });
      const r = await readRefEpub(f);
      expect(r.chars).toBe(2);
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });
});

describe('画像のみ never stays on a book whose file has text (stage 5 rules 4)', () => {
  it('takes it off even when stage 4 holds its other format for review', async () => {
    const { tagChange } = await import('../src/cleanup/stage5/decide');
    const ch = tagChange([], null, ['画像のみ', 'ファンタジー'], [], [], undefined, ['image-only']);
    expect(ch.remove).toEqual(['画像のみ']);
    expect(ch.add).toEqual([]);
    // Never added when ruled out, and a decided format replaces it as before.
    const ch2 = tagChange([], 'image-only', [], [], [], undefined, ['image-only']);
    expect(ch2.add).toEqual([]);
    const ch3 = tagChange([], 'light novel', ['画像のみ'], [], []);
    expect(ch3.remove).toEqual(['画像のみ']);
  });
});

describe('the re-read pass runs to its end (2026-12-02, live)', () => {
  it('a running pass is not done though it carries the version', async () => {
    const a = await import('../src/cleanup/stage4/analysis');
    const done = {
      phase: 'done',
      bookmeterEditions: { phase: 'done', cursor: '', changed: 0, reopened: 0 },
      repick: { phase: 'done', version: a.REPICK_VERSION },
      readingNotes: { phase: 'done', version: a.READINGS_VERSION, changed: 0, ambiguous: 0 },
      titleFit: { phase: 'done', version: a.TITLE_FIT_VERSION, books: 0 },
      reread: { phase: 'done', version: a.REREAD_VERSION, cursor: '', read: 0, changed: 0 },
      errorRead: { phase: 'done', version: a.ERROR_READ_VERSION },
      textPages: { phase: 'done', version: a.TEXT_PAGES_VERSION },
      ndlRoles: { phase: 'done', version: a.NDL_ROLES_VERSION, cursor: '', asked: 0 },
      convertedLookups: { phase: 'done', version: a.CONVERTED_LOOKUPS_VERSION, listed: 0 },
      movedBooks: { phase: 'done', version: a.MOVED_BOOKS_VERSION, taken: 0 },
    } as unknown as import('../src/cleanup/stage4/analysis').Stage4Progress;
    expect(a.oneTimePassesDone(done)).toBe(true);
    const running = {
      ...done,
      reread: { phase: 'running', version: a.REREAD_VERSION, cursor: 'x', read: 0, changed: 0 },
    } as typeof done;
    expect(a.oneTimePassesDone(running)).toBe(false);
  });
});

describe('画像のみ is never added to a book whose file has text (stage 5 rules 5)', () => {
  it('a format decided image-only keeps the book\u2019s own format tag', async () => {
    const { tagChange } = await import('../src/cleanup/stage5/decide');
    const ch = tagChange([], 'image-only', ['ノンフィクション'], [], [], undefined, ['image-only']);
    expect(ch.add).toEqual([]);
    expect(ch.remove).toEqual([]);
  });
});

describe('画像のみ stays on a book whose file is pictures only (stage 5 rules 6)', () => {
  it('a text format decided from a record neither replaces it nor is added', async () => {
    const { tagChange } = await import('../src/cleanup/stage5/decide');
    // 学戦都市アスタリスク (manga-library, 907 characters): the record says light novel.
    const ch = tagChange(
      ['comedy'],
      'light novel',
      ['画像のみ', '学園'],
      [],
      [],
      undefined,
      [],
      true,
    );
    expect(ch.remove).toEqual([]);
    expect(ch.add.includes('ライトノベル')).toBe(false);
    // Nonfiction likewise; a book without 画像のみ is decided as before.
    expect(tagChange([], 'nonfiction', ['画像のみ'], [], [], undefined, [], true)).toEqual({
      add: [],
      remove: [],
    });
    expect(tagChange([], 'nonfiction', ['社会'], [], [], undefined, [], true).add).toEqual([
      'ノンフィクション',
    ]);
  });
  it('a manga or image-only format still decides as before', async () => {
    const { tagChange } = await import('../src/cleanup/stage5/decide');
    const m = tagChange([], 'manga', ['画像のみ'], [], [], undefined, [], true);
    expect(m.add).toEqual(['マンガ']);
    expect(m.remove).toEqual(['画像のみ']);
    expect(tagChange([], 'image-only', ['マンガ'], [], [], undefined, [], true).add).toEqual([
      '画像のみ',
    ]);
  });
  it('without the picture-only fact a text format replaces it (a file with text)', async () => {
    const { tagChange } = await import('../src/cleanup/stage5/decide');
    expect(tagChange([], 'nonfiction', ['画像のみ'], [], []).remove).toEqual(['画像のみ']);
  });
});
