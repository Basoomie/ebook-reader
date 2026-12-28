/**
 * Stage 5 (genres and tags) on a new-arrivals run's books (WP20g): per book, as decided for the
 * library (2026-11-21), with stage 5's own code: the evidence from stage 4's stored sources
 * (stage5Evidence), the stronger pair asked (Sonnet AND Sol by default, the user's choice after
 * stop 1's measurement on the genre test's labels: tags found 74 % -> 90 % at 97 % right; the
 * tasks stage5.upgradePrimary/Secondary, Settings > AI), each book's own terms (ownTerms: both
 * models, its own RanobeDB
 * match, the store rules), and one `tags` change per book (tagChange: a custom tag never removed,
 * a tag the user removed never added again), proposed under the run's analysis id. A set the
 * library's stage-5 gate holds back (genres or tags) is held for the arrivals too.
 */
import type Database from 'better-sqlite3';
import type { AiRunner } from '../../ai/runner';
import { waitNeedsUser, waitText } from '../../ai/waits';
import { runSpend } from '../../ai/spend';
import { writeDecisions } from '../ai-decide/values';
import { recordMarks } from '../marks';
import { getSettings } from '../settings';
import { currentAnalysisId, getStage } from '../stages';
import { inManga, mangaBooks } from '../format-gate';
import { storedAiValues } from '../stage4/ai-decide';
import type { Stage4Analysis, Stage4Progress } from '../stage4/analysis';
import { IMAGE_ONLY_MAX_CHARS, type Format } from '../stage4/rules-v3';
import {
  STAGE5_RULES_VERSION,
  byKind,
  mangaOwn,
  ownTerms,
  tagChange,
  type OwnTerms,
} from '../stage5/decide';
import { adaptationText, stage5Evidence, type Stage5Item } from '../stage5/evidence';
import { NovelSeries } from '../stage5/novel-series';
import { STAGE5_EVIDENCE_VERSION, stage5SpecFor, type Stage5Answer } from '../stage5/prompt';
import { effectiveVocab } from '../stage5/tag-list';

const OWN_FIELD = 'own';
const FORMATS = new Set(['light novel', 'novel', 'nonfiction', 'manga', 'image-only']);

export type Stage5PassPhase = 'evidence' | 'models' | 'decide' | 'propose' | 'done';

export interface Stage5PassProgress {
  phase: Stage5PassPhase;
  keys: string[];
  cursor: number;
  decided: number;
  /** Questions not answered yet (the run's bar while the models answer). */
  pending?: number;
  proposed: number;
  wait: string | null;
  cost: number;
  /** The "Tags you can pick" list the models were asked with (its hash). */
  listHash?: string;
}

export function emptyStage5Pass(): Stage5PassProgress {
  return { phase: 'evidence', keys: [], cursor: 0, decided: 0, proposed: 0, wait: null, cost: 0 };
}

export class ArrivalStage5 {
  constructor(
    private readonly deps: { db: Database.Database; runner: AiRunner; analysis: Stage4Analysis },
  ) {}

  private get db() {
    return this.deps.db;
  }

