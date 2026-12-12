/**
 * Hardcover shelf sync (2026-12-08, design goodreads-hardcover.md part C): the user's Hardcover
 * shelves in the reader, read only (nothing is ever written to Hardcover).
 *
 * - **Reading the shelves.** With the user's token, straight from Hardcover's API (client.ts).
 *   A *quick* check every `quickMinutes` asks what changed since the last check (`updated_at`);
 *   a *full* check every `fullHours` reads every shelf (removals). A check is applied only once
 *   every page of it is in: a failed request fails the check (nothing applied), tried again
 *   after `quickMinutes`. A refused token stops the checks and is told once.
 * - **Matching.** Each entry is matched to English reader books (match.ts) and the links kept in
 *   `hardcover_links`; matched again when the catalog changes.
 * - **Telling the devices.** One server-written record per entry (kind "hardcover-entry", id the
 *   Hardcover book id) with the matched books and the copy a status goes on. The devices apply
 *   the status changes with their own book-state rules (web `lib/hardcover/`) and note each in a
 *   "hardcover-applied" record; the server never writes book state.
 * - **Wanted books that arrive**: told once (Settings › Notifications), and a digest line.
 */
import { randomUUID } from 'node:crypto';
import type Database from 'better-sqlite3';
import type { SyncChange, SyncStore } from '../sync/store';
import { bookListVersion } from '../catalog/catalog-version';
import { targetBook, type BookActivity } from '../bookmeter/match';
import { HardcoverClient, TokenRefused, type FetchLike } from './client';
import { type CheckResult, type KeyCheckState, KeyChecks } from '../readiness/key-checks';
import {
  ALL_QUERY,
  HARDCOVER_LISTS,
  ME_QUERY,
  PAGE_SIZE,
  SINCE_QUERY,
  bookUrl,
  entryOf,
  type HardcoverEntry,
  type HardcoverList,
  type RawUserBook,
} from './parse';
import {
  englishLibraries,
  hcIndex,
  matchEntry,
  nearBooks,
  searchBooks,
  type HcIndex,
  type HcNearBook,
} from './match';
import {
  readHardcoverSettings,
  saveHardcoverSettings,
  setHardcoverInternal,
  type HardcoverSettings,
} from './settings';
import type { TokenInfo, TokenReader } from './secrets';
import { HARDCOVER_ARRIVED_EVENT, HARDCOVER_TOKEN_EVENT } from './events';

/** The token's name in key_checks and Settings › Setup's list of stored keys. */
export const TOKEN_CHECK = 'hardcoverToken';
export const HARDCOVER_ENTRY_KIND = 'hardcover-entry';
export const HARDCOVER_APPLIED_KIND = 'hardcover-applied';
/** The pseudo-device that writes the "hardcover-entry" records (user_seeds). */
export const HARDCOVER_DEVICE_SEED = 'hardcover-device';
export const WISH_QUERY = 'hardcover:wish';
export const WISH_COLLECTION_NAME = 'Want to Read (Hardcover)';
export const TOKEN_PAGE = 'https://hardcover.app/account/api';

const MINUTE = 60_000;
/** At most this many pages a check (10,000 shelved books): a runaway answer fails the check. */
const MAX_PAGES = 100;

export interface Notifier {
  notify(m: { event: string; lines: string[]; link: string | null }): void;
  addDigestLine(event: string, text: string, link?: string | null): void;
  poke?(): void;
}

/** The token store (HardcoverTokenStore; tests give their own). */
export type HardcoverTokens = TokenReader & {
  info(): TokenInfo;
  put?(value: string, now?: number): TokenInfo;
  remove?(): void;
};

interface Options {
  db: Database.Database;
  /** The token store (DB_DIR's key file); tests give their own reader. */
  tokens: HardcoverTokens;
  notifications?: Notifier | null;
  fetch?: FetchLike;
  now?: () => number;
  log?: (line: string) => void;
  tickMs?: number;
  /** Tests: no pause between requests. */
  minGapMs?: number;
}

