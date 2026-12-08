/**
 * @license BSD-3-Clause
 * Copyright (c) 2026, ッツ Reader Authors
 * All rights reserved.
 */

/**
 * "Hide the Audiobook section for books in these libraries or with these tags" (user,
 * 2026-12-03; manga-library.md "After E", decisions.md "Hide the Audiobook section").
 *
 * - One global (synced) setting holding Calibre libraries (by the reader's library id) and
 *   tags. It starts empty: nothing is hidden until the user fills it in.
 * - A book in any listed library, or with any listed tag, has the book page's Audiobook
 *   section and the reader's Audiobook menu (whispersync) hidden (the user's answers of
 *   2026-12-04: section + reader menu).
 * - Never hidden: a book with a linked audiobook, one whose audio is stored on this device
 *   (so it can be removed), uploads (they have no library or tags of their own), and a book
 *   whose link couldn't be read (unknown never hides).
 */

import { bookHasTag } from '$lib/library/tag-terms';
import { writableObjectLocalStorageSubject } from '$lib/data/internal/writable-object-local-storage-subject';

export interface AudiobookHideFor {
  /** The reader's library ids (CatalogLibrary.id). */
  libraries: string[];
  /** Calibre tags, as Calibre has them. */
  tags: string[];
}

/** Global (synced). {} = never set = nothing listed. */
export const audiobookHideFor$ = writableObjectLocalStorageSubject<Partial<AudiobookHideFor>>()(
  'audiobookHideFor',
  {}
);

function cleanList(value: unknown): string[] {
  if (!Array.isArray(value)) return [];
  const out: string[] = [];
  for (const item of value) {
    if (typeof item !== 'string') continue;
    const v = item.trim();
    if (v && !out.includes(v)) out.push(v);
  }
  return out;
}

/** The stored value as two clean lists (anything else in it is ignored). */
export function normalizeHideFor(value: unknown): AudiobookHideFor {
  const v = value && typeof value === 'object' ? (value as Partial<AudiobookHideFor>) : {};
  return { libraries: cleanList(v.libraries), tags: cleanList(v.tags) };
}

/** Whether the setting lists anything (empty: nothing is ever hidden, nothing extra is read). */
export function hideForListsSomething(value: unknown): boolean {
  const { libraries, tags } = normalizeHideFor(value);
  return libraries.length > 0 || tags.length > 0;
}

export interface HideBook {
  libraryId?: string | null;
  tags?: readonly string[] | null;
  source?: 'calibre' | 'upload';
}

/** Whether the book is in a listed library or has a listed tag (uploads never). */
export function matchesHideFor(book: HideBook | null | undefined, hideFor: unknown): boolean {
  if (!book || book.source === 'upload') return false;
  const { libraries, tags } = normalizeHideFor(hideFor);
  if (book.libraryId && libraries.includes(book.libraryId)) return true;
  // One tag across languages (Q7): a tag listed by either label is the whole term.
  const own = book.tags ?? [];
  return tags.some((name) => bookHasTag(own, name));
}

export interface HideState {
  /** true: an audiobook is linked; false: none (or "No audiobook"); null: not known. */
  linked: boolean | null;
  /** Audio of this book is stored on this device. */
  audioOnDevice: boolean;
}

/** Whether the book's audiobook UI is hidden. */
export function hideAudiobook(
  book: HideBook | null | undefined,
  hideFor: unknown,
  state: HideState
): boolean {
  if (state.linked !== false || state.audioOnDevice) return false;
  return matchesHideFor(book, hideFor);
}
