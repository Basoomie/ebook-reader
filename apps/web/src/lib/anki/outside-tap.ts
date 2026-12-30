/**
 * @license BSD-3-Clause
 * Copyright (c) 2026, ッツ Reader Authors
 * All rights reserved.
 */

import { openLayerCount } from '$lib/components/modal/modal-stack';

/** A press that moves further than this is a drag or a text selection, not a tap. */
const TAP_SLOP_PX = 10;

/** These keep their tap: it closes the notice and still does what it says. */
const CONTROLS = 'a, button, input, select, textarea, label, summary, [role="button"]';

/**
 * The Anki notice (both readers): a tap or click outside it closes it, as its ✕ does. A tap
 * on the page goes no further, so it doesn't also turn the page (as beside a side panel,
 * panel-dismiss.svelte). Scrolls, swipes and drags never close it, and nothing is laid over
 * the page. While a dialog or panel is open its taps are its own.
 */
export function dismissOnOutsideTap(node: HTMLElement, close: () => void) {
  let onTap = close;
  let down: { x: number; y: number } | undefined;

  const outside = (target: EventTarget | null) =>
    target instanceof Element && !node.contains(target) && !openLayerCount();

  function onPointerDown(ev: PointerEvent) {
    down =
      ev.isPrimary && ev.button === 0 && outside(ev.target)
        ? { x: ev.clientX, y: ev.clientY }
        : undefined;
  }

  function onClick(ev: MouseEvent) {
    const from = down;
    down = undefined;

    // defaultPrevented: the end of a two-finger tap or a page drag, already swallowed.
    if (!from || ev.defaultPrevented || !outside(ev.target)) return;
    if (Math.hypot(ev.clientX - from.x, ev.clientY - from.y) > TAP_SLOP_PX) return;

    if (!(ev.target as Element).closest(CONTROLS)) {
      ev.preventDefault();
      ev.stopPropagation();
    }

    onTap();
  }

  window.addEventListener('pointerdown', onPointerDown, true);
  window.addEventListener('click', onClick, true);

  return {
    update(next: () => void) {
      onTap = next;
    },
    destroy() {
      window.removeEventListener('pointerdown', onPointerDown, true);
      window.removeEventListener('click', onClick, true);
    }
  };
}
