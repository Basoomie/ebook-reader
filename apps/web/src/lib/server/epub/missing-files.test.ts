/**
 * @license BSD-3-Clause
 * Copyright (c) 2026, ッツ Reader Authors
 * All rights reserved.
 */

import { describe, expect, it } from 'vitest';
import { BlobWriter, TextReader, Uint8ArrayReader, ZipWriter, configure } from '@zip.js/zip.js';
import {
  losesStoredParts,
  missingPageMark,
  type MissingEpubFile
} from '$lib/functions/file-loaders/epub/missing-files';
import extractEpub from '$lib/functions/file-loaders/epub/extract-epub';
import generateEpubStyleSheet from '$lib/functions/file-loaders/epub/generate-epub-style-sheet';
import { countEpub } from '$lib/functions/file-loaders/epub/count-epub';
import {
  bookScriptEpubBlob,
  bookTextEpubBlob,
  defaultEpubImportOptions,
  illustrationsEpubBlob
} from './count-epub-node';
import { bookWordsForServer } from './server-words';
import { countEpubForServer } from './server-counter';
import { renewNodeDom } from './node-dom';
import { solidPng } from '../../../../tests/fixtures/illustrated-epub';

configure({ useWebWorkers: false });

const TYPES: Record<string, string> = {
  xhtml: 'application/xhtml+xml',
  css: 'text/css',
  png: 'image/png',
  ttf: 'font/ttf',
  ncx: 'application/x-dtbncx+xml'
};

interface Shape {
  /** Listed name → the zip's name (default: the listed name); null = not in the file. */
  names?: Record<string, string | null>;
  spine?: string[];
}

/** Two chapters, a picture page, a stylesheet, a font and an NCX, as the library's books list them. */
async function epub({ names = {}, spine = ['one.xhtml', 'pic.xhtml', 'two.xhtml'] }: Shape = {}) {
  const page = (body: string) =>
    `<html xmlns="http://www.w3.org/1999/xhtml"><head><title>t</title></head><body>${body}</body></html>`;
  const files: Record<string, string | Uint8Array> = {
    'one.xhtml': page('<p>一章の文字です</p>'),
    'pic.xhtml': page('<p><img src="images/map.png" alt=""/></p>'),
    'two.xhtml': page('<p>二章はここから始まる</p>'),
    'style.css': 'p { margin: 0 }',
    'second.css': 'h1 { margin: 0 }',
    'images/map.png': solidPng(800, 1200, [40, 90, 40]),
    'font.ttf': 'font',
    'toc.ncx': `<ncx><navMap>
      <navPoint><navLabel><text>一章</text></navLabel><content src="one.xhtml"/></navPoint>
      <navPoint><navLabel><text>二章</text></navLabel><content src="two.xhtml"/></navPoint>
    </navMap></ncx>`
  };
  // A listed name may be the web-address form of the default one.
  const listed = Object.keys(files).map(
    (name) => Object.keys(names).find((n) => decodeURIComponent(n) === name) ?? name
  );
  const id = (name: string) => `i-${name.replace(/[^a-z0-9]/gi, '-')}`;
  const writer = new ZipWriter(new BlobWriter('application/epub+zip'));

  await writer.add(
    'META-INF/container.xml',
    new TextReader(
      '<container><rootfiles><rootfile full-path="OPS/book.opf"/></rootfiles></container>'
    )
  );
  await writer.add(
    'OPS/book.opf',
    new TextReader(`<package><metadata><dc:title>欠けた本</dc:title><dc:language>ja</dc:language></metadata>
<manifest>${listed.map((n) => `<item id="${id(decodeURIComponent(n))}" href="${n}" media-type="${TYPES[n.split('.').pop() as string]}"/>`).join('')}</manifest>
<spine>${spine.map((n) => `<itemref idref="${id(n)}"/>`).join('')}</spine></package>`)
  );
  for (const name of listed) {
    const inZip = name in names ? names[name] : name;
    const data = files[decodeURIComponent(name)];

    if (inZip === null) continue;
    await writer.add(
      `OPS/${inZip}`,
      typeof data === 'string' ? new TextReader(data) : new Uint8ArrayReader(data)
    );
  }

  return writer.close();
}

const open = async (book: Blob) =>
  countEpub(book, renewNodeDom(), defaultEpubImportOptions, { missingFiles: 'mark-pages' });

describe('a listed name in web-address form', () => {
  const names = { 'o%6Ee.xhtml': 'one.xhtml', 'images/m%61p.png': 'images/map.png' };

  it('finds the file: the same text and count as when the names are equal', async () => {
    const whole = await bookTextEpubBlob(await epub());
    const encoded = await bookTextEpubBlob(await epub({ names }));

    expect(whole.characters).toBe(17);
    expect(encoded.text).toBe(whole.text);
    expect(encoded.importCharacters).toBe(whole.importCharacters);
  });

  it('prefers a file that really has that name', async () => {
    const book = await epub({ names: { 'o%6Ee.xhtml': 'o%6Ee.xhtml' } });
    const { missing, entryNames } = await extractEpub(book);

    expect(missing).toEqual([]);
    expect(entryNames).toEqual({});
  });

  it("gives the server a picture's own name in the file", async () => {
    // The page names the picture as the list does.
    const { entryNames } = await extractEpub(await epub({ names }));

    expect(entryNames['images/m%61p.png']).toBe('OPS/images/map.png');
    expect((await illustrationsEpubBlob(await epub())).items.map((i) => i.entry)).toEqual([
      'OPS/images/map.png'
    ]);
  });

  it('takes a stray % in a name as it is', async () => {
    await expect(extractEpub(await epub({ names: { 'font.ttf': null } }))).rejects.toThrow(
      'item font.ttf not found'
    );
    const { missing } = await extractEpub(await strayPercent(), { missingFiles: 'skip-files' });

    expect(missing).toEqual([{ href: '100%.png', kind: 'picture' }]);
  });
});

