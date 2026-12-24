/**
 * @license BSD-3-Clause
 * Copyright (c) 2026, ッツ Reader Authors
 * All rights reserved.
 */

import 'fake-indexeddb/auto';
import { get as read } from 'svelte/store';
import { describe, expect, it } from 'vitest';
import { LibraryApiError } from '$lib/library/api';
import {
  crc32Of,
  PageDownloads,
  PageListChanged,
  PartError,
  type PageDownloadDeps
} from './page-download';
import {
  carriedPage,
  chapterAt,
  chapterStep,
  fetchOrder,
  pageAtFraction,
  pageFraction,
  partKey,
  partsOf,
  partsOfPage,
  storedPages,
  type ListedPage,
  type ServerPageList,
  type TextBlock
} from './page-list';
import { countParts, createPictureDb, PictureStore, type PictureBook } from './picture-db';

const BOOK = '11111111-1111-4111-8111-111111111111';

let dbCount = 0;
function freshStore(): PictureStore {
  dbCount += 1;
  return new PictureStore(() => createPictureDb(`picture-test-${dbCount}-${Date.now()}`));
}

function bytesOf(size: number, seed: number): Uint8Array<ArrayBuffer> {
  const out = new Uint8Array(size);
  for (let i = 0; i < size; i++) out[i] = (i * 31 + seed * 7) % 251;
  return out;
}

interface Picture {
  bytes: Uint8Array<ArrayBuffer>;
  crc32: number;
}

const picture = (seed: number, size = 400 + seed): Picture => {
  const bytes = bytesOf(size, seed);
  return { bytes, crc32: crc32Of(bytes) };
};

type ServerPage =
  | { kind: 'picture'; picture: Picture }
  | { kind: 'text'; doc: Picture; blocks: TextBlock[]; shows: Picture[] };

/** A stand-in for the storage server's page list and page routes. */
class PageServer {
  version = 'aaaaaaaaaaaaaaaa';
  pages: ServerPage[];
  requests: string[] = [];
  lists = 0;
  down = false;
  /** Cut the body of request number `n` (1-based) after this many bytes. */
  cutRequest: { n: number; after: number } | null = null;
  /** Answer request number `n` with this status. */
  statusFor: { n: number; status: number } | null = null;
  /** Send other bytes of the right length for this page. */
  corrupt: number | null = null;
  onRequest: ((n: number, path: string) => void | Promise<void>) | null = null;

  constructor(pages: ServerPage[]) {
    this.pages = pages;
  }

  url(n: number, k?: number): string {
    return `/api/v1/books/${BOOK}/pages/${this.version}/${k === undefined ? n : `${n}/${k}`}?u=u&s=s`;
  }

  list = async (): Promise<ServerPageList> => {
    this.lists += 1;
    if (this.down) throw new LibraryApiError('unreachable', 'down');
    return {
      version: this.version,
      direction: 'rtl',
      pictureBook: true,
      contents: [{ label: '第一話', page: 0 }],
      pages: this.pages.map(
        (p, n): ListedPage =>
          p.kind === 'picture'
            ? {
                n,
                kind: 'picture',
                url: this.url(n),
                crc32: p.picture.crc32,
                bytes: p.picture.bytes.length
              }
            : {
                n,
                kind: 'text',
                url: this.url(n),
                crc32: p.doc.crc32,
                bytes: p.doc.bytes.length,
                chars: 3,
                shows: p.shows.map((x, k) => ({
                  url: this.url(n, k),
                  crc32: x.crc32,
                  bytes: x.bytes.length
                }))
              }
      )
    };
  };

