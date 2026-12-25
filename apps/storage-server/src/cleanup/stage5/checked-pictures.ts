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