  /**
   * Stage 4's decided format of the run's books (their format proposals under the run's id). Only
   * an automatic one, as the library's stage 5 (rules 8): a format stage 4 holds for review is a
   * best guess (2026-12-06: さくら荘 2, 4-6 would have been tagged ライトノベル, 涼宮ハルヒの憂鬱(3)
   * 画像のみ).
   */
  private formats(view: Stage4Progress, uuids: readonly string[]): Map<string, Format> {
    const map = new Map<string, Format>();
    const ownRun = new Set<string>();
    for (const r of this.db
      .prepare(
        `SELECT calibre_uuid, new_json, class FROM proposed_changes INDEXED BY proposed_changes_counts
         WHERE stage = 4 AND library_id = ? AND state = 'proposed' AND field = 'format' AND analysis_id = ?`,
      )
      .all(view.libraryId, view.analysisId) as {
      calibre_uuid: string;
      new_json: string;
      class: string;
    }[]) {
      ownRun.add(r.calibre_uuid);
      if (r.class !== 'auto') continue;
      const v = JSON.parse(r.new_json) as unknown;
      if (typeof v === 'string' && FORMATS.has(v)) map.set(r.calibre_uuid, v as Format);
    }
    // The library's own stage 4 decides the run's books again (rules 29, ai-step.ts withArrivals)
    // and its proposals take the place of the run's (analysis.ts writeProposals deletes them). A
    // book with no format proposal of the run left takes the library's automatic one: run 58's
    // held changes were proposed again with no format at all (2026-12-08, 801 manga lost マンガ).
    const lib = currentAnalysisId(this.db, view.libraryId, 4);
    if (lib && lib !== view.analysisId) {
      const q = this.db.prepare(
        `SELECT new_json FROM proposed_changes INDEXED BY proposed_changes_book
         WHERE library_id = ? AND calibre_uuid = ? AND stage = 4 AND field = 'format'
           AND state = 'proposed' AND class = 'auto' AND analysis_id = ? LIMIT 1`,
      );
      for (const uuid of uuids) {
        if (ownRun.has(uuid)) continue;
        const r = q.get(view.libraryId, uuid, lib) as { new_json: string } | undefined;
        if (!r) continue;
        const v = JSON.parse(r.new_json) as unknown;
        if (typeof v === 'string' && FORMATS.has(v)) map.set(uuid, v as Format);
      }
    }
    return map;
  }

  /**
   * The sets the library's stage-5 gate holds back (its last result), by the book's group: the
   * manga group's for books judged manga or image-only (format-gate.ts), as the library's own
   * stage 5 does (manga D2). Before 2026-12-06 the text group's held every book here and only the
   * planner's whole-change hold kept a manga book's paused terms out (and its format tag with them).
   */
  private held(libraryId: string): (uuid: string) => { genres: boolean; tags: boolean } {
    const p = getStage(this.db, libraryId, 5).progress as {
      gate?: {
        held?: { genres: boolean; tags: boolean };
        manga?: { held?: { genres: boolean; tags: boolean } };
      };
    };
    const text = p.gate?.held ?? { genres: false, tags: false };
    const manga = p.gate?.manga?.held ?? text;
    if (text.genres === manga.genres && text.tags === manga.tags) return () => text;
    const books = mangaBooks(this.db, libraryId);
    return (uuid) => (inManga(books, uuid) ? manga : text);
  }

