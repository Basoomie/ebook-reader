/**
 * What Discord shows as "Playing" (docs/design/discord-status.md). Readers report what is being
 * read; the PC worker asks for the current status and hands it to Discord's app on the PC.
 * Reports live in memory only: never in ttsu.db, never in the statistics.
 */
import type Database from 'better-sqlite3';
import { randomUUID } from 'crypto';
import type { CoverSource } from './covers';
import {
  discordHelperEverSeen,
  noteDiscordHelperSeen,
  readDiscordStatusSettings,
  type DiscordStatusSettings,
  writeDiscordStatusSettings,
} from './settings';

/** Discord's own limits on a line (found with the real app, 2026-12-24). */
const LINE_MIN = 2;
const LINE_MAX = 128;
/** The worker asks at least this often (it holds each request open 25 s). */
export const HELPER_ONLINE_MS = 90_000;
/** Discord counts by itself: a start that moved less than this isn't worth an update. */
const START_TOLERANCE_MS = 2000;
/** Devices kept at once (a cap, not a setting: reports expire by themselves). */
const MAX_REPORTS = 50;

export interface ReadingReport {
  bookId: string | null;
  /** The reader's "Current Session": active seconds and characters. */
  seconds: number;
  chars: number;
  /** Pages turned: only the picture reader sends it. */
  pages: number | null;
  /** Words ÷ characters of a book whose length counts in words, else null. */
  wordRatio: number | null;
  paused: boolean;
  /** The cover rules blur this book (or they couldn't be read). */
  hidden: boolean;
}

export interface DiscordActivity {
  details: string;
  state?: string;
  /** The cover's public address; left out, Discord shows the application's icon. */
  cover?: string;
  /** By this server's clock (ms). */
  startedAt: number;
}

export interface HelperAnswer {
  rev: string;
  applicationId: string;
  activity: DiscordActivity | null;
  /** This server's clock, so the PC's own clock may differ. */
  serverNow: number;
  expireSeconds: number;
  check: { id: string; applicationId: string } | null;
}

export type HelperState = 'idle' | 'shown' | 'discord_closed' | 'bad_id' | 'refused';
const HELPER_STATES: readonly HelperState[] = [
  'idle',
  'shown',
  'discord_closed',
  'bad_id',
  'refused',
];

interface Kept extends ReadingReport {
  at: number;
  /** When it last ran (a pause keeps it): the device you read on last shows. */
  readAt: number;
}

/** A title as Discord accepts it: 2 to 128 characters, never half a character. */
export function titleLine(title: string): string {
  const t = title.replace(/\s+/g, ' ').trim();
  if (!t) return 'Reading';
  if (t.length < LINE_MIN) return `「${t}」`;
  if (t.length <= LINE_MAX) return t;
  let out = '';
  for (const c of t) {
    if (out.length + c.length > LINE_MAX - 1) break;
    out += c;
  }
  return `${out}…`;
}

export function figuresLine(r: ReadingReport, s: DiscordStatusSettings): string | undefined {
  if (!s.showSpeed) return undefined;
  if (r.pages !== null) {
    if (r.pages < 1) return undefined;
    return `${r.pages.toLocaleString('en-US')} page${r.pages === 1 ? '' : 's'}`;
  }
  if (r.seconds < Math.max(1, s.speedAfterMinutes * 60) || r.chars < 1) return undefined;
  // As the timer menu's Current Session shows it.
  const perHour = Math.ceil((3600 * r.chars) / r.seconds);
  if (r.wordRatio !== null) return `${Math.round((perHour * r.wordRatio) / 60)} wpm`;
  return `${perHour.toLocaleString('en-US')} 字/時`;
}

export class DiscordStatus {
  private readonly reports = new Map<string, Kept>();
  private readonly waiters = new Set<() => void>();
  private readonly boot = randomUUID().slice(0, 8);
  private revision = 0;
  private shown: { key: string; startedAt: number } = { key: '', startedAt: 0 };
  private helper: { at: number; state: HelperState; covers: boolean } | null = null;
  private helperNoted = false;
  private check: { id: string; done: (r: { ok: boolean; message: string }) => void } | null = null;

