/**
 * @license BSD-3-Clause
 * Copyright (c) 2026, ッツ Reader Authors
 * All rights reserved.
 */

export interface CoverHandlers {
  eink(): boolean;
  closed(): void;
  /** The device is in use again: a touch, or a key other than the cover's. */
  opened(): void;
}

/**
 * A Boox's case cover sends an Alt key when it closes, but hides the page only sometimes
 * (recorded on the user's, 2026-12-24): otherwise the page runs on as if it were being read.
 * E-ink only, where Alt has no other use while reading. The next touch or other key shows the
 * device is open again; a page turned doesn't, an audiobook turns them too. When the page was
 * hidden as well, its coming back is handled as ever and `opened` isn't called. Returns the stop.
 */
export function watchCover(on: CoverHandlers): () => void {
  let closed = false;
  const used = () => {
    if (!closed) return;
    closed = false;
    on.opened();
  };
  const key = (event: KeyboardEvent) => {
    if (event.key !== 'Alt') used();
    else if (!closed && on.eink()) {
      closed = true;
      on.closed();
    }
  };
  const visibility = () => {
    if (document.visibilityState === 'visible') closed = false;
  };
  window.addEventListener('keydown', key, { capture: true, passive: true });
  document.addEventListener('pointerdown', used, { capture: true, passive: true });
  document.addEventListener('visibilitychange', visibility);
  return () => {
    window.removeEventListener('keydown', key, { capture: true });
    document.removeEventListener('pointerdown', used, { capture: true });
    document.removeEventListener('visibilitychange', visibility);
  };
}
