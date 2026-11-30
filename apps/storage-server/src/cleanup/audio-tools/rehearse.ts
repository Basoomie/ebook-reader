/**
 * WP22a's rehearsal on copies of the live data (stop 1), in a one-off container on the NAS:
 * only the audiobook cleanup of one library, on a COPY of cleanup.db (never the live one), its
 * roots read-only from /mnt/disk1. Nothing else of the server runs (no Calibre cleanup, no
 * notifications, no Natively, no AI keys: nothing leaves the box but the disk follow below).
 *
 *   node dist/cli.js cleanup audio-rehearse --library english|japanese --db <dir> --cache <dir>
 *        [--answers <dir>] [--stages 4] [--again] [--max-hours 12]
 *
 * - The disk: every read waits while the live server's cleanup uses the disk (env
 *   CLEANUP_DISK_FOLLOW_URL and CLEANUP_DISK_FOLLOW_TOKEN: its /cleanup/audio/status, asked
 *   every 5 s; unreachable counts as busy), as the live stages wait for Calibre.
 * - Stage 4's requests: answered from --answers (the research's saved answers, one file per
 *   URL: sha256(url).json|.bin with the status) inside this process, else left queued and
 *   counted ("the cache lacks"): nothing is fetched.
 * - --again: "Run the analysis again" on stages 1 and 2 first (the Japanese identical run).
 * - Ends when the stages up to --stages are done, or after --max-hours; writes
 *   rehearse-summary.json into --db.
 *
 * Written to compile against main as well (the Japanese identical run builds it on main's code):
 * the library module is loaded only for --library english.
 */
import Database from 'better-sqlite3';
import { createHash } from 'crypto';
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
import { getSettings, updateSettings } from '../settings';
import { FetchQueue } from '../stage4/queue';
import { AudioCleanupService } from '../audio/audio-cleanup-service';
import { getAudioStage, setAudioStageMode } from '../audio/audio-stages';

function arg(args: string[], name: string): string | null {
  const i = args.indexOf(name);
  return i >= 0 ? (args[i + 1] ?? null) : null;
}

const line = (m: string) => console.log(`${new Date().toISOString()} ${m}`);