  constructor(
    private readonly db: Database.Database,
    private readonly now: () => number = Date.now,
    /** Finds the books' covers; null: the library cleanup, which knows them, isn't there. */
    private readonly covers: () => CoverSource | null = () => null,
  ) {}

  settings(): DiscordStatusSettings {
    return readDiscordStatusSettings(this.db);
  }

  helperOnline(): boolean {
    return this.helper !== null && this.now() - this.helper.at < HELPER_ONLINE_MS;
  }

  view() {
    const { ownerId: _owner, ...settings } = this.settings();
    const online = this.helperOnline();
    return {
      settings,
      helper: {
        online,
        everSeen: discordHelperEverSeen(this.db),
        state: online ? (this.helper?.state ?? null) : null,
        covers: online && this.helper?.covers === true,
      },
    };
  }

  /** What is missing before it can be switched on (plain words). */
  missing(settings: DiscordStatusSettings): string[] {
    const out: string[] = [];
    if (!settings.applicationId) out.push('Paste your Discord application ID.');
    if (!this.helperOnline())
      out.push(
        discordHelperEverSeen(this.db)
          ? 'The PC worker isn’t in touch: start it on the PC.'
          : 'The PC worker isn’t in touch, or is too old for this: update and start it on the PC.',
      );
    return out;
  }

  /** What is missing before covers can be switched on (plain words). */
  missingForCovers(): string[] {
    const out: string[] = [];
    if (!this.helperOnline()) out.push('The PC worker isn’t in touch: start it on the PC.');
    else if (!this.helper?.covers)
      out.push('The PC worker is too old to show covers: update it on the PC.');
    if (!this.covers())
      out.push('The library cleanup isn’t running on the server: it knows the stores’ covers.');
    return out;
  }

  save(settings: DiscordStatusSettings): void {
    writeDiscordStatusSettings(this.db, settings, this.now());
    if (!settings.enabled) this.reports.clear();
    this.wake();
  }

  /** Whether this user's readers should report. */
  wants(userId: string): boolean {
    const s = this.settings();
    return s.enabled && s.ownerId === userId;
  }

  /** A device's report; `null` = it stopped reading. Returns whether reports are wanted. */
  report(key: string, userId: string, report: ReadingReport | null): boolean {
    if (!this.wants(userId)) {
      this.reports.delete(key);
      return false;
    }
    if (!report) this.reports.delete(key);
    else {
      const at = this.now();
      const before = this.reports.get(key);
      // The first report of a pause starts the pause; repeating it doesn't.
      const still = report.paused && before?.paused;
      this.reports.delete(key);
      this.reports.set(key, {
        ...report,
        at: still ? before.at : at,
        readAt: report.paused ? (before?.readAt ?? 0) : at,
      });
      if (this.reports.size > MAX_REPORTS) {
        const [oldest] = this.reports.keys();
        this.reports.delete(oldest);
      }
    }
    this.wake();
    return true;
  }

  /** The PC worker's request: answers when what shows differs from `known`, or after `wait`. */
  async next(
    known: string | null,
    state: unknown,
    waitSeconds: number,
    closed: () => boolean = () => false,
    covers = false,
  ): Promise<HelperAnswer> {
    const until = this.now() + waitSeconds * 1000;
    if (!this.helperNoted) {
      if (!discordHelperEverSeen(this.db)) noteDiscordHelperSeen(this.db, this.now());
      this.helperNoted = true;
    }
    for (;;) {
      this.helper = {
        at: this.now(),
        state: HELPER_STATES.includes(state as HelperState) ? (state as HelperState) : 'idle',
        covers,
      };
      const { answer, changesAt } = this.current();
      const left = Math.min(until, changesAt) - this.now();
      if (answer.rev !== known || answer.check || until <= this.now() || closed()) return answer;
      await this.sleep(Math.max(1, left));
    }
  }

