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

/** A Calibre book's cover address, or null. Never rejects. */
export function calibreCover(library: string, calibreId: number): Promise<string | null> {
  batcher ??= createCoverBatcher(async (lib, ids) => {
    const c = await client();
    if (!c) throw new Error('not connected');
    return c.bookCovers(lib, ids);
  });
  return batcher.load(library, calibreId);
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
