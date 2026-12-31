/**
 * English books part F: stage 5 (genres and tags) of an English library, after English stage 4's
 * AI check is done: evidence → models → decide → gate → propose → done. Setup E on the shared
 * framework (src/ai/runner.ts) with its own stage key (calibre5en), prompt and tasks
 * (stage5en.*); the one monthly spending limit pauses it like every cleanup stage.
 *
 *   evidence  per book decided by English stage 4: Calibre's title, authors and description, part
 *             E's kept format, the categories and subjects of the records part D judged to be the
 *             book (stored answers only: nothing is fetched), the file's own subjects (its OPF,
 *             read once per file) and the front pages
 *   models    Haiku AND Luna (stage5en.primary/secondary)
 *   decide    stage5/en/decide.ts: per id both models, the format's kinds, the tag change
 *   gate      the English genre labels, build and held-out halves; the held-out half below a bar
 *             pauses that term set under lang:en (the planner's hold, stage5/hold.ts)
 *   propose   one stage-5 `tags` change per book (English labels), under this analysis; the
 *             import's tags it takes off are recorded first (en5_import_tags)
 *
 * The Japanese stage 5 (../step.ts) is unchanged and never made for an English library.
 */
import { canonicalTags } from '../tag-names';
import { createHash, randomUUID } from 'node:crypto';
import { statSync } from 'node:fs';
import path from 'node:path';
import type Database from 'better-sqlite3';
import type { AiRunner } from '../../../ai/runner';
import { runSpend } from '../../../ai/spend';
import { waitIsNote, waitNeedsUser, waitText } from '../../../ai/waits';
import { dropOtherItems } from '../../ai-decide/values';
import { resolveInside } from '../../../calibre/source-fs';
import { yoursOf } from '../../edits/yours';
import { getSettings } from '../../settings';
import { pauseField, resumeField } from '../../stage2-gate';
import { readStage2SnapshotAsync, type Stage2Book } from '../../stage2-snapshot';
import { getStage, pauseStage, resumeStage, updateStage } from '../../stages';
import type { EnStage4 } from '../../stage4/en/analysis';
import type { EnHeard } from '../../stage4/en/rules';
import type { FetchQueue } from '../../stage4/queue';
import type { Format } from '../../stage4/rules-v3';
import { readStage4ExtrasAsync } from '../../stage4/snapshot4';
import type { Stage5Answer } from '../prompt';
import { BY_ID } from '../vocab';
import { stage5Holds } from '../hold';
import { listFieldPauses } from '../../stage2-gate';
import {
  YOUR_ROLES,
  YOUR_TAGS_EVIDENCE_VERSION,
  YOUR_TAGS_STAGE,
  removedTermIds,
  withYourNames,
  askedAnew,
  withoutPaused,
  yourTagsOf,
  yourTagsSpec,
} from '../your-tags';
import {
  EN5_RULES_VERSION,
  en5BookChange,
  enOwnTerms,
  importTags,
  type EnTagChange,
} from './decide';
import { en5Evidence, enAdaptationText, keptFormat } from './evidence';
import { readFileSubjects } from './file-subjects';
import {
  enGenreLabelsFile,
  labeledEn5Books,
  scoreEn5,
  type En5GateResult,
  type EnGenreLabel,
} from './gate';
import { labelsUnreadable } from '../gate';
import { dropRefused, reviewHolds } from './holds';
import {
  STAGE5_EN_AI_STAGE,
  STAGE5_EN_EVIDENCE_VERSION,
  STAGE5_EN_PROMPT_VERSION,
  STAGE5_EN_SPEC,
  type Stage5EnEvidence,
} from './prompt';
import { readSourceText } from './sources';
import { ON_RUN_ANALYSIS } from '../../arrivals/held-books';

export const EN5_STAGE = 5;
const SLICE = 25;

export type En5Phase = 'evidence' | 'models' | 'decide' | 'gate' | 'propose' | 'done';
export type En5Step = 'done' | 'more' | 'wait';

export interface En5Counts {
  books: number;
  added: number;
  removed: number;
  imported: number;
  terms: Record<string, number>;
  formats: Record<string, number>;
  noFormat: number;
  noTerms: number;
  formatDropped: number;
  /** Labeled books whose change went to Review: a term their label doesn't allow. */
  held?: number;
}

export interface En5Progress {
  /** The proposals' analysis id (the planner reads it: stages.ts currentAnalysisId). */
  analysisId: string;
  libraryId: string;
  phase: En5Phase;
  startedAt: number;
  finishedAt: number | null;
  /** English stage 4's AI check this run followed (a newer one starts stage 5 again). */
  en4AiFinishedAt: number | null;
  cursor: number;
  items: number;
  labeledItems: number;
  askKey: string | null;
  rulesKey: string | null;
  decided: number;
  ai: Record<string, number> | null;
  cost: Record<string, unknown> | null;
  wait: string | null;
  gate: (En5GateResult & { at: number }) | null;
  /**
   * Part I: the gate of an earlier pass, kept when the stage starts over (its verdicts are the
   * field pauses, which stand until the next gate): an arrivals run proposes only once a gate
   * has decided them.
   */
  lastGate?: { at: number } | null;
  counts: En5Counts | null;
  error: string | null;
}

/** One book's decision (en5_books.result_json). */
export interface En5Result {
  ids: string[];
  format: Format | null;
  asked: boolean;
  oneModel: number;
  formatDropped: string[];
  rules: number;
}

/** English books part I: an arrivals run's stage 5 of its own books (in the run's progress). */
export interface En5ArrivalView {
  runId: string;
  phase: 'evidence' | 'models' | 'decide' | 'propose' | 'done';
  at: number;
  items: number;
  keys: string[];
  asked: boolean;
  pending?: number;
  decided: number;
  cost: number;
  wait: string | null;
  needsUser?: boolean;
  counts: En5Counts | null;
}

