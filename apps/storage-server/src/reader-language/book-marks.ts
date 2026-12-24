/**
 * The language the user marked a book with (docs/design/reader-languages.md section 16): one
 * synced record per book, kind "book-language", data { language } (the reader's short code, or
 * null for none). The reader follows it above everything else.
 *
 * - A mark made in the reader is saved to Calibre as the user's own edit, without a button.
 * - A language the user sets elsewhere (Edit details, History's Undo, Calibre's own program) is
 *   theirs in cleanup.db `user_fields` and becomes the same record. The newest wins.
 *
 * Nothing is kept about what was handed over: the edit's own row (proposed_changes) and
 * `user_fields` say it, so a restart, or the cleanup being off for a while, loses nothing.
 */
import { randomUUID } from 'crypto';
import type Database from 'better-sqlite3';
import { normalizeLangCode, shortLangCode } from '../catalog/tag-terms';
import type { CleanupService } from '../cleanup/cleanup-service';
import { bookOfUuid, bookRef, catalogValues, type BookRef } from '../cleanup/edits/catalog';
import { EDIT_STAGE } from '../cleanup/field-stages';
import { BOOK_LANGUAGE_MARK_KIND } from '../counts/book-languages';
import type { SyncStore } from '../sync/store';

export const BOOK_LANGUAGE_KIND = BOOK_LANGUAGE_MARK_KIND;
const DEVICE_SEED = 'book-language-device';
/** A mark Calibre didn't take is tried again, this many times at most and this far apart. */
const TRIES = 3;
const RETRY_MS = 60 * 60 * 1000;

export interface MarkState {
  /** The mark the server has: a device whose mark is another one hasn't been heard yet. */
  language: string | null;
  /**
   * in_calibre: Calibre has it. waiting: on its way (`reason`: what it waits for, if anything is
   * wrong). not_written: Calibre didn't take it. reader_only: the book isn't in Calibre.
   */
  state: 'in_calibre' | 'waiting' | 'not_written' | 'reader_only';
  reason: string | null;
  /** not_written: it is tried again by itself. */
  again?: boolean;
}

/** A language in the reader's short code ('ja', 'en', 'grc'); null when it is none. */
const short = (code: unknown): string | null => {
  const three = typeof code === 'string' ? normalizeLangCode(code) : null;
  return three ? shortLangCode(three) : null;
};
const firstOf = (list: unknown): string | null => (Array.isArray(list) ? short(list[0]) : null);

interface Mark {
  user_id: string;
  id: string;
  updated_at: number;
  received_at: number;
  language: string | null;
}
interface LastEdit {
  state: string;
  review_reason: string | null;
  created_at: number;
}

export class BookLanguageMarks {
  /** Marks the edit service refused at once (a name too long for Calibre's folders, …). */
  private readonly refused = new Map<string, { reason: string; at: number; tries: number }>();
  private seen = '';
  private retryAt = Number.POSITIVE_INFINITY;

  constructor(
    private readonly deps: {
      main: Database.Database;
      sync: SyncStore;
      cleanup: () => Pick<CleanupService, 'db' | 'edits' | 'tick'> | null;
      log?: (message: string) => void;
    },
  ) {}

  /** After a device's push: its marks go to Calibre now. */
  onSyncApplied(applied: readonly { kind: string; id: string }[]): void {
    if (applied.some((a) => a.kind === BOOK_LANGUAGE_KIND) && this.settle() > 0)
      void this.deps.cleanup()?.tick();
  }

  /**
   * Brings the records and Calibre together; returns how many marks were handed to Calibre.
   * Called on every round of the cleanup: it looks at the books only when a mark changed or a
   * try is due.
   */
  settle(now = Date.now()): number {
    const cleanup = this.deps.cleanup();
    if (!cleanup) return 0;
    const marks = this.deps.main
      .prepare(
        `SELECT COUNT(*) AS n, MAX(rev) AS rev FROM sync_records
         WHERE user_id IN (SELECT id FROM users) AND kind = '${BOOK_LANGUAGE_KIND}'`,
      )
      .get() as { n: number; rev: number | null };
    const yours = cleanup.db
      .prepare(
        `SELECT COUNT(*) AS n, MAX(since) AS since FROM user_fields WHERE field = 'languages'`,
      )
      .get() as { n: number; since: number | null };
    const seen = JSON.stringify([marks, yours]);
    if (seen === this.seen && now < this.retryAt) return 0;
    this.seen = seen;
    this.retryAt = Number.POSITIVE_INFINITY;
    this.takeOver(cleanup.db);
    let handed = 0;
    for (const mark of this.marks()) {
      try {
        if (this.handOver(mark, cleanup, now)) handed++;
      } catch (err) {
        const tries = (this.refused.get(mark.id)?.tries ?? 0) + 1;
        this.refused.set(mark.id, { reason: (err as Error).message, at: now, tries });
        if (tries < TRIES) this.retryAt = Math.min(this.retryAt, now + RETRY_MS);
        this.deps.log?.(`Book language: ${mark.id}: ${(err as Error).message}`);
      }
    }
    return handed;
  }

