/**
 * @license BSD-3-Clause
 * Copyright (c) 2026, ッツ Reader Authors
 * All rights reserved.
 */

import 'fake-indexeddb/auto';
import { describe, expect, it } from 'vitest';
import { LibraryApiError } from '$lib/library/api';
import type { LocalBookInfo } from '$lib/library/decide-open';
import type { CalibreLink } from '$lib/library/library-db';
import { openCalibreBook, type OpenDeps } from '$lib/library/open-calibre-book';
import type { CatalogBookDetail } from '$lib/library/types';
import { decideReader, openInPictureReader, type PictureOpenDeps } from './open-picture-book';
import { LAST_PLACES_KEY, readLastPlace, writeLastPlace } from './last-place';
import type { ServerPageList } from './page-list';
import { pageOfPosition } from './page-place';
import { doorIds, noteDoor, PICTURE_DOOR_KEY, readDoor } from './picture-door';
import { createPictureDb, PictureStore } from './picture-db';
import { automaticHint, bookHasNotes, readerFor, type BookReader } from './reader-choice';

const BOOK = '11111111-1111-4111-8111-111111111111';
const TARGET = { id: BOOK, title: '漫画 1' };

let dbCount = 0;
const freshStore = () =>
  new PictureStore(() => createPictureDb(`picture-open-${(dbCount += 1)}-${Date.now()}`));

const listOf = (count: number, version = 'aaaaaaaaaaaaaaaa'): ServerPageList => ({
  version,
  direction: 'rtl',
  pictureBook: true,
  contents: [],
  pages: Array.from({ length: count }, (_, n) => ({
    n,
    kind: 'picture' as const,
    url: `/api/v1/books/${BOOK}/pages/${version}/${n}`,
    crc32: 100 + n,
    bytes: 1000 + n
  }))
});

function memoryStorage(): Pick<Storage, 'getItem' | 'setItem'> & { data: Map<string, string> } {
  const data = new Map<string, string>();
  return { data, getItem: (k) => data.get(k) ?? null, setItem: (k, v) => void data.set(k, v) };
}

function setup(choice: BookReader, pageCount = 10) {
  const pictures = freshStore();
  const local = new Map<number, LocalBookInfo>();
  const links = new Map<string, CalibreLink>();
  const textPlaces = new Map<number, { fraction: number; savedAt: number }>();
  const calls: string[] = [];
  const storage = memoryStorage();
  let nextId = 40;
  const state = {
    choice,
    list: listOf(pageCount) as ServerPageList | Error,
    // The rule's switch, the server's word on the book's pages, and the book's notes.
    ruleOn: false,
    pictureBook: undefined as boolean | undefined,
    // The book's Calibre tags, as its library row has them (the cleanup's labels among them).
    tags: undefined as string[] | undefined,
    hasNotes: false
  };
  const detail = {
    id: BOOK,
    title: TARGET.title,
    libraryId: 'lib',
    authors: [{ name: '作者', sort: null }],
    languages: ['ja'],
    sources: [{ kind: 'calibre', libraryId: 'lib', calibreUuid: 'uuid-1', calibreId: 5 }]
  } as unknown as CatalogBookDetail;
  const deps: PictureOpenDeps = {
    reader: async () => state.choice,
    ruleOn: () => {
      calls.push('ruleOn');
      return state.ruleOn;
    },
    hasNotes: async () => {
      calls.push('hasNotes');
      return state.hasNotes;
    },
    pictures,
    removePages: async (bookId) => {
      calls.push('removePages');
      await pictures.delete(bookId);
    },
    startDownload: () => void calls.push('download'),
    links: {
      getLink: async (id) => links.get(id),
      putLink: async (link) => void links.set(link.bookId, link),
      deleteLink: async (id) => void links.delete(id)
    },
    api: {
      book: async () => {
        calls.push('api.book');
        return detail;
      },
      pages: async () => {
        calls.push('api.pages');
        if (state.list instanceof Error) throw state.list;
        return state.list;
      }
    },
    getLocalBook: async (id) => local.get(id),
    getLocalBookByTitle: async (title) => [...local.values()].find((b) => b.title === title),
    addEntry: async ({ title }) => {
      const id = (nextId += 1);
      local.set(id, { id, title, characters: 0, isPlaceholder: true });
      calls.push('addEntry');
      return id;
    },
    keepCover: () => void calls.push('cover'),
    removeEntry: async (id) => {
      calls.push('removeEntry');
      local.delete(id);
      textPlaces.delete(id);
    },
    textPlace: async (id) => textPlaces.get(id) ?? null,
    setTextPlace: async (id, fraction) => {
      calls.push(`setTextPlace ${id} ${fraction.toFixed(3)}`);
    },
    calibreLibraryUuid: async () => 'lib-uuid',
    noteDoor: (id, here) => noteDoor(storage, id, here),
    lastPlace: {
      get: (bookId) => readLastPlace(storage, bookId),
      set: (bookId, place) => writeLastPlace(storage, bookId, place)
    },
    now: () => 5000
  };
  // The door's list exists on this device (written once by the door itself).
  storage.setItem(PICTURE_DOOR_KEY, '[]');
  const open = () =>
    openInPictureReader(
      {
        ...TARGET,
        ...(state.pictureBook === undefined ? {} : { pictureBook: state.pictureBook }),
        ...(state.tags ? { tags: state.tags } : {})
      },
      deps,
      new AbortController().signal
    );
  /** What was done, without the decision's own two questions. */
  const did = () => calls.filter((c) => c !== 'ruleOn' && c !== 'hasNotes');
  return { deps, pictures, local, links, textPlaces, calls, did, storage, state, open };
}