export function emptyEn5ArrivalView(runId: string): En5ArrivalView {
  return {
    runId,
    phase: 'evidence',
    at: 0,
    items: 0,
    keys: [],
    asked: false,
    decided: 0,
    cost: 0,
    wait: null,
    counts: null,
  };
}

export interface En5Deps {
  db: Database.Database;
  /** The reader's database (the library's folder). */
  libraryId: string;
  runner: AiRunner;
  en4: EnStage4;
  /** English stage 4's AI check: when it finished (null: not done). */
  en4AiDone: () => number | null;
  queue: Pick<FetchQueue, 'readAnswerAsync'>;
  /** The Calibre library's folder on disk (null: no file subjects are read). */
  libraryDir: () => string | null;
  snapshotFile: () => string;
  /** Part B's English labels file (english/books.json); the genre labels sit beside it. */
  labelsFile: () => string | null;
  log?: (m: string) => void;
}

const sha = (v: unknown) => createHash('sha1').update(JSON.stringify(v)).digest('hex');

export function en5AskKey(db: Database.Database): string {
  const s = getSettings(db);
  return sha([
    STAGE5_EN_PROMPT_VERSION,
    STAGE5_EN_EVIDENCE_VERSION,
    s.models[STAGE5_EN_SPEC.tasks.primary],
    s.models[STAGE5_EN_SPEC.tasks.secondary],
    s.ai.labeledOnly,
  ]);
}

export function en5RulesKey(): string {
  return sha([EN5_RULES_VERSION]);
}

function emptyCounts(): En5Counts {
  return {
    books: 0,
    added: 0,
    removed: 0,
    imported: 0,
    terms: {},
    formats: {},
    noFormat: 0,
    noTerms: 0,
    formatDropped: 0,
  };
}

export class En5 {
  private labeled: Set<string> | null = null;
  /** The labeled books and their labels, read once per propose pass. */
  private labels: Map<string, EnGenreLabel> | null = null;
  private snap: {
    file: string;
    mtime: number;
    books: Map<string, { book: Stage2Book; comments: string | null }>;
  } | null = null;

  constructor(private readonly deps: En5Deps) {
    deps.runner.register(STAGE5_EN_SPEC);
  }

  private get db(): Database.Database {
    return this.deps.db;
  }

  private itemKey(uuid: string): string {
    return `${this.deps.libraryId}:${uuid}`;
  }

  progress(): En5Progress | null {
    const p = getStage(this.db, this.deps.libraryId, EN5_STAGE).progress as Partial<En5Progress>;
    return p && p.libraryId === this.deps.libraryId && p.phase && p.analysisId
      ? (p as En5Progress)
      : null;
  }

  private save(p: En5Progress, state?: string): void {
    updateStage(this.db, this.deps.libraryId, EN5_STAGE, {
      progress: p as unknown as Record<string, unknown>,
      ...(state ? { state } : {}),
    });
  }

  /** Whether English stage 4's AI check is done (stage 5 starts after it). */
  stage4Ready(): boolean {
    return this.deps.en4AiDone() !== null;
  }

  /** Whether the stage has work: stage 4 is done and stage 5 isn't, or its keys changed. */
  needsWork(): boolean {
    const done4 = this.deps.en4AiDone();
    if (done4 === null) return false;
    const p = this.progress();
    if (!p || p.phase !== 'done' || (p.en4AiFinishedAt ?? 0) < done4) return true;
    return p.askKey !== en5AskKey(this.db) || p.rulesKey !== en5RulesKey();
  }

  /** Starts over (answers kept: nothing is asked twice). */
  restart(): void {
    this.save(this.fresh(this.deps.en4AiDone()), 'running');
  }

  private fresh(done4: number | null): En5Progress {
    const prev = this.progress();
    const last = prev?.gate ?? prev?.lastGate ?? null;
    return {
      lastGate: last ? { at: last.at } : null,
      analysisId: `en5:${this.deps.libraryId}:${randomUUID()}`,
      libraryId: this.deps.libraryId,
      phase: 'evidence',
      startedAt: Date.now(),
      finishedAt: null,
      en4AiFinishedAt: done4,
      cursor: 0,
      items: 0,
      labeledItems: 0,
      askKey: null,
      rulesKey: null,
      decided: 0,
      ai: null,
      cost: null,
      wait: null,
      gate: null,
      counts: null,
      error: null,
    };
  }

  /**
   * Part I: whether the stage's gate has decided the term sets' pauses at least once (this pass
   * or an earlier one): before that an arrivals run's tags are not proposed.
   */
  gateKnown(): boolean {
    const p = this.progress();
    return !!(p?.gate ?? p?.lastGate);
  }

  /** The genre labels' file. */
  genreLabelsFile(): string | null {
    return enGenreLabelsFile(this.deps.labelsFile());
  }

  /**
   * The books decided by English stage 4 after `after` (calibre_id order), those an arrivals run
   * hasn't finished with left out (part I: their run decides and proposes them).
   */
  private books(after: number, limit: number): { uuid: string; id: number; ai: string | null }[] {
    return this.db
      .prepare(
        `SELECT calibre_uuid AS uuid, calibre_id AS id, ai_json AS ai FROM en4_books
         WHERE library_id = ? AND state = 'decided' AND calibre_id > ?
           AND calibre_uuid NOT IN (SELECT value FROM json_each(?))
         ORDER BY calibre_id LIMIT ?`,
      )
      .all(this.deps.libraryId, after, this.deps.en4.heldJson?.() ?? '[]', limit) as {
      uuid: string;
      id: number;
      ai: string | null;
    }[];
  }