  /** The marks, oldest first (the newest of two users' is the last word). */
  private marks(bookId?: string): Mark[] {
    return this.deps.main
      .prepare(
        `SELECT user_id, id, updated_at, received_at, json_extract(data, '$.language') AS language
         FROM sync_records
         WHERE user_id IN (SELECT id FROM users) AND kind = '${BOOK_LANGUAGE_KIND}' AND deleted_at IS NULL
           ${bookId ? 'AND id = ?' : ''} ORDER BY updated_at`,
      )
      .all(...(bookId ? [bookId] : [])) as Mark[];
  }

  /** Languages the user set in Edit details or in Calibre itself become their marks. */
  private takeOver(db: Database.Database): void {
    const rows = db
      .prepare(
        `SELECT library_id, calibre_uuid, value_json, since FROM user_fields
         WHERE field = 'languages' AND value_json IS NOT NULL`,
      )
      .all() as { library_id: string; calibre_uuid: string; value_json: string; since: number }[];
    if (rows.length === 0) return;
    const users = this.deps.main.prepare('SELECT id FROM users').all() as { id: string }[];
    for (const r of rows) {
      const bookId = bookOfUuid(this.deps.main, r.library_id, r.calibre_uuid);
      if (!bookId) continue;
      const language = firstOf(JSON.parse(r.value_json));
      for (const { id: userId } of users) {
        const old = this.deps.sync.getRecord(userId, BOOK_LANGUAGE_KIND, bookId);
        if (old && (old.data?.language === language || this.receivedAt(userId, bookId) >= r.since))
          continue;
        // None set and none marked: nothing to say.
        if (!old && language === null) continue;
        const res = this.deps.sync.writeAs(userId, this.device(userId), {
          kind: BOOK_LANGUAGE_KIND,
          id: bookId,
          updatedAt: Math.max(r.since, (old?.updatedAt ?? 0) + 1),
          data: { language },
        });
        if (res.status !== 'applied')
          this.deps.log?.(`Book language: the record of ${bookId}: ${JSON.stringify(res)}`);
      }
    }
  }

  /** When the server got the mark: its own clock, as `since` is; a device's may run ahead. */
  private receivedAt(userId: string, bookId: string): number {
    return (
      this.deps.main
        .prepare('SELECT received_at FROM sync_records WHERE user_id = ? AND kind = ? AND id = ?')
        .get(userId, BOOK_LANGUAGE_KIND, bookId) as { received_at: number }
    ).received_at;
  }

  private lastEdit(db: Database.Database, ref: BookRef): LastEdit | undefined {
    return db
      .prepare(
        `SELECT state, review_reason, created_at FROM proposed_changes INDEXED BY proposed_changes_book
         WHERE library_id = ? AND calibre_uuid = ? AND stage = ${EDIT_STAGE} AND field = 'languages'
         ORDER BY id DESC LIMIT 1`,
      )
      .get(ref.libraryId, ref.uuid) as LastEdit | undefined;
  }

  /** How often a mark was written, or tried. */
  private triesOf(db: Database.Database, ref: BookRef, mark: Mark): number {
    const { n } = db
      .prepare(
        `SELECT COUNT(*) AS n FROM proposed_changes INDEXED BY proposed_changes_book
         WHERE library_id = ? AND calibre_uuid = ? AND stage = ${EDIT_STAGE}
           AND field = 'languages' AND created_at >= ?`,
      )
      .get(ref.libraryId, ref.uuid, mark.received_at) as { n: number };
    return n;
  }

