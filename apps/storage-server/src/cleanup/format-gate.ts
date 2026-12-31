/**
 * Manga D2 (decided with the user at stop 0, 2026-11-28: "Manga group, by format"): the gates of
 * stages 4 and 5 score manga and image-only books as their own group, with the same bars as the
 * text books. A labeled book's group is its label's format (gold800's manga-format labels count
 * with the manga sample, manga-labels.json); a label without a format goes by the book's decided
 * format.
 *
 * A field below its bar for manga holds that field for every book judged manga or image-only, in
 * every library: a shared gate pause (library '') under the field name `manga:<field>`. The text
 * group's pauses (the plain field names) hold the text books. Manga part B's "one gate pauses
 * the field in every library" stays for each group; it no longer mixes the two (amended for
 * manga, decisions.md "Manga part D2"). No migration: the pause rows are stage_field_pauses'.
 */
import type Database from 'better-sqlite3';
import path from 'path';
import type { CleanupSettings } from './settings';
import { ALL_LIBRARIES, labelLibrary, mapLabeledIds, type FieldPause } from './stage2-gate';
import type { Stage4Gold } from './stage4/score';
import { readChecked } from './measuring';

export const MANGA_LABELS_FILENAME = 'manga-labels.json';
/** The formats judged as manga (stage 5's format tags マンガ and 画像のみ). */
export const MANGA_FORMATS: ReadonlySet<string> = new Set(['manga', 'image-only']);
export const MANGA_PAUSE_PREFIX = 'manga:';
/** A manga label's gate id: `m<japanese-library id>` (never a gold800 id). */
export const MANGA_GID_PREFIX = 'm';

export type FormatGroup = 'text' | 'manga';

export interface MangaLabel extends Stage4Gold {
  pub?: string;
  ids?: Record<string, string | null>;
}

export interface MangaLabels {
  /** Label id (japanese-library id before the move) → stage 4's fields. */
  books: Record<string, MangaLabel>;
  /** Label id → [core, ok], genres and subjects together (as genre-labels.json). */
  genres: Record<string, [string[], string[]]>;
  tags: Record<string, [string[], string[]]>;
}

export function mangaLabelsFile(
  settings: CleanupSettings,
  dbDir: string | undefined,
): string | null {
  if (settings.gate.mangaLabelsFile) return settings.gate.mangaLabelsFile;
  return dbDir ? path.join(dbDir, 'cleanup', 'reference-sample', MANGA_LABELS_FILENAME) : null;
}

/** The manga labels; a missing file is no manga labels (the gates score the text group alone). */
export function loadMangaLabels(file: string | null): {
  labels: MangaLabels | null;
  error: string | null;
} {
  if (!file) return { labels: null, error: null };
  try {
    const v = JSON.parse(readChecked(file)) as Partial<MangaLabels>;
    if (!v || typeof v !== 'object' || typeof v.books !== 'object' || v.books === null)
      return { labels: null, error: `${file} is not a manga labels file` };
    return { labels: { books: v.books, genres: v.genres ?? {}, tags: v.tags ?? {} }, error: null };
  } catch (err) {
    const e = err as NodeJS.ErrnoException;
    return e.code === 'ENOENT'
      ? { labels: null, error: null }
      : { labels: null, error: `${file}: ${e.message}` };
  }
}

/** The label's group by its format; null when the label has none. */
export function labelGroup(fmt: unknown): FormatGroup | null {
  if (typeof fmt !== 'string' || !fmt) return null;
  return MANGA_FORMATS.has(fmt) ? 'manga' : 'text';
}

/** Manga label ids (japanese-library ids) → their gate ids (`m<id>`) and the Calibre ids now. */
export function mapMangaLabels(
  db: Database.Database,
  libraryId: string,
  ids: string[],
): Map<string, number> {
  const out = new Map<string, number>();
  // `n<calibre id>` (2026-12-05, the catalogs' genre labels): a book named by its own Calibre id in
  // the manga library it was labeled in (no move leads to it).
  const own = ids.filter((id) => /^n\d+$/.test(id));
  if (own.length && labelLibrary(db, 'n') === libraryId)
    for (const id of own) out.set(`${MANGA_GID_PREFIX}${id}`, Number(id.slice(1)));
  for (const [id, calibreId] of mapLabeledIds(
    db,
    libraryId,
    ids.filter((id) => !/^n\d+$/.test(id)),
  ))
    out.set(`${MANGA_GID_PREFIX}${id}`, calibreId);
  return out;
}

export const isMangaGid = (gid: string): boolean => gid.startsWith(MANGA_GID_PREFIX);

/**
 * The books of a library judged manga or image-only: every book of a library books were moved
 * into (the move's target holds only books tagged マンガ or 画像のみ), else the books whose format
 * stage 4 decided as manga or image-only (any class: a held best guess is held with them).
 */