  async loadSnapshot(): Promise<void> {
    const file = this.deps.snapshotFile();
    let mtime = 0;
    try {
      mtime = statSync(file).mtimeMs;
    } catch {
      mtime = 0;
    }
    if (this.snap && this.snap.file === file && this.snap.mtime === mtime) return;
    const snap = await readStage2SnapshotAsync(file);
    const extras = await readStage4ExtrasAsync(file);
    const books = new Map<string, { book: Stage2Book; comments: string | null }>();
    for (const b of snap.books.values())
      books.set(b.uuid, { book: b, comments: extras.get(b.calibreId)?.comments ?? null });
    this.snap = { file, mtime, books };
  }

  async step(shouldStop: () => boolean): Promise<En5Step> {
    const done4 = this.deps.en4AiDone();
    if (done4 === null) return 'done';
    let p = this.progress();
    if (!p || (p.en4AiFinishedAt ?? 0) < done4) {
      p = this.fresh(done4);
      this.save(p, 'running');
      this.deps.log?.('English stage 5 starts');
    } else if (p.phase === 'done') {
      if (p.askKey !== en5AskKey(this.db)) {
        p.askKey = null;
        p.finishedAt = null;
        this.next(p, 'models');
      } else if (p.rulesKey !== en5RulesKey()) {
        p.finishedAt = null;
        this.next(p, 'decide');
      } else return 'done';
    }
    try {
      await this.deps.en4.readBooks();
      await this.loadSnapshot();
      switch (p.phase) {
        case 'evidence':
          if (await this.evidenceStep(p, shouldStop)) this.next(p, 'models');
          else this.save(p);
          return 'more';
        case 'models': {
          const r = await this.modelsStep(p, shouldStop);
          if (r === 'done') {
            this.next(p, 'decide');
            return 'more';
          }
          this.save(p);
          return r;
        }
        case 'decide':
          if (await this.decideStep(p, shouldStop)) this.next(p, 'gate');
          else this.save(p);
          return 'more';
        case 'gate':
          this.gateStep(p);
          this.next(p, 'propose');
          return 'more';
        case 'propose':
          if (await this.proposeStep(p, shouldStop)) {
            p.finishedAt = Date.now();
            this.next(p, 'done');
            this.save(p, 'done');
            this.deps.log?.(
              `English stage 5 is done (${p.counts?.books ?? 0} books to change, ${p.counts?.imported ?? 0} import tags off)`,
            );
            return 'done';
          }
          this.save(p);
          return 'more';
        default:
          return 'done';
      }
    } catch (err) {
      p.error = err instanceof Error ? err.message : String(err);
      this.save(p);
      throw err;
    }
  }

  private next(p: En5Progress, phase: En5Phase): void {
    p.phase = phase;
    p.cursor = 0;
    if (phase === 'decide') p.decided = 0;
    if (phase === 'propose') p.counts = emptyCounts();
    this.save(p);
  }

  private labeledSet(): Set<string> {
    if (!this.labeled)
      this.labeled = new Set(
        labeledEn5Books(this.db, this.deps.libraryId, this.genreLabelsFile()).keys(),
      );
    return this.labeled;
  }

  /** A step's stored answer for a book (null when not answered). */
  private answerBody(uuid: string): (step: string) => Promise<string | null> {
    const rows = this.db
      .prepare(
        `SELECT r.step, r.request_id AS id FROM en4_requests r JOIN fetch_requests f ON f.id = r.request_id
         WHERE r.library_id = ? AND r.calibre_uuid = ? AND f.state = 'done'`,
      )
      .all(this.deps.libraryId, uuid) as { step: string; id: number }[];
    const byStep = new Map(rows.map((r) => [r.step, r.id]));
    return async (step) => {
      const id = byStep.get(step);
      if (id === undefined) return null;
      return (await this.deps.queue.readAnswerAsync(id))?.toString('utf8') ?? null;
    };
  }

  /** The file's own subjects (read once per file: its size and mtime). */
  private async fileSubjects(uuid: string, calibreId: number, book: Stage2Book): Promise<string[]> {
    const dir = this.deps.libraryDir();
    const kept = this.db
      .prepare(
        `SELECT file_sig, file_subjects_json FROM en5_books WHERE library_id = ? AND calibre_uuid = ?`,
      )
      .get(this.deps.libraryId, uuid) as
      | { file_sig: string | null; file_subjects_json: string | null }
      | undefined;
    if (!dir || !book.filePath)
      return kept?.file_subjects_json ? (JSON.parse(kept.file_subjects_json) as string[]) : [];
    let file: string;
    let sig: string;
    try {
      file = resolveInside(dir, book.filePath);
      const st = statSync(file);
      sig = `${book.filePath}|${st.size}|${Math.round(st.mtimeMs)}`;
    } catch {
      return kept?.file_subjects_json ? (JSON.parse(kept.file_subjects_json) as string[]) : [];
    }
    if (kept && kept.file_sig === sig && kept.file_subjects_json)
      return JSON.parse(kept.file_subjects_json) as string[];
    let subjects: string[] = [];
    try {
      subjects = await readFileSubjects(file);
    } catch {
      subjects = [];
    }
    this.db
      .prepare(
        `INSERT INTO en5_books (library_id, calibre_uuid, calibre_id, file_sig, file_subjects_json, updated_at)
         VALUES (?, ?, ?, ?, ?, ?)
         ON CONFLICT(library_id, calibre_uuid) DO UPDATE SET calibre_id = excluded.calibre_id,
           file_sig = excluded.file_sig, file_subjects_json = excluded.file_subjects_json,
           updated_at = excluded.updated_at`,
      )
      .run(this.deps.libraryId, uuid, calibreId, sig, JSON.stringify(subjects), Date.now());
    return subjects;
  }

