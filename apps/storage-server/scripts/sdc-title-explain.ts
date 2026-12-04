/**
 * Explains stage 4's title, series and identifiers decision for given books on a working copy of
 * cleanup.db (rolled back): Calibre's and the file's titles, the rules' cleaned titles, the decided title, the
 * stored AI values, and the proposals the book would get now. Reads only.
 *
 *   npx ts-node --transpile-only scripts/sdc-title-explain.ts --db <cleanup.db copy> --main <ttsu.db>
 *     --cache <folder holding calibre/<library>.db> --ids 3461,77015 [--library <id>]
 */
import Database from 'better-sqlite3';
import path from 'path';
import { storedAiValues } from '../src/cleanup/stage4/ai-decide';
import { Stage4Analysis, type Stage4Progress } from '../src/cleanup/stage4/analysis';
import { FetchQueue } from '../src/cleanup/stage4/queue';
import { getSettings } from '../src/cleanup/settings';
import { getStage } from '../src/cleanup/stages';

const arg = (n: string) => {
  const i = process.argv.indexOf(`--${n}`);
  return i > 0 ? process.argv[i + 1] : undefined;
};

async function main() {
  const LIB = arg('library') ?? '6efee4ba-c851-4f7b-9804-998f52a5d024';
  // Writable in one transaction, rolled back: proposing reads Natively pages into their tables.
  const db = new Database(arg('db')!, { fileMustExist: true });
  db.exec('BEGIN');
  const mainDb = new Database(arg('main')!, { readonly: true, fileMustExist: true });
  const cache = path.resolve(arg('cache')!);
  const analysis = new Stage4Analysis({
    libraryId: LIB,
    cleanup: db,
    main: mainDb,
    calibreDir: '',
    cacheDir: cache,
    dbDir: null,
    queue: new FetchQueue(db, path.join(cache, 'cleanup'), () => getSettings(db).fetch),
  });
  const p = getStage(db, LIB, 4).progress as unknown as Stage4Progress;
  const a = analysis as unknown as {
    loadSnapshot: (lib: string) => { books: Map<number, { uuid: string; title: string }> };
  };
  const snap = a.loadSnapshot(LIB);
  const settings = getSettings(db);
  for (const id of (arg('ids') ?? '').split(',').map(Number)) {
    const b = snap.books.get(id);
    if (!b) {
      console.log(id, 'not in the snapshot');
      continue;
    }
    const inp = analysis.aiInputs(p, b.uuid);
    const ai = storedAiValues(db, `${LIB}:${b.uuid}`);
    const res = analysis.proposalsFor(p, b.uuid, settings, null, ai);
    const r = inp?.record as unknown as Record<string, Record<string, unknown>> | undefined;
    console.log(
      JSON.stringify(
        {
          id,
          calibre: b.title,
          file: r?.file?.opf_title,
          amazon: (r?.amazon?.product as { title?: string } | undefined)?.title ?? null,
          asin: (r?.amazon?.product as { asin?: string } | undefined)?.asin ?? null,
          authors: (r?.amazon?.product as { authors?: unknown } | undefined)?.authors ?? null,
          bw: (r?.bookwalker as { title?: string } | undefined)?.title ?? null,
          decided: inp?.decision.values.t,
          series: {
            se: inp?.decision.values.se,
            ix: inp?.decision.values.ix,
            auto: inp?.decision.auto.se,
          },
          amazonSeries: (r?.amazon?.product as { series?: unknown } | undefined)?.series ?? null,
          traceAmazon: inp?.decision.trace.amazon ?? null,
          rb: {
            title: (r?.ranobedb?.book as { title_orig?: string } | undefined)?.title_orig ?? null,
            authorMatch: r?.ranobedb?.author_match ?? null,
            series:
              (r?.ranobedb?.series as { title_orig?: string } | undefined)?.title_orig ?? null,
          },
          cleaned2: inp?.decision.trace.cleaned ?? null,
          auto: inp?.decision.auto.t,
          amazonIdentified: inp?.decision.trace.amazonIdentified,
          cleaned: inp?.decision.trace.cleaned,
          aiTitle: (ai as unknown as { values?: Record<string, unknown> } | null)?.values?.t ?? ai,
          proposals: (res?.proposals ?? [])
            .filter((x) => ['title', 'series', 'identifiers', 'description'].includes(x.field))
            .map((x) => ({
              f: x.field,
              new: x.field === 'description' ? String(x.new).slice(0, 80) : x.new,
              cls: x.class,
              why: x.reason,
              src: x.source,
              ev: x.evidence,
            })),
        },
        null,
        0,
      ),
    );
  }
  db.exec('ROLLBACK');
}
main().catch((e) => {
  console.error(e);
  process.exit(1);
});
