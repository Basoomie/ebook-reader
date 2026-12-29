/**
 * Stage 5 (WP20f): genres and tags, after stage 4's AI check. Phases, resumable, in slices:
 *
 *   marks     the Google run's workflow marks recorded (calibre_marks) before anything else, so
 *             stage 2's and stage 4's rules still see them once stage 5 removed the tags
 *   evidence  every stage-4 book's evidence stored with the runner (ai_items 'calibre5')
 *   models    Haiku and Luna asked about every book (labeled first; only them with labeledOnly)
 *   decide    each book's own terms: both models per id, RanobeDB, the store rules (decide.ts),
 *             into ai_values 'calibre5'
 *   gate      each book's terms (per book, decided 2026-11-21), the labeled books scored (gate.ts); a set below its
 *             bar is held back (nothing of it is applied)
 *   propose   one change per Calibre book (stage 5, field 'tags'): the labels to add with the
 *             format tag, the approved removals; books stage 4 never read get the removals only
 *
 * Nothing here writes to Calibre: On writes the proposals through stage 2's field-write path.
 */
import { canonicalTags } from './tag-names';
import { gateParts, saveGatePart } from '../gate-parts';
import type Database from 'better-sqlite3';
import { createHash, randomUUID } from 'crypto';
import path from 'path';
import type { AiRunner } from '../../ai/runner';
import { waitIsNote, waitNeedsUser, waitText } from '../../ai/waits';
import { runSpend } from '../../ai/spend';
import { writeDecisions, type DecisionRow } from '../ai-decide/values';
import { convertedKinds } from '../arrivals/converted-books';
import { convertedRelooked } from '../stage4/relook';
import { recordMarks } from '../marks';
import { getSettings } from '../settings';
import {
  defaultReferenceFile,
  loadGold,
  mapLabeledIds,
  pauseField,
  resumeField,
} from '../stage2-gate';
import {
  inManga,
  labelGroup,
  loadMangaLabels,
  mangaBooks,
  mangaLabelsFile,
  mapMangaLabels,
  MANGA_GID_PREFIX,
  setMangaPause,
  type FormatGroup,
} from '../format-gate';
import type { Stage2Book } from '../stage2-snapshot';
import { getStage, pauseStage, resumeStage, updateStage } from '../stages';
import { storedAiValues } from '../stage4/ai-decide';
import type { Stage4Ai } from '../stage4/ai-step';
import type { Stage4Analysis, Stage4Progress } from '../stage4/analysis';
import { IMAGE_ONLY_MAX_CHARS, type Format } from '../stage4/rules-v3';
import {
  STAGE5_RULES_VERSION,
  byKind,
  mangaOwn,
  pairOnly,
  strongPairTerms,
  ownTerms,
  seriesUnion,
  tagChange,
  type OwnTerms,
  type UnionTerm,
} from './decide';
import { adaptationText, stage5Evidence, type Stage5Item } from './evidence';
import { fictionFormatShown } from './decide';
import { mangaTerms } from './manga-terms';
import {
  YOUR_ROLES,
  askedAnew,
  addedOnly,
  pairWithAnew,
  withYourTags,
  withoutAsked,
  yourTagsOf,
  yourTagsSpec,
} from './your-tags';
import { NovelSeries } from './novel-series';
import {
  TEST_SCORES,
  belowBars,
  loadGenreLabels,
  scoreSet,
  type GenreLabels,
  type SetScore,
  mangaPairLabelsFile,
  loadPairLabels,
  pairGate,
  pairRefuses,
  pairUnmeasured,
  type PairGate,
} from './gate';
import {
  STAGE5_EVIDENCE_VERSION,
  STAGE5_PROMPT_VERSION,
  STAGE5_SPEC,
  type Stage5Answer,
} from './prompt';
import { BY_ID, FORMAT_TAGS, GENRE_IDS, SUBJECT_IDS, TAG_IDS } from './vocab';
import { CATALOG_RULES_VERSION } from './catalogs/lookup';
import { catalogTerms } from './catalogs/rules';
import { siteMaps } from './tag-list';
import type { CatalogResult } from './catalogs/lookup';
import { unitKeyOf, type MangaCatalogs } from './catalogs/store';

const STAGE = 5;
/**
 * A run that failed is taken up again once per value (from its evidence, the answers kept: no new
 * question), so a fix deployed for its error lets it finish (2026-11-29: the FOREIGN KEY failure of
 * the re-propose after stage 4 decided again). Bump with a fix for a stage-5 failure.
 */
const STAGE5_RETRY = 1;
const SLICE = 50;
/** The longest stretch the step keeps the server (lessons 3). */
const YIELD_MS = 30;
const OWN_FIELD = 'own';
export const GENRE_LABELS_FILENAME = 'genre-labels.json';

class Yielder {
  private last = performance.now();
  async maybe(): Promise<void> {
    if (performance.now() - this.last < YIELD_MS) return;
    await new Promise((r) => setImmediate(r));
    this.last = performance.now();
  }
}

export type Stage5Phase =
  | 'marks'
  | 'evidence'
  | 'models'
  | 'catalogs'
  | 'decide'
  | 'gate'
  | 'propose'
  | 'done';

/** Scores of one view of the labeled books (genres with subjects, and tags). */
export interface GateView {
  genres: SetScore;
  tags: SetScore;
}

export interface Stage5Gate {
  at: number;
  /** Labeled books in the library now (genre labels, tag labels). */
  books: { genres: number; tags: number };
  /** Both models, per book (comparable with the genre test). */
  models: GateView;
  /** Every source per book (as written: per book, decided 2026-11-21). */
  own: GateView;
  /** Per book without RanobeDB (its effect). */
  noRanobedb: GateView;
  /** As it would be written: every source, per book. */
  final: GateView;
  test: typeof TEST_SCORES;
  /** Sets below their bars (held back). */
  below: string[];
  held: { genres: boolean; tags: boolean };
  /**
   * Manga D2: the manga and image-only books' own group (manga-labels.json with gold800's
   * manga-format labels), the same bars; its held sets hold those books' terms. The views above
   * are the text group's.
   */
  manga?: {
    books: { genres: number; tags: number };
    models: GateView;
    final: GateView;
    below: string[];
    held: { genres: boolean; tags: boolean };
  };
  /** The stronger pair's terms on manga (gate.ts `pairGate`); absent outside a manga library. */
  pair?: PairGate;
  passed: boolean;
  /** Labeled books not asked (labeledOnly left the models out, or no answer). */
  notAsked: number;
}

export interface Stage5Counts {
  /** Books that get each term, and each format tag. */
  terms: Record<string, number>;
  formats: Record<string, number>;
  /** Stage-4 books with no genre and no subject. */
  noGenre: number;
  /** Books per removed tag. */
  removals: Record<string, number>;
  /** Books with a change, labels added, tags removed. */
  books: number;
  added: number;
  removed: number;
  /** Books stage 4 never read (removals only), and those of them with a change. */
  outside: number;
  outsideChanged: number;
  /** Books left alone because a stage-5 change of theirs is in a batch now. */
  inBatch: number;
  /**
   * Books an On new-arrivals run's stage-5 change still waits for (held by a paused field): left
   * as they are, that run's change is written by the next On run (2026-12-06: deleting them left
   * manga-library's new books without a format tag).
   */
  arrivals?: number;
}

export interface Stage5Progress {
  libraryId: string;
  /** This run (the proposals' analysis_id and the runner's run id). */
  analysisId: string;
  /** The stage-4 analysis and AI check it builds on (a newer one starts stage 5 over). */
  stage4AnalysisId: string;
  stage4AiFinishedAt: number | null;
  /** Stage 4's re-read pass's changed books this run was decided with (stage5RulesKey). */
  stage4RereadChanged?: number;
  /** The last STAGE5_RETRY a failed run was taken up again under (once per value). */
  retried?: number;
  phase: Stage5Phase;
  startedAt: number;
  finishedAt: number | null;
  cursor: number;
  total: number;
  items: number;
  labeledItems: number;
  askKey: string | null;
  rulesKey: string | null;
  decided: number;
  /** Books both models answered, and terms only one gave (dropped by the AND). */
  asked: number;
  oneModel: number;
  /** Answer terms not on the lists (dropped). */
  droppedTerms: number;
  marks: number | null;
  ai: Record<string, number> | null;
  wait: string | null;
  cost: { costUsd: number; [k: string]: unknown } | null;
  gate: Stage5Gate | null;
  counts: Stage5Counts | null;
  phaseStartedAt?: number;
  phaseStartDone?: number;
  /** The catalogs phase has opened every manga work (then it waits for the lookups). */
  catalogsWalked?: boolean;
  /** Books the propose phase has worked through (the cursor is a Calibre id, not a count). */
  proposed?: number;
  modelsStart?: { at: number; done: Record<string, number> } | null;
  error: string | null;
  times: Record<string, { ms: number; items: number }>;
}