interface EntryRow {
  hc_book_id: number;
  user_book_id: number;
  list: HardcoverList;
  date: string | null;
  reads_json: string;
  title: string;
  authors: string;
  ids_json: string;
  slug: string | null;
  updated_at: string | null;
  rank: number;
  first_seen_at: number;
  seen_at: number;
}

interface StateRow {
  user_id: number | null;
  username: string | null;
  quick_at: number | null;
  full_at: number | null;
  since: string | null;
  result: string | null;
  error: string | null;
  error_at: number | null;
  refused_at: number | null;
}

export interface HardcoverStatus {
  settings: HardcoverSettings;
  token: TokenInfo;
  /** English libraries the sync can cover (id, name). */
  libraries: { id: string; name: string }[];
  username: string | null;
  entries: Record<HardcoverList, number>;
  matched: number;
  unmatched: number;
  notInLibrary: number;
  quickAt: number | null;
  fullAt: number | null;
  checking: boolean;
  result: { at: number; kind: 'quick' | 'full'; changed: number; removed: number } | null;
  error: string | null;
  errorAt: number | null;
  /** The token was refused: nothing is asked until a new one is pasted. */
  refused: boolean;
  requests: number;
  /** The token's last read-only Check (null: this token was never checked). */
  tokenCheck: KeyCheckState | null;
}

export interface HcUnmatchedEntry {
  hcBookId: number;
  list: HardcoverList;
  date: string | null;
  title: string;
  authors: string[];
  cover: string | null;
  url: string;
  near: HcNearBook[];
}

export class HardcoverError extends Error {
  constructor(
    readonly status: number,
    readonly code: string,
    message: string,
  ) {
    super(message);
  }
}

export class HardcoverSync {
  readonly db: Database.Database;
  readonly tokens: Options['tokens'];
  private readonly client: HardcoverClient;
  private readonly notifications: Notifier | null;
  private readonly now: () => number;
  private readonly log: (line: string) => void;
  private readonly tickMs: number;
  private sync: SyncStore | null = null;
  private timer: NodeJS.Timeout | null = null;
  private stopped = true;
  private running: Promise<void> | null = null;
  private matchedVersion: string | null = null;
  private readonly keyChecks: KeyChecks;

  constructor(opts: Options) {
    this.db = opts.db;
    this.tokens = opts.tokens;
    this.notifications = opts.notifications ?? null;
    this.now = opts.now ?? Date.now;
    this.log = opts.log ?? ((l) => console.log(l));
    this.tickMs = opts.tickMs ?? MINUTE;
    this.keyChecks = new KeyChecks(this.db, this.now);
    this.client = new HardcoverClient({
      token: () => this.tokens.read(),
      fetch: opts.fetch,
      now: this.now,
      minGapMs: opts.minGapMs,
    });
  }

  attachSync(sync: SyncStore): void {
    this.sync = sync;
  }

  settings(): HardcoverSettings {
    return readHardcoverSettings(this.db);
  }

  start(): void {
    if (!this.stopped) return;
    this.stopped = false;
    this.timer = setInterval(() => void this.tick(), this.tickMs);
    this.timer.unref?.();
    void this.tick();
  }

  stop(): void {
    this.stopped = true;
    if (this.timer) clearInterval(this.timer);
    this.timer = null;
  }

  private state(): StateRow {
    this.db.prepare('INSERT OR IGNORE INTO hardcover_state (id) VALUES (1)').run();
    return this.db.prepare('SELECT * FROM hardcover_state WHERE id = 1').get() as StateRow;
  }

  private setState(patch: Partial<StateRow>): void {
    this.state();
    const keys = Object.keys(patch);
    if (!keys.length) return;
    this.db
      .prepare(
        `UPDATE hardcover_state SET ${keys.map((k) => `${k} = @${k}`).join(', ')} WHERE id = 1`,
      )
      .run(patch);
  }

  // ------------------------------------------------------------------ the loop

