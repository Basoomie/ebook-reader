/**
 * @license BSD-3-Clause
 * Copyright (c) 2026, ッツ Reader Authors
 * All rights reserved.
 */

import { Observable, take, type Subject, type BehaviorSubject } from 'rxjs';
import {
  sectionProgress$,
  sectionList$,
  type SectionWithProgress
} from '$lib/components/book-reader/book-toc/book-toc';
import type { PageManager } from '../types';

export class PageManagerPaginated implements PageManager {
  private translateX = 0;

  /** The page curl is showing another page of the section (see peek). */
  private beforePeek: { scrollPos: number; transform: string } | undefined;

  /** Set by the reader: the user's own page turns, with the page curl when it is on. */
  turnByUser: ((step: 1 | -1, y?: number) => void) | undefined;

  dragTaken: (() => boolean) | undefined;

  /** Set by the reader: the page is about to move. */
  beforeMove: (() => void) | undefined;

  private sectionData: Map<string, SectionWithProgress> = new Map();

  constructor(
    private contentEl: HTMLElement,
    private scrollEl: HTMLElement,
    private sections: Element[],
    private sectionIndex$: BehaviorSubject<number>,
    private virtualScrollPos$: BehaviorSubject<number>,
    private width: number,
    private height: number,
    private pageGap: number,
    private verticalMode: boolean,
    private pageChange$: Subject<boolean>,
    private sectionRenderComplete$: Subject<number>
  ) {
    sectionList$.pipe(take(1)).subscribe((entries) => {
      if (!entries.length) {
        return;
      }

      entries.forEach((section) => {
        this.sectionData.set(section.reference, { ...section, progress: 0 });
      });

      sectionProgress$.next(this.sectionData);
    });
  }

  nextPage() {
    this.flipPage(1);
  }

  prevPage() {
    this.flipPage(-1);
  }

  updateSectionDataByOffset(offset = 0) {
    const viewportSize = this.verticalMode ? this.height : this.width;
    const currentPercentage =
      (this.virtualScrollPos$.getValue() /
        this.scrollEl[this.verticalMode ? 'scrollHeight' : 'scrollWidth']) *
      100;

    if (offset) {
      const nextPageOffset = this.virtualScrollPos$.getValue() + viewportSize + this.pageGap;
      const diffPercentage =
        (nextPageOffset / this.scrollEl[this.verticalMode ? 'scrollHeight' : 'scrollWidth']) * 100 -
        currentPercentage;

      this.updateSectionData(
        this.sections[this.sectionIndex$.getValue()]?.id,
        currentPercentage + diffPercentage * offset
      );
    } else {
      this.updateSectionData(this.sections[this.sectionIndex$.getValue()]?.id, currentPercentage);
    }
  }

  flipPage(multiplier: 1 | -1) {
    this.beforeMove?.();
    const scrollSizeProp = this.verticalMode ? 'scrollHeight' : 'scrollWidth';
    const viewportSize = this.verticalMode ? this.height : this.width;

    const offset = viewportSize + this.pageGap;
    const isUser = true;

    if (this.translateX) {
      const clearTranslateX = () => {
        this.contentEl.style.removeProperty('transform');
        this.translateX = 0;
      };

      if (multiplier < 0) {
        const prevTranslateX = this.translateX;
        clearTranslateX();
        this.scrollToPos(-prevTranslateX - offset, isUser);
        return;
      }

      if (this.nextSection(isUser)) {
        clearTranslateX();
        return;
      }
      return;
    }

    const minValue = 0;
    const maxValue = this.scrollEl[scrollSizeProp];
    const currentValue = this.virtualScrollPos$.getValue();
    const newValue = currentValue + offset * multiplier;
    const newValueCeil = Math.ceil(newValue);

    if (newValueCeil < minValue) {
      if (currentValue !== minValue) {
        this.scrollToPos(minValue, isUser);
        return;
      }

      this.prevSection(offset, scrollSizeProp, viewportSize, isUser);
      return;
    }
    if (newValueCeil >= maxValue) {
      this.nextSection(isUser);
      return;
    }

    this.scrollOrTranslateToPos(newValue, maxValue, viewportSize, isUser);
  }

  /** Where flipPage would go inside this section; undefined at its start or end. */
  private peekTarget(step: 1 | -1): { pos: number; translate: boolean } | undefined {
    const viewportSize = this.verticalMode ? this.height : this.width;
    const offset = viewportSize + this.pageGap;

    if (this.translateX) {
      return step < 0 ? { pos: -this.translateX - offset, translate: false } : undefined;
    }

    const maxValue = this.scrollEl[this.verticalMode ? 'scrollHeight' : 'scrollWidth'];
    const currentValue = this.virtualScrollPos$.getValue();
    const newValue = currentValue + offset * step;
    const newValueCeil = Math.ceil(newValue);

    if (newValueCeil < 0) return currentValue !== 0 ? { pos: 0, translate: false } : undefined;
    if (newValueCeil >= maxValue) return undefined;

    return {
      pos: newValue,
      translate: !this.verticalMode && newValue + viewportSize > maxValue
    };
  }

  canPeek(step: 1 | -1) {
    return !!this.peekTarget(step);
  }