export type Stage5StepResult = 'done' | 'more' | 'wait';

export interface Stage5Deps {
  db: Database.Database;
  /** Manga part B: the reader library this instance works on (one instance per library). */
  libraryId: string;
  runner: AiRunner;
  analysis: Stage4Analysis;
  stage4Ai: Stage4Ai;
  dbDir?: string | null;
  /**
   * Manga genres from the catalogs (2026-12-05): a manga's genres and tags come from what a
   * source states (the publisher, Wikipedia, MyAnimeList AND AniList), not from the models.
   * Without it a manga is decided as before.
   */
  catalogs?: MangaCatalogs | null;
  log?: (m: string) => void;
}

const sha = (v: unknown) => createHash('sha1').update(JSON.stringify(v)).digest('hex');

export function stage5AskKey(db: Database.Database): string {
  const s = getSettings(db);
  return sha([
    STAGE5_PROMPT_VERSION,
    STAGE5_EVIDENCE_VERSION,
    s.models[STAGE5_SPEC.tasks.primary],
    s.models[STAGE5_SPEC.tasks.secondary],
    s.ai.labeledOnly,
  ]);
}

/** What the decisions and proposals depend on besides the answers: done again when it changes. */
export function stage5RulesKey(
  db: Database.Database,
  stage4AiFinishedAt: number | null,
  rereadChanged = 0,
  catalogs = 0,
): string {
  const s = getSettings(db);
  // Stage 4's re-read pass (REREAD_VERSION) changes books' file reads after its AI check: the
  // books it found text in are decided again (画像のみ). Left out when it changed none, so the
  // keys of runs before it stay as they were.
  return sha([
    STAGE5_RULES_VERSION,
    stage4AiFinishedAt,
    s.gate.stage5,
    s.customTags,
    // Not the sites' names a user changed in the list (tag-list.ts `siteMaps`): saving the list
    // changes no book, so it must not make the library decide again by itself. New books use
    // them at once; the library's own books the next time it decides.
    ...(rereadChanged ? [rereadChanged] : []),
    // Manga genres from the catalogs: only a library with manga books (the text libraries' keys
    // stay as they were).
    ...(catalogs ? [`catalogs${catalogs}`] : []),
  ]);
}

/** The books stage 4's finished re-read pass found text in (0 while it runs or never ran). */
function rereadChangedOf(p4: Stage4Progress | null): number {
  return p4?.reread?.phase === 'done' ? p4.reread.changed : 0;
}

function emptyCounts(): Stage5Counts {
  return {
    terms: {},
    formats: {},
    noGenre: 0,
    removals: {},
    books: 0,
    added: 0,
    removed: 0,
    outside: 0,
    outsideChanged: 0,
    inBatch: 0,
  };
}

const FORMATS = new Set(Object.keys(FORMAT_TAGS));

interface ArrivalBook {
  calibre_uuid: string;
  calibre_id: number;
  labeled: number;
  /** A picture book the run converted and identified (manga part C): the catalogs alone. */
  converted: boolean;
}
type DecidedBook = ArrivalBook & { arrival: boolean };

export class Stage5 {
  /** Stage 4's proposed books in calibre_id order (read once per stage-4 analysis). */
  private list: {
    key: string;
    rows: { calibre_uuid: string; calibre_id: number; labeled: number }[];
  } | null = null;
  /** The books new-arrivals runs added (decided again here, never asked again). */
  private arrivalsList: { key: string; rows: ArrivalBook[] } | null = null;
  /** Stage 4's decided format per book (its format proposals). */
  private formats: { key: string; map: Map<string, Format> } | null = null;
  /** Each book's terms (built in the gate phase, kept for proposing). */
  private union: { key: string; map: Map<number, Record<string, UnionTerm>> } | null = null;
  private all: { snap: object; rows: { calibre_id: number; book: Stage2Book }[] } | null = null;
  /** The labeled books: asked first, and alone with labeledOnly. */
  private labeled: { key: string; ids: Set<number>; gids: Map<string, number> } | null = null;

  constructor(private readonly deps: Stage5Deps) {
    // Its batches are collected by any stage's step (a waiting stage never holds the queue).
    deps.runner.register(STAGE5_SPEC);
  }

  private get db(): Database.Database {
    return this.deps.db;
  }

  progress(): Stage5Progress | null {
    const p = getStage(this.db, this.deps.libraryId, STAGE).progress as unknown as Stage5Progress;
    return p && typeof p.analysisId === 'string' && typeof p.stage4AnalysisId === 'string'
      ? p
      : null;
  }

  private save(p: Stage5Progress, state?: string): void {
    updateStage(this.db, this.deps.libraryId, STAGE, {
      progress: p as unknown as Record<string, unknown>,
      ...(state ? { state } : {}),
    });
  }

  private stage4(): Stage4Progress | null {
    return this.deps.analysis.progress();
  }

  /** Stage 4 is ready for stage 5: its analysis and its AI check are done. */
  stage4Ready(): boolean {
    return this.deps.stage4Ai.isDone();
  }

  private next(p: Stage5Progress, phase: Stage5Phase): void {
    p.phase = phase;
    p.cursor = 0;
    p.phaseStartedAt = Date.now();
    if (phase === 'decide') this.catalogResultsCache = null;
    // Every re-decide walks the books again (rules 9): the walk was done once, so the books a
    // later decide took in (rules 8: the new arrivals' books) never had their works looked up.
    if (phase === 'catalogs') p.catalogsWalked = false;
    p.phaseStartDone =
      phase === 'decide'
        ? p.decided
        : phase === 'catalogs' && this.deps.catalogs
          ? this.deps.catalogs.progress(this.deps.libraryId).done
          : 0;
    p.proposed = 0;
    p.modelsStart =
      phase === 'models' ? { at: Date.now(), done: this.doneByModel(p.analysisId) } : null;
    this.save(p, phase === 'done' ? (p.error ? 'failed' : 'ready') : 'analysing');
  }

  private time(p: Stage5Progress, phase: string, ms: number, items: number): void {
    const t = (p.times[phase] ??= { ms: 0, items: 0 });
    t.ms += ms;
    t.items += items;
  }

  /** A new run on the current stage-4 analysis (answers already given are kept). */
  restart(libraryId: string): Stage5Progress | null {
    const p4 = this.stage4();
    if (!p4) return null;
    const ai4 = this.deps.stage4Ai.progress();
    const p: Stage5Progress = {
      libraryId,
      analysisId: randomUUID(),
      stage4AnalysisId: p4.analysisId,
      stage4AiFinishedAt: ai4?.finishedAt ?? null,
      stage4RereadChanged: rereadChangedOf(p4),
      phase: 'marks',
      startedAt: Date.now(),
      finishedAt: null,
      cursor: 0,
      total: 0,
      items: 0,
      labeledItems: 0,
      askKey: null,
      rulesKey: null,
      decided: 0,
      asked: 0,
      oneModel: 0,
      droppedTerms: 0,
      marks: null,
      ai: null,
      wait: null,
      cost: null,
      gate: null,
      counts: null,
      error: null,
      times: {},
    };
    this.union = null;
    this.save(p, 'analysing');
    this.deps.log?.('Stage 5: genres and tags start');
    return p;
  }

  /** Whether the step has work (stage 4 ready, and stage 5 not current). */
  needsWork(libraryId: string): boolean {
    if (!this.stage4Ready()) return false;
    const p = this.progress();
    const p4 = this.stage4();
    if (!p || !p4 || p.libraryId !== libraryId || p.stage4AnalysisId !== p4.analysisId) return true;
    if (p.phase !== 'done') return !p.error;
    // A failed run is taken up again once per STAGE5_RETRY (a fix deployed for its error).
    if (p.error) return (p.retried ?? 0) < STAGE5_RETRY;
    const ai4 = this.deps.stage4Ai.progress();
    return (
      p.askKey !== stage5AskKey(this.db) ||
      p.rulesKey !==
        stage5RulesKey(this.db, ai4?.finishedAt ?? null, rereadChangedOf(p4), this.catalogsPart(p4))
    );
  }

  /** Done for the current stage-4 analysis with the current prompt, models and rules. */
  isDone(libraryId: string): boolean {
    const p = this.progress();
    return !!p && p.phase === 'done' && !p.error && !this.needsWork(libraryId);
  }