  /** Starts a due check and matches again after catalog changes. */
  async tick(): Promise<void> {
    try {
      const s = this.settings();
      const st = this.state();
      const now = this.now();
      if (s.enabled && st.refused_at === null && this.tokens.read() && !this.running) {
        const fullDue = st.full_at === null || now - st.full_at >= s.fullHours * 3_600_000;
        const quickDue = st.quick_at === null || now - st.quick_at >= s.quickMinutes * MINUTE;
        const resting = st.error_at !== null && now - st.error_at < s.quickMinutes * MINUTE;
        if (!resting && (fullDue || quickDue))
          await this.check(fullDue || !st.since ? 'full' : 'quick');
      }
      const version = bookListVersion(this.db);
      if (version !== this.matchedVersion) {
        this.matchedVersion = version;
        if (this.hasEntries()) this.rematch();
        this.publish();
      }
    } catch (err) {
      console.error('Hardcover: a round failed:', err);
    }
  }

  private hasEntries(): boolean {
    return !!this.db.prepare('SELECT 1 FROM hardcover_entries LIMIT 1').get();
  }

  /** One check (one at a time); its failures are kept in the state, never thrown. */
  check(kind: 'quick' | 'full'): Promise<void> {
    if (this.running) return this.running;
    this.running = (async () => {
      try {
        await this.runCheck(kind);
      } catch (err) {
        const now = this.now();
        if (err instanceof TokenRefused) {
          const st = this.state();
          this.setState({ error: err.message, error_at: now, refused_at: now });
          this.log(`Hardcover: ${err.message}`);
          if (st.refused_at === null) this.tellRefused();
        } else {
          this.setState({ error: (err as Error).message, error_at: now });
          this.log(`Hardcover: a check failed: ${(err as Error).message}`);
        }
      } finally {
        this.running = null;
      }
    })();
    return this.running;
  }

  private async runCheck(kind: 'quick' | 'full'): Promise<void> {
    const st = this.state();
    const rows: RawUserBook[] = [];
    if (kind === 'full' || st.user_id === null) {
      const me = await this.client.query<{ me: { id: number; username: string | null }[] }>(
        ME_QUERY,
      );
      const u = me.me?.[0];
      if (!u) throw new Error("Hardcover's answer named no user");
      this.setState({ user_id: u.id, username: u.username ?? null });
    }
    for (let page = 0; ; page++) {
      if (page >= MAX_PAGES) throw new Error('Too many pages: the check was stopped');
      const vars =
        kind === 'full'
          ? { offset: page * PAGE_SIZE }
          : { offset: page * PAGE_SIZE, since: st.since };
      const data = await this.client.query<{ me: { user_books: RawUserBook[] }[] }>(
        kind === 'full' ? ALL_QUERY : SINCE_QUERY,
        vars,
      );
      const books = data.me?.[0]?.user_books;
      if (!Array.isArray(books)) throw new Error("Hardcover's answer had no shelves");
      rows.push(...books);
      if (books.length < PAGE_SIZE) break;
    }
    this.apply(kind, rows);
    this.rematch();
    this.publish();
  }