  /** Asks the worker to try the ID with Discord; sets no status. */
  async runCheck(timeoutMs = 25_000): Promise<{ ok: boolean; message: string }> {
    const applicationId = this.settings().applicationId;
    if (!applicationId) return { ok: false, message: 'Paste your Discord application ID first.' };
    if (!this.helperOnline()) return { ok: false, message: 'The PC worker isn’t running.' };
    this.check?.done({ ok: false, message: 'Another check was started.' });
    return new Promise((resolve) => {
      const id = randomUUID();
      const timer = setTimeout(
        () => done({ ok: false, message: 'The PC worker didn’t answer.' }),
        timeoutMs,
      );
      const done = (r: { ok: boolean; message: string }) => {
        clearTimeout(timer);
        if (this.check?.id === id) this.check = null;
        resolve(r);
      };
      this.check = { id, done };
      this.wake();
    });
  }

  checked(id: unknown, result: unknown): void {
    if (!this.check || this.check.id !== id) return;
    const messages: Record<string, string> = {
      ok: 'Works: Discord on the PC knows this ID.',
      discord_closed: 'Discord isn’t open on the PC.',
      bad_id: 'Discord doesn’t know this ID.',
    };
    this.check.done({
      ok: result === 'ok',
      message: messages[String(result)] ?? 'Discord didn’t answer as expected.',
    });
  }

  private wake(): void {
    for (const w of [...this.waiters]) w();
  }

  private sleep(ms: number): Promise<void> {
    return new Promise((resolve) => {
      const done = () => {
        clearTimeout(timer);
        this.waiters.delete(done);
        resolve();
      };
      const timer = setTimeout(done, ms);
      this.waiters.add(done);
    });
  }

  private current(): { answer: HelperAnswer; changesAt: number } {
    const s = this.settings();
    const now = this.now();
    const endOf = (r: Kept) =>
      r.at + (r.paused ? s.hideAfterPauseMinutes * 60_000 : s.expireSeconds * 1000);
    let newest: Kept | null = null;
    let changesAt = Infinity;
    for (const [key, r] of this.reports) {
      if (endOf(r) <= now) {
        this.reports.delete(key);
        continue;
      }
      changesAt = Math.min(changesAt, endOf(r));
      if (!newest || r.readAt >= newest.readAt) newest = r;
    }
    let activity: DiscordActivity | null = null;
    if (s.enabled && newest) {
      const state = figuresLine(newest, s);
      const title = this.titleOf(newest, s);
      // A hidden title hides the cover too: it would give the book away.
      const cover = title !== null && s.showCover ? this.coverOf(newest.bookId!) : null;
      activity = {
        details: title ?? 'Reading',
        ...(state ? { state } : {}),
        ...(cover ? { cover } : {}),
        startedAt: Math.round(newest.at - newest.seconds * 1000),
      };
    }
    const key = activity
      ? JSON.stringify([
          s.applicationId,
          activity.details,
          activity.state ?? '',
          activity.cover ?? '',
        ])
      : '';
    // Discord's clock runs by itself; during a pause it isn't touched.
    const moved =
      activity !== null &&
      !newest?.paused &&
      Math.abs(activity.startedAt - this.shown.startedAt) > START_TOLERANCE_MS;
    if (key !== this.shown.key || moved) {
      this.shown = { key, startedAt: activity?.startedAt ?? 0 };
      this.revision += 1;
    }
    if (activity) activity.startedAt = this.shown.startedAt;
    return {
      changesAt,
      answer: {
        rev: `${this.boot}-${this.revision}`,
        applicationId: s.applicationId,
        activity,
        serverNow: now,
        expireSeconds: s.expireSeconds,
        check: this.check ? { id: this.check.id, applicationId: s.applicationId } : null,
      },
    };
  }

  /** What is known now; a cover still being looked for shows once it is found. */
  private coverOf(bookId: string): string | null {
    try {
      return this.covers()?.get(bookId, () => this.wake()) ?? null;
    } catch (err) {
      console.error(`Discord status: no cover: ${(err as Error).message}`);
      return null;
    }
  }

  /** The title's line, or null when it isn't to be shown. */
  private titleOf(r: Kept, s: DiscordStatusSettings): string | null {
    if (s.title === 'never' || (s.title === 'unblurred' && r.hidden) || !r.bookId) return null;
    const row = this.db.prepare('SELECT title FROM books WHERE id = ?').get(r.bookId) as
      | { title: string }
      | undefined;
    return row ? titleLine(row.title) : null;
  }
}
