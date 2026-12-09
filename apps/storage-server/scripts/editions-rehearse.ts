/**
 * Editions rehearsal: the build on a copy of ttsu.db with the cleanup's cached answers (read
 * only, no request). Usage: npx vite-node scripts/editions-rehearse.ts <ttsu.db copy> <cache dir>
 * Prints every link for checking by hand.
 */
import Database from 'better-sqlite3';
import { migrate } from '../src/db/migrations';
import { EditionLinks } from '../src/editions/service';

const [file, cacheDir] = process.argv.slice(2);
const db = new Database(file);
migrate(db);
const asked: string[] = [];
const e = new EditionLinks({ db, cacheDir, queue: () => null });
// No queue: record what would be asked instead.
(e as unknown as { ask: (k: string) => void }).ask = (k: string) => asked.push(k);
await e.rebuild();
const title = db.prepare(
  'SELECT b.title, l.language AS lang, b.library_id AS lib FROM books b JOIN libraries l ON l.id = b.library_id WHERE b.id = ?',
);
const groups = db
  .prepare('SELECT grp, group_concat(book_id) ids FROM edition_members GROUP BY grp')
  .all() as { grp: string; ids: string }[];
console.log(`\n=== ${groups.length} volumes across languages`);
for (const g of groups) {
  const parts = g.ids.split(',').map((id) => {
    const t = title.get(id) as { title: string; lang: string; lib: string };
    const how = (
      db.prepare('SELECT how FROM edition_members WHERE book_id = ?').get(id) as { how: string }
    ).how;
    return `${t.lang} ${t.title} [${how}]`;
  });
  console.log(parts.join('  <->  '));
}
const s = db.prepare('SELECT name FROM series WHERE id = ?');
const m = db.prepare('SELECT * FROM edition_manga ORDER BY novel_series_id').all() as {
  novel_series_id: number;
  manga_series_id: number;
  how: string;
}[];
console.log(`\n=== ${m.length} manga series`);
for (const r of m)
  console.log(
    `${r.how}\t${(s.get(r.novel_series_id) as { name: string }).name}\t<- ${(s.get(r.manga_series_id) as { name: string }).name}`,
  );
console.log(`\n=== would ask ${asked.length}`);
for (const a of asked) console.log(a);