  /** Applies a finished check's rows (one transaction). */
  apply(kind: 'quick' | 'full', rows: RawUserBook[]): void {
    const now = this.now();
    let changed = 0;
    let removed = 0;
    this.db.transaction(() => {
      const before = new Map(
        (this.db.prepare('SELECT * FROM hardcover_entries').all() as EntryRow[]).map((r) => [
          r.hc_book_id,
          r,
        ]),
      );
      const seen = new Map<number, HardcoverEntry>();
      const ignored = new Set<number>();
      let since = this.state().since;
      for (const u of rows) {
        if (u.updated_at && (!since || u.updated_at > since)) since = u.updated_at;
        const e = entryOf(u);
        if (!e) {
          if (u.book && typeof u.book.id === 'number') ignored.add(u.book.id);
          continue;
        }
        // Two shelf rows of one book (not expected): the later one stays.
        const prev = seen.get(e.hcBookId);
        if (prev && prev.userBookId > e.userBookId) continue;
        seen.set(e.hcBookId, e);
      }
      const upsert = this.db.prepare(
        `INSERT INTO hardcover_entries (hc_book_id, user_book_id, list, date, reads_json, title, authors, ids_json, slug, updated_at, rank, first_seen_at, seen_at)
         VALUES (@hc, @ub, @list, @date, @reads, @title, @authors, @ids, @slug, @updated, @rank, @now, @now)
         ON CONFLICT(hc_book_id) DO UPDATE SET user_book_id = excluded.user_book_id, list = excluded.list,
           date = excluded.date, reads_json = excluded.reads_json, title = excluded.title,
           authors = excluded.authors, ids_json = excluded.ids_json, slug = excluded.slug,
           updated_at = excluded.updated_at, rank = excluded.rank, seen_at = excluded.seen_at`,
      );
      for (const e of seen.values()) {
        const prev = before.get(e.hcBookId);
        const reads = JSON.stringify(e.reads);
        if (!prev || prev.list !== e.list || prev.date !== e.date || prev.reads_json !== reads)
          changed += 1;
        upsert.run({
          hc: e.hcBookId,
          ub: e.userBookId,
          list: e.list,
          date: e.date,
          reads,
          title: e.title,
          authors: JSON.stringify(e.authors),
          ids: JSON.stringify({ ...e.ids, cover: e.cover }),
          slug: e.slug,
          updated: e.updatedAt,
          rank: e.userBookId,
          now,
        });
      }
      const del = this.db.prepare('DELETE FROM hardcover_entries WHERE hc_book_id = ?');
      for (const id of ignored) {
        if (before.has(id) && !seen.has(id)) {
          del.run(id);
          removed += 1;
        }
      }
      // Gone from Hardcover: only a full check reads every shelf.
      if (kind === 'full') {
        for (const id of before.keys()) {
          if (seen.has(id) || ignored.has(id)) continue;
          del.run(id);
          removed += 1;
        }
      }
      this.setState({
        ...(kind === 'full' ? { full_at: now, quick_at: now } : { quick_at: now }),
        since,
        result: JSON.stringify({ at: now, kind, changed, removed }),
        error: null,
        error_at: null,
      });
    })();
    if (changed || removed)
      this.log(`Hardcover: ${kind} check: ${changed} new or changed, ${removed} removed`);
  }

  private tellRefused(): void {
    if (!this.notifications) return;
    try {
      const text = `Hardcover refused the token: make a new one at ${TOKEN_PAGE} and paste it in Settings › Library › Hardcover`;
      this.notifications.notify({
        event: HARDCOVER_TOKEN_EVENT,
        lines: [text],
        link: '/settings?tab=library',
      });
      this.notifications.poke?.();
    } catch (err) {
      console.error('Hardcover: could not tell the refused token:', err);
    }
  }

  // ------------------------------------------------------------------ matching

  private libraries(s: HardcoverSettings = this.settings()): string[] {
    const english = englishLibraries(this.db);
    const chosen = s.libraries.filter((l) => english.includes(l));
    return chosen.length ? chosen : english;
  }

  private entries(): EntryRow[] {
    return this.db.prepare('SELECT * FROM hardcover_entries').all() as EntryRow[];
  }

  private entryOfRow(r: EntryRow): HardcoverEntry {
    const ids = JSON.parse(r.ids_json) as HardcoverEntry['ids'] & { cover?: string | null };
    return {
      hcBookId: r.hc_book_id,
      userBookId: r.user_book_id,
      list: r.list,
      date: r.date,
      reads: JSON.parse(r.reads_json) as HardcoverEntry['reads'],
      title: r.title,
      authors: JSON.parse(r.authors) as string[],
      ids: { edition: ids.edition, other: ids.other, goodreads: ids.goodreads },
      slug: r.slug,
      cover: ids.cover ?? null,
      updatedAt: r.updated_at,
    };
  }

