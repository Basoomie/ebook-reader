/**
 * Picture books checked page by page (2026-12-24, the user's "A: two labels" and "Leave the 318").
 *
 * Stage 5 adds マンガ and 画像のみ only in the manga library (hold.ts): in another library stage
 * 4's format alone can be a novel's scan called manga (STEINS;GATE 閉時曲線のエピグラフ) or a manga
 * called image-only (Jumidoro). That the file is pictures does not tell the two apart either, so
 * no rule releases them: only a book whose pages were looked at, one by one, and whose label was
 * found right is listed in cleanup.db `checked_picture_labels` (`node dist/cli.js cleanup
 * picture-labels <file>`), and only the change that adds exactly that label is written.
 */
import type Database from 'better-sqlite3';
import { FORMAT_TAGS } from './vocab';

export type CheckedLabel = 'manga' | 'image-only';

/** One library's checked books (calibre uuid → the label found right). A small table, read whole. */
export function checkedPictureLabels(
  db: Database.Database,
  libraryId: string,
): Map<string, CheckedLabel> {
  const out = new Map<string, CheckedLabel>();
  for (const r of db
    .prepare('SELECT calibre_uuid, label FROM checked_picture_labels WHERE library_id = ?')
    .all(libraryId) as { calibre_uuid: string; label: CheckedLabel }[])
    out.set(r.calibre_uuid, r.label);
  return out;
}

/** Lists checked books: lines of `<library id> <calibre uuid> <manga|image-only>`. */
export function addCheckedPictureLabels(
  db: Database.Database,
  lines: readonly string[],
  now = Date.now(),
): { added: number; changed: number; same: number; bad: string[] } {
  const res = { added: 0, changed: 0, same: 0, bad: [] as string[] };
  const get = db.prepare(
    'SELECT label FROM checked_picture_labels WHERE library_id = ? AND calibre_uuid = ?',
  );
  const put = db.prepare(
    `INSERT INTO checked_picture_labels (library_id, calibre_uuid, label, checked_at)
     VALUES (?, ?, ?, ?)
     ON CONFLICT (library_id, calibre_uuid) DO UPDATE SET label = excluded.label,
       checked_at = excluded.checked_at`,
  );
  db.transaction(() => {
    for (const raw of lines) {
      const line = raw.trim();
      if (!line || line.startsWith('#')) continue;
      const [lib, uuid, label, ...more] = line.split(/\s+/);
      if (!lib || !uuid || more.length || (label !== 'manga' && label !== 'image-only')) {
        res.bad.push(line);
        continue;
      }
      const had = (get.get(lib, uuid) as { label: string } | undefined)?.label;
      if (had === label) res.same += 1;
      else {
        put.run(lib, uuid, label, now);
        if (had) res.changed += 1;
        else res.added += 1;
      }
    }
  })();
  return res;
}

/**
 * Whether a stage-5 `tags` change is the one a checked book's listing stands for: it adds the
 * label found right, no other format label, and takes nothing off. A book found image-only gets
 * 画像のみ alone (hold.ts); a book found manga may get the terms decided for it with マンガ.
 */
export function addsCheckedLabel(found: CheckedLabel | null | undefined, newJson: string): boolean {
  if (!found) return false;
  let add: string[];
  try {
    const v = JSON.parse(newJson) as { add?: unknown; remove?: unknown };
    if (!Array.isArray(v.add) || (Array.isArray(v.remove) && v.remove.length > 0)) return false;
    add = v.add.filter((l): l is string => typeof l === 'string');
    if (add.length !== v.add.length) return false;
  } catch {
    return false;
  }
  const manga = FORMAT_TAGS.manga.ja.toLowerCase();
  const image = FORMAT_TAGS['image-only'].ja.toLowerCase();
  const low = add.map((l) => l.toLowerCase());
  if (found === 'image-only') return low.length === 1 && low[0] === image;
  return low.includes(manga) && !low.includes(image);
}

/**
 * The labels-only write (the user's "Build a labels-only write", 2026-12-24): while a library's
 * stage 5 is in Preview, the changes of its checked books that add their label are written and
 * nothing else of the stage (156 other open changes of japanese-library were read one by one
 * that day: 7 wrong, 36 not confirmed, so the stage itself could not go On). This is how many
 * such changes of the stage's current analysis are still open. The checked books are looked up
 * one by one (`proposed_changes_book`: about 12 rows a book), never the stage's whole list, so the
 * cost follows the list, not the library: 109 books in 3 ms on a copy of the live cleanup.db
 * (2026-12-24; one joined query took 2.8 s there). Nothing is read while the list is empty.
 */
export function openCheckedLabelChanges(
  db: Database.Database,
  libraryId: string,
  analysisId: string | null,
): number {
  if (!analysisId) return 0;
  const checked = checkedPictureLabels(db, libraryId);
  if (checked.size === 0) return 0;
  const open = db.prepare(
    `SELECT new_json FROM proposed_changes INDEXED BY proposed_changes_book
     WHERE library_id = ? AND calibre_uuid = ? AND stage = 5 AND field = 'tags'
       AND state = 'proposed' AND class = 'auto' AND analysis_id = ? AND decided_by IS NULL`,
  );
  let n = 0;
  for (const [uuid, label] of checked)
    for (const r of open.all(libraryId, uuid, analysisId) as { new_json: string }[])
      if (addsCheckedLabel(label, r.new_json)) n += 1;
  return n;
}
