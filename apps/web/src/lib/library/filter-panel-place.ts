/**
 * @license BSD-3-Clause
 * Copyright (c) 2026, ッツ Reader Authors
 * All rights reserved.
 */

/** Where the Library's Filters panel goes, and how tall it may be. */

import { writable } from 'svelte/store';

/** From this width the panel stands beside the books; narrower it is a sheet over them. */
export const FILTERS_BESIDE_QUERY = '(min-width: 720px)';
/** The panel's width and the gap to the books, in pixels. */
export const FILTERS_WIDTH = 276;
export const FILTERS_GAP = 28;

/** Open beside the books: kept while the app is open, so Back from a book finds it open. */
export const filtersOpen$ = writable(false);

const GAP = 12;
const MIN_HEIGHT = 260;

/**
 * Keeps the panel's end on the screen wherever the page is scrolled, so its last rows can be
 * reached. `reserve`: pixels something fixed covers at the bottom (the Select bar).
 */
export function fitPanel(node: HTMLElement, reserve = 0) {
  let bottom = reserve;
  let frame = 0;
  const fit = () => {
    frame = 0;
    const top = Math.max(node.getBoundingClientRect().top, 0);
    node.style.maxHeight = `${Math.max(MIN_HEIGHT, window.innerHeight - top - GAP - bottom)}px`;
  };
  const soon = () => {
    if (!frame) frame = requestAnimationFrame(fit);
  };
  fit();
  window.addEventListener('scroll', soon, { passive: true });
  window.addEventListener('resize', soon);
  // The page above the panel can grow or shrink (a notice, the search's error).
  const observer = typeof ResizeObserver === 'undefined' ? null : new ResizeObserver(soon);
  observer?.observe(document.body);
  return {
    update(next: number) {
      bottom = next;
      fit();
    },
    destroy() {
      cancelAnimationFrame(frame);
      observer?.disconnect();
      window.removeEventListener('scroll', soon);
      window.removeEventListener('resize', soon);
    }
  };
}