describe('opening a book in the picture reader', () => {
  it('leaves every book that is not set to it alone: no request, no write', async () => {
    for (const choice of ['auto', 'text'] as const) {
      const t = setup(choice);
      expect(await t.open()).toBeNull();
      expect(t.did()).toEqual([]);
      expect(t.links.size).toBe(0);
      expect(await t.pictures.getAll()).toEqual([]);
      expect(t.storage.data.get(PICTURE_DOOR_KEY)).toBe('[]');
    }
  });

  it('Automatic with the rule off opens every book as before, whatever the server says', async () => {
    for (const pictureBook of [true, false, undefined]) {
      const t = setup('auto');
      t.state.pictureBook = pictureBook;
      expect(await t.open()).toBeNull();
      // One local read of the switch; the notes are not read, nothing is asked or written.
      expect(t.calls).toEqual(['ruleOn']);
      expect(await t.pictures.getAll()).toEqual([]);
    }
  });

  it('Automatic with the rule on: a picture book opens in the picture reader', async () => {
    const t = setup('auto');
    t.state.ruleOn = true;
    t.state.pictureBook = true;
    const answer = await t.open();
    // Exactly as a book set to the picture reader opens (the test below).
    expect(answer?.outcome).toEqual({ status: 'opened', localId: 41, how: 'imported' });
    expect(t.did()).toEqual(['api.book', 'api.pages', 'addEntry', 'cover', 'download']);
    expect(await t.pictures.get(BOOK)).toMatchObject({ localId: 41, parts: 10 });
  });

  it('Automatic with the rule on leaves a text book alone: no notes read, no request', async () => {
    for (const pictureBook of [false, undefined]) {
      const t = setup('auto');
      t.state.ruleOn = true;
      t.state.pictureBook = pictureBook;
      expect(await t.open()).toBeNull();
      expect(t.calls).toEqual(['ruleOn']);
      expect(await t.pictures.getAll()).toEqual([]);
    }
  });

  it('Automatic goes by the cleanup’s label when the server has not looked at the book', async () => {
    for (const label of ['マンガ', '画像のみ']) {
      const t = setup('auto');
      t.state.ruleOn = true;
      t.state.tags = ['冒険', label];
      const answer = await t.open();
      expect(answer?.outcome, label).toEqual({ status: 'opened', localId: 41, how: 'imported' });
      expect(t.did(), label).toEqual(['api.book', 'api.pages', 'addEntry', 'cover', 'download']);
    }
    // No such label, or tags that are not known: the book stays where it is, nothing is asked.
    for (const tags of [['冒険', '小説'], [], undefined]) {
      const t = setup('auto');
      t.state.ruleOn = true;
      t.state.tags = tags;
      expect(await t.open()).toBeNull();
      expect(t.calls).toEqual(['ruleOn']);
    }
    // The server's own look wins over the label, and the switch over both.
    const no = setup('auto');
    no.state.ruleOn = true;
    no.state.tags = ['マンガ'];
    no.state.pictureBook = false;
    expect(await no.open()).toBeNull();
    expect(no.calls).toEqual(['ruleOn']);
    const off = setup('auto');
    off.state.tags = ['マンガ'];
    expect(await off.open()).toBeNull();
    expect(off.calls).toEqual(['ruleOn']);
  });

  it('a labelled book is checked when it opens: one the picture reader cannot show stays in the text reader', async () => {
    // Its file has no pages (a labelled book made of one scripted document, a file that is no EPUB).
    const none = setup('auto', 0);
    none.state.ruleOn = true;
    none.state.tags = ['マンガ'];
    expect(await none.open()).toBeNull();
    // Asked once, nothing written: no entry, no record, no download.
    expect(none.did()).toEqual(['api.book', 'api.pages']);
    expect(await none.pictures.getAll()).toEqual([]);
    expect(none.local.size).toBe(0);

    // Its pages are mostly text by the rule (the server's answer in the list).
    const text = setup('auto');
    text.state.ruleOn = true;
    text.state.tags = ['マンガ'];
    text.state.list = { ...(text.state.list as ServerPageList), pictureBook: false };
    expect(await text.open()).toBeNull();
    expect(await text.pictures.getAll()).toEqual([]);
    expect(text.local.size).toBe(0);

    // The server cannot be asked (offline, an error): the text reader opens it as it always did.
    const offline = setup('auto');
    offline.state.ruleOn = true;
    offline.state.tags = ['マンガ'];
    offline.state.list = new Error('Failed to fetch');
    expect(await offline.open()).toBeNull();
    expect(await offline.pictures.getAll()).toEqual([]);
    expect(offline.local.size).toBe(0);

    // A labelled book with notes or highlights stays in the text reader, unasked.
    const notes = setup('auto');
    notes.state.ruleOn = true;
    notes.state.tags = ['マンガ'];
    notes.state.hasNotes = true;
    expect(await notes.open()).toBeNull();
    expect(notes.did()).toEqual([]);
  });

  it('a book set to the picture reader itself still says why it cannot open', async () => {
    const t = setup('pictures');
    t.state.list = new Error('Failed to fetch');
    await expect(t.open()).rejects.toThrow('Failed to fetch');
  });

  it('Automatic keeps a picture book with notes or highlights in the text reader', async () => {
    const t = setup('auto');
    t.state.ruleOn = true;
    t.state.pictureBook = true;
    t.state.hasNotes = true;
    expect(await t.open()).toBeNull();
    expect(t.did()).toEqual([]);
    // Notes that cannot be read: no guess either way, so the book stays where it is.
    t.deps.hasNotes = async () => {
      throw new Error('the device’s store is closed');
    };
    expect(await t.open()).toBeNull();
    expect(t.did()).toEqual([]);
  });

  it('Automatic never removes a book’s pages on a guess', async () => {
    // Read in the picture reader by the rule...
    const t = setup('auto');
    t.state.ruleOn = true;
    t.state.pictureBook = true;
    await t.open();
    t.calls.length = 0;
    // ...then opened from a place that has no word on its pages (an older offline copy of
    // the library, a link): it opens from its pages as last time.
    t.state.pictureBook = undefined;
    const answer = await t.open();
    expect(answer?.outcome).toMatchObject({ status: 'opened', how: 'cached' });
    // No server, no removal: only its unfinished download goes on.
    expect(t.did()).toEqual(['download']);
    expect(await t.pictures.get(BOOK)).toBeDefined();
  });

  it('Automatic takes a book back to the text reader when the rule says so', async () => {
    for (const change of ['switch off', 'no longer a picture book', 'a note was made'] as const) {
      const t = setup('auto');
      t.state.ruleOn = true;
      t.state.pictureBook = true;
      await t.open();
      t.calls.length = 0;
      if (change === 'switch off') t.state.ruleOn = false;
      if (change === 'no longer a picture book') t.state.pictureBook = false;
      if (change === 'a note was made') t.state.hasNotes = true;
      const answer = await t.open();
      // As when the book itself is set back: today's reader gets its copy first, and the
      // pages go only after (afterText).
      expect(answer?.outcome, change).toBeUndefined();
      expect(answer?.afterText, change).toBeTypeOf('function');
      expect(
        t.did().filter((c) => c === 'removePages'),
        change
      ).toEqual([]);
      expect(await t.pictures.get(BOOK), change).toBeDefined();
    }
  });

  it('keeps a small entry and the page list, starts the download, and opens with no server after', async () => {
    const t = setup('pictures');
    const answer = await t.open();
    expect(answer?.outcome).toEqual({ status: 'opened', localId: 41, how: 'imported' });
    expect(t.calls).toEqual(['api.book', 'api.pages', 'addEntry', 'cover', 'download']);
    expect(t.local.get(41)).toMatchObject({ title: '漫画 1', isPlaceholder: true });
    expect(t.links.get(BOOK)).toMatchObject({
      localId: 41,
      title: '漫画 1',
      fileSha256: null,
      calibreUuid: 'uuid-1',
      calibreLibraryUuid: 'lib-uuid',
      sourceKind: 'calibre',
      how: 'imported'
    });
    expect(await t.pictures.get(BOOK)).toMatchObject({
      localId: 41,
      version: 'aaaaaaaaaaaaaaaa',
      direction: 'rtl',
      parts: 10,
      partsDone: 0,
      complete: false,
      place: null
    });
    expect([...readDoor(t.storage)!]).toEqual([41]);

    // Again, the server gone: opens from what is here and goes on fetching what is missing.
    t.calls.length = 0;
    t.state.list = new LibraryApiError('unreachable', 'down');
    expect((await t.open())?.outcome).toEqual({ status: 'opened', localId: 41, how: 'cached' });
    expect(t.calls).toEqual(['download']);
    // Stopped by the user, or complete: nothing is started.
    await t.pictures.update(BOOK, (b) => ({ ...b, stoppedBy: 'user' }));
    t.calls.length = 0;
    await t.open();
    expect(t.calls).toEqual([]);
  });

  it('keeps a copy from today’s reader as it is and carries its place over', async () => {
    const t = setup('pictures', 201);
    t.local.set(7, { id: 7, title: '漫画 1 (old title)', characters: 900, isPlaceholder: false });
    t.links.set(BOOK, { bookId: BOOK, localId: 7, title: '漫画 1 (old title)' } as CalibreLink);
    t.textPlaces.set(7, { fraction: 0.5, savedAt: 777 });
    expect((await t.open())?.outcome).toEqual({ status: 'opened', localId: 7, how: 'imported' });
    expect(t.calls).toEqual(['api.book', 'api.pages', 'download']);
    expect(t.local.get(7)).toMatchObject({ isPlaceholder: false, characters: 900 });
    expect(await t.pictures.get(BOOK)).toMatchObject({
      localId: 7,
      place: { page: 100, savedAt: 777 }
    });
  });

  it('refuses, changing nothing, when another book holds the title or the file has no pages', async () => {
    const t = setup('pictures');
    t.local.set(3, { id: 3, title: '漫画 1', characters: 10, isPlaceholder: false });
    const taken = await t.open();
    expect(taken?.outcome).toMatchObject({ status: 'refused' });
    expect(t.calls).toEqual(['api.book', 'api.pages']);
    expect(await t.pictures.getAll()).toEqual([]);
    expect(t.links.size).toBe(0);

    const empty = setup('pictures', 0);
    expect((await empty.open())?.outcome).toMatchObject({ status: 'refused' });
    expect(empty.calls).toEqual(['api.book', 'api.pages']);

    const broken = setup('pictures');
    broken.state.list = new LibraryApiError('server', 'This book has no file', 404);
    const answer = await broken.open();
    expect(answer?.outcome).toMatchObject({ status: 'refused' });
    expect((answer!.outcome as { message: string }).message).toContain(
      'set "Opens in" to Text reader'
    );

    // No connection is the caller's to show, as for any book.
    const offline = setup('pictures');
    offline.state.list = new LibraryApiError('unreachable', 'down');
    await expect(offline.open()).rejects.toBeInstanceOf(LibraryApiError);
    expect(await offline.pictures.getAll()).toEqual([]);
  });

  it('opens anew when the book’s entry was removed by other means', async () => {
    const t = setup('pictures');
    await t.open();
    t.local.delete(41);
    t.calls.length = 0;
    expect((await t.open())?.outcome).toEqual({ status: 'opened', localId: 42, how: 'imported' });
    expect(t.calls).toEqual([
      'removePages',
      'api.book',
      'api.pages',
      'addEntry',
      'cover',
      'download'
    ]);
    expect((await t.pictures.get(BOOK))?.localId).toBe(42);
  });

  it('set back to today’s reader: nothing goes before that reader has its copy', async () => {
    const t = setup('pictures', 101);
    await t.open();
    await t.pictures.update(BOOK, (b) => ({ ...b, place: { page: 25, savedAt: 900 } }));
    t.state.choice = 'text';
    t.calls.length = 0;
    const answer = await t.open();
    expect(answer?.outcome).toBeUndefined();
    // The entry without text is the one the download fills; nothing is removed yet.
    expect(answer?.fillEntry).toBe(41);
    expect(t.calls).toEqual([]);
    expect(await t.pictures.get(BOOK)).toBeDefined();
    expect([...readDoor(t.storage)!]).toEqual([41]);

    // No copy could be had (no connection): the link today's path dropped is back, and the
    // book opens from its pages at its place.
    const link = t.links.get(BOOK)!;
    t.links.delete(BOOK);
    expect(await answer!.notOpened!()).toEqual({ status: 'opened', localId: 41, how: 'cached' });
    expect(t.links.get(BOOK)).toEqual(link);
    expect((await t.pictures.get(BOOK))?.place).toEqual({ page: 25, savedAt: 900 });
    expect(t.calls).toEqual([]);

    // The download filled the entry: the place is carried first, then the pages go.
    t.local.set(41, { id: 41, title: TARGET.title, characters: 0, isPlaceholder: false });
    await answer!.afterText!(41);
    expect(t.calls).toEqual(['setTextPlace 41 0.250', 'removePages']);
    expect(await t.pictures.get(BOOK)).toBeUndefined();
    expect([...readDoor(t.storage)!]).toEqual([]);
    expect(t.local.has(41)).toBe(true);
  });

  it('set back and opened here again: the same page, while the text reader’s place has not moved', async () => {
    // A book without words: the text reader can hold no place for it.
    const t = setup('pictures', 1001);
    await t.open();
    await t.pictures.update(BOOK, (b) => ({ ...b, place: { page: 257, savedAt: 900 } }));
    t.state.choice = 'text';
    const back = await t.open();
    t.local.set(41, { id: 41, title: TARGET.title, characters: 0, isPlaceholder: false });
    await back!.afterText!(41);
    expect(readLastPlace(t.storage, BOOK)).toEqual({
      page: 257,
      pageCount: 1001,
      savedAt: 900,
      textFraction: null
    });
    t.state.choice = 'pictures';
    expect((await t.open())?.outcome).toMatchObject({ status: 'opened', localId: 41 });
    expect((await t.pictures.get(BOOK))?.place).toEqual({ page: 257, savedAt: 900 });
    // Used once: the place is the picture reader's own again.
    expect(readLastPlace(t.storage, BOOK)).toBeNull();

    // A book with some words: the text reader saved the place it was given again (the same
    // place, a little off by its own counting). Still the same page, not one worked out
    // from the characters.
    await t.pictures.update(BOOK, (b) => ({ ...b, place: { page: 257, savedAt: 1900 } }));
    t.textPlaces.set(41, { fraction: 0.257, savedAt: 100 });
    t.state.choice = 'text';
    await (await t.open())!.afterText!(41);
    expect(readLastPlace(t.storage, BOOK)?.textFraction).toBe(0.257);
    t.textPlaces.set(41, { fraction: 0.2604, savedAt: 3000 });
    t.state.choice = 'pictures';
    await t.open();
    expect((await t.pictures.get(BOOK))?.place).toEqual({ page: 257, savedAt: 1900 });
  });

  it('set back, read on in the text reader, opened here again: the text reader’s place wins', async () => {
    const t = setup('pictures', 1001);
    await t.open();
    await t.pictures.update(BOOK, (b) => ({ ...b, place: { page: 257, savedAt: 900 } }));
    t.state.choice = 'text';
    const back = await t.open();
    t.local.set(41, { id: 41, title: TARGET.title, characters: 9000, isPlaceholder: false });
    await back!.afterText!(41);
    t.textPlaces.set(41, { fraction: 0.6, savedAt: 4000 });
    t.state.choice = 'pictures';
    await t.open();
    expect((await t.pictures.get(BOOK))?.place).toEqual({ page: 600, savedAt: 4000 });
    expect(readLastPlace(t.storage, BOOK)).toBeNull();
  });

  it('set back while the text copy holds a newer place: no page is remembered', async () => {
    const t = setup('pictures', 101);
    await t.open();
    await t.pictures.update(BOOK, (b) => ({ ...b, place: { page: 25, savedAt: 900 } }));
    t.textPlaces.set(41, { fraction: 0.8, savedAt: 2000 });
    t.storage.setItem(
      LAST_PLACES_KEY,
      JSON.stringify({ [BOOK]: { page: 3, pageCount: 101, savedAt: 1, textFraction: null } })
    );
    t.state.choice = 'text';
    const back = await t.open();
    t.local.set(41, { id: 41, title: TARGET.title, characters: 9000, isPlaceholder: false });
    t.calls.length = 0;
    await back!.afterText!(41);
    expect(t.calls).toEqual(['removePages']);
    expect(readLastPlace(t.storage, BOOK)).toBeNull();
  });

  it('set back, and the copy got an entry of its own: the one without text goes', async () => {
    const t = setup('pictures', 101);
    await t.open();
    await t.pictures.update(BOOK, (b) => ({ ...b, place: { page: 25, savedAt: 900 } }));
    t.state.choice = 'text';
    t.calls.length = 0;
    const answer = await t.open();
    // A newer place of that copy's own is kept.
    t.textPlaces.set(60, { fraction: 0.9, savedAt: 901 });
    await answer!.afterText!(60);
    expect(t.calls).toEqual(['removePages', 'removeEntry']);
    expect(t.local.has(41)).toBe(false);
  });

  it('set back, and saving the place fails: the pages stay', async () => {
    const t = setup('pictures', 101);
    await t.open();
    await t.pictures.update(BOOK, (b) => ({ ...b, place: { page: 25, savedAt: 900 } }));
    t.state.choice = 'text';
    const answer = await t.open();
    t.deps.setTextPlace = async () => {
      throw new Error('the device’s store is closed');
    };
    await expect(answer!.afterText!(41)).rejects.toThrow();
    expect(await t.pictures.get(BOOK)).toBeDefined();
  });

  it('removes nothing when the book’s switch cannot be read', async () => {
    const t = setup('pictures');
    await t.open();
    t.calls.length = 0;
    t.deps.reader = async () => {
      throw new Error('the device’s store is closed');
    };
    // Its pages are here: it opens there as last time, with no server and no removal.
    const answer = await t.open();
    expect(answer?.outcome).toMatchObject({ status: 'opened', how: 'cached' });
    expect(t.calls.filter((c) => c.startsWith('remove'))).toEqual([]);
    expect(await t.pictures.get(BOOK)).toBeDefined();
    // A book with no pages here opens in today's reader as it always did.
    const other = setup('auto');
    other.deps.reader = t.deps.reader;
    expect(await other.open()).toBeNull();
    expect(other.calls).toEqual([]);
  });

  it('set back while the old copy is still here: that copy stays', async () => {
    const t = setup('pictures');
    t.local.set(7, { id: 7, title: '漫画 1', characters: 900, isPlaceholder: false });
    t.links.set(BOOK, { bookId: BOOK, localId: 7, title: '漫画 1' } as CalibreLink);
    await t.open();
    t.state.choice = 'auto';
    t.calls.length = 0;
    const answer = await t.open();
    expect(t.did()).toEqual([]);
    expect(answer?.fillEntry).toBeUndefined();
    await answer!.afterText!(7);
    expect(t.did()).toEqual(['removePages']);
    expect(t.local.has(7)).toBe(true);
    expect(await t.pictures.get(BOOK)).toBeUndefined();
  });
});

