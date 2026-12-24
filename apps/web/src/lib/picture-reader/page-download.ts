/**
 * @license BSD-3-Clause
 * Copyright (c) 2026, ッツ Reader Authors
 * All rights reserved.
 */

import { writable, type Readable } from 'svelte/store';
import { LibraryApiError } from '$lib/library/api';
import {
  carriedPage,
  fetchOrder,
  partKey,
  storedPages,
  type Part,
  type ServerPageList,
  type TextBlock,
  type TextRun
} from './page-list';
import type { PageCopyError, PictureBook, PictureStore, StoredPart } from './picture-db';

/**
 * A picture book's pages on this device (docs/design/picture-reader.md 5.3).
 *
 * - `part` gives the reader one part at once: from this device when it is here, else from
 *   the server, and keeps it. The first page shows before anything else has arrived.
 * - `start` fetches every other part in the background, from the page being read onwards,
 *   one part at a time, until the whole book is here. Each part and the record that counts
 *   it are stored in one transaction, so a stop (lost connection, the app closed, the phone
 *   asleep) loses at most one part, and the next start goes on from there.
 * - A part's address carries the page list's version: a file replaced on the server answers
 *   409, the list is taken again, and parts whose checksum and size are the same stay.
 *
 * Lives for the whole app session (not the reader page), so a download keeps going while the
 * user moves around the app. Never deletes a book by itself: when the device is full the
 * download stops and says so (decided by the user, design 1.12).
 */

export interface PageDownloadDeps {
  store: PictureStore;
  /** The book's page list, fresh from the server (throws when it can't be reached). */
  list(bookId: string, signal?: AbortSignal): Promise<ServerPageList>;
  /** The server address in front of a part's relative address. */
  absolute(url: string): Promise<string>;
  fetch: typeof fetch;
  /** A part fails when no bytes arrive for this long (the library request time; 0 = never). */
  stallSeconds(): number;
  /** Free room as the browser says, or null when it can't say (then writing finds out). */
  estimate(): Promise<{ quota: number; usage: number } | null>;
  /**
   * After room was made on the device, how long a download that still finds none keeps
   * trying by itself (the library request time; a browser may give room back a moment
   * after a removal, and on a plain http address it cannot be asked).
   */
  roomWaitSeconds(): number;
  /** Waits between those tries (the tests wait for nothing). */
  wait?(ms: number): Promise<void>;
  /** Asks for persistent storage (the user's setting decides; never throws). */
  persist(): Promise<void>;
  /** After every part of a book arrived (never throws). */
  finished(book: PictureBook): Promise<void>;
  now(): number;
  isOnline(): boolean;
  log(message: string): void;
}

export interface PageCopyView {
  /** What is stored (null: the book is not on this device). */
  book: PictureBook | null;
  /** A download of this book is running in this tab. */
  running: boolean;
}

/** The book's file changed on the server; the list was taken again. Read the book anew. */
export class PageListChanged extends Error {
  constructor() {
    super('The book changed on the server');
  }
}

/** A part could not be fetched. */
export class PartError extends Error {
  constructor(readonly reason: PageCopyError | 'changed') {
    super(reason);
  }
}

const EMPTY: PageCopyView = { book: null, running: false };

function isQuotaError(error: unknown): boolean {
  const name = (error as { name?: string } | null)?.name;
  return name === 'QuotaExceededError' || name === 'NS_ERROR_DOM_QUOTA_REACHED';
}

function reasonOf(error: unknown): PageCopyError {
  if (error instanceof PartError) return error.reason === 'changed' ? 'server' : error.reason;
  if (error instanceof LibraryApiError) {
    if (error.kind === 'unreachable' || error.kind === 'timeout') return 'network';
    if (error.status === 404 || error.status === 410) return 'missing';
  }
  return 'server';
}

let crcTable: Uint32Array | undefined;

/** CRC-32 as a ZIP records it. */
export function crc32Of(bytes: Uint8Array): number {
  if (!crcTable) {
    crcTable = new Uint32Array(256);
    for (let n = 0; n < 256; n++) {
      let c = n;
      for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
      crcTable[n] = c >>> 0;
    }
  }
  let crc = 0xffffffff;
  for (let i = 0; i < bytes.length; i++) crc = crcTable[(crc ^ bytes[i]) & 0xff] ^ (crc >>> 8);
  return (crc ^ 0xffffffff) >>> 0;
}

