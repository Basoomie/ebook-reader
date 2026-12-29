/**
 * Files that got a new inode when duplicate files were replaced by hard links. The linker's
 * journal has one line per replaced path: time, old dev:inode, new dev:inode, path (tab between).
 * The inode alone is kept: the device number changes when the NAS restarts.
 */
import type Database from 'better-sqlite3';

export function importInodeMoves(
  db: Database.Database,
  journal: string,
): { lines: number; added: number } {
  const rows = journal
    .split('\n')
    .filter((l) => l.trim())
    .map((line, i) => {
      const m = /^(\d+)\t\d+:(\d+)\t\d+:(\d+)\t(.+)$/.exec(line.replace(/\r$/, ''));
      if (!m) throw new Error(`Journal line ${i + 1} is not "time, old, new, path": ${line}`);
      return { at: Number(m[1]) * 1000, from: Number(m[2]), to: Number(m[3]), path: m[4] };
    });
  const put = db.prepare(
    `INSERT OR IGNORE INTO audio_inode_moves (old_ino, new_ino, path, moved_at)
     VALUES (?, ?, ?, ?)`,
  );
  let added = 0;
  db.transaction(() => {
    for (const r of rows) added += put.run(r.from, r.to, r.path, r.at).changes;
  })();
  return { lines: rows.length, added };
}

/** Adds to `inodes` every inode one of them was replaced by (and so on). */
export function followInodeMoves(db: Database.Database, inodes: Set<string>): Set<string> {
  const moves = db.prepare('SELECT old_ino, new_ino FROM audio_inode_moves').all() as {
    old_ino: number;
    new_ino: number;
  }[];
  for (let grew = true; grew; ) {
    grew = false;
    for (const m of moves)
      if (inodes.has(String(m.old_ino)) && !inodes.has(String(m.new_ino))) {
        inodes.add(String(m.new_ino));
        grew = true;
      }
  }
  return inodes;
}

/**
 * Every inode hard-linking duplicates gave up or kept. Several downloads can share such an inode,
 * so it no longer says which of them a file is.
 */
export function sharedByDedup(db: Database.Database): Set<number> {
  const out = new Set<number>();
  for (const m of db.prepare('SELECT old_ino, new_ino FROM audio_inode_moves').all() as {
    old_ino: number;
    new_ino: number;
  }[])
    out.add(m.old_ino).add(m.new_ino);
  return out;
}
