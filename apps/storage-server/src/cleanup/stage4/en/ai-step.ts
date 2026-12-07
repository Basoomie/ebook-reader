/**
 * English books part E: the AI check of an English library's stage 4, after part D's lookups
 * are done (cleanup-service.ts roundEn4): evidence → models → decide → gate → done. Setup E on the
 * shared framework (src/ai/runner.ts), its own stage key (calibre4en), prompt, tasks
 * (stage4en.*) and versions; the one monthly spending limit pauses it like every cleanup stage.
 *
 * Its results per book are in en4_books.ai_json (cleanup.db 69) and ai_values (stage
 * calibre4en); part D's own decisions and changes are left as they are. Nothing is proposed or
 * written here (Preview; On is a later step of part E).
 */
import { createHash } from 'node:crypto';
import type Database from 'better-sqlite3';
import type { AiRunner } from '../../../ai/runner';
import { runSpend } from '../../../ai/spend';
import { waitIsNote, waitNeedsUser, waitText } from '../../../ai/waits';
import type { UpgradeDesign } from '../../ai-decide/combine';
import { dropOtherItems, itemDesigns, writeDecisions } from '../../ai-decide/values';
import { getSettings } from '../../settings';
import { getStage, pauseStage, resumeStage, updateStage } from '../../stages';
import {
  EN4_AI_STAGE,
  EN4_EVIDENCE_VERSION,
  EN4_PROMPT_VERSION,
  EN4_SPEC,
  en4Evidence,
  en4EvidenceText,
} from './ai-prompt';
import {
  EN4_AI_DECIDE_VERSION,
  decideEn4Ai,
  en4AiChanges,
  en4DecisionRows,
  type En4AiResult,
} from './ai-decide';
import { EN4_STAGE, type En4ChangeField, type EnStage4 } from './analysis';
import { evaluateEn4AiGate, labeledEnBooks, type En4AiGateResult } from './ai-gate';
import { EN_STAGE4_RULES_VERSION } from './rules';

const SLICE = 50;

export type En4AiPhase = 'evidence' | 'models' | 'decide' | 'gate' | 'done';
export type En4AiStep = 'done' | 'more' | 'wait';

export interface En4AiProgress {
  /** The runner's run id (one per start of the AI check). */
  runId: string;
  phase: En4AiPhase;
  startedAt: number;
  finishedAt: number | null;
  /** Books in calibre_id order: the last one done in the current phase. */
  cursor: number;
  items: number;
  labeledItems: number;
  /** What the answers depend on (asked again, answers kept, when it changes). */
  askKey: string | null;
  /** What the decisions depend on (decided again from stored answers when it changes). */
  rulesKey: string | null;
  decided: number;
  invented: number;
  ai: Record<string, number> | null;
  cost: Record<string, unknown> | null;
  wait: string | null;
  /** Changes per field after the AI check (automatic and review) and the review part. */
  changes: Partial<Record<En4ChangeField, number>>;
  review: Partial<Record<En4ChangeField, number>>;
  /** Part D's changes both models read otherwise (sent to review). */
  disagreed: Partial<Record<En4ChangeField, number>>;
  gate: En4AiGateResult | null;
  error: string | null;
}

export interface En4AiDeps {
  db: Database.Database;
  libraryId: string;
  runner: AiRunner;
  en4: EnStage4;
  log?: (m: string) => void;
}

const sha = (v: unknown) => createHash('sha1').update(JSON.stringify(v)).digest('hex');

/** The settings key of the AI check's progress (one per library, beside stage 4's). */
const progressKey = 'en4ai';

export function en4AskKey(db: Database.Database): string {
  const s = getSettings(db);
  return sha([
    EN4_PROMPT_VERSION,
    EN4_EVIDENCE_VERSION,
    s.models[EN4_SPEC.tasks.primary],
    s.models[EN4_SPEC.tasks.secondary],
    s.ai.labeledOnly,
  ]);
}

export function en4AiRulesKey(): string {
  return sha([EN4_AI_DECIDE_VERSION, EN_STAGE4_RULES_VERSION]);
}

/** English books part I: an arrivals run's AI check of its own books (in the run's progress). */
export interface En4ArrivalAi {
  runId: string;
  phase: 'evidence' | 'models' | 'decide' | 'done';
  /** The next book's place in the run's list (evidence and decide). */
  at: number;
  items: number;
  /** The items asked (every item, or the labeled ones only when the AI is set to those). */
  keys: string[];
  asked: boolean;
  /** Questions not answered yet (two a book). */
  pending?: number;
  decided: number;
  invented: number;
  cost: number;
  wait: string | null;
  /** The wait needs the user (the monthly limit, the AI settings). */
  needsUser?: boolean;
}

