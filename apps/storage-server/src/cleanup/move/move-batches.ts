/**
 * Manga part A: the move's batches (stage 11, MOVE_STAGE). One book per item, each step reported
 * by the sidecar and acknowledged before the next (as stage 1's removals):
 *
 *   pending  -> verified  the book is in the old library as selected (same record, same
 *                          last_modified, EPUB present); the sidecar listed every field
 *   verified -> exported  exported into the quarantine (stage 1's command): the quarantine copy,
 *                          and what is added to the new library
 *   exported -> tagged    added to the new library with every field and checked there: the
 *                          sidecar compared every field it can list; the server compared the
 *                          stored EPUB (byte for byte, else every file inside: Calibre's DeDRM
 *                          packs it again), the cover and the title sort (checkArrived). Reported with
 *                          the new copy's Calibre id and UUID.
 *   tagged   -> removed   removed from the old library the usual way (Calibre's trash); the reader
 *                          keeps the same book (move-handoff.ts) and the cleanup's state follows
 *                          the book (rekey.ts), recorded in calibre_moves.
 *
 * Undo (newest batch first): the old library's copy comes back (Calibre's trash, else the
 * quarantine export), any field changed on the moved copy since the move is written onto it, the
 * moved copy is exported to the quarantine and removed, and the reader and the cleanup's state go
 * back with it. One item step: restored (with the copy now in the old library).
 *
 * The batch holds the index of both libraries while claimed, and the next batch waits until both
 * indexes took the last one in.
 */
import path from 'path';
import { sha256File } from '../file-hash';
import { snapshotFile } from '../../calibre/indexer';
import { getIndexState, getLibrary } from '../../calibre/libraries';
import { lookupLiveBook } from '../../calibre/live-book';
import {
  METADATA_DB,
  openSourceDatabase,
  openSourceFile,
  resolveInside,
  statFile,
} from '../../calibre/source-fs';
import type {
  BatchDeps,
  BatchRow,
  BatchService,
  ItemReport,
  ItemState,
  SidecarBatch,
  SidecarItem,
} from '../batches';
import { BatchError, summarizeReasons } from '../batches';
import { MOVE_STAGE } from '../field-stages';
import { booksWithReaderData, findCalibreSource, presentBookCount } from '../handoff';
import { getSettings } from '../settings';
import { moveReaderSource, moveReaderSourceBack, type MoveHandoff } from './move-handoff';
import { memoryOpener, readWhole, sameEpubContents, sha256Of } from './epub-same';
import {
  rekeyCleanupState,
  rekeyLanguageMove,
  rekeyLanguageMoveBack,
  type BookIdentity,
} from './rekey';
import { markedLanguage } from '../edits/yours';
import { ENGLISH_MARK, LANG_REASON_TEXT } from './language';
import { moveKindOf, pauseMoveOf, type MoveKind } from './lang-state';

/** What a move proposal (stage 11, field 'book') keeps as its evidence. */
export interface MoveEvidence {
  title: string;
  authors: string[];
  series: string | null;
  formats: string[];
  tags: string[];
  matched: string[];
  lastModified: string | null;
  epubPath: string | null;
  epubSize: number | null;
  chars: number | null;
  hold: string | null;
  holdDetail: string | null;
  readerBookId: string | null;
  readerHasData: boolean;
  targetLibraryId: string;
  /** Set by "Move it anyway" / "Keep it here" on the card. */
  choice?: 'move' | 'keep';
}

/** What the sidecar keeps on an item (batch_items.move_json). */
/**
 * calibre's comic names. Its content server runs the "Archive Extract" import plugin on every
 * remote add: an archive of only jpg/jpeg/png pages is stored under its comic name, byte for byte
 * the same file (calibre 9.18; proven 2026-12-07 with Jumidoro V07's ZIP, which made the move
 * fail with "Not every format arrived").
 */
export const COMIC_RENAMES: Readonly<Record<string, string>> = {
  ZIP: 'CBZ',
  RAR: 'CBR',
  '7Z': 'CB7',
};

/** A format the move's add stored under its comic name; `sha256` the exported file's. */
export interface FormatRename {
  from: string;
  to: string;
  sha256: string;
}

/** The renames a sidecar reported, checked; null when they aren't calibre's comic renames. */
export function formatRenames(v: unknown): FormatRename[] | null {
  if (!Array.isArray(v) || v.length > Object.keys(COMIC_RENAMES).length) return null;
  const out: FormatRename[] = [];
  for (const x of v) {
    if (!x || typeof x !== 'object') return null;
    const r = x as Record<string, unknown>;
    if (typeof r.from !== 'string' || typeof r.to !== 'string' || typeof r.sha256 !== 'string')
      return null;
    const from = r.from.toUpperCase();
    const to = COMIC_RENAMES[from];
    if (!to || to !== r.to.toUpperCase() || !/^[0-9a-f]{64}$/.test(r.sha256)) return null;
    if (out.some((o) => o.from === from)) return null;
    out.push({ from, to, sha256: r.sha256 });
  }
  return out;
}

export interface MoveItemNote {
  added?: { calibreId: number; uuid: string };
  /** apply: the copy an earlier batch left in the new library for this book (noteLeftovers). */
  leftover?: { calibreId: number; uuid: string };
  /** The fields the sidecar listed on the old copy (written back on Undo when changed). */
  fields?: Record<string, unknown>;
  fixed?: string[];
  /** The formats calibre stored under their comic names (the server compared the bytes). */
  renamed?: FormatRename[];
  /**
   * apply: only the old record's removal is left (`added`: the copy an earlier batch added and
   * checked; the old record has lost its EPUB file since). The copy keeps its own reader book and
   * cleanup state; no Undo (it would bring back a record without its file).
   */
  finish?: boolean;
}