  /** The evidence of one book (null when it isn't in the snapshot or not decided). */
  async evidenceOf(
    uuid: string,
    calibreId: number,
    aiJson: string | null,
  ): Promise<{ evidence: Stage5EnEvidence; fileSubjects: string[] } | null> {
    const c = this.deps.en4.aiContext(uuid);
    const s = this.snap?.books.get(uuid);
    if (!c || !s) return null;
    const heard: EnHeard[] = c.heard;
    const sources = await readSourceText(heard, this.answerBody(uuid));
    const fileSubjects = await this.fileSubjects(uuid, calibreId, s.book);
    return {
      evidence: en5Evidence({
        title: s.book.title,
        authors: s.book.authors,
        comments: s.comments,
        format: keptFormat(aiJson),
        heard,
        sources,
        fileSubjects,
        pages: c.inputs.facts.pages,
      }),
      fileSubjects,
    };
  }

  private async evidenceStep(p: En5Progress, shouldStop: () => boolean): Promise<boolean> {
    if (p.cursor === 0) this.labeled = null;
    const labeled = this.labeledSet();
    for (let round = 0; round < 4 && !shouldStop(); round++) {
      const rows = this.books(p.cursor, SLICE);
      if (!rows.length) {
        const keep = new Set(
          (
            this.db
              .prepare(
                `SELECT calibre_uuid FROM en4_books WHERE library_id = ? AND state = 'decided'`,
              )
              .all(this.deps.libraryId) as { calibre_uuid: string }[]
          ).map((r) => this.itemKey(r.calibre_uuid)),
        );
        dropOtherItems(this.db, STAGE5_EN_AI_STAGE, keep, `${this.deps.libraryId}:`);
        return true;
      }
      const items = [];
      for (const r of rows) {
        const e = await this.evidenceOf(r.uuid, r.id, r.ai);
        if (!e) continue;
        items.push({
          key: this.itemKey(r.uuid),
          evidence: e.evidence,
          labeled: labeled.has(r.uuid),
        });
      }
      this.deps.runner.putItems(STAGE5_EN_SPEC, items, STAGE5_EN_EVIDENCE_VERSION);
      p.items += items.length;
      p.labeledItems += items.filter((i) => i.labeled).length;
      p.cursor = rows[rows.length - 1].id;
      await new Promise((res) => setImmediate(res));
    }
    return false;
  }

  private async modelsStep(p: En5Progress, shouldStop: () => boolean): Promise<En5Step> {
    const runner = this.deps.runner;
    const s = getSettings(this.db);
    const key = en5AskKey(this.db);
    if (p.askKey !== key) {
      // Part I: an arrivals run asks about its own books.
      const held = this.deps.en4.heldBooks?.() ?? new Set<string>();
      const keys = (
        this.db
          .prepare(
            `SELECT item_key FROM ai_items WHERE stage = ? ${s.ai.labeledOnly ? 'AND labeled = 1' : ''}
               AND item_key >= ? AND item_key < ? ORDER BY labeled DESC, item_key`,
          )
          .all(STAGE5_EN_AI_STAGE, `${this.deps.libraryId}:`, `${this.deps.libraryId}:￿`) as {
          item_key: string;
        }[]
      )
        .map((r) => r.item_key)
        .filter((k) => !held.has(k.slice(this.deps.libraryId.length + 1)));
      for (let at = 0; at < keys.length; at += 500) {
        const chunk = keys.slice(at, at + 500);
        runner.enqueue(STAGE5_EN_SPEC, 'primary', chunk, p.analysisId);
        runner.enqueue(STAGE5_EN_SPEC, 'secondary', chunk, p.analysisId);
        await new Promise((r) => setImmediate(r));
      }
      p.askKey = key;
    }
    const r = await runner.step(STAGE5_EN_SPEC, p.analysisId, shouldStop);
    p.ai = runner.counts(STAGE5_EN_AI_STAGE, p.analysisId) as unknown as Record<string, number>;
    p.cost = runSpend(this.db, STAGE5_EN_AI_STAGE, p.analysisId) as unknown as Record<
      string,
      unknown
    >;
    if (r.wait) {
      p.wait = waitText(r.wait);
      const st = getStage(this.db, this.deps.libraryId, EN5_STAGE);
      if (waitNeedsUser(r.wait) && (st.pauseReason !== 'ai' || st.pauseDetail !== p.wait)) {
        pauseStage(this.db, this.deps.libraryId, EN5_STAGE, 'ai', p.wait);
        this.deps.log?.(`English stage 5: ${p.wait}`);
      }
      if (r.pending === 0 && !waitNeedsUser(r.wait)) return 'done';
      return waitIsNote(r.wait) && (r.sent > 0 || r.answered > 0) ? 'more' : 'wait';
    }
    p.wait = null;
    const st = getStage(this.db, this.deps.libraryId, EN5_STAGE);
    if (st.pauseReason === 'ai') resumeStage(this.db, this.deps.libraryId, EN5_STAGE);
    if (r.pending === 0) return 'done';
    return r.sent > 0 || r.answered > 0 ? 'more' : 'wait';
  }

  /** Both models' answers of a book (null where one isn't answered). */
  answersOf(uuid: string): { primary: Stage5Answer | null; secondary: Stage5Answer | null } {
    const key = this.itemKey(uuid);
    const a = this.deps.runner.answerOf(STAGE5_EN_SPEC, 'primary', key);
    const b = this.deps.runner.answerOf(STAGE5_EN_SPEC, 'secondary', key);
    return {
      primary: a?.state === 'answered' ? (a.answer as Stage5Answer) : null,
      secondary: b?.state === 'answered' ? (b.answer as Stage5Answer) : null,
    };
  }