  /**
   * Shows the next or previous page of the section without turning to it: the place, the
   * counts and everything that follows a page change stay on the page being read. endPeek
   * puts it back; a turn made afterwards starts from there.
   */
  peek(step: 1 | -1) {
    const target = this.peekTarget(step);
    if (!target || this.beforePeek) return;

    this.beforePeek = {
      scrollPos: this.scrollEl[this.verticalMode ? 'scrollTop' : 'scrollLeft'],
      transform: this.contentEl.style.transform
    };

    if (target.translate) {
      this.contentEl.style.transform = `translateX(${-target.pos}px)`;
      return;
    }

    this.contentEl.style.removeProperty('transform');
    this.scrollEl.scrollTo({ [this.verticalMode ? 'top' : 'left']: target.pos });
  }

  endPeek() {
    const before = this.beforePeek;
    if (!before) return;

    this.beforePeek = undefined;
    this.contentEl.style.removeProperty('transform');
    this.scrollEl.scrollTo({ [this.verticalMode ? 'top' : 'left']: before.scrollPos });
    if (before.transform) this.contentEl.style.transform = before.transform;
  }

  scrollTo(scrollPos: number, isUser: boolean) {
    this.beforeMove?.();

    const scrollSizeProp = this.verticalMode ? 'scrollHeight' : 'scrollWidth';
    const viewportSize = this.verticalMode ? this.height : this.width;
    this.scrollOrTranslateToPos(scrollPos, this.scrollEl[scrollSizeProp], viewportSize, isUser);
  }

  private prevSection(
    offset: number,
    scrollSizeProp: 'scrollWidth' | 'scrollHeight',
    viewportSize: number,
    isUser: boolean
  ) {
    const nextPage = this.sectionIndex$.getValue() - 1;
    if (nextPage < 0) return false;

    this.updateSectionIndex(nextPage).subscribe(() => {
      const scrollSize = this.scrollEl[scrollSizeProp];
      let scrollValue = offset * (Math.ceil(scrollSize / offset) - 1);
      if (Math.ceil(scrollValue) >= scrollSize) {
        scrollValue -= offset;
      }
      this.scrollOrTranslateToPos(scrollValue, scrollSize, viewportSize, isUser);
    });
    return true;
  }

  private nextSection(isUser: boolean) {
    const nextPage = this.sectionIndex$.getValue() + 1;
    if (nextPage >= this.sections.length) return false;

    this.updateSectionIndex(nextPage).subscribe(() => {
      this.scrollToPos(0, isUser);
      this.updateSectionData(this.sections[nextPage - 1]?.id, 100, false);
      this.updateSectionData(this.sections[nextPage]?.id, 0);
    });
    return true;
  }

  private scrollOrTranslateToPos(
    pos: number,
    scrollSize: number,
    viewportSize: number,
    isUser: boolean
  ) {
    this.updateSectionData(
      this.sections[this.sectionIndex$.getValue()]?.id,
      (pos / scrollSize) * 100
    );

    if (this.verticalMode) {
      this.scrollToPos(pos, isUser);
      return;
    }

    const screenRight = pos + viewportSize;
    if (screenRight <= scrollSize) {
      this.scrollToPos(pos, isUser);
      return;
    }
    this.translateXToPos(-pos, isUser);
  }

  private scrollToPos(pos: number, isUser: boolean) {
    // The last page of a section may be shown by shifting the text (translateXToPos).
    if (this.translateX) {
      this.contentEl.style.removeProperty('transform');
      this.translateX = 0;
    }

    this.virtualScrollPos$.next(pos);
    this.scrollEl.scrollTo({ [this.verticalMode ? 'top' : 'left']: pos });
    this.pageChange$.next(isUser);
  }

  private translateXToPos(pos: number, isUser: boolean) {
    this.virtualScrollPos$.next(-pos);
    this.contentEl.style.transform = `translateX(${pos}px)`;
    this.translateX = pos;
    this.pageChange$.next(isUser);
  }

  /**
   * Updates the section index if necessary
   * @param index New section index
   * @returns An observable that emits when the section index equals to the new index
   */
  private updateSectionIndex(index: number) {
    return new Observable<void>((subscriber) => {
      if (this.sectionIndex$.getValue() === index) {
        subscriber.next();
        subscriber.complete();
        return undefined;
      }

      const subscription = this.sectionRenderComplete$.subscribe((newIndex) => {
        if (newIndex === index) {
          subscriber.next();
        }
        subscriber.complete();
        subscription.unsubscribe();
      });
      this.sectionIndex$.next(index);
      return subscription;
    });
  }

  private updateSectionData(ref: string, progress: number, emit = true) {
    if (!ref || !this.sectionData.has(ref)) return;

    const sections = [...this.sectionData.values()];
    let currentRefSeen = false;

    sections.forEach((section) => {
      const entry = this.sectionData.get(section.reference) as SectionWithProgress;
      const isCurrentRef = section.reference === ref;

      if (isCurrentRef) {
        entry.progress = progress;
      } else if (currentRefSeen) {
        entry.progress = 0;
      } else {
        entry.progress = 100;
      }

      if (!currentRefSeen && isCurrentRef) {
        currentRefSeen = true;
      }
      this.sectionData.set(section.reference, entry);
    });

    if (emit) {
      sectionProgress$.next(this.sectionData);
    }
  }
}
