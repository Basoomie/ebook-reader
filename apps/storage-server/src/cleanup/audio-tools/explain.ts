/**
 * WP22a stop 1: EXPLAIN QUERY PLAN of every query the audiobook pages poll and open, for both
 * libraries, on a COPY of the live cleanup.db (never the live one).
 *
 *   node dist/cli.js cleanup audio-explain --db <dir> [--rounds 3]
 *
 * Builds the Japanese and the English AudioCleanupService on the copy (not started: no stage
 * runs), then records every read statement while it calls, per library, status() (the page's
 * poll) and every folded list's first page (files, books, dups, online, meta; WP22b: the build
 * and the daily run's lists, the switch's links and covers), plus the
 * notification watcher's two English reads. Each distinct statement is printed once with its
 * slowest run and its plan; a plan step that scans a table (not "USING INDEX" / "COVERING
 * INDEX" / a PRIMARY KEY search) is marked SCAN. Exit 0 always: the report is for reading.
 */
import Database from 'better-sqlite3';
import fs from 'fs';
import os from 'os';
import path from 'path';
import { AiCore } from '../../ai/core';
import { AiRunner } from '../../ai/runner';
import { migrate } from '../../db/migrations';
import { CLEANUP_AI_SOURCE, cleanupFeatureOf } from '../ai-features';
import { openCleanupDatabase } from '../cleanup-db';
import { DiskLock } from '../disk-lock';
import type { SecretStore } from '../secrets';
import { getSettings } from '../settings';
import { FetchQueue } from '../stage4/queue';
import { AudioCleanupService } from '../audio/audio-cleanup-service';
import { ENGLISH_AUDIO, JAPANESE_AUDIO } from '../audio/library';

function arg(args: string[], name: string): string | null {
  const i = args.indexOf(name);
  return i >= 0 ? (args[i + 1] ?? null) : null;
}

type Seen = { sql: string; args: unknown[]; ms: number; calls: number; where: Set<string> };

type ListKind = 'files' | 'books' | 'dups' | 'online' | 'meta' | 'build' | 'arrivals';
const LISTS: Record<ListKind, string[]> = {
  files: [
    '',
    'library_only',
    'size_only',
    'unhashed',
    'linked',
    'torrent_only',
    'torrent_copy',
    'archive_torrents',
    'archive_library',
    'ai',
    'mojibake',
    'raw_names',
    'unreadable',
    'damaged',
    'ext_mismatch',
    'no_chapters',
    'no_cover',
  ],
  books: ['', 'likely_copies', 'unclear', 'parts', 'decoded'],
  dups: ['gate', 'excluded', 'different', 'review', 'auto', 'unsure', 'damaged'],
  online: ['auto', 'review', 'unknown', 'error', 'none_expected', 'gate'],
  meta: ['all', 'flagged', 'labeled', 'gate', 'no_record', 'ai', 'radio'],
  // WP22b: the build (stage 6) and the daily run (stage 7) of both libraries.
  build: ['sample', 'books', 'pending', 'collisions', 'unplaced_pdfs', 'moves:unaccounted'],
  arrivals: [
    'new',
    'identical',
    'duplicate',
    'better',
    'held',
    'archives',
    'review',
    'plan',
    'runs',
    'library_changes',
    'library_review',
    'library_reader',
    'library_links',
    'library_kept',
  ],
};