/** A move item as the sidecar gets it. */
export interface SidecarMoveItem extends SidecarItem {
  move: {
    added: { calibreId: number; uuid: string } | null;
    leftover?: { calibreId: number; uuid: string } | null;
    /** undo: the moved copy in the new library, and the fields it had when it arrived. */
    movedCopy?: { calibreId: number; uuid: string } | null;
    fieldsAtMove?: Record<string, unknown> | null;
  };
}

/** A copy an earlier batch added and checked in the new library (earlierCopies). */
interface EarlierCopy {
  added: { calibreId: number; uuid: string };
  fields?: Record<string, unknown>;
}

/**
 * The moves of a batch that Undo brings back: not a finished one (`finish`: its Undo would bring
 * back the old record without its file and take out the copy that holds it).
 */
const UNDOABLE = `JOIN batch_items i ON i.batch_id = m.batch_id AND i.change_id = m.change_id
  WHERE m.batch_id = ? AND m.state = 'moved' AND json_extract(i.move_json, '$.finish') IS NULL`;

const APPLY_STEPS: Record<string, ItemState[]> = {
  pending: ['verified', 'skipped', 'failed'],
  verified: ['exported', 'skipped', 'failed'],
  exported: ['tagged', 'skipped', 'failed'],
  tagged: ['removed', 'skipped', 'failed'],
};

/**
 * A book as Calibre's live metadata.db holds it now (read-only), by its Calibre id first and on
 * the live lookup's thread (calibre/live-book.ts): the UUID search read the whole table on the
 * server's main thread, 6-10 s per book on the NAS (the Library showed offline, 2026-11-28).
 */
async function liveBook(
  libraryDir: string,
  uuid: string,
  calibreId: number | null,
): Promise<{
  id: number;
  path: string;
  epub: string | null;
  hasCover: boolean;
  sort: string;
  /** Each format's file, relative to the library folder. */
  formats: Map<string, string>;
} | null> {
  try {
    const b = await lookupLiveBook(path.join(libraryDir, METADATA_DB), { uuid, calibreId });
    if (!b) return null;
    return {
      id: b.id,
      path: b.path,
      epub: b.formats.get('EPUB') ?? null,
      hasCover: b.hasCover,
      sort: b.sort,
      formats: b.formats,
    };
  } catch {
    return null;
  }
}

export class MoveBatches {
  constructor(
    private readonly batches: BatchService,
    private readonly deps: BatchDeps,
  ) {}

  private get db() {
    return this.deps.cleanup;
  }

  private libraryDir(libraryId: string): string {
    const lib = getLibrary(this.deps.main, libraryId);
    if (!lib || !this.deps.calibreDir) throw new Error('The library is not available');
    return path.join(this.deps.calibreDir, lib.folder);
  }

  /** The move batch the index hasn't taken in yet (the next one waits for it). */
  awaitingIngest(): BatchRow | null {
    return this.batches.awaitingIngest(MOVE_STAGE);
  }

