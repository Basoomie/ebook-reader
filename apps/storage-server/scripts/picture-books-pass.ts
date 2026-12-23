/**
 * Picture reader, package 1, stop 1: the library-wide pass (src/pages/page-service.ts) run on a
 * COPY of ttsu.db against the Calibre root, to make the list of books the rule would open in the
 * picture reader before the rule is switched on anywhere.
 *
 *   npx ts-node --transpile-only scripts/picture-books-pass.ts <copy of ttsu.db> <calibre root>
 *        [--limit N] [--at-once K] [--ids <file of book ids, one a line>]
 *
 * With --ids only those books are read (readFacts, the pass's own step for one book), in the
 * file's order: for a first list over the books that could pass the rule at all, and a random
 * sample of the others, when reading every file over a network share would take a day.
 *
 * The copy is migrated and written to (book_page_facts); never point it at the live database.
 * Book files are opened read-only, at the path the copy's index stored: the live metadata.db is
 * never opened (a book that moved since the copy was made is recorded as not found).
 * Run it again to go on where it stopped: books already read are kept.
 */
import Database from 'better-sqlite3';
import fs from 'fs';
import path from 'path';
import { resolveInside, statFile } from '../src/calibre/source-fs';
import { migrate } from '../src/db/migrations';
import { PageService } from '../src/pages/page-service';

const [dbFile, calibreDir] = process.argv.slice(2);
const flag = (name: string, fallback: number) => {
  const i = process.argv.indexOf(name);
  return i > 0 ? Number(process.argv[i + 1]) : fallback;
};
const limit = flag('--limit', Infinity);
const atOnce = flag('--at-once', 1);
const idsAt = process.argv.indexOf('--ids');
const idsFile = idsAt > 0 ? process.argv[idsAt + 1] : null;
if (!dbFile || !calibreDir) throw new Error('usage: <copy of ttsu.db> <calibre root>');

const db = new Database(dbFile, { fileMustExist: true });
db.pragma('journal_mode = WAL');
migrate(db);

const pages = new PageService({
  db,
  cacheDir: path.join(path.dirname(dbFile), 'pass-cache'),
  calibreDir: () => calibreDir,
  uploads: null,
  background: false,
  atOnce,
  locateFile: async (root, location) => {
    try {
      const file = resolveInside(path.join(root, location.libraryFolder), location.filePath);
      const stat = await statFile(file);
      return stat ? { file, stat } : null;
    } catch {
      return null;
    }
  },
  log: (m) => console.log(m),
  logError: (m, err) => console.log(`ERROR ${m} ${(err as Error)?.message ?? err}`),
});

async function readListed(file: string): Promise<void> {
  const ids = fs
    .readFileSync(file, 'utf8')
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter(Boolean)
    .slice(0, Number.isFinite(limit) ? limit : undefined);
  const out = { read: 0, kept: 0, failed: 0 };
  const started = Date.now();
  let last = started;
  let next = 0;
  let done = 0;
  const worker = async () => {
    for (;;) {
      const id = ids[next++];
      if (!id) return;
      out[await pages.readFacts(id, pages.sourceKey(id))]++;
      done++;
      const now = Date.now();
      if (now - last < 30_000 && done < ids.length) continue;
      last = now;
      const perBook = (now - started) / done;
      console.log(
        `${done}/${ids.length} ${(perBook / 1000).toFixed(2)} s a book, about ${(((ids.length - done) * perBook) / 60000).toFixed(0)} min left`,
      );
    }
  };
  await Promise.all(Array.from({ length: Math.max(1, atOnce) }, worker));
  console.log(
    `PASS-DONE ${JSON.stringify(out)} of ${ids.length} listed in ${((Date.now() - started) / 1000).toFixed(0)} s`,
  );
}

(async () => {
  if (idsFile) {
    await readListed(idsFile);
    db.close();
    return;
  }
  const before = await pages.status();
  console.log(
    `books ${before.total}, read already ${before.read}, could not be read ${before.failed}`,
  );
  const todo = Math.min(limit, before.total - before.read);
  const started = Date.now();
  let last = started;
  const result = await pages.runPass((done) => {
    const now = Date.now();
    if (done >= limit) void pages.stop();
    if (now - last < 30_000 && done < todo) return;
    last = now;
    const perBook = (now - started) / done;
    const left = Math.max(0, todo - done) * perBook;
    console.log(
      `${done}/${todo} ${(perBook / 1000).toFixed(2)} s a book, about ${(left / 60000).toFixed(0)} min left`,
    );
  });
  console.log(
    `PASS-DONE ${JSON.stringify(result)} in ${((Date.now() - started) / 1000).toFixed(0)} s`,
  );
  db.close();
})().catch((err) => {
  console.error(err);
  process.exit(1);
});