  rematch(index: HcIndex = hcIndex(this.db)): void {
    const s = this.settings();
    const libs = this.libraries(s);
    const choices = new Map(
      (
        this.db.prepare('SELECT hc_book_id, book_id FROM hardcover_choices').all() as {
          hc_book_id: number;
          book_id: string | null;
        }[]
      ).map((r) => [r.hc_book_id, r.book_id]),
    );
    const arrived: { e: EntryRow; bookId: string }[] = [];
    this.db.transaction(() => {
      this.db.prepare('DELETE FROM hardcover_links').run();
      const ins = this.db.prepare(
        'INSERT OR IGNORE INTO hardcover_links (hc_book_id, book_id, how) VALUES (?, ?, ?)',
      );
      for (const r of this.entries()) {
        const m = matchEntry(
          index,
          this.entryOfRow(r),
          libs,
          choices.has(r.hc_book_id) ? choices.get(r.hc_book_id)! : undefined,
        );
        for (const l of m.links) {
          ins.run(r.hc_book_id, l.bookId, l.how);
          const b = index.books.get(l.bookId);
          if (r.list === 'wish' && b && b.createdAt > r.first_seen_at)
            arrived.push({ e: r, bookId: b.id });
        }
      }
    })();
    if (s.wish) this.tellArrivals(arrived);
  }

  private tellArrivals(arrived: { e: EntryRow; bookId: string }[]): void {
    for (const { e, bookId } of arrived) {
      const told = this.db
        .prepare('SELECT 1 FROM hardcover_arrivals WHERE hc_book_id = ? AND book_id = ?')
        .get(e.hc_book_id, bookId);
      if (told) continue;
      const any = this.db
        .prepare('SELECT 1 FROM hardcover_arrivals WHERE hc_book_id = ?')
        .get(e.hc_book_id);
      this.db
        .prepare('INSERT INTO hardcover_arrivals (hc_book_id, book_id, told_at) VALUES (?, ?, ?)')
        .run(e.hc_book_id, bookId, this.now());
      if (any || !this.notifications) continue;
      try {
        const link = `/library/book?id=${encodeURIComponent(bookId)}`;
        const text = `A book on your Hardcover Want to Read is in the library: ${e.title}`;
        this.notifications.notify({ event: HARDCOVER_ARRIVED_EVENT, lines: [text], link });
        this.notifications.addDigestLine(HARDCOVER_ARRIVED_EVENT, text, link);
        this.notifications.poke?.();
      } catch (err) {
        console.error('Hardcover: could not tell an arrival:', err);
      }
    }
  }

  // ------------------------------------------------------------------ records

  private users(): string[] {
    return (
      this.db.prepare('SELECT id FROM users ORDER BY created_at').all() as { id: string }[]
    ).map((r) => r.id);
  }

  private serverDevice(userId: string): string {
    const row = this.db
      .prepare('SELECT device_id FROM user_seeds WHERE user_id = ? AND name = ?')
      .get(userId, HARDCOVER_DEVICE_SEED) as { device_id: string | null } | undefined;
    if (row?.device_id) return row.device_id;
    const id = randomUUID();
    const now = this.now();
    this.db.transaction(() => {
      this.db
        .prepare('INSERT INTO devices (id, user_id, created_at) VALUES (?, ?, ?)')
        .run(id, userId, now);
      this.sync!.writeAs(
        userId,
        id,
        { kind: 'device', id, updatedAt: now, data: { name: 'Server (Hardcover)' } },
        now,
      );
      this.db
        .prepare('INSERT INTO user_seeds (user_id, name, device_id, done_at) VALUES (?, ?, ?, ?)')
        .run(userId, HARDCOVER_DEVICE_SEED, id, now);
    })();
    return id;
  }

  private activity(userId: string, bookIds: string[]): Map<string, BookActivity> {
    const out = new Map<string, BookActivity>();
    for (let i = 0; i < bookIds.length; i += 500) {
      const chunk = bookIds.slice(i, i + 500);
      const rows = this.db
        .prepare(
          `SELECT kind, book_id FROM sync_records
           WHERE user_id = ? AND deleted_at IS NULL AND kind IN ('book-status', 'read-through', 'position')
             AND book_id IN (${chunk.map(() => '?').join(',')})`,
        )
        .all(userId, ...chunk) as { kind: string; book_id: string }[];
      for (const r of rows) {
        const a = out.get(r.book_id) ?? { state: false, position: false };
        if (r.kind === 'position') a.position = true;
        else a.state = true;
        out.set(r.book_id, a);
      }
    }
    return out;
  }

