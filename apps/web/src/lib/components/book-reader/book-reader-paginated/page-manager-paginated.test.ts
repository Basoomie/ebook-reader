/**
 * @license BSD-3-Clause
 * Copyright (c) 2026, ッツ Reader Authors
 * All rights reserved.
 */

// @vitest-environment jsdom
import { BehaviorSubject, Subject } from 'rxjs';
import { describe, expect, it, vi } from 'vitest';
import { PageManagerPaginated } from './page-manager-paginated';

vi.mock('$lib/components/book-reader/book-toc/book-toc', async () => {
  const rx = await import('rxjs');
  return { sectionList$: new rx.BehaviorSubject([]), sectionProgress$: new rx.Subject() };
});

/** A chapter `size` px long in a 100 px page with a 40 px gap. */
function chapter(size: number, verticalMode: boolean) {
  const content = document.createElement('div');
  const scroll = document.createElement('div');
  Object.defineProperty(scroll, verticalMode ? 'scrollHeight' : 'scrollWidth', { value: size });
  scroll.scrollTo = ((to: ScrollToOptions) => {
    if (to.top !== undefined) scroll.scrollTop = to.top;
    if (to.left !== undefined) scroll.scrollLeft = to.left;
  }) as typeof scroll.scrollTo;
  const position$ = new BehaviorSubject(0);
  const change$ = new Subject<boolean>();
  const changes: boolean[] = [];
  change$.subscribe((isUser) => changes.push(isUser));
  const manager = new PageManagerPaginated(
    content,
    scroll,
    [document.createElement('section')],
    new BehaviorSubject(0),
    position$,
    100,
    100,
    40,
    verticalMode,
    change$,
    new Subject<number>()
  );
  const shown = () => [scroll.scrollTop, scroll.scrollLeft, content.style.transform];
  return { manager, position$, changes, shown };
}

describe('peek (the page curl)', () => {
  for (const verticalMode of [true, false]) {
    for (const size of [520, 460]) {
      it(`shows the page a turn leads to, and changes nothing else (${verticalMode ? 'vertical' : 'horizontal'}, ${size} px)`, () => {
        const { manager, position$, changes, shown } = chapter(size, verticalMode);

        for (const step of [1, 1, 1, -1, -1, -1] as const) {
          const before = { shown: shown(), at: position$.getValue(), changes: changes.length };
          const canPeek = manager.canPeek(step);

          manager.peek(step);
          const peeked = shown();
          expect(position$.getValue()).toBe(before.at);
          expect(changes).toHaveLength(before.changes);

          manager.endPeek();
          expect(shown()).toEqual(before.shown);

          manager.flipPage(step);
          if (canPeek) expect(shown()).toEqual(peeked);
          else expect(shown()).toEqual(before.shown);
          expect(changes).toHaveLength(before.changes + (canPeek ? 1 : 0));
        }
      });
    }
  }

  it('never peeks into another chapter', () => {
    const { manager } = chapter(100, true);
    expect([manager.canPeek(1), manager.canPeek(-1)]).toEqual([false, false]);
  });
});