function textBlocksOf(body: unknown): TextBlock[] {
  const blocks = (body as { blocks?: unknown } | null)?.blocks;
  if (!Array.isArray(blocks)) throw new PartError('server');
  const out: TextBlock[] = [];
  for (const block of blocks as Record<string, unknown>[]) {
    if (block?.kind === 'picture' && typeof block.k === 'number') {
      out.push({ kind: 'picture', k: block.k });
    } else if (block?.kind === 'text' && Array.isArray(block.runs)) {
      const runs: TextRun[] = [];
      for (const run of block.runs as unknown[]) {
        if (typeof run === 'string') {
          runs.push(run);
          continue;
        }
        const ruby = run as { rb?: unknown; rt?: unknown } | null;
        if (typeof ruby?.rb === 'string' && typeof ruby.rt === 'string') {
          runs.push({ rb: ruby.rb, rt: ruby.rt });
        }
      }
      const level = typeof block.level === 'number' ? { level: block.level } : {};
      out.push({ kind: 'text', ...level, runs });
    }
  }
  return out;
}

interface Run {
  controller: AbortController;
  stop: boolean;
  /** The page the fetch order starts at. */
  from: number;
}

export class PageDownloads {
  private readonly views$ = writable<Record<string, PageCopyView>>({});
  private readonly runs = new Map<string, Run>();
  /** Parts being fetched now, by book and part: the reader and the download share one fetch. */
  private readonly fetching = new Map<string, Promise<StoredPart>>();
  /** Books whose download stopped because the connection was lost (continue when online). */
  private readonly networkStopped = new Set<string>();

  constructor(private readonly deps: PageDownloadDeps) {}

  /** Every book's view (the book page and the reader read their own). */
  get views(): Readable<Record<string, PageCopyView>> {
    return this.views$;
  }

  private setView(bookId: string, view: Partial<PageCopyView>): void {
    this.views$.update((all) => ({ ...all, [bookId]: { ...(all[bookId] ?? EMPTY), ...view } }));
  }

  isRunning(bookId: string): boolean {
    return this.runs.has(bookId);
  }

  /** Reads what is stored for the book into its view. */
  async refresh(bookId: string): Promise<PictureBook | null> {
    const book = (await this.deps.store.get(bookId)) ?? null;
    this.setView(bookId, { book, running: this.runs.has(bookId) });
    return book;
  }

  /**
   * Fetches what the book still lacks, starting at page `from` (default: its saved place).
   * Resolves when the run ends: finished, stopped by the user, or stopped by a problem
   * (kept on the book's record).
   */
  async start(bookId: string, from?: number): Promise<void> {
    const running = this.runs.get(bookId);
    if (running) {
      if (from !== undefined) running.from = from;
      return;
    }
    const run: Run = { controller: new AbortController(), stop: false, from: from ?? -1 };
    this.runs.set(bookId, run);
    this.networkStopped.delete(bookId);
    this.setView(bookId, { running: true });
    try {
      await this.download(bookId, run);
    } catch (error) {
      this.deps.log(`Picture books: ${(error as Error)?.message ?? error}`);
    } finally {
      this.runs.delete(bookId);
      await this.refresh(bookId).catch(() => undefined);
    }
  }

  /**
   * Room was just made on this device (a book removed from it): the waiting download goes
   * on by itself. While it still stops for lack of room it is tried again, at growing
   * pauses, for `roomWaitSeconds`; after that it waits for "Try again" or the book's next
   * opening, as before.
   */
  async startAfterRoom(bookId: string): Promise<void> {
    const until = this.deps.now() + Math.max(0, this.deps.roomWaitSeconds()) * 1000;
    const wait = this.deps.wait ?? ((ms: number) => new Promise<void>((r) => setTimeout(r, ms)));
    let pause = 0;
    for (;;) {
      await this.start(bookId);
      // Another start of this book may be the one running.
      await this.waitFor(bookId);
      const book = await this.deps.store.get(bookId);
      if (!book || book.complete || book.error !== 'space') return;
      pause = pause ? Math.min(pause * 2, 8000) : 500;
      if (this.deps.now() + pause > until) return;
      await wait(pause);
    }
  }

  /** The page being read moved: the running download goes on from there. */
  focus(bookId: string, page: number): void {
    const run = this.runs.get(bookId);
    if (run) run.from = page;
  }

  /** Stops a running download; what is stored stays, and the next start continues. */
  stop(bookId: string): void {
    const run = this.runs.get(bookId);
    if (!run) return;
    run.stop = true;
    run.controller.abort();
  }

  /** Removes the book's pages from this device (stops a running download first). */
  async remove(bookId: string): Promise<void> {
    this.networkStopped.delete(bookId);
    if (this.runs.has(bookId)) {
      this.stop(bookId);
      await this.waitFor(bookId);
    }
    await this.deps.store.delete(bookId);
    this.setView(bookId, { book: null, running: false });
  }

