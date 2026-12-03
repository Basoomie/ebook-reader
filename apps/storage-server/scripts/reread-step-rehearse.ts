/**
 * Stage 4's re-read pass rehearsed through the analysis's own step() on a working copy of the live
 * cleanup.db (2026-12-02: the deployed pass stopped after its first 300 records because its running
 * state counted as done). Runs the steps the server runs until the one-time passes are through,
 * logs the card's bar on the way, then lists every book read again with its format proposal before
 * and after and whether Calibre tags it 画像のみ. Writes only the copy.
 *
 *   node reread-step.cjs --db <working cleanup.db> --main <ttsu.db> --cache <cache dir>
 *     --calibre <books dir> --library <id> --out <report.json>
 */
import Database from 'better-sqlite3';
import { writeFileSync } from 'fs';
import path from 'path';
import { oneTimePassesDone, Stage4Analysis } from '../src/cleanup/stage4/analysis';
import { FetchQueue } from '../src/cleanup/stage4/queue';
import { getSettings } from '../src/cleanup/settings';

const arg = (n: string) => {
  const i = process.argv.indexOf(`--${n}`);
  return i > 0 ? process.argv[i + 1] : undefined;
};
const log = (m: string) => console.log(`${new Date().toISOString().slice(11, 19)} ${m}`);

async function main() {
  const LIB = arg('library')!;
  const db = new Database(arg('db')!, { fileMustExist: true });
  const mainDb = new Database(arg('main')!, { readonly: true, fileMustExist: true });
  const cache = path.resolve(arg('cache')!);
  const analysis = new Stage4Analysis({
    libraryId: LIB,
    cleanup: db,
    main: mainDb,
    calibreDir: arg('calibre')!,
    cacheDir: cache,
    dbDir: null,
    queue: new FetchQueue(db, path.join(cache, 'cleanup'), () => getSettings(db).fetch),
    log,
  });
  const fmt = () =>
    new Map(
      (
        db
          .prepare(
            `SELECT calibre_uuid u, class c, new_json n FROM proposed_changes
             WHERE stage = 4 AND library_id = ? AND field = 'format' AND state = 'proposed'`,
          )
          .all(LIB) as { u: string; c: string; n: string }[]
      ).map((r) => [r.u, `${JSON.parse(r.n)} ${r.c}`]),
    );
  const before = fmt();
  const p0 = analysis.progress();
  log(`start: phase ${p0?.phase}, reread ${JSON.stringify(p0?.reread)}`);
  const reread = new Set<string>();
  const a = analysis as unknown as { readBook: (...x: unknown[]) => Promise<unknown> };
  const realRead = a.readBook;
  a.readBook = async (...x: unknown[]) => {
    if (x[4] === true) reread.add((x[3] as { uuid: string }).uuid);
    return realRead.apply(analysis, x);
  };
  let steps = 0;
  let longest = 0;
  const t0 = Date.now();
  for (;;) {
    const t = Date.now();
    const done = await analysis.step(() => false);
    longest = Math.max(longest, Date.now() - t);
    steps++;
    const p = analysis.progress();
    if (steps % 20 === 0) log(`step ${steps}: bar ${JSON.stringify(analysis.rereadBar(p))}`);
    if (done || (p && p.phase === 'done' && oneTimePassesDone(p))) break;
    if (p?.phase !== 'done') {
      log(`the analysis left its done phase: ${p?.phase} (stopping here)`);
      break;
    }
  }
  const p = analysis.progress();
  log(
    `steps ${steps}, longest ${longest} ms, ${Math.round((Date.now() - t0) / 1000)} s; reread ${JSON.stringify(p?.reread)}; one-time passes done: ${p ? oneTimePassesDone(p) : null}`,
  );
  const after = fmt();
  const snap = analysis.loadSnapshot(LIB);
  const byUuid = new Map([...snap.books.values()].map((b) => [b.uuid, b]));
  const rows = [...reread].map((u) => {
    const b = byUuid.get(u);
    return {
      u,
      id: b?.calibreId,
      title: b?.title,
      imageOnlyTag: !!b?.tags?.includes('画像のみ'),
      fileChars: analysis.loadRef(LIB, u)?.file?.chars ?? null,
      before: before.get(u) ?? null,
      after: after.get(u) ?? null,
    };
  });
  const summary: Record<string, number> = {};
  for (const r of rows) {
    const off = r.imageOnlyTag && (r.fileChars ?? 0) >= 5000;
    const k = `${r.before ?? '-'} -> ${r.after ?? '-'}${r.imageOnlyTag ? (off ? ' (画像のみ off)' : ' (画像のみ stays)') : ''}`;
    summary[k] = (summary[k] ?? 0) + 1;
  }
  writeFileSync(
    arg('out')!,
    JSON.stringify({ reread: p?.reread, steps, longest, summary, rows }, null, 1),
  );
  log(`done: ${JSON.stringify(summary)}`);
}
main().catch((e) => {
  console.error(e);
  process.exit(1);
});