  /**
   * The next move batch: the run's automatic moves (at most the batch size and the % cap of the
   * old library), each checked first against the reader's snapshot: the same record, unchanged
   * since the selection, its EPUB still there. A large share changed pauses the move (lessons 1).
   */
  async plan(
    libraryId: string,
    targetId: string,
    analysisId: string,
    shouldStop: () => boolean = () => false,
    kind: MoveKind = 'manga',
  ): Promise<{ batch: BatchRow | null; reason: string | null }> {
    if (this.batches.open()) return { batch: null, reason: 'A batch is being applied' };
    if (this.awaitingIngest())
      return { batch: null, reason: "Waiting for the reader's index to take in the last move" };
    const settings = getSettings(this.db);
    const present = presentBookCount(this.deps.main, libraryId);
    // The move's own batch size: between batches it waits for the reader to index both
    // libraries again (several minutes each time); a run of failures stops a batch early
    // (move.stopAfterFailures), so a bigger batch risks no more books than a small one.
    const cap = Math.max(
      1,
      Math.min(
        settings.move.batchSize,
        Math.floor((present * settings.pacing.maxBatchPercent) / 100),
      ),
    );
    const candidates = this.db
      .prepare(
        `SELECT id, calibre_id, calibre_uuid, evidence_json FROM proposed_changes INDEXED BY proposed_changes_move
         WHERE stage = ${MOVE_STAGE} AND library_id = ? AND analysis_id = ? AND state = 'proposed'
           AND class = 'auto'
         ORDER BY id LIMIT ?`,
      )
      .all(libraryId, analysisId, cap) as {
      id: number;
      calibre_id: number;
      calibre_uuid: string;
      evidence_json: string;
    }[];
    if (candidates.length === 0) return { batch: null, reason: null };
    const snapshot = snapshotFile(this.deps.cacheDir, libraryId);
    const live = new Map<
      string,
      { id: number; lastModified: string | null; path: string; epub: string | null }
    >();
    {
      const sdb = openSourceDatabase(snapshot);
      try {
        const q = sdb.prepare(
          `SELECT b.id, b.last_modified, b.path, d.name FROM books b
           LEFT JOIN data d ON d.book = b.id AND d.format = 'EPUB' WHERE b.uuid = ?`,
        );
        for (const c of candidates) {
          const r = q.get(c.calibre_uuid) as
            | { id: number; last_modified: string | null; path: string; name: string | null }
            | undefined;
          if (r)
            live.set(c.calibre_uuid, {
              id: r.id,
              lastModified: r.last_modified,
              path: r.path,
              epub: r.name ? `${r.path}/${r.name}.epub` : null,
            });
        }
      } finally {
        sdb.close();
      }
    }
    const libDir = this.libraryDir(libraryId);
    const skipped: { id: number; reason: string }[] = [];
    const ok: number[] = [];
    /** Books whose earlier move only has the old record's removal left (finishable). */
    const finish = new Map<number, EarlierCopy>();
    let earlier: Map<string, EarlierCopy> | undefined;
    /** Marked with another language since the selection: no sign of a changed library. */
    let marked = 0;
    for (const c of candidates) {
      if (shouldStop()) return { batch: null, reason: null };
      const ev = JSON.parse(c.evidence_json) as MoveEvidence;
      const b = live.get(c.calibre_uuid);
      const yours = kind === 'language' ? markedLanguage(this.db, libraryId, c.calibre_uuid) : null;
      if (yours && yours !== ENGLISH_MARK) {
        skipped.push({ id: c.id, reason: LANG_REASON_TEXT.yours });
        marked++;
        continue;
      }
      if (!b || b.id !== c.calibre_id) {
        skipped.push({ id: c.id, reason: 'The book is no longer in Calibre' });
        continue;
      }
      if (!b.epub) {
        skipped.push({ id: c.id, reason: 'The book has no EPUB in Calibre any more' });
        continue;
      }
      if (b.lastModified !== ev.lastModified) {
        skipped.push({ id: c.id, reason: 'The book was changed in Calibre since the selection' });
        continue;
      }
      const st = await statFile(resolveInside(libDir, b.epub));
      if (!st) {
        earlier ??= this.earlierCopies(libraryId, targetId);
        const done = await this.finishable(libraryId, targetId, c.calibre_uuid, earlier);
        if (done && 'copy' in done) {
          finish.set(c.id, done.copy);
          ok.push(c.id);
        } else
          skipped.push({ id: c.id, reason: done?.reason ?? "The book's EPUB file can't be read" });
        continue;
      }
      ok.push(c.id);
    }
    const share = (100 * (skipped.length - marked)) / Math.max(cap, candidates.length);
    if (skipped.length > 0 && share > settings.libraryChangedPausePercent) {
      pauseMoveOf(
        this.db,
        kind,
        'library_changed',
        `${skipped.length} of the next ${candidates.length} books to move changed in Calibre since the selection (${summarizeReasons(skipped)}). ` +
          'Nothing was moved or skipped. Select again: the books are read again and a new spot check is drawn.',
      );
      return { batch: null, reason: 'Calibre changed since the selection' };
    }
    if (skipped.length > 0) {
      const mark = this.db.prepare(
        `UPDATE proposed_changes SET state = 'skipped', review_reason = ?, updated_at = ? WHERE id = ?`,
      );
      const now = Date.now();
      this.db.transaction(() => {
        for (const s of skipped) mark.run(s.reason, now, s.id);
      })();
    }
    if (ok.length === 0) return { batch: null, reason: null };
    const made = this.batches.createApplyBatch(MOVE_STAGE, libraryId, ok);
    if (!made.batch) return made;
    const batch = made.batch;
    this.db
      .prepare('UPDATE batches SET target_library_id = ?, move_kind = ? WHERE id = ?')
      .run(targetId, kind, batch.id);
    this.noteLeftovers(batch.id, libraryId, targetId);
    this.noteFinishes(batch.id, finish);
    return { batch: this.batches.get(batch.id), reason: null };
  }

  /**
   * The copies earlier batches added and checked in the new library (`added` is noted only with
   * the tagged step) for books whose old copy then stayed (the item failed), by the book's UUID in
   * the old library: the latest failed item wins.
   */
  private earlierCopies(
    libraryId: string,
    targetId: string,
    exceptBatch = '',
  ): Map<string, EarlierCopy> {
    const left = this.db
      .prepare(
        `SELECT c.calibre_uuid AS uuid, i.move_json FROM batch_items i
         JOIN batches b ON b.id = i.batch_id
         JOIN proposed_changes c ON c.id = i.change_id
         WHERE b.stage = ${MOVE_STAGE} AND b.kind = 'apply' AND b.id <> ? AND b.library_id = ?
           AND b.target_library_id = ? AND i.state = 'failed'
           AND json_extract(i.move_json, '$.added') IS NOT NULL
         ORDER BY i.id`,
      )
      .all(exceptBatch, libraryId, targetId) as { uuid: string; move_json: string }[];
    const byUuid = new Map<string, EarlierCopy>();
    for (const r of left) {
      const note = JSON.parse(r.move_json) as MoveItemNote;
      if (note.added) byUuid.set(r.uuid, { added: note.added, fields: note.fields });
    }
    return byUuid;
  }