async function strayPercent() {
  const writer = new ZipWriter(new BlobWriter('application/epub+zip'));

  await writer.add(
    'META-INF/container.xml',
    new TextReader('<container><rootfiles><rootfile full-path="book.opf"/></rootfiles></container>')
  );
  await writer.add(
    'book.opf',
    new TextReader(
      '<package><metadata/><manifest><item id="a" href="a.xhtml" media-type="application/xhtml+xml"/><item id="b" href="100%.png" media-type="image/png"/></manifest><spine><itemref idref="a"/></spine></package>'
    )
  );
  await writer.add('a.xhtml', new TextReader('<html><body><p>文字</p></body></html>'));

  return writer.close();
}

describe('a missing file that is no page', () => {
  const names = {
    'style.css': null,
    'images/map.png': null,
    'font.ttf': null,
    'toc.ncx': null
  };

  it('is skipped: every character is counted, the rest of the styles are kept', async () => {
    const book = await epub({ names });
    const { missing, result, contents } = await extractEpub(book, { missingFiles: 'skip-files' });

    expect(missing).toEqual([
      { href: 'style.css', kind: 'style' },
      { href: 'images/map.png', kind: 'picture' },
      { href: 'font.ttf', kind: 'other' },
      { href: 'toc.ncx', kind: 'other' }
    ]);
    expect(generateEpubStyleSheet(result, contents)).toBe('h1 { margin: 0 }');
    expect((await countEpubForServer(book)).characters).toBe(17);
    expect((await open(book)).characters).toBe(17);
  });

  it("still stops the cleanup's text readers", async () => {
    const book = await epub({ names: { 'images/map.png': null } });

    await expect(bookTextEpubBlob(book)).rejects.toThrow('item images/map.png not found');
    await expect(bookWordsForServer(book)).rejects.toThrow('item images/map.png not found');
  });
});

describe('a missing page', () => {
  const names = { 'one.xhtml': null };

  it('is never counted, narrated or compared by the server', async () => {
    const book = await epub({ names });

    await expect(countEpubForServer(book)).rejects.toThrow('item one.xhtml not found');
    await expect(bookScriptEpubBlob(book)).rejects.toThrow('item one.xhtml not found');
    await expect(bookTextEpubBlob(book)).rejects.toThrow('item one.xhtml not found');
    await expect(bookWordsForServer(book)).rejects.toThrow('item one.xhtml not found');
  });

  it('is a notice in its place in the reader, and the notice is not counted', async () => {
    const { elementHtml, characters, sections, words } = await countEpub(
      await epub({ names }),
      renewNodeDom(),
      defaultEpubImportOptions,
      { missingFiles: 'mark-pages' },
      { words: true }
    );

    expect(characters).toBe(10);
    expect(words).toBe(1);
    expect(elementHtml).toContain(missingPageMark('one.xhtml'));
    expect(elementHtml.indexOf('Missing page')).toBeLessThan(elementHtml.indexOf('二章は'));
    expect(sections.filter((s) => !s.parentChapter).map((s) => [s.label, s.characters])).toEqual([
      ['一章', 0],
      ['二章', 10]
    ]);
  });

  it('may be a picture the reading order names itself', async () => {
    const book = await epub({
      names: { 'images/map.png': null },
      spine: ['images/map.png', 'two.xhtml']
    });

    await expect(countEpubForServer(book)).rejects.toThrow('item images/map.png not found');
    expect((await open(book)).elementHtml).toContain(missingPageMark('images/map.png'));
  });
});

describe('losesStoredParts', () => {
  const stored = {
    elementHtml: '<p>文字</p>',
    blobs: { 'a.png': 1 },
    styleSheet: 'p{}',
    sections: [{}, {}]
  };
  const missing = (href: string, kind: MissingEpubFile['kind']) => [{ href, kind }];

  it('sees each kind of loss', () => {
    const next = { elementHtml: '', blobs: {}, styleSheet: '', sections: [] };

    expect(losesStoredParts(stored, next, missing('a.xhtml', 'page'))).toBe(true);
    expect(losesStoredParts(stored, next, missing('a.png', 'picture'))).toBe(true);
    expect(losesStoredParts(stored, next, missing('a.css', 'style'))).toBe(true);
    expect(losesStoredParts(stored, next, missing('toc.ncx', 'other'))).toBe(true);
  });

  it('lets a file replace a copy that lacks the same things', () => {
    const lacking = {
      elementHtml: `<div ${missingPageMark("x/it's 1.xhtml")}></div>`,
      blobs: {},
      styleSheet: '',
      sections: []
    };

    expect(losesStoredParts(lacking, lacking, missing("x/it's 1.xhtml", 'page'))).toBe(false);
    expect(losesStoredParts(lacking, lacking, missing('a.png', 'picture'))).toBe(false);
    expect(losesStoredParts(lacking, lacking, missing('a.css', 'style'))).toBe(false);
    expect(losesStoredParts(lacking, lacking, missing('toc.ncx', 'other'))).toBe(false);
  });
});
