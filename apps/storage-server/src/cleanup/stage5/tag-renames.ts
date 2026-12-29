/**
 * Renaming a tag on the books that still carry an earlier name of it (docs/design/
 * tag-list-all-libraries.md 3.3). Saving a new name in "Tags you can pick" changes no book; the
 * user then sees the books with the old name and presses "Rename on N books".
 *
 * A rename is written as the user's own (EDIT_STAGE: no stage's switch or pause is involved, the
 * cleanup's waiting changes stay as they are), a small batch at a time so an edit saved meanwhile
 * goes in between. It differs from an edit in one thing: the book's tags do NOT become the user's
 * (`user_fields`), so the cleanup goes on tagging the book as before. The write replaces exactly
 * the old name in the tags Calibre holds at that moment (stage2-batches.ts), and Undo puts back
 * exactly that name, on the books that still have the new one.
 */
import { createHash } from 'crypto';
import fs from 'fs';
import type Database from 'better-sqlite3';
import Sqlite from 'better-sqlite3';
import { parseCalibreDate } from '../../calibre/ingest';
import type { BatchService } from '../batches';
import { calibreNameBytes, NAME_MAX_BYTES } from '../calibre-names';
import { EditError } from '../edits/fields';
import { EDIT_STAGE } from '../field-stages';
import { getSettings } from '../settings';
import { setTagRenameProgress } from '../../progress/sources/tag-rename';
import { STARTING_TAGS } from './starting-tags';
import { addedId, startName, type TagListSetting } from './tag-list';

/** Books read or written to the job's own table at a time (the main thread is the server's). */
const SLICE = 500;
/** Books a batch holds at least: the writer lists them in one call. */
const MIN_BATCH = 25;

export const RENAME_STOPPED = 'Stopped';
export const RENAME_GONE = 'The book no longer has the old name';
export const RENAME_CHANGED = 'The book’s tag was changed after the rename';

export interface TagPair {
  from: string;
  to: string;
}

type JobState = 'running' | 'stopping' | 'stopped' | 'done' | 'undoing' | 'undone';
interface Job {
  id: number;
  tag_id: string;
  pairs_json: string;
  state: JobState;
  total: number;
  undo_total: number;
  error: string | null;
  created_at: number;
  updated_at: number;
}

export interface TagRenameJobView {
  id: number;
  state: JobState;
  pairs: TagPair[];
  total: number;
  /** Books it is finished with (of `total`; while putting back, of `undoTotal`). */
  done: number;
  /** Books that have the new name because of this rename (Undo's count). */
  renamed: number;
  /** Books of this rename that still have the old name. */
  left: number;
  /** Books put back by Undo. */
  undone: number;
  /** Books Undo was started for. */
  undoTotal: number;
  /** Why it stopped by itself, or why some books were left as they were. */
  error: string | null;
  reasons: string[];
}

export interface TagRenameStatus {
  pairs: TagPair[];
  /** Books that still have an earlier name, per library. */
  libraries: { id: string; name: string; books: number }[];
  books: number;
  /** Books Calibre can't rewrite (their names are too long for its folders): never in `books`. */
  tooLong: number;
  /** What the user is shown; a rename starts only for the very books it stands for. */
  key: string;
  job: TagRenameJobView | null;
  /** Why the writer can't work now. */
  wait: string | null;
}

interface Held {
  libraryId: string;
  calibreId: number;
  uuid: string;
  title: string;
  author: string;
  /** The earlier names the book carries, as Calibre spells them. */
  from: string[];
}
interface List {
  cache: string;
  books: Held[];
  tooLong: number;
  key: string;
}

const lower = (s: string) => s.toLowerCase();
const pause = () => new Promise<void>((r) => setImmediate(r));

/** Every earlier name of a tag → the name a book with it gets (the same language's). */
export function renamePairs(list: TagListSetting, tagId: string): TagPair[] {
  const had = list.former?.[tagId];
  if (!had) return [];
  const start = STARTING_TAGS.find((t) => t.id === tagId);
  const own = list.added.find((a) => addedId(a) === tagId);
  if (!start && !own) return [];
  const now = start
    ? { ja: startName(list, start, 'ja'), en: startName(list, start, 'en') }
    : { ja: own!.label, en: own!.en ?? '' };
  const current = new Set([now.ja, now.en].map(lower));
  const out: TagPair[] = [];
  for (const lang of ['ja', 'en'] as const)
    for (const from of had[lang] ?? [])
      if (
        now[lang] !== '' &&
        !current.has(lower(from)) &&
        !out.some((p) => lower(p.from) === lower(from))
      )
        out.push({ from, to: now[lang] });
  return out;
}