  /**
   * A book whose old record lost its EPUB file after an earlier move added and checked its copy
   * (live 2026-11-28: Calibre's remove deleted the files and kept the record) has only the old
   * record's removal left: the copy, read from the new library's snapshot and disk, is the one
   * noted, with its EPUB there. Never when the old record's reader book holds reading data or a
   * field or mark of the user's is on the old record (that would be left behind): then the reason.
   */
  private async finishable(
    libraryId: string,
    targetId: string,
    uuid: string,
    earlier: Map<string, EarlierCopy>,
  ): Promise<{ copy: EarlierCopy } | { reason: string } | null> {
    const e = earlier.get(uuid);
    if (!e) return null;
    const sdb = openSourceDatabase(snapshotFile(this.deps.cacheDir, targetId));
    let row: { id: number; path: string; name: string | null } | undefined;
    try {
      row = sdb
        .prepare(
          `SELECT b.id, b.path, d.name FROM books b
           LEFT JOIN data d ON d.book = b.id AND d.format = 'EPUB' WHERE b.uuid = ?`,
        )
        .get(e.added.uuid) as typeof row;
    } finally {
      sdb.close();
    }
    if (!row || row.id !== e.added.calibreId || !row.name) return null;
    const copyEpub = resolveInside(this.libraryDir(targetId), `${row.path}/${row.name}.epub`);
    if (!(await statFile(copyEpub))) return null;
    const src = findCalibreSource(this.deps.main, libraryId, uuid);
    if (src && booksWithReaderData(this.deps.main, [src.bookId]).size > 0)
      return {
        reason: `The book's EPUB file is gone and its copy is already in ${getLibrary(this.deps.main, targetId)?.name ?? targetId} (id ${e.added.calibreId}), but the old record's reader book holds reading data: not removed`,
      };
    const yours = (table: string) =>
      this.db
        .prepare(`SELECT 1 FROM ${table} WHERE library_id = ? AND calibre_uuid = ? LIMIT 1`)
        .get(libraryId, uuid) !== undefined;
    if (yours('user_fields') || yours('calibre_marks'))
      return {
        reason: `The book's EPUB file is gone and its copy is already in ${getLibrary(this.deps.main, targetId)?.name ?? targetId} (id ${e.added.calibreId}), but the old record has fields or marks of yours: not removed`,
      };
    return { copy: e };
  }

  /** The finishable books' items start at tagged: the sidecar checks the copy, then removes. */
  private noteFinishes(batchId: string, finish: Map<number, EarlierCopy>): void {
    if (finish.size === 0) return;
    const set = this.db.prepare(
      `UPDATE batch_items SET state = 'tagged', move_json = ?, updated_at = ?
       WHERE batch_id = ? AND change_id = ? AND state = 'pending'`,
    );
    const now = Date.now();
    this.db.transaction(() => {
      for (const [changeId, e] of finish) {
        const note: MoveItemNote = { added: e.added, finish: true };
        if (e.fields) note.fields = e.fields;
        set.run(JSON.stringify(note), now, batchId, changeId);
      }
    })();
  }

  /**
   * A book whose earlier move failed after its copy was added and checked in the new library
   * (the old copy could not be removed: live 2026-11-28, Calibre locked by a reader of
   * metadata.db) still has that copy there. Its item in the new batch carries it
   * (`move_json.leftover`) and the sidecar uses it, checked again, instead of adding a second
   * copy. Only failed items count: a copy taken out again after a failure is never reported as
   * added; one that is gone by now is added afresh (the sidecar looks).
   */
  private noteLeftovers(batchId: string, libraryId: string, targetId: string): void {
    const byUuid = this.earlierCopies(libraryId, targetId, batchId);
    if (byUuid.size === 0) return;
    const items = this.db
      .prepare(
        `SELECT i.id, c.calibre_uuid AS uuid FROM batch_items i
         JOIN proposed_changes c ON c.id = i.change_id WHERE i.batch_id = ?`,
      )
      .all(batchId) as { id: number; uuid: string }[];
    const set = this.db.prepare('UPDATE batch_items SET move_json = ? WHERE id = ?');
    this.db.transaction(() => {
      for (const it of items) {
        const leftover = byUuid.get(it.uuid)?.added;
        if (leftover) set.run(JSON.stringify({ leftover }), it.id);
      }
    })();
  }

  /** The batch as the sidecar gets it (its two libraries are added by BatchService). */
  sidecarView(batch: BatchRow, base: Omit<SidecarBatch, 'items'>): SidecarBatch {
    if (batch.kind === 'apply') {
      const rows = this.db
        .prepare(
          `SELECT i.id AS item_id, i.change_id, i.state, i.quarantine_dir, i.export_sha256, i.move_json,
                  c.calibre_id, c.calibre_uuid, c.evidence_json
           FROM batch_items i JOIN proposed_changes c ON c.id = i.change_id
           WHERE i.batch_id = ? ORDER BY i.position`,
        )
        .all(batch.id) as {
        item_id: number;
        change_id: number;
        state: ItemState;
        quarantine_dir: string | null;
        export_sha256: string | null;
        move_json: string | null;
        calibre_id: number;
        calibre_uuid: string;
        evidence_json: string;
      }[];
      const items: SidecarMoveItem[] = rows.map((r) => {
        const ev = JSON.parse(r.evidence_json) as MoveEvidence;
        const note = r.move_json ? (JSON.parse(r.move_json) as MoveItemNote) : {};
        return {
          itemId: r.item_id,
          changeId: r.change_id,
          state: r.state,
          quarantineDir: r.quarantine_dir,
          calibreId: r.calibre_id,
          uuid: r.calibre_uuid,
          title: ev.title,
          lastModified: ev.lastModified,
          formats: ev.formats,
          sha256: r.export_sha256 ?? '',
          kept: { calibreId: 0, uuid: '' },
          addTags: [],
          move: { added: note.added ?? null, leftover: note.leftover ?? null },
        };
      });
      return { ...base, items, stopAfterFailures: getSettings(this.db).move.stopAfterFailures };
    }
    const rows = this.db
      .prepare(
        `SELECT i.id AS item_id, i.change_id, i.state, m.from_calibre_id, m.from_uuid, m.to_calibre_id,
                m.to_uuid, m.fields_json, c.evidence_json, a.quarantine_dir
         FROM batch_items i JOIN proposed_changes c ON c.id = i.change_id
         JOIN calibre_moves m ON m.change_id = i.change_id AND m.batch_id = ?
         LEFT JOIN batch_items a ON a.batch_id = ? AND a.change_id = i.change_id
         WHERE i.batch_id = ? ORDER BY i.position`,
      )
      .all(batch.undoOf, batch.undoOf, batch.id) as {
      item_id: number;
      change_id: number;
      state: ItemState;
      from_calibre_id: number;
      from_uuid: string;
      to_calibre_id: number;
      to_uuid: string;
      fields_json: string | null;
      evidence_json: string;
      quarantine_dir: string | null;
    }[];
    const items: SidecarMoveItem[] = rows.map((r) => {
      const ev = JSON.parse(r.evidence_json) as MoveEvidence;
      return {
        itemId: r.item_id,
        changeId: r.change_id,
        state: r.state,
        quarantineDir: r.quarantine_dir,
        calibreId: r.from_calibre_id,
        uuid: r.from_uuid,
        title: ev.title,
        lastModified: ev.lastModified,
        formats: ev.formats,
        sha256: '',
        kept: { calibreId: 0, uuid: '' },
        addTags: [],
        move: {
          added: null,
          movedCopy: { calibreId: r.to_calibre_id, uuid: r.to_uuid },
          fieldsAtMove: r.fields_json
            ? (JSON.parse(r.fields_json) as Record<string, unknown>)
            : null,
        },
      };
    });
    return { ...base, items };
  }

