/**
 * @license BSD-3-Clause
 * Copyright (c) 2026, ッツ Reader Authors
 * All rights reserved.
 */

import { LibraryApiError, type LibraryApi } from '$lib/library/api';
import type { LocalBookInfo } from '$lib/library/decide-open';
import type { LibraryStore } from '$lib/library/library-db';
import type { OpenOutcome, OpenStage, OpenTarget } from '$lib/library/open-calibre-book';
import { placeAfterReturn, type LastPlace } from './last-place';
import { pageAtFraction, pageFraction, storedPages } from './page-list';
import { countParts, type PictureBook, type PictureStore } from './picture-db';
import {
  hasPictureLabel,
  onLabelAlone,
  readerFor,
  type BookReader,
  type ReaderDecision
} from './reader-choice';

/**
 * Opening a library book in the picture reader (docs/design/picture-reader.md 5.3), and
 * taking a book back out of it. Pure rules with the device's stores passed in, like
 * open-calibre-book.ts, which asks here first and goes on as before when the answer is null.
 *
 * A picture book on this device is two things: a small entry in today's `books` store (its
 * title and cover, no text, no pictures), so "On this device", "Remove from this device" and
 * Continue reading keep working through the code they use today, and its pages in the
 * picture store. Opening stores only the page list; the pages arrive as they are read and
 * in the background (page-download.ts).
 */

export interface PictureOpenDeps {
  /** The book's own "This book opens in" ('auto' when it has none). */
  reader(bookId: string): Promise<BookReader>;
  /** The rule's switch: whether "Automatic" follows the server's word on a book's pages. */
  ruleOn(): boolean;
  /** Whether the book has notes or highlights (asked only for a book the rule would move). */
  hasNotes(bookId: string): Promise<boolean>;
  pictures: Pick<PictureStore, 'get' | 'put'>;
  /** Removes the book's pages and their record (stops a running download first). */
  removePages(bookId: string): Promise<void>;
  /** Starts fetching the book's pages in the background (never throws, never awaited). */
  startDownload(bookId: string): void;
  links: Pick<LibraryStore, 'getLink' | 'putLink' | 'deleteLink'>;
  api: Pick<LibraryApi, 'book' | 'pages'>;
  getLocalBook(id: number): Promise<LocalBookInfo | undefined>;
  getLocalBookByTitle(title: string): Promise<LocalBookInfo | undefined>;
  /** A new entry of the `books` store without text or pictures; returns its id. */
  addEntry(entry: { title: string; language: string | undefined }): Promise<number>;
  /** Fetches the cover into the entry, in the background (never throws, never awaited). */
  keepCover(bookId: string, localId: number): void;
  /** Removes an entry of the `books` store with its saved place (statistics stay). */
  removeEntry(localId: number): Promise<void>;
  /** The place today's reader saved for an entry: how far (0-1) and when. Null: none. */
  textPlace(localId: number): Promise<{ fraction: number; savedAt: number } | null>;
  /** Saves a place for today's reader in an entry that has text, as a fraction of it. */
  setTextPlace(localId: number, fraction: number): Promise<void>;
  calibreLibraryUuid(libraryId: string): Promise<string | null>;
  /** The door's list (picture-door.ts). */
  noteDoor(localId: number, here: boolean): void;
  /** The page a book left the picture reader at on this device (last-place.ts). */
  lastPlace: {
    get(bookId: string): LastPlace | null;
    set(bookId: string, place: LastPlace | null): void;
  };
  now(): number;
}

/** What open-calibre-book.ts does with the answer. */
export interface PictureOpenAnswer {
  /** The book opened in the picture reader, or could not: nothing else is done. */
  outcome?: OpenOutcome;
  /** The book goes on to today's reader; called with the copy it opened. */
  afterText?(localId: number): Promise<void>;
  /**
   * The book is set back to today's reader and its entry here has no text: the id of that
   * entry, which the download fills (open-calibre-book.ts `fillingEntry`).
   */
  fillEntry?: number;
  /**
   * Today's reader did not open the book (no connection, refused, cancelled): everything is
   * as it was, and this is how the book opens in the picture reader meanwhile.
   */
  notOpened?(): Promise<OpenOutcome>;
}

const SWITCH_HINT =
  'To read it as before: on its page, open the ⋯ menu and set "Opens in" to Text reader.';

function refused(message: string): PictureOpenAnswer {
  return { outcome: { status: 'refused', message } };
}

/**
 * Where the book opens, with what is known now (reader-choice.ts `readerFor`). A text book
 * costs one local read of its own choice and, on "Automatic", the switch: its notes are read
 * only when the rule would send it to the picture reader. Never rejects: what can't be read
 * makes the answer 'unknown'.
 */
export async function decideReader(
  book: OpenTarget,
  deps: Pick<PictureOpenDeps, 'reader' | 'ruleOn' | 'hasNotes'>
): Promise<ReaderDecision> {
  return (await decide(book, deps)).decision;
}