  /** The records every device reads; written only when they changed. */
  publish(): void {
    if (!this.sync) return;
    try {
      const s = this.settings();
      const entries = this.entries();
      const links = this.db
        .prepare('SELECT hc_book_id, book_id, how FROM hardcover_links')
        .all() as { hc_book_id: number; book_id: string; how: string }[];
      if (!entries.length && !this.anyRecords()) return;
      const index = hcIndex(this.db);
      const byEntry = new Map<number, { book_id: string; how: string }[]>();
      for (const l of links) {
        const a = byEntry.get(l.hc_book_id);
        if (a) a.push(l);
        else byEntry.set(l.hc_book_id, [l]);
      }
      if (s.wish && !s.collectionId && entries.some((e) => e.list === 'wish'))
        setHardcoverInternal(this.db, { collectionId: this.makeCollection(randomUUID()) });
      for (const userId of this.users()) {
        const device = this.serverDevice(userId);
        const act = this.activity(userId, [...new Set(links.map((l) => l.book_id))]);
        const want = new Map<string, Record<string, unknown>>();
        for (const r of entries) {
          const e = this.entryOfRow(r);
          const ls = byEntry.get(r.hc_book_id) ?? [];
          const books = ls
            .map((l) => index.books.get(l.book_id))
            .filter((b): b is NonNullable<typeof b> => !!b);
          want.set(String(r.hc_book_id), {
            list: e.list,
            date: e.date,
            reads: e.reads,
            title: e.title,
            authors: e.authors,
            cover: e.cover,
            url: bookUrl(e.slug, e.hcBookId),
            rank: r.rank,
            books: books.map((b) => b.id),
            target: targetBook(
              books.map((b) => ({ id: b.id, createdAt: b.createdAt, savedId: null })),
              '',
              act,
            ),
            how: ls[0]?.how ?? null,
            statuses: s.statuses,
            wish: s.wish,
          });
        }
        const existing = this.db
          .prepare(
            'SELECT id FROM sync_records WHERE user_id = ? AND kind = ? AND deleted_at IS NULL',
          )
          .all(userId, HARDCOVER_ENTRY_KIND) as { id: string }[];
        for (const { id } of existing) if (!want.has(id)) this.write(userId, device, id, null);
        for (const [id, data] of want) this.write(userId, device, id, data);
      }
    } catch (err) {
      console.error('Hardcover: the records could not be written:', err);
    }
  }

  private anyRecords(): boolean {
    return !!this.db
      .prepare('SELECT 1 FROM sync_records WHERE kind = ? AND deleted_at IS NULL LIMIT 1')
      .get(HARDCOVER_ENTRY_KIND);
  }

  private write(
    userId: string,
    device: string,
    id: string,
    data: Record<string, unknown> | null,
  ): void {
    const prev = this.sync!.getRecord(userId, HARDCOVER_ENTRY_KIND, id);
    if (data === null) {
      if (!prev || prev.deletedAt !== null) return;
    } else if (
      prev &&
      prev.deletedAt === null &&
      JSON.stringify(prev.data) === JSON.stringify(data)
    ) {
      return;
    }
    const at = Math.max(this.now(), (prev?.updatedAt ?? 0) + 1);
    const change: SyncChange =
      data === null
        ? { kind: HARDCOVER_ENTRY_KIND, id, updatedAt: at, deletedAt: at }
        : { kind: HARDCOVER_ENTRY_KIND, id, updatedAt: at, data };
    const r = this.sync!.writeAs(userId, device, change, at);
    if (r.status !== 'applied' && r.status !== 'duplicate')
      this.log(`Hardcover: the record ${id}: ${JSON.stringify(r)}`);
  }

