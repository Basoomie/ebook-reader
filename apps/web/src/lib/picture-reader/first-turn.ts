/**
 * @license BSD-3-Clause
 * Copyright (c) 2026, ッツ Reader Authors
 * All rights reserved.
 */

import { AutoStartGate } from '$lib/components/book-reader/book-reading-tracker/tracker-auto';

/**
 * The picture reader's first real page turn of a book load, which makes an Unread book
 * Reading as in the text reader (the same settling rule and the same per-device settle time,
 * Settings › Reader › Your place; works with statistics off). Found missing by the live
 * check of 2026-12-25: a manga read in the picture reader stayed without a status.
 *
 * The page the book opens at and every change the reader makes by itself (a Start over,
 * another device's place) are no page turns: each only starts the settle time again.
 */
export class FirstTurn {
  private readonly gate: AutoStartGate;

  private told = false;

  constructor(
    settleSeconds: number,
    private readonly tell: () => void
  ) {
    this.gate = new AutoStartGate(Math.max(1, (Number(settleSeconds) || 0) * 1000));
  }

  /** The book shows its first page. */
  opened(now: number): void {
    this.gate.onPageChange(now, true);
  }

  /** The page changed. `byItself`: the reader moved it, not the person reading. */
  changed(now: number, byItself: boolean): void {
    if (this.told) return;
    if (byItself) {
      this.gate.noteSettling(now);
      this.gate.onPageChange(now, true);
      return;
    }
    if (!this.gate.onPageChange(now, true)) return;
    this.told = true;
    this.tell();
  }
}