export function emptyEn4ArrivalAi(runId: string): En4ArrivalAi {
  return {
    runId,
    phase: 'evidence',
    at: 0,
    items: 0,
    keys: [],
    asked: false,
    decided: 0,
    invented: 0,
    cost: 0,
    wait: null,
  };
}

export function emptyEn4Ai(runId: string, now = Date.now()): En4AiProgress {
  return {
    runId,
    phase: 'evidence',
    startedAt: now,
    finishedAt: null,
    cursor: 0,
    items: 0,
    labeledItems: 0,
    askKey: null,
    rulesKey: null,
    decided: 0,
    invented: 0,
    ai: null,
    cost: null,
    wait: null,
    changes: {},
    review: {},
    disagreed: {},
    gate: null,
    error: null,
  };
}

export class En4Ai {
  private labeled: Set<string> | null = null;

  constructor(private readonly deps: En4AiDeps) {
    deps.runner.register(EN4_SPEC);
  }

  private get db(): Database.Database {
    return this.deps.db;
  }

  private itemKey(uuid: string): string {
    return `${this.deps.libraryId}:${uuid}`;
  }

  progress(): En4AiProgress | null {
    const st = getStage(this.db, this.deps.libraryId, EN4_STAGE);
    const p = (st.progress as Record<string, unknown> | null)?.[progressKey] as
      | En4AiProgress
      | undefined;
    return p && p.runId ? p : null;
  }

  private save(ai: En4AiProgress): void {
    const st = getStage(this.db, this.deps.libraryId, EN4_STAGE);
    updateStage(this.db, this.deps.libraryId, EN4_STAGE, {
      progress: { ...(st.progress ?? {}), [progressKey]: ai } as Record<string, unknown>,
    });
  }

  /** Whether the AI check has work: part D is done and the check isn't, or its keys changed. */
  needsWork(): boolean {
    const p = this.deps.en4.progress();
    if (!p || p.phase !== 'done' || this.deps.en4.needsWork()) return false;
    const ai = this.progress();
    if (!ai || ai.phase !== 'done' || (ai.finishedAt ?? 0) < (p.finishedAt ?? 0)) return true;
    return ai.askKey !== en4AskKey(this.db) || ai.rulesKey !== en4AiRulesKey();
  }

  /**
   * The decided books after `after` (calibre_id order), the books an arrivals run hasn't finished
   * with left out (part I: their run asks and decides them).
   */
  private books(after: number, limit: number): { uuid: string; id: number }[] {
    return (
      this.db
        .prepare(
          `SELECT calibre_uuid AS uuid, calibre_id AS id FROM en4_books
           WHERE library_id = ? AND state = 'decided' AND calibre_id > ?
             AND calibre_uuid NOT IN (SELECT value FROM json_each(?))
           ORDER BY calibre_id LIMIT ?`,
        )
        .all(this.deps.libraryId, after, this.deps.en4.heldJson?.() ?? '[]', limit) as {
        uuid: string;
        id: number;
      }[]
    ).map((r) => ({ uuid: r.uuid, id: r.id }));
  }