  /**
   * The server's half of the check after the add: the copy in the new library holds the same
   * EPUB (byte for byte), the same cover (byte for byte, or none on both) and the same title
   * sort (calibredb can't list the sort through the content server). Read-only.
   *
   * `renamed`: formats calibre stored under their comic names as it added the copy (its "Archive
   * Extract" import plugin, run by the content server itself); each counts as arrived only when
   * the copy holds the comic name and not the old one, the book held the old one and not the comic
   * name, and the stored file is byte for byte the book's own file and the export the sidecar
   * hashed. `renamedChecked` says how many were compared (a sidecar never takes one as checked
   * without it).
   */
  async checkArrived(
    batchId: string,
    itemId: number,
    copy: { calibreId: number; uuid: string },
    renamed: FormatRename[] = [],
  ): Promise<{ ok: boolean; problems: string[]; renamedChecked: number }> {
    const batch = this.batches.requireClaimed(batchId);
    if (batch.stage !== MOVE_STAGE || batch.kind !== 'apply' || !batch.targetLibraryId)
      throw new BatchError(409, 'bad_batch', 'Not a move batch');
    const item = this.db
      .prepare(
        `SELECT i.export_sha256, c.calibre_uuid, c.calibre_id FROM batch_items i JOIN proposed_changes c ON c.id = i.change_id
         WHERE i.id = ? AND i.batch_id = ?`,
      )
      .get(itemId, batchId) as
      | { export_sha256: string | null; calibre_uuid: string; calibre_id: number | null }
      | undefined;
    if (!item) throw new BatchError(404, 'not_found', 'No such item in this batch');
    const problems: string[] = [];
    const fromDir = this.libraryDir(batch.libraryId);
    const toDir = this.libraryDir(batch.targetLibraryId);
    const to = await liveBook(toDir, copy.uuid, copy.calibreId);
    const from = await liveBook(fromDir, item.calibre_uuid, item.calibre_id);
    if (!to || to.id !== copy.calibreId) {
      problems.push('The new library does not show the added copy yet');
      return { ok: false, problems, renamedChecked: 0 };
    }
    if (!to.epub) problems.push('The added copy has no EPUB');
    else if (item.export_sha256) {
      try {
        const stored = resolveInside(toDir, to.epub);
        // Each copy is read once: its SHA-256 and, when needed, its files from the same read.
        const storedBuf = await readWhole(stored);
        const sha = storedBuf ? await sha256Of(storedBuf) : await sha256File(stored);
        if (sha !== item.export_sha256) {
          // Calibre's file-type plugins (DeDRM) pack the EPUB again as it is added: the copy is
          // the same EPUB when every file inside is (epub-same.ts; decided 2026-11-25). Compared
          // with the book's own EPUB in the old library, whose bytes the export step matched.
          if (!from?.epub)
            problems.push(
              'The EPUB stored in the new library differs from the exported one, and the book’s own EPUB is gone',
            );
          else {
            const own = resolveInside(fromDir, from.epub);
            const ownBuf = storedBuf ? await readWhole(own) : null;
            const ownSha = ownBuf ? await sha256Of(ownBuf) : await sha256File(own);
            if (ownSha !== item.export_sha256)
              problems.push('The book’s EPUB changed in the old library since it was exported');
            else {
              const c = await sameEpubContents(
                own,
                stored,
                storedBuf && ownBuf
                  ? memoryOpener(
                      new Map([
                        [own, ownBuf],
                        [stored, storedBuf],
                      ]),
                    )
                  : openSourceFile,
              );
              if (!c.same)
                problems.push(
                  `The EPUB stored in the new library differs from the book’s: ${c.problem}`,
                );
            }
          }
        }
      } catch (err) {
        problems.push(`The added copy's EPUB can't be read: ${(err as Error).message}`);
      }
    }
    if (from) {
      if (from.hasCover !== to.hasCover)
        problems.push(
          from.hasCover ? 'The cover did not arrive' : 'The copy got a cover the book did not have',
        );
      else if (from.hasCover) {
        try {
          const [a, b] = await Promise.all([
            sha256File(resolveInside(fromDir, `${from.path}/cover.jpg`)),
            sha256File(resolveInside(toDir, `${to.path}/cover.jpg`)),
          ]);
          if (a !== b) problems.push('The cover in the new library differs from the book’s');
        } catch (err) {
          problems.push(`The covers can't be compared: ${(err as Error).message}`);
        }
      }
      if (from.sort !== to.sort)
        problems.push(`The title sort differs ("${to.sort}" for "${from.sort}")`);
    } else problems.push('The book is no longer in the old library');
    let renamedChecked = 0;
    for (const r of renamed) {
      const stored = to.formats.get(r.to);
      const own = from?.formats.get(r.from);
      if (to.formats.has(r.from)) problems.push(`The added copy has both ${r.from} and ${r.to}`);
      else if (!stored) problems.push(`The added copy has no ${r.to} for the book's ${r.from}`);
      else if (!from)
        continue; // said above
      else if (from.formats.has(r.to)) problems.push(`The book already has a ${r.to}`);
      else if (!own) problems.push(`The book's own ${r.from} is gone`);
      else
        try {
          // One after the other: both are on the library disk.
          const storedSha = await sha256File(resolveInside(toDir, stored));
          const ownSha = await sha256File(resolveInside(fromDir, own));
          if (ownSha !== r.sha256)
            problems.push(`The book's ${r.from} changed in the old library since it was exported`);
          else if (storedSha !== r.sha256)
            problems.push(`The ${r.to} stored in the new library is not the book's ${r.from}`);
          else renamedChecked++;
        } catch (err) {
          problems.push(`The ${r.to} can't be compared: ${(err as Error).message}`);
        }
    }
    return { ok: problems.length === 0, problems, renamedChecked };
  }