  private async decideStep(p: En5Progress, shouldStop: () => boolean): Promise<boolean> {
    const runner = this.deps.runner;
    const rows = this.books(p.cursor, SLICE * 4);
    if (!rows.length) {
      p.rulesKey = en5RulesKey();
      return true;
    }
    const save = this.db.prepare(
      `INSERT INTO en5_books (library_id, calibre_uuid, calibre_id, result_json, updated_at)
       VALUES (?, ?, ?, ?, ?)
       ON CONFLICT(library_id, calibre_uuid) DO UPDATE SET calibre_id = excluded.calibre_id,
         result_json = excluded.result_json, updated_at = excluded.updated_at`,
    );
    const now = Date.now();
    for (const r of rows) {
      if (shouldStop()) return false;
      const ev = runner.evidenceOf(STAGE5_EN_SPEC, this.itemKey(r.uuid));
      if (ev) {
        const { primary, secondary } = this.answersOf(r.uuid);
        const format = keptFormat(r.ai);
        const o = enOwnTerms(primary, secondary, format, enAdaptationText(ev.evidence));
        const res: En5Result = {
          ids: o.ids,
          format,
          asked: o.asked,
          oneModel: o.oneModel,
          formatDropped: o.formatDropped,
          rules: EN5_RULES_VERSION,
        };
        save.run(this.deps.libraryId, r.uuid, r.id, JSON.stringify(res), now);
      }
      p.cursor = r.id;
      p.decided++;
    }
    await new Promise((res) => setImmediate(res));
    return false;
  }

  /** A book's decision (null when not decided). */
  resultOf(uuid: string): En5Result | null {
    const r = this.db
      .prepare(`SELECT result_json FROM en5_books WHERE library_id = ? AND calibre_uuid = ?`)
      .get(this.deps.libraryId, uuid) as { result_json: string | null } | undefined;
    return r?.result_json ? (JSON.parse(r.result_json) as En5Result) : null;
  }

  private gateStep(p: En5Progress): void {
    const labeled = labeledEn5Books(this.db, this.deps.libraryId, this.genreLabelsFile());
    const bars = getSettings(this.db).gate.stage5En;
    const g = scoreEn5(
      labeled,
      (uuid) => {
        const r = this.resultOf(uuid);
        return r ? new Set(r.ids) : null;
      },
      bars,
      getSettings(this.db).gate.minBooks,
    );
    // The usual file nobody made is no fault: the rules' own scores judge (EN5_RULES_SCORES).
    const unreadable = labelsUnreadable(
      this.genreLabelsFile(),
      getSettings(this.db).gate.labeledBooksFile !== '',
    );
    for (const set of ['genres', 'tags'] as const) {
      if (unreadable) pauseField(this.db, this.deps.libraryId, EN5_STAGE, set, 'no_labels', null);
      else if (g.held_fields[set])
        pauseField(
          this.db,
          this.deps.libraryId,
          EN5_STAGE,
          set,
          'gate',
          g.below.filter((b) => b.startsWith(set)).join('; '),
        );
      else resumeField(this.db, this.deps.libraryId, EN5_STAGE, set);
    }
    p.gate = { ...g, at: Date.now() };
    p.cost = runSpend(this.db, STAGE5_EN_AI_STAGE, p.analysisId) as unknown as Record<
      string,
      unknown
    >;
  }

  /**
   * The import's tags of a book that may come off: only a book the cleanup imported (its tags
   * are calibredb add's, from the file's subjects), whose tags field is not yours and that no
   * cleanup stage has written.
   */
  private importable(uuid: string, tags: readonly string[], fileSubjects: readonly string[]) {
    const imported = this.db
      .prepare(
        `SELECT 1 FROM calibre_arrival_files INDEXED BY calibre_arrival_files_book
         WHERE calibre_uuid = ? AND outcome IN ('added', 'better') LIMIT 1`,
      )
      .get(uuid);
    if (!imported) return [];
    if (yoursOf(this.db, this.deps.libraryId, uuid).some((y) => y.field === 'tags')) return [];
    const written = this.db
      .prepare(
        `SELECT 1 FROM applied_values WHERE library_id = ? AND calibre_uuid = ? AND field = 'tags' LIMIT 1`,
      )
      .get(this.deps.libraryId, uuid);
    if (written) return [];
    return importTags(tags, fileSubjects, getSettings(this.db).customTags);
  }

  /** The change of one book (also the stop-1 tool's). */
  changeOf(
    uuid: string,
  ): { change: EnTagChange; book: Stage2Book; result: En5Result; addedBefore: string[] } | null {
    const s = this.snap?.books.get(uuid);
    const stored = this.resultOf(uuid);
    if (!s || !stored) return null;
    // A term taken off "Tags you can pick" is written to no book (2026-12-28: the list is every
    // library's). The question is not changed for it: the answer is simply not used.
    const tagList = getSettings(this.db).tagList;
    const off = removedTermIds(tagList);
    // A tag whose meaning the user changed is asked in the other question (your-tags.ts).
    for (const id of askedAnew(
      this.deps.runner,
      yourTagsSpec(tagList, 'en'),
      YOUR_ROLES,
      this.itemKey(uuid),
    ))
      off.add(id);
    // A term a review turned down for this book (holds.ts).
    const refused = reviewHolds(this.db, this.deps.libraryId, uuid).no;
    for (const id of refused) off.add(id);
    const result =
      off.size && stored.ids.some((id) => off.has(id))
        ? { ...stored, ids: stored.ids.filter((id) => !off.has(id)) }
        : stored;
    const subjects = this.db
      .prepare(`SELECT file_subjects_json FROM en5_books WHERE library_id = ? AND calibre_uuid = ?`)
      .get(this.deps.libraryId, uuid) as { file_subjects_json: string | null } | undefined;
    const fileSubjects = subjects?.file_subjects_json
      ? (JSON.parse(subjects.file_subjects_json) as string[])
      : [];
    const added = this.db
      .prepare(
        `SELECT value_json FROM applied_values WHERE library_id = ? AND calibre_uuid = ? AND field = 'tags'`,
      )
      .all(this.deps.libraryId, uuid) as { value_json: string }[];
    const addedBefore = added.flatMap((r) =>
      canonicalTags((JSON.parse(r.value_json) as { added?: string[] }).added ?? []),
    );
    const change = en5BookChange(
      result,
      s.book.tags,
      getSettings(this.db).customTags,
      addedBefore,
      this.importable(uuid, s.book.tags, fileSubjects),
      refused,
    );
    return { change, book: s.book, result, addedBefore };
  }