  fetch: typeof fetch = async (input, init) => {
    const url = new URL(String(input), 'http://server');
    const path = url.pathname.split('/pages/')[1];
    this.requests.push(path);
    const count = this.requests.length;
    await this.onRequest?.(count, path);
    if (this.down) throw new TypeError('Failed to fetch');
    if (init?.signal?.aborted) throw new DOMException('aborted', 'AbortError');
    if (this.statusFor?.n === count) return new Response('{}', { status: this.statusFor.status });
    const [version, n, k] = path.split('/');
    if (version !== this.version) return new Response('{}', { status: 409 });
    const page = this.pages[+n];
    if (!page) return new Response('{}', { status: 404 });
    if (page.kind === 'text' && k === undefined) {
      return new Response(JSON.stringify({ kind: 'text', blocks: page.blocks }), {
        status: 200,
        headers: { 'Content-Type': 'application/json' }
      });
    }
    const shown =
      page.kind === 'text' ? page.shows[+k] : k === undefined ? page.picture : undefined;
    if (!shown) return new Response('{}', { status: 404 });
    const data = this.corrupt === +n ? bytesOf(shown.bytes.length, 99) : shown.bytes;
    const cut = this.cutRequest?.n === count ? this.cutRequest.after : null;
    const body = new ReadableStream<Uint8Array>({
      start(controller) {
        const send = cut ?? data.length;
        for (let i = 0; i < send; i += 150)
          controller.enqueue(data.slice(i, Math.min(send, i + 150)));
        if (cut !== null) controller.error(new TypeError('network error'));
        else controller.close();
      }
    });
    return new Response(body, { status: 200, headers: { 'Content-Type': 'image/jpeg' } });
  };
}

function setup(server: PageServer, over: Partial<PageDownloadDeps> = {}) {
  const store = freshStore();
  const finished: string[] = [];
  const logs: string[] = [];
  let now = 1000;
  const deps: PageDownloadDeps = {
    store,
    list: server.list,
    absolute: async (url) => `http://server${url}`,
    fetch: server.fetch,
    stallSeconds: () => 0,
    estimate: async () => null,
    roomWaitSeconds: () => 30,
    wait: async () => undefined,
    persist: async () => undefined,
    finished: async (book) => {
      finished.push(book.bookId);
    },
    now: () => (now += 1),
    isOnline: () => true,
    log: (message) => logs.push(message),
    ...over
  };
  const downloads = new PageDownloads(deps);
  /** What opening a book stores: its list, nothing fetched yet. */
  async function open(place: number | null = null): Promise<PictureBook> {
    const list = await server.list();
    server.lists = 0;
    const pages = storedPages(list);
    const book: PictureBook = {
      bookId: BOOK,
      localId: 7,
      title: '漫画 1',
      version: list.version,
      direction: list.direction,
      pages,
      contents: list.contents,
      ...countParts(pages, new Set()),
      complete: false,
      stoppedBy: null,
      error: null,
      bytesNeeded: null,
      place: place === null ? null : { page: place, savedAt: 1 },
      startedAt: 1,
      completedAt: null,
      listAt: 1
    };
    await store.put(book);
    return book;
  }
  return { store, downloads, deps, finished, logs, open };
}

const manga = (n: number): ServerPage[] =>
  Array.from({ length: n }, (_, i) => ({ kind: 'picture', picture: picture(i + 1) }));

const pageNumbers = (server: PageServer) =>
  server.requests.map((r) => r.split('/').slice(1).join('/'));

describe('the rules of a page list', () => {
  it('makes one part of a picture two pages show, and names a text page’s pictures', async () => {
    const same = picture(5);
    const server = new PageServer([
      { kind: 'picture', picture: picture(1) },
      { kind: 'picture', picture: same },
      { kind: 'text', doc: picture(3), blocks: [], shows: [picture(4), same] },
      { kind: 'picture', picture: same }
    ]);
    const pages = storedPages(await server.list());
    expect(pages.map((p) => p.kind)).toEqual(['picture', 'picture', 'text', 'picture']);
    expect(partsOf(pages).map((p) => p.kind)).toEqual(['p', 'p', 't', 'p']);
    // From page 2: on to the end, then back towards the start.
    expect(fetchOrder(pages, 2).map((p) => partKey(p))).toEqual(
      [pages[2].part, partsOfPage(pages[2])[1], pages[1].part, pages[0].part].map(partKey)
    );
    expect(() => storedPages({ pages: [{ n: 0, kind: 'picture' } as never] })).toThrow();
    expect(() =>
      storedPages({ pages: [{ n: 0, kind: 'film', url: 'x', crc32: 1, bytes: 1 } as never] })
    ).toThrow();
  });

  it('turns a page into the library’s fraction and back', () => {
    expect(pageFraction(0, 200)).toBe(0);
    expect(pageFraction(199, 200)).toBe(1);
    expect(pageFraction(500, 200)).toBe(1);
    expect(pageFraction(0, 1)).toBe(1);
    expect(pageFraction(0, 0)).toBe(0);
    for (const count of [2, 3, 17, 200]) {
      for (let page = 0; page < count; page++) {
        expect(pageAtFraction(pageFraction(page, count), count)).toBe(page);
      }
    }
    expect(pageAtFraction(Number.NaN, 10)).toBe(0);
    // A changed file: the same page when the page count is the same, else the same fraction.
    expect(carriedPage(57, 200, 200)).toBe(57);
    expect(carriedPage(100, 201, 101)).toBe(50);
    expect(carriedPage(199, 200, 180)).toBe(179);
    expect(carriedPage(3, 200, 0)).toBe(0);
  });

  it('finds a page’s chapter and the chapters beside it', () => {
    const contents = [
      { label: '一', page: 0 },
      { label: '二', page: 10 },
      { label: '三', page: 25 }
    ];
    expect(chapterAt(contents, 0)?.label).toBe('一');
    expect(chapterAt(contents, 24)?.label).toBe('二');
    expect(chapterAt(contents, 99)?.label).toBe('三');
    expect(chapterAt([{ label: '二', page: 10 }], 3)).toBeNull();
    expect(chapterStep(contents, 12, true)).toBe(25);
    expect(chapterStep(contents, 25, true)).toBeNull();
    expect(chapterStep(contents, 12, false)).toBe(10);
    expect(chapterStep(contents, 10, false)).toBe(0);
    expect(chapterStep(contents, 0, false)).toBeNull();
  });
});

