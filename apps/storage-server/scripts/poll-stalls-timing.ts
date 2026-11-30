/**
 * The /cleanup page's polls and stage 5's per-answer settings read (2026-11-29): on copies of the
 * live databases, each status the page polls, timed with the server's own services, and the
 * query plans of the slow ones. Prints each status's JSON digest so two builds can be compared.
 *   npx ts-node --transpile-only scripts/poll-stalls-timing.ts <folder with ttsu.db and cleanup.db>
 * Never point it at the live databases: it migrates the copies in place.
 */
import path from 'path';
import { createHash } from 'crypto';
import { openDatabase } from '../src/db/database';
import { openCleanupDatabase, primaryLibraryOf } from '../src/cleanup/cleanup-db';
import { CleanupService } from '../src/cleanup/cleanup-service';
import { AudioCleanupService } from '../src/cleanup/audio/audio-cleanup-service';
import { arrivalsStatus } from '../src/cleanup/arrivals/views';
import { getSettings } from '../src/cleanup/settings';

const dir = process.argv[2];
const main = openDatabase(path.join(dir, 'ttsu.db'));
const cleanup = openCleanupDatabase(path.join(dir, 'cleanup.db'), {
  primaryLibrary: (c) => primaryLibraryOf(c, main),
});
const quiet = () => {};
const service = new CleanupService({
  cleanup,
  main,
  calibreDir: null,
  cacheDir: path.join(dir, 'cache'),
  indexerEnabled: () => false,
  log: quiet,
  logError: quiet,
});
const audio = new AudioCleanupService({
  db: cleanup,
  secrets: service.secrets,
  lock: service.diskLock,
  roots: null,
  tools: { ffprobePath: 'ffprobe', ffmpegPath: 'ffmpeg' },
  aiRunner: service.aiRunner,
  log: quiet,
  logError: quiet,
});
const digest = (v: unknown) =>
  createHash('sha256')
    .update(JSON.stringify(v, (k, x) => (/(At|_at|now|ago|Ms)$/i.test(k) ? undefined : x)))
    .digest('hex')
    .slice(0, 12);
const time = (label: string, f: () => unknown, runs = 3) => {
  const ms: number[] = [];
  let out: unknown;
  for (let i = 0; i < runs; i++) {
    const t = performance.now();
    out = f();
    ms.push(performance.now() - t);
  }
  console.log(
    `${label.padEnd(34)} ${ms.map((m) => m.toFixed(0).padStart(5)).join(' ')} ms  ${digest(out)}`,
  );
};
const libs = service.cleanupLibraries();
console.log('libraries', libs.join(', '));
time('getSettings (x100)', () => {
  let s;
  for (let i = 0; i < 100; i++) s = getSettings(cleanup);
  return s;
});
for (const lib of libs) {
  console.log(`-- ${lib}`);
  time('status', () => service.status(lib));
  time('seriesLinksStatus', () => service.seriesLinksStatus(lib));
  time('arrivalsStatus', () => arrivalsStatus(service.arrivals, cleanup, lib));
}
time('moveStatus', () => service.moveStatus());
time('audio status', () => audio.status());
main.close();
cleanup.close();
process.exit(0);