/** The book's tags with the old name replaced where it stands (once, when it has both). */
export function renameTags(
  current: readonly string[],
  pairs: readonly TagPair[],
): { final: string[]; added: string[]; removed: string[] } {
  const to = new Map(pairs.map((p) => [lower(p.from), p.to]));
  const had = new Set(current.map(lower));
  const seen = new Set<string>();
  const final: string[] = [];
  const added: string[] = [];
  const removed: string[] = [];
  for (const t of current) {
    const next = to.get(lower(t));
    if (next === undefined) {
      if (!seen.has(lower(t))) final.push(t);
      seen.add(lower(t));
      continue;
    }
    removed.push(t);
    if (had.has(lower(next)) || seen.has(lower(next))) continue;
    seen.add(lower(next));
    final.push(next);
    added.push(next);
  }
  return { final, added, removed };
}

/** The rename a change belongs to, by its evidence (null: any other change). */
export function renameOf(evidenceJson: string): number | null {
  if (!evidenceJson.includes('"tagRename"')) return null;
  const id = (JSON.parse(evidenceJson) as { tagRename?: unknown }).tagRename;
  return typeof id === 'number' ? id : null;
}

/** Whether the user stopped the rename (its books not begun yet are left as they are). */
export const renameStopping = (db: Database.Database, id: number): boolean =>
  db.prepare(`SELECT 1 FROM tag_renames WHERE id = ? AND state = 'stopping'`).get(id) !== undefined;

export interface TagRenameDeps {
  cleanup: Database.Database;
  batches: BatchService;
  libraries(): { id: string; name: string }[];
  /** The server's own copy of a library's metadata.db (never the live one). */
  copyOf(libraryId: string): string;
  writer(): { ready: boolean; wait: string | null };
}

export class TagRenames {
  private list: List | null = null;
  private listing: Promise<unknown> = Promise.resolve();

  constructor(private readonly deps: TagRenameDeps) {
    setTagRenameProgress(() => {
      const j = this.active();
      if (!j) return null;
      const v = this.view(j);
      const undo = j.state === 'undoing';
      return { undo, done: v.done, total: undo ? v.undoTotal : v.total };
    });
  }

  private get db() {
    return this.deps.cleanup;
  }

  private active(): Job | undefined {
    return this.db
      .prepare(
        `SELECT * FROM tag_renames WHERE state IN ('running', 'stopping', 'undoing') LIMIT 1`,
      )
      .get() as Job | undefined;
  }

  private latest(tagId: string): Job | undefined {
    return this.db
      .prepare('SELECT * FROM tag_renames WHERE tag_id = ? ORDER BY id DESC LIMIT 1')
      .get(tagId) as Job | undefined;
  }

  /** The tag whose books are being renamed or put back now (its names can't change meanwhile). */
  busyTag(): string | null {
    return this.active()?.tag_id ?? null;
  }

  private view(j: Job): TagRenameJobView {
    const n = new Map(
      (
        this.db
          .prepare(
            'SELECT state, COUNT(*) AS n FROM tag_rename_books WHERE rename_id = ? GROUP BY state',
          )
          .all(j.id) as { state: string; n: number }[]
      ).map((r) => [r.state, r.n]),
    );
    const of = (s: string) => n.get(s) ?? 0;
    // The books of the batch being written count one by one.
    const now = this.db
      .prepare(
        `SELECT COUNT(*) AS n FROM tag_rename_batches t JOIN batch_items i ON i.batch_id = t.batch_id
         WHERE t.rename_id = ? AND t.settled = 0 AND i.state IN ('written', 'restored', 'skipped')`,
      )
      .get(j.id) as { n: number };
    const reasons = (
      this.db
        .prepare(
          `SELECT DISTINCT reason FROM tag_rename_books
           WHERE rename_id = ? AND state IN ('skipped', 'kept') AND reason IS NOT NULL LIMIT 3`,
        )
        .all(j.id) as { reason: string }[]
    ).map((r) => r.reason);
    return {
      id: j.id,
      state: j.state,
      pairs: JSON.parse(j.pairs_json) as TagPair[],
      total: j.total,
      done:
        j.state === 'undoing'
          ? j.undo_total - of('renamed') + now.n
          : j.total - of('waiting') - of('queued') + now.n,
      renamed: of('renamed'),
      left: of('waiting') + of('queued') + of('skipped'),
      undone: of('undone'),
      undoTotal: j.undo_total,
      error: j.error,
      reasons,
    };
  }

