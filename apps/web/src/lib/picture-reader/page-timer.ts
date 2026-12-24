/**
 * @license BSD-3-Clause
 * Copyright (c) 2026, ッツ Reader Authors
 * All rights reserved.
 */

/**
 * The picture reader's reading timer (docs/design/picture-reader.md section 7): "The timer
 * starts and pauses on page turns as it does on text pages today; idle pause as today."
 * It counts seconds while it runs and the pages turned one at a time; what it counts goes to
 * the same session recorder as the text reader's timer, with `pages`.
 *
 * - A turn of one page counts a page (back: one less, never below what was read: the
 *   recorder keeps the debt). A jump (the slider, Contents, a bookmark, Home / End, another
 *   device's place) counts no page, like a skip in the text reader.
 * - Idle: with no turn, jump, pointer move or selection for the idle time, the timer pauses
 *   and the session ends; with "adjust after idle" the idle time itself is taken back off.
 *   The next turn or jump starts it again. A pause by hand never starts by itself.
 * - Neither the turn that starts the timer nor the one that wakes it counts a page: its
 *   time was not counted.
 * - A day change splits the seconds between the two days.
 *
 * No Svelte, no DOM, no clock of its own: the reader calls `tick` every second and passes
 * what happened; a test drives it with its own clock.
 */

export interface PageTimerDeps {
  now(): number;
  /** The day a moment belongs to, under the day boundary in the settings. */
  dayKey(at: number): string;
  /** The idle time in seconds; 0 = never pause for idleness. */
  idleSeconds(): number;
  /** Take the idle time back off the reading time when the idle pause comes. */
  rollBackIdle(): boolean;
  /** Counted reading (the session recorder's add, with pages). */
  add(day: string, seconds: number, chars: number, at: number, pages: number): void;
  /** The session ends (idle). */
  seal(at: number): void;
  /** Running, paused or paused for idleness changed. */
  changed(): void;
}

export class PageTimer {
  private running = false;
  private idle = false;
  /** Up to where the seconds are counted. */
  private countedTo = 0;
  /** When the idle pause comes without anything happening. */
  private idleAt = 0;

  constructor(private readonly deps: PageTimerDeps) {}

  get paused(): boolean {
    return !this.running;
  }

  /** Paused because nothing happened for the idle time (the next turn starts it again). */
  get pausedByIdle(): boolean {
    return this.idle;
  }

  /** Starts counting from now. */
  start(): void {
    if (this.running) return;
    const now = this.deps.now();
    this.running = true;
    this.idle = false;
    this.countedTo = now;
    this.pushIdle(now);
    this.deps.changed();
  }

  /** Pauses (by hand, the page hidden, a dialog): the seconds up to now are counted. */
  pause(): void {
    if (!this.running && !this.idle) return;
    if (this.running) this.count(this.deps.now(), true);
    this.running = false;
    this.idle = false;
    this.deps.changed();
  }

  /** Every second while the reader is open. */
  tick(): void {
    if (!this.running) return;
    const now = this.deps.now();
    const idleSeconds = Math.max(0, this.deps.idleSeconds());
    if (idleSeconds > 0 && this.idleAt > 0 && now >= this.idleAt) {
      const at = this.idleAt;
      this.count(at, true);
      // Up to the idle pause nobody may have been reading: that time is taken back off.
      if (this.deps.rollBackIdle()) this.addSeconds(-idleSeconds, at);
      this.running = false;
      this.idle = true;
      this.deps.seal(at);
      this.deps.changed();
      return;
    }
    this.count(now, false);
  }

  /** The pointer moved or text was picked: someone is there. */
  activity(): void {
    if (this.running) this.pushIdle(this.deps.now());
  }

  /**
   * The page changed. `pages` is +1 / -1 for a turn of one page, 0 for a jump; `chars` the
   * text of the page left (negative going back). Returns whether the timer was woken.
   */
  moved(pages: number, chars: number): boolean {
    const now = this.deps.now();
    if (!this.running) {
      if (!this.idle) return false;
      this.start();
      return true;
    }
    this.pushIdle(now);
    if (!pages && !chars) return false;
    this.count(now, false);
    this.deps.add(this.deps.dayKey(now), 0, chars, now, pages);
    return false;
  }

  private pushIdle(now: number) {
    const idleSeconds = Math.max(0, this.deps.idleSeconds());
    this.idleAt = idleSeconds > 0 ? now + idleSeconds * 1000 : 0;
  }

  /** Counts the whole seconds up to `at`; `all` also the rest of a second (a pause). */
  private count(at: number, all: boolean) {
    const exact = (at - this.countedTo) / 1000;
    const seconds = all ? Math.round(exact) : Math.floor(exact);
    if (seconds <= 0) {
      if (all) this.countedTo = at;
      return;
    }
    this.countedTo = all ? at : this.countedTo + seconds * 1000;
    this.addSeconds(seconds, this.countedTo);
  }

  /** Seconds that ended at `at`, split where a new day began among them. */
  private addSeconds(seconds: number, at: number) {
    const day = this.deps.dayKey(at);
    if (seconds <= 0 || this.deps.dayKey(at - seconds * 1000) === day) {
      this.deps.add(day, seconds, 0, at, 0);
      return;
    }
    // The fewest seconds back from `at` that reach the day before.
    let low = 1;
    let high = seconds;
    while (low < high) {
      const middle = Math.floor((low + high) / 2);
      if (this.deps.dayKey(at - middle * 1000) === day) low = middle + 1;
      else high = middle;
    }
    const today = low - 1;
    const before = at - today * 1000;
    this.deps.add(this.deps.dayKey(before - 1000), seconds - today, 0, before, 0);
    if (today > 0) this.deps.add(day, today, 0, at, 0);
  }
}

/**
 * What a change of page counts for the timer: one page for a turn to the next or the page
 * before (with the text of the page left), nothing for a jump.
 */
export function turnCount(
  from: number,
  to: number,
  charsOf: (page: number) => number
): { pages: number; chars: number } {
  if (to === from + 1) return { pages: 1, chars: Math.max(0, charsOf(from)) };
  if (to === from - 1) return { pages: -1, chars: -Math.max(0, charsOf(to)) };
  return { pages: 0, chars: 0 };
}

/**
 * What "Complete book" adds at `page`: the page shown and every page after it (a page is
 * counted when it is left, so the one shown is not counted yet), with their text.
 */
export function pagesLeft(
  page: number,
  pageCount: number,
  charsOf: (page: number) => number
): { pages: number; chars: number } {
  let chars = 0;
  for (let p = Math.max(0, page); p < pageCount; p += 1) chars += Math.max(0, charsOf(p));
  return { pages: Math.max(0, pageCount - Math.max(0, page)), chars };
}
