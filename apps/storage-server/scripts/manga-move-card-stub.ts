/**
 * Look at the move card on rehearsal copies: serves the web build and answers the move card's
 * routes from the branch's own MovePass and CleanupService.moveStatus shape (no other cleanup
 * pass runs; nothing is written to Calibre). Other API paths answer 404.
 *   npx ts-node --transpile-only scripts/manga-move-card-stub.ts --db <copy> --ttsu <copy> --work <dir> --build <web build> --port 4391
 */
import Database from 'better-sqlite3';
import express from 'express';
import fs from 'fs';
import path from 'path';
import { listLibraries, getLibrary } from '../src/calibre/libraries';
import { openCleanupDatabase } from '../src/cleanup/cleanup-db';
import { booksWithReaderData } from '../src/cleanup/handoff';
import { MovePass } from '../src/cleanup/move/pass';
import { moveAnalysisId } from '../src/cleanup/move/state';

const arg = (n: string) => process.argv[process.argv.indexOf(`--${n}`) + 1];
const db = openCleanupDatabase(arg('db'));
const main = new Database(arg('ttsu'));
const jl = listLibraries(main).find((l) => l.folder === 'japanese-library')!.id;
const pass = new MovePass({
  db,
  main,
  cacheDir: path.join(arg('work'), 'cache'),
  batches: null as never,
  sourceLibrary: () => jl,
  writeWait: () => 'Rehearsal: nothing is written',
  withData: (ids) => booksWithReaderData(main, ids),
  log: console.log,
});
const status = () => {
  const st = pass.state();
  const p = st.progress;
  const lib = p.libraryId ?? jl;
  const t = pass.targetLibrary() ? getLibrary(main, pass.targetLibrary()!) : null;
  return {
    mode: st.mode,
    pausedReason: st.pausedReason,
    pausedDetail: st.pausedDetail,
    analysisId: moveAnalysisId(p.run),
    progress: p,
    bar: null,
    proposals: pass.proposalCounts(lib, p.run),
    moved: pass.movedCount(lib),
    spot: pass.spotCounts(),
    spotPassed: pass.spotPassed(),
    target: t
      ? {
          id: t.id,
          folder: t.folder,
          name: t.name,
          enabled: t.enabled,
          language: t.language,
          calibreLibrary: t.folder,
        }
      : null,
    source: { id: lib, folder: 'japanese-library' },
  };
};
const app = express();
app.get('/api/v1/cleanup/move', (_q, r) => r.json(status()));
app.get('/api/v1/cleanup/move/spot', (_q, r) => r.json({ books: pass.spotList() }));
app.get('/api/v1/cleanup/move/held', (q, r) => {
  const p = pass.state().progress;
  const reason = (q.query.reason as string) || undefined;
  r.json(
    pass.heldList(
      p.libraryId ?? jl,
      p.run,
      Number(q.query.offset ?? 0),
      Number(q.query.limit ?? 20),
      reason as never,
    ),
  );
});
app.use('/api', (_q, r) => r.status(404).json({ error: 'stub' }));
const build = arg('build');
app.use(express.static(build, { extensions: ['html'] }));
app.use((_q, r) =>
  r.sendFile(
    path.join(build, fs.existsSync(path.join(build, '200.html')) ? '200.html' : 'index.html'),
  ),
);
app.listen(Number(arg('port')), '127.0.0.1', () => console.log('stub on', arg('port')));