  /** The Want to Read smart collection, for every user (made once). */
  private makeCollection(id: string): string {
    if (!this.sync) return id;
    const now = this.now();
    for (const userId of this.users()) {
      if (this.sync.getRecord(userId, 'collection', id)) continue;
      const r = this.sync.writeAs(
        userId,
        this.serverDevice(userId),
        {
          kind: 'collection',
          id,
          updatedAt: now,
          data: { name: WISH_COLLECTION_NAME, type: 'smart', query: WISH_QUERY },
        },
        now,
      );
      if (r.status !== 'applied' && r.status !== 'duplicate')
        this.log(`Hardcover: the Want to Read collection: ${JSON.stringify(r)}`);
    }
    return id;
  }

  // ------------------------------------------------------------------ the user's actions

  status(): HardcoverStatus {
    const s = this.settings();
    const st = this.state();
    const entries = Object.fromEntries(HARDCOVER_LISTS.map((l) => [l, 0])) as Record<
      HardcoverList,
      number
    >;
    for (const r of this.db
      .prepare('SELECT list, COUNT(*) AS n FROM hardcover_entries GROUP BY list')
      .all() as { list: HardcoverList; n: number }[])
      entries[r.list] = r.n;
    const matched = (
      this.db.prepare('SELECT COUNT(DISTINCT hc_book_id) AS n FROM hardcover_links').get() as {
        n: number;
      }
    ).n;
    const notInLibrary = (
      this.db
        .prepare(
          `SELECT COUNT(*) AS n FROM hardcover_choices c
           JOIN hardcover_entries e ON e.hc_book_id = c.hc_book_id WHERE c.book_id IS NULL`,
        )
        .get() as { n: number }
    ).n;
    const total = Object.values(entries).reduce((x, y) => x + y, 0);
    const libs = englishLibraries(this.db);
    const names = this.db
      .prepare(
        `SELECT id, name FROM libraries WHERE id IN (${libs.map(() => '?').join(',') || "''"})`,
      )
      .all(...libs) as { id: string; name: string }[];
    return {
      settings: s,
      token: this.tokens.info(),
      libraries: names,
      username: st.username,
      entries,
      matched,
      unmatched: total - matched - notInLibrary,
      notInLibrary,
      quickAt: st.quick_at,
      fullAt: st.full_at,
      checking: this.running !== null,
      result: st.result ? (JSON.parse(st.result) as HardcoverStatus['result']) : null,
      error: st.error,
      errorAt: st.error_at,
      refused: st.refused_at !== null,
      requests: this.client.sent,
      tokenCheck: this.keyChecks.state(TOKEN_CHECK, this.tokens.info().updatedAt),
    };
  }

  /**
   * The token's read-only Check (Settings › Setup): one `me` query, which only says whose token it
   * is. Nothing is read from the shelves, applied or changed, and the routine checks go on as
   * they were.
   */
  async checkToken(): Promise<HardcoverStatus> {
    const info = this.tokens.info();
    if (!this.tokens.read() || info.updatedAt === null)
      throw new HardcoverError(409, 'no_token', 'Paste a Hardcover token first');
    let result: CheckResult;
    try {
      const me = await this.client.query<{ me: { id: number; username: string | null }[] }>(
        ME_QUERY,
      );
      const u = me.me?.[0];
      result = u
        ? { ok: true, message: `Hardcover knows this token (${u.username ?? `user ${u.id}`}).` }
        : { ok: false, message: "Hardcover's answer named no user." };
    } catch (err) {
      result = { ok: false, message: (err as Error).message };
    }
    this.keyChecks.record(TOKEN_CHECK, info.updatedAt, result);
    return this.status();
  }

  saveSettings(patch: Record<string, unknown>): HardcoverStatus {
    const before = this.settings();
    const after = saveHardcoverSettings(this.db, patch, englishLibraries(this.db));
    if (
      JSON.stringify(before.libraries) !== JSON.stringify(after.libraries) ||
      before.wish !== after.wish
    )
      this.rematch();
    this.publish();
    void this.tick();
    return this.status();
  }

