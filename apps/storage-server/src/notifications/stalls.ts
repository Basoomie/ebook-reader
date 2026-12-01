/**
 * The stall alert (run-stall-alert.md): every round the watcher lists the long-running jobs
 * (progress/registry.ts), remembers when each last moved (ttsu.db notification_state
 * 'progress_marks', so a restart keeps it), and alerts once for a job that has not moved for
 * `runStalledMinutes` and records no wait. When it moves again (or ends), one digest line says so.
 *
 * Run 34 of 2026-12-01 sat over an hour in one compare step whose count never moved, and nothing
 * told the user: this is the alert that would have.
 */
import { listProgress, stalled, trackMoves, type MoveMarks } from '../progress/registry';
import { RUN_STALLED_CLEARED_EVENT, RUN_STALLED_EVENT } from '../progress/stall-event';
import type { ProgressEntry, ProgressEnv } from '../progress/types';
import { hoursText, type Message } from './messages';
import type { NotificationService } from './service';
import { serverTimeZone, type NotificationSettings } from './settings';

const MARKS = 'progress_marks';
const TITLES = 'run_stalled_titles';
/** Longer than this between two rounds (the server down, its timer held): not the jobs' time. */
export const STALL_GAP_MS = 2 * 60_000;

/** "14:05", or "30 Nov 14:05" when it is not today, in the notifications' time zone. */
export function clockText(at: number, now: number, timeZone: string): string {
  const day = (t: number) =>
    new Intl.DateTimeFormat('en-GB', { timeZone, day: 'numeric', month: 'short' }).format(t);
  const time = new Intl.DateTimeFormat('en-GB', {
    timeZone,
    hour: '2-digit',
    minute: '2-digit',
    hour12: false,
  }).format(at);
  return day(at) === day(now) ? time : `${day(at)} ${time}`;
}

export function whereText(e: ProgressEntry): string {
  const count =
    e.total !== null && e.total > 0 && e.done !== null
      ? `, ${e.done.toLocaleString('en-US')} of ${e.total.toLocaleString('en-US')}`
      : '';
  return `${e.step}${e.part ? ` › ${e.part}` : ''}${count}`;
}

export function checkStalls(
  service: NotificationService,
  settings: NotificationSettings,
  env: ProgressEnv,
  logError: (message: string, err?: unknown) => void,
): Message[] {
  const now = env.now;
  const store = service.store;
  const entries = listProgress(env, logError);
  const { marks, tracked } = trackMoves(
    store.getState<MoveMarks>(MARKS),
    entries,
    now,
    STALL_GAP_MS,
  );
  store.setState(MARKS, marks);

  const waitMs = settings.waits.runStalledMinutes * 60_000;
  const zone = settings.digest.timeZone ?? serverTimeZone();
  const titles = store.getState<Record<string, string>>(TITLES) ?? {};
  const messages: Message[] = [];
  const active = new Set<string>();
  for (const t of stalled(tracked, now, waitMs)) {
    const e = t.entry;
    const key = `${RUN_STALLED_EVENT}:${e.key}@${t.movedAt}`;
    active.add(key);
    const summary = `${e.title} has not moved since ${clockText(t.movedAt, now, zone)}`;
    const detail = `At: ${whereText(e)}`;
    if (service.observe(key, RUN_STALLED_EVENT, { startAt: t.movedAt, waitMs, summary, detail })) {
      titles[key] = e.title;
      messages.push({
        event: RUN_STALLED_EVENT,
        lines: [
          `${e.title} has not moved for ${hoursText(now - t.movedAt)}`,
          `${detail} (last moved ${clockText(t.movedAt, now, zone)})`,
        ],
        link: e.link,
      });
    }
  }

  // A stall that ended: one digest line once it was alerted, nothing when it moved before that.
  const byKey = new Map(tracked.map((t) => [t.entry.key, t]));
  for (const p of store.problemsOf(RUN_STALLED_EVENT)) {
    if (active.has(p.key)) continue;
    const at = p.key.lastIndexOf('@');
    const entryKey = p.key.slice(RUN_STALLED_EVENT.length + 1, at);
    const since = Number(p.key.slice(at + 1));
    if (p.noticed_at !== null) {
      const title = titles[p.key] ?? byKey.get(entryKey)?.entry.title ?? entryKey;
      const still = byKey.get(entryKey);
      const text = still
        ? `${title} moved again after ${hoursText(now - since)} without moving`
        : `${title} is no longer running (it had not moved for ${hoursText(now - since)})`;
      service.addDigestLine(RUN_STALLED_CLEARED_EVENT, text, still?.entry.link ?? null);
    }
    store.deleteProblem(p.key);
    delete titles[p.key];
  }
  store.setState(TITLES, titles);
  return messages;
}
