/**
 * The Calibre cleanup's long-running work (cleanup.db, read only): each library's stages 1-5
 * (the analyses, stage 4's AI check and one-time passes, stage 5's models), the passes with their
 * own cards, the batches the apply helper writes, and Calibre's trash. The new arrivals runs are
 * in arrivals.ts.
 */
import { getSettings } from '../../cleanup/settings';
import { STAGE_NAMES } from '../../cleanup/stages';
import { TRASH_DUE_WHERE } from '../../cleanup/trash/calibre-trash';
import { quarantineDueCount } from '../../cleanup/trash/quarantine-trim';
import { genericCount, genericMarks, isObj } from '../generic';
import { registerProgressSource } from '../registry';
import type { Need, ProgressEntry, ProgressEnv, ProgressWait } from '../types';
import {
  aiMarks,
  aiWait,
  cleanupLink,
  libraryName,
  lineWait,
  type Obj,
  parse,
  pauseWait,
  str,
} from './common';

const lib = (env: ProgressEnv, id: string) => {
  const name = libraryName(env, id);
  return name ? ` (${name})` : '';
};

function countOf(p: Obj, phase?: unknown) {
  const c = genericCount(p, phase);
  return { done: c?.done ?? null, total: c?.total ?? null };
}

// ---- stages 1-5 ----

/** Stage 4's one-time passes over a finished analysis (oneTimePassesDone). */
const STAGE4_PASSES = [
  'amazonSweep',
  'bookmeterRedo',
  'bookwalkerRetry',
  'bookmeterEditions',
  'repick',
  'errorRead',
];

interface StageRow {
  stage: number;
  library_id: string;
  mode: string;
  pause_reason: string | null;
  pause_detail: string | null;
  progress_json: string;
}

/** The step of a stage under way (null: nothing runs). */
function stageStep(
  stage: number,
  p: Obj,
): {
  step: string;
  part: string | null;
  o: Obj;
  needs?: Need[];
  wait?: ProgressWait | null;
} | null {
  const phase = str(p.phase);
  if (!phase) return null;
  const running = phase !== 'done' && p.finishedAt == null;
  if (stage === 4) {
    if (running)
      return {
        step: `analysis: ${phase}`,
        part: null,
        o: p,
        needs: phase === 'lookups' ? ['fetch'] : [],
      };
    for (const k of STAGE4_PASSES) {
      const sub = p[k];
      if (isObj(sub) && str(sub.phase) && sub.phase !== 'done')
        return { step: `one-time pass: ${k}`, part: str(sub.phase), o: sub, needs: ['fetch'] };
    }
    const ai = p.ai;
    if (
      isObj(ai) &&
      ai.analysisId === p.analysisId &&
      str(ai.phase) &&
      ai.phase !== 'done' &&
      ai.finishedAt == null
    ) {
      const wait = str(ai.wait)
        ? ({ reason: 'recorded', text: ai.wait as string } as ProgressWait)
        : ai.phase === 'models'
          ? aiWait(ai.ai)
          : null;
      return { step: `AI check: ${String(ai.phase)}`, part: null, o: ai, wait };
    }
    // Bookmeter asked again for books without a link (bookmeter-reask.ts): its look, then its answers.
    const rk = p.bookmeterReask;
    if (isObj(rk) && (rk.phase === 'scan' || rk.phase === 'answers'))
      return {
        step: 'Bookmeter asked again for books without a link',
        part: str(rk.phase),
        o: rk,
        needs: ['fetch'],
      };
    return null;
  }
  if (!running) return null;
  if (stage === 5) {
    const wait = str(p.wait)
      ? ({ reason: 'recorded', text: p.wait as string } as ProgressWait)
      : phase === 'models'
        ? aiWait(p.ai)
        : null;
    return { step: phase, part: null, o: p, wait };
  }
  if (stage === 3 && str(p.picturesWait))
    return {
      step: phase,
      part: null,
      o: p,
      wait: { reason: 'recorded', text: p.picturesWait as string },
    };
  return { step: phase, part: null, o: p };
}

