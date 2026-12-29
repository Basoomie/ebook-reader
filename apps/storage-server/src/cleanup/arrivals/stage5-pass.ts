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
import { canonicalTags } from '../stage5/tag-names';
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
  pairOnly,
  strongPairTerms,
  ownTerms,
  tagChange,
  type OwnTerms,
} from '../stage5/decide';
import { gateRefuses, pairUnmeasured, type PairGate } from '../stage5/gate';
import { catalogTerms, type CatalogNames } from '../stage5/catalogs/rules';
import type { CatalogResult } from '../stage5/catalogs/lookup';
import { adaptationText, stage5Evidence, type Stage5Item } from '../stage5/evidence';
import { NovelSeries } from '../stage5/novel-series';
import { STAGE5_EVIDENCE_VERSION, STAGE5_SPEC, type Stage5Answer } from '../stage5/prompt';
import { effectiveVocab, siteMaps, tagsFor } from '../stage5/tag-list';
import {
  YOUR_ROLES,
  askedAnew,
  addedOnly,
  pairWithAnew,
  withoutAsked,
  YOUR_TAGS_EVIDENCE_VERSION,
  YOUR_TAGS_STAGE,
  withYourTags,
  yourTagsFromRanobedb,
  yourTagsOf,
  yourTagsSpec,
  type YourTagsSpec,
} from '../stage5/your-tags';
import { BY_ID } from '../stage5/vocab';
import { unitKeyOf, type MangaCatalogs } from '../stage5/catalogs/store';
import { mangaTerms } from '../stage5/manga-terms';
import type { LookedBook, SiteTags } from '../stage5/site-tags';
import { convertedKinds } from './converted-books';

const OWN_FIELD = 'own';
const FORMATS = new Set(['light novel', 'novel', 'nonfiction', 'manga', 'image-only']);

export type Stage5PassPhase = 'evidence' | 'models' | 'catalogs' | 'decide' | 'propose' | 'done';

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
  /** The user's tags' question is answered for the run's books. */
  tagsDone?: boolean;
  /** The new manga's works on the catalogs, once opened: book uuid → the work's key. */
  works?: Record<string, string>;
  /** Works looked up so far (the run's bar), and since when the run waits for them. */
  worksDone?: number;
  worksSince?: number;
  /** The user's tags the free sites state for the run's books (book uuid → tag ids). */
  siteTags?: Record<string, string[]>;
  sitesDone?: boolean;
  /** Since when the run waits for them. */
  sitesSince?: number;
  /** What `wait` waits for: the reader's index or the catalogs' answers (else the models). */
  waitFor?: 'index' | 'fetch';
  /** Books decided before their work was answered (the wait's limit): a later run finishes them. */
  late?: string[];
}

export function emptyStage5Pass(): Stage5PassProgress {
  return { phase: 'evidence', keys: [], cursor: 0, decided: 0, proposed: 0, wait: null, cost: 0 };
}