  private async proposeStep(p: En5Progress, shouldStop: () => boolean): Promise<boolean> {
    const rows = this.books(p.cursor, SLICE * 4);
    const c = (p.counts ??= emptyCounts());
    const lib = this.deps.libraryId;
    if (!rows.length) {
      // The changes this step leaves to an arrivals run (openArrival below).
      dropRefused(this.db, lib);
      return true;
    }
    const busy = this.db.prepare(
      `SELECT 1 FROM proposed_changes INDEXED BY proposed_changes_book
       WHERE library_id = ? AND calibre_uuid = ? AND field = 'tags' AND stage = 5 AND state = 'queued' LIMIT 1`,
    );
    const del = this.db.prepare(
      `DELETE FROM proposed_changes INDEXED BY proposed_changes_book
       WHERE library_id = ? AND calibre_uuid = ? AND field = 'tags' AND stage = 5 AND state IN ('proposed', 'skipped')
         AND analysis_id NOT LIKE 'arrivals:%'
         AND NOT EXISTS (SELECT 1 FROM batch_items b WHERE b.change_id = proposed_changes.id)`,
    );
    // Part I: a book whose tags an arrivals run's change still holds open (a paused term set) is
    // its run's: written by a later On run once the terms resume, never proposed twice.
    const openArrival = this.db.prepare(
      `SELECT 1 FROM proposed_changes INDEXED BY proposed_changes_book
       WHERE library_id = ? AND calibre_uuid = ? AND field = 'tags' AND stage = 5 AND state = 'proposed'
         AND analysis_id LIKE 'arrivals:%' AND ${ON_RUN_ANALYSIS} LIMIT 1`,
    );
    const record = this.db.prepare(
      `INSERT OR IGNORE INTO en5_import_tags (library_id, calibre_uuid, tag, subjects_json, recorded_at)
       VALUES (?, ?, ?, ?, ?)`,
    );
    const ins = this.db.prepare(
      `INSERT INTO proposed_changes (stage, library_id, calibre_id, calibre_uuid, field, old_json, new_json,
         source, evidence_json, class, review_reason, state, analysis_id, created_at, updated_at)
       VALUES (5, ?, ?, ?, 'tags', ?, ?, 'stage5', ?, ?, ?, 'proposed', ?, ?, ?)`,
    );
    const subjectsOf = this.db.prepare(
      `SELECT file_subjects_json FROM en5_books WHERE library_id = ? AND calibre_uuid = ?`,
    );
    const now = Date.now();
    const work: { uuid: string; ch: NonNullable<ReturnType<En5['changeOf']>> }[] = [];
    for (const r of rows) {
      const ch = this.changeOf(r.uuid);
      if (ch) work.push({ uuid: r.uuid, ch });
    }
    this.db.transaction(() => {
      for (const { uuid, ch } of work) {
        if (busy.get(lib, uuid) || openArrival.get(lib, uuid)) continue;
        del.run(lib, uuid);
        const { change, book, result } = ch;
        for (const id of result.ids) c.terms[id] = (c.terms[id] ?? 0) + 1;
        if (result.format) c.formats[result.format] = (c.formats[result.format] ?? 0) + 1;
        else c.noFormat += 1;
        if (result.ids.length === 0) c.noTerms += 1;
        c.formatDropped += result.formatDropped.length;
        if (!change.add.length && !change.remove.length) continue;
        // The import's tags are recorded before the change that takes them off is proposed.
        const subjects =
          (subjectsOf.get(lib, uuid) as { file_subjects_json: string | null } | undefined)
            ?.file_subjects_json ?? '[]';
        for (const t of change.imported) record.run(lib, uuid, t, subjects, now);
        c.books += 1;
        c.added += change.add.length;
        c.removed += change.remove.length;
        c.imported += change.imported.length;
        const kinds: Record<string, string[]> = {};
        for (const id of result.ids) {
          const k = BY_ID.get(id)?.kind ?? 'other';
          (kinds[k] ??= []).push(id);
        }
        // A term of this book already waits in Review (holds.ts): the change stays there with it.
        const waiting = reviewHolds(this.db, lib, uuid).held;
        const held = result.ids.filter((x) => waiting.has(x));
        if (held.length) c.held = (c.held ?? 0) + 1;
        ins.run(
          lib,
          book.calibreId,
          uuid,
          JSON.stringify(book.tags),
          JSON.stringify(change),
          JSON.stringify({
            title: book.title,
            lastModified: book.lastModified,
            ids: kinds,
            format: result.format,
            imported: change.imported,
            rules: EN5_RULES_VERSION,
            ...(held.length ? { held } : {}),
          }),
          held.length ? 'review' : 'auto',
          held.length
            ? `Waits for your answer: ${held.map((x) => BY_ID.get(x)?.en ?? x).join(', ')}`
            : null,
          p.analysisId,
          now,
          now,
        );
      }
    })();
    p.cursor = rows[rows.length - 1].id;
    if (shouldStop()) return false;
    await new Promise((r) => setImmediate(r));
    return false;
  }

  // ------------------------------------------------------------ an arrivals run's books

