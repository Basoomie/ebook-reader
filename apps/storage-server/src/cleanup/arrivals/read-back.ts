/**
 * The run's step "Read back what was written": every value a run wrote compared with Calibre's
 * metadata.db as the reader copied it, by the comparison the write itself uses (`fieldEquals`),
 * so a value Calibre stores another way (a name's own spelling) is no difference.
 *
 * Until 2026-12-27 only titles and tags were compared; every other field counted as written when
 * the book was still there. A cover is only looked for: the copy holds no picture.
 */
import { canonicalTag } from '../stage5/tag-names';
import type Database from 'better-sqlite3';
import { parseCalibreDate } from '../../calibre/ingest';
import { fieldEquals, fieldsWritten, type Current } from '../stage2-batches';
import { plannerSnapshot, type Stage2Book } from '../stage2-snapshot';
import { readStage4ExtrasAsync, type Stage4Extras } from '../stage4/snapshot4';

/** A field a run wrote to Calibre. */
export interface WrittenChange {
  id: number;
  calibre_id: number;
  calibre_uuid: string;
  field: string;
  new_json: string;
  updated_at: number;
}

export interface ReadBack {
  /** The values compared (one the cleanup or the user wrote again since is not the run's). */
  fields: number;
  same: number;
  differ: { calibreId: number; field: string }[];
  /** Of `differ`: the copy shows the book as it was before the write (the copy is too old). */
  stale: number;
}

interface UndoRow {
  field: string;
  batch_id: string;
  change_id: number;
  new_json: string;
  last_modified_after: string | null;
  created_at: number;
}

function currentOf(b: Stage2Book, x: Stage4Extras | undefined): Current {
  return {
    uuid: b.uuid,
    title: b.title,
    authors: b.authors,
    identifiers: b.identifiers,
    publisher: b.publisher ?? '',
    languages: b.languages,
    illustrators: b.illustrators ?? [],
    hasCover: b.hasCover,
    lastModified: b.lastModified,
    authorSort: b.authorSort ?? '',
    series: x?.series ?? null,
    seriesIndex: x?.seriesIndex ?? null,
    comments: x?.comments ?? '',
    tags: b.tags,
    titleSort: b.titleSort ?? '',
  };
}

/** Whether Calibre's record shows what was written. */
function shows(r: WrittenChange, undo: UndoRow | undefined, cur: Current): boolean {
  if (r.field === 'cover') return cur.hasCover;
  if (r.field === 'tags') {
    // What the write really added and removed (the change is applied to Calibre's own tags then).
    const v = JSON.parse(undo?.new_json ?? r.new_json) as {
      added?: string[];
      removed?: string[];
      add?: string[];
      remove?: string[];
    };
    const tags = new Set((cur.tags ?? []).map((t) => t.toLowerCase()));
    return (
      (v.added ?? v.add ?? []).every((t) => tags.has(canonicalTag(t).toLowerCase())) &&
      (v.removed ?? v.remove ?? []).every((t) => !tags.has(canonicalTag(t).toLowerCase()))
    );
  }
  return fieldEquals(r.field, cur, JSON.parse(r.new_json), false);
}

/** Compares the written changes with the copy of the library's metadata.db in `file`. */
export async function readBack(
  db: Database.Database,
  libraryId: string,
  file: string,
  written: readonly WrittenChange[],
): Promise<ReadBack> {
  const out: ReadBack = { fields: 0, same: 0, differ: [], stale: 0 };
  if (written.length === 0) return out;
  const { byUuid } = await plannerSnapshot(file);
  const extras = written.some((r) => r.field === 'series' || r.field === 'description')
    ? await readStage4ExtrasAsync(file)
    : new Map<number, Stage4Extras>();
  const undoOf = db.prepare(
    `SELECT field, batch_id, change_id, new_json, last_modified_after, created_at FROM field_undo
     WHERE library_id = ? AND calibre_uuid = ?`,
  );
  const undos = new Map<string, UndoRow[]>();
  for (const r of written) {
    let mine = undos.get(r.calibre_uuid);
    if (!mine)
      undos.set(r.calibre_uuid, (mine = undoOf.all(libraryId, r.calibre_uuid) as UndoRow[]));
    const undo = mine.find((u) => u.change_id === r.id);
    const at = undo?.created_at ?? r.updated_at;
    // Written again since (stage 4 after stage 2, a card, the user's edit): no longer this value.
    const again = mine.some(
      (u) =>
        u.change_id !== r.id &&
        u.batch_id !== undo?.batch_id &&
        u.created_at > at &&
        fieldsWritten(u.field).includes(r.field),
    );
    if (again) continue;
    out.fields++;
    const b = byUuid.get(r.calibre_uuid);
    if (b && shows(r, undo, currentOf(b, extras.get(b.calibreId)))) {
      out.same++;
      continue;
    }
    const want = parseCalibreDate(undo?.last_modified_after ?? null);
    const have = parseCalibreDate(b?.lastModified ?? null);
    if (want !== null && have !== null && have + 1000 < want) out.stale++;
    out.differ.push({ calibreId: r.calibre_id, field: r.field });
  }
  return out;
}