/**
 * The decision, and how it was reached: `automatic` when the book's own choice is Automatic,
 * `unchecked` when Automatic sends it to the picture reader on the cleanup's label alone (the
 * server has not looked at its file yet: `openInPictureReader` checks it).
 */
async function decide(
  book: OpenTarget,
  deps: Pick<PictureOpenDeps, 'reader' | 'ruleOn' | 'hasNotes'>
): Promise<{ decision: ReaderDecision; automatic: boolean; unchecked: boolean }> {
  let choice: BookReader;
  try {
    choice = await deps.reader(book.id);
  } catch {
    return { decision: 'unknown', automatic: false, unchecked: false };
  }
  if (choice !== 'auto') return { decision: choice, automatic: false, unchecked: false };
  let ruleOn: boolean | null;
  try {
    ruleOn = deps.ruleOn();
  } catch {
    ruleOn = null;
  }
  const labelled = hasPictureLabel(book.tags);
  let hasNotes: boolean | null = false;
  if (
    ruleOn === true &&
    (book.pictureBook === true || (book.pictureBook === undefined && labelled === true))
  ) {
    try {
      hasNotes = await deps.hasNotes(book.id);
    } catch {
      hasNotes = null;
    }
  }
  const facts = { ruleOn, pictureBook: book.pictureBook, labelled, hasNotes };
  const decision = readerFor(choice, facts);
  return { decision, automatic: true, unchecked: decision === 'pictures' && onLabelAlone(facts) };
}

/**
 * Null: this book has nothing to do with the picture reader (every book that neither opens
 * there now nor was read in it on this device); the caller goes on exactly as before.
 */
export async function openInPictureReader(
  book: OpenTarget,
  deps: PictureOpenDeps,
  signal: AbortSignal,
  onStage: (stage: OpenStage) => void = () => {}
): Promise<PictureOpenAnswer | null> {
  const here = await deps.pictures.get(book.id);
  const { decision, automatic, unchecked } = await decide(book, deps);
  // 'unknown' (the book's switch could not be read, or "Automatic" has no word on its pages
  // yet): nothing is ever removed or fetched on a guess. A book whose pages are here opens
  // there as it did last time, any other book as it always did.
  if (!here && decision !== 'pictures') return null;
  if (here && decision === 'text') return leavePictureReader(book.id, here, deps);

  if (here) {
    const entry = await deps.getLocalBook(here.localId);
    if (entry) {
      // Already here: opens with no server. What is still missing arrives in the background.
      deps.noteDoor(here.localId, true);
      if (!here.complete && here.stoppedBy !== 'user') deps.startDownload(book.id);
      return { outcome: { status: 'opened', localId: here.localId, how: 'cached' } };
    }
    // Its entry is gone (removed by other means): the pages go too, and it is opened anew.
    await deps.removePages(book.id);
  }

  onStage({ stage: 'prepare' });
  let detail: Awaited<ReturnType<PictureOpenDeps['api']['book']>>;
  let list: Awaited<ReturnType<PictureOpenDeps['api']['pages']>>;
  try {
    [detail, list] = await Promise.all([
      deps.api.book(book.id, { signal }),
      deps.api.pages(book.id, { signal })
    ]);
  } catch (error) {
    // "Automatic" chose the picture reader and the pages can't be had now (no connection, or
    // the server cannot give them): the book opens in the text reader as it always did, from
    // its copy on this device when there is one. Nothing was changed. Only a book set to the
    // picture reader itself says why it can't open.
    if (automatic && !signal.aborted) return null;
    // The server answered that it cannot give this book's pages: say so. Anything else (no
    // connection, cancelled) is the caller's to show, as for any book.
    if (error instanceof LibraryApiError && error.kind === 'server' && !signal.aborted) {
      return refused(`The picture reader can't open this book: ${error.message}. ${SWITCH_HINT}`);
    }
    throw error;
  }
  if (signal.aborted) return { outcome: { status: 'cancelled' } };
  const pages = storedPages(list);
  // The check when a book is opened: the label sent it here, and its own file says it is no
  // picture book (no pages, a whole book in a few documents, mostly text). It stays in the
  // text reader; the server keeps that answer, so the book's row says so from then on.
  if (unchecked && (!pages.length || list.pictureBook === false)) return null;
  if (!pages.length) {
    return refused(`This book's file has no pages the picture reader can show. ${SWITCH_HINT}`);
  }

  const link = await deps.links.getLink(book.id);
  const linked = link ? await deps.getLocalBook(link.localId) : undefined;
  let localId: number;
  let title: string;
  let carried: { fraction: number; savedAt: number } | null = null;
  let textCopy = false;
  const last = deps.lastPlace.get(book.id);
  if (link && linked && linked.title === link.title) {
    // A copy from today's reader: it stays as it is until every page has arrived
    // (dropTextCopy, when the download finishes), and its saved place is carried over.
    localId = linked.id;
    title = linked.title;
    textCopy = !linked.isPlaceholder;
    carried = await deps.textPlace(localId);
  } else {
    if (link) await deps.links.deleteLink(book.id);
    title = detail.title;
    if (await deps.getLocalBookByTitle(title)) {
      return refused(
        `Another book is already on this device under the title "${title}". Books are stored ` +
          'by title, so both cannot be kept. Nothing was changed.'
      );
    }
    onStage({ stage: 'save' });
    localId = await deps.addEntry({ title, language: detail.languages?.[0] });
    const source = detail.sources.find(
      (s) => (s.kind === 'calibre' && s.calibreUuid) || s.kind === 'upload'
    );
    await deps.links.putLink({
      bookId: book.id,
      libraryId: detail.libraryId,
      calibreLibraryUuid: await deps.calibreLibraryUuid(detail.libraryId),
      calibreUuid: source?.kind === 'calibre' ? source.calibreUuid : null,
      calibreId: source?.calibreId ?? null,
      sourceKind: source?.kind === 'upload' ? 'upload' : 'calibre',
      localId,
      title,
      calibreTitle: detail.title,
      characters: 0,
      fileEtag: null,
      // No file hash: the check for changed library files never takes this entry for a copy
      // of the file (its pages follow the page list's own version instead).
      fileSha256: null,
      linkedAt: deps.now(),
      how: 'imported',
      authors: detail.authors?.map((a) => a.name).filter(Boolean) ?? [],
      ...(detail.languages ? { languages: detail.languages } : {})
    });
    deps.keepCover(book.id, localId);
  }

  const now = deps.now();
  const record: PictureBook = {
    bookId: book.id,
    localId,
    title: detail.title,
    version: list.version,
    direction: list.direction,
    pages,
    contents: list.contents ?? [],
    ...countParts(pages, new Set()),
    complete: false,
    stoppedBy: null,
    error: null,
    bytesNeeded: null,
    ...(textCopy ? { textCopy } : {}),
    // The page it left this reader at, while the text reader's place has not moved since;
    // else that place, by how far it is into the book.
    place:
      placeAfterReturn(last, carried, pages.length) ??
      (carried && carried.fraction > 0
        ? { page: pageAtFraction(carried.fraction, pages.length), savedAt: carried.savedAt }
        : null),
    startedAt: now,
    completedAt: null,
    listAt: now
  };
  await deps.pictures.put(record);
  if (last) deps.lastPlace.set(book.id, null);
  deps.noteDoor(localId, true);
  deps.startDownload(book.id);
  return { outcome: { status: 'opened', localId, how: 'imported' } };
}