  /** One step of one item (BatchService.report hands move batches here). */
  report(
    batch: BatchRow,
    itemId: number,
    report: ItemReport & { fields?: Record<string, unknown>; fixed?: string[] },
    now: number,
  ): { state: ItemState } {
    if (batch.kind === 'apply' && !batch.snapshotSaved && report.step !== 'skipped') {
      throw new BatchError(
        409,
        'snapshot_first',
        'Save the metadata.db snapshot before the first item',
      );
    }
    const item = this.db
      .prepare('SELECT * FROM batch_items WHERE id = ? AND batch_id = ?')
      .get(itemId, batch.id) as
      | { id: number; change_id: number; state: ItemState; move_json: string | null }
      | undefined;
    if (!item) throw new BatchError(404, 'not_found', 'No such item in this batch');
    this.batches.progress(batch.id, now);
    if (item.state === report.step) return { state: item.state };
    const detail = report.detail ? String(report.detail).slice(0, 2000) : null;
    if (batch.kind === 'undo') {
      if (item.state !== 'pending' || !['restored', 'failed', 'skipped'].includes(report.step))
        throw new BatchError(409, 'bad_step', `Can't go from ${item.state} to ${report.step}`);
      this.db.transaction(() => {
        if (report.step === 'restored') this.recordMoveBack(batch, item.change_id, report, now);
        this.db
          .prepare(
            `UPDATE batch_items SET state = ?, method = ?, detail = ?, updated_at = ? WHERE id = ?`,
          )
          .run(report.step, report.method ?? null, detail, now, itemId);
      })();
      return { state: report.step };
    }
    if (!(APPLY_STEPS[item.state] ?? []).includes(report.step))
      throw new BatchError(409, 'bad_step', `Can't go from ${item.state} to ${report.step}`);
    const note: MoveItemNote = item.move_json ? (JSON.parse(item.move_json) as MoveItemNote) : {};
    if (report.step === 'exported' && (!report.quarantineDir || !report.exportSha256))
      throw new BatchError(400, 'bad_report', 'exported needs quarantineDir and exportSha256');
    if (report.step === 'tagged') {
      if (typeof report.calibreId !== 'number' || !report.uuid)
        throw new BatchError(400, 'bad_report', 'The added copy needs its calibreId and uuid');
      note.added = { calibreId: report.calibreId, uuid: report.uuid };
      if (report.fields) note.fields = report.fields;
      if (report.fixed) note.fixed = report.fixed;
      if (report.renamed) note.renamed = report.renamed;
    }
    this.db.transaction(() => {
      this.db
        .prepare(
          `UPDATE batch_items SET state = ?, quarantine_dir = COALESCE(?, quarantine_dir),
             export_sha256 = COALESCE(?, export_sha256), detail = ?, move_json = ?, updated_at = ?
           WHERE id = ?`,
        )
        .run(
          report.step,
          report.quarantineDir ?? null,
          report.exportSha256 ?? null,
          detail,
          Object.keys(note).length ? JSON.stringify(note) : null,
          now,
          itemId,
        );
      if (report.step === 'removed') this.recordMove(batch, item.change_id, note, now);
      if (report.step === 'skipped' || report.step === 'failed')
        this.db
          .prepare(
            `UPDATE proposed_changes SET state = 'skipped', review_reason = ?, updated_at = ? WHERE id = ?`,
          )
          .run(detail ?? report.step, now, item.change_id);
    })();
    return { state: report.step };
  }

  private change(changeId: number): {
    libraryId: string;
    calibreId: number;
    uuid: string;
    evidence: MoveEvidence;
  } {
    const r = this.db
      .prepare(
        'SELECT library_id, calibre_id, calibre_uuid, evidence_json FROM proposed_changes WHERE id = ?',
      )
      .get(changeId) as
      | { library_id: string; calibre_id: number; calibre_uuid: string; evidence_json: string }
      | undefined;
    if (!r) throw new BatchError(404, 'not_found', 'No such change');
    return {
      libraryId: r.library_id,
      calibreId: r.calibre_id,
      uuid: r.calibre_uuid,
      evidence: JSON.parse(r.evidence_json) as MoveEvidence,
    };
  }