export async function runAudioExplain(
  args: string[],
  env: Record<string, string | undefined>,
): Promise<number> {
  const dbDir = arg(args, '--db');
  const rounds = Number(arg(args, '--rounds') ?? 3);
  if (!dbDir || !fs.existsSync(path.join(dbDir, 'cleanup.db'))) {
    console.error('Usage: cleanup audio-explain --db <dir with a COPY of cleanup.db> [--rounds N]');
    return 2;
  }
  const db = openCleanupDatabase(path.join(dbDir, 'cleanup.db'), { beforeAiMove: () => undefined });

  // Record every read: the statement's text, its arguments and how long it took.
  const seen = new Map<string, Seen>();
  let where = '';
  const proto = Object.getPrototypeOf(db.prepare('SELECT 1')) as Record<string, unknown>;
  for (const m of ['all', 'get', 'iterate']) {
    const orig = proto[m] as ((...a: unknown[]) => unknown) | undefined;
    if (typeof orig !== 'function') continue;
    proto[m] = function (this: { source: string; reader: boolean }, ...a: unknown[]) {
      const t0 = process.hrtime.bigint();
      const out = orig.apply(this, a);
      const ms = Number(process.hrtime.bigint() - t0) / 1e6;
      if (this.reader && where) {
        const s = seen.get(this.source);
        if (!s)
          seen.set(this.source, {
            sql: this.source,
            args: a,
            ms,
            calls: 1,
            where: new Set([where]),
          });
        else {
          s.calls++;
          s.where.add(where);
          if (ms > s.ms) {
            s.ms = ms;
            s.args = a;
          }
        }
      }
      return out;
    };
  }

  const main = new Database(':memory:');
  const quiet = console.log;
  console.log = () => undefined;
  try {
    migrate(main);
  } finally {
    console.log = quiet;
  }
  const core = new AiCore({
    db: main,
    dbDir: fs.mkdtempSync(path.join(os.tmpdir(), 'explain-ai-')),
    keys: { read: () => null },
    log: () => undefined,
  });
  const aiRunner = new AiRunner({
    db,
    core,
    source: CLEANUP_AI_SOURCE,
    featureOf: cleanupFeatureOf,
    modelFor: (task) => getSettings(db).models[task] ?? '',
    onlyLabeled: () => getSettings(db).ai.labeledOnly,
    log: () => undefined,
  });
  const lock = new DiskLock();
  const queue = new FetchQueue(
    db,
    fs.mkdtempSync(path.join(os.tmpdir(), 'explain-cache-')),
    () => getSettings(db).fetch,
  );
  const make = (english: boolean) =>
    new AudioCleanupService({
      db,
      secrets: { read: () => null } as unknown as SecretStore,
      lock,
      roots: {
        torrents:
          (english ? env.CLEANUP_AUDIO_EN_TORRENTS_DIR : env.CLEANUP_AUDIO_TORRENTS_DIR) ??
          '/nonexistent',
        library:
          (english ? env.CLEANUP_AUDIO_EN_LIBRARY_DIR : env.CLEANUP_AUDIO_LIBRARY_DIR) ??
          '/nonexistent',
        media: null,
      },
      tools: {
        ffprobePath: 'ffprobe',
        ffmpegPath: 'ffmpeg',
        fpcalcPath: 'fpcalc',
        faadPath: 'faad',
      },
      readLabels: () => ({ text: null, error: 'not read here' }),
      aiRunner,
      fetchQueue: queue,
      log: () => undefined,
      library: english ? ENGLISH_AUDIO : JAPANESE_AUDIO,
    } as unknown as ConstructorParameters<typeof AudioCleanupService>[0]);
  const services = { japanese: make(false), english: make(true) };

  for (const [lib, svc] of Object.entries(services)) {
    for (let r = 0; r < rounds; r++) {
      where = `${lib} status (poll)`;
      try {
        svc.status();
      } catch (err) {
        console.log(`${lib} status: ${(err as Error).message}`);
      }
    }
    for (const [kind, names] of Object.entries(LISTS) as [ListKind, string[]][]) {
      for (const list of names) {
        where = `${lib} ${kind} list`;
        try {
          (
            svc as unknown as Record<
              ListKind,
              (l: string, o: { offset: number; limit: number }) => unknown
            >
          )[kind].call(svc, list, {
            offset: 0,
            limit: 50,
          });
        } catch {
          // A list this library lacks.
        }
      }
    }
  }
  where = 'notifications watcher';
  db.prepare(
    `SELECT stage + 10 AS stage, pause_reason, pause_detail FROM audio_library_stages
      WHERE library = 'english' AND state = 'paused'`,
  ).all();
  db.prepare("SELECT mode FROM audio_library_stages WHERE library = 'english' AND stage = 4").get();
  where = '';

  const rows = [...seen.values()].sort((a, b) => b.ms - a.ms);
  let scans = 0;
  console.log(`${rows.length} distinct reads (slowest first)\n`);
  for (const s of rows) {
    let plan: string[] = [];
    try {
      plan = (
        db.prepare(`EXPLAIN QUERY PLAN ${s.sql}`).all(...(s.args as never[])) as {
          detail: string;
        }[]
      ).map((p) => p.detail);
    } catch (err) {
      plan = [`(no plan: ${(err as Error).message})`];
    }
    const scan = plan.some(
      (d) => /^SCAN /.test(d) && !/USING (?:COVERING )?INDEX|CONSTANT ROW|SCAN CONSTANT/.test(d),
    );
    if (scan) scans++;
    console.log(
      `${scan ? 'SCAN ' : '     '}${s.ms.toFixed(2).padStart(8)} ms  x${s.calls}  [${[...s.where].join(', ')}]`,
    );
    console.log(`   ${s.sql.replace(/\s+/g, ' ').trim().slice(0, 400)}`);
    for (const d of plan) console.log(`     ${d}`);
  }
  console.log(`\n${scans} reads with a table scan; slowest ${rows[0]?.ms.toFixed(1) ?? 0} ms`);
  db.close();
  return 0;
}