  /** Each model's questions of this run: answered or final (done), and still to come (left). */
  private byModel(runId: string): Map<string, { done: number; left: number }> {
    const out = new Map<string, { done: number; left: number }>();
    for (const r of this.db
      .prepare(
        `SELECT model, state, COUNT(*) AS n FROM ai_requests WHERE run_id = ? AND stage = 'calibre5'
         GROUP BY model, state`,
      )
      .all(runId) as { model: string; state: string; n: number }[]) {
      const m = out.get(r.model) ?? { done: 0, left: 0 };
      if (r.state === 'queued' || r.state === 'sent') m.left += r.n;
      else m.done += r.n;
      out.set(r.model, m);
    }
    return out;
  }

  private doneByModel(runId: string): Record<string, number> {
    return Object.fromEntries([...this.byModel(runId)].map(([m, c]) => [m, c.done]));
  }

  /**
   * The card's bar: how far the running phase is and the time left from what was measured in
   * it (lessons 4: from what is open). Asking: each model's answers since the asking started,
   * the slowest decides; the other phases: books per minute since the phase started.
   */
  bar(
    now = Date.now(),
  ): { phase: Stage5Phase; done: number; total: number; secondsLeft: number | null } | null {
    const p = this.progress();
    if (!p || p.phase === 'done') return null;
    const since = (done: number, total: number) => {
      const elapsed = now - (p.phaseStartedAt ?? now);
      const n = done - (p.phaseStartDone ?? 0);
      return n > 0 && elapsed > 0 ? Math.round(((total - done) * elapsed) / n / 1000) : null;
    };
    if (p.phase === 'models') {
      let done = 0;
      let total = 0;
      let secs: number | null = 0;
      const start = p.modelsStart;
      for (const [model, c] of this.byModel(p.analysisId)) {
        done += c.done;
        total += c.done + c.left;
        if (!c.left) continue;
        const elapsed = start ? now - start.at : 0;
        const n = c.done - (start?.done[model] ?? 0);
        // No answers of this run yet (its questions wait behind other stages' in the model's
        // queue): the model's own pace over the last hour.
        const own =
          n > 0 && elapsed > 0
            ? Math.round((c.left * elapsed) / n / 1000)
            : this.deps.runner.batchSecondsLeft(model, now);
        if (own === null) secs = null;
        else if (secs !== null) secs = Math.max(secs, own);
      }
      return { phase: p.phase, done, total, secondsLeft: secs };
    }
    if (p.phase === 'catalogs' && this.deps.catalogs) {
      const c = this.deps.catalogs.progress(this.deps.libraryId);
      return {
        phase: p.phase,
        done: c.done,
        total: c.total,
        secondsLeft: since(c.done, c.total),
      };
    }
    if (p.phase === 'evidence')
      return {
        phase: p.phase,
        done: p.items,
        total: p.total,
        secondsLeft: since(p.items, p.total),
      };
    if (p.phase === 'decide')
      return {
        phase: p.phase,
        done: p.decided,
        total: p.items,
        secondsLeft: since(p.decided, p.items),
      };
    if (p.phase === 'propose')
      return {
        phase: p.phase,
        done: Math.min(p.proposed ?? 0, p.total),
        total: p.total,
        secondsLeft: since(Math.min(p.proposed ?? 0, p.total), p.total),
      };
    return { phase: p.phase, done: 0, total: 0, secondsLeft: null };
  }

  /** The given-up questions asked again (the card's button); then decided again. */
  askAgain(): number {
    const p = this.progress();
    if (!p) return 0;
    const n = this.deps.runner.askAgain('calibre5', p.analysisId);
    if (n > 0 && p.phase !== 'marks' && p.phase !== 'evidence' && p.phase !== 'models') {
      p.decided = 0;
      p.asked = 0;
      p.oneModel = 0;
      p.droppedTerms = 0;
      p.finishedAt = null;
      p.gate = null;
      p.counts = null;
      this.next(p, 'models');
    }
    if (n > 0) this.deps.log?.(`Stage 5: ${n} given-up AI questions asked again`);
    return n;
  }

  async step(libraryId: string, shouldStop: () => boolean): Promise<Stage5StepResult> {
    this.extrasNow = null;
    this.novels = null;
    if (!this.stage4Ready()) return 'wait';
    const p4 = this.stage4();
    if (!p4) return 'wait';
    let p = this.progress();
    if (!p || p.libraryId !== libraryId || p.stage4AnalysisId !== p4.analysisId) {
      p = this.restart(libraryId);
      if (!p) return 'wait';
    } else if (p.phase === 'done') {
      const ai4 = this.deps.stage4Ai.progress();
      if (p.error) {
        if ((p.retried ?? 0) >= STAGE5_RETRY) return 'done';
        this.deps.log?.(`Stage 5: taken up again after "${p.error}"`);
        p.retried = STAGE5_RETRY;
        p.error = null;
        p.finishedAt = null;
        p.stage4AiFinishedAt = ai4?.finishedAt ?? null;
        p.stage4RereadChanged = rereadChangedOf(p4);
        p.items = 0;
        p.labeledItems = 0;
        // As a re-decide (below): the books whose evidence changed are asked (only those; the
        // answers to the same evidence are kept), never decided without answers.
        p.askKey = null;
        this.redo(p);
        this.next(p, 'evidence');
      } else if (p.askKey !== stage5AskKey(this.db)) {
        p.askKey = null;
        this.redo(p);
        this.next(p, 'models');
      } else if (
        p.rulesKey !==
        stage5RulesKey(this.db, ai4?.finishedAt ?? null, rereadChangedOf(p4), this.catalogsPart(p4))
      ) {
        // Stage 4 decided again, or the bars or the custom tags changed: the evidence (Calibre's
        // title, the format, the description) is built again; the answers stay where it is the same.
        p.stage4AiFinishedAt = ai4?.finishedAt ?? null;
        p.stage4RereadChanged = rereadChangedOf(p4);
        p.items = 0;
        p.labeledItems = 0;
        // Every book is queued again: the runner asks only where the evidence changed (a question
        // already sent for the same evidence is never asked again). Without this the changed
        // books were decided with no answers for their new evidence and lost the models' terms
        // (manga D2 rehearsal: 896 manga-library books; japanese-library about 10,000 since the
        // stage-4 re-decides of rules 9-14).
        p.askKey = null;
        this.redo(p);
        this.next(p, 'evidence');
      } else return 'done';
    }
    const t0 = Date.now();
    try {
      switch (p.phase) {
        case 'marks': {
          this.marksStep(p4, p);
          this.time(p, 'marks', Date.now() - t0, p.marks ?? 0);
          this.next(p, 'evidence');
          return 'more';
        }
        case 'evidence': {
          const r = await this.evidenceStep(p4, p, shouldStop);
          this.time(p, 'evidence', Date.now() - t0, r.items);
          if (r.finished) this.next(p, 'models');
          else this.save(p);
          return 'more';
        }
        case 'models': {
          const r = await this.modelsStep(p, shouldStop);
          this.time(p, 'models', Date.now() - t0, 0);
          if (r === 'done') {
            this.next(p, 'catalogs');
            return 'more';
          }
          this.save(p);
          return r;
        }
        case 'catalogs': {
          const r = await this.catalogsStep(p4, p, shouldStop);
          this.time(p, 'catalogs', Date.now() - t0, 0);
          if (r === 'done') {
            this.next(p, 'decide');
            return 'more';
          }
          this.save(p);
          return r;
        }
        case 'decide': {
          const r = await this.decideStep(p4, p, shouldStop);
          this.time(p, 'decide', Date.now() - t0, r.items);
          if (r.finished) this.next(p, 'gate');
          else this.save(p);
          return 'more';
        }
        case 'gate': {
          await this.gateStep(p4, p);
          this.time(p, 'gate', Date.now() - t0, p.decided);
          this.next(p, 'propose');
          return 'more';
        }
        case 'propose': {
          const r = await this.proposeStep(p4, p, shouldStop);
          this.time(p, 'propose', Date.now() - t0, r.items);
          if (r.finished) {
            p.rulesKey = stage5RulesKey(
              this.db,
              p.stage4AiFinishedAt,
              p.stage4RereadChanged ?? 0,
              this.catalogsPart(p4),
            );
            p.finishedAt = Date.now();
            this.next(p, 'done');
            this.deps.log?.(
              `Stage 5: done (${p.counts?.books ?? 0} books to change, gate ${p.gate?.passed ? 'passed' : 'not passed'}, cost $${(p.cost?.costUsd ?? 0).toFixed(4)})`,
            );
            return 'done';
          }
          this.save(p);
          return 'more';
        }
        default:
          return 'done';
      }
    } catch (err) {
      p.error = (err as Error).message.slice(0, 500);
      p.finishedAt = Date.now();
      this.next(p, 'done');
      throw err;
    }
  }

  private redo(p: Stage5Progress): void {
    p.decided = 0;
    p.asked = 0;
    p.oneModel = 0;
    p.droppedTerms = 0;
    p.finishedAt = null;
    p.gate = null;
    p.counts = null;
    this.union = null;
  }