  /**
   * English books part I: stage 5 of an arrivals run's own books, after the run's stage-4 AI
   * check: evidence → models → decide → propose, the library's setup E, prompt, rules and
   * labels (no gate here: the library's gate pauses term sets under lang:en, and the run's
   * write holds what they add, as the planner does for every stage-5 change). One `tags` change
   * per book under the run's analysis; the import's tags it takes off recorded first. Proposed
   * again on each call: the run's own open change of a book and the library's (en5:…) not in a
   * batch are replaced.
   */
  async arrivalStep(
    view: En5ArrivalView,
    uuids: readonly string[],
    analysisId: string,
    shouldStop: () => boolean,
  ): Promise<En5Step> {
    await this.deps.en4.readBooks();
    await this.loadSnapshot();
    const lib = this.deps.libraryId;
    const rowOf = this.db.prepare(
      `SELECT calibre_id AS id, ai_json AS ai FROM en4_books
       WHERE library_id = ? AND calibre_uuid = ? AND state = 'decided'`,
    );
    const slice = uuids.slice(view.at, view.at + SLICE);
    if (view.phase === 'evidence') {
      const labeled = this.labeledSet();
      const labeledOnly = getSettings(this.db).ai.labeledOnly;
      const items = [];
      for (const uuid of slice) {
        const r = rowOf.get(lib, uuid) as { id: number; ai: string | null } | undefined;
        const e = r ? await this.evidenceOf(uuid, r.id, r.ai) : null;
        if (!e) continue;
        items.push({ key: this.itemKey(uuid), evidence: e.evidence, labeled: labeled.has(uuid) });
      }
      if (items.length) {
        this.deps.runner.putItems(STAGE5_EN_SPEC, items, STAGE5_EN_EVIDENCE_VERSION);
        const yours = yourTagsSpec(getSettings(this.db).tagList, 'en');
        if (yours) this.deps.runner.putItems(yours, items, YOUR_TAGS_EVIDENCE_VERSION);
      }
      view.items += items.length;
      view.keys.push(...items.filter((i) => !labeledOnly || i.labeled).map((i) => i.key));
      view.at += SLICE;
      if (view.at >= uuids.length) {
        view.phase = 'models';
        view.at = 0;
      }
      return 'more';
    }
    if (view.phase === 'models') {
      const runner = this.deps.runner;
      // The user's tags with an English name, in a question of their own (../your-tags.ts).
      const yours = yourTagsSpec(getSettings(this.db).tagList, 'en');
      if (!view.asked) {
        for (let at = 0; at < view.keys.length; at += 500) {
          const chunk = view.keys.slice(at, at + 500);
          runner.enqueue(STAGE5_EN_SPEC, 'primary', chunk, view.runId);
          runner.enqueue(STAGE5_EN_SPEC, 'secondary', chunk, view.runId);
          if (yours) {
            runner.enqueue(yours, YOUR_ROLES[0], chunk, view.runId);
            runner.enqueue(yours, YOUR_ROLES[1], chunk, view.runId);
          }
        }
        view.asked = true;
      }
      if (!view.keys.length) {
        view.phase = 'decide';
        return 'more';
      }
      const r0 = await runner.step(STAGE5_EN_SPEC, view.runId, shouldStop);
      const r1 = yours ? await runner.step(yours, view.runId, shouldStop) : null;
      const r = r1
        ? {
            wait: r0.wait ?? r1.wait,
            pending: r0.pending + r1.pending,
            sent: r0.sent + r1.sent,
            answered: r0.answered + r1.answered,
          }
        : r0;
      view.pending =
        runner.pending(STAGE5_EN_AI_STAGE, view.runId) +
        (yours ? runner.pending(YOUR_TAGS_STAGE.en, view.runId) : 0);
      view.cost =
        ((runSpend(this.db, STAGE5_EN_AI_STAGE, view.runId) as { costUsd?: number }).costUsd ?? 0) +
        ((runSpend(this.db, YOUR_TAGS_STAGE.en, view.runId) as { costUsd?: number }).costUsd ?? 0);
      if (r.wait) {
        view.wait = waitText(r.wait);
        view.needsUser = waitNeedsUser(r.wait);
        if (r.pending === 0 && !view.needsUser) {
          view.phase = 'decide';
          return 'more';
        }
        return waitIsNote(r.wait) && (r.sent > 0 || r.answered > 0) ? 'more' : 'wait';
      }
      view.wait = null;
      view.needsUser = false;
      if (r.pending === 0) {
        view.phase = 'decide';
        return 'more';
      }
      return r.sent > 0 || r.answered > 0 ? 'more' : 'wait';
    }
    if (view.phase === 'decide') {
      const runner = this.deps.runner;
      const save = this.db.prepare(
        `INSERT INTO en5_books (library_id, calibre_uuid, calibre_id, result_json, updated_at)
         VALUES (?, ?, ?, ?, ?)
         ON CONFLICT(library_id, calibre_uuid) DO UPDATE SET calibre_id = excluded.calibre_id,
           result_json = excluded.result_json, updated_at = excluded.updated_at`,
      );
      const now = Date.now();
      for (const uuid of slice) {
        if (shouldStop()) return 'more';
        const row = rowOf.get(lib, uuid) as { id: number; ai: string | null } | undefined;
        const ev = runner.evidenceOf(STAGE5_EN_SPEC, this.itemKey(uuid));
        if (row && ev) {
          const { primary, secondary } = this.answersOf(uuid);
          const format = keptFormat(row.ai);
          const o = enOwnTerms(primary, secondary, format, enAdaptationText(ev.evidence));
          const res: En5Result = {
            ids: o.ids,
            format,
            asked: o.asked,
            oneModel: o.oneModel,
            formatDropped: o.formatDropped,
            rules: EN5_RULES_VERSION,
          };
          save.run(lib, uuid, row.id, JSON.stringify(res), now);
          view.decided++;
        }
        view.at++;
      }
      if (view.at >= uuids.length) {
        view.phase = 'propose';
        view.at = 0;
        view.counts = emptyCounts();
      }
      return 'more';
    }
    if (view.phase === 'propose') {
      if (view.at === 0) {
        this.labels = null;
        this.db
          .prepare(
            `DELETE FROM proposed_changes WHERE stage = 5 AND library_id = ? AND analysis_id = ?
               AND state IN ('proposed', 'skipped') AND decided_by IS NULL
               AND id NOT IN (SELECT change_id FROM batch_items)`,
          )
          .run(lib, analysisId);
      }
      const c = (view.counts ??= emptyCounts());
      const busy = this.db.prepare(
        `SELECT 1 FROM proposed_changes INDEXED BY proposed_changes_book
         WHERE library_id = ? AND calibre_uuid = ? AND field = 'tags' AND stage = 5 AND state = 'queued' LIMIT 1`,
      );
      const del = this.db.prepare(
        `DELETE FROM proposed_changes INDEXED BY proposed_changes_book
         WHERE library_id = ? AND calibre_uuid = ? AND field = 'tags' AND stage = 5 AND state IN ('proposed', 'skipped')
           AND decided_by IS NULL AND (analysis_id = ? OR analysis_id LIKE 'en5:%')
           AND NOT EXISTS (SELECT 1 FROM batch_items b WHERE b.change_id = proposed_changes.id)`,
      );
      const record = this.db.prepare(
        `INSERT OR IGNORE INTO en5_import_tags (library_id, calibre_uuid, tag, subjects_json, recorded_at)
         VALUES (?, ?, ?, ?, ?)`,
      );
      const ins = this.db.prepare(
        `INSERT INTO proposed_changes (stage, library_id, calibre_id, calibre_uuid, field, old_json, new_json,
           source, evidence_json, class, review_reason, state, analysis_id, created_at, updated_at)
         VALUES (5, ?, ?, ?, 'tags', ?, ?, 'stage5', ?, ?, ?, 'proposed', ?, ?, ?)`,
      );
      const subjectsOf = this.db.prepare(
        `SELECT file_subjects_json FROM en5_books WHERE library_id = ? AND calibre_uuid = ?`,
      );
      const now = Date.now();
      const work: { uuid: string; ch: NonNullable<ReturnType<En5['changeOf']>> }[] = [];
      const tagList = getSettings(this.db).tagList;
      const yours = yourTagsSpec(tagList, 'en');
      const holds = stage5Holds(this.db, lib, listFieldPauses(this.db, lib, 5), tagList);
      for (const uuid of slice) {
        const ch = this.changeOf(uuid);
        if (!ch) continue;
        // The user's tags both models gave, under their English names.
        const mine = yourTagsOf(this.deps.runner, yours, YOUR_ROLES, this.itemKey(uuid));
        const names = (yours?.asked ?? []).filter((t) => mine.has(t.id)).map((t) => t.name);
        const change = withYourNames(ch.change, names, ch.book.tags, ch.addedBefore);
        // A change the planner would hold for a paused set of the stage's own terms (English
        // story tags, 81.8 % right): the book gets everything else instead of nothing.
        work.push({ uuid, ch: { ...ch, change: withoutPaused(change, (c) => holds(uuid, c)) } });
      }
      this.db.transaction(() => {
        for (const { uuid, ch } of work) {
          if (busy.get(lib, uuid)) continue;
          del.run(lib, uuid, analysisId);
          const { change, book, result } = ch;
          for (const id of result.ids) c.terms[id] = (c.terms[id] ?? 0) + 1;
          if (result.format) c.formats[result.format] = (c.formats[result.format] ?? 0) + 1;
          else c.noFormat += 1;
          if (result.ids.length === 0) c.noTerms += 1;
          c.formatDropped += result.formatDropped.length;
          if (!change.add.length && !change.remove.length) continue;
          const subjects =
            (subjectsOf.get(lib, uuid) as { file_subjects_json: string | null } | undefined)
              ?.file_subjects_json ?? '[]';
          for (const t of change.imported) record.run(lib, uuid, t, subjects, now);
          c.books += 1;
          c.added += change.add.length;
          c.removed += change.remove.length;
          c.imported += change.imported.length;
          const kinds: Record<string, string[]> = {};
          for (const id of result.ids) {
            const k = BY_ID.get(id)?.kind ?? 'other';
            (kinds[k] ??= []).push(id);
          }
          const waiting = reviewHolds(this.db, lib, uuid).held;
          const held = result.ids.filter((x) => waiting.has(x));
          if (held.length) c.held = (c.held ?? 0) + 1;
          ins.run(
            lib,
            book.calibreId,
            uuid,
            JSON.stringify(book.tags),
            JSON.stringify(change),
            JSON.stringify({
              title: book.title,
              lastModified: book.lastModified,
              ids: kinds,
              format: result.format,
              imported: change.imported,
              rules: EN5_RULES_VERSION,
              ...(held.length ? { held } : {}),
            }),
            held.length ? 'review' : 'auto',
            held.length
              ? `Waits for your answer: ${held.map((x) => BY_ID.get(x)?.en ?? x).join(', ')}`
              : null,
            analysisId,
            now,
            now,
          );
        }
      })();
      view.at += SLICE;
      if (view.at >= uuids.length) {
        view.phase = 'done';
        return 'done';
      }
      return 'more';
    }
    return 'done';
  }
}

/** The Calibre library folder of an English library (the reader's record), for En5Deps. */
export function libraryFolder(calibreDir: string | null, folder: string | null): string | null {
  return calibreDir && folder ? path.join(calibreDir, folder) : null;
}
