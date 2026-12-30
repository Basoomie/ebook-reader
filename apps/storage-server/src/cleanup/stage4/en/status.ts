/**
 * English books part D: the English stage 4's card figures: its progress, each site's own open
 * requests, refusals and pace, and the time left.
 *
 * The time left counts the follow-ups not asked yet (WP20 lessons 4: an estimate built only from
 * what is open runs short): each site's requests per decided book, times the books not decided,
 * less what those books already asked. Until 20 books are decided it counts only what is open and
 * says so ("at least").
 */
import type Database from 'better-sqlite3';
import type { CleanupSettings } from '../../settings';
import { recentAttempts } from '../fetch-figures';
import type { En4Progress } from './analysis';

/** Sites that take turns in one pace slot (queue.ts paceKey). */
export function paceGroupOf(site: string): string {
  return site.startsWith('amazon-us') ? 'amazon-us' : site;
}

export interface En4SiteFigures {
  site: string;
  open: number;
  answered: number;
  failed: number;
  /** Refused right now: why, and until when. */
  waitingUntil: number | null;
  waitingReason: string | null;
  paused: string | null;
  /** Seconds between requests: the setting, or the last hour's measured gap when slower. */
  paceSeconds: number;
  /** Requests still expected (open + follow-ups to come). */
  expected: number;
}

export interface En4Status {
  english: true;
  progress: En4Progress | null;
  sites: En4SiteFigures[];
  /** Seconds left (the slowest pace slot), null when nothing is left or nothing is known. */
  secondsLeft: number | null;
  /** True while the estimate counts only the open requests (fewer than 20 books decided). */
  atLeast: boolean;
}

export function en4Status(
  db: Database.Database,
  libraryId: string,
  progress: En4Progress | null,
  sites: readonly string[],
  settings: CleanupSettings,
  now = Date.now(),
): En4Status {
  // The books' states from their own index: a book's row is wide, and reading it once per request
  // was 90,000 reads a look for 529 books (2026-12-29).
  const bySite = db
    .prepare(
      `WITH b AS MATERIALIZED (
         SELECT calibre_uuid, state FROM en4_books INDEXED BY en4_books_state WHERE library_id = ?)
       SELECT f.site, b.state AS book, f.state AS req, COUNT(*) AS n
       FROM en4_requests r JOIN fetch_requests f ON f.id = r.request_id
       JOIN b ON b.calibre_uuid = r.calibre_uuid
       WHERE r.library_id = ? GROUP BY f.site, b.state, f.state`,
    )
    .all(libraryId, libraryId) as { site: string; book: string; req: string; n: number }[];
  const books = db
    .prepare('SELECT state, COUNT(*) AS n FROM en4_books WHERE library_id = ? GROUP BY state')
    .all(libraryId) as { state: string; n: number }[];
  const nBooks = (s: string) => books.find((b) => b.state === s)?.n ?? 0;
  const decided = nBooks('decided') + nBooks('error');
  const undecided = nBooks('read') + nBooks('waiting');
  const backoff = db.prepare(
    'SELECT backoff_until, backoff_reason, paused_reason FROM fetch_sites WHERE site = ?',
  );
  const recent = new Map(
    recentAttempts(db, sites, now - 60 * 60_000).map((r) => [r.site, r] as const),
  );
  const atLeast = decided < 20;
  const out: En4SiteFigures[] = sites.map((site) => {
    const rows = bySite.filter((r) => r.site === site);
    const sum = (f: (r: (typeof rows)[number]) => boolean) =>
      rows.filter(f).reduce((a, r) => a + r.n, 0);
    const open = sum((r) => r.req === 'queued' || r.req === 'leased');
    const answered = sum((r) => r.req === 'done' || r.req === 'gone');
    const failed = sum((r) => r.req === 'failed');
    const perDecided =
      decided > 0 ? sum((r) => r.book === 'decided' || r.book === 'error') / decided : 0;
    const askedByUndecided = sum(
      (r) =>
        (r.book === 'read' || r.book === 'waiting') && r.req !== 'queued' && r.req !== 'leased',
    );
    const expected = atLeast
      ? open
      : Math.max(open, Math.round(perDecided * undecided - askedByUndecided));
    const b = (backoff.get(paceGroupOf(site)) ?? backoff.get(site)) as
      | {
          backoff_until: number | null;
          backoff_reason: string | null;
          paused_reason: string | null;
        }
      | undefined;
    const setting = settings.fetch.sites[site]?.intervalSeconds ?? 5;
    const r = recent.get(site);
    const measured = r && r.n >= 5 ? (now - r.first) / 1000 / r.n : 0;
    return {
      site,
      open,
      answered,
      failed,
      waitingUntil: b?.backoff_until && b.backoff_until > now ? b.backoff_until : null,
      waitingReason: b?.backoff_until && b.backoff_until > now ? b.backoff_reason : null,
      paused: b?.paused_reason ?? null,
      paceSeconds: Math.max(setting, measured),
      expected,
    };
  });
  // Sites of one slot take turns: their requests add up; the slots run side by side.
  const slots = new Map<string, number>();
  for (const s of out) {
    const g = paceGroupOf(s.site);
    slots.set(g, (slots.get(g) ?? 0) + s.expected * s.paceSeconds);
  }
  const left = Math.max(0, ...slots.values());
  return {
    english: true,
    progress,
    sites: out,
    secondsLeft: progress?.phase === 'done' || left === 0 ? null : Math.round(left),
    atLeast,
  };
}
