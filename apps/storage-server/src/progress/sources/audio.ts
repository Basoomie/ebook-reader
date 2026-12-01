/**
 * The audiobook cleanup's long-running work (cleanup.db, read only): each library's stages 1-6
 * (audio_stages for Japanese, audio_library_stages for English), the daily runs of stage 7 with
 * stage 8 and the library changes inside them (audio_arrival_runs), the switch and the covers.
 */
import { AUDIO_STAGE_NAMES } from '../../cleanup/audio/audio-stages';
import { ENGLISH_AUDIO, JAPANESE_AUDIO } from '../../cleanup/audio/library';
import { genericCount, genericMarks, isObj } from '../generic';
import { registerProgressSource } from '../registry';
import type { Need, ProgressEntry, ProgressWait } from '../types';
import { aiMarks, aiWait, AUDIO_LINK, lineWait, type Obj, parse, pauseWait, str } from './common';

const LIBRARIES = [JAPANESE_AUDIO, ENGLISH_AUDIO];
const label = (key: string) =>
  key === JAPANESE_AUDIO.key ? '' : ` (${LIBRARIES.find((l) => l.key === key)?.label ?? key})`;

function entryOf(
  key: string,
  title: string,
  p: Obj,
  wait: ProgressWait | null,
  needs: Need[] = [],
  extraMarks: string[] = [],
): ProgressEntry {
  const c = genericCount(p);
  return {
    key,
    title,
    link: AUDIO_LINK,
    step: str(p.phase) ?? 'working',
    part: null,
    done: c?.done ?? null,
    total: c?.total ?? null,
    marks: [...genericMarks(p), ...extraMarks],
    wait,
    needs,
  };
}

interface StageRow {
  library: string;
  stage: number;
  mode: string;
  pause_reason: string | null;
  pause_detail: string | null;
  progress_json: string;
}

registerProgressSource({
  id: 'audio-stages',
  tables: ['audio_stages', 'audio_library_stages'],
  list(env) {
    const db = env.cleanupDb;
    if (!db) return [];
    // Stages 7 and 8 run inside stage 7's daily run (audio-runs below).
    const rows = [
      ...(db
        .prepare(
          `SELECT 'japanese' AS library, stage, mode, pause_reason, pause_detail, progress_json
           FROM audio_stages WHERE mode != 'off' AND stage BETWEEN 1 AND 6`,
        )
        .all() as StageRow[]),
      ...(db
        .prepare(
          `SELECT library, stage, mode, pause_reason, pause_detail, progress_json
           FROM audio_library_stages WHERE mode != 'off' AND stage BETWEEN 1 AND 6`,
        )
        .all() as StageRow[]),
    ];
    const out: ProgressEntry[] = [];
    for (const r of rows) {
      const p = parse(r.progress_json);
      const phase = p ? str(p.phase) : null;
      if (!p || !phase || phase === 'done' || p.finishedAt != null) continue;
      const line = env.stageLine?.('audio', r.library, r.stage);
      let wait = pauseWait(r.pause_reason, r.pause_detail) ?? lineWait(line);
      if (!wait && r.stage === 5 && phase === 'models')
        wait = str(p.wait) ? { reason: 'recorded', text: p.wait as string } : aiWait(p.ai);
      out.push(
        entryOf(
          `audio-stage:${r.library}:${r.stage}`,
          `Audiobook cleanup stage ${r.stage} (${AUDIO_STAGE_NAMES[r.stage] ?? 'stage'})${label(r.library)}`,
          p,
          wait,
          r.stage === 4 && phase === 'lookups' ? ['fetch'] : [],
          aiMarks(isObj(p.ai) ? p.ai : null),
        ),
      );
    }
    return out;
  },
});

registerProgressSource({
  id: 'audio-runs',
  tables: ['audio_arrival_runs'],
  list(env) {
    const db = env.cleanupDb;
    if (!db) return [];
    const runs = db
      .prepare(
        `SELECT id, library, progress_json FROM audio_arrival_runs WHERE state = 'running' ORDER BY id`,
      )
      .all() as { id: number; library: string; progress_json: string }[];
    const out: ProgressEntry[] = [];
    for (const r of runs) {
      const p = parse(r.progress_json);
      if (!p) continue;
      const phase = str(p.phase);
      // Stage 8's pass runs as this run's phase: its own progress moves meanwhile.
      let extra: string[] = [];
      if (phase === 'ebooks') {
        const s8 = db.prepare(`SELECT progress_json FROM audio_stages WHERE stage = 8`).get() as
          | { progress_json: string }
          | undefined;
        const p8 = parse(s8?.progress_json);
        if (p8) extra = genericMarks(p8).map((m) => `s8.${m}`);
      }
      // Stages 1-5 run again through their own code (stage1, stage1b, stages): while one of them
      // is under way, it is the entry that moves (or alerts), and the run waits for it.
      let stagesRunning = false;
      if (phase === 'stage1' || phase === 'stage1b' || phase === 'stages') {
        const rows = (
          r.library === JAPANESE_AUDIO.key
            ? db
                .prepare(
                  `SELECT stage, progress_json FROM audio_stages WHERE stage BETWEEN 1 AND 5`,
                )
                .all()
            : db
                .prepare(
                  `SELECT stage, progress_json FROM audio_library_stages
                   WHERE library = ? AND stage BETWEEN 1 AND 5`,
                )
                .all(r.library)
        ) as { stage: number; progress_json: string }[];
        for (const s of rows) {
          const ps = parse(s.progress_json);
          if (ps && str(ps.phase) && ps.phase !== 'done' && ps.finishedAt == null)
            stagesRunning = true;
        }
      }
      if (isObj(p.changes))
        extra.push(...genericMarks(p.changes as Obj).map((m) => `changes.${m}`));
      const line = str(p.waiting);
      const wait =
        lineWait(line) ??
        (stagesRunning
          ? ({ reason: 'other_run', text: 'stages 1-5 run (each on its own card)' } as ProgressWait)
          : null) ??
        (p.calibreWaitSince != null
          ? ({
              reason: 'disk_lock',
              text: 'waiting for the Calibre cleanup to use the disk',
            } as ProgressWait)
          : null);
      out.push(
        entryOf(
          `audio-run:${r.library}:${r.id}`,
          `Audiobook daily run ${r.id}${label(r.library)}`,
          p,
          wait,
          phase === 'stages' ? ['fetch'] : [],
          extra,
        ),
      );
    }
    return out;
  },
});

registerProgressSource({
  id: 'audio-switch-covers',
  tables: ['audio_switch', 'audio_covers_state'],
  list(env) {
    const db = env.cleanupDb;
    if (!db) return [];
    const out: ProgressEntry[] = [];
    for (const [table, what] of [
      ['audio_switch', 'The switch to the new audiobook library'],
      ['audio_covers_state', 'Audiobook covers'],
    ] as const) {
      const rows = db
        .prepare(
          `SELECT id, progress_json, pause_reason, pause_detail FROM ${table} WHERE state = 'running'`,
        )
        .all() as {
        id: number;
        progress_json: string;
        pause_reason: string | null;
        pause_detail: string | null;
      }[];
      for (const r of rows) {
        const p = parse(r.progress_json) ?? {};
        const libKey = LIBRARIES.find((l) => l.stateId === r.id)?.key ?? String(r.id);
        out.push(
          entryOf(
            `${table}:${libKey}`,
            `${what}${label(libKey)}`,
            p,
            pauseWait(r.pause_reason, r.pause_detail) ?? lineWait(str(p.waiting)),
            table === 'audio_switch' ? ['disk'] : [],
          ),
        );
      }
    }
    return out;
  },
});