  /**
   * The books that carry an earlier name now: the server's copies of the libraries, with this
   * tag's own renames newer than the copy laid over them (a copy follows Calibre by minutes).
   */
  private async books(tagId: string): Promise<List> {
    const run = this.listing.then(() => this.readBooks(tagId));
    this.listing = run.catch(() => {});
    return run;
  }

  private async readBooks(tagId: string): Promise<List> {
    const pairs = renamePairs(getSettings(this.db).tagList, tagId);
    const libs = this.deps.libraries();
    const files = libs.map((l) => {
      const file = this.deps.copyOf(l.id);
      const st = fs.existsSync(file) ? fs.statSync(file) : null;
      return { ...l, file: st ? file : null, stamp: st ? `${st.mtimeMs}:${st.size}` : '-' };
    });
    const moved = this.db
      .prepare('SELECT MAX(updated_at) AS t, COUNT(*) AS n FROM tag_renames WHERE tag_id = ?')
      .get(tagId) as { t: number | null; n: number };
    const cache = JSON.stringify([tagId, pairs, files.map((f) => [f.id, f.stamp]), moved]);
    if (this.list?.cache === cache) return this.list;
    const old = new Set(pairs.map((p) => lower(p.from)));
    const books: Held[] = [];
    let tooLong = 0;
    if (pairs.length)
      for (const f of files) {
        if (!f.file) continue;
        for (const b of await this.readCopy(tagId, f.id, f.file, old)) {
          if (calibreNameBytes(b.calibreId, b.title, b.author) > NAME_MAX_BYTES) tooLong++;
          else books.push(b);
        }
      }
    const hash = createHash('sha1').update(JSON.stringify(pairs));
    for (const b of books) hash.update(`${b.libraryId}:${b.uuid};`);
    this.list = { cache, books, tooLong, key: hash.digest('hex') };
    return this.list;
  }

  private async readCopy(
    tagId: string,
    libraryId: string,
    file: string,
    old: ReadonlySet<string>,
  ): Promise<Held[]> {
    const copy = new Sqlite(file, { readonly: true, fileMustExist: true });
    try {
      const names = new Map<number, string>();
      for (const t of copy.prepare('SELECT id, name FROM tags').all() as {
        id: number;
        name: string;
      }[])
        if (old.has(lower(t.name))) names.set(t.id, t.name);
      const held = new Map<number, string[]>();
      const links = copy.prepare('SELECT book FROM books_tags_link WHERE tag = ?');
      for (const [id, name] of names)
        for (const l of links.all(id) as { book: number }[])
          held.set(l.book, [...(held.get(l.book) ?? []), name]);
      await pause();
      // This tag's writes the copy may not show yet, oldest first.
      const bookOf = copy.prepare(
        `SELECT b.id, b.uuid, b.title, b.last_modified,
                (SELECT a.name FROM books_authors_link l JOIN authors a ON a.id = l.author
                 WHERE l.book = b.id ORDER BY l.id LIMIT 1) AS author
         FROM books b WHERE b.id = ?`,
      );
      type Row = {
        id: number;
        uuid: string;
        title: string;
        last_modified: string | null;
        author: string | null;
      };
      const writes = this.db.prepare(
        `SELECT rb.rename_id, rb.position, rb.calibre_id, rb.calibre_uuid, rb.state, f.new_json,
                f.last_modified_after, f.restored_last_modified
         FROM tag_rename_books rb JOIN tag_renames r ON r.id = rb.rename_id
         JOIN field_undo f ON f.change_id = rb.change_id
         WHERE r.tag_id = ? AND rb.library_id = ? AND rb.state IN ('renamed', 'kept', 'undone')
           AND (rb.rename_id, rb.position) > (?, ?)
         ORDER BY rb.rename_id, rb.position LIMIT ${SLICE}`,
      );
      for (let at: [number, number] = [0, 0]; ; ) {
        const rows = writes.all(tagId, libraryId, ...at) as {
          rename_id: number;
          position: number;
          calibre_id: number;
          calibre_uuid: string;
          state: string;
          new_json: string;
          last_modified_after: string | null;
          restored_last_modified: string | null;
        }[];
        for (const w of rows) {
          const b = bookOf.get(w.calibre_id) as Row | undefined;
          if (!b || b.uuid !== w.calibre_uuid) continue;
          const wrote = parseCalibreDate(
            w.state === 'undone' ? w.restored_last_modified : w.last_modified_after,
          );
          const shown = parseCalibreDate(b.last_modified);
          if (wrote === null || (shown !== null && shown + 1 >= wrote)) continue;
          const d = JSON.parse(w.new_json) as { added: string[]; removed: string[] };
          const [off, on] = w.state === 'undone' ? [d.added, d.removed] : [d.removed, d.added];
          const gone = new Set([...off, ...on].map(lower));
          const now = (held.get(b.id) ?? []).filter((t) => !gone.has(lower(t)));
          for (const t of on) if (old.has(lower(t))) now.push(t);
          if (now.length) held.set(b.id, now);
          else held.delete(b.id);
        }
        await pause();
        if (rows.length < SLICE) break;
        at = [rows[rows.length - 1].rename_id, rows[rows.length - 1].position];
      }
      const out: Held[] = [];
      const ids = [...held.keys()].sort((a, b) => a - b);
      for (let i = 0; i < ids.length; i += SLICE) {
        for (const id of ids.slice(i, i + SLICE)) {
          const b = bookOf.get(id) as Row | undefined;
          if (!b?.uuid) continue;
          out.push({
            libraryId,
            calibreId: id,
            uuid: b.uuid,
            title: b.title,
            // Calibre keeps a comma in a name as "|".
            author: (b.author ?? 'Unknown').replace(/\|/g, ','),
            from: held.get(id)!,
          });
        }
        await pause();
      }
      return out;
    } finally {
      copy.close();
    }
  }