export function mangaBooks(db: Database.Database, libraryId: string): 'all' | Set<string> {
  if (isMangaLibrary(db, libraryId)) return 'all';
  const out = new Set<string>();
  // Through cleanup.db 49's index of exactly these rows (by the page-status index it read every
  // proposed format change's row on each batch plan: up to 1.6 s on the loaded NAS, 2026-11-30).
  for (const r of db
    .prepare(
      `SELECT calibre_uuid FROM proposed_changes INDEXED BY proposed_changes_format_groups
       WHERE stage = 4 AND field = 'format' AND state = 'proposed' AND library_id = ?
         AND new_json IN ('"manga"', '"image-only"')`,
    )
    .all(libraryId) as { calibre_uuid: string }[])
    out.add(r.calibre_uuid);
  return out;
}

/**
 * Whether this is a library manga move to: moves brought books into it, or Settings names it
 * (a new one, before its first move). Every book of it is then judged manga.
 * A language move (move-by-language.md) brings text books: it never makes a library a manga one.
 */
export function isMangaLibrary(db: Database.Database, libraryId: string): boolean {
  return (
    !!db
      .prepare(
        `SELECT 1 FROM calibre_moves INDEXED BY calibre_moves_kind_to
         WHERE to_library_id = ? AND kind = 'manga' LIMIT 1`,
      )
      .get(libraryId) ||
    !!db
      .prepare(
        `SELECT 1 FROM settings WHERE key = 'move' AND json_extract(value_json, '$.targetLibraryId') = ?`,
      )
      .get(libraryId)
  );
}

/** One book's group by mangaBooks' rule (its own format proposal; one indexed lookup). */
export function isMangaBook(
  db: Database.Database,
  libraryId: string,
  uuid: string,
  mangaLibrary = isMangaLibrary(db, libraryId),
): boolean {
  if (mangaLibrary) return true;
  return !!db
    .prepare(
      `SELECT 1 FROM proposed_changes INDEXED BY proposed_changes_book
       WHERE library_id = ? AND calibre_uuid = ? AND stage = 4 AND field = 'format'
         AND state = 'proposed' AND new_json IN ('"manga"', '"image-only"') LIMIT 1`,
    )
    .get(libraryId, uuid);
}

export const inManga = (books: 'all' | ReadonlySet<string>, uuid: string): boolean =>
  books === 'all' || books.has(uuid);

/** The field name of a manga gate pause. */
export const mangaPauseField = (field: string): string => `${MANGA_PAUSE_PREFIX}${field}`;

/**
 * A library's pauses split by group: a gate pause of the text group (a plain field name, library
 * '') holds text books only, a manga gate pause (`manga:<field>`) manga books only; the library's
 * own pauses (failures, the review alarm) hold both.
 */
export function pausesByGroup(pauses: FieldPause[]): Record<FormatGroup, string[]> {
  const text: string[] = [];
  const manga: string[] = [];
  for (const p of pauses) {
    if (p.field.startsWith(MANGA_PAUSE_PREFIX))
      manga.push(p.field.slice(MANGA_PAUSE_PREFIX.length));
    else if (p.reason === 'gate' || p.reason === 'no_labels') text.push(p.field);
    else {
      text.push(p.field);
      manga.push(p.field);
    }
  }
  return { text, manga };
}

/** Pauses (or lifts) one field's manga gate pause; the text group's pause is left as it is. */
export function setMangaPause(
  db: Database.Database,
  stage: number,
  field: string,
  detail: string | null,
  now = Date.now(),
): void {
  const name = mangaPauseField(field);
  if (detail === null) {
    db.prepare(
      `DELETE FROM stage_field_pauses WHERE stage = ? AND library_id = ? AND field = ?`,
    ).run(stage, ALL_LIBRARIES, name);
    return;
  }
  db.prepare(
    `INSERT INTO stage_field_pauses (stage, library_id, field, reason, detail, paused_at)
     VALUES (?, ?, ?, 'gate', ?, ?)
     ON CONFLICT(stage, library_id, field) DO UPDATE SET detail = excluded.detail`,
  ).run(stage, ALL_LIBRARIES, name, detail, now);
}

/**
 * The planners' hold (stages 4 and 5): whether a book's field is paused, by the book's group.
 * `expand` maps a gate field to the proposals' fields it holds (stage 4: number → series).
 * The manga books are looked up only when the two groups hold different fields.
 */
export function heldByGroup(
  db: Database.Database,
  libraryId: string,
  pauses: FieldPause[],
  expand: (field: string) => string[] = (f) => [f],
): (uuid: string, field: string) => boolean {
  const groups = pausesByGroup(pauses);
  const text = new Set(groups.text.flatMap(expand));
  const manga = new Set(groups.manga.flatMap(expand));
  const differ = text.size !== manga.size || [...text].some((f) => !manga.has(f));
  const books = differ ? mangaBooks(db, libraryId) : null;
  return (uuid, field) => (books && inManga(books, uuid) ? manga : text).has(field);
}
