/**
 * @license BSD-3-Clause
 * Copyright (c) 2026, ッツ Reader Authors
 * All rights reserved.
 */

/**
 * Tier lists: dragging covers between ranks and the shelf (sortablejs, one group, no
 * animation). Svelte owns the DOM, so a drop is put back at once and reported as
 * "this item, into this place, before that item"; the page then redraws the new order.
 * Touch drags start after a short hold, so a tap still selects and a swipe still scrolls.
 */

import type Sortable from 'sortablejs';
import type { Place } from './tier-lists';

export interface Drop {
  item: string;
  place: Place;
  /** The item it now stands before (null: at the end). */
  before: string | null;
}

export interface DragOptions {
  onDrop(drop: Drop): void;
  /** false: no dragging (tap and keys only). */
  enabled: boolean;
}

function placeOf(el: HTMLElement): Place | null {
  const raw = el.dataset.place;
  if (raw === 'shelf') return 'shelf';
  const n = Number(raw);
  return Number.isInteger(n) && n >= 0 ? n : null;
}

export function tierDrag(node: HTMLElement, options: DragOptions) {
  let current = options;
  let sortable: Sortable | null = null;
  let destroyed = false;

  async function start() {
    if (sortable || !current.enabled) return;
    const { default: SortableJs } = await import('sortablejs');
    if (destroyed || sortable || !current.enabled) return;
    sortable = SortableJs.create(node, {
      group: 'tier-list',
      draggable: '[data-tier-card]',
      animation: 0,
      delay: 180,
      delayOnTouchOnly: true,
      touchStartThreshold: 6,
      ghostClass: 'c-tier-ghost',
      chosenClass: 'c-tier-chosen',
      onEnd(evt) {
        const { item, from, to, oldIndex } = evt;
        const id = item.dataset.id;
        const place = placeOf(to);
        const next = item.nextElementSibling as HTMLElement | null;
        const before = next?.dataset?.id ?? null;
        // Put the node back where Svelte drew it.
        item.remove();
        from.insertBefore(item, oldIndex === undefined ? null : (from.children[oldIndex] ?? null));
        if (!id || place === null) return;
        if (from === to && evt.oldIndex === evt.newIndex) return;
        current.onDrop({ item: id, place, before });
      }
    });
  }

  void start();

  return {
    update(next: DragOptions) {
      current = next;
      if (!next.enabled && sortable) {
        sortable.destroy();
        sortable = null;
      } else void start();
    },
    destroy() {
      destroyed = true;
      sortable?.destroy();
      sortable = null;
    }
  };
}