  private itemKey(libraryId: string, uuid: string): string {
    return `${libraryId}:${uuid}`;
  }

  private books(
    p4: Stage4Progress,
  ): { calibre_uuid: string; calibre_id: number; labeled: number }[] {
    const key = `${p4.analysisId}|${p4.finishedAt}|${p4.movedBooks?.taken}`;
    if (this.list?.key !== key) {
      const relooked = convertedRelooked(this.db, p4.libraryId);
      const rows = (
        this.db
          .prepare(
            `SELECT calibre_uuid, calibre_id, labeled FROM stage4_books WHERE analysis_id = ? AND state = 'proposed'`,
          )
          .all(p4.analysisId) as { calibre_uuid: string; calibre_id: number; labeled: number }[]
      ).filter((r) => !relooked.has(r.calibre_uuid));
      rows.sort((a, b) => a.calibre_id - b.calibre_id);
      this.list = { key, rows };
    }
    return this.list.rows;
  }

  /**
   * Rules 8 (2026-12-06): the books a new-arrivals run added, decided again here from the answers
   * that run got (never asked again: the evidence and models steps keep stage 4's own books), as
   * stage 4's rules 29 does. Before, the library's stage 5 treated them as outside stage 4 (only
   * removals) and a rules deploy never reached them: 415 manga-library books (FAIRY TAIL（36）,
   * PandoraHearts 22巻, citrus: 3) kept the models' terms of 2026-11-30 and none of the catalogs'.
   * A picture book a run converted and identified (manga part C, `converted`) is decided from the
   * catalogs alone (its Calibre series and authors, identified by its pages): its stored stage-4
   * records and answers came from calibre's placeholder title "in", as rules 29 found; the formats
   * pass's placeholder conversions are left out. One stage 4 has since looked up again under its
   * own title (convertedRelooked) is stage 4's own book now and stays here all the same.
   */
  private arrivalsBooks(p4: Stage4Progress): ArrivalBook[] {
    const own = this.books(p4);
    const key = `${p4.analysisId}|${p4.finishedAt}|${own.length}`;
    if (this.arrivalsList?.key !== key) {
      const inside = new Set(own.map((b) => b.calibre_uuid));
      const converted = convertedKinds(this.db);
      const relooked = convertedRelooked(this.db, p4.libraryId);
      const seen = new Map<string, ArrivalBook>();
      for (const r of this.db
        .prepare(
          `SELECT calibre_uuid, calibre_id, labeled, analysis_id FROM stage4_books
           WHERE library_id = ? AND state = 'proposed'
             AND (analysis_id LIKE 'arrivals:%' OR analysis_id = ?)`,
        )
        .all(p4.libraryId, p4.analysisId) as {
        calibre_uuid: string;
        calibre_id: number;
        labeled: number;
        analysis_id: string;
      }[]) {
        if (r.analysis_id === p4.analysisId && !relooked.has(r.calibre_uuid)) continue;
        const kind = converted.get(r.calibre_uuid);
        if (inside.has(r.calibre_uuid) || kind === 'placeholder') continue;
        seen.set(r.calibre_uuid, {
          calibre_uuid: r.calibre_uuid,
          calibre_id: r.calibre_id,
          labeled: r.labeled,
          converted: kind === 'import',
        });
      }
      const rows = [...seen.values()].sort((a, b) => a.calibre_id - b.calibre_id);
      this.arrivalsList = { key, rows };
    }
    return this.arrivalsList.rows;
  }

  /** Stage 4's own books and the arrivals' books (arrivalsBooks), in calibre_id order. */
  private decidedBooks(p4: Stage4Progress): DecidedBook[] {
    const own = this.books(p4);
    const arr = this.arrivalsBooks(p4);
    const key = `${p4.analysisId}|${p4.finishedAt}|${own.length}|${arr.length}`;
    if (this.decidedList?.key !== key) {
      const rows = [
        ...own.map((b) => ({ ...b, arrival: false, converted: false })),
        ...arr.map((b) => ({ ...b, arrival: true })),
      ].sort((a, b) => a.calibre_id - b.calibre_id);
      this.decidedList = { key, rows };
    }
    return this.decidedList.rows;
  }
  private decidedList: { key: string; rows: DecidedBook[] } | null = null;

  private slice<T extends { calibre_id: number }>(rows: T[], after: number, limit: number): T[] {
    let lo = 0;
    let hi = rows.length;
    while (lo < hi) {
      const mid = (lo + hi) >> 1;
      if (rows[mid].calibre_id <= after) lo = mid + 1;
      else hi = mid;
    }
    return rows.slice(lo, lo + limit);
  }

  /** Stage 4's decided format per book: its format proposals (the AI value where asked). */
  private formatOf(p4: Stage4Progress): Map<string, Format> {
    // The re-read pass re-proposes formats after the AI check: its state is part of the key.
    const key = `${p4.analysisId}|${p4.finishedAt}|${this.deps.stage4Ai.progress()?.finishedAt}|${p4.reread?.phase}:${p4.reread?.changed}`;
    if (this.formats?.key !== key) {
      const map = new Map<string, Format>();
      for (const r of this.db
        .prepare(
          // Format proposals are never written (stage 5 makes the format a tag): always proposed.
          // Only an automatic one: a format stage 4 holds for review is a best guess, never written
          // (rules 8; manga D2: 70 manga-library books would have had a guessed format as a tag).
          `SELECT calibre_uuid, new_json FROM proposed_changes INDEXED BY proposed_changes_counts
           WHERE stage = 4 AND library_id = ? AND state = 'proposed' AND field = 'format' AND analysis_id = ?
             AND class = 'auto'`,
        )
        .all(p4.libraryId, p4.analysisId) as { calibre_uuid: string; new_json: string }[]) {
        const v = JSON.parse(r.new_json) as unknown;
        if (typeof v === 'string' && FORMATS.has(v)) map.set(r.calibre_uuid, v as Format);
      }
      this.formats = { key, map };
    }
    return this.formats.map;
  }

  /**
   * The book's own file has text (stage 4's stored read): it is not image-only. Read only for a
   * book that carries 画像のみ or that stage 4 decided image-only (one stored read each): a book
   * decided image-only before stage 4's re-read found its text was given 画像のみ (11602, live).
   */
  private textFile(
    libraryId: string,
    uuid: string,
    tags: readonly string[],
    format: Format | null,
  ): boolean {
    if (format !== 'image-only' && !tags.some((t) => t === FORMAT_TAGS['image-only'].ja))
      return false;
    return (this.deps.analysis.loadRef(libraryId, uuid)?.file?.chars ?? 0) >= IMAGE_ONLY_MAX_CHARS;
  }

  /**
   * The book carries 画像のみ and its own file is pictures only (stage 4's stored read, a known
   * count under IMAGE_ONLY_MAX_CHARS; an unread file is not evidence): rules 6.
   */
  private pictureFile(libraryId: string, uuid: string, tags: readonly string[]): boolean {
    if (!tags.some((t) => t === FORMAT_TAGS['image-only'].ja)) return false;
    const chars = this.deps.analysis.loadRef(libraryId, uuid)?.file?.chars;
    return typeof chars === 'number' && chars < IMAGE_ONLY_MAX_CHARS;
  }

  /** Calibre's series and description per book (the snapshot's extras, one map per snapshot). */
  private extras(p4: Stage4Progress) {
    // Once per step: loadSnapshot looks at the snapshot file on every call (52,000 looks held
    // the server about 6 s on the PC, measured at stop 1).
    return (this.extrasNow ??= this.deps.analysis.extrasAll(p4));
  }
  private extrasNow: ReadonlyMap<
    number,
    { series: string | null; comments: string | null }
  > | null = null;

  /** Which books are the novel of an anime by their series (once per step, as the extras). */
  private novelSeries(p4: Stage4Progress): NovelSeries {
    return (this.novels ??= new NovelSeries(
      () => {
        const x = this.extras(p4);
        return this.allBooks(p4).map((b) => ({
          uuid: b.book.uuid,
          series: x.get(b.calibre_id)?.series ?? null,
        }));
      },
      (uuid) =>
        this.deps.runner.evidenceOf<Stage5Item>(STAGE5_SPEC, this.itemKey(p4.libraryId, uuid))
          ?.evidence ?? null,
    ));
  }
  private novels: NovelSeries | null = null;

  /** Every Calibre book of the snapshot in id order (stage 5 also removes tags of the others). */
  private allBooks(p4: Stage4Progress): { calibre_id: number; book: Stage2Book }[] {
    const snap = this.deps.analysis.loadSnapshot(p4.libraryId);
    if (this.all?.snap !== snap) {
      const rows = [...snap.books.values()]
        .sort((a, b) => a.calibreId - b.calibreId)
        .map((book) => ({ calibre_id: book.calibreId, book }));
      this.all = { snap, rows };
    }
    return this.all.rows;
  }

