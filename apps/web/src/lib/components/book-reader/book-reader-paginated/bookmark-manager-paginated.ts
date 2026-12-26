/**
 * @license BSD-3-Clause
 * Copyright (c) 2026, ッツ Reader Authors
 * All rights reserved.
 */

import {
  filter,
  take,
  takeWhile,
  type BehaviorSubject,
  type Observable,
  type Subscription
} from 'rxjs';

import type { BookmarkManager } from '$lib/components/book-reader/types';
import type { BooksDbBookmarkData } from '$lib/data/database/books-db/versions/books-db';
import type { PageManagerPaginated } from './page-manager-paginated';
import type { SectionCharacterStatsCalculator } from './section-character-stats-calculator';

export class BookmarkManagerPaginated implements BookmarkManager {
  private waiting: Subscription | undefined;

  constructor(
    private calculator: SectionCharacterStatsCalculator,
    private pageManager: PageManagerPaginated,
    private sectionReady$: Observable<SectionCharacterStatsCalculator>,
    private sectionIndex$: BehaviorSubject<number>,
    private setIntendedCharCount: (count: number) => void
  ) {}

  scrollToBookmark(bookmarkData: BooksDbBookmarkData) {
    const charCount = bookmarkData.exploredCharCount;
    if (!charCount) return;

    const index = this.calculator.getSectionIndexByCharCount(charCount);

    const scroll = (calc: SectionCharacterStatsCalculator) => {
      const scrollPos = calc.getScrollPosByCharCount(charCount);
      this.pageManager.scrollTo(scrollPos, false);
      this.setIntendedCharCount(charCount);
    };

    // A newer place replaces one still waiting for its section.
    this.waiting?.unsubscribe();
    this.waiting = undefined;

    const entered = this.sectionIndex$.getValue() === index;

    if (entered && this.calculator.currentSectionIndex === index) {
      scroll(this.calculator);
      return;
    }

    // A window that changes size sends "ready" for the section still drawn. Scrolling then used
    // up the only try, and the book opened at the start of the right section (2026-12-26).
    this.waiting = this.sectionReady$
      .pipe(
        takeWhile(() => this.sectionIndex$.getValue() === index),
        filter((readyCalc) => readyCalc.currentSectionIndex === index),
        take(1)
      )
      .subscribe(scroll);

    if (!entered) this.sectionIndex$.next(index);
  }

  /** WP11a: counted characters before the section on the page. */
  sectionStartCount() {
    return this.calculator.getSectionStartCount();
  }

  formatBookmarkData(bookId: number): BooksDbBookmarkData {
    return this.formatBookmarkDataByRange(bookId, undefined);
  }

  formatBookmarkDataByRange(
    bookId: number,
    customReadingPointRange: Range | undefined
  ): BooksDbBookmarkData {
    const exploredCharCount = this.calculator.calcExploredCharCount(customReadingPointRange);
    const bookCharCount = this.calculator.charCount;

    return {
      dataId: bookId,
      exploredCharCount,
      progress: exploredCharCount / bookCharCount,
      lastBookmarkModified: new Date().getTime()
    };
  }
}
