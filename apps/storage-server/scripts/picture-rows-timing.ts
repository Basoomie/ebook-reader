/**
 * The picture reader, stop 3: what the library rows' `pictureBook` costs. On a copy of the live
 * ttsu.db, every book is given page facts (as after a whole pass), then pages of the largest
 * size the list gives (200) are read through the list's own code, and the new lookup alone.
 *   npx ts-node --transpile-only --project tsconfig.json scripts/picture-rows-timing.ts <copy of ttsu.db>
 * Writes to the copy; never point it at the live database.
 */
import Database from 'better-sqlite3';
import { planBooks, MAX_PAGE_SIZE } from '../src/catalog/queries';
import { registerRegexp } from '../src/catalog/regexp';
import { migrate } from '../src/db/migrations';
import { PAGE_RULE_VERSION } from '../src/pages/book-pages';
import { pictureBookAnswers } from '../src/pages/picture-rule';

const db = new Database(process.argv[2], { fileMustExist: true });
registerRegexp(db);
migrate(db);
const user = db.prepare('SELECT id FROM users ORDER BY created_at LIMIT 1').get() as { id: string };
const ids = (db.prepare('SELECT id FROM books').all() as { id: string }[]).map((r) => r.id);
db.prepare('DELETE FROM book_page_facts').run();
const put = db.prepare(
  `INSERT INTO book_page_facts (book_id, rule, source_key, status, docs, single_docs, chars, complete, read_at)
   VALUES (?, ?, 'timing', 'ok', 200, ?, ?, 1, 1)`,
);
db.transaction(() => {
  ids.forEach((id, i) =>
    put.run(id, PAGE_RULE_VERSION, i % 6 === 0 ? 200 : 0, i % 6 === 0 ? 0 : 90000),
  );
})();
console.log(`books ${ids.length}, all with page facts (rule ${PAGE_RULE_VERSION})`);

const who = { id: user.id, deviceId: null };
const pageTimes: number[] = [];
const lookupTimes: number[] = [];
let cursor: string | undefined;
let flagged = 0;
let rows = 0;
for (let page = 0; page < 60; page += 1) {
  const t0 = performance.now();
  const plan = planBooks(db, who, { limit: MAX_PAGE_SIZE, cursor });
  const got = plan.finish(db.prepare(plan.sql).all(...plan.params));
  pageTimes.push(performance.now() - t0);
  const pageIds = got.books.map((b) => b.id);
  rows += pageIds.length;
  flagged += got.books.filter((b) => b.pictureBook !== undefined).length;
  const t1 = performance.now();
  pictureBookAnswers(db, user.id, pageIds);
  lookupTimes.push(performance.now() - t1);
  if (!got.nextCursor) break;
  cursor = got.nextCursor;
}
const stats = (t: number[]) => {
  const s = [...t].sort((a, b) => a - b);
  return `median ${s[Math.floor(s.length / 2)].toFixed(2)} ms, slowest ${s[s.length - 1].toFixed(2)} ms`;
};
console.log(
  `${pageTimes.length} pages of ${MAX_PAGE_SIZE} rows (${rows} rows, ${flagged} with an answer)`,
);
console.log(`whole page, as the list builds it: ${stats(pageTimes)}`);
console.log(`the picture-book lookup alone:     ${stats(lookupTimes)}`);