export class ArrivalStage5 {
  constructor(
    private readonly deps: {
      db: Database.Database;
      runner: AiRunner;
      analysis: Stage4Analysis;
      /** The catalogs' lookups (null: a manga gets RanobeDB's and the store's terms alone). */
      catalogs?: MangaCatalogs | null;
      /** The user's tags on the free sites (null: from RanobeDB's and the models alone). */
      sites?: SiteTags | null;
      /** The run's stage-4 writes are not in the reader's copy of Calibre yet (the series names). */
      seriesBehind?: (libraryId: string) => boolean;
    },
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
    // "Tags you can pick" (Settings › Library › Editing): the stage's own question is asked as it
    // is, and the user's tags in a question of their own, with the list as it is now (your-tags.ts).
    const yours = yourTagsSpec(getSettings(this.db).tagList, 'ja');
    const version = yours?.promptVersion ?? '';
    if (prog.phase === 'models' && prog.listHash !== undefined && prog.listHash !== version) {
      // The list changed while the models were asked: asked again with the list as it is now.
      if (yours) this.askYours(yours, prog.keys, runId);
      prog.tagsDone = false;
    }
    prog.listHash = version;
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
      if (yours) this.askYours(yours, prog.keys, runId);
      prog.phase = 'models';
      return 'more';
    }
    if (prog.phase === 'models') {
      // The stage's own question first, then the user's tags: one question of a stage steps at a
      // time, and neither waits for the other's batch to be collected.
      const spend = () =>
        ((runSpend(this.db, 'calibre5', runId) as { costUsd: number }).costUsd ?? 0) +
        ((runSpend(this.db, YOUR_TAGS_STAGE.ja, runId) as { costUsd: number }).costUsd ?? 0);
      const r = await runner.step(STAGE5_SPEC, runId, shouldStop);
      const t =
        yours && !prog.tagsDone
          ? await runner.step(yours, runId, shouldStop)
          : { pending: 0, sent: 0, answered: 0, wait: null };
      prog.cost = spend();
      prog.pending = r.pending + t.pending;
      const wait = r.wait ?? t.wait;
      if (wait) {
        prog.wait = waitText(wait);
        if (waitNeedsUser(wait)) return 'wait';
      } else prog.wait = null;
      if (prog.pending > 0)
        return r.sent + t.sent > 0 || r.answered + t.answered > 0 ? 'more' : 'wait';
      prog.tagsDone = true;
      prog.phase = 'catalogs';
      prog.cursor = 0;
      return 'more';
    }
    if (prog.phase === 'catalogs') {
      const r = this.catalogsStep(view, prog, STAGE5_SPEC);
      if (r !== 'done') return r;
      if (!(await this.sitesStep(view, prog))) return 'wait';
      prog.wait = null;
      prog.waitFor = undefined;
      prog.phase = 'decide';
      return 'more';
    }
    if (prog.phase === 'decide') {
      prog.decided += this.decide(view, prog.keys, prog.works ?? {}, STAGE5_SPEC, prog.siteTags);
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

  /** The run's books asked about the user's tags, with the evidence the stage's question has. */
  private askYours(spec: YourTagsSpec, keys: readonly string[], runId: string): void {
    const runner = this.deps.runner;
    const items: { key: string; evidence: Stage5Item; labeled: boolean }[] = [];
    for (const k of keys) {
      const ev = runner.evidenceOf<Stage5Item>(STAGE5_SPEC, k);
      if (ev) items.push({ key: k, evidence: ev.evidence, labeled: false });
    }
    runner.putItems(spec, items, YOUR_TAGS_EVIDENCE_VERSION);
    const asked = items.map((i) => i.key);
    runner.enqueue(spec, YOUR_ROLES[0], asked, runId);
    runner.enqueue(spec, YOUR_ROLES[1], asked, runId);
  }

  /**
   * The new manga's works looked up on the catalogs, as the library's stage 5 does (2026-12-28:
   * until then only its next whole look at the library did, which a daily run never starts, so a
   * new manga stayed without its genres until a rules release). The work's name is its Calibre
   * series, so the run's own series writes must be in the reader's copy first. A refused or slow
   * site holds the run at most `arrivals.catalogWaitMinutes`; the books left are finished by a
   * later run (finishLate).
   */
  private catalogsStep(
    view: Stage4Progress,
    prog: Stage5PassProgress,
    spec: typeof STAGE5_SPEC,
  ): 'more' | 'wait' | 'done' {
    const cats = this.deps.catalogs;
    if (!cats) return 'done';
    const lib = view.libraryId;
    if (!prog.works) {
      const manga = mangaBooks(this.db, lib);
      const mine = prog.keys.filter((k) => inManga(manga, k.slice(lib.length + 1)));
      if (!mine.length) return 'done';
      if (this.deps.seriesBehind?.(lib)) {
        prog.wait = "Waiting for the reader's index to take in the new books' series";
        prog.waitFor = 'index';
        return 'wait';
      }
      const converted = convertedKinds(this.db);
      const works: Record<string, string> = {};
      const units = [];
      for (const k of mine) {
        const uuid = k.slice(lib.length + 1);
        const ev = this.deps.runner.evidenceOf<Stage5Item>(spec, k);
        // As the library: a placeholder conversion's title is not its own.
        if (!ev || converted.get(uuid) === 'placeholder') continue;
        const book = this.deps.analysis.aiInputs(view, uuid)?.book;
        if (!book) continue;
        const series = this.deps.analysis.extrasOf(view, book.calibreId)?.series;
        const name = (series ?? ev.evidence.title).trim();
        works[uuid] = unitKeyOf(name, ev.evidence.authors);
        units.push({ name, authors: ev.evidence.authors, priority: 10 });
      }
      cats.ensure(lib, units);
      prog.works = works;
      prog.worksSince = Date.now();
    }
    const keys = [...new Set(Object.values(prog.works))];
    const r = cats.stepUnits(lib, keys);
    prog.worksDone = keys.length - r.open.length;
    if (!r.open.length) return 'done';
    const limit = getSettings(this.db).arrivals.catalogWaitMinutes * 60_000;
    if (Date.now() - (prog.worksSince ?? 0) >= limit) {
      const open = new Set(r.open);
      prog.late = Object.keys(prog.works).filter((u) => open.has(prog.works![u]));
      return 'done';
    }
    prog.wait = `Looking up the new manga's genres (${prog.worksDone} of ${keys.length} works)`;
    prog.waitFor = 'fetch';
    return r.moved > 0 ? 'more' : 'wait';
  }

  /**
   * The user's tags as the free sites state them for the run's books (stage5/site-tags/). The
   * lists are read ahead, so a run waits only for a tag added just before it or a work's own page,
   * and at most `arrivals.catalogWaitMinutes`: then what is known by then counts.
   */
  private async sitesStep(view: Stage4Progress, prog: Stage5PassProgress): Promise<boolean> {
    const sites = this.deps.sites;
    const list = getSettings(this.db).tagList;
    const tags = tagsFor(list, 'ja');
    if (!sites || !tags.length || prog.sitesDone) return true;
    const since = (prog.sitesSince ??= Date.now());
    const late = Date.now() - since >= getSettings(this.db).arrivals.catalogWaitMinutes * 60_000;
    const lists = sites.step(list, tags, 5);
    const lib = view.libraryId;
    const manga = mangaBooks(this.db, lib);
    const books: LookedBook[] = [];
    for (const k of prog.keys) {
      const uuid = k.slice(lib.length + 1);
      const ev = this.deps.runner.evidenceOf<Stage5Item>(STAGE5_SPEC, k)?.evidence;
      const book = this.deps.analysis.aiInputs(view, uuid)?.book;
      if (!ev || !book) continue;
      books.push({
        key: uuid,
        kind: inManga(manga, uuid) ? 'manga' : 'novel',
        title: ev.title,
        series: this.deps.analysis.extrasOf(view, book.calibreId)?.series ?? null,
        authors: ev.authors,
      });
    }
    const r = await sites.find(list, tags, books, 5);
    prog.siteTags = Object.fromEntries([...r.found].map(([k, m]) => [k, [...m.keys()]]));
    if (late || (lists.ready && r.open.size === 0)) {
      prog.sitesDone = true;
      return true;
    }
    prog.wait = lists.ready
      ? `Checking your tags on the free sites (${r.works - r.open.size} of ${r.works} works)`
      : `Reading the free sites' lists of your tags (${lists.done} of ${lists.total} pages)`;
    prog.waitFor = 'fetch';
    return false;
  }

  /**
   * An earlier run's books whose works had no answer in time: those answered since are decided
   * and proposed again under that run (the caller's planner writes them). Returns how many; the
   * others stay in `prog.late`.
   */
  finishLate(view: Stage4Progress, prog: Stage5PassProgress): number {
    const cats = this.deps.catalogs;
    const works = prog.works;
    if (!cats || !works || !prog.late?.length) return 0;
    const lib = view.libraryId;
    const open = new Set(
      cats.stepUnits(
        lib,
        prog.late.map((u) => works[u]),
      ).open,
    );
    const ready = prog.late.filter((u) => !open.has(works[u]));
    if (!ready.length) return 0;
    const spec = STAGE5_SPEC;
    this.decide(
      view,
      ready.map((u) => `${lib}:${u}`),
      works,
      spec,
      prog.siteTags,
    );
    const n = this.propose(view, ready);
    prog.late = prog.late.filter((u) => open.has(works[u]));
    return n;
  }

  /** The books' own terms, from the stored answers and (a manga) its work's lookup. */
  private decide(
    view: Stage4Progress,
    keys: readonly string[],
    works: Readonly<Record<string, string>>,
    spec: typeof STAGE5_SPEC,
    stated: Readonly<Record<string, readonly string[]>> = {},
  ): number {
    const STAGE5_SPEC = spec;
    const runner = this.deps.runner;
    const tagList = getSettings(this.db).tagList;
    const yours = yourTagsSpec(tagList, 'ja');
    const names = siteMaps(tagList);
    const out = [];
    // A manga's terms only from the sources (stage5/decide.ts mangaOwn, 2026-12-06).
    const manga = mangaBooks(this.db, view.libraryId);
    const formats = this.formats(
      view,
      keys.map((k) => k.slice(view.libraryId.length + 1)),
    );
    const converted = convertedKinds(this.db);
    const novels = new NovelSeries(
      () => {
        const x = this.deps.analysis.extrasAll(view);
        const { books } = this.deps.analysis.loadSnapshot(view.libraryId);
        return [...books.values()].map((n) => ({
          uuid: n.uuid,
          series: x.get(n.calibreId)?.series ?? null,
        }));
      },
      (u) => runner.evidenceOf<Stage5Item>(STAGE5_SPEC, `${view.libraryId}:${u}`)?.evidence ?? null,
    );
    for (const k of keys) {
      const ev = runner.evidenceOf<Stage5Item>(STAGE5_SPEC, k);
      if (!ev) continue;
      const uuid = k.slice(view.libraryId.length + 1);
      // Under the list they were asked with (a late book is decided after the list changed too).
      const a = runner.answerOfAnyList(STAGE5_SPEC, 'upgradePrimary', k);
      const b = runner.answerOfAnyList(STAGE5_SPEC, 'upgradeSecondary', k);
      const anew = askedAnew(runner, yours, YOUR_ROLES, k);
      const pa = withoutAsked(a?.state === 'answered' ? (a.answer as Stage5Answer) : null, anew);
      const pb = withoutAsked(b?.state === 'answered' ? (b.answer as Stage5Answer) : null, anew);
      const mine = yourTagsOf(runner, yours, YOUR_ROLES, k);
      // RanobeDB lists novels: its tags were checked on novels only, so a manga takes none.
      if (!inManga(manga, uuid))
        for (const id of yourTagsFromRanobedb(tagList, 'ja', ev.evidence.ranobedb_tags))
          mine.add(id);
      // What the other free sites state, a manga's too (stage5/site-tags/).
      for (const id of stated[uuid] ?? []) mine.add(id);
      let own = ownTerms({
        primary: pa,
        secondary: pb,
        ranobedbTags: ev.evidence.ranobedb_tags,
        ranobedbMap: names.ranobedb,
        storeCategories: ev.evidence.amazon_categories,
        adaptationText: adaptationText(ev.evidence),
        novelOfAnime: () => novels.isNovel(uuid, ev.evidence),
      });
      if (inManga(manga, uuid)) {
        const found = works[uuid]
          ? this.deps.catalogs?.resultOf(view.libraryId, works[uuid])
          : null;
        // A converted picture book's blurb and store shelves may be another book's (the
        // library's stage 5 reads neither): only what its work's lookup states is added.
        const kind = converted.get(uuid);
        own = kind
          ? this.convertedTerms(own, ev.evidence, kind === 'import' ? found : null, names)
          : mangaTerms(
              own,
              ev.evidence,
              found ?? undefined,
              ev.evidence.format ?? formats.get(uuid) ?? null,
              // As the library's stage 5 (rules 17): the manga library's books only.
              manga === 'all' ? pairWithAnew(strongPairTerms(pa, pb), mine) : undefined,
              // The user's tags: written by the run itself, whatever the library's stage is set
              // to (propose). Another library's manga are held as a whole when a term is added.
              manga === 'all' ? addedOnly(mine) : undefined,
              names,
            );
      } else own = withYourTags(own, mine);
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
    }
    // The arrivals' setup J; for stage 5 the stronger pair alone (the user's choice).
    writeDecisions(this.db, 'calibre5', out, 'J', Date.now());
    return out.length;
  }

  /** A converted book's terms as the run gave them before, plus its work's lookup. */
  private convertedTerms(
    own: OwnTerms,
    ev: Stage5Item,
    found: CatalogResult | null | undefined,
    names: CatalogNames,
  ): OwnTerms {
    const kept = mangaOwn(own, new Map(), {
      title: ev.title,
      adaptationText: adaptationText(ev),
      categories: ev.amazon_categories,
      format: ev.format,
    });
    if (!found) return kept;
    const stated = mangaOwn(
      { terms: {}, asked: false, oneModel: 0 },
      catalogTerms(
        {
          categories: [],
          description: null,
          wikiGenre: found.wiki?.genre ?? null,
          mal: found.mal,
          ani: found.ani,
        },
        names,
      ),
      { title: ev.title, adaptationText: '' },
    );
    const terms = { ...stated.terms };
    for (const [id, src] of Object.entries(kept.terms))
      terms[id] = [...new Set([...src, ...(terms[id] ?? [])])];
    return { ...kept, terms };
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
    const mineNow = new Set(tagsFor(settings.tagList, 'ja').map((t) => t.id));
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
    // The stronger pair's terms on manga wait for the library's own gate of them (rules 17).
    // And for its step to be On: a daily run writes in Preview too, and nothing of this rule may
    // reach Calibre before the user has seen its list.
    const stage = getStage(this.db, view.libraryId, 5);
    const pair =
      stage.mode === 'on'
        ? (stage.progress as { gate?: { pair?: PairGate } }).gate?.pair
        : undefined;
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
        const pairOff = pairUnmeasured(
          new Set([
            ...b.tags,
            ...Object.keys(own?.terms ?? {}).map((id) => vocab.byId.get(id)?.ja ?? id),
          ]),
        );
        const ids = own
          ? Object.keys(own.terms).filter((id) => {
              const k = vocab.byId.get(id)?.kind;
              if (!k) return false;
              // The user's own tag (your-tags.ts): only while it has a Japanese name on the list;
              // a pause of the stage's own genres or tags is no verdict on it.
              if (!BY_ID.has(id)) return mineNow.has(id);
              if (held.genres && (k === 'genre' || k === 'subject')) return false;
              if (held.tags && k === 'tag') return false;
              if (pairOnly(own.terms[id]))
                return (
                  !!pair &&
                  !pairOff &&
                  !(k === 'tag' ? pair.held.tags : pair.held.genres) &&
                  !gateRefuses(pair, b.calibreId, id)
                );
              return true;
            })
          : null;
        const a = appliedTags.get(view.libraryId, uuid) as { value_json: string } | undefined;
        const added = a
          ? canonicalTags((JSON.parse(a.value_json) as { added?: string[] }).added ?? [])
          : [];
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