describe('the one branch in opening a library book', () => {
  const never = () => {
    throw new Error('today’s open path was entered');
  };

  it('returns the picture reader’s outcome without touching today’s path', async () => {
    const deps = {
      pictures: async () => ({ outcome: { status: 'opened', localId: 9, how: 'cached' } }),
      store: { getLink: never }
    } as unknown as OpenDeps;
    expect(await openCalibreBook(TARGET, deps, new AbortController().signal)).toEqual({
      status: 'opened',
      localId: 9,
      how: 'cached'
    });
  });

  it('goes on as before for every other book, and hands the copy to afterText', async () => {
    const seen: number[] = [];
    const link = { bookId: BOOK, localId: 7, title: '漫画 1' } as CalibreLink;
    const base = {
      store: { getLink: async () => link },
      getLocalBook: async () => ({ id: 7, title: '漫画 1', characters: 5, isPlaceholder: false })
    };
    const plain = { ...base, pictures: async () => null } as unknown as OpenDeps;
    const signal = new AbortController().signal;
    expect(await openCalibreBook(TARGET, plain, signal)).toMatchObject({
      status: 'opened',
      localId: 7
    });
    const without = base as unknown as OpenDeps;
    expect(await openCalibreBook(TARGET, without, signal)).toMatchObject({
      status: 'opened',
      localId: 7
    });
    const back = {
      ...base,
      pictures: async () => ({ afterText: async (id: number) => void seen.push(id) })
    } as unknown as OpenDeps;
    expect(await openCalibreBook(TARGET, back, signal)).toMatchObject({
      status: 'opened',
      localId: 7
    });
    expect(seen).toEqual([7]);
  });

  it('set back with no connection: the book opens from its pages, nothing is handed over', async () => {
    const seen: string[] = [];
    const signal = new AbortController().signal;
    const leaving = {
      afterText: async () => void seen.push('afterText'),
      notOpened: async () => {
        seen.push('notOpened');
        return { status: 'opened', localId: 41, how: 'cached' } as const;
      },
      fillEntry: 41
    };
    const offline = {
      pictures: async () => leaving,
      store: { getLink: async () => undefined },
      getLocalBook: async () => undefined,
      api: {
        book: async () => {
          throw new LibraryApiError('unreachable', 'The library server cannot be reached.');
        }
      }
    } as unknown as OpenDeps;
    expect(await openCalibreBook(TARGET, offline, signal)).toEqual({
      status: 'opened',
      localId: 41,
      how: 'cached'
    });
    expect(seen).toEqual(['notOpened']);

    // Refused by today's path: its message is shown, and the pages stay.
    seen.length = 0;
    const refused = {
      ...offline,
      api: { book: async () => ({ title: TARGET.title, sources: [] }) }
    } as unknown as OpenDeps;
    expect(await openCalibreBook(TARGET, refused, signal)).toMatchObject({ status: 'refused' });
    expect(seen).toEqual(['notOpened']);
  });

  it('set back: the entry without text is filled, keeping its id', async () => {
    const asked: string[] = [];
    const signal = new AbortController().signal;
    let filled = false;
    const entry = () => ({ id: 41, title: '漫画 1', characters: 0, isPlaceholder: !filled });
    const deps = {
      pictures: async () => ({
        fillEntry: 41,
        afterText: async (id: number) => void asked.push(`afterText ${id}`)
      }),
      store: {
        getLink: async () => undefined,
        getLinksForLocalId: async () => [],
        putLink: async () => void asked.push('putLink')
      },
      getLocalBook: async () => entry(),
      getLocalBookByTitle: async (title: string) => (title === '漫画 1' ? entry() : undefined),
      api: {
        book: async () => ({
          title: TARGET.title,
          libraryId: 'lib',
          sources: [{ kind: 'calibre', calibreUuid: 'u', calibreId: 5, fileSize: 10 }]
        }),
        downloadFile: async () => ({ blob: new Blob(['x']), etag: 'e' })
      },
      loadEpub: async () => ({ title: '漫画 1', characters: 1200 }),
      migratedBookId: async () => null,
      saveNewBook: async () => {
        throw new Error('a second entry was made');
      },
      fillPlaceholder: async () => {
        filled = true;
        asked.push('fill');
        return 41;
      },
      confirmExisting: async () => false,
      calibreLibraryUuid: async () => 'lib-uuid'
    } as unknown as OpenDeps;
    expect(await openCalibreBook(TARGET, deps, signal)).toMatchObject({
      status: 'opened',
      localId: 41
    });
    expect(asked).toEqual(['fill', 'putLink', 'afterText 41']);
  });
});