describe('a picture book’s pages on this device', () => {
  it('fetches from the page being read on, then back, and keeps every picture as the file has it', async () => {
    const server = new PageServer(manga(6));
    const t = setup(server);
    await t.open(3);
    await t.downloads.start(BOOK);
    expect(pageNumbers(server)).toEqual(['3', '4', '5', '2', '1', '0']);
    const book = (await t.store.get(BOOK))!;
    expect(book).toMatchObject({
      complete: true,
      parts: 6,
      partsDone: 6,
      error: null,
      stoppedBy: null
    });
    expect(book.bytesDone).toBe(book.size);
    expect(t.finished).toEqual([BOOK]);
    for (let n = 0; n < 6; n++) {
      const stored = (await t.store.getPart(BOOK, book.pages[n].part)) as Blob;
      expect(stored.type).toBe('image/jpeg');
      const bytes = new Uint8Array(await stored.arrayBuffer());
      expect(Buffer.compare(bytes, (server.pages[n] as { picture: Picture }).picture.bytes)).toBe(
        0
      );
    }
    expect(read(t.downloads.views)[BOOK]).toMatchObject({
      running: false,
      book: { complete: true }
    });
    // Nothing is asked for again once the book is here.
    server.requests = [];
    await t.downloads.start(BOOK);
    expect(server.requests).toEqual([]);
  });

  it('gives the reader a page at once and shares its fetch with the download', async () => {
    const server = new PageServer(manga(4));
    const t = setup(server);
    const book = await t.open();
    // The reader asks for page 2 before any download: one request, kept here.
    const first = (await t.downloads.part(BOOK, book.pages[2].part)) as Blob;
    expect(first.size).toBe(book.pages[2].part.bytes);
    expect(pageNumbers(server)).toEqual(['2']);
    expect((await t.store.get(BOOK))!.partsDone).toBe(1);
    // Asked for again: from this device.
    await t.downloads.part(BOOK, book.pages[2].part);
    expect(pageNumbers(server)).toEqual(['2']);
    // Two askers of one page at the same moment make one request.
    await Promise.all([
      t.downloads.part(BOOK, book.pages[0].part),
      t.downloads.part(BOOK, book.pages[0].part)
    ]);
    expect(pageNumbers(server)).toEqual(['2', '0']);
    // The download takes only what is still missing.
    await t.downloads.start(BOOK, 0);
    expect(pageNumbers(server)).toEqual(['2', '0', '1', '3']);
    expect((await t.store.get(BOOK))!.complete).toBe(true);
  });

  it('follows the reader when the page being read moves', async () => {
    const server = new PageServer(manga(8));
    const t = setup(server);
    await t.open(0);
    server.onRequest = (n) => {
      if (n === 2) t.downloads.focus(BOOK, 6);
    };
    await t.downloads.start(BOOK);
    expect(pageNumbers(server)).toEqual(['0', '1', '6', '7', '5', '4', '3', '2']);
  });

  it('loses at most the page being fetched when the connection breaks, and goes on from there', async () => {
    const server = new PageServer(manga(5));
    const t = setup(server);
    await t.open(0);
    server.cutRequest = { n: 3, after: 100 };
    await t.downloads.start(BOOK);
    let book = (await t.store.get(BOOK))!;
    expect(book).toMatchObject({
      partsDone: 2,
      complete: false,
      stoppedBy: 'error',
      error: 'network'
    });
    expect(await t.store.partCount(BOOK)).toBe(2);
    expect(t.finished).toEqual([]);
    // The connection is back: only the three missing pages are asked for.
    server.cutRequest = null;
    server.requests = [];
    t.downloads.onOnline();
    await new Promise((r) => setTimeout(r, 0));
    while (t.downloads.isRunning(BOOK)) await new Promise((r) => setTimeout(r, 5));
    expect(pageNumbers(server)).toEqual(['2', '3', '4']);
    book = (await t.store.get(BOOK))!;
    expect(book).toMatchObject({ partsDone: 5, complete: true, stoppedBy: null, error: null });
  });

  it('stops when told to and continues on the next start; a user’s stop does not restart by itself', async () => {
    const server = new PageServer(manga(5));
    const t = setup(server);
    await t.open(0);
    server.onRequest = (n) => {
      if (n === 3) t.downloads.stop(BOOK);
    };
    await t.downloads.start(BOOK);
    expect((await t.store.get(BOOK))!).toMatchObject({
      partsDone: 2,
      stoppedBy: 'user',
      error: null
    });
    server.onRequest = null;
    t.downloads.onOnline();
    await new Promise((r) => setTimeout(r, 10));
    expect(t.downloads.isRunning(BOOK)).toBe(false);
    await t.downloads.start(BOOK);
    expect((await t.store.get(BOOK))!.complete).toBe(true);
  });

  it('does not start without a connection, and says the server is missing a file', async () => {
    const server = new PageServer(manga(3));
    const t = setup(server, { isOnline: () => false });
    await t.open(0);
    await t.downloads.start(BOOK);
    expect(server.requests).toEqual([]);
    expect((await t.store.get(BOOK))!).toMatchObject({ partsDone: 0, error: 'network' });

    const gone = new PageServer(manga(3));
    const u = setup(gone);
    await u.open(0);
    gone.statusFor = { n: 2, status: 404 };
    await u.downloads.start(BOOK);
    expect((await u.store.get(BOOK))!).toMatchObject({ partsDone: 1, error: 'missing' });
  });

  it('never keeps bytes that are not the picture the list names', async () => {
    const server = new PageServer(manga(3));
    const t = setup(server);
    const book = await t.open(0);
    server.corrupt = 1;
    await t.downloads.start(BOOK);
    expect((await t.store.get(BOOK))!).toMatchObject({
      partsDone: 1,
      error: 'server',
      complete: false
    });
    expect(await t.store.getPart(BOOK, book.pages[1].part)).toBeUndefined();
    await expect(t.downloads.part(BOOK, book.pages[1].part)).rejects.toBeInstanceOf(PartError);
  });

  it('keeps a text page’s words and the pictures it shows', async () => {
    const blocks: TextBlock[] = [
      { kind: 'text', level: 2, runs: ['あとがき'] },
      { kind: 'text', runs: ['読んでくれて', { rb: '有難', rt: 'ありがと' }, 'う。'] },
      { kind: 'picture', k: 0 }
    ];
    const server = new PageServer([
      ...manga(2),
      { kind: 'text', doc: picture(50), blocks, shows: [picture(51)] }
    ]);
    const t = setup(server);
    const book = await t.open(2);
    await t.downloads.start(BOOK);
    expect(pageNumbers(server)).toEqual(['2', '2/0', '1', '0']);
    expect(book.parts).toBe(4);
    const page = book.pages[2];
    expect(page.kind).toBe('text');
    expect(await t.store.getPart(BOOK, page.part)).toEqual({ blocks });
    const shown = (await t.store.getPart(BOOK, partsOfPage(page)[1])) as Blob;
    expect(shown.size).toBe(451);
    expect((await t.store.get(BOOK))!).toMatchObject({ complete: true, partsDone: 4 });
  });

  it('takes the new list when the file changed, keeps the pages that did not, and carries the place', async () => {
    const pages = manga(6);
    const server = new PageServer(pages);
    const t = setup(server);
    const before = await t.open(4);
    await t.downloads.start(BOOK);
    expect((await t.store.get(BOOK))!.complete).toBe(true);

    // The library's file is replaced: page 1 redrawn, the last two pages gone.
    server.version = 'bbbbbbbbbbbbbbbb';
    server.pages = [pages[0], { kind: 'picture', picture: picture(77) }, pages[2], pages[3]];
    server.requests = [];
    // The reader asks for a page of the old list that is not... it is here: no request.
    await t.downloads.part(BOOK, before.pages[0].part);
    expect(server.requests).toEqual([]);

    expect(await t.downloads.checkList(BOOK)).toBe(true);
    let book = (await t.store.get(BOOK))!;
    expect(book).toMatchObject({
      version: 'bbbbbbbbbbbbbbbb',
      parts: 4,
      partsDone: 3,
      complete: false
    });
    // 4 of 6 pages was 80 % of the way: the same fraction of 4 pages.
    expect(book.place?.page).toBe(pageAtFraction(pageFraction(4, 6), 4));
    // The three unchanged pictures stayed; the removed and the replaced ones are gone.
    expect(await t.store.partCount(BOOK)).toBe(3);
    await t.downloads.start(BOOK);
    expect(pageNumbers(server)).toEqual(['1']);
    book = (await t.store.get(BOOK))!;
    expect(book).toMatchObject({ complete: true, partsDone: 4 });
    expect(await t.downloads.checkList(BOOK)).toBe(false);
  });

  it('tells the reader when a page it asks for belongs to a list that is no longer the file’s', async () => {
    const pages = manga(3);
    const server = new PageServer(pages);
    const t = setup(server);
    const before = await t.open(0);
    server.version = 'cccccccccccccccc';
    server.pages = [pages[0], pages[2]];
    await expect(t.downloads.part(BOOK, before.pages[1].part)).rejects.toBeInstanceOf(
      PageListChanged
    );
    const book = (await t.store.get(BOOK))!;
    expect(book.version).toBe('cccccccccccccccc');
    expect(book.pages).toHaveLength(2);
    // The new list's pages are fetched by their new addresses.
    await t.downloads.part(BOOK, book.pages[1].part);
    expect(server.requests[server.requests.length - 1]).toBe('cccccccccccccccc/1');
  });

  it('stops before fetching when the browser says there is no room, and says how much is missing', async () => {
    const server = new PageServer(manga(4));
    const t = setup(server, { estimate: async () => ({ quota: 5000, usage: 4500 }) });
    const book = await t.open(0);
    await t.downloads.start(BOOK);
    expect(server.requests).toEqual([]);
    expect((await t.store.get(BOOK))!).toMatchObject({
      partsDone: 0,
      stoppedBy: 'error',
      error: 'space',
      bytesNeeded: book.size - 500
    });
    // The page being read still shows from the server.
    const shown = (await t.downloads.part(BOOK, book.pages[0].part)) as Blob;
    expect(shown.size).toBe(book.pages[0].part.bytes);
  });

  it('after room was made, keeps trying by itself while the browser still gives none', async () => {
    const server = new PageServer(manga(4));
    const waits: number[] = [];
    const t = setup(server, {
      wait: async (ms) => {
        waits.push(ms);
      }
    });
    await t.open(0);
    const real = t.store.putPart.bind(t.store);
    // The device is full; the room a removal made comes back two tries late.
    let full = true;
    let refused = 0;
    t.store.putPart = async (...args) => {
      if (full) {
        refused += 1;
        if (refused === 3) full = false;
        throw Object.assign(new Error('full'), { name: 'QuotaExceededError' });
      }
      return real(...args);
    };
    await t.downloads.start(BOOK);
    expect((await t.store.get(BOOK))!).toMatchObject({ error: 'space', complete: false });

    await t.downloads.startAfterRoom(BOOK);
    expect((await t.store.get(BOOK))!).toMatchObject({ complete: true, error: null });
    expect(await t.store.partCount(BOOK)).toBe(4);
    expect(waits).toEqual([500, 1000]);
    expect(t.finished).toEqual([BOOK]);
  });

  it('after room was made, stops trying once the request time has passed; nothing is removed', async () => {
    const server = new PageServer(manga(4));
    const waits: number[] = [];
    let clock = 0;
    const t = setup(server, {
      now: () => clock,
      roomWaitSeconds: () => 5,
      wait: async (ms) => {
        waits.push(ms);
        clock += ms;
      }
    });
    await t.open(0);
    t.store.putPart = async () => {
      throw Object.assign(new Error('full'), { name: 'QuotaExceededError' });
    };
    await t.downloads.startAfterRoom(BOOK);
    // 0.5 + 1 + 2 s waited; the next pause (4 s) would pass the 5 s.
    expect(waits).toEqual([500, 1000, 2000]);
    expect((await t.store.get(BOOK))!).toMatchObject({
      error: 'space',
      stoppedBy: 'error',
      complete: false
    });
  });

  it('stops when the device fills up while writing; the page still shows and nothing is removed', async () => {
    const server = new PageServer(manga(4));
    const t = setup(server);
    const book = await t.open(0);
    const real = t.store.putPart.bind(t.store);
    let writes = 0;
    t.store.putPart = async (...args) => {
      writes += 1;
      if (writes > 2) throw Object.assign(new Error('full'), { name: 'QuotaExceededError' });
      return real(...args);
    };
    await t.downloads.start(BOOK);
    const stopped = (await t.store.get(BOOK))!;
    expect(stopped).toMatchObject({
      partsDone: 2,
      stoppedBy: 'error',
      error: 'space',
      complete: false
    });
    expect(stopped.bytesNeeded).toBe(stopped.size - stopped.bytesDone);
    expect(await t.store.partCount(BOOK)).toBe(2);
    expect(t.finished).toEqual([]);
    // A page that could not be kept is still given to the reader.
    const shown = (await t.downloads.part(BOOK, book.pages[3].part)) as Blob;
    expect(shown.size).toBe(book.pages[3].part.bytes);
    expect((await t.store.get(BOOK))!.partsDone).toBe(2);
    // Room again: the next start finishes the book.
    t.store.putPart = real;
    await t.downloads.start(BOOK);
    expect((await t.store.get(BOOK))!).toMatchObject({
      complete: true,
      error: null,
      bytesNeeded: null
    });
  });

  it('removes a book’s pages and its record, also while it is downloading', async () => {
    const server = new PageServer(manga(6));
    const t = setup(server);
    await t.open(0);
    let removed: Promise<void> | undefined;
    server.onRequest = (n) => {
      if (n === 3) removed = t.downloads.remove(BOOK);
    };
    await t.downloads.start(BOOK);
    await removed;
    expect(await t.store.get(BOOK)).toBeUndefined();
    expect(await t.store.partCount(BOOK)).toBe(0);
    expect(read(t.downloads.views)[BOOK]).toEqual({ book: null, running: false });
    expect(t.finished).toEqual([]);
  });

  it('keeps the reader’s place when a part is counted at the same moment', async () => {
    const server = new PageServer(manga(3));
    const t = setup(server);
    await t.open(0);
    server.onRequest = async (n) => {
      if (n === 2) await t.store.update(BOOK, (b) => ({ ...b, place: { page: 2, savedAt: 9 } }));
    };
    await t.downloads.start(BOOK);
    expect((await t.store.get(BOOK))!).toMatchObject({
      complete: true,
      place: { page: 2, savedAt: 9 }
    });
  });

  it('carries the place saved while the server was asked for the new list', async () => {
    const pages = manga(6);
    const server = new PageServer(pages);
    const t = setup(server);
    await t.open(1);
    server.version = 'bbbbbbbbbbbbbbbb';
    const list = server.list;
    // The reader saves page 5 while the list is on its way.
    t.deps.list = async () => {
      await t.store.update(BOOK, (b) => ({ ...b, place: { page: 5, savedAt: 50 } }));
      return list();
    };
    expect(await t.downloads.checkList(BOOK)).toBe(true);
    expect((await t.store.get(BOOK))!.place).toEqual({ page: 5, savedAt: 50 });
  });

  it('fetches the page for the reader when the download it shared the fetch with is paused', async () => {
    const server = new PageServer(manga(3));
    const t = setup(server);
    const book = await t.open(0);
    let asked: Promise<unknown> | null = null;
    server.onRequest = async (n) => {
      if (n !== 1) return;
      // The reader asks for the page the download is fetching, then the user presses Pause.
      asked = t.downloads.part(BOOK, book.pages[0].part);
      await t.downloads.stop(BOOK);
    };
    await t.downloads.start(BOOK, 0);
    const value = (await asked!) as Blob;
    expect(value.size).toBe(book.pages[0].part.bytes);
    expect(pageNumbers(server)).toEqual(['0', '0']);
  });
});
