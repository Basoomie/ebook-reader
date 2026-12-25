/**
 * @license BSD-3-Clause
 * Copyright (c) 2026, ッツ Reader Authors
 * All rights reserved.
 */

import 'fake-indexeddb/auto';
import { describe, expect, it } from 'vitest';
import { database } from '$lib/data/store';
import type { BooksDbBookData } from '$lib/data/database/books-db/versions/books-db';
import { parseReaderLink, pageLinkPath, readerSwitchPath } from '$lib/anki/reader-link';
import { decideBeforeDownload } from '$lib/library/decide-open';
import { needsWordCount } from '$lib/library/device-word-counts';
import { localGallery } from '$lib/library/illustrations/local-illustrations';
import { getLibraryStore, type CalibreLink } from '$lib/library/library-db';
import { updateChangedFiles, type FileUpdateDeps } from '$lib/library/offline/file-updates';
import { clearPendingJump, setPendingJump, takePendingJump } from '$lib/notes/pending-jump';
import type { BookmarkItem } from '$lib/notes/bookmarks';
import { roomRows, sizesToAsk } from './device-room';
import { defaultPageBookmarkName, pageBookmarkPlace, pageBookmarks } from './page-bookmarks';
import type { PictureBook } from './picture-db';
import { savedPercent } from './picture-books';
import { bookReaderOf, readerFor } from './reader-choice';
import { directionOf, fitOf, pagesAheadOf } from './settings';

/**
 * A picture book read in the picture reader keeps a small entry in today's book store: its
 * title and cover, no text, no pictures. Every piece of code that reads a stored book's text
 * must leave such an entry alone (docs/design/picture-reader-p1-plan.md, stop 2).
 */

const BOOK = '22222222-2222-4222-8222-222222222222';

const link = (over: Partial<CalibreLink> = {}): CalibreLink =>
  ({
    bookId: BOOK,
    libraryId: 'lib',
    calibreLibraryUuid: 'lib-uuid',
    calibreUuid: 'uuid',
    calibreId: 1,
    sourceKind: 'calibre',
    localId: 0,
    title: '絵本',
    calibreTitle: '絵本',
    characters: 0,
    fileEtag: null,
    fileSha256: null,
    linkedAt: 1,
    how: 'imported',
    ...over
  }) as CalibreLink;

describe('a picture book’s entry has no text, and the code that reads text leaves it alone', () => {
  it('gets no word count', () => {
    const stub = { language: 'en', elementHtml: '' };
    expect(needsWordCount(stub, ['en'])).toBe(false);
    // A text book in a language counted in words still gets one, once.
    expect(needsWordCount({ language: 'en', elementHtml: '<p>a b</p>' }, ['en'])).toBe(true);
    expect(needsWordCount({ language: 'en', elementHtml: '<p>a</p>', words: 2 }, ['en'])).toBe(
      false
    );
    expect(needsWordCount({ language: 'ja', elementHtml: '<p>あ</p>' }, ['en'])).toBe(false);
  });

  it('gives the book page no local pictures, so it shows the library server’s', async () => {
    const db = await database.db;
    const localId = (await db.add('data', {
      title: '絵本',
      styleSheet: '',
      elementHtml: '',
      blobs: {},
      hasThumb: false,
      characters: 0,
      sections: [],
      lastBookModified: 1,
      lastBookOpen: 0
    } as unknown as BooksDbBookData)) as number;
    await getLibraryStore().putLink(link({ localId }));
    // (A book with text goes on to read its pictures, which needs a browser's DOMParser.)
    expect(await localGallery(BOOK)).toBeNull();
  });

  it('is never downloaded by the check for changed library files', async () => {
    let downloads = 0;
    const deps = {
      api: {
        fileHashes: async () => ({ books: [{ id: BOOK, sha256: 'new-hash', etag: 'e' }] }),
        downloadFile: async () => {
          downloads += 1;
          throw new Error('must not download');
        }
      },
      links: async () => [link({ localId: 5 }), link({ localId: 5, fileSha256: 'old-hash' })],
      putLink: async () => undefined,
      getRow: async () => ({ title: '絵本', elementHtml: '' }),
      isOpenInReader: () => false,
      warn: () => undefined
    } as unknown as FileUpdateDeps;
    const result = await updateChangedFiles(deps);
    expect(result).toMatchObject({ checked: 2, skipped: 2, replaced: 0, adopted: 0 });
    expect(downloads).toBe(0);
  });

  it('set back to the text reader, its link is stale: the book downloads as it always did', () => {
    const stale = decideBeforeDownload(link({ localId: 5 }), {
      id: 5,
      title: '絵本',
      isPlaceholder: true
    });
    expect(stale.kind).not.toBe('open');
  });
});