  async status(tagId: string): Promise<TagRenameStatus> {
    const busy = this.active();
    if (busy?.tag_id === tagId) {
      // Asked again and again while it runs: the job's own counts, never the libraries.
      const job = this.view(busy);
      const w = this.deps.writer();
      return {
        pairs: job.pairs,
        libraries: [],
        books: job.left,
        tooLong: 0,
        key: '',
        job,
        wait: w.ready ? null : w.wait,
      };
    }
    const list = await this.books(tagId);
    const held = new Set(list.books.flatMap((b) => b.from.map(lower)));
    const count = new Map<string, number>();
    for (const b of list.books) count.set(b.libraryId, (count.get(b.libraryId) ?? 0) + 1);
    const job = this.latest(tagId);
    const w = this.deps.writer();
    return {
      pairs: renamePairs(getSettings(this.db).tagList, tagId).filter((p) =>
        held.has(lower(p.from)),
      ),
      libraries: this.deps.libraries().map((l) => ({ ...l, books: count.get(l.id) ?? 0 })),
      books: list.books.length,
      tooLong: list.tooLong,
      key: list.key,
      job: job ? this.view(job) : null,
      wait: w.ready ? null : w.wait,
    };
  }

  /** The books of the list, by title; `q` finds a part of one. */
  async page(tagId: string, q: string, offset: number, limit: number) {
    const list = await this.books(tagId);
    const names = new Map(this.deps.libraries().map((l) => [l.id, l.name]));
    const find = q.trim().normalize('NFKC').toLowerCase();
    const hits = find
      ? list.books.filter((b) => b.title.normalize('NFKC').toLowerCase().includes(find))
      : list.books;
    return {
      total: hits.length,
      books: hits
        .slice(offset, offset + limit)
        .map((b) => ({ title: b.title, library: names.get(b.libraryId) ?? '' })),
    };
  }