  async step(shouldStop: () => boolean): Promise<En4AiStep> {
    const p = this.deps.en4.progress();
    if (!p || p.phase !== 'done' || this.deps.en4.needsWork()) return 'done';
    let ai = this.progress();
    if (!ai || (ai.finishedAt !== null && (ai.finishedAt ?? 0) < (p.finishedAt ?? 0))) {
      // Part D decided again (new rules, a new snapshot): the evidence is built again (answers
      // kept where it comes out the same).
      ai = emptyEn4Ai(`${EN4_AI_STAGE}:${this.deps.libraryId}:${p.finishedAt ?? Date.now()}`);
      this.save(ai);
      this.deps.log?.('English stage 4: the AI check starts');
    } else if (ai.phase === 'done') {
      if (ai.askKey !== en4AskKey(this.db)) {
        ai.askKey = null;
        ai.finishedAt = null;
        this.next(ai, 'models');
      } else if (ai.rulesKey !== en4AiRulesKey()) {
        ai.finishedAt = null;
        this.next(ai, 'decide');
      } else return 'done';
    }
    try {
      await this.deps.en4.readBooks();
      if (ai.phase === 'evidence') {
        if (await this.evidenceStep(ai, shouldStop)) this.next(ai, 'models');
        else this.save(ai);
        return 'more';
      }
      if (ai.phase === 'models') {
        const r = await this.modelsStep(ai, shouldStop);
        if (r === 'done') {
          this.next(ai, 'decide');
          return 'more';
        }
        this.save(ai);
        return r;
      }
      if (ai.phase === 'decide') {
        if (await this.decideStep(ai, shouldStop)) this.next(ai, 'gate');
        else this.save(ai);
        return 'more';
      }
      if (ai.phase === 'gate') {
        ai.gate = evaluateEn4AiGate(this.db, this.deps.libraryId, this.deps.en4.labelsFile());
        this.tally(ai);
        ai.finishedAt = Date.now();
        this.next(ai, 'done');
        this.deps.log?.(
          `English stage 4: the AI check is done (${ai.decided} books, ${ai.invented} model values left out as not in the evidence)`,
        );
        return 'done';
      }
      return 'done';
    } catch (err) {
      ai.error = err instanceof Error ? err.message : String(err);
      this.save(ai);
      throw err;
    }
  }

  private next(ai: En4AiProgress, phase: En4AiPhase): void {
    ai.phase = phase;
    ai.cursor = 0;
    if (phase === 'decide') {
      ai.decided = 0;
      ai.invented = 0;
    }
    this.save(ai);
  }

  private labeledSet(): Set<string> {
    if (!this.labeled)
      this.labeled = new Set(
        labeledEnBooks(this.db, this.deps.libraryId, this.deps.en4.labelsFile()).keys(),
      );
    return this.labeled;
  }

