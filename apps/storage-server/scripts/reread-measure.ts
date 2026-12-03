/**
 * Stage 4's one-time re-read of empty file reads (REREAD_VERSION), measured on a working copy of
 * cleanup.db: the pass runs as the deploy would, then every book it read again is listed with its
 * format proposal before and after, and whether Calibre tags it 画像のみ now. Writes only the copy.
 *
 *   node reread-measure.cjs --db <working cleanup.db> --main <ttsu.db> --cache <cache dir>
 *     --calibre <books dir> --library <id> --out <report.json>
 */
import Database from 'better-sqlite3';
import { writeFileSync } from 'fs';
import path from 'path';
import { Stage4Analysis, type Stage4Progress } from '../src/cleanup/stage4/analysis';
import { FetchQueue } from '../src/cleanup/stage4/queue';
import { getSettings } from '../src/cleanup/settings';
import { getStage } from '../src/cleanup/stages';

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
  const p = getStage(db, LIB, 4).progress as unknown as Stage4Progress;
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
  const reread = new Set<string>();
  const realRead = (analysis as unknown as { readBook: (...a: unknown[]) => Promise<unknown> })
    .readBook;
  (analysis as unknown as { readBook: (...a: unknown[]) => Promise<unknown> }).readBook = async (
    ...a: unknown[]
  ) => {
    if (a[4] === true) reread.add((a[3] as { uuid: string }).uuid);
    return realRead.apply(analysis, a);
  };
  delete (p as { reread?: unknown }).reread;
  const step = (analysis as unknown as { rereadStep: (p: Stage4Progress) => Promise<void> })
    .rereadStep;
  let n = 0;
  while (p.reread?.phase !== 'done') {
    await step.call(analysis, p);
    if (++n % 20 === 0) log(`pages ${n}, read ${p.reread?.read}, changed ${p.reread?.changed}`);
  }
  // Rules 22 as the deploy's re-decide applies it: every book stage 4 has as image-only, again.
  const imageOnly = [...fmt()].filter(([, v]) => v.startsWith('image-only')).map(([u]) => u);
  const propose = (
    analysis as unknown as { proposeBook: (p: Stage4Progress, u: string) => Promise<void> }
  ).proposeBook;
  for (const u of imageOnly) {
    reread.add(u);
    await propose.call(analysis, p, u);
  }
  log(`image-only books proposed again: ${imageOnly.length}`);
  const after = fmt();
  const snap = analysis.loadSnapshot(LIB);
  const tags = (u: string) => {
    for (const b of snap.books.values())
      if (b.uuid === u) return { id: b.calibreId, title: b.title, tags: b.tags ?? [] };
    return null;
  };
  const rows = [...reread].map((u) => {
    const t = tags(u);
    return {
      u,
      id: t?.id,
      title: t?.title,
      imageOnlyTag: !!t?.tags.includes('画像のみ'),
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
  writeFileSync(arg('out')!, JSON.stringify({ reread: p.reread, summary, rows }, null, 1));
  log(`done: ${JSON.stringify(p.reread)}`);
}
main().catch((e) => {
  console.error(e);
  process.exit(1);
});