registerProgressSource({
  id: 'calibre-stages',
  tables: ['stages'],
  list(env) {
    const db = env.cleanupDb;
    if (!db) return [];
    const rows = db
      .prepare(
        `SELECT stage, library_id, mode, pause_reason, pause_detail,
           json_remove(progress_json, '$.groupMarks', '$.labeledIds') AS progress_json FROM stages
         WHERE mode != 'off' AND stage BETWEEN 1 AND 5 ORDER BY library_id, stage`,
      )
      .all() as StageRow[];
    const out: ProgressEntry[] = [];
    for (const r of rows) {
      const p = parse(r.progress_json);
      if (!p) continue;
      const s = stageStep(r.stage, p);
      if (!s) continue;
      const c = countOf(s.o);
      const line = env.stageLine?.('calibre', r.library_id, r.stage);
      out.push({
        key: `calibre-stage:${r.library_id}:${r.stage}`,
        title: `Calibre cleanup stage ${r.stage} (${STAGE_NAMES[r.stage] ?? 'stage'})${lib(env, r.library_id)}`,
        link: cleanupLink(r.library_id),
        step: s.step,
        part: s.part,
        done: c.done,
        total: c.total,
        marks: [...genericMarks(s.o), ...aiMarks(isObj(s.o.ai) ? s.o.ai : null)],
        wait: pauseWait(r.pause_reason, r.pause_detail) ?? s.wait ?? lineWait(line),
        needs: s.needs,
      });
    }
    return out;
  },
});

// ---- the passes with their own cards ----

interface PassDef {
  table: string;
  title: string;
  /** Its pause columns (some tables have none). */
  pause?: 'reason' | 'reason+detail';
  /** Steps that wait for online lookups (the fetch queue's entries watch it). */
  fetch?: string[];
  /** Steps the apply helper works on (a conversion), never beside a batch. */
  apply?: string[];
  /**
   * Its daily pass works beside the new-arrivals runs, in a loop of its own (its row under the
   * library's id + '#new'): shown under this title. The other cards' daily passes are steps of
   * the run itself (its phase `ids`).
   */
  daily?: string;
}

export const PASSES: PassDef[] = [
  { table: 'series_links_state', title: 'Store links in a series', fetch: ['ask'] },
  {
    table: 'shared_ids_state',
    title: 'Ids on several books',
    pause: 'reason+detail',
    fetch: ['lookup'],
  },
  { table: 'wrong_volume_state', title: 'Ids of another volume', fetch: ['ask'] },
  { table: 'link_discovery_state', title: 'More direct links', pause: 'reason+detail' },
  {
    table: 'bookmeter_listing_state',
    title: 'Bookmeter links',
    pause: 'reason+detail',
    fetch: ['search'],
    daily: 'Bookmeter links (new books)',
  },
  {
    table: 'bookmeter_more_state',
    title: 'More Bookmeter matches',
    pause: 'reason+detail',
    fetch: ['second', 'stores'],
  },
  { table: 'series_pairs_state', title: 'Series under two names', pause: 'reason' },
  {
    table: 'rdb_series_state',
    title: 'Series from RanobeDB',
    pause: 'reason+detail',
    fetch: ['lists', 'related'],
  },
  {
    table: 'calibre_formats_state',
    title: 'Books without an EPUB',
    pause: 'reason+detail',
    apply: ['convert'],
  },
];

function passEntry(
  env: ProgressEnv,
  def: { table: string; title: string; fetch?: string[]; apply?: string[]; key?: string },
  libraryId: string,
  mode: string,
  pause: ProgressWait | null,
  p: Obj,
): ProgressEntry | null {
  const phase = str(p.phase);
  if (!phase || phase === 'done' || p.startedAt == null || p.finishedAt != null) return null;
  const write = isObj(p.write) ? p.write : null;
  let wait: ProgressWait | null = pause;
  const needs: Need[] = [];
  if (!wait && phase === 'spot')
    wait = { reason: 'user', text: 'the spot check waits for your marks' };
  if (!wait && phase === 'write') {
    if (mode !== 'on') wait = { reason: 'user', text: 'Preview: switch it On to write' };
    else if (str(write?.waiting)) wait = { reason: 'recorded', text: write!.waiting as string };
    needs.push('batch', 'apply');
  }
  if (def.fetch?.includes(phase)) needs.push('fetch');
  if (def.apply?.includes(phase)) needs.push('apply', 'batch');
  const c = countOf(p);
  return {
    key: `pass:${def.key ?? def.table}:${libraryId}`,
    title: `${def.title}${lib(env, libraryId)}`,
    link: cleanupLink(libraryId),
    step: phase,
    part: str(p.part) ?? null,
    done: c.done,
    total: c.total,
    marks: genericMarks(p),
    wait,
    needs,
  };
}