  /** Saves the mark as the user's edit unless that was done; true when an edit was made. */
  private handOver(
    mark: Mark,
    cleanup: Pick<CleanupService, 'db' | 'edits'>,
    now: number,
  ): boolean {
    const language = short(mark.language);
    const ref = language ? bookRef(this.deps.main, mark.id) : null;
    if (!language || !ref) return false;
    const last = this.lastEdit(cleanup.db, ref);
    if (last && last.created_at >= mark.received_at) {
      if (last.state !== 'skipped') return false;
      if (this.triesOf(cleanup.db, ref, mark) >= TRIES) return false;
      if (now < last.created_at + RETRY_MS) {
        this.retryAt = Math.min(this.retryAt, last.created_at + RETRY_MS);
        return false;
      }
    } else {
      const yours = cleanup.db
        .prepare(
          `SELECT value_json FROM user_fields
           WHERE library_id = ? AND calibre_uuid = ? AND field = 'languages'
             AND value_json IS NOT NULL`,
        )
        .get(ref.libraryId, ref.uuid) as { value_json: string } | undefined;
      if (yours && firstOf(JSON.parse(yours.value_json)) === language) return false;
      const refused = this.refused.get(mark.id);
      if (refused && refused.at >= mark.received_at) {
        if (refused.tries >= TRIES) return false;
        if (now < refused.at + RETRY_MS) {
          this.retryAt = Math.min(this.retryAt, refused.at + RETRY_MS);
          return false;
        }
      } else this.refused.delete(mark.id);
    }
    const current = cleanup.edits.currentValues(mark.id)?.languages ?? [];
    if (firstOf(current) === language) {
      // Calibre says so already: it is now the user's, so nothing changes it again.
      cleanup.edits.save(mark.id, { confirm: ['languages'] }, 'edit', now);
      this.refused.delete(mark.id);
      return false;
    }
    // Only the first language is replaced, as in Edit details.
    const others = current.slice(1).filter((l) => short(l) !== language);
    const languages = [normalizeLangCode(language) ?? language, ...others];
    cleanup.edits.save(
      mark.id,
      { base: { languages: current }, values: { languages } },
      'edit',
      now,
    );
    this.refused.delete(mark.id);
    return true;
  }

  /** Where a book's mark stands, for the book's language window. */
  state(userId: string, bookId: string, cleanupError?: string): MarkState {
    const mark = this.marks(bookId).find((m) => m.user_id === userId);
    return { language: short(mark?.language), ...this.standing(mark, bookId, cleanupError) };
  }

  private standing(
    mark: Mark | undefined,
    bookId: string,
    cleanupError?: string,
  ): Omit<MarkState, 'language'> {
    const ref = bookRef(this.deps.main, bookId);
    if (!ref) return { state: 'reader_only', reason: null };
    const language = short(mark?.language);
    if (!mark || firstOf(catalogValues(this.deps.main, bookId)?.languages) === language)
      return { state: 'in_calibre', reason: null };
    const cleanup = this.deps.cleanup();
    if (!cleanup)
      return {
        state: 'waiting',
        reason: `The library cleanup, which writes to Calibre, is off${cleanupError ? `: ${cleanupError}` : ''}`,
      };
    const refused = this.refused.get(bookId);
    if (refused && refused.at >= mark.received_at)
      return { state: 'not_written', reason: refused.reason, again: refused.tries < TRIES };
    const last = this.lastEdit(cleanup.db, ref);
    if (last && last.created_at >= mark.received_at) {
      if (last.state === 'applied') return { state: 'in_calibre', reason: null };
      if (last.state === 'skipped' || last.state === 'undone')
        return {
          state: 'not_written',
          reason: last.review_reason,
          again: last.state === 'skipped' && this.triesOf(cleanup.db, ref, mark) < TRIES,
        };
    }
    return { state: 'waiting', reason: cleanup.edits.writer().wait };
  }

  /** The device the server's own records are written as (one per user). */
  private device(userId: string): string {
    const { main, sync } = this.deps;
    const row = main
      .prepare('SELECT device_id FROM user_seeds WHERE user_id = ? AND name = ?')
      .get(userId, DEVICE_SEED) as { device_id: string | null } | undefined;
    if (row?.device_id) return row.device_id;
    const id = randomUUID();
    const now = Date.now();
    main.transaction(() => {
      main
        .prepare('INSERT INTO devices (id, user_id, created_at) VALUES (?, ?, ?)')
        .run(id, userId, now);
      sync.writeAs(
        userId,
        id,
        { kind: 'device', id, updatedAt: now, data: { name: 'Server (book languages)' } },
        now,
      );
      main
        .prepare('INSERT INTO user_seeds (user_id, name, device_id, done_at) VALUES (?, ?, ?, ?)')
        .run(userId, DEVICE_SEED, id, now);
    })();
    return id;
  }
}