  async step(
    view: Stage4Progress,
    prog: Stage5PassProgress,
    uuids: string[],
    shouldStop: () => boolean,
  ): Promise<'more' | 'wait' | 'done'> {
    const runner = this.deps.runner;
    const runId = view.analysisId;
    // "Tags you can pick" (Settings › Library › Editing): new books are asked with the list as it
    // is now (tags added to it are used right away; the user's own tags never).
    const vocab = effectiveVocab(getSettings(this.db).tagList);
    const STAGE5_SPEC = stage5SpecFor(vocab);
    if (prog.phase === 'models' && prog.listHash !== undefined && prog.listHash !== vocab.hash) {
      // The list changed while the models were asked: asked again with the list as it is now.
      runner.enqueue(STAGE5_SPEC, 'upgradePrimary', prog.keys, runId);
      runner.enqueue(STAGE5_SPEC, 'upgradeSecondary', prog.keys, runId);
    }
    prog.listHash = vocab.hash;
    const key = (u: string) => `${view.libraryId}:${u}`;
    if (prog.phase === 'evidence') {
      const formats = this.formats(view, uuids);
      const items: { key: string; evidence: Stage5Item; labeled: boolean }[] = [];
      for (const uuid of uuids) {
        const inp = this.deps.analysis.aiInputs(view, uuid);
        if (!inp) continue;
        const s4 = storedAiValues(this.db, key(uuid));
        const ex = this.deps.analysis.extrasOf(view, inp.book.calibreId);
        items.push({
          key: key(uuid),
          evidence: stage5Evidence({
            book: inp.book,
            base: inp.base,
            record: inp.record,
            decision: inp.decision,
            comments: ex?.comments ?? null,
            format: formats.get(uuid) ?? null,
            modelsSayAmazon: !!s4?.asked && !!s4.amazonIsBook,
          }),
          labeled: false,
        });
      }
      runner.putItems(STAGE5_SPEC, items, STAGE5_EVIDENCE_VERSION);
      prog.keys = items.map((i) => i.key);
      runner.enqueue(STAGE5_SPEC, 'upgradePrimary', prog.keys, runId);
      runner.enqueue(STAGE5_SPEC, 'upgradeSecondary', prog.keys, runId);
      prog.phase = 'models';
      return 'more';
    }
    if (prog.phase === 'models') {
      const r = await runner.step(STAGE5_SPEC, runId, shouldStop);
      prog.cost = (runSpend(this.db, 'calibre5', runId) as { costUsd: number }).costUsd ?? 0;
      prog.pending = r.pending;
      if (r.wait) {
        prog.wait = waitText(r.wait);
        if (waitNeedsUser(r.wait)) return 'wait';
      } else prog.wait = null;
      if (r.pending > 0) return r.sent > 0 || r.answered > 0 ? 'more' : 'wait';
      prog.phase = 'decide';
      prog.cursor = 0;
      return 'more';
    }
    if (prog.phase === 'decide') {
      const out = [];
      // A manga's terms only from the sources (stage5/decide.ts mangaOwn, 2026-12-06): the run
      // has no catalog lookups, so a new manga gets RanobeDB's, the store's and the stated anime
      // adaptation here; the library's stage 5 adds the catalogs' genres when it decides again
      // (step.ts arrivalsBooks, rules 8).
      const manga = mangaBooks(this.db, view.libraryId);
      const novels = new NovelSeries(
        () => {
          const x = this.deps.analysis.extrasAll(view);
          const { books } = this.deps.analysis.loadSnapshot(view.libraryId);
          return [...books.values()].map((b) => ({
            uuid: b.uuid,
            series: x.get(b.calibreId)?.series ?? null,
          }));
        },
        (u) => runner.evidenceOf<Stage5Item>(STAGE5_SPEC, key(u))?.evidence ?? null,
      );
      for (const k of prog.keys) {
        const ev = runner.evidenceOf<Stage5Item>(STAGE5_SPEC, k);
        if (!ev) continue;
        const a = runner.answerOf(STAGE5_SPEC, 'upgradePrimary', k);
        const b = runner.answerOf(STAGE5_SPEC, 'upgradeSecondary', k);
        const pa = a?.state === 'answered' ? (a.answer as Stage5Answer) : null;
        const pb = b?.state === 'answered' ? (b.answer as Stage5Answer) : null;
        let own = ownTerms({
          primary: pa,
          secondary: pb,
          ranobedbTags: ev.evidence.ranobedb_tags,
          storeCategories: ev.evidence.amazon_categories,
          adaptationText: adaptationText(ev.evidence),
          novelOfAnime: () => novels.isNovel(k.slice(view.libraryId.length + 1), ev.evidence),
        });
        if (inManga(manga, k.slice(view.libraryId.length + 1)))
          own = mangaOwn(own, new Map(), {
            title: ev.evidence.title,
            adaptationText: adaptationText(ev.evidence),
            categories: ev.evidence.amazon_categories,
            format: ev.evidence.format,
          });
        out.push({
          itemKey: k,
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
        prog.decided++;
      }
      // The arrivals' setup J; for stage 5 the stronger pair alone (the user's choice).
      writeDecisions(this.db, 'calibre5', out, 'J', Date.now());
      prog.phase = 'propose';
      return 'more';
    }
    if (prog.phase === 'propose') {
      prog.proposed = this.propose(view, uuids);
      prog.phase = 'done';
      return 'done';
    }
    return 'done';
  }

  /**
   * An earlier On run's changes proposed again from its stored decisions (arrivals/run.ts
   * reproposeHeld5): the run's view and books, the library's tags as they are now.
   */
  repropose(view: Stage4Progress, uuids: string[]): number {
    return this.propose(view, uuids);
  }

  /** One `tags` change per book from its own terms (read back: a user value wins). */
  private propose(view: Stage4Progress, uuids: string[]): number {
    const settings = getSettings(this.db);
    const vocab = effectiveVocab(settings.tagList);
    const snap = this.deps.analysis.loadSnapshot(view.libraryId);
    const byUuid = new Map([...snap.books.values()].map((b) => [b.uuid, b]));
    // One pipeline P4: the workflow marks of the run's books are recorded before this change
    // removes them from Calibre, as the library's stage 5 records them (marks.ts; step.ts
    // marksStep): stage 2's and stage 4's rules read the record once the tag is gone.
    recordMarks(
      this.db,
      view.libraryId,
      uuids.flatMap((u) => byUuid.get(u) ?? []),
    );
    const formats = this.formats(view, uuids);
    const heldOf = this.held(view.libraryId);
    const ownOf = this.db.prepare(
      `SELECT value_json FROM ai_values WHERE stage = 'calibre5' AND item_key = ? AND field = ?`,
    );
    const appliedTags = this.db.prepare(
      `SELECT value_json FROM applied_values WHERE library_id = ? AND field = 'tags' AND calibre_uuid = ?`,
    );
    const del = this.db.prepare(
      `DELETE FROM proposed_changes INDEXED BY proposed_changes_book
       WHERE library_id = ? AND calibre_uuid = ? AND field = 'tags' AND stage = 5
         AND state IN ('proposed', 'skipped') AND analysis_id = ?
         AND NOT EXISTS (SELECT 1 FROM batch_items b WHERE b.change_id = proposed_changes.id)`,
    );
    const ins = this.db.prepare(
      `INSERT INTO proposed_changes (stage, library_id, calibre_id, calibre_uuid, field, old_json, new_json,
         source, evidence_json, class, review_reason, state, analysis_id, created_at, updated_at)
       VALUES (5, ?, ?, ?, 'tags', ?, ?, 'stage5', ?, 'auto', NULL, 'proposed', ?, ?, ?)`,
    );
    const now = Date.now();
    let n = 0;
    this.db.transaction(() => {
      for (const uuid of uuids) {
        const b = byUuid.get(uuid);
        if (!b) continue;
        const r = ownOf.get(`${view.libraryId}:${uuid}`, OWN_FIELD) as
          | { value_json: string }
          | undefined;
        const own = r ? (JSON.parse(r.value_json) as OwnTerms) : null;
        const held = heldOf(uuid);
        const ids = own
          ? Object.keys(own.terms).filter((id) => {
              const k = vocab.byId.get(id)?.kind;
              if (!k) return false;
              if (held.genres && (k === 'genre' || k === 'subject')) return false;
              if (held.tags && k === 'tag') return false;
              return true;
            })
          : null;
        const a = appliedTags.get(view.libraryId, uuid) as { value_json: string } | undefined;
        const added = a ? ((JSON.parse(a.value_json) as { added?: string[] }).added ?? []) : [];
        const format = formats.get(uuid) ?? null;
        // 画像のみ never stays on, nor is added to, a book whose own file has text (stage 5 rules 4).
        const imageOnly = vocab.formats['image-only']?.ja ?? null;
        const textFile =
          imageOnly !== null &&
          (b.tags.includes(imageOnly) || format === 'image-only') &&
          (this.deps.analysis.loadRef(view.libraryId, uuid)?.file?.chars ?? 0) >=
            IMAGE_ONLY_MAX_CHARS;
        const ch = tagChange(
          ids,
          format,
          b.tags,
          settings.customTags,
          added,
          {
            label: (id) => vocab.byId.get(id)?.ja ?? null,
            format: (fm) => vocab.formats[fm]?.ja ?? null,
          },
          textFile ? ['image-only'] : [],
          imageOnly !== null &&
            b.tags.includes(imageOnly) &&
            (() => {
              const chars = this.deps.analysis.loadRef(view.libraryId, uuid)?.file?.chars;
              return typeof chars === 'number' && chars < IMAGE_ONLY_MAX_CHARS;
            })(),
        );
        del.run(view.libraryId, uuid, view.analysisId);
        if (!ch.add.length && !ch.remove.length) continue;
        const sources: Record<string, unknown> = {};
        for (const id of ids ?? []) sources[id] = { from: own!.terms[id], books: 1, of: 1 };
        ins.run(
          view.libraryId,
          b.calibreId,
          uuid,
          JSON.stringify(b.tags),
          JSON.stringify(ch),
          JSON.stringify({
            title: b.title,
            lastModified: b.lastModified,
            ids: ids ? byKind(ids) : null,
            format,
            sources,
            arrival: true,
            rules: STAGE5_RULES_VERSION,
          }),
          view.analysisId,
          now,
          now,
        );
        n++;
      }
    })();
    return n;
  }
}