registerProgressSource({
  id: 'calibre-passes',
  tables: PASSES.map((d) => d.table),
  list(env) {
    const db = env.cleanupDb;
    if (!db) return [];
    const out: ProgressEntry[] = [];
    for (const def of PASSES) {
      const cols =
        def.pause === 'reason+detail'
          ? 'paused_reason, paused_detail'
          : def.pause === 'reason'
            ? 'paused_reason, NULL AS paused_detail'
            : 'NULL AS paused_reason, NULL AS paused_detail';
      const rows = db
        .prepare(
          `SELECT library_id, mode, progress_json, ${cols} FROM ${def.table}
           WHERE mode != 'off'${def.daily ? '' : " AND library_id NOT LIKE '%#new'"}`,
        )
        .all() as {
        library_id: string;
        mode: string;
        progress_json: string;
        paused_reason: string | null;
        paused_detail: string | null;
      }[];
      for (const r of rows) {
        const p = parse(r.progress_json);
        const own = r.library_id.endsWith('#new');
        const e = p
          ? passEntry(
              env,
              own ? { ...def, title: def.daily ?? def.title, key: `${def.table}#new` } : def,
              own ? r.library_id.slice(0, -4) : r.library_id,
              r.mode,
              pauseWait(r.paused_reason, r.paused_detail),
              p,
            )
          : null;
        if (e) out.push(e);
      }
    }
    return out;
  },
});

// The move to the manga library: one row (its library and the target).
registerProgressSource({
  id: 'calibre-move',
  tables: ['calibre_move_state'],
  list(env) {
    const db = env.cleanupDb;
    if (!db) return [];
    const r = db
      .prepare(
        `SELECT library_id, mode, progress_json, paused_reason, paused_detail FROM calibre_move_state
         WHERE id = 1 AND mode != 'off'`,
      )
      .get() as
      | {
          library_id: string | null;
          mode: string;
          progress_json: string;
          paused_reason: string | null;
          paused_detail: string | null;
        }
      | undefined;
    const p = r ? parse(r.progress_json) : null;
    if (!r || !p) return [];
    const e = passEntry(
      env,
      { table: 'calibre_move_state', title: 'Move manga to the manga library' },
      r.library_id ?? '',
      r.mode,
      pauseWait(r.paused_reason, r.paused_detail),
      p,
    );
    return e ? [e] : [];
  },
});

// Move books by language: one row; the library shown is the target (the books come from every
// source library).
registerProgressSource({
  id: 'calibre-lang-move',
  tables: ['calibre_lang_move_state'],
  list(env) {
    const db = env.cleanupDb;
    if (!db) return [];
    const r = db
      .prepare(
        `SELECT mode, progress_json, paused_reason, paused_detail FROM calibre_lang_move_state
         WHERE id = 1 AND mode != 'off'`,
      )
      .get() as
      | {
          mode: string;
          progress_json: string;
          paused_reason: string | null;
          paused_detail: string | null;
        }
      | undefined;
    const p = r ? parse(r.progress_json) : null;
    if (!r || !p) return [];
    const e = passEntry(
      env,
      { table: 'calibre_lang_move_state', title: 'Move books by language' },
      '',
      r.mode,
      pauseWait(r.paused_reason, r.paused_detail),
      p,
    );
    if (e && !e.wait && typeof p.waiting === 'string' && p.waiting)
      e.wait = { reason: 'recorded', text: p.waiting };
    return e ? [e] : [];
  },
});

// ---- batches (the apply helper's writes; Replaced books and the converted books'
// placeholders write only through them) ----

registerProgressSource({
  id: 'calibre-batches',
  tables: ['batches', 'calibre_inherit_state', 'calibre_placeholder_state'],
  list(env) {
    const db = env.cleanupDb;
    if (!db) return [];
    const rows = db
      .prepare(
        `SELECT id, stage, library_id, kind, state, item_count, attempts FROM batches
         WHERE state IN ('planned', 'claimed')
           -- A renamed tag's batches are one entry of their own (sources/tag-rename.ts).
           AND id NOT IN (SELECT batch_id FROM tag_rename_batches WHERE settled = 0)
           AND id NOT IN (SELECT batch_id FROM tag_look_batches WHERE settled = 0)
         ORDER BY created_at`,
      )
      .all() as {
      id: string;
      stage: number;
      library_id: string;
      kind: string;
      state: string;
      item_count: number;
      attempts: number;
    }[];
    const counts = db.prepare('SELECT state, n FROM batch_item_counts WHERE batch_id = ?');
    return rows.map((b) => {
      const items = counts.all(b.id) as { state: string; n: number }[];
      const pending = items.find((i) => i.state === 'pending')?.n ?? 0;
      return {
        key: `batch:${b.id}`,
        title: `${b.kind === 'undo' ? 'Undo of a ' : ''}Calibre batch of stage ${b.stage}${lib(env, b.library_id)}`,
        link: cleanupLink(b.library_id),
        step: b.state === 'planned' ? 'waiting for the apply helper to take it' : 'writing',
        part: null,
        done: b.item_count - pending,
        total: b.item_count,
        marks: [b.state, b.attempts, ...items.map((i) => `${i.state}=${i.n}`).sort()],
        wait: null,
        needs: ['apply'],
      };
    });
  },
});

