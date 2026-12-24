/**
 * @license BSD-3-Clause
 * Copyright (c) 2026, ッツ Reader Authors
 * All rights reserved.
 */

import type { BehaviorSubject } from 'rxjs';
import type { BooksDbBookmarkData } from '$lib/data/database/books-db/versions/books-db';

export interface AutoScroller {
  wasAutoScrollerEnabled$: BehaviorSubject<boolean>;
  toggle: () => void;
  off: () => void;
}

export interface BookmarkManager {
  formatBookmarkData: (
    bookId: number,
    customReadingPointScrollOffset: number
  ) => BooksDbBookmarkData;

  formatBookmarkDataByRange: (
    bookId: number,
    customReadingPointRange: Range | undefined
  ) => BooksDbBookmarkData;

  scrollToBookmark: (
    bookmarkData: BooksDbBookmarkData,
    customReadingPointScrollOffset?: number
  ) => void;

  /**
   * WP11a: counted characters before the part of the book on the page (paginated mode
   * shows one section at a time); absent = the whole book is on the page.
   */
  sectionStartCount?: () => number;
}

export interface PageManager {
  nextPage: () => void;

  prevPage: () => void;

  updateSectionDataByOffset: (offset: number) => void;

  /**
   * A page turn the user made (a tap, key, swipe, drag or the wheel), at `y` px down the
   * screen: shows the page curl when it is on. Absent: turn with nextPage / prevPage.
   */
  turnByUser?: (step: 1 | -1, y?: number) => void;

  /** The drag that just ended was the page curl's: it turned the page, or put it back. */
  dragTaken?: () => boolean;
}

/** A page turn the user made, in either reader. */
export function turnPageByUser(manager: PageManager | undefined, step: 1 | -1, y?: number) {
  if (manager?.turnByUser) {
    manager.turnByUser(step, y);
  } else if (step === 1) {
    manager?.nextPage();
  } else {
    manager?.prevPage();
  }
}