  /** "Rename on N books": exactly the books shown (`key`), else the page shows them again. */
  async start(tagId: string, key: string, now = Date.now()): Promise<void> {
    if (this.active())
      throw new EditError(409, 'busy', 'Another tag is being renamed. Try again after it.');
    const list = await this.books(tagId);
    if (list.key !== key)
      throw new EditError(409, 'changed', 'The books changed since you opened this. Look again.');
    if (list.books.length === 0)
      throw new EditError(409, 'nothing', 'No book has an earlier name of this tag');
    const settings = getSettings(this.db).tagList;
    const all = renamePairs(settings, tagId);
    const used = new Set(list.books.flatMap((b) => b.from.map(lower)));
    const pairs = all.filter((p) => used.has(lower(p.from)));
    this.db.transaction(() => {
      if (this.active())
        throw new EditError(409, 'busy', 'Another tag is being renamed. Try again after it.');
      // Going on after a Stop (or with books that were left) is the same rename: Undo covers all.
      const last = this.latest(tagId);
      const goesOn =
        last !== undefined &&
        (last.state === 'stopped' || last.state === 'done') &&
        last.pairs_json === JSON.stringify(pairs) &&
        this.view(last).undone === 0;
      let id: number;
      let from = 0;
      if (goesOn) {
        id = last.id;
        this.db
          .prepare(`DELETE FROM tag_rename_books WHERE rename_id = ? AND state <> 'renamed'`)
          .run(id);
        const had = this.db
          .prepare(
            'SELECT COUNT(*) AS n, COALESCE(MAX(position), -1) AS at FROM tag_rename_books WHERE rename_id = ?',
          )
          .get(id) as { n: number; at: number };
        from = had.at + 1;
        this.db
          .prepare(
            `UPDATE tag_renames SET state = 'running', total = ?, error = NULL, updated_at = ? WHERE id = ?`,
          )
          .run(had.n + list.books.length, now, id);
      } else
        id = Number(
          this.db
            .prepare(
              `INSERT INTO tag_renames (tag_id, pairs_json, state, total, undo_total, created_at, updated_at)
               VALUES (?, ?, 'running', ?, 0, ?, ?)`,
            )
            .run(tagId, JSON.stringify(pairs), list.books.length, now, now).lastInsertRowid,
        );
      const add = this.db.prepare(
        `INSERT INTO tag_rename_books (rename_id, position, library_id, calibre_id, calibre_uuid, title, state)
         VALUES (?, ?, ?, ?, ?, ?, 'waiting')`,
      );
      list.books.forEach((b, i) =>
        add.run(id, from + i, b.libraryId, b.calibreId, b.uuid, b.title),
      );
    })();
    this.step(now);
  }

  stop(tagId: string, now = Date.now()): void {
    this.db
      .prepare(
        `UPDATE tag_renames SET state = 'stopping', updated_at = ? WHERE tag_id = ? AND state = 'running'`,
      )
      .run(now, tagId);
    this.step(now);
  }

  /** The latest rename of the tag put back, on the books that still have the new name. */
  undo(tagId: string, now = Date.now()): void {
    if (this.active())
      throw new EditError(409, 'busy', 'Another tag is being renamed. Try again after it.');
    const j = this.latest(tagId);
    const n = j ? this.view(j).renamed : 0;
    if (!j || n === 0) throw new EditError(409, 'nothing', 'There is nothing to put back');
    this.db
      .prepare(
        `UPDATE tag_renames SET state = 'undoing', undo_total = ?, error = NULL, updated_at = ? WHERE id = ?`,
      )
      .run(n, now, j.id);
    this.step(now);
  }

  /** Settles the batch that finished and queues the next one (called each round and after a batch). */
  step(now = Date.now()): void {
    const j = this.active();
    if (!j) return;
    const last = this.db
      .prepare(
        'SELECT batch_id, settled FROM tag_rename_batches WHERE rename_id = ? ORDER BY rowid DESC LIMIT 1',
      )
      .get(j.id) as { batch_id: string; settled: number } | undefined;
    if (last && !last.settled) {
      const b = this.deps.batches.get(last.batch_id);
      if (b && (b.state === 'planned' || b.state === 'claimed')) return;
      const error = b ? b.error : 'its batch is gone';
      this.settle(j, last.batch_id, error, now);
      if (error) {
        const undone = j.state === 'undoing' && this.view(j).left === 0;
        return this.end(j, undone ? 'done' : 'stopped', error, now);
      }
    }
    if (j.state === 'undoing') {
      if (!this.queueUndo(j, now)) this.end(j, 'undone', null, now);
    } else if (j.state === 'stopping') this.end(j, 'stopped', null, now);
    else if (!this.queueNext(j, now)) this.end(j, 'done', null, now);
  }

  private end(j: Job, state: JobState, error: string | null, now: number): void {
    this.db
      .prepare('UPDATE tag_renames SET state = ?, error = ?, updated_at = ? WHERE id = ?')
      .run(state, error ? error.slice(0, 500) : null, now, j.id);
  }