// ---- Calibre's trash (paced deletes) ----

registerProgressSource({
  id: 'calibre-trash',
  tables: [],
  list(env) {
    const db = env.cleanupDb;
    if (!db) return [];
    const libs = db
      .prepare(
        `SELECT library, pause_reason, pause_detail FROM calibre_trash_state WHERE mode = 'on'`,
      )
      .all() as { library: string; pause_reason: string | null; pause_detail: string | null }[];
    if (!libs.length) return [];
    const cutoff = env.now - getSettings(db).disk.trashKeepDays * 86_400_000;
    const out: ProgressEntry[] = [];
    for (const l of libs) {
      const due = (
        db
          .prepare(
            `SELECT COUNT(*) AS n FROM calibre_trash_entries e WHERE e.library = ? AND ${TRASH_DUE_WHERE}`,
          )
          .get(l.library, cutoff) as { n: number }
      ).n;
      const claimed = (
        db
          .prepare(
            `SELECT COUNT(*) AS n FROM calibre_trash_entries WHERE library = ? AND state = 'claimed'`,
          )
          .get(l.library) as { n: number }
      ).n;
      if (due + claimed === 0) continue;
      out.push({
        key: `trash:${l.library}`,
        title: `Calibre's trash (${l.library})`,
        link: cleanupLink(null),
        step: 'deleting',
        part: null,
        done: null,
        total: due + claimed,
        marks: [due, claimed],
        wait: pauseWait(l.pause_reason, l.pause_detail),
        needs: ['batch', 'disk'],
      });
    }
    return out;
  },
});

// ---- The cleanup's quarantine (paced deletes, quarantine-trim.md) ----

registerProgressSource({
  id: 'quarantine-trim',
  tables: [],
  list(env) {
    const db = env.cleanupDb;
    if (!db) return [];
    const s = db
      .prepare(
        `SELECT pause_reason, pause_detail FROM quarantine_trim_state WHERE id = 1 AND mode = 'on'`,
      )
      .get() as { pause_reason: string | null; pause_detail: string | null } | undefined;
    if (!s) return [];
    // The trim's own last verdicts (they read the cover archive's files).
    const due = quarantineDueCount();
    const claimed = (
      db.prepare(`SELECT COUNT(*) AS n FROM quarantine_folders WHERE state = 'claimed'`).get() as {
        n: number;
      }
    ).n;
    if (due + claimed === 0) return [];
    return [
      {
        key: 'quarantine-trim',
        title: 'The cleanup quarantine',
        link: cleanupLink(null),
        step: 'deleting',
        part: null,
        done: null,
        total: due + claimed,
        marks: [due, claimed],
        wait: pauseWait(s.pause_reason, s.pause_detail),
        needs: ['batch', 'disk'],
      },
    ];
  },
});

// ---- Converted EPUBs follow Calibre (embeds by the apply helper) ----

registerProgressSource({
  id: 'calibre-epub-follow',
  tables: ['calibre_epub_follow_state', 'calibre_epub_follow'],
  list(env) {
    const db = env.cleanupDb;
    if (!db) return [];
    const libs = db
      .prepare(`SELECT library_id AS l FROM calibre_epub_follow_state WHERE mode = 'on'`)
      .all() as { l: string }[];
    if (!libs.length) return [];
    // A book changed in Calibre waits for its quiet time first: not work that should move yet.
    const ready = env.now - getSettings(db).epubFollow.quietMinutes * 60_000;
    const out: ProgressEntry[] = [];
    for (const { l } of libs) {
      const c = db
        .prepare(
          `SELECT SUM(state = 'due' AND changed_at <= ?) AS due, SUM(state = 'claimed') AS claimed,
             SUM(state = 'embedded') AS embedded
           FROM calibre_epub_follow WHERE library_id = ?`,
        )
        .get(ready, l) as { due: number | null; claimed: number | null; embedded: number | null };
      const due = c.due ?? 0;
      const claimed = c.claimed ?? 0;
      if (due + claimed === 0) continue;
      const embedded = c.embedded ?? 0;
      out.push({
        key: `epub-follow:${l}`,
        title: `Converted EPUBs follow Calibre${lib(env, l)}`,
        link: cleanupLink(l),
        step: 'embedding',
        part: null,
        done: embedded,
        total: embedded + due + claimed,
        marks: [embedded, due, claimed],
        wait: null,
        needs: ['batch', 'apply'],
      });
    }
    return out;
  },
});
