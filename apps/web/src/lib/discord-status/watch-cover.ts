/**
 * @license BSD-3-Clause
 * Copyright (c) 2026, ッツ Reader Authors
 * All rights reserved.
 */

import type { NowReadingReporter } from './now-reading';

/**
 * A Boox's case cover sends an Alt key when it closes, but hides the page only sometimes
 * (recorded on the user's, 2026-12-24): otherwise the page runs on as if it were being read.
 * E-ink only, where Alt has no other use while reading. The next touch or other key shows the
 * device is open again; a page turned doesn't, an audiobook turns them too. Returns the stop.
 */
export function watchCover(
  reporter: () => NowReadingReporter | null,
  eink: () => boolean
): () => void {
  const used = () => reporter()?.used();
  const key = (event: KeyboardEvent) => {
    if (event.key !== 'Alt') used();
    else if (eink()) reporter()?.coverClosed();
  };
  window.addEventListener('keydown', key, { capture: true, passive: true });
  document.addEventListener('pointerdown', used, { capture: true, passive: true });
  return () => {
    window.removeEventListener('keydown', key, { capture: true });
    document.removeEventListener('pointerdown', used, { capture: true });
  };
}
