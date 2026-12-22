/**
 * @license BSD-3-Clause
 * Copyright (c) 2026, ッツ Reader Authors
 * All rights reserved.
 */

import { describe, expect, it } from 'vitest';
import { BlobWriter, TextReader, Uint8ArrayReader, ZipWriter, configure } from '@zip.js/zip.js';
import { bookTextEpubBlob, countEpubBlob } from './count-epub-node';
import { solidPng } from '../../../../tests/fixtures/illustrated-epub';

configure({ useWebWorkers: false });

/**
 * A publisher's picture-only manga file as 809 books of the library are built (measured
 * 2026-12-22): the reading order lists the page pictures themselves, there is no page of text,
 * the container names two package files and the contents list links to the pictures.
 */
async function pictureOnlyEpub(
  options: { fallbackPage?: boolean; textPage?: boolean; tocNav?: boolean } = {}
): Promise<Blob> {
  const pages = ['images/08_cover.jpg', 'images/08_1_001 001.jpg', 'images/08_1_002.jpg'];
  const items = pages
    .map((href, i) => {
      const fallback = options.fallbackPage && i === 1 ? ' fallback="fb"' : '';

      return `<item id="image00${i + 1}" href="${href}" media-type="image/jpeg"${fallback}/>`;
    })
    .join('\n');
  const opf = (nav: string) => `<?xml version="1.0" encoding="UTF-8"?>
<package xmlns="http://www.idpf.org/2007/opf" version="3.0" unique-identifier="jdcn" xml:lang="ja">
<metadata xmlns:dc="http://purl.org/dc/elements/1.1/">
  <dc:identifier id="jdcn">08877059876564315501</dc:identifier>
  <dc:title id="title">絵だけの本 4</dc:title>
  <dc:language>ja</dc:language>
</metadata>
<manifest>
<item id="nav" href="${nav}" properties="nav" media-type="application/xhtml+xml"/>
<item href="navigation_standard.ncx" media-type="application/x-dtbncx+xml" id="ncx"/>
${options.fallbackPage ? '<item id="fb" href="fb.xhtml" media-type="application/xhtml+xml"/>' : ''}
${options.textPage ? '<item id="okuzuke" href="okuzuke.xhtml" media-type="application/xhtml+xml"/>' : ''}
${items}
</manifest>
<spine toc="ncx" page-progression-direction="rtl">
<itemref idref="image001"/>
<itemref idref="image002" properties="page-spread-right"/>
<itemref idref="image003" properties="page-spread-left"/>
${options.textPage ? '<itemref idref="okuzuke"/>' : ''}
</spine>
</package>`;
  const page = (body: string) =>
    `<?xml version="1.0" encoding="utf-8"?>\n<html xmlns="http://www.w3.org/1999/xhtml" xml:lang="ja"><head><title>t</title></head><body>${body}</body></html>`;
  const writer = new ZipWriter(new BlobWriter('application/epub+zip'));

  await writer.add('mimetype', new TextReader('application/epub+zip'), { level: 0 });
  await writer.add(
    'META-INF/container.xml',
    new TextReader(`<?xml version="1.0" ?>
<container version="1.0" xmlns="urn:oasis:names:tc:opendocument:xmlns:container">
  <rootfiles>
    <rootfile full-path="OPS/standard.opf" media-type="application/oebps-package+xml"/>
    <rootfile full-path="OPS/advanced.opf" media-type="application/oebps-package+xml"/>
  </rootfiles>
</container>`)
  );
  await writer.add('OPS/standard.opf', new TextReader(opf('navigation_standard.xhtml')));
  await writer.add('OPS/advanced.opf', new TextReader(opf('navigation_standard.xhtml')));
  await writer.add(
    'OPS/navigation_standard.xhtml',
    new TextReader(
      page(
        // The publisher's own list is a bare <nav>, which the import has never taken as chapters.
        options.tocNav
          ? '<nav epub:type="toc" id="toc"><ol><li><a href="images/08_1_002.jpg">第一話</a></li></ol></nav>'
          : '<nav><h1>目次</h1><ol><li><a href="images/08_cover.jpg">カバー</a></li><li><a href="images/08_1_002.jpg">第一話</a></li></ol></nav>'
      )
    )
  );
  await writer.add(
    'OPS/navigation_standard.ncx',
    new TextReader(`<?xml version="1.0" encoding="UTF-8"?>
<ncx xmlns="http://www.daisy.org/z3986/2005/ncx/" version="2005-1"><navMap>
<navPoint id="n1" playOrder="1"><navLabel><text>カバー</text></navLabel><content src="images/08_cover.jpg"/></navPoint>
<navPoint id="n2" playOrder="2"><navLabel><text>第一話</text></navLabel><content src="images/08_1_002.jpg"/></navPoint>
</navMap></ncx>`)
  );
  if (options.fallbackPage) {
    await writer.add('OPS/fb.xhtml', new TextReader(page('<p>代わりの頁です</p>')));
  }
  if (options.textPage) {
    await writer.add('OPS/okuzuke.xhtml', new TextReader(page('<p>奥付の文字</p>')));
  }
  for (const [i, href] of pages.entries()) {
    await writer.add(`OPS/${href}`, new Uint8ArrayReader(solidPng(84, 120, [i * 60, 40, 40])), {
      level: 0
    });
  }

  return writer.close();
}