  private settle(j: Job, batchId: string, error: string | null, now: number): void {
    this.db.transaction(() => {
      const rows = this.db
        .prepare(`SELECT i.change_id, i.state, i.detail FROM batch_items i WHERE i.batch_id = ?`)
        .all(batchId) as { change_id: number; state: string; detail: string | null }[];
      const set = this.db.prepare(
        'UPDATE tag_rename_books SET state = ?, reason = ? WHERE change_id = ? AND rename_id = ?',
      );
      for (const r of rows) {
        if (j.state === 'undoing') {
          if (r.state === 'restored') set.run('undone', null, r.change_id, j.id);
          // An Undo that stopped or failed can be pressed again; a changed book stays as it is.
          else if (r.state === 'skipped' && !error) set.run('kept', r.detail, r.change_id, j.id);
        } else if (r.state === 'written') set.run('renamed', null, r.change_id, j.id);
        else if (error || r.detail === RENAME_STOPPED) set.run('waiting', null, r.change_id, j.id);
        else set.run(r.detail === RENAME_GONE ? 'gone' : 'skipped', r.detail, r.change_id, j.id);
      }
      this.db.prepare('UPDATE tag_rename_batches SET settled = 1 WHERE batch_id = ?').run(batchId);
      this.db.prepare('UPDATE tag_renames SET updated_at = ? WHERE id = ?').run(now, j.id);
    })();
  }

  private remember(j: Job, batchId: string): void {
    this.db
      .prepare('INSERT INTO tag_rename_batches (batch_id, rename_id, settled) VALUES (?, ?, 0)')
      .run(batchId, j.id);
  }

  private queueNext(j: Job, now: number): boolean {
    const pacing = getSettings(this.db).pacing;
    const size = Math.min(Math.max(1, pacing.batchSize), Math.max(MIN_BATCH, pacing.lookupChunk));
    const next = this.db
      .prepare(
        `SELECT position, library_id, calibre_id, calibre_uuid, title FROM tag_rename_books
         WHERE rename_id = ? AND state = 'waiting' ORDER BY position LIMIT ?`,
      )
      .all(j.id, size) as {
      position: number;
      library_id: string;
      calibre_id: number;
      calibre_uuid: string;
      title: string;
    }[];
    if (next.length === 0) return false;
    const books = next.filter((b) => b.library_id === next[0].library_id);
    const pairs = JSON.parse(j.pairs_json) as TagPair[];
    const change = JSON.stringify({
      add: [...new Set(pairs.map((p) => p.to))],
      remove: pairs.map((p) => p.from),
      pairs,
    });
    this.db.transaction(() => {
      const insert = this.db.prepare(
        `INSERT INTO proposed_changes (stage, library_id, calibre_id, calibre_uuid, field, old_json,
           new_json, source, evidence_json, class, review_reason, state, decided_by, decided_at,
           created_at, updated_at)
         VALUES (?, ?, ?, ?, 'tags', '[]', ?, 'user', ?, 'auto', NULL, 'proposed', 'user', ?, ?, ?)`,
      );
      const mark = this.db.prepare(
        `UPDATE tag_rename_books SET state = 'queued', change_id = ? WHERE rename_id = ? AND position = ?`,
      );
      const ids = books.map((b) => {
        const id = Number(
          insert.run(
            EDIT_STAGE,
            b.library_id,
            b.calibre_id,
            b.calibre_uuid,
            change,
            JSON.stringify({ title: b.title, edit: 'rename', tagRename: j.id }),
            now,
            now,
            now,
          ).lastInsertRowid,
        );
        mark.run(id, j.id, b.position);
        return id;
      });
      this.remember(
        j,
        this.deps.batches.createBatch(EDIT_STAGE, books[0].library_id, 'apply', null, ids, now).id,
      );
    })();
    return true;
  }

  /** One written batch put back at a time, the newest first. */
  private queueUndo(j: Job, now: number): boolean {
    const b = this.db
      .prepare(
        `SELECT p.batch_id, p.library_id FROM tag_rename_books rb JOIN proposed_changes p ON p.id = rb.change_id
         WHERE rb.rename_id = ? AND rb.state = 'renamed' ORDER BY rb.position DESC LIMIT 1`,
      )
      .get(j.id) as { batch_id: string; library_id: string } | undefined;
    if (!b) return false;
    const ids = (
      this.db
        .prepare(
          `SELECT rb.change_id AS id FROM tag_rename_books rb JOIN proposed_changes p ON p.id = rb.change_id
           WHERE rb.rename_id = ? AND rb.state = 'renamed' AND p.batch_id = ? ORDER BY rb.position`,
        )
        .all(j.id, b.batch_id) as { id: number }[]
    ).map((r) => r.id);
    this.db.transaction(() => {
      this.remember(
        j,
        this.deps.batches.createBatch(EDIT_STAGE, b.library_id, 'undo', b.batch_id, ids, now).id,
      );
    })();
    return true;
  }
}