  /** The genre test's labels file (setting, else beside gold800.json). */
  labelsFile(): string | null {
    const s = getSettings(this.db).gate.genreLabelsFile;
    if (s) return s;
    return this.deps.dbDir
      ? path.join(this.deps.dbDir, 'cleanup', 'reference-sample', GENRE_LABELS_FILENAME)
      : null;
  }

  private labels(): GenreLabels | null {
    const f = this.labelsFile();
    return f ? loadGenreLabels(f) : null;
  }

  /** The manga labels (manga D2, format-gate.ts), or null without the file. */
  private mangaLabels() {
    return loadMangaLabels(mangaLabelsFile(getSettings(this.db), this.deps.dbDir ?? undefined))
      .labels;
  }

  /**
   * The genre labels with the manga labels' (gate ids `m<id>`), and each label's group: its
   * format in gold800 or the manga labels (format-gate.ts); a label without one is text.
   */
  private allLabels(): (GenreLabels & { group: Map<string, FormatGroup> }) | null {
    const L = this.labels();
    const set = getSettings(this.db).gate.labeledBooksFile;
    const file = set || (this.deps.dbDir ? defaultReferenceFile(this.deps.dbDir) : null);
    const gold = file ? loadGold(file).gold : null;
    const M = this.mangaLabels();
    if (!L && !M) return null;
    const out = { genres: { ...(L?.genres ?? {}) }, tags: { ...(L?.tags ?? {}) } };
    const group = new Map<string, FormatGroup>();
    for (const gid of [...Object.keys(out.genres), ...Object.keys(out.tags)])
      group.set(gid, labelGroup(gold?.[gid]?.fmt) ?? 'text');
    if (M) {
      for (const [id, v] of Object.entries(M.genres)) out.genres[`${MANGA_GID_PREFIX}${id}`] = v;
      for (const [id, v] of Object.entries(M.tags)) out.tags[`${MANGA_GID_PREFIX}${id}`] = v;
      for (const id of new Set([...Object.keys(M.genres), ...Object.keys(M.tags)]))
        group.set(`${MANGA_GID_PREFIX}${id}`, labelGroup(M.books[id]?.fmt) ?? 'manga');
    }
    return { ...out, group };
  }

  /** The books of the library judged manga (format-gate.ts), once per stage-4 analysis. */
  private mangaNow(p4: Stage4Progress): 'all' | Set<string> {
    const key = `${p4.analysisId}|${p4.finishedAt}|${this.deps.stage4Ai.progress()?.finishedAt}`;
    if (this.manga?.key !== key) this.manga = { key, books: mangaBooks(this.db, p4.libraryId) };
    return this.manga.books;
  }
  private manga: { key: string; books: 'all' | Set<string> } | null = null;

  /** The labeled books (their Calibre ids now): asked first, and alone with labeledOnly. */
  private labeledSet(p4: Stage4Progress): { ids: Set<number>; gids: Map<string, number> } {
    const key = `${p4.analysisId}|${p4.finishedAt}`;
    if (this.labeled?.key === key) return this.labeled;
    const L = this.labels();
    const gids = L
      ? mapLabeledIds(this.db, p4.libraryId, [
          ...new Set([...Object.keys(L.genres), ...Object.keys(L.tags)]),
        ])
      : new Map<string, number>();
    const M = this.mangaLabels();
    if (M)
      for (const [gid, id] of mapMangaLabels(this.db, p4.libraryId, [
        ...new Set([...Object.keys(M.genres), ...Object.keys(M.tags)]),
      ]))
        gids.set(gid, id);
    const ids = new Set<number>(gids.values());
    this.labeled = { key, ids, gids };
    return this.labeled;
  }

  private marksStep(p4: Stage4Progress, p: Stage5Progress): void {
    const snap = this.deps.analysis.loadSnapshot(p4.libraryId);
    const n = recordMarks(this.db, p4.libraryId, snap.books.values());
    p.marks = (
      this.db
        .prepare('SELECT COUNT(*) AS n FROM calibre_marks WHERE library_id = ?')
        .get(p4.libraryId) as { n: number }
    ).n;
    this.deps.log?.(`Stage 5: the Google run's marks recorded (${n} new, ${p.marks} in all)`);
  }

  private async evidenceStep(
    p4: Stage4Progress,
    p: Stage5Progress,
    shouldStop: () => boolean,
  ): Promise<{ finished: boolean; items: number }> {
    const all = this.books(p4);
    p.total = all.length;
    const formats = this.formatOf(p4);
    const labeled = this.labeledSet(p4).ids;
    let n = 0;
    for (let round = 0; round < 10 && !shouldStop(); round++) {
      const rows = this.slice(all, p.cursor, SLICE);
      if (!rows.length) return { finished: true, items: n };
      const items: { key: string; evidence: Stage5Item; labeled: boolean }[] = [];
      const y = new Yielder();
      for (const r of rows) {
        await y.maybe();
        const inp = this.deps.analysis.aiInputs(p4, r.calibre_uuid);
        if (!inp) continue;
        const key = this.itemKey(p4.libraryId, r.calibre_uuid);
        const s4 = storedAiValues(this.db, key);
        const ex = this.extras(p4).get(r.calibre_id);
        items.push({
          key,
          evidence: stage5Evidence({
            book: inp.book,
            base: inp.base,
            record: inp.record,
            decision: inp.decision,
            comments: ex?.comments ?? null,
            format: formats.get(r.calibre_uuid) ?? null,
            modelsSayAmazon: !!s4?.asked && !!s4.amazonIsBook,
          }),
          labeled: labeled.has(r.calibre_id),
        });
      }
      this.deps.runner.putItems(STAGE5_SPEC, items, STAGE5_EVIDENCE_VERSION);
      p.items += items.length;
      p.labeledItems += items.filter((i) => i.labeled).length;
      p.cursor = rows[rows.length - 1].calibre_id;
      n += items.length;
      await new Promise((res) => setImmediate(res));
    }
    return { finished: false, items: n };
  }

  private async modelsStep(
    p: Stage5Progress,
    shouldStop: () => boolean,
  ): Promise<Stage5StepResult> {
    const runner = this.deps.runner;
    const s = getSettings(this.db);
    const key = stage5AskKey(this.db);
    if (p.askKey !== key) {
      const keys = (
        this.db
          .prepare(
            `SELECT item_key FROM ai_items WHERE stage = 'calibre5' ${s.ai.labeledOnly ? 'AND labeled = 1' : ''}
               AND item_key >= ? AND item_key < ?
             ORDER BY labeled DESC, item_key`,
          )
          .all(`${this.deps.libraryId}:`, `${this.deps.libraryId}:\uffff`) as { item_key: string }[]
      ).map((r) => r.item_key);
      for (let at = 0; at < keys.length; at += 500) {
        const chunk = keys.slice(at, at + 500);
        runner.enqueue(STAGE5_SPEC, 'primary', chunk, p.analysisId);
        runner.enqueue(STAGE5_SPEC, 'secondary', chunk, p.analysisId);
        await new Promise((r) => setImmediate(r));
      }
      p.askKey = key;
    }
    p.modelsStart ??= { at: Date.now(), done: this.doneByModel(p.analysisId) };
    const r = await runner.step(STAGE5_SPEC, p.analysisId, shouldStop);
    p.ai = runner.counts('calibre5', p.analysisId) as unknown as Record<string, number>;
    p.cost = runSpend(this.db, 'calibre5', p.analysisId) as Stage5Progress['cost'];
    if (r.wait) {
      p.wait = waitText(r.wait);
      const st = getStage(this.db, this.deps.libraryId, STAGE);
      if (waitNeedsUser(r.wait) && (st.pauseReason !== 'ai' || st.pauseDetail !== p.wait)) {
        pauseStage(this.db, this.deps.libraryId, STAGE, 'ai', p.wait);
        this.deps.log?.(`Stage 5: ${p.wait}`);
      }
      if (r.pending === 0 && !waitNeedsUser(r.wait)) return 'done';
      // A note on one model's batches: the rest goes on at its own pace.
      return waitIsNote(r.wait) && (r.sent > 0 || r.answered > 0) ? 'more' : 'wait';
    }
    p.wait = null;
    if (getStage(this.db, this.deps.libraryId, STAGE).pauseReason === 'ai')
      resumeStage(this.db, this.deps.libraryId, STAGE);
    if (r.pending === 0) return 'done';
    return r.sent > 0 || r.answered > 0 ? 'more' : 'wait';
  }