  /** The book is in the new library and gone from the old one: the reader and the cleanup follow. */
  private recordMove(batch: BatchRow, changeId: number, note: MoveItemNote, now: number): void {
    if (!note.added || !batch.targetLibraryId)
      throw new BatchError(409, 'bad_step', 'The added copy is not known');
    const c = this.change(changeId);
    const kind = moveKindOf(this.db, batch.id);
    const from: BookIdentity = { libraryId: c.libraryId, calibreId: c.calibreId, uuid: c.uuid };
    const to: BookIdentity = {
      libraryId: batch.targetLibraryId,
      calibreId: note.added.calibreId,
      uuid: note.added.uuid,
    };
    this.db
      .prepare(
        `INSERT OR IGNORE INTO calibre_moves (change_id, batch_id, from_library_id, from_calibre_id,
           from_uuid, to_library_id, to_calibre_id, to_uuid, fields_json, state, moved_at, kind)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 'moved', ?, ?)`,
      )
      .run(
        changeId,
        batch.id,
        from.libraryId,
        from.calibreId,
        from.uuid,
        to.libraryId,
        to.calibreId,
        to.uuid,
        note.fields ? JSON.stringify(note.fields) : null,
        now,
        kind,
      );
    // Manga part B: the moved copy is known to the new arrivals of the library it moved to (its
    // own baseline may come later): never taken for a book added there by hand.
    this.db
      .prepare(
        `INSERT OR IGNORE INTO calibre_known_books (library_id, calibre_id, calibre_uuid, origin, added_at, settled_at)
         VALUES (?, ?, ?, ?, ?, ?)`,
      )
      // A language move's copy is taken in by the target's new arrivals as a book added by hand
      // (its stages decide it afresh: arrivals/run.ts handSettled).
      .run(
        to.libraryId,
        to.calibreId,
        to.uuid,
        kind === 'language' ? 'lang-move' : 'move',
        now,
        now,
      );
    if (note.finish) {
      // Only the old record's removal was left: the copy has been in the new library since the
      // earlier batch, with its own reader book and cleanup state, which stay as they are; the
      // old record's reader book (no reading data: finishable) goes missing with it.
      this.db
        .prepare(
          `UPDATE calibre_moves SET handoff_json = ?, rekey_json = '{}' WHERE batch_id = ? AND change_id = ?`,
        )
        .run(JSON.stringify({ kind: 'kept' }), batch.id, changeId);
      this.db
        .prepare(
          `UPDATE proposed_changes SET state = 'applied', decided_at = ?, updated_at = ? WHERE id = ?`,
        )
        .run(now, now, changeId);
      return;
    }
    const rec = this.db
      .prepare('SELECT handoff_json FROM calibre_moves WHERE batch_id = ? AND change_id = ?')
      .get(batch.id, changeId) as { handoff_json: string };
    const previous = JSON.parse(rec.handoff_json) as MoveHandoff | Record<string, never>;
    const handoff = moveReaderSource(
      this.deps.main,
      from,
      to,
      'kind' in previous ? (previous as MoveHandoff) : null,
      now,
    );
    let counts: Record<string, number>;
    if (kind === 'language') counts = rekeyLanguageMove(this.db, from, to);
    else {
      const series = [c.evidence.series].filter((s): s is string => !!s);
      const order = this.db
        .prepare('SELECT series FROM stage4_series_order WHERE library_id = ? AND calibre_uuid = ?')
        .get(from.libraryId, from.uuid) as { series: string } | undefined;
      if (order) series.push(order.series);
      counts = rekeyCleanupState(this.db, from, to, series);
    }
    this.db
      .prepare(
        `UPDATE calibre_moves SET handoff_json = ?, rekey_json = ?, source_row_id = ?
         WHERE batch_id = ? AND change_id = ?`,
      )
      .run(
        JSON.stringify(handoff),
        JSON.stringify(counts),
        handoff.sourceId ?? null,
        batch.id,
        changeId,
      );
    this.db
      .prepare(
        `UPDATE proposed_changes SET state = 'applied', decided_at = ?, updated_at = ? WHERE id = ?`,
      )
      .run(now, now, changeId);
  }