describe('the door’s list', () => {
  it('answers at once when it is here, and is made from the store once when it is not', async () => {
    const storage = memoryStorage();
    expect(readDoor(storage)).toBeNull();
    // Never written: adding a book leaves it for the door to make (it must hold every book).
    noteDoor(storage, 4, true);
    expect(readDoor(storage)).toBeNull();
    let asked = 0;
    const made = doorIds(storage, async () => {
      asked += 1;
      return [9, 4];
    });
    expect(made).toBeInstanceOf(Promise);
    expect([...(await made)]).toEqual([9, 4]);
    expect(storage.data.get(PICTURE_DOOR_KEY)).toBe('[4,9]');
    const kept = doorIds(storage, async () => {
      asked += 1;
      return [];
    });
    expect(kept).toBeInstanceOf(Set);
    expect(asked).toBe(1);
    noteDoor(storage, 12, true);
    noteDoor(storage, 4, false);
    expect([...(doorIds(storage, async () => []) as Set<number>)]).toEqual([9, 12]);
    // A store that can't be read: no picture books, and nothing is written.
    const broken = memoryStorage();
    expect([...(await doorIds(broken, async () => Promise.reject(new Error('x'))))]).toEqual([]);
    expect(broken.data.size).toBe(0);
    // Text that is not a list is as good as none.
    broken.setItem(PICTURE_DOOR_KEY, '{"a":1}');
    expect(readDoor(broken)).toBeNull();
    expect([...(await doorIds(undefined, async () => [1]))]).toEqual([1]);
  });
});

