/**
 * @license BSD-3-Clause
 * Copyright (c) 2026, ッツ Reader Authors
 * All rights reserved.
 */

/**
 * book-cover.svelte's own connection to the server, so a row only names its book: the covers of
 * every row on the page go through one batcher and one audiobook loader (book-cover-loader.ts),
 * made on the first ask from the device's library connection.
 */
import { CleanupApi } from '$lib/cleanup/cleanup-api';
import { getLibraryStore } from '$lib/library/library-db';
import { libraryRequestTimeoutSeconds$ } from '$lib/library/settings';
import {
  createAudioCoverLoader,
  createCoverBatcher,
  type AudioCoverKey,
  type AudioCoverLoader,
  type CoverBatcher
} from './book-cover-loader';

let api: Promise<CleanupApi | null> | null = null;

function client(): Promise<CleanupApi | null> {
  api ??= (async () => {
    try {
      const connection = await getLibraryStore().getConnection();
      if (!connection) return null;
      const timeout = Math.max(0, Number(libraryRequestTimeoutSeconds$.getValue()) || 0);
      return new CleanupApi(connection.serverUrl, connection.token, timeout);
    } catch {
      return null;
    }
  })();
  return api;
}

let batcher: CoverBatcher | null = null;
let audio: AudioCoverLoader | null = null;
/** The reader's book of each Calibre book the covers were asked for (the same answer). */
const readerBooks = new Map<string, string | null>();

/** A Calibre book's cover address, or null. Never rejects. */
export function calibreCover(library: string, calibreId: number): Promise<string | null> {
  batcher ??= createCoverBatcher(async (lib, ids) => {
    const c = await client();
    if (!c) throw new Error('not connected');
    const found = await c.bookLookup(lib, ids);
    for (const id of ids) readerBooks.set(`${lib}\u0000${id}`, found.books[id] ?? null);
    return found.covers;
  });
  return batcher.load(library, calibreId);
}

/**
 * The reader's book of a Calibre book (for "Open in the library"), or null: not in the reader,
 * missing, or the look-up failed. It rides on the cover's look-up: no request of its own.
 * Never rejects.
 */
export async function calibreReaderBook(
  library: string,
  calibreId: number
): Promise<string | null> {
  await calibreCover(library, calibreId);
  return readerBooks.get(`${library}\u0000${calibreId}`) ?? null;
}

function audioLoader(): AudioCoverLoader {
  audio ??= createAudioCoverLoader(async (ref) => {
    const c = await client();
    return c ? c.audioCover(ref, ref.library) : null;
  });
  return audio;
}

/** An audiobook's cover as an object URL, or null. Never rejects; pair with `releaseAudioCover`. */
export function acquireAudioCover(ref: AudioCoverKey): Promise<string | null> {
  return audioLoader().acquire(ref);
}

export function releaseAudioCover(ref: AudioCoverKey): void {
  audioLoader().release(ref);
}