describe('small rules of the picture reader', () => {
  it('reads the per-book choice, and only "Picture reader" opens there while the rule is off', () => {
    expect(bookReaderOf('pictures')).toBe('pictures');
    expect(bookReaderOf('text')).toBe('text');
    expect(bookReaderOf(undefined)).toBe('auto');
    expect(bookReaderOf('nonsense')).toBe('auto');
    // The rule's switch starts off: Automatic is the text reader even for a picture book.
    const off = { ruleOn: false, pictureBook: true, hasNotes: false };
    expect(readerFor('pictures', off)).toBe('pictures');
    expect(readerFor('auto', off)).toBe('text');
    expect(readerFor('text', off)).toBe('text');
  });

  it('keeps its settings inside what the reader can use', () => {
    expect(fitOf('width')).toBe('width');
    expect(fitOf('zoom')).toBe('page');
    expect(directionOf('ltr')).toBe('ltr');
    expect(directionOf('')).toBe('rtl');
    expect(pagesAheadOf('5')).toBe(5);
    expect(pagesAheadOf(-2)).toBe(0);
    expect(pagesAheadOf(999)).toBe(20);
    expect(pagesAheadOf('x')).toBe(3);
  });

  it('says 100% saved only for a complete book', () => {
    expect(savedPercent({ size: 1000, bytesDone: 999, complete: false })).toBe(99);
    expect(savedPercent({ size: 1000, bytesDone: 1000, complete: false })).toBe(99);
    expect(savedPercent({ size: 1000, bytesDone: 1000, complete: true })).toBe(100);
    expect(savedPercent({ size: 0, bytesDone: 0, complete: false })).toBe(0);
    expect(savedPercent({ size: 1000, bytesDone: 160, complete: false })).toBe(16);
  });

  it('names the reader to change to only in the readers’ own switch address', () => {
    expect(readerSwitchPath('a1b2', 'pictures')).toBe('/open?book=a1b2&reader=pictures');
    expect(parseReaderLink('?book=a1b2&reader=text')).toEqual({
      bookId: 'a1b2',
      position: 0,
      reader: 'text'
    });
    // Anything else changes no book's reader: today's links read exactly as before.
    expect('reader' in parseReaderLink('?book=a1b2&pos=1235')!).toBe(false);
    expect('reader' in parseReaderLink('?book=a1b2&reader=auto')!).toBe(false);
    expect('reader' in parseReaderLink('?book=a1b2&reader=')!).toBe(false);
  });

  it('lets an "open at" link name a page, counted from 1; today’s links read as before', () => {
    expect(pageLinkPath('a1b2', 0)).toBe('/open?book=a1b2&page=1');
    expect(parseReaderLink('?book=a1b2&page=57')).toEqual({
      bookId: 'a1b2',
      position: 0,
      page: 56
    });
    expect(parseReaderLink('?book=a1b2&pos=1235')).toEqual({ bookId: 'a1b2', position: 1235 });
    expect('page' in parseReaderLink('?book=a1b2&pos=1235')!).toBe(false);
    expect('page' in parseReaderLink('?book=a1b2&page=0')!).toBe(false);
    expect('page' in parseReaderLink('?book=a1b2&page=x')!).toBe(false);
    // The page rides with the pending jump; a jump without one is as before.
    setPendingJump({ bookId: 'a1b2', highlightId: null, position: 0, page: 56 }, undefined);
    expect(takePendingJump('a1b2', undefined)?.page).toBe(56);
    clearPendingJump(undefined);
    setPendingJump({ bookId: 'a1b2', highlightId: null, position: 9 }, undefined);
    expect(takePendingJump('a1b2', undefined)).toEqual({
      bookId: 'a1b2',
      highlightId: null,
      position: 9
    });
  });
});

describe('bookmarks by page', () => {
  const item = (over: Partial<BookmarkItem>): BookmarkItem => ({
    id: 'b:1',
    bookId: 'b',
    pos: 0,
    text: '',
    before: '',
    after: '',
    name: 'n',
    chapter: null,
    createdAt: 1,
    updatedAt: 1,
    ...over
  });

  it('lists only bookmarks that name a page, in page order, carried to a changed file', () => {
    const items = [
      item({ id: 'b:3', name: '後', page: 150, pageCount: 200 }),
      item({ id: 'b:2', name: '文', pos: 4000 }),
      item({ id: 'b:1', name: '前', page: 10, pageCount: 200 })
    ];
    expect(pageBookmarks(items, 200).map((b) => [b.name, b.page])).toEqual([
      ['前', 10],
      ['後', 150]
    ]);
    // The file changed to 100 pages: the same fraction of the book.
    expect(pageBookmarks(items, 100).map((b) => b.page)).toEqual([5, 75]);
    expect(pageBookmarks(items, 0)).toEqual([]);
  });

  it('stores the page and offers a name from the chapter and the page shown', () => {
    expect(pageBookmarkPlace(56, 200)).toEqual({
      pos: 0,
      text: '',
      before: '',
      after: '',
      page: 56,
      pageCount: 200
    });
    const contents = [
      { label: '第一話', page: 0 },
      { label: '第二話', page: 40 }
    ];
    expect(defaultPageBookmarkName(contents, 56)).toEqual({
      name: '第二話 · Page 57',
      chapter: '第二話'
    });
    expect(defaultPageBookmarkName([], 0)).toEqual({ name: 'Page 1', chapter: null });
  });
});

describe('room on this device', () => {
  const picture = (over: Partial<PictureBook>): PictureBook =>
    ({ bookId: 'p', localId: 1, title: '漫画', bytesDone: 500, size: 900, ...over }) as PictureBook;

  it('lists every saved book with what is known of its size, the largest first', () => {
    const books = [
      { bookId: 't', title: '小説', localId: 3 },
      { bookId: 'p', title: '漫画', localId: 1 },
      { bookId: 'both', title: '移行中', localId: 2 },
      { bookId: 't', title: '小説', localId: 3 }
    ];
    const pictures = [picture({}), picture({ bookId: 'both', textCopy: true, bytesDone: 100 })];
    const audio = [{ bookId: 't', bytesDone: 4000 }];
    expect(sizesToAsk(books, pictures, new Map())).toEqual(['t', 'both']);
    const rows = roomRows(
      books,
      pictures,
      audio,
      new Map([
        ['t', 250],
        ['both', null]
      ])
    );
    expect(rows.map((r) => [r.bookId, r.pages, r.audio, r.text, r.known])).toEqual([
      ['t', 0, 4000, 250, 4250],
      ['p', 500, 0, 0, 500],
      ['both', 100, 0, null, 100]
    ]);
    expect(
      sizesToAsk(
        books,
        pictures,
        new Map([
          ['t', 250],
          ['both', null]
        ])
      )
    ).toEqual([]);
  });
});