  private catalogResultsCache: { key: string; map: Map<string, CatalogResult> } | null = null;
  /** The finished lookups of this library (read once per analysis and decide). */
  private catalogResults(p4: Stage4Progress): Map<string, CatalogResult> {
    // Read again at the start of every decide phase (next() clears it): the lookups may have moved.
    const key = `${p4.analysisId}|${this.progress()?.analysisId}`;
    if (this.catalogResultsCache?.key !== key)
      this.catalogResultsCache = { key, map: this.deps.catalogs!.results(p4.libraryId) };
    return this.catalogResultsCache.map;
  }

  /** The catalogs' rules version while this library has manga books to look up, else 0. */
  private catalogsPart(p4: Stage4Progress): number {
    if (!this.deps.catalogs) return 0;
    const m = this.mangaNow(p4);
    return m === 'all' || m.size > 0 ? CATALOG_RULES_VERSION : 0;
  }

  /** The work a manga book is looked up as: its Calibre series, else its title. */
  private workOf(p4: Stage4Progress, calibreId: number, title: string): string {
    return (this.extras(p4).get(calibreId)?.series ?? title).trim();
  }

  /**
   * Manga genres from the catalogs: every manga work is opened (labeled books' first), then the
   * lookups run through the fetch queue until each has its answer. Nothing is decided for a manga
   * before its work is answered (a refused request waits, it never counts as "not found").
   */
  private async catalogsStep(
    p4: Stage4Progress,
    p: Stage5Progress,
    shouldStop: () => boolean,
  ): Promise<Stage5StepResult> {
    const cats = this.deps.catalogs;
    if (!cats) return 'done';
    const manga = this.mangaNow(p4);
    if (manga !== 'all' && manga.size === 0) return 'done';
    const runner = this.deps.runner;
    if (!p.catalogsWalked) {
      const rows = this.slice(this.decidedBooks(p4), p.cursor, SLICE);
      if (!rows.length) {
        p.catalogsWalked = true;
        return 'more';
      }
      const labeled = this.labeledSet(p4).ids;
      const units: { name: string; authors: string[]; priority: number }[] = [];
      const y = new Yielder();
      for (const r of rows) {
        await y.maybe();
        p.cursor = r.calibre_id;
        if (!inManga(manga, r.calibre_uuid)) continue;
        const ev = runner.evidenceOf<Stage5Item>(
          STAGE5_SPEC,
          this.itemKey(p4.libraryId, r.calibre_uuid),
        );
        if (!ev) continue;
        units.push({
          name: this.workOf(p4, r.calibre_id, ev.evidence.title),
          authors: ev.evidence.authors,
          priority: labeled.has(r.calibre_id) ? 10 : 0,
        });
      }
      cats.ensure(p4.libraryId, units);
      return 'more';
    }
    const r = cats.step(p4.libraryId, 80);
    if (r.open === 0) return 'done';
    if (shouldStop()) return 'more';
    return r.moved > 0 ? 'more' : 'wait';
  }

  private async decideStep(
    p4: Stage4Progress,
    p: Stage5Progress,
    shouldStop: () => boolean,
  ): Promise<{ finished: boolean; items: number }> {
    const runner = this.deps.runner;
    const rows = this.slice(this.decidedBooks(p4), p.cursor, SLICE);
    if (!rows.length) return { finished: true, items: 0 };
    const now = Date.now();
    // Manga genres from the catalogs: the finished lookups, once per run of the phase.
    const cats = this.deps.catalogs;
    const manga = cats ? this.mangaNow(p4) : null;
    const results = cats ? this.catalogResults(p4) : null;
    const tagList = getSettings(this.db).tagList;
    const yourSpec = yourTagsSpec(tagList, 'ja');
    const names = siteMaps(tagList);
    // Rules 15: a book a new-arrivals run added keeps that run's evidence, so a format its run did
    // not know (null) is read from stage 4's decision of now, as the format tag is (proposeStep).
    const formats = manga ? this.formatOf(p4) : null;
    const out: DecisionRow[] = [];
    const outJ: DecisionRow[] = [];
    const y = new Yielder();
    for (const r of rows) {
      await y.maybe();
      if (shouldStop()) break;
      const key = this.itemKey(p4.libraryId, r.calibre_uuid);
      const ev = runner.evidenceOf<Stage5Item>(STAGE5_SPEC, key);
      if (ev && r.converted) {
        // A converted picture book: the catalogs found by its series and authors, nothing from its
        // stage-4 records or the answers built on them (the store's categories, the description,
        // RanobeDB, the models). Not a manga by the library's rule: left as it was.
        if (manga && results && inManga(manga, r.calibre_uuid)) {
          const work = this.workOf(p4, r.calibre_id, ev.evidence.title);
          const c: CatalogResult | undefined = results.get(unitKeyOf(work, ev.evidence.authors));
          const own = mangaOwn(
            { terms: {}, asked: false, oneModel: 0 },
            catalogTerms(
              {
                categories: [],
                description: null,
                wikiGenre: c?.wiki?.genre ?? null,
                mal: c?.mal ?? null,
                ani: c?.ani ?? null,
              },
              names,
            ),
            { title: ev.evidence.title, adaptationText: '' },
          );
          out.push({
            itemKey: key,
            field: OWN_FIELD,
            decision: {
              value: own,
              source: 'rules' as const,
              flagged: false,
              reason: 'A converted picture book: the catalogs alone',
            },
            rules: null,
            primary: null,
            secondary: null,
            evidenceHash: ev.hash,
          });
        }
      } else if (ev) {
        // An arrivals' book: the answers its run got (setup J's stronger pair, arrivals/
        // stage5-pass.ts), else the library's pair where the run asked none.
        const up = r.arrival
          ? [
              // Under the list its run asked with ("Tags you can pick"): the library's own
              // question has none, and without this a book asked with a changed list was decided
              // again as if nobody had been asked.
              runner.answerOfAnyList(STAGE5_SPEC, 'upgradePrimary', key),
              runner.answerOfAnyList(STAGE5_SPEC, 'upgradeSecondary', key),
            ]
          : null;
        const useUp = !!up && up.some((x) => x?.state === 'answered');
        const a = useUp ? up![0] : runner.answerOf(STAGE5_SPEC, 'primary', key);
        const b = useUp ? up![1] : runner.answerOf(STAGE5_SPEC, 'secondary', key);
        const anew = askedAnew(runner, yourSpec, YOUR_ROLES, key);
        const pa = withoutAsked(a?.state === 'answered' ? (a.answer as Stage5Answer) : null, anew);
        const pb = withoutAsked(b?.state === 'answered' ? (b.answer as Stage5Answer) : null, anew);
        let own = ownTerms({
          primary: pa,
          secondary: pb,
          ranobedbTags: ev.evidence.ranobedb_tags,
          ranobedbMap: names.ranobedb,
          storeCategories: ev.evidence.amazon_categories,
          adaptationText: adaptationText(ev.evidence),
          novelOfAnime: () => this.novelSeries(p4).isNovel(r.calibre_uuid, ev.evidence),
        });
        if (manga && results && inManga(manga, r.calibre_uuid)) {
          const work = this.workOf(p4, r.calibre_id, ev.evidence.title);
          const c: CatalogResult | undefined = results.get(unitKeyOf(work, ev.evidence.authors));
          own = mangaTerms(
            own,
            ev.evidence,
            c,
            ev.evidence.format ?? (r.arrival ? (formats?.get(r.calibre_uuid) ?? null) : null),
            // Rules 17. Another library's manga are held as a whole when a term is added
            // (hold.ts), which would hold their approved removals too: the manga library's only.
            manga === 'all'
              ? pairWithAnew(
                  strongPairTerms(
                    withoutAsked(
                      this.answered(runner.answerOfAnyList(STAGE5_SPEC, 'upgradePrimary', key)),
                      anew,
                    ),
                    withoutAsked(
                      this.answered(runner.answerOfAnyList(STAGE5_SPEC, 'upgradeSecondary', key)),
                      anew,
                    ),
                  ),
                  yourTagsOf(runner, yourSpec, YOUR_ROLES, key),
                )
              : undefined,
            // The user's tags, as its run decided them (arrivals/stage5-pass.ts); the library
            // itself never proposes one (proposeStep).
            manga === 'all' ? addedOnly(yourTagsOf(runner, yourSpec, YOUR_ROLES, key)) : undefined,
            names,
          );
        } else if (!(manga && inManga(manga, r.calibre_uuid)))
          own = withYourTags(own, yourTagsOf(runner, yourSpec, YOUR_ROLES, key));
        if (own.asked) p.asked += 1;
        p.oneModel += own.oneModel;
        p.droppedTerms += (pa?.dropped ?? 0) + (pb?.dropped ?? 0);
        (useUp ? outJ : out).push({
          itemKey: key,
          field: OWN_FIELD,
          decision: {
            value: own,
            source: own.asked ? ('both_models' as const) : ('rules' as const),
            flagged: false,
            reason: own.asked ? null : 'Not asked (or a model gave no answer): rules only',
          },
          rules: null,
          primary: pa,
          secondary: pb,
          evidenceHash: ev.hash,
        });
      }
      p.cursor = r.calibre_id;
      p.decided += 1;
    }
    writeDecisions(this.db, 'calibre5', out, 'E', now);
    // As its run wrote it (setup J), so the upgrade step never takes it for a weaker decision.
    if (outJ.length) writeDecisions(this.db, 'calibre5', outJ, 'J', now);
    return { finished: false, items: out.length + outJ.length };
  }