  /** The connection is back: continue the downloads it stopped (not those the user stopped). */
  onOnline(): void {
    for (const bookId of [...this.networkStopped]) void this.start(bookId);
  }

  private async waitFor(bookId: string): Promise<void> {
    while (this.runs.has(bookId)) await new Promise((r) => setTimeout(r, 20));
  }

  /**
   * One part for showing now: from this device, else from the server (kept here when there
   * is room). Throws PageListChanged when the book's file changed (the list is new: read the
   * book again), PartError otherwise.
   */
  async part(bookId: string, part: Part): Promise<StoredPart> {
    const stored = await this.deps.store.getPart(bookId, part);
    if (stored !== undefined) return stored;
    // The background download may be fetching this very part: its fetch is shared, and it
    // ends when that download is paused or stopped. The page is then fetched for itself.
    const shared = this.fetching.has(`${bookId}|${partKey(part)}`);
    try {
      try {
        return await this.fetchPart(bookId, part);
      } catch (error) {
        if (!(shared && error instanceof PartError && error.reason === 'network')) throw error;
        return await this.fetchPart(bookId, part);
      }
    } catch (error) {
      if (error instanceof PartError && error.reason === 'changed') {
        if (await this.checkList(bookId).catch(() => false)) throw new PageListChanged();
      }
      throw error;
    }
  }

  /**
   * Asks the server for the book's list and, when it is another version, stores it: parts
   * the new list still names stay, and the place is carried over (the same page when the
   * page count is the same, else the same fraction). Resolves to whether the list changed.
   * Throws when the server can't be asked.
   */
  async checkList(bookId: string, signal?: AbortSignal): Promise<boolean> {
    const book = await this.deps.store.get(bookId);
    if (!book) return false;
    const list = await this.deps.list(bookId, signal);
    if (list.version === book.version) {
      // Same pages: only the addresses are taken again (their signature may be a new one).
      const pages = storedPages(list);
      const next = await this.deps.store.update(bookId, (b) =>
        b.version === list.version ? { ...b, pages, listAt: this.deps.now() } : b
      );
      if (next) this.setView(bookId, { book: next });
      return false;
    }
    const pages = storedPages(list);
    const next = await this.deps.store.replaceList(
      bookId,
      {
        version: list.version,
        direction: list.direction,
        pages,
        contents: list.contents ?? [],
        listAt: this.deps.now()
      },
      // From the record as it is when the list is stored: a place saved while the server
      // was asked is the one carried.
      (now) =>
        now.place
          ? { ...now.place, page: carriedPage(now.place.page, now.pages.length, pages.length) }
          : null
    );
    if (next) this.setView(bookId, { book: next });
    return true;
  }

  private fetchPart(bookId: string, part: Part, outer?: AbortSignal): Promise<StoredPart> {
    const key = `${bookId}|${partKey(part)}`;
    const under = this.fetching.get(key);
    if (under) return under;
    const work = (async () => {
      const value = await this.fromServer(part, outer);
      try {
        const book = await this.deps.store.putPart(bookId, part, value);
        if (book) this.setView(bookId, { book });
      } catch (error) {
        // No room: the page still shows (read from the server), it is only not kept.
        if (!isQuotaError(error)) throw error;
        await this.noRoom(bookId);
      }
      return value;
    })();
    this.fetching.set(key, work);
    return work.finally(() => this.fetching.delete(key));
  }

  private async noRoom(bookId: string): Promise<void> {
    const next = await this.deps.store.update(bookId, (b) => ({
      ...b,
      stoppedBy: 'error',
      error: 'space',
      bytesNeeded: Math.max(0, b.size - b.bytesDone)
    }));
    if (next) this.setView(bookId, { book: next });
    this.runs.get(bookId)?.controller.abort();
    const run = this.runs.get(bookId);
    if (run) run.stop = true;
  }