  private async evidenceStep(ai: En4AiProgress, shouldStop: () => boolean): Promise<boolean> {
    if (ai.cursor === 0) this.labeled = null;
    const labeled = this.labeledSet();
    for (let round = 0; round < 10 && !shouldStop(); round++) {
      const rows = this.books(ai.cursor, SLICE);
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
        dropOtherItems(this.db, EN4_AI_STAGE, keep, `${this.deps.libraryId}:`);
        return true;
      }
      const items = [];
      for (const r of rows) {
        const c = this.deps.en4.aiContext(r.uuid);
        if (!c) continue;
        items.push({
          key: this.itemKey(r.uuid),
          evidence: en4Evidence({
            inputs: c.inputs,
            heard: c.heard,
            calibre: {
              title: c.calibre.title,
              authors: c.calibre.authors,
              series: c.calibre.series,
              seriesIndex: c.calibre.seriesIndex,
              illustrators: c.calibre.illustrators,
              publisher: c.calibre.publisher,
            },
            creators: c.creators,
            text: c.text,
          }),
          labeled: labeled.has(r.uuid),
        });
      }
      this.deps.runner.putItems(EN4_SPEC, items, EN4_EVIDENCE_VERSION);
      ai.items += items.length;
      ai.labeledItems += items.filter((i) => i.labeled).length;
      ai.cursor = rows[rows.length - 1].id;
      await new Promise((res) => setImmediate(res));
    }
    return false;
  }

  private async modelsStep(ai: En4AiProgress, shouldStop: () => boolean): Promise<En4AiStep> {
    const runner = this.deps.runner;
    const s = getSettings(this.db);
    const key = en4AskKey(this.db);
    if (ai.askKey !== key) {
      // Part I: an arrivals run asks about its own books.
      const held = this.deps.en4.heldBooks?.() ?? new Set<string>();
      const keys = (
        this.db
          .prepare(
            `SELECT item_key FROM ai_items WHERE stage = ? ${s.ai.labeledOnly ? 'AND labeled = 1' : ''}
               AND item_key >= ? AND item_key < ? ORDER BY labeled DESC, item_key`,
          )
          .all(EN4_AI_STAGE, `${this.deps.libraryId}:`, `${this.deps.libraryId}:￿`) as {
          item_key: string;
        }[]
      )
        .map((r) => r.item_key)
        .filter((k) => !held.has(k.slice(this.deps.libraryId.length + 1)));
      for (let at = 0; at < keys.length; at += 500) {
        const chunk = keys.slice(at, at + 500);
        runner.enqueue(EN4_SPEC, 'primary', chunk, ai.runId);
        runner.enqueue(EN4_SPEC, 'secondary', chunk, ai.runId);
        await new Promise((r) => setImmediate(r));
      }
      ai.askKey = key;
    }
    const r = await runner.step(EN4_SPEC, ai.runId, shouldStop);
    ai.ai = runner.counts(EN4_AI_STAGE, ai.runId) as unknown as Record<string, number>;
    ai.cost = runSpend(this.db, EN4_AI_STAGE, ai.runId) as unknown as Record<string, unknown>;
    if (r.wait) {
      ai.wait = waitText(r.wait);
      const st = getStage(this.db, this.deps.libraryId, EN4_STAGE);
      if (waitNeedsUser(r.wait) && (st.pauseReason !== 'ai' || st.pauseDetail !== ai.wait)) {
        pauseStage(this.db, this.deps.libraryId, EN4_STAGE, 'ai', ai.wait);
        this.deps.log?.(`English stage 4: ${ai.wait}`);
      }
      if (r.pending === 0 && !waitNeedsUser(r.wait)) return 'done';
      return waitIsNote(r.wait) && (r.sent > 0 || r.answered > 0) ? 'more' : 'wait';
    }
    ai.wait = null;
    const st = getStage(this.db, this.deps.libraryId, EN4_STAGE);
    if (st.pauseReason === 'ai') resumeStage(this.db, this.deps.libraryId, EN4_STAGE);
    if (r.pending === 0) return 'done';
    return r.sent > 0 || r.answered > 0 ? 'more' : 'wait';
  }

  private async decideStep(ai: En4AiProgress, shouldStop: () => boolean): Promise<boolean> {
    const runner = this.deps.runner;
    const designs = itemDesigns(this.db, EN4_AI_STAGE);
    const save = this.db.prepare(
      `UPDATE en4_books SET ai_json = ? WHERE library_id = ? AND calibre_uuid = ?`,
    );
    const now = Date.now();
    const rows = this.books(ai.cursor, SLICE);
    if (!rows.length) {
      ai.rulesKey = en4AiRulesKey();
      return true;
    }
    for (const r of rows) {
      if (shouldStop()) return false;
      const key = this.itemKey(r.uuid);
      const c = this.deps.en4.aiContext(r.uuid);
      const ev = runner.evidenceOf(EN4_SPEC, key);
      if (c && ev) {
        const a = runner.answerOf(EN4_SPEC, 'primary', key);
        const b = runner.answerOf(EN4_SPEC, 'secondary', key);
        const cheap = {
          primary: a?.state === 'answered' ? a.answer : null,
          secondary: b?.state === 'answered' ? b.answer : null,
        };
        const text = en4EvidenceText(ev.evidence);
        let design = 'E';
        let strong: { design: UpgradeDesign; answers: typeof cheap } | undefined;
        const kept = designs.get(key);
        if (kept === 'J' || kept === 'F') {
          const sa = runner.answerOf(EN4_SPEC, 'upgradePrimary', key);
          const sb = runner.answerOf(EN4_SPEC, 'upgradeSecondary', key);
          if (sa?.state === 'answered' || sb?.state === 'answered') {
            strong = {
              design: kept,
              answers: {
                primary: sa?.state === 'answered' ? sa.answer : null,
                secondary: sb?.state === 'answered' ? sb.answer : null,
              },
            };
            design = kept;
          }
        }
        const o = decideEn4Ai(c.decisions, c.heard, cheap, text, strong);
        ai.invented += o.invented;
        writeDecisions(this.db, EN4_AI_STAGE, en4DecisionRows(key, o, ev.hash), design, now);
        const res: En4AiResult & { asked: boolean } = {
          ...en4AiChanges(c.decisions, o, c.calibre, c.yours, c.inputs.facts),
          asked: !!cheap.primary && !!cheap.secondary,
        };
        save.run(JSON.stringify(res), this.deps.libraryId, r.uuid);
      }
      ai.cursor = r.id;
      ai.decided++;
    }
    await new Promise((res) => setImmediate(res));
    return false;
  }

  // ------------------------------------------------------------ an arrivals run's books

  /**
   * English books part I: the AI check of an arrivals run's own books, after the run's lookups
   * decided them: evidence → models → decide, the library's setup E, prompt and versions (the
   * run's questions under its own runner id; a question already answered is never asked again).
   * Nothing is proposed here: the run proposes from part D's decisions (write.ts proposeArrivals)
   * and stage 5 reads ai_json's format.
   */
  async arrivalStep(
    view: En4ArrivalAi,
    uuids: readonly string[],
    shouldStop: () => boolean,
  ): Promise<En4AiStep> {
    await this.deps.en4.readBooks();
    const labeled = this.labeledSet();
    if (view.phase === 'evidence') {
      const items = [];
      for (const uuid of uuids.slice(view.at, view.at + SLICE)) {
        const c = this.deps.en4.aiContext(uuid);
        if (!c) continue;
        items.push({
          key: this.itemKey(uuid),
          evidence: en4Evidence({
            inputs: c.inputs,
            heard: c.heard,
            calibre: {
              title: c.calibre.title,
              authors: c.calibre.authors,
              series: c.calibre.series,
              seriesIndex: c.calibre.seriesIndex,
              illustrators: c.calibre.illustrators,
              publisher: c.calibre.publisher,
            },
            creators: c.creators,
            text: c.text,
          }),
          labeled: labeled.has(uuid),
        });
      }
      if (items.length) this.deps.runner.putItems(EN4_SPEC, items, EN4_EVIDENCE_VERSION);
      view.items += items.length;
      const labeledOnly = getSettings(this.db).ai.labeledOnly;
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
      if (!view.asked) {
        for (let at = 0; at < view.keys.length; at += 500) {
          const chunk = view.keys.slice(at, at + 500);
          runner.enqueue(EN4_SPEC, 'primary', chunk, view.runId);
          runner.enqueue(EN4_SPEC, 'secondary', chunk, view.runId);
        }
        view.asked = true;
      }
      if (!view.keys.length) {
        view.phase = 'decide';
        return 'more';
      }
      const r = await runner.step(EN4_SPEC, view.runId, shouldStop);
      view.pending = runner.pending(EN4_AI_STAGE, view.runId);
      view.cost =
        (runSpend(this.db, EN4_AI_STAGE, view.runId) as { costUsd?: number }).costUsd ?? 0;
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
        `UPDATE en4_books SET ai_json = ? WHERE library_id = ? AND calibre_uuid = ?`,
      );
      const now = Date.now();
      for (const uuid of uuids.slice(view.at, view.at + SLICE)) {
        if (shouldStop()) return 'more';
        const key = this.itemKey(uuid);
        const c = this.deps.en4.aiContext(uuid);
        const ev = runner.evidenceOf(EN4_SPEC, key);
        if (c && ev) {
          const a = runner.answerOf(EN4_SPEC, 'primary', key);
          const b = runner.answerOf(EN4_SPEC, 'secondary', key);
          const cheap = {
            primary: a?.state === 'answered' ? a.answer : null,
            secondary: b?.state === 'answered' ? b.answer : null,
          };
          const o = decideEn4Ai(c.decisions, c.heard, cheap, en4EvidenceText(ev.evidence));
          view.invented += o.invented;
          writeDecisions(this.db, EN4_AI_STAGE, en4DecisionRows(key, o, ev.hash), 'E', now);
          const res: En4AiResult & { asked: boolean } = {
            ...en4AiChanges(c.decisions, o, c.calibre, c.yours, c.inputs.facts),
            asked: !!cheap.primary && !!cheap.secondary,
          };
          save.run(JSON.stringify(res), this.deps.libraryId, uuid);
        }
        view.decided++;
        view.at++;
      }
      if (view.at >= uuids.length) {
        view.phase = 'done';
        return 'done';
      }
      return 'more';
    }
    return 'done';
  }

  /** The changes per field after the AI check. */
  private tally(ai: En4AiProgress): void {
    const changes: En4AiProgress['changes'] = {};
    const review: En4AiProgress['review'] = {};
    const disagreed: En4AiProgress['disagreed'] = {};
    for (const r of this.db
      .prepare(
        `SELECT ai_json FROM en4_books WHERE library_id = ? AND state = 'decided' AND ai_json IS NOT NULL
           AND calibre_uuid NOT IN (SELECT value FROM json_each(?))`,
      )
      .all(this.deps.libraryId, this.deps.en4.heldJson?.() ?? '[]') as { ai_json: string }[]) {
      const a = JSON.parse(r.ai_json) as En4AiResult;
      for (const c of a.changes) {
        changes[c.field] = (changes[c.field] ?? 0) + 1;
        if (c.review) review[c.field] = (review[c.field] ?? 0) + 1;
      }
      for (const f of Object.keys(a.disagree) as En4ChangeField[])
        disagreed[f] = (disagreed[f] ?? 0) + 1;
    }
    ai.changes = changes;
    ai.review = review;
    ai.disagreed = disagreed;
  }
}
