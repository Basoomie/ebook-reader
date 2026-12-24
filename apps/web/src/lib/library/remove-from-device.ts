/**
 * @license BSD-3-Clause
 * Copyright (c) 2026, ッツ Reader Authors
 * All rights reserved.
 */

import { confirmDestructive } from '$lib/confirm/confirm';
import { removeFromDeviceCopy } from '$lib/confirm/confirm-copy';
import { database } from '$lib/data/store';
import { formatBytes } from '$lib/diagnostics/diagnostics-text';
import { localIdsOfBook } from '$lib/library/device-books';
import { getLibraryStore } from '$lib/library/library-db';

/**
 * WP15e "Remove from this device" (a book's ⋮ menu and its details page; replaces the
 * old Book Manager's delete). Asks first, then removes the book's copy on this device
 * with its bookmark and whispersync's rows (database.removeBookFromDevice) and updates
 * this device's list for "On this device". The library link is kept: opening the book
 * again downloads a fresh copy (decide-open treats a link without its copy as stale).
 * Nothing on the server changes.
 */

/** Whether a library book has a copy on this device. Never rejects. */
export async function isOnThisDevice(bookId: string): Promise<boolean> {
  try {
    const [links, keys] = await Promise.all([
      getLibraryStore().getAllLinks(),
      database.db.then((db) => db.getAllKeys('data'))
    ]);
    return localIdsOfBook(links, new Set(keys), bookId).length > 0;
  } catch {
    return false;
  }
}

/**
 * Resolves to true when the copy was removed, false when there was none or the user
 * said no. Rejects when the removal failed (the caller shows the message).
 */
export async function removeFromThisDevice(book: { id: string; title: string }): Promise<boolean> {
  const [links, keys] = await Promise.all([
    getLibraryStore().getAllLinks(),
    database.db.then((db) => db.getAllKeys('data'))
  ]);
  const localIds = localIdsOfBook(links, new Set(keys), book.id);
  if (!localIds.length) return false;

  // Season 2 Phase 9: the book's downloaded audio goes with it (decided 2026-11-14).
  const { storedAudio } = await import('$lib/audio/offline/audio-offline');
  const audio = await storedAudio(book.id);
  const confirmed = await confirmDestructive({
    ...removeFromDeviceCopy(book.title, audio ? formatBytes(audio.size) : undefined),
    testid: 'remove-device-confirm',
    confirmTestid: 'remove-device-confirm-button'
  });
  if (!confirmed) return false;
  await removeCopies(book.id, localIds, !!audio);
  return true;
}

/**
 * The words of the question `removeFromThisDevice` asks, for a place that asks it inside a
 * dialog of its own (the picture reader's "Room on this device").
 */
export async function removeFromDeviceQuestion(book: { id: string; title: string }) {
  const { storedAudio } = await import('$lib/audio/offline/audio-offline');
  const audio = await storedAudio(book.id);
  return removeFromDeviceCopy(book.title, audio ? formatBytes(audio.size) : undefined);
}

/**
 * Removes the book from this device without asking: for a caller that has asked already.
 * Resolves to false when the book has no copy here. Rejects when the removal failed.
 */
export async function removeFromThisDeviceNow(book: { id: string }): Promise<boolean> {
  const [links, keys] = await Promise.all([
    getLibraryStore().getAllLinks(),
    database.db.then((db) => db.getAllKeys('data'))
  ]);
  const localIds = localIdsOfBook(links, new Set(keys), book.id);
  if (!localIds.length) return false;
  const { storedAudio } = await import('$lib/audio/offline/audio-offline');
  await removeCopies(book.id, localIds, !!(await storedAudio(book.id)));
  return true;
}

async function removeCopies(bookId: string, localIds: number[], audio: boolean): Promise<void> {
  const book = { id: bookId };
  for (const localId of localIds) {
    await database.removeBookFromDevice(localId);
  }
  if (audio) {
    const { removeAudio } = await import('$lib/audio/offline/audio-offline');
    await removeAudio(book.id);
  }
  // Picture reader: the book's pages go with it (never rejects; a book without pages: nothing).
  const { removePictureBook } = await import('$lib/picture-reader/picture-books');
  await removePictureBook(book.id);
  // Season 2 §2: the offline Library lists only books on this device (never rejects).
  try {
    const { removeOfflineCopy } = await import('$lib/library/offline/offline-source');
    await removeOfflineCopy(book.id);
  } catch {
    // The next refresh deletes it.
  }
  // Before the caller reloads a list that uses on:device (publishDeviceBooks never rejects).
  try {
    const { publishDeviceBooks } = await import('$lib/sync/sync-service');
    await publishDeviceBooks();
  } catch {
    // The next app start publishes the list again.
  }
}