  private answered(x: { state: string; answer: unknown } | null): Stage5Answer | null {
    return x?.state === 'answered' ? (x.answer as Stage5Answer) : null;
  }

  /** Every stage-4 book's own terms (read once per gate; a user value wins as for any value). */
  private ownTermsAll(p4: Stage4Progress): Map<string, OwnTerms> {
    const prefix = `${p4.libraryId}:`;
    const out = new Map<string, OwnTerms>();
    for (const r of this.db
      .prepare(`SELECT item_key, value_json FROM ai_values WHERE stage = 'calibre5' AND field = ?`)
      .all(OWN_FIELD) as { item_key: string; value_json: string }[]) {
      if (!r.item_key.startsWith(prefix)) continue;
      out.set(r.item_key.slice(prefix.length), JSON.parse(r.value_json) as OwnTerms);
    }
    return out;
  }

  /** The pair's gate of a manga library: its terms on the labeled books, on its own labels. */
  private pairGateOf(p4: Stage4Progress, own: Map<string, OwnTerms>): PairGate | undefined {
    if (this.mangaNow(p4) !== 'all') return undefined;
    const snap = this.deps.analysis.loadSnapshot(p4.libraryId);
    return pairGate(
      loadPairLabels(mangaPairLabelsFile(this.deps.dbDir)),
      (gid) => {
        const uuid = snap.books.get(Number(gid.replace(/^n/, '')))?.uuid;
        const o = uuid ? own.get(uuid) : undefined;
        if (!o) return null;
        return new Set(Object.keys(o.terms).filter((id) => pairOnly(o.terms[id])));
      },
      getSettings(this.db).gate.stage5Manga,
    );
  }

  private unionNow(p4: Stage4Progress, p: Stage5Progress): Map<number, Record<string, UnionTerm>> {
    const key = `${p.analysisId}|${p.decided}|${p.stage4AiFinishedAt}`;
    if (this.union?.key === key) return this.union.map;
    const own = this.ownTermsAll(p4);
    const books = this.decidedBooks(p4).flatMap((b) => {
      const o = own.get(b.calibre_uuid);
      return o
        ? [
            {
              calibreId: b.calibre_id,
              // Per book (decided with the user 2026-11-21): no union across a series.
              series: null,
              own: o,
            },
          ]
        : [];
    });
    const map = seriesUnion(books);
    this.union = { key, map };
    return map;
  }

  private async gateStep(p4: Stage4Progress, p: Stage5Progress): Promise<void> {
    const settings = getSettings(this.db);
    const union = this.unionNow(p4, p);
    await new Promise((r) => setImmediate(r));
    const own = this.ownTermsAll(p4);
    await new Promise((r) => setImmediate(r));
    const L = this.allLabels() ?? { genres: {}, tags: {}, group: new Map<string, FormatGroup>() };
    const { gids } = this.labeledSet(p4);
    const snap = this.deps.analysis.loadSnapshot(p4.libraryId);
    const uuidOf = (gid: string) => {
      const id = gids.get(gid);
      return id === undefined ? null : (snap.books.get(id)?.uuid ?? null);
    };
    let notAsked = 0;
    const asked = new Set<string>();
    // Manga D2: each group scored on its own labels (format-gate.ts); `view` is the text group's.
    const only = (m: Record<string, [string[], string[]]>, group: FormatGroup) =>
      Object.fromEntries(
        Object.entries(m).filter(([gid]) => (L.group.get(gid) ?? 'text') === group),
      );
    const viewOf =
      (group: FormatGroup) =>
      (pick: (gid: string) => Set<string> | null): GateView => ({
        genres: scoreSet(
          only(L.genres, group),
          pick,
          (x) => GENRE_IDS.has(x) || SUBJECT_IDS.has(x),
        ),
        tags: scoreSet(only(L.tags, group), pick, (x) => TAG_IDS.has(x)),
      });
    const view = viewOf('text');
    const ownOf = (gid: string, keep: (sources: string[]) => boolean) => {
      const u = uuidOf(gid);
      const o = u ? own.get(u) : undefined;
      if (!o) return null;
      return new Set(
        Object.entries(o.terms)
          .filter(([, s]) => !pairOnly(s) && keep(s))
          .map(([id]) => id),
      );
    };
    const labeledGids = new Set([...Object.keys(L.genres), ...Object.keys(L.tags)]);
    for (const gid of labeledGids) {
      const u = uuidOf(gid);
      const o = u ? own.get(u) : undefined;
      if (o && !o.asked && !asked.has(gid)) notAsked += 1;
      asked.add(gid);
    }
    // Per book without RanobeDB's terms (its effect).
    const books4 = this.books(p4);
    const noRdb = seriesUnion(
      books4.flatMap((b) => {
        const o = own.get(b.calibre_uuid);
        if (!o) return [];
        const terms = Object.fromEntries(
          Object.entries(o.terms)
            .map(([id, s]) => [id, s.filter((x) => x !== 'ranobedb')] as const)
            .filter(([, s]) => s.length > 0),
        );
        return [
          {
            calibreId: b.calibre_id,
            series: null,
            own: { ...o, terms },
          },
        ];
      }),
    );
    await new Promise((r) => setImmediate(r));
    const unionOf = (m: Map<number, Record<string, UnionTerm>>) => (gid: string) => {
      const id = gids.get(gid);
      const u = id === undefined ? undefined : m.get(id);
      // The pair's own terms have their own gate (pairGateOf).
      return u ? new Set(Object.keys(u).filter((id) => !pairOnly(u[id].sources))) : null;
    };
    // One gate across the libraries (gate-parts.ts): this library's sets of its labeled books
    // are saved; each view reads every library's (a labeled book is in one library).
    const setsOf = (pick: (gid: string) => Set<string> | null) => {
      const out: Record<string, string[]> = {};
      for (const gid of labeledGids) {
        const v = pick(gid);
        if (v) out[gid] = [...v];
      }
      return out;
    };
    saveGatePart(this.db, STAGE, 'sets', this.deps.libraryId, {
      models: setsOf((gid) => ownOf(gid, (s) => s.includes('models'))),
      own: setsOf((gid) => ownOf(gid, () => true)),
      noRanobedb: setsOf(unionOf(noRdb)),
      final: setsOf(unionOf(union)),
    });
    type Sets = Record<'models' | 'own' | 'noRanobedb' | 'final', Record<string, string[]>>;
    const parts = gateParts<Sets>(this.db, STAGE, 'sets', this.deps.libraryId);
    const fromParts = (k: keyof Sets) => (gid: string) => {
      for (const x of parts) if (x.data[k][gid]) return new Set(x.data[k][gid]);
      return null;
    };
    const g = {
      models: view(fromParts('models')),
      own: view(fromParts('own')),
      noRanobedb: view(fromParts('noRanobedb')),
      final: view(fromParts('final')),
    };
    const below = belowBars(g.final, settings.gate.stage5);
    const held = {
      genres: below.some((b) => b.startsWith('genres')),
      tags: below.some((b) => b.startsWith('tags')),
    };
    const mangaView = viewOf('manga');
    const m = { models: mangaView(fromParts('models')), final: mangaView(fromParts('final')) };
    const mBelow = belowBars(m.final, settings.gate.stage5Manga);
    const mHeld = {
      genres: mBelow.some((b) => b.startsWith('genres')),
      tags: mBelow.some((b) => b.startsWith('tags')),
    };
    for (const set of ['genres', 'tags'] as const) {
      if (held[set])
        pauseField(
          this.db,
          this.deps.libraryId,
          STAGE,
          set,
          'gate',
          below.filter((b) => b.startsWith(set)).join('; '),
        );
      else resumeField(this.db, this.deps.libraryId, STAGE, set);
      setMangaPause(
        this.db,
        STAGE,
        set,
        mHeld[set]
          ? `Manga and image-only books: ${mBelow.filter((b) => b.startsWith(set)).join('; ')}`
          : null,
      );
    }
    p.gate = {
      at: Date.now(),
      books: { genres: g.final.genres.books, tags: g.final.tags.books },
      ...g,
      test: TEST_SCORES,
      below,
      held,
      manga: {
        books: { genres: m.final.genres.books, tags: m.final.tags.books },
        ...m,
        below: mBelow,
        held: mHeld,
      },
      pair: this.pairGateOf(p4, own),
      passed:
        g.final.genres.books > 0 &&
        g.final.tags.books > 0 &&
        below.length === 0 &&
        mBelow.length === 0,
      notAsked,
    };
    p.cost = runSpend(this.db, 'calibre5', p.analysisId) as Stage5Progress['cost'];
  }