describe('the door’s list when it cannot be written', () => {
  it('does not keep an older list that lacks the book', () => {
    const data = new Map<string, string>([[PICTURE_DOOR_KEY, '[3]']]);
    const full = {
      getItem: (k: string) => data.get(k) ?? null,
      setItem: () => {
        throw new DOMException('full', 'QuotaExceededError');
      },
      removeItem: (k: string) => void data.delete(k)
    };
    noteDoor(full, 9, true);
    // No list: the door asks the store, which knows the book.
    expect(readDoor(full)).toBeNull();
  });
});

describe('a place record read as a page', () => {
  it('takes its own page for the same page count, else the same fraction', () => {
    expect(pageOfPosition({ page: 57, pageCount: 200, progress: 0.28 }, 200)).toBe(57);
    expect(pageOfPosition({ page: 57, pageCount: 200, progress: 0.5 }, 101)).toBe(50);
    // A place saved in today's reader.
    expect(pageOfPosition({ charPos: 1200, progress: 0.25 }, 201)).toBe(50);
    expect(pageOfPosition({ charPos: 1200 }, 201)).toBeNull();
    expect(pageOfPosition(null, 201)).toBeNull();
    expect(pageOfPosition({ page: 3, pageCount: 0, progress: 0.5 }, 0)).toBeNull();
  });
});

