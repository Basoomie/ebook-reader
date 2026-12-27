/**
 * @license BSD-3-Clause
 * Copyright (c) 2026, ッツ Reader Authors
 * All rights reserved.
 */

/**
 * Where book-cover.svelte gets its pictures (the cleanup pages' redesign, 2026-12-27).
 *
 * Calibre books: the rows of a list ask for their covers one by one as they are drawn; the asks
 * of one moment are sent together, one request per library (at most 200 ids each), and every
 * answer is kept for the page's life. Audiobooks: one picture per ask, a few at a time (each is
 * fetched from Audiobookshelf by the server), shared by the rows that show the same book and
 * given back (its object URL revoked) once no row shows it.
 *
 * Nothing here throws or rejects: a cover that can't be had is `null`, and the row draws its
 * plain box.
 */

/** Asks the server for the covers of some Calibre books of one library. */
export type FetchCovers = (
  library: string,
  calibreIds: number[]
) => Promise<Record<number, string | null>>;

export interface CoverBatcherOptions {
  /** Ids per request (the server takes at most 200). */
  max?: number;
  /** Runs `flush` once the asks of this moment are in. */
  schedule?: (flush: () => void) => void;
}

export interface CoverBatcher {
  /** The cover's address, or null (no cover, not in the reader, or the request failed). */
  load(library: string, calibreId: number): Promise<string | null>;
}

interface Waiting {
  resolve: (url: string | null) => void;
}

export function createCoverBatcher(
  fetchCovers: FetchCovers,
  options: CoverBatcherOptions = {}
): CoverBatcher {
  const max = Math.max(1, options.max ?? 200);
  const schedule = options.schedule ?? ((flush) => void setTimeout(flush, 20));
  const known = new Map<string, Promise<string | null>>();
  /** library → Calibre id → who waits for it. */
  let pending = new Map<string, Map<number, Waiting>>();
  let scheduled = false;

  async function send(library: string, ids: number[], waiting: Map<number, Waiting>) {
    let covers: Record<number, string | null> | null = null;
    try {
      covers = await fetchCovers(library, ids);
    } catch {
      covers = null;
    }
    for (const id of ids) {
      // A failed request is not kept: the next row that asks tries again.
      if (!covers) known.delete(`${library}\u0000${id}`);
      waiting.get(id)?.resolve(covers?.[id] ?? null);
    }
  }

  function flush() {
    scheduled = false;
    const now = pending;
    pending = new Map();
    for (const [library, waiting] of now) {
      const ids = [...waiting.keys()];
      for (let i = 0; i < ids.length; i += max) void send(library, ids.slice(i, i + max), waiting);
    }
  }

  return {
    load(library, calibreId) {
      if (!library || !Number.isSafeInteger(calibreId) || calibreId <= 0)
        return Promise.resolve(null);
      const key = `${library}\u0000${calibreId}`;
      const hit = known.get(key);
      if (hit) return hit;
      const p = new Promise<string | null>((resolve) => {
        let ofLibrary = pending.get(library);
        if (!ofLibrary) pending.set(library, (ofLibrary = new Map()));
        ofLibrary.set(calibreId, { resolve });
      });
      known.set(key, p);
      if (!scheduled) {
        scheduled = true;
        try {
          schedule(flush);
        } catch {
          flush();
        }
      }
      return p;
    }
  };
}

/** The audiobook a cover is of: its library and what the row carries of the book. */
export interface AudioCoverKey {
  library: string;
  unitKey?: string | null;
  absItemId?: string | null;
  folder?: string | null;
}

/** Fetches one audiobook's cover as an object URL (null: it has none). */
export type FetchAudioCover = (ref: AudioCoverKey) => Promise<string | null>;

export interface AudioCoverLoaderOptions {
  /** Pictures fetched at once. */
  concurrency?: number;
  /** Gives an object URL back (URL.revokeObjectURL). */
  revoke?: (url: string) => void;
  /** Runs `fn` a little later: a row drawn again at once keeps its picture. */
  later?: (fn: () => void) => void;
}

export interface AudioCoverLoader {
  /** The picture for a row; call `release` with the same ref when the row goes away. */
  acquire(ref: AudioCoverKey): Promise<string | null>;
  release(ref: AudioCoverKey): void;
}

/** One key per book: the first of item id, folder and recording that the row has. */
export function audioCoverKey(ref: AudioCoverKey): string | null {
  const what = ref.absItemId
    ? `i:${ref.absItemId}`
    : ref.folder
      ? `f:${ref.folder}`
      : ref.unitKey
        ? `u:${ref.unitKey}`
        : null;
  return what ? `${ref.library}\u0000${what}` : null;
}

export function createAudioCoverLoader(
  fetchCover: FetchAudioCover,
  options: AudioCoverLoaderOptions = {}
): AudioCoverLoader {
  const concurrency = Math.max(1, options.concurrency ?? 4);
  const revoke = options.revoke ?? ((url) => URL.revokeObjectURL(url));
  const later = options.later ?? ((fn) => void setTimeout(fn, 1000));
  const held = new Map<string, { users: number; url: Promise<string | null> }>();
  const queue: (() => void)[] = [];
  let running = 0;

  function next() {
    while (running < concurrency && queue.length) {
      running++;
      queue.shift()!();
    }
  }

  function fetchQueued(ref: AudioCoverKey): Promise<string | null> {
    return new Promise((resolve) => {
      queue.push(() => {
        let p: Promise<string | null>;
        try {
          p = fetchCover(ref);
        } catch {
          p = Promise.resolve(null);
        }
        p.catch(() => null).then((url) => {
          running--;
          resolve(url);
          next();
        });
      });
      next();
    });
  }

  return {
    acquire(ref) {
      const key = audioCoverKey(ref);
      if (!key) return Promise.resolve(null);
      let entry = held.get(key);
      if (!entry) held.set(key, (entry = { users: 0, url: fetchQueued(ref) }));
      entry.users++;
      return entry.url;
    },
    release(ref) {
      const key = audioCoverKey(ref);
      const entry = key ? held.get(key) : undefined;
      if (!key || !entry) return;
      entry.users--;
      if (entry.users > 0) return;
      later(() => {
        // Shown again meanwhile: kept.
        if (entry.users > 0 || held.get(key) !== entry) return;
        held.delete(key);
        void entry.url.then((url) => {
          if (url) revoke(url);
        });
      });
    }
  };
}