export async function runAudioRehearsal(
  args: string[],
  env: Record<string, string | undefined>,
): Promise<number> {
  const library = arg(args, '--library') ?? 'japanese';
  const dbDir = arg(args, '--db');
  const cacheDir = arg(args, '--cache');
  const answers = arg(args, '--answers');
  const upTo = Number(arg(args, '--stages') ?? (library === 'english' ? 4 : 5));
  const maxHours = Number(arg(args, '--max-hours') ?? 12);
  if (!dbDir || !cacheDir || !['english', 'japanese'].includes(library)) {
    console.error(
      'Usage: cleanup audio-rehearse --library english|japanese --db <dir> --cache <dir> [--answers <dir>] [--stages N] [--again] [--max-hours H]',
    );
    return 2;
  }
  const file = path.join(dbDir, 'cleanup.db');
  if (!fs.existsSync(file)) {
    console.error(`No cleanup.db in ${dbDir} (put the copy there first)`);
    return 2;
  }
  const db = openCleanupDatabase(file, { beforeAiMove: () => undefined });

  // The disk: the live server's use of it counts as Calibre's here.
  const lock = new DiskLock();
  const follow = (env.CLEANUP_DISK_FOLLOW_URL ?? '').trim();
  let busy: string | null = follow ? 'not asked yet' : null;
  if (follow) {
    const ask = async () => {
      try {
        const r = await fetch(`${follow.replace(/\/+$/, '')}/api/v1/cleanup/audio/status`, {
          headers: { Authorization: `Bearer ${(env.CLEANUP_DISK_FOLLOW_TOKEN ?? '').trim()}` },
          signal: AbortSignal.timeout(10_000),
        });
        if (!r.ok) throw new Error(`HTTP ${r.status}`);
        const s = (await r.json()) as {
          lock?: {
            holder?: { owner: string } | null;
            waiting?: { owner: string }[];
            calibreApplying?: string | null;
          };
          stages?: { stage: number; mode: string; state: string }[];
        };
        const l = s.lock;
        const stage = (s.stages ?? []).find(
          (x) =>
            [1, 2, 3, 4, 6, 7].includes(x.stage) && x.mode !== 'off' && x.state === 'analysing',
        );
        // A Calibre stage On "between batches" (no batch open) is not counted: the user's choice
        // at WP22a stop 1, when the live stage 5 held its manga fields at the gate (nothing could
        // write, yet the lock reported it applying). An open batch still counts.
        const applying =
          l?.calibreApplying && /\(between batches\)$/.test(l.calibreApplying)
            ? null
            : (l?.calibreApplying ?? null);
        busy =
          applying ??
          l?.holder?.owner ??
          l?.waiting?.[0]?.owner ??
          (stage ? `the live audiobook stage ${stage.stage}` : null);
      } catch (err) {
        busy = `the live server can't be asked (${(err as Error).message})`;
      }
    };
    await ask();
    setInterval(() => void ask(), 5000).unref();
  }
  lock.setCalibreApplying(() => (busy ? `Live server: ${busy}` : null));

  const queue = new FetchQueue(db, cacheDir, () => getSettings(db).fetch);
  // The copy's audiobook sites answer from disk here: no pace (nothing goes online).
  {
    const f = getSettings(db).fetch;
    const sites = { ...f.sites } as Record<
      string,
      { enabled: boolean; intervalSeconds: number; inFlight: number }
    >;
    for (const k of Object.keys(sites))
      if (k.startsWith('audible') || k.startsWith('kikubon') || k.startsWith('audiobookjp'))
        sites[k] = { ...sites[k], intervalSeconds: 0.25, inFlight: 4 };
    updateSettings(db, { fetch: { ...f, sites } } as never);
  }

  // The AI layer without keys: stage 5 can decide from stored answers, never ask.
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
    dbDir: fs.mkdtempSync(path.join(os.tmpdir(), 'rehearse-ai-')),
    keys: { read: () => null },
    log: line,
  });
  // No keys, so nothing is ever sent or paid; the limit only lets stage 5 read stored answers.
  core.updateSettings({ spendLimitUsd: 1 });
  const aiRunner = new AiRunner({
    db,
    core,
    source: CLEANUP_AI_SOURCE,
    featureOf: cleanupFeatureOf,
    modelFor: (task) => getSettings(db).models[task] ?? '',
    onlyLabeled: () => getSettings(db).ai.labeledOnly,
    log: line,
  });

  const english = library === 'english';
  const torrents = english ? env.CLEANUP_AUDIO_EN_TORRENTS_DIR : env.CLEANUP_AUDIO_TORRENTS_DIR;
  const libDir = english ? env.CLEANUP_AUDIO_EN_LIBRARY_DIR : env.CLEANUP_AUDIO_LIBRARY_DIR;
  if (!torrents || !libDir) {
    console.error('The library roots are not set (CLEANUP_AUDIO[_EN]_TORRENTS_DIR / _LIBRARY_DIR)');
    return 2;
  }
  const labelsFile = arg(args, '--labels');
  const opts: Record<string, unknown> = {
    db,
    secrets: { read: () => null } as unknown as SecretStore,
    lock,
    roots: { torrents, library: libDir, media: null },
    tools: {
      ffprobePath: 'ffprobe',
      ffmpegPath: 'ffmpeg',
      fpcalcPath: (env.FPCALC_PATH ?? '').trim() || 'fpcalc',
      faadPath: (env.FAAD_PATH ?? '').trim() || 'faad',
    },
    readLabels: () => {
      if (!labelsFile) return { text: null, error: 'No labels file given (--labels)' };
      try {
        return { text: fs.readFileSync(labelsFile, 'utf8'), error: null };
      } catch (err) {
        return { text: null, error: (err as Error).message };
      }
    },
    aiRunner,
    fetchQueue: queue,
    log: line,
  };
  const rowBase = english ? 10 : 0;
  if (english) {
    // Loaded only here: main's code has no library module (the Japanese run builds on it too).
    // eslint-disable-next-line @typescript-eslint/no-require-imports
    const mod = require(String('../audio/library')) as { ENGLISH_AUDIO: unknown };
    opts.library = mod.ENGLISH_AUDIO;
  }
  const svc = new AudioCleanupService(
    opts as unknown as ConstructorParameters<typeof AudioCleanupService>[0],
  );
  // The Japanese library's build, switch, daily run and ebook pass never run here.
  if (!english) for (const n of [6, 7, 8]) setAudioStageMode(db, n, 'off');
  for (let n = 1; n <= upTo; n++) setAudioStageMode(db, rowBase + n, 'analyse');
  svc.start({ timer: true });
  if (args.includes('--again')) {
    svc.reanalyse(1);
    svc.reanalyse(2);
  }

  // Stage 4's requests: answered from the research's saved answers; nothing is fetched.
  let answered = 0;
  let lacking = 0;
  const lackingIds = new Set<number>();
  const answerLoop = setInterval(() => {
    try {
      const c = queue.claim(Date.now(), 0, '9.9.9');
      for (const r of c.requests) {
        const h = createHash('sha256').update(r.url).digest('hex');
        const meta = answers ? path.join(answers, `${h}.json`) : null;
        if (meta && fs.existsSync(meta)) {
          const m = JSON.parse(fs.readFileSync(meta, 'utf8')) as { status: number };
          const body = fs.readFileSync(path.join(answers!, `${h}.bin`));
          queue.report(r.id, r.leaseToken, {
            status: m.status,
            ms: 1,
            error: null,
            body,
            encoding: 'identity',
          });
          answered++;
        } else {
          // Left for the research to fetch (listed once); put back in line, never asked online.
          db.prepare(
            `UPDATE fetch_requests SET state = 'queued', lease_token = NULL WHERE id = ?`,
          ).run(r.id);
          if (!lackingIds.has(r.id)) {
            lackingIds.add(r.id);
            lacking++;
            fs.appendFileSync(path.join(dbDir, 'rehearse-lacking.txt'), `${r.site}\t${r.url}\n`);
          }
        }
      }
    } catch (err) {
      line(`answers: ${(err as Error).message}`);
    }
  }, 1000);

  const t0 = Date.now();
  const summary = () => {
    const out: Record<string, unknown> = {
      library,
      startedAt: t0,
      at: Date.now(),
      answered,
      lacking,
    };
    for (let n = 1; n <= upTo; n++) {
      const st = getAudioStage(db, rowBase + n);
      const p = st.progress as Record<string, unknown>;
      out[`stage${n}`] = {
        state: st.state,
        pause: st.pauseReason,
        phase: p.phase,
        counts: p.counts,
        gate: p.gate,
        error: p.error,
        records: p.records,
      };
    }
    out.status = svc.status();
    return out;
  };
  const done = () => {
    for (let n = 1; n <= upTo; n++) {
      const p = getAudioStage(db, rowBase + n).progress as { phase?: string };
      if (p.phase !== 'done') return false;
    }
    return true;
  };
  let last = 0;
  for (;;) {
    await new Promise((r) => setTimeout(r, 5000));
    if (Date.now() - last > 60_000) {
      last = Date.now();
      const parts: string[] = [];
      for (let n = 1; n <= upTo; n++) {
        const st = getAudioStage(db, rowBase + n);
        parts.push(`${n}:${(st.progress as { phase?: string }).phase ?? '-'}`);
      }
      line(
        `stages ${parts.join(' ')} · disk ${busy ?? 'free'} · answered ${answered}, lacking ${lacking}`,
      );
      fs.writeFileSync(
        path.join(dbDir, 'rehearse-summary.json'),
        JSON.stringify(summary(), null, 1),
      );
    }
    if (done()) break;
    if (Date.now() - t0 > maxHours * 3600_000) {
      line('Stopped: --max-hours reached');
      break;
    }
  }
  clearInterval(answerLoop);
  fs.writeFileSync(path.join(dbDir, 'rehearse-summary.json'), JSON.stringify(summary(), null, 1));
  await svc.stop();
  db.close();
  line(`Done: ${path.join(dbDir, 'rehearse-summary.json')}`);
  return 0;
}