/**
 * The book was read in the picture reader here and is set back. **Nothing is removed before
 * today's reader has its copy**: the download may fail (no connection), and until it worked
 * the book still opens from its pages. An entry without text is filled by the download (the
 * same entry, `fillEntry`); a copy from today's reader that was still here opens as it is.
 * Only then (`afterText`) the place is carried to that copy, when it is newer than the copy's
 * own, and the pages go.
 */
async function leavePictureReader(
  bookId: string,
  here: PictureBook,
  deps: PictureOpenDeps
): Promise<PictureOpenAnswer> {
  const entry = await deps.getLocalBook(here.localId);
  const link = await deps.links.getLink(bookId);
  const place = here.place;
  const fraction = place ? pageFraction(place.page, here.pages.length) : 0;
  return {
    ...(entry?.isPlaceholder ? { fillEntry: here.localId } : {}),
    async afterText(localId) {
      let last: LastPlace | null = null;
      if (place) {
        const own = await deps.textPlace(localId);
        if (!own || own.savedAt < place.savedAt) {
          if (fraction > 0) await deps.setTextPlace(localId, fraction);
          // The text reader can't hold a page (it counts characters): the page is
          // remembered here, for when the book comes back with that place unmoved.
          const put = await deps.textPlace(localId);
          last = {
            page: place.page,
            pageCount: here.pages.length,
            savedAt: place.savedAt,
            textFraction: put ? put.fraction : null
          };
        }
      }
      await deps.removePages(bookId);
      deps.lastPlace.set(bookId, last);
      deps.noteDoor(here.localId, false);
      if (localId !== here.localId && entry?.isPlaceholder) {
        // The copy got an entry of its own (the file's title is not the library's): the
        // one without text goes, unless something filled it meanwhile.
        const still = await deps.getLocalBook(here.localId);
        if (still?.isPlaceholder) await deps.removeEntry(here.localId);
      }
    },
    async notOpened() {
      // Today's path forgets the link of an entry without text before it downloads.
      if (link && entry && !(await deps.links.getLink(bookId))) await deps.links.putLink(link);
      if (entry) deps.noteDoor(here.localId, true);
      return { status: 'opened', localId: here.localId, how: 'cached' };
    }
  };
}