  private async fromServer(part: Part, outer?: AbortSignal): Promise<StoredPart> {
    const controller = new AbortController();
    const abort = () => controller.abort();
    outer?.addEventListener('abort', abort);
    if (outer?.aborted) controller.abort();
    const stallMs = Math.max(0, this.deps.stallSeconds()) * 1000;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const arm = () => {
      if (!stallMs) return;
      clearTimeout(timer);
      timer = setTimeout(abort, stallMs);
    };
    try {
      arm();
      let response: Response;
      try {
        response = await this.deps.fetch(await this.deps.absolute(part.url), {
          signal: controller.signal
        });
      } catch {
        throw new PartError('network');
      }
      if (response.status === 409) throw new PartError('changed');
      if (response.status === 404 || response.status === 410) throw new PartError('missing');
      if (response.status !== 200) throw new PartError('server');
      if (part.kind === 't') {
        let body: unknown;
        try {
          body = await response.json();
        } catch {
          throw new PartError('network');
        }
        return { blocks: textBlocksOf(body) };
      }
      const bytes = new Uint8Array(part.bytes);
      let offset = 0;
      const reader = response.body?.getReader();
      try {
        if (reader) {
          for (;;) {
            const { done, value } = await reader.read();
            if (done) break;
            arm();
            if (offset + value.byteLength > part.bytes) throw new PartError('server');
            bytes.set(value, offset);
            offset += value.byteLength;
          }
        } else {
          const all = new Uint8Array(await response.arrayBuffer());
          if (all.byteLength > part.bytes) throw new PartError('server');
          bytes.set(all);
          offset = all.byteLength;
        }
      } catch (error) {
        if (error instanceof PartError) throw error;
        throw new PartError('network');
      }
      // A body cut short is a lost connection: the part is fetched again.
      if (offset !== part.bytes) throw new PartError('network');
      // Not the picture the list names: never kept as that page.
      if (crc32Of(bytes) !== part.crc32) throw new PartError('server');
      const type = response.headers.get('Content-Type') ?? '';
      return new Blob([bytes as Uint8Array<ArrayBuffer>], /^image\//i.test(type) ? { type } : {});
    } finally {
      clearTimeout(timer);
      outer?.removeEventListener('abort', abort);
    }
  }

  private async stopWith(
    bookId: string,
    error: PageCopyError,
    bytesNeeded: number | null = null
  ): Promise<void> {
    if (error === 'network') this.networkStopped.add(bookId);
    await this.deps.store.update(bookId, (b) => ({ ...b, stoppedBy: 'error', error, bytesNeeded }));
  }

  private async download(bookId: string, run: Run): Promise<void> {
    const { deps } = this;
    let book = await deps.store.get(bookId);
    if (!book) return;
    if (!deps.isOnline()) return this.stopWith(bookId, 'network');

    // The file may have changed since the list was stored.
    try {
      await this.checkList(bookId, run.controller.signal);
    } catch (error) {
      if (run.stop) return;
      return this.stopWith(bookId, reasonOf(error));
    }
    book = await deps.store.get(bookId);
    if (!book) return;

    let stored = await deps.store.storedKeys(bookId);
    const missing = () => fetchOrder(book!.pages, from()).find((p) => !stored.has(partKey(p)));
    const from = () => (run.from >= 0 ? run.from : (book!.place?.page ?? 0));
    if (!missing()) return this.complete(bookId);

    const remaining = Math.max(0, book.size - book.bytesDone);
    const room = await deps.estimate().catch(() => null);
    if (room && room.quota - room.usage < remaining) {
      return this.stopWith(bookId, 'space', remaining - Math.max(0, room.quota - room.usage));
    }
    await deps.persist().catch(() => undefined);
    book = (await deps.store.update(bookId, (b) => ({
      ...b,
      stoppedBy: null,
      error: null,
      bytesNeeded: null
    })))!;
    if (!book) return;
    this.setView(bookId, { book });

    for (;;) {
      if (run.stop) break;
      const next = missing();
      if (!next) break;
      try {
        await this.fetchPart(bookId, next, run.controller.signal);
        stored.add(partKey(next));
      } catch (error) {
        if (run.stop) break;
        if (error instanceof PartError && error.reason === 'changed') {
          // Another file now: take its list and go on with what it still lacks.
          try {
            await this.checkList(bookId, run.controller.signal);
          } catch (again) {
            if (run.stop) break;
            return this.stopWith(bookId, reasonOf(again));
          }
        } else {
          return this.stopWith(bookId, reasonOf(error));
        }
      }
      const now = await deps.store.get(bookId);
      // Removed meanwhile.
      if (!now) return;
      if (now.version !== book.version) stored = await deps.store.storedKeys(bookId);
      book = now;
      // The device filled up while a part was being kept (noRoom stops the run).
      if (book.error === 'space') return;
    }

    if (run.stop) {
      const quota = (await deps.store.get(bookId))?.error === 'space';
      if (!quota) await deps.store.update(bookId, (b) => ({ ...b, stoppedBy: 'user' }));
      return;
    }
    await this.complete(bookId);
  }

  private async complete(bookId: string): Promise<void> {
    const book = await this.deps.store.update(bookId, (b) => ({
      ...b,
      complete: true,
      completedAt: b.completedAt ?? this.deps.now(),
      stoppedBy: null,
      error: null,
      bytesNeeded: null
    }));
    if (!book) return;
    this.setView(bookId, { book });
    await this.deps.finished(book).catch(() => undefined);
  }
}