describe('where a book opens', () => {
  const on = { ruleOn: true, pictureBook: true, hasNotes: false } as const;

  it('a book’s own choice wins over everything', () => {
    for (const facts of [on, { ruleOn: false, pictureBook: false, hasNotes: true }]) {
      expect(readerFor('pictures', facts)).toBe('pictures');
      expect(readerFor('text', facts)).toBe('text');
    }
    expect(readerFor('pictures', { ruleOn: null, pictureBook: undefined, hasNotes: null })).toBe(
      'pictures'
    );
  });

  it('Automatic: every case', () => {
    expect(readerFor('auto', on)).toBe('pictures');
    expect(readerFor('auto', { ...on, ruleOn: false })).toBe('text');
    expect(readerFor('auto', { ...on, pictureBook: false })).toBe('text');
    expect(readerFor('auto', { ...on, hasNotes: true })).toBe('text');
    // What is not known is never read as a yes or a no.
    expect(readerFor('auto', { ...on, ruleOn: null })).toBe('unknown');
    expect(readerFor('auto', { ...on, pictureBook: undefined })).toBe('unknown');
    // The cleanup's label stands in while the server has not looked; the server's no wins.
    const labelled = { ...on, pictureBook: undefined, labelled: true } as const;
    expect(readerFor('auto', labelled)).toBe('pictures');
    expect(readerFor('auto', { ...labelled, labelled: false })).toBe('unknown');
    expect(readerFor('auto', { ...labelled, labelled: undefined })).toBe('unknown');
    expect(readerFor('auto', { ...labelled, hasNotes: true })).toBe('text');
    expect(readerFor('auto', { ...labelled, hasNotes: null })).toBe('unknown');
    expect(readerFor('auto', { ...labelled, ruleOn: false })).toBe('text');
    expect(readerFor('auto', { ...on, pictureBook: false, labelled: true })).toBe('text');
    expect(readerFor('auto', { ...on, hasNotes: null })).toBe('unknown');
    // Off is off, and a text book is a text book, whatever else is unknown.
    expect(readerFor('auto', { ruleOn: false, pictureBook: undefined, hasNotes: null })).toBe(
      'text'
    );
    expect(readerFor('auto', { ruleOn: true, pictureBook: false, hasNotes: null })).toBe('text');
  });

  it('the decision never rejects: what cannot be read is unknown', async () => {
    const broken = async () => {
      throw new Error('closed');
    };
    const deps = { reader: async () => 'auto' as const, ruleOn: () => true, hasNotes: broken };
    expect(await decideReader({ ...TARGET, pictureBook: true }, deps)).toBe('unknown');
    expect(await decideReader(TARGET, { ...deps, reader: broken })).toBe('unknown');
    expect(
      await decideReader(TARGET, {
        ...deps,
        ruleOn: () => {
          throw new Error('no storage');
        }
      })
    ).toBe('unknown');
  });

  it('a book has notes when it has a highlight or a note that is not deleted', async () => {
    const engineWith = (records: { kind: string; deletedAt: number | null }[]) =>
      ({ getForBook: async () => records }) as unknown as Parameters<typeof bookHasNotes>[0];
    expect(await bookHasNotes(engineWith([]), BOOK)).toBe(false);
    expect(await bookHasNotes(engineWith([{ kind: 'highlight', deletedAt: null }]), BOOK)).toBe(
      true
    );
    expect(await bookHasNotes(engineWith([{ kind: 'note', deletedAt: null }]), BOOK)).toBe(true);
    // A deleted one, the place, a bookmark and the book's own choice are no notes.
    expect(
      await bookHasNotes(
        engineWith([
          { kind: 'highlight', deletedAt: 5 },
          { kind: 'note', deletedAt: 5 },
          { kind: 'position', deletedAt: null },
          { kind: 'bookmark', deletedAt: null },
          { kind: 'book-reader', deletedAt: null }
        ]),
        BOOK
      )
    ).toBe(false);
  });

  it('the dialog says what Automatic does for this book, and why', () => {
    expect(automaticHint({ ...on, ruleOn: false })).toContain('until “Open picture books');
    expect(automaticHint(on)).toMatch(/This book: the picture reader\.$/);
    expect(automaticHint({ ...on, pictureBook: false })).toMatch(/This book: the text reader\.$/);
    expect(automaticHint({ ...on, pictureBook: undefined, labelled: false })).toContain(
      'not labelled as manga'
    );
    expect(automaticHint({ ...on, pictureBook: undefined, labelled: true })).toContain(
      'because it is labelled as manga'
    );
    expect(automaticHint({ ...on, pictureBook: false, labelled: true })).toContain(
      'not a picture book the picture reader can show'
    );
    expect(automaticHint({ ...on, hasNotes: true })).toContain('notes or highlights');
  });
});