  private async proposeStep(
    p4: Stage4Progress,
    p: Stage5Progress,
    shouldStop: () => boolean,
  ): Promise<{ finished: boolean; items: number }> {
    const settings = getSettings(this.db);
    const all = this.allBooks(p4);
    p.total = all.length;
    p.counts ??= emptyCounts();
    const c = p.counts;
    const union = this.unionNow(p4, p);
    const formats = this.formatOf(p4);
    const decided = this.decidedBooks(p4);
    const in4 = new Set(decided.map((b) => b.calibre_uuid));

    const textHeld = p.gate?.held ?? { genres: false, tags: false };
    const mangaHeld = p.gate?.manga?.held ?? textHeld;
    // Held until its own gate has passed (rules 17).
    const pairHeld = p.gate?.pair?.held ?? { genres: true, tags: true };
    const pairLabels = p.gate?.pair ? loadPairLabels(mangaPairLabelsFile(this.deps.dbDir)) : null;
    const pairWrites = (calibreId: number, id: string): boolean =>
      !!pairLabels &&
      !(BY_ID.get(id)?.kind === 'tag' ? pairHeld.tags : pairHeld.genres) &&
      !pairRefuses(pairLabels, calibreId, id);
    const differ = textHeld.genres !== mangaHeld.genres || textHeld.tags !== mangaHeld.tags;
    const manga = differ ? this.mangaNow(p4) : null;
    const rows = this.slice(all, p.cursor, SLICE * 4).map((x) => x.book);
    if (!rows.length) return { finished: true, items: 0 };
    const now = Date.now();
    const uuids = rows.map((b) => b.uuid);
    const ph = uuids.map(() => '?').join(', ');
    const added = new Map<string, string[]>();
    for (const r of this.db
      .prepare(
        `SELECT calibre_uuid, value_json FROM applied_values
         WHERE library_id = ? AND field = 'tags' AND calibre_uuid IN (${ph})`,
      )
      .all(p4.libraryId, ...uuids) as { calibre_uuid: string; value_json: string }[]) {
      added.set(
        r.calibre_uuid,
        canonicalTags((JSON.parse(r.value_json) as { added?: string[] }).added ?? []),
      );
    }
    const busy = new Set(
      (
        this.db
          .prepare(
            `SELECT calibre_uuid FROM proposed_changes INDEXED BY proposed_changes_book
             WHERE library_id = ? AND calibre_uuid IN (${ph}) AND field = 'tags' AND stage = 5 AND state = 'queued'`,
          )
          .all(p4.libraryId, ...uuids) as { calibre_uuid: string }[]
      ).map((r) => r.calibre_uuid),
    );
    // Never one a batch item still points at (skipped in a batch that failed): deleting it broke
    // the item's reference and failed stage 5 (FOREIGN KEY, 2026-11-28; stage 2 already spares them).
    // An On new-arrivals run's change still open for the book (held by a paused field) is that
    // run's to write (the next On run writes it, arrivals/run.ts heldAnalyses): never deleted or
    // replaced here (2026-12-06: this step deleted them and proposed only removals in their place).
    const arrivalOpen = new Set(
      (
        this.db
          .prepare(
            `SELECT calibre_uuid FROM proposed_changes INDEXED BY proposed_changes_book
             WHERE library_id = ? AND calibre_uuid IN (${ph}) AND field = 'tags' AND stage = 5
               AND state = 'proposed' AND analysis_id IN (
                 SELECT 'arrivals:' || id FROM calibre_arrival_runs WHERE mode = 'on' AND state <> 'failed')`,
          )
          .all(p4.libraryId, ...uuids) as { calibre_uuid: string }[]
      ).map((r) => r.calibre_uuid),
    );
    const del = this.db.prepare(
      `DELETE FROM proposed_changes INDEXED BY proposed_changes_book
       WHERE library_id = ? AND calibre_uuid = ? AND field = 'tags' AND stage = 5 AND state IN ('proposed', 'skipped')
         AND NOT EXISTS (SELECT 1 FROM batch_items b WHERE b.change_id = proposed_changes.id)`,
    );
    const ins = this.db.prepare(
      `INSERT INTO proposed_changes (stage, library_id, calibre_id, calibre_uuid, field, old_json, new_json,
         source, evidence_json, class, review_reason, state, analysis_id, created_at, updated_at)
       VALUES (5, ?, ?, ?, 'tags', ?, ?, ?, ?, 'auto', NULL, 'proposed', ?, ?, ?)`,
    );
    let n = 0;
    this.db.transaction(() => {
      for (const b of rows) {
        n += 1;
        if (busy.has(b.uuid)) {
          c.inBatch += 1;
          continue;
        }
        if (arrivalOpen.has(b.uuid)) {
          c.arrivals = (c.arrivals ?? 0) + 1;
          continue;
        }
        const inside = in4.has(b.uuid);
        const held = manga && inManga(manga, b.uuid) ? mangaHeld : textHeld;
        const shown = new Set([
          ...b.tags,
          ...Object.keys(union.get(b.calibreId) ?? {}).map((id) => BY_ID.get(id)?.ja ?? id),
        ]);
        const pairOff = pairUnmeasured(shown);
        const u = inside
          ? Object.fromEntries(
              Object.entries(union.get(b.calibreId) ?? {}).filter(
                ([id, t]) => !pairOnly(t.sources) || (!pairOff && pairWrites(b.calibreId, id)),
              ),
            )
          : null;
        const ids = u
          ? Object.keys(u).filter((id) => {
              const k = BY_ID.get(id)?.kind;
              // A tag of "Tags you can pick" (a new book's run asked with the list): its run
              // writes it; the library's stage keeps to its own vocabulary.
              if (!k) return false;
              if (held.genres && (k === 'genre' || k === 'subject')) return false;
              if (held.tags && k === 'tag') return false;
              return true;
            })
          : null;
        // Stage 4's own automatic format only (an arrivals' run's earlier one is not taken:
        // 殊能将之 読書日記, a reading diary, would have had 小説).
        const format = inside
          ? fictionFormatShown(formats.get(b.uuid) ?? null, Object.keys(u ?? {}))
          : null;
        const ch = tagChange(
          ids,
          format,
          b.tags,
          settings.customTags,
          added.get(b.uuid) ?? [],
          undefined,
          this.textFile(p4.libraryId, b.uuid, b.tags, format) ? ['image-only'] : [],
          this.pictureFile(p4.libraryId, b.uuid, b.tags),
        );
        del.run(p4.libraryId, b.uuid);
        if (inside) {
          const k = byKind(ids ?? []);
          for (const id of ids ?? []) c.terms[id] = (c.terms[id] ?? 0) + 1;
          if (format) c.formats[format] = (c.formats[format] ?? 0) + 1;
          if (k.genres.length === 0 && k.subjects.length === 0) c.noGenre += 1;
        } else c.outside += 1;
        for (const t of ch.remove) c.removals[t] = (c.removals[t] ?? 0) + 1;
        if (!ch.add.length && !ch.remove.length) continue;
        c.books += 1;
        c.added += ch.add.length;
        c.removed += ch.remove.length;
        if (!inside) c.outsideChanged += 1;
        const sources: Record<string, unknown> = {};
        for (const id of ids ?? []) {
          const t = u![id];
          sources[id] = { from: t.sources, books: t.count, of: t.books };
        }
        ins.run(
          p4.libraryId,
          b.calibreId,
          b.uuid,
          JSON.stringify(b.tags),
          JSON.stringify(ch),
          inside ? 'stage5' : 'stage5-removals',
          JSON.stringify({
            title: b.title,
            lastModified: b.lastModified,
            ids: ids ? byKind(ids) : null,
            format,
            sources,
            series: inside ? (this.extras(p4).get(b.calibreId)?.series ?? null) : null,
            rules: STAGE5_RULES_VERSION,
          }),
          p.analysisId,
          now,
          now,
        );
      }
    })();
    p.cursor = rows[rows.length - 1].calibreId;
    p.proposed = (p.proposed ?? 0) + n;
    if (shouldStop()) return { finished: false, items: n };
    await new Promise((r) => setImmediate(r));
    return { finished: false, items: n };
  }
}