const pictureKeys = (elementHtml: string) =>
  [...elementHtml.matchAll(/data:image\/gif;ttu:(.+?);base64/g)].map((m) => m[1]);

describe('a book whose reading order is its pictures', () => {
  it('is read: one page per picture, in reading order, no characters', async () => {
    const counted = await countEpubBlob(await pictureOnlyEpub(), undefined, { imageData: false });

    expect(counted.characters).toBe(0);
    expect(pictureKeys(counted.elementHtml)).toEqual([
      'images/08_cover.jpg',
      'images/08_1_001 001.jpg',
      'images/08_1_002.jpg'
    ]);
    expect(counted.elementHtml).toContain('id="ttu-image001"');
    expect(counted.elementHtml).toContain('id="ttu-image003"');
  });

  it('gives the duplicates stage a book with no text instead of an error', async () => {
    const text = await bookTextEpubBlob(await pictureOnlyEpub());

    expect(text.characters).toBe(0);
    expect(text.importCharacters).toBe(0);
    expect(text.text).toBe('');
  });

  it("reads the publisher's own file without chapters, as its bare contents list always gave", async () => {
    const counted = await countEpubBlob(await pictureOnlyEpub(), undefined, { imageData: false });

    expect(counted.sections).toEqual([]);
  });

  it('keeps the chapters of a contents list that names the pictures', async () => {
    const counted = await countEpubBlob(await pictureOnlyEpub({ tocNav: true }), undefined, {
      imageData: false
    });

    expect(counted.sections.filter((s) => !s.parentChapter).map((s) => s.label)).toEqual([
      'Preface',
      '第一話'
    ]);
    expect(counted.sections.map((s) => s.reference)).toEqual([
      'ttu-image001',
      'ttu-image002',
      'ttu-image003'
    ]);
  });

  it('counts a page of text among the pictures as before', async () => {
    const counted = await countEpubBlob(await pictureOnlyEpub({ textPage: true }), undefined, {
      imageData: false
    });

    expect(counted.characters).toBe(5);
    expect(pictureKeys(counted.elementHtml)).toHaveLength(3);
  });

  it('still reads a picture through its fallback page when it names one', async () => {
    const counted = await countEpubBlob(await pictureOnlyEpub({ fallbackPage: true }), undefined, {
      imageData: false
    });

    // The second entry is its fallback's text, as before; the other two are their pictures.
    expect(counted.characters).toBe(7);
    expect(pictureKeys(counted.elementHtml)).toEqual([
      'images/08_cover.jpg',
      'images/08_1_002.jpg'
    ]);
    expect(counted.elementHtml).toContain('id="ttu-fb"');
  });
});
