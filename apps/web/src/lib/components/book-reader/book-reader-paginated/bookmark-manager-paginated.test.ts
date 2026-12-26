/**
 * @license BSD-3-Clause
 * Copyright (c) 2026, ッツ Reader Authors
 * All rights reserved.
 */

import { BehaviorSubject, Subject } from 'rxjs';
import { describe, expect, it } from 'vitest';
import { BookmarkManagerPaginated } from './bookmark-manager-paginated';
import type { PageManagerPaginated } from './page-manager-paginated';
import type { SectionCharacterStatsCalculator } from './section-character-stats-calculator';

/** A book of 100-character sections; a place is found only in the section that is drawn. */
function book() {
  const drawn = { currentSectionIndex: 0 };
  const calc = {
    get currentSectionIndex() {
      return drawn.currentSectionIndex;
    },
    getSectionIndexByCharCount: (count: number) => Math.floor(count / 100),
    getScrollPosByCharCount: (count: number) =>
      Math.floor(count / 100) === drawn.currentSectionIndex ? count % 100 : -1
  } as unknown as SectionCharacterStatsCalculator;
  const ready$ = new Subject<SectionCharacterStatsCalculator>();
  const section$ = new BehaviorSubject(0);
  const scrolls: number[] = [];
  const manager = new BookmarkManagerPaginated(
    calc,
    { scrollTo: (pos: number) => scrolls.push(pos) } as unknown as PageManagerPaginated,
    ready$,
    section$,
    () => {}
  );
  return {
    scrolls,
    section$,
    resize: () => ready$.next(calc),
    draw: (section: number) => {
      drawn.currentSectionIndex = section;
      ready$.next(calc);
    },
    goTo: (exploredCharCount: number) =>
      manager.scrollToBookmark({ dataId: 1, exploredCharCount, progress: 0 } as never)
  };
}

describe('going to a saved place in another section', () => {
  it('waits for that section when the window changes size on the way', () => {
    const b = book();
    b.goTo(240);
    b.resize();
    expect(b.scrolls).toEqual([]);
    b.draw(2);
    b.resize();
    expect(b.scrolls).toEqual([40]);
  });

  it('goes to the newest place asked for, once its section is drawn', () => {
    const b = book();
    b.goTo(240);
    b.goTo(260);
    b.draw(2);
    expect(b.scrolls).toEqual([60]);
  });

  it('drops a place whose section was left before it was drawn', () => {
    const b = book();
    b.goTo(240);
    b.section$.next(1);
    b.draw(1);
    b.section$.next(2);
    b.draw(2);
    expect(b.scrolls).toEqual([]);
  });

  it('goes at once inside the section on the page', () => {
    const b = book();
    b.goTo(30);
    expect(b.scrolls).toEqual([30]);
  });
});
