/**
 * @license BSD-3-Clause
 * Copyright (c) 2026, ッツ Reader Authors
 * All rights reserved.
 */

import type { NowReading } from './discord-status-api';

/**
 * Tells the server what is being read, for the Discord status (docs/design/discord-status.md).
 * One per open book. A timer hands over its "Current Session" as often as it likes; this sends
 * when reading starts, on a pause that lasts, on resuming after one, on leaving (the screen going
 * off or another app or tab in front included), and otherwise every `updateSeconds`. Off: it asks nothing. Never throws and is never waited for: it can't
 * touch the timer or the statistics. Nothing is kept or sent again later.
 */

export interface ReadingFigures {
  seconds: number;
  chars: number;
  /** The picture reader's pages turned; null for a text book. */
  pages: number | null;
  wordRatio: number | null;
  paused: boolean;
}

export interface ReportingBook {
  bookId: string | null;
  /** The cover rules blur it, or they couldn't be read. */
  hidden: boolean;
}

export interface NowReadingDeps {
  on(): boolean;
  /** Asked again for every report: a book blurred while it is open is hidden at the next one. */
  book(): Promise<ReportingBook>;
  send(report: NowReading): Promise<{ on: boolean; updateSeconds: number }>;
  now(): number;
  visit: string;
  warn(message: string): void;
}

/** A dictionary lookup pauses the timer: only a pause this long is told (ms). */
export const PAUSE_SETTLE_MS = 5000;
/** Until the server's first answer says how often it wants reports. */
const FIRST_INTERVAL_MS = 60_000;

export class NowReadingReporter {
  private latest: ReadingFigures | null = null;
  /** What the server was last told. */
  private told: 'nothing' | 'running' | 'paused' = 'nothing';
  private sentAt = 0;
  private intervalMs = FIRST_INTERVAL_MS;
  private busy = false;
  /** The page isn't on screen: nothing shows until it is back, even if the timer runs on. */
  private away = false;
  /** An e-reader's cover was closed; it may not hide the page. Ends with the next touch or key. */
  private covered = false;
  /** The server doesn't want this visit's reports (off, or another user's status). */
  private refused = false;
  private pauseTimer: ReturnType<typeof setTimeout> | undefined;
  private lastWarning = '';

  constructor(private readonly deps: NowReadingDeps) {}

  /** The timer's figures now. Cheap: called every second. */
  observe(figures: ReadingFigures): void {
    if (this.away || this.covered) return;
    try {
      this.latest = figures;
      if (this.refused || !this.deps.on()) {
        this.clearPause();
        return;
      }
      if (figures.paused) {
        if (this.told === 'running' && this.pauseTimer === undefined) {
          this.pauseTimer = setTimeout(() => this.settlePause(), PAUSE_SETTLE_MS);
        }
        return;
      }
      this.clearPause();
      if (this.told !== 'running' || this.deps.now() - this.sentAt >= this.intervalMs) {
        void this.report();
      }
    } catch (error) {
      this.warn(error);
    }
  }

  /**
   * The page left the screen (the device sleeps, another app or tab) or came back. Leaving is told
   * at once, as an end: a sleeping device may never get to say anything more.
   */
  setHidden(hidden: boolean): void {
    if (hidden === this.away) return;
    this.away = hidden;
    if (hidden) this.end();
    else this.covered = false;
  }

  /** An e-reader's cover closed: told as an end, whether or not the page is hidden too. */
  coverClosed(): void {
    if (this.covered) return;
    this.covered = true;
    if (!this.away) this.end();
  }

  /** The device is in use: a touch or a key. */
  used(): void {
    this.covered = false;
  }

  /** The book closes (or the page does). Reading on afterwards starts it again. */
  end(): void {
    this.clearPause();
    this.latest = null;
    if (this.told === 'nothing' && !this.busy) return;
    this.told = 'nothing';
    try {
      this.deps.send({ visit: this.deps.visit, ended: true }).catch((e) => this.warn(e));
    } catch (error) {
      this.warn(error);
    }
  }

  private settlePause(): void {
    this.clearPause();
    if (this.latest?.paused && this.told === 'running') void this.report();
  }

  private async report(): Promise<void> {
    if (this.busy) return;
    this.busy = true;
    // Counted from the try, so an unreachable server is asked once per interval.
    this.sentAt = this.deps.now();
    const before = this.told;
    try {
      const book = await this.deps.book();
      const figures = this.latest;
      if (!figures || !this.deps.on()) return;
      this.told = figures.paused ? 'paused' : 'running';
      const answer = await this.deps.send({
        visit: this.deps.visit,
        ...book,
        ...figures
      });
      this.refused = !answer.on;
      this.intervalMs = Math.max(1, answer.updateSeconds) * 1000;
      // The book closed while this was on its way: the end was sent first, so say it again.
      if (this.latest === null) {
        this.busy = false;
        this.told = 'running';
        this.end();
      }
    } catch (error) {
      // Not told; a start is tried again after the interval like any update.
      if (this.latest === null) this.told = 'nothing';
      else this.told = before === 'nothing' ? 'running' : before;
      this.warn(error);
    } finally {
      this.busy = false;
    }
  }

  private clearPause(): void {
    clearTimeout(this.pauseTimer);
    this.pauseTimer = undefined;
  }

  private warn(error: unknown): void {
    const message = `Discord status: ${(error as Error)?.message ?? error}`;
    if (message === this.lastWarning) return;
    this.lastWarning = message;
    this.deps.warn(message);
  }
}
