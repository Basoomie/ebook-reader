/**
 * @license BSD-3-Clause
 * Copyright (c) 2026, ッツ Reader Authors
 * All rights reserved.
 */

/**
 * Reordering a collection on its normal covers or list (2026-12-22): a use: action on the
 * list the page already shows, so switching it on or off never redraws or scrolls the page.
 *
 * Dragging is sortablejs without animation. Svelte owns the DOM, so a dropped book is put
 * back at once and reported by the books it now stands between; the page redraws. Touch
 * drags start after a short hold, so a swipe still scrolls and a tap still opens the menu.
 */

import type Sortable from 'sortablejs';
import type { Neighbours } from './collections-service';

/** sortablejs skips moves within 30 ms of the last one it took. */
const REST_MS = 40;

export interface ReorderDragOptions {
  enabled: boolean;
  onDrop(bookId: string, between: Neighbours): void;
}

export function reorderDrag(node: HTMLElement, options: ReorderDragOptions) {
  let current = options;
  let sortable: Sortable | null = null;
  let destroyed = false;
  /** The click that ends a drag is not a tap on the book. */
  let swallowClick = false;
  let lastPointer = '';

  const idOf = (el: Element | null) => (el as HTMLElement | null)?.dataset?.bookId ?? null;

  function onClick(ev: MouseEvent) {
    if (!swallowClick) return;
    swallowClick = false;
    ev.preventDefault();
    ev.stopPropagation();
  }

  function onPointerDown(ev: PointerEvent) {
    lastPointer = ev.pointerType;
    swallowClick = false;
  }

  /** Holding a cover starts a drag, not the browser's own menu. */
  function onContextMenu(ev: Event) {
    if (current.enabled && lastPointer !== 'mouse') ev.preventDefault();
  }

  /**
   * A book brought to the edge and held still must scroll: when sortablejs skipped the last
   * move, it saw nothing at the edge. So the last place is told again once the pointer rests.
   */
  let restTimer: ReturnType<typeof setTimeout> | undefined;
  function onMove(ev: PointerEvent) {
    if (!ev.isTrusted) return;
    clearTimeout(restTimer);
    const { clientX, clientY, pointerId, pointerType } = ev;
    restTimer = setTimeout(
      () =>
        document.dispatchEvent(
          new PointerEvent('pointermove', { clientX, clientY, pointerId, pointerType })
        ),
      REST_MS
    );
  }

  function endMoves() {
    clearTimeout(restTimer);
    document.removeEventListener('pointermove', onMove, true);
  }

  async function start() {
    if (sortable || !current.enabled) return;
    const { default: SortableJs } = await import('sortablejs');
    if (destroyed || sortable || !current.enabled) return;
    sortable = SortableJs.create(node, {
      draggable: '[data-book-id]',
      animation: 0,
      // Its own drag, not the browser's: Firefox can't drag a button, and the page scrolls
      // the same way everywhere when a book is held near its edge.
      forceFallback: true,
      fallbackTolerance: 5,
      scrollSensitivity: 90,
      scrollSpeed: 18,
      delay: 180,
      delayOnTouchOnly: true,
      touchStartThreshold: 6,
      ghostClass: 'c-reorder-ghost',
      fallbackClass: 'c-reorder-held',
      onStart: () => document.addEventListener('pointermove', onMove, true),
      onEnd({ item, from, oldIndex }) {
        endMoves();
        swallowClick = true;
        setTimeout(() => (swallowClick = false), 100);
        const id = idOf(item);
        const between = {
          before: idOf(item.previousElementSibling),
          after: idOf(item.nextElementSibling)
        };
        // Put the node back where Svelte drew it.
        item.remove();
        const next = oldIndex === undefined ? null : (from.children[oldIndex] ?? null);
        const moved = between.after !== idOf(next);
        from.insertBefore(item, next);
        if (id && moved) current.onDrop(id, between);
      }
    });
  }

  function stop() {
    endMoves();
    sortable?.destroy();
    sortable = null;
  }

  node.addEventListener('click', onClick, true);
  node.addEventListener('pointerdown', onPointerDown, true);
  node.addEventListener('contextmenu', onContextMenu);
  void start();

  return {
    update(next: ReorderDragOptions) {
      current = next;
      if (next.enabled) void start();
      else stop();
    },
    destroy() {
      destroyed = true;
      stop();
      node.removeEventListener('click', onClick, true);
      node.removeEventListener('pointerdown', onPointerDown, true);
      node.removeEventListener('contextmenu', onContextMenu);
    }
  };
}