  /** Undo: the book is back in the old library: the reader and the cleanup go back with it. */
  private recordMoveBack(batch: BatchRow, changeId: number, report: ItemReport, now: number): void {
    if (!batch.undoOf) throw new BatchError(409, 'bad_batch', 'Undo batch without its batch');
    if (!report.method || !report.uuid || typeof report.calibreId !== 'number')
      throw new BatchError(400, 'bad_report', 'restored needs method, calibreId and uuid');
    const m = this.db
      .prepare('SELECT * FROM calibre_moves WHERE batch_id = ? AND change_id = ?')
      .get(batch.undoOf, changeId) as
      | {
          from_library_id: string;
          to_library_id: string;
          to_calibre_id: number;
          to_uuid: string;
          handoff_json: string;
          state: string;
        }
      | undefined;
    if (!m) throw new BatchError(404, 'not_found', 'No move record for this item');
    if (m.state === 'undone') return;
    const movedTo: BookIdentity = {
      libraryId: m.to_library_id,
      calibreId: m.to_calibre_id,
      uuid: m.to_uuid,
    };
    const back: BookIdentity = {
      libraryId: m.from_library_id,
      calibreId: report.calibreId,
      uuid: report.uuid,
    };
    const handoff = moveReaderSourceBack(
      this.deps.main,
      JSON.parse(m.handoff_json) as MoveHandoff,
      movedTo,
      back,
      now,
    );
    const c = this.change(changeId);
    if (moveKindOf(this.db, batch.undoOf) === 'language')
      rekeyLanguageMoveBack(this.db, movedTo, back);
    else {
      const order = this.db
        .prepare('SELECT series FROM stage4_series_order WHERE library_id = ? AND calibre_uuid = ?')
        .get(movedTo.libraryId, movedTo.uuid) as { series: string } | undefined;
      const series = [c.evidence.series, order?.series].filter((s): s is string => !!s);
      rekeyCleanupState(this.db, movedTo, back, series);
    }
    this.db
      .prepare(
        `UPDATE calibre_moves SET state = 'undone', undo_batch_id = ?, undone_at = ?, back_calibre_id = ?,
           back_uuid = ?, handoff_json = json_set(handoff_json, '$.back', json(?))
         WHERE batch_id = ? AND change_id = ?`,
      )
      .run(
        batch.id,
        now,
        back.calibreId,
        back.uuid,
        JSON.stringify(handoff),
        batch.undoOf,
        changeId,
      );
    this.db
      .prepare(`UPDATE proposed_changes SET state = 'undone', updated_at = ? WHERE id = ?`)
      .run(now, changeId);
    // A copy re-added from the quarantine is a new record of the old library: the new arrivals
    // must not count it as added by hand (as stage 1's Undo re-adds).
    if (report.method === 'readd' || back.calibreId !== c.calibreId)
      this.db
        .prepare(
          `INSERT OR IGNORE INTO calibre_known_books (library_id, calibre_id, calibre_uuid, origin, added_at, settled_at)
           VALUES (?, ?, ?, 'undo', ?, ?)`,
        )
        .run(back.libraryId, back.calibreId, back.uuid, now, now);
  }

  /** Undo of a move batch: every book it moved that hasn't come back yet. */
  undo(batch: BatchRow, now: number): BatchRow {
    const rows = this.db
      .prepare(`SELECT m.change_id FROM calibre_moves m ${UNDOABLE}`)
      .all(batch.id) as { change_id: number }[];
    if (rows.length === 0)
      throw new BatchError(409, 'nothing_to_undo', 'Nothing in this batch to move back');
    const undo = this.batches.createBatch(
      MOVE_STAGE,
      batch.libraryId,
      'undo',
      batch.id,
      rows.map((r) => r.change_id),
      now,
    );
    this.db
      .prepare('UPDATE batches SET target_library_id = ?, move_kind = ? WHERE id = ?')
      .run(batch.targetLibraryId, moveKindOf(this.db, batch.id), undo.id);
    return this.batches.get(undo.id)!;
  }

  /** Moves left to bring back from an apply batch (finish() marks it undone at 0). */
  leftToUndo(batchId: string): number {
    return (
      this.db.prepare(`SELECT COUNT(*) AS n FROM calibre_moves m ${UNDOABLE}`).get(batchId) as {
        n: number;
      }
    ).n;
  }

  /**
   * A finished move batch is taken in once both libraries' indexes ran after it: the moved books
   * present in the new library on their reader book (undo: back in the old library). An index
   * that ran and still doesn't show it pauses the move.
   */
  checkIngested(now = Date.now()): void {
    for (;;) {
      const batch = this.awaitingIngest();
      if (!batch) return;
      const finishedAt = batch.finishedAt ?? now;
      const rows = this.db
        .prepare(
          batch.kind === 'apply'
            ? `SELECT to_library_id AS lib, to_uuid AS uuid FROM calibre_moves WHERE batch_id = ? AND state = 'moved'`
            : `SELECT from_library_id AS lib, back_uuid AS uuid FROM calibre_moves WHERE undo_batch_id = ? AND state = 'undone'`,
        )
        .all(batch.id) as { lib: string; uuid: string }[];
      // A batch that moved nothing (every book failed or skipped) changed neither library, so no
      // index runs after it: waiting for one held the move for good (2026-11-25, a one-book batch
      // skipped because the book changed in Calibre since the selection).
      if (rows.length === 0) {
        this.db
          .prepare('UPDATE batches SET ingested_at = ?, updated_at = ? WHERE id = ?')
          .run(now, now, batch.id);
        continue;
      }
      const libs = [batch.libraryId, batch.targetLibraryId].filter((l): l is string => !!l);
      let ran = true;
      for (const lib of libs) {
        try {
          const st = getIndexState(this.deps.main, lib);
          // An index after the finish, or a check begun after it that found metadata.db as last
          // indexed (checked_at; its size and mtime are taken before the copy): every write of
          // the batch was made before the finish, so that index holds them. The index can take
          // them in before the batch is reported finished, and Calibre may not change again
          // (live in the language move's e2e, 2026-12-08: the move waited for good).
          const seen = Math.max(st.indexedAt ?? 0, st.checkedAt ?? 0);
          if (st.indexedAt === null || seen <= finishedAt || st.status !== 'idle') ran = false;
        } catch {
          ran = false;
        }
      }
      if (!ran) return;
      const missing = rows.filter((r) => {
        const src = findCalibreSource(this.deps.main, r.lib, r.uuid);
        return !src || src.missingAt !== null;
      });
      if (missing.length > 0)
        pauseMoveOf(
          this.db,
          moveKindOf(this.db, batch.id),
          'ingest_mismatch',
          `The reader's index doesn't show ${missing.length} of the last batch's ${batch.kind === 'apply' ? 'moved books in the new library' : 'books moved back'}. Check the batch, then resume.`,
        );
      this.db
        .prepare('UPDATE batches SET ingested_at = ?, updated_at = ? WHERE id = ?')
        .run(now, now, batch.id);
    }
  }
}