  /** A new token: kept encrypted, the refusal cleared, a full check when the sync is on. */
  setToken(value: unknown): HardcoverStatus {
    if (typeof value !== 'string')
      throw new HardcoverError(400, 'invalid_token', 'Paste the token from Hardcover');
    const put = this.tokens.put?.bind(this.tokens);
    if (!put) throw new HardcoverError(503, 'no_store', 'The token store is not available');
    try {
      put(value, this.now());
    } catch (err) {
      throw new HardcoverError(400, 'invalid_token', (err as Error).message);
    }
    this.setState({ refused_at: null, error: null, error_at: null });
    if (this.settings().enabled) void this.check('full');
    return this.status();
  }

  removeToken(): HardcoverStatus {
    this.tokens.remove?.();
    return this.status();
  }

  /** "Check now": a full check ahead of the routine. */
  checkNow(): HardcoverStatus {
    if (!this.settings().enabled) throw new HardcoverError(409, 'off', 'Hardcover sync is off');
    if (!this.tokens.read())
      throw new HardcoverError(409, 'no_token', 'Paste a Hardcover token first');
    this.setState({ refused_at: null });
    void this.check('full');
    return this.status();
  }

  /** The user applied or skipped the changes once: later ones follow `askAbove`. */
  markReviewed(): HardcoverSettings {
    const s = this.settings();
    if (s.reviewedAt === null) return setHardcoverInternal(this.db, { reviewedAt: this.now() });
    return s;
  }

  unmatched(): { unmatched: HcUnmatchedEntry[]; notInLibrary: HcUnmatchedEntry[] } {
    const index = hcIndex(this.db);
    const libs = this.libraries();
    const rows = this.db
      .prepare(
        `SELECT e.*, c.hc_book_id AS chosen FROM hardcover_entries e
         LEFT JOIN hardcover_choices c ON c.hc_book_id = e.hc_book_id
         WHERE NOT EXISTS (SELECT 1 FROM hardcover_links l WHERE l.hc_book_id = e.hc_book_id)
         ORDER BY CASE e.list WHEN 'read' THEN 0 WHEN 'reading' THEN 1 WHEN 'paused' THEN 2
                  WHEN 'dnf' THEN 3 ELSE 4 END, e.rank DESC`,
      )
      .all() as (EntryRow & { chosen: number | null })[];
    const unmatched: HcUnmatchedEntry[] = [];
    const notInLibrary: HcUnmatchedEntry[] = [];
    for (const r of rows) {
      const e = this.entryOfRow(r);
      const item: HcUnmatchedEntry = {
        hcBookId: e.hcBookId,
        list: e.list,
        date: e.date,
        title: e.title,
        authors: e.authors,
        cover: e.cover,
        url: bookUrl(e.slug, e.hcBookId),
        near: [],
      };
      if (r.chosen !== null) notInLibrary.push(item);
      else {
        item.near = nearBooks(index, e, libs);
        unmatched.push(item);
      }
    }
    return { unmatched, notInLibrary };
  }

  searchBooks(q: string): HcNearBook[] {
    return searchBooks(hcIndex(this.db), q, this.libraries());
  }

  /** Link (a book id), Not in my library (null), or Forget my choice (undefined). */
  choose(hcBookId: number, bookId: string | null | undefined): void {
    const entry = this.db
      .prepare('SELECT 1 FROM hardcover_entries WHERE hc_book_id = ?')
      .get(hcBookId);
    if (!entry) throw new HardcoverError(404, 'no_entry', 'That book is not on your shelves');
    if (bookId === undefined) {
      this.db.prepare('DELETE FROM hardcover_choices WHERE hc_book_id = ?').run(hcBookId);
    } else {
      if (bookId !== null) {
        const b = hcIndex(this.db).books.get(bookId);
        if (!b || !this.libraries().includes(b.libraryId))
          throw new HardcoverError(404, 'no_book', 'No such book in the English libraries');
      }
      this.db
        .prepare(
          `INSERT INTO hardcover_choices (hc_book_id, book_id, decided_at) VALUES (?, ?, ?)
           ON CONFLICT(hc_book_id) DO UPDATE SET book_id = excluded.book_id, decided_at = excluded.decided_at`,
        )
        .run(hcBookId, bookId, this.now());
    }
    this.rematch();
    this.publish();
  }
}
