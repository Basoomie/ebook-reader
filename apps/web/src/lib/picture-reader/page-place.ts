/**
 * @license BSD-3-Clause
 * Copyright (c) 2026, ッツ Reader Authors
 * All rights reserved.
 */

import { bookStateFrom, positionReadThroughId } from '$lib/sync/book-state';
import { positionRecordId } from '$lib/sync/record-position';
import type { SyncEngine } from '$lib/sync/sync-engine';
import { clampPage, pageAtFraction, pageFraction } from './page-list';

/**
 * A picture book's place (docs/design/picture-reader.md 5.4): a page. It is kept on this
 * device with the book (`PictureBook.place`) and sent as the same `position` record a text
 * book's place is, with `page` and `pageCount` beside the fraction the library already
 * shows. `charPos` stays 0: these books have no character count.
 */
export async function recordPagePosition(
  engine: SyncEngine,
  bookId: string,
  page: number,
  pageCount: number
): Promise<boolean> {
  if (pageCount < 1) return false;
  const at = clampPage(page, pageCount);
  return engine.put(
    'position',
    positionRecordId(bookId, engine.deviceId),
    {
      charPos: 0,
      progress: pageFraction(at, pageCount),
      readThroughId: positionReadThroughId(bookStateFrom(bookId, await engine.getForBook(bookId))),
      page: at,
      pageCount
    },
    { bookId }
  );
}

/**
 * The page a `position` record points at in a book of `pageCount` pages: its own page when it
 * was saved for the same page count, else the same fraction of the book (a place saved in the
 * text reader, or for another file of the book). Null when the record can't tell.
 */
export function pageOfPosition(
  data: Record<string, unknown> | null | undefined,
  pageCount: number
): number | null {
  if (!data || pageCount < 1) return null;
  const { page, pageCount: count, progress } = data;
  if (
    typeof page === 'number' &&
    Number.isInteger(page) &&
    page >= 0 &&
    typeof count === 'number' &&
    count === pageCount
  ) {
    return clampPage(page, pageCount);
  }
  if (typeof progress === 'number' && Number.isFinite(progress)) {
    return pageAtFraction(progress, pageCount);
  }
  return null;
}
