/**
 * The checks score the recordings someone labeled by hand; the library may lose any of them. A
 * labeled recording whose files are gone is left out of the check; one that is still on disk but
 * can't be followed fails it, as before.
 */
import type Database from 'better-sqlite3';

/** Is no file left of this torrent file or folder (relative to the torrents folder)? */
export function torrentGone(db: Database.Database, library: string): (torrent: string) => boolean {
  const left = db.prepare(
    `SELECT 1 FROM audio_files
     WHERE library = ? AND root = 'torrents' AND gone_at IS NULL
       AND (rel_path = ? OR (rel_path > ? AND rel_path < ?)) LIMIT 1`,
  );
  return (torrent) => {
    const t = torrent.replace(/\/+$/, '');
    return left.get(library, t, `${t}/`, `${t}0`) === undefined;
  };
}
