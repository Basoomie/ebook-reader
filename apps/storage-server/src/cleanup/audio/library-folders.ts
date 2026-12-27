/**
 * Which library book a download's files are (the cleanup pages' audiobook rows, 2026-12-27):
 * reading only, for the lists. The library is made of hard links, so a file's book is the folder
 * of the library file with the same inode (stage 1's last listing, both roots of one scan), and
 * that folder must be a book of the ledger. Through indexes only: a few look-ups per row, never a
 * look through the library.
 *
 * The AI books' folder (`japanese-generated/`) is not in stage 1's listing: a file found nowhere
 * is looked for in the ledger's AI books (read once per request, only then).
 */
import type Database from 'better-sqlite3';
import type { AudioLibrary } from './library';

/** Files of one copy that are tried: its files share one folder, so the first linked one tells. */
const FILES_TRIED = 20;

export const TWIN_SQL = `SELECT l.rel_path FROM audio_files t
  JOIN audio_files l INDEXED BY audio_files_inode ON l.dev = t.dev AND l.ino = t.ino
  WHERE t.id = ? AND l.root = 'library' AND l.gone_at IS NULL AND l.library = ?`;

/** A recording's copies (their files), best first: its unit in stage 4, the copies in stage 3. */
export const UNIT_FILES_SQL = `SELECT c.file_ids FROM audio_online_units u CROSS JOIN json_each(u.copy_keys) k
  CROSS JOIN audio_dup_copies c ON c.analysis_id = ? AND c.copy_key = k.value
  WHERE u.analysis_id = ? AND u.unit_key = ? ORDER BY k.key`;

export class LibraryFolders {
  private readonly twin: Database.Statement;
  private readonly book: Database.Statement;
  private aiBooks: Map<number, string> | null = null;

  /** One per request: what it read of the AI books is kept for the request only. */
  constructor(
    private readonly db: Database.Database,
    private readonly lib: AudioLibrary,
  ) {
    this.twin = db.prepare(TWIN_SQL);
    this.book = db.prepare('SELECT 1 FROM audio_library_books WHERE folder = ? AND library = ?');
  }

  /** The folder (`japanese/Author/Title`) of the library book made of these files, or null. */
  of(fileIds: number[]): string | null {
    return this.ofAny([fileIds]);
  }

  /** The same for copies of one recording: the first copy that is a book of the library. */
  ofAny(copies: number[][]): string | null {
    const ids = copies.flatMap((c) => c.slice(0, FILES_TRIED));
    for (const id of ids)
      for (const r of this.twin.all(id, this.lib.key) as { rel_path: string }[]) {
        // The file may be in a folder inside the book's (a disc's): the nearest book above it.
        let p = `${this.lib.liveFolders.main}/${r.rel_path}`;
        for (let cut = p.lastIndexOf('/'); cut > 0; cut = p.lastIndexOf('/')) {
          p = p.slice(0, cut);
          if (this.book.get(p, this.lib.key)) return p;
        }
      }
    if (!this.lib.liveFolders.ai) return null;
    const ai = (this.aiBooks ??= this.readAiBooks());
    for (const id of ids) {
      const folder = ai.get(id);
      if (folder) return folder;
    }
    return null;
  }

  private readAiBooks(): Map<number, string> {
    const out = new Map<number, string>();
    for (const b of this.db
      .prepare(
        `SELECT folder, files_json FROM audio_library_books INDEXED BY audio_library_books_seen
         WHERE area = 'ai' AND library = ?`,
      )
      .all(this.lib.key) as { folder: string; files_json: string }[])
      for (const f of JSON.parse(b.files_json) as { fileId: number | null }[])
        if (f.fileId !== null) out.set(f.fileId, b.folder);
    return out;
  }
}
