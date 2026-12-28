/**
 * Store links in a series (design `series-store-links.md`; plan approved by the user 2026-11-29,
 * "Approve the plan", order "Yes, that order"): books of one Calibre series carry the same kinds
 * of store links. One pass per Calibre library with its own Off / Preview / On
 * (series_links_state, cleanup.db 46).
 *
 * Phases, each resumable (cursors and rows in cleanup.db), in slices of about 25 ms:
 *   select  every Calibre series of 2+ books (the reader's index, a slice of series at a time):
 *           a book without an ISBN that a series-mate has, holding a 読書メーター id (its listing's
 *           store list may name the ISBN); a book without an Amazon id that a series-mate has,
 *           Amazon never asked by stage 4 (BOOK☆WALKER stood in).
 *   ask     the listing's store list (`stores:<id>`, the key stage 4 and More Bookmeter use: one
 *           read before is free) and Amazon's Kindle search for the book (stage 4's own request),
 *           through the fetch queue behind everything else; a refused request is put back in
 *           line, never decided from nothing.
 *   decide  ISBN: the store list's 13-digit ISBN, when no other book holds it (or only the same
 *           book). Amazon: link discovery's rule B, the book's own search results anchored by a
 *           series-mate's saved Amazon id, exactly one Kindle entry with the book's title and
 *           volume. Natively by the new ISBN or ASIN when the book has none.
 *   propose one identifiers change per book (the new keys only, added), under this pass's
 *           analysis id (stage 4's own On never plans them).
 *   spot    50 new links drawn across ISBN and Amazon; the user marks each one. On needs every one
 *           marked and none wrong.
 *   write   On only: the proposals made again from the reader's current snapshot, then written
 *           through stage 4's field batches (Undo per batch).
 *
 * Natively (2026-11-30, cleanup.db 48): Natively's sitemap lists only 50,000 books, so a book whose
 * page is past it never got its id. select: a book without the Natively id a series-mate has, the
 * series named by a series-mate's stored Natively page; ask: that series page (one per series,
 * key `series:<id>`); decide: the only listed volume on the book's series number whose title is
 * the book's own or prints that number (natively-series.ts), never an id another book holds or
 * two books of the run would take; then that volume's own Natively page (key `<id>`), asked once:
 * the link is found only when the page names an ISBN or Amazon id the book holds (2026-12-21).
 *
 * Never: a key the book has is changed, a book whose identifiers are the user's is touched, a
 * change the user undid is made again, a value another book holds is added (unless one book).
 */
import { isEmptyLook } from '../pipeline/empty-look';
import type Database from 'better-sqlite3';
import { proposalCountsByPrefix, proposalCountsByState } from '../proposal-counts';
import { createHash } from 'crypto';
import { performance } from 'perf_hooks';
import type { Stage2Batches } from '../stage2-batches';
import type { LinkFacts } from '../stage4/link-rules';
import { KINDLE_ID, linkRules, seriesEntries, seriesPick } from '../stage4/link-rules';
import type { Stage4Analysis } from '../stage4/analysis';
import { parseAmazonSearch } from '../stage4/parse';
import { pyQuote } from '../stage4/pick';
import type { FetchQueue, RequestSpec } from '../stage4/queue';
import { bookmeterStoresUrl, parseBookmeterStores } from '../stage4/store-links';
import { isbnDigits } from '../shared-ids/rules';
import { sidSpotShares } from '../shared-ids/pass';
import {
  nativelyOtherAuthor,
  nativelyPageIds,
  nativelyPageNames,
  nativelySeriesOf,
  parseNativelySeries,
  pickNativelyItem,
  pictureBookOfText,
  untaggedOtherForm,
} from './natively-series';
import {
  absorbOpenbd,
  openbdRead,
  openbdRecord,
  openbdRequest,
  readerChars,
} from '../wrong-volume/openbd';
import { compareIds, listingIds, type ProofKind } from '../stage4/bookmeter-proof';
import { foldName } from '../wrong-volume/author';
import { absorbNativelySeries, IdKinds, type IdKindBook } from '../wrong-volume/id-kind';
import { nativelyKind } from '../wrong-volume/kind';
import { bookKind, bookNumber, hasKindTag, isbnMisfit } from '../wrong-volume/rules';
import { found as search, listDb } from '../list-search';

export const SL_PHASES = ['select', 'ask', 'decide', 'propose', 'spot', 'write', 'done'] as const;
export type SlPhase = (typeof SL_PHASES)[number];
export type SlMode = 'off' | 'analyse' | 'on';
export type SlPart = 'isbn' | 'amazon' | 'natively';
export const SL_PARTS: readonly SlPart[] = ['isbn', 'amazon', 'natively'];
/** The Calibre identifier each part adds ('isbn': the 読書メーター store list, see STORE_KINDS). */
export const SL_KEY: Record<SlPart, string> = {
  isbn: 'isbn',
  amazon: 'amazon_jp',
  natively: 'natively',
};

/**
 * The ids a book's 読書メーター listing's store list gives (the 'isbn' part): every one its
 * series-mates have and it lacks (2026-11-29, measured: honto 2,999, ebookjapan 3,098, U-NEXT
 * 3,121, Rakuten 1,044, BOOK☆WALKER 224 books whose own listing names the store, never written:
 * stage 4 adds store ids only from its own 読書メーター match, and the later passes that changed
 * the listing changed only the 読書メーター id).
 */
export const STORE_KINDS = [
  'isbn',
  'honto',
  'ebookjapan',
  'unext',
  'rakuten',
  'bookwalker',
] as const;

/** The stores as the page names them. */
export const STORE_LABELS: Record<string, string> = {
  isbn: 'ISBN',
  honto: 'honto',
  ebookjapan: 'ebookjapan',
  unext: 'U-NEXT',
  rakuten: 'Rakuten',
  bookwalker: 'BOOK☆WALKER',
};

/** A row's found ids: the store list part keeps them as JSON (a run before kept the ISBN alone). */
export function storeValues(part: SlPart, value: string | null): Record<string, string> {
  if (!value) return {};
  if (part !== 'isbn') return { [SL_KEY[part]]: value };
  if (!value.startsWith('{')) return { isbn: value };
  try {
    const v = JSON.parse(value) as Record<string, unknown>;
    return Object.fromEntries(
      Object.entries(v).filter((e): e is [string, string] => typeof e[1] === 'string' && !!e[1]),
    );
  } catch {
    return {};
  }
}

/** The store list part's source: the listing id, then the kinds wanted ("123|honto,isbn"). */
export function storeSource(source: string | null): { listing: string; kinds: string[] } {
  const [listing, kinds] = (source ?? '').split('|');
  return { listing, kinds: kinds ? kinds.split(',').filter(Boolean) : ['isbn'] };
}

export const SL_SPOT_SIZE = 50;
export const SL_SPOT_MAX_WRONG = 0;
/** Behind the daily arrivals, the stages and the other passes (shared ids -3, ratings -5). */
export const SL_PRIORITY = -4;

const SLICE_MS = 25;
const SERIES_CHUNK = 200;
const ROWS = 200;
/** A request the site kept refusing: put back in line after 10 min, doubled, at most 2 h, 6 times. */
const RETRY_MS = 10 * 60_000;
const RETRY_MAX_MS = 2 * 3600_000;
const TRIES = 6;
const ANALYSIS_PREFIX = 'series-links:';
export const slAnalysisId = (run: number): string => `${ANALYSIS_PREFIX}${run}`;
/**
 * One pipeline P2: the daily pass (the series a new-arrivals run's books are in) keeps its rows
 * under the key `<library>#new` and its changes under `series-links:new:<run>`.
 */
export const SL_NEW_KEY = '#new';
const NEW_PREFIX = `${ANALYSIS_PREFIX}new:`;
/**
 * The rules' version: a run records the one it was made under, On after its passed spot check
 * records it as approved, and the daily pass writes only while the approved version is today's.
 * tests/pipeline-links.test.ts pins the rule files.
 */
export const SL_RULES_VERSION = 4;

const PROOF_LABELS: Record<ProofKind, string> = {
  bookwalker: 'BOOK☆WALKER id',
  isbn: 'ISBN',
  amazon: 'Amazon id',
};

/**
 * The book's saved Amazon record is another translation's (2026-12-20: 「カラマーゾフの兄弟 1」, the
 * file グーテンベルク21's 北垣信行訳, holds 光文社古典新訳文庫's Amazon id, ISBN and 読書メーター
 * listing, and was to get that edition's BOOK☆WALKER page from the listing's store list): the
 * record credits a translator, the file's own pages credit a translation (訳), and neither they
 * nor Calibre's authors name anyone the record credits as translator. Null when not so. Such a
 * book gets nothing from its listing's store list; a hold only.
 */
export function otherTranslation(
  f: Pick<LinkFacts, 'amazon' | 'own' | 'calibre'> | null,
): string | null {
  if (!f?.amazon) return null;
  const translators = f.amazon.authors.filter((_, i) => /訳/u.test(f.amazon!.roles[i] ?? ''));
  if (!translators.length) return null;
  // Compared as names are everywhere here (old and new character forms, spacing, kana size).
  const text = foldName([...f.own, ...f.calibre.authors].join('\n'));
  if (!text.includes('訳')) return null;
  return translators.some((t) => foldName(t) !== '' && text.includes(foldName(t)))
    ? null
    : translators.join('、');
}
/** What forRun answers while its turn's slice is used up (the run's loop comes back). */
export const SL_PASS_MORE = 'more';
const NEVER_ANSWERED = 'The site never answered';
/** The Natively part's holds of a volume it picked (the proposal still hears that pick). */
const NAT_UNPROVEN = 'Its Natively page names no ISBN or Amazon id the book holds';
const NAT_OTHER_FORM =
  'The Natively page is the other form of this work; the book’s tags don’t say which it is';

export interface SlProgress {
  run: number;
  libraryId: string | null;
  phase: SlPhase;
  /** select: the last series id read; ask/propose: the last row's key. */
  cursor: string;
  startedAt: number | null;
  phaseStartedAt: number | null;
  /** natively: absent in a run made before cleanup.db 48. */
  select: { series: number; totalSeries: number; isbn: number; amazon: number; natively?: number };
  ask: { asked: number; answered: number; total: number };
  /** Rows by part and state once decided. */
  outcomes: Record<string, number>;
  propose: {
    done: number;
    proposed: number;
    held: number;
    nothing: number;
    yours: number;
    undone: number;
  };
  spot: { drawnAt: number | null; size: number };
  write: { rebuilt: boolean; batches: string[]; waiting: string | null; finishedAt: number | null };
  times: Record<string, number>;
  longestStepMs: number;
  finishedAt: number | null;
  /** The rules' version the run was made under (SL_RULES_VERSION). */
  rules?: number | null;
  /** The daily pass: the run's books. */
  scope?: string[] | null;
  /** The daily pass: the series (the reader's index's ids) its books are in, each read whole. */
  seriesIds?: number[];
}

export function emptySlProgress(run = 1, libraryId: string | null = null): SlProgress {
  return {
    run,
    libraryId,
    phase: 'select',
    cursor: '',
    startedAt: null,
    phaseStartedAt: null,
    select: { series: 0, totalSeries: 0, isbn: 0, amazon: 0, natively: 0 },
    ask: { asked: 0, answered: 0, total: 0 },
    outcomes: {},
    propose: { done: 0, proposed: 0, held: 0, nothing: 0, yours: 0, undone: 0 },
    spot: { drawnAt: null, size: 0 },
    write: { rebuilt: false, batches: [], waiting: null, finishedAt: null },
    times: {},
    longestStepMs: 0,
    finishedAt: null,
  };
}

export interface SlState {
  libraryId: string;
  mode: SlMode;
  progress: SlProgress;
  updatedAt: number;
}

export interface SeriesLinksDeps {
  db: Database.Database;
  /** ttsu.db (the reader's index of Calibre). */
  main: Database.Database | null;
  analysis: Stage4Analysis;
  queue: FetchQueue;
  batches: Stage2Batches;
  libraryId: string;
  /** The daily pass (one pipeline P2): only the series of a new-arrivals run's books (forRun). */
  scoped?: boolean;
  /** Stage 4's analysis, one-time passes and AI check are done (its evidence is final). */
  stage4Done: () => boolean;
  /** Why a write must wait now (a batch open, stages 1-3 writing, the safety checks), else null. */
  writeWait: (libraryId: string) => string | null;
  log?: (m: string) => void;
}

export type SlStep = 'more' | 'wait' | 'idle';

interface BookRow {
  calibre_uuid: string;
  calibre_id: number;
  part: SlPart;
  state: string;
  series_id: number;
  source: string | null;
  request_id: number | null;
  tries: number;
  value: string | null;
  natively: string | null;
  how: string | null;
  why: string | null;
  title: string | null;
}

/** A new link as the page shows it. */
export interface SlLinkView {
  uuid: string;
  calibreId: number;
  part: SlPart;
  state: string;
  value: string | null;
  natively: string | null;
  why: string | null;
  /** The store's own title for the link (Amazon's entry), when there is one. */
  storeTitle: string | null;
  title: string | null;
  series: string | null;
  number: number | null;
  proposal: string | null;
}

/** The draw's order: a fixed hash of the run, the book and the part. */
export function slSpotOrderKey(run: number, uuid: string, part: string): string {
  return createHash('sha256').update(`sl-spot:${run}:${uuid}:${part}`).digest('hex');
}

/** The identifiers a book has once `add` is added (only keys it has none of). */
export function idsWith(
  current: Record<string, string>,
  add: Record<string, string>,
): { ids: Record<string, string>; added: Record<string, string> } {
  const ids: Record<string, string> = { ...current };
  const added: Record<string, string> = {};
  for (const [k, v] of Object.entries(add))
    if (v && !ids[k]) {
      ids[k] = v;
      added[k] = v;
    }
  return { ids, added };
}

/** A 13-digit ISBN from a store list's value, else null. */
export function cleanIsbn(v: string | null | undefined): string | null {
  if (!v) return null;
  const d = isbnDigits(v);
  return /^97[89]\d{10}$/.test(d) ? d : null;
}

export class SeriesLinksPass {
  private readonly db: Database.Database;
  private readonly lib: string;
  /** Ids against the book's kind of edition (wrong-volume/id-kind.ts). */
  private readonly kinds: IdKinds;

  /** The key of the pass's own rows (state, books, spot): the library, or the daily pass's. */
  private readonly key: string;
  private readonly scoped: boolean;
  /**
   * The daily pass asks at the daily arrivals' own priority and gives a site that keeps refusing
   * 3 tries (10 + 20 minutes): the run goes on, and the series is read again with the next run.
   */
  private readonly prio: number;
  private readonly tries: number;

  constructor(private readonly deps: SeriesLinksDeps) {
    this.db = deps.db;
    this.lib = deps.libraryId;
    this.scoped = deps.scoped === true;
    this.key = this.scoped ? `${this.lib}${SL_NEW_KEY}` : this.lib;
    this.prio = this.scoped ? 0 : SL_PRIORITY;
    this.tries = this.scoped ? 3 : TRIES;
    this.kinds = new IdKinds(deps.db, deps.queue);
  }

  // ------------------------------------------------------------ state

  state(): SlState {
    this.db
      .prepare(`INSERT OR IGNORE INTO series_links_state (library_id, updated_at) VALUES (?, 0)`)
      .run(this.key);
    const r = this.db
      .prepare('SELECT * FROM series_links_state WHERE library_id = ?')
      .get(this.key) as { mode: SlMode; progress_json: string; updated_at: number };
    const stored = JSON.parse(r.progress_json) as Partial<SlProgress>;
    return {
      libraryId: this.lib,
      mode: r.mode,
      progress: stored.phase ? { ...emptySlProgress(), ...stored } : emptySlProgress(),
      updatedAt: r.updated_at,
    };
  }

  private save(p: SlProgress): void {
    this.db
      .prepare(`INSERT OR IGNORE INTO series_links_state (library_id, updated_at) VALUES (?, 0)`)
      .run(this.key);
    this.db
      .prepare(
        'UPDATE series_links_state SET progress_json = ?, updated_at = ? WHERE library_id = ?',
      )
      .run(JSON.stringify(p), Date.now(), this.key);
  }

  private aid(run: number): string {
    return this.scoped ? `${NEW_PREFIX}${run}` : slAnalysisId(run);
  }

  /** The rules' version the user passed a whole-library spot check under (null = none yet). */
  approvedRules(): number | null {
    const r = this.db
      .prepare('SELECT approved_rules AS v FROM series_links_state WHERE library_id = ?')
      .get(this.lib) as { v: number | null } | undefined;
    return r?.v ?? null;
  }

  /** Off / Preview / On. On only after the spot check passed. */
  setMode(mode: SlMode): void {
    if (this.scoped) throw new Error('The daily pass follows the card’s setting');
    if (mode === 'on' && !this.spotPassed() && !this.emptyLook())
      throw new Error('On needs the spot check first: every one of its links marked, none wrong');
    this.state();
    this.db
      .prepare('UPDATE series_links_state SET mode = ?, updated_at = ? WHERE library_id = ?')
      .run(mode, Date.now(), this.lib);
    // The spot check passed for a run made under today's rules (or its look left nothing to
    // write and nothing waiting): they are the approved ones.
    if (mode === 'on' && this.state().progress.rules === SL_RULES_VERSION) this.approve();
    this.deps.log?.(`Store links in a series: ${mode === 'analyse' ? 'Preview' : mode}`);
  }

  private approve(): void {
    this.db
      .prepare('UPDATE series_links_state SET approved_rules = ? WHERE library_id = ?')
      .run(SL_RULES_VERSION, this.lib);
  }

  /**
   * The card's whole-library look, made under today's rules, ended with no link listed and none
   * waiting behind another open change: it stands in for the spot check (pipeline/empty-look.ts).
   */
  emptyLook(): boolean {
    if (this.scoped) return false;
    return isEmptyLook(this.state().progress, SL_RULES_VERSION, this.spotCounts().size);
  }

  /** A new run from the start (books added or changed since). Refused while writing. */
  again(): void {
    if (this.scoped) throw new Error('The daily pass runs with each new-arrivals run');
    const p = this.state().progress;
    if (p.phase === 'write') throw new Error('The links are being written: wait for that to end');
    this.startRun(emptySlProgress(p.run + 1, this.lib));
    this.deps.log?.('Store links in a series: looking again from the start');
  }

  private startRun(fresh: SlProgress): void {
    const db = this.db;
    fresh.rules = SL_RULES_VERSION;
    db.transaction(() => {
      // The card's new run withdraws the daily pass's open changes too; the daily pass only its own.
      db.prepare(
        `DELETE FROM proposed_changes WHERE stage = 4 AND field = 'identifiers' AND library_id = ?
           AND analysis_id LIKE '${this.scoped ? NEW_PREFIX : ANALYSIS_PREFIX}%' AND state = 'proposed' AND batch_id IS NULL`,
      ).run(this.lib);
      db.prepare('DELETE FROM series_links_books WHERE library_id = ?').run(this.key);
      db.prepare('DELETE FROM series_links_spot WHERE library_id = ?').run(this.key);
      this.save(fresh);
    })();
  }

  /** One step of the pass; 'idle' when there is nothing to do now, 'wait' on the requests. */
  async step(): Promise<SlStep> {
    const st = this.state();
    if (st.mode === 'off' || !this.deps.main) return 'idle';
    // The daily pass works only on a run's series (forRun), stage 4's own run finished or not.
    if (this.scoped ? !st.progress.scope : !this.deps.stage4Done()) return 'idle';
    const p = st.progress;
    if (!this.scoped && p.libraryId !== this.lib) {
      this.startRun(emptySlProgress(p.run + (p.libraryId ? 1 : 0), this.lib));
      return 'more';
    }
    if (p.phase === 'done') return 'idle';
    p.startedAt ??= Date.now();
    p.phaseStartedAt ??= Date.now();
    const phase = p.phase;
    // Read before the step is timed: the snapshot (stage 4's own, once per change) and, in slices,
    // stage 3's answers and the title index (the shared-id guard, the link rules).
    if (phase === 'select' || phase === 'decide' || phase === 'propose') {
      this.deps.analysis.loadSnapshot(this.lib);
      await this.deps.analysis.prepareSharedIds(this.lib);
    }
    const t = performance.now();
    let r: SlStep;
    try {
      r = await this.phaseStep(st, p);
    } finally {
      const ms = performance.now() - t;
      p.times[phase] = (p.times[phase] ?? 0) + ms;
      if (phase !== 'write' && ms > p.longestStepMs) p.longestStepMs = Math.round(ms);
      this.save(p);
    }
    return r;
  }

  private next(p: SlProgress, phase: SlPhase): void {
    this.deps.log?.(`Store links in a series: ${p.phase} done; ${phase} next`);
    p.phase = phase;
    p.cursor = '';
    p.phaseStartedAt = Date.now();
    if (phase === 'done') p.finishedAt = Date.now();
  }

  private async phaseStep(st: SlState, p: SlProgress): Promise<SlStep> {
    switch (p.phase) {
      case 'select':
        return this.selectStep(p);
      case 'ask':
        return this.askStep(p);
      case 'decide':
        return this.decideStep(p);
      case 'propose':
        return this.proposeStep(st, p);
      case 'spot':
        return this.spotStep(st, p);
      case 'write':
        return this.writeStep(st, p);
      default:
        return 'idle';
    }
  }

  // ------------------------------------------------------------ select

  private isYours(uuid: string): boolean {
    return !!this.db
      .prepare(
        `SELECT 1 FROM user_fields WHERE library_id = ? AND calibre_uuid = ? AND field = 'identifiers'`,
      )
      .get(this.lib, uuid);
  }

  private selectStep(p: SlProgress): SlStep {
    const main = this.deps.main!;
    if (p.cursor === '' && p.select.series === 0)
      p.select.totalSeries = this.scoped
        ? (p.seriesIds ?? []).length
        : (main.prepare('SELECT COUNT(*) AS n FROM series').get() as { n: number }).n;
    const after = p.cursor ? Number(p.cursor) : -1;
    // The daily pass: only the series its books are in (each read whole, as the card does).
    const series = this.scoped
      ? (p.seriesIds ?? []).filter((id) => id > after).slice(0, SERIES_CHUNK)
      : (
          main
            .prepare(`SELECT id FROM series WHERE id > ? ORDER BY id LIMIT ${SERIES_CHUNK}`)
            .all(after) as { id: number }[]
        ).map((r) => r.id);
    if (!series.length) {
      p.ask.total = (
        this.db
          .prepare(`SELECT COUNT(*) AS n FROM series_links_books WHERE library_id = ?`)
          .get(this.key) as { n: number }
      ).n;
      this.next(p, 'ask');
      return 'more';
    }
    // One series at a time, the join forced from the series' books to their sources (the
    // planner otherwise walked every present source of the library first: 30 s for 200 series
    // on the NAS, 2026-11-29), until the slice's time is spent.
    const booksOf = main.prepare(
      `SELECT b.id AS bid, bs.calibre_uuid AS u, bs.calibre_id AS cid
       FROM books b INDEXED BY books_series CROSS JOIN book_sources bs INDEXED BY book_sources_book
         ON bs.book_id = b.id
       WHERE b.series_id = ? AND bs.kind = 'calibre' AND bs.library_id = ?
         AND bs.missing_at IS NULL AND bs.calibre_uuid IS NOT NULL`,
    );
    const put = this.db.prepare(
      `INSERT OR IGNORE INTO series_links_books (library_id, calibre_uuid, calibre_id, part, state, series_id, source, updated_at)
       VALUES (?, ?, ?, ?, 'open', ?, ?, ?)`,
    );
    const a = this.deps.analysis;
    const t0 = performance.now();
    for (const [ix, sid] of series.entries()) {
      // At least one a step, however slow the step's start was.
      if (ix > 0 && performance.now() - t0 > SLICE_MS) break;
      p.cursor = String(sid);
      p.select.series++;
      const list = booksOf.all(sid, this.lib) as { bid: string; u: string; cid: number }[];
      if (list.length < 2) continue;
      const ids = new Map<string, Record<string, string>>();
      const bph = list.map(() => '?').join(', ');
      for (const r of main
        .prepare(
          `SELECT book_id, type, value FROM book_identifiers WHERE book_id IN (${bph})
             AND type IN (${[...STORE_KINDS, 'amazon_jp', 'bookmeter', 'natively'].map((k) => `'${k}'`).join(', ')})`,
        )
        .all(...list.map((b) => b.bid)) as { book_id: string; type: string; value: string }[])
        (ids.get(r.book_id) ?? ids.set(r.book_id, {}).get(r.book_id)!)[r.type] = r.value;
      const has = (k: string) => list.some((b) => ids.get(b.bid)?.[k]);
      // The Natively series a series-mate's stored page names (read only where a book lacks it).
      const natSeries =
        has('natively') && list.some((b) => !ids.get(b.bid)?.natively)
          ? this.nativelySeriesFrom(
              list.map((b) => ids.get(b.bid)?.natively).filter((x): x is string => !!x),
            )
          : null;
      const now = Date.now();
      this.db.transaction(() => {
        for (const b of list) {
          const own = ids.get(b.bid) ?? {};
          const want = STORE_KINDS.filter((k) => has(k) && !own[k]);
          if (want.length && own.bookmeter && !this.isYours(b.u)) {
            put.run(this.key, b.u, b.cid, 'isbn', sid, `${own.bookmeter}|${want.join(',')}`, now);
            p.select.isbn++;
          }
          if (has('amazon_jp') && !own.amazon_jp && !this.isYours(b.u)) {
            const ev = a.loadOnline(this.lib, b.u);
            if (ev && (ev.amazon.standin || !ev.amazon.asked) && ev.query?.title) {
              put.run(
                this.key,
                b.u,
                b.cid,
                'amazon',
                sid,
                `${ev.query.title} ${ev.query.author}`.trim(),
                now,
              );
              p.select.amazon++;
            }
          }
          if (natSeries && !own.natively && !this.isYours(b.u)) {
            put.run(this.key, b.u, b.cid, 'natively', sid, natSeries, now);
            p.select.natively = (p.select.natively ?? 0) + 1;
          }
        }
      })();
    }
    return 'more';
  }

  // ------------------------------------------------------------ ask

  private askStep(p: SlProgress): SlStep {
    const db = this.db;
    const t0 = performance.now();
    // New rows: their requests (a list or search read before is answered at once).
    const open = db
      .prepare(
        `SELECT calibre_uuid, part, source FROM series_links_books
         WHERE library_id = ? AND state = 'open' LIMIT ${ROWS}`,
      )
      .all(this.key) as { calibre_uuid: string; part: SlPart; source: string }[];
    if (open.length) {
      const upd = db.prepare(
        `UPDATE series_links_books SET state = 'asked', request_id = ?, updated_at = ?
         WHERE library_id = ? AND calibre_uuid = ? AND part = ?`,
      );
      db.transaction(() => {
        for (const [ix, r] of open.entries()) {
          // At least one a step, however slow the step's start was.
          if (ix > 0 && performance.now() - t0 > SLICE_MS) break;
          const q = this.deps.queue.enqueue(this.request(r.part, r.source), null);
          upd.run(q.id, Date.now(), this.key, r.calibre_uuid, r.part);
          p.ask.asked++;
        }
      })();
      return 'more';
    }
    // Answered: kept for the decision; refused: put back in line (never decided from nothing).
    const rows = db
      .prepare(
        `SELECT b.calibre_uuid, b.part, b.request_id, b.tries, r.state AS rstate
         FROM series_links_books b JOIN fetch_requests r ON r.id = b.request_id
         WHERE b.library_id = ? AND b.state = 'asked' AND r.state IN ('done', 'gone', 'failed')
         LIMIT ${ROWS}`,
      )
      .all(this.key) as {
      calibre_uuid: string;
      part: SlPart;
      request_id: number;
      tries: number;
      rstate: string;
    }[];
    const set = db.prepare(
      `UPDATE series_links_books SET state = ?, tries = ?, updated_at = ?
       WHERE library_id = ? AND calibre_uuid = ? AND part = ?`,
    );
    db.transaction(() => {
      for (const [ix, r] of rows.entries()) {
        // At least one a step, however slow the step's start was.
        if (ix > 0 && performance.now() - t0 > SLICE_MS) break;
        if (r.rstate === 'failed' && r.tries + 1 < this.tries) {
          const wait = Math.min(RETRY_MAX_MS, RETRY_MS * 2 ** r.tries);
          this.deps.queue.requeue(r.request_id, this.prio, Date.now(), Date.now() + wait);
          set.run('asked', r.tries + 1, Date.now(), this.key, r.calibre_uuid, r.part);
          continue;
        }
        set.run(
          r.rstate === 'done' ? 'answered' : 'refused',
          r.tries,
          Date.now(),
          this.key,
          r.calibre_uuid,
          r.part,
        );
        p.ask.answered++;
      }
    })();
    const waiting = (
      db
        .prepare(
          `SELECT COUNT(*) AS n FROM series_links_books WHERE library_id = ? AND state = 'asked'`,
        )
        .get(this.key) as { n: number }
    ).n;
    if (waiting) return rows.length ? 'more' : 'wait';
    this.next(p, 'decide');
    return 'more';
  }

  /** A 読書メーター listing's stored store list (read before, by its key). */
  private storesAnswer(listing: string): Buffer | null {
    const r = this.db
      .prepare(
        "SELECT id FROM fetch_requests WHERE site = 'bookmeter' AND key = ? AND state = 'done'",
      )
      .get(`stores:${listing}`) as { id: number } | undefined;
    return r ? this.deps.queue.readAnswer(r.id) : null;
  }

  /** A Natively page's stored answer (a series page `series:<id>`, a book page `<id>`). */
  private nativelyAnswer(key: string): Buffer | null {
    const r = this.db
      .prepare(
        "SELECT id FROM fetch_requests WHERE site = 'natively' AND key = ? AND state = 'done'",
      )
      .get(key) as { id: number } | undefined;
    return r ? this.deps.queue.readAnswer(r.id) : null;
  }

  /** The Natively series named by the first of these Natively books whose stored page names one. */
  private nativelySeriesFrom(nativelyIds: readonly string[]): string | null {
    const q = this.db.prepare(
      "SELECT id FROM fetch_requests WHERE site = 'natively' AND key = ? AND state = 'done'",
    );
    for (const nid of nativelyIds) {
      const r = q.get(nid) as { id: number } | undefined;
      const body = r ? this.deps.queue.readAnswer(r.id) : null;
      const sid = body ? nativelySeriesOf(body.toString('utf8')) : null;
      if (sid) return sid;
    }
    return null;
  }

  private request(part: SlPart, source: string): RequestSpec {
    if (part === 'natively')
      return {
        site: 'natively',
        key: `series:${source}`,
        url: `https://learnnatively.com/series/${source}/`,
        priority: this.prio,
      };
    return part === 'isbn'
      ? {
          site: 'bookmeter',
          key: `stores:${storeSource(source).listing}`,
          url: bookmeterStoresUrl(storeSource(source).listing),
          accept: 'application/json, text/javascript, */*; q=0.01',
          priority: this.prio,
        }
      : {
          site: 'amazon-search',
          key: source,
          url: `https://www.amazon.co.jp/s?k=${pyQuote(source)}&i=digital-text`,
          priority: this.prio,
        };
  }

  // ------------------------------------------------------------ decide

  private decideStep(p: SlProgress): SlStep {
    const db = this.db;
    const rows = db
      .prepare(
        `SELECT * FROM series_links_books WHERE library_id = ? AND state IN ('answered', 'refused')
         ORDER BY series_id LIMIT ${ROWS}`,
      )
      .all(this.key) as BookRow[];
    if (!rows.length) {
      // Rows the ISBN guard sent to openBD: the ask phase settles them, then decides again.
      const waiting = (
        db
          .prepare(
            `SELECT COUNT(*) AS n FROM series_links_books WHERE library_id = ? AND state = 'asked'`,
          )
          .get(this.key) as { n: number }
      ).n;
      if (waiting) {
        p.phase = 'ask';
        return 'more';
      }
      this.tally(p);
      this.next(p, 'propose');
      return 'more';
    }
    const a = this.deps.analysis;
    a.loadSnapshot(this.lib);
    const held = (uuid: string) => a.heldElsewhere(this.lib, uuid);
    const set = db.prepare(
      `UPDATE series_links_books SET state = ?, value = ?, natively = ?, how = ?, why = ?, title = ?, updated_at = ?
       WHERE library_id = ? AND calibre_uuid = ? AND part = ?`,
    );
    const t0 = performance.now();
    // One transaction per slice: a commit per row waits on the disk each time.
    db.transaction(() => {
      for (const [ix, r] of rows.entries()) {
        // At least one a step, however slow the step's start was.
        if (ix > 0 && performance.now() - t0 > SLICE_MS) break;
        const out = (
          state: string,
          value: string | null,
          why: string | null,
          title: string | null = null,
        ) => {
          const nat = value && state === 'found' ? this.nativelyFor(r, value) : null;
          set.run(
            state,
            value,
            nat,
            state === 'found' ? 'series' : null,
            why,
            title,
            Date.now(),
            this.key,
            r.calibre_uuid,
            r.part,
          );
        };
        // The store list part waits for openBD's record of the ISBN it would add (the guard
        // below): its row's request is then openBD's, and the store list is read by its key.
        const req = r.request_id
          ? (db
              .prepare('SELECT site, state, key FROM fetch_requests WHERE id = ?')
              .get(r.request_id) as { site: string; state: string; key: string } | undefined)
          : undefined;
        const viaOpenbd = r.part === 'isbn' && req?.site === 'openbd';
        // The Natively part waits for the page of the volume it picked (the proof below): its
        // row's request is then that page's, and the series page is read by its key.
        const viaPage = r.part === 'natively' && !!req && !req.key.startsWith('series:');
        if (r.state === 'refused' && !viaOpenbd && !viaPage) {
          out('none', null, NEVER_ANSWERED);
          continue;
        }
        const body = viaOpenbd
          ? this.storesAnswer(storeSource(r.source).listing)
          : viaPage
            ? this.nativelyAnswer(`series:${r.source}`)
            : r.request_id
              ? this.deps.queue.readAnswer(r.request_id)
              : null;
        if (!body) {
          out('none', null, 'The answer could not be read');
          continue;
        }
        if (r.part === 'isbn') {
          // Every kind its series-mates have and it lacks, from its own listing's store list.
          const st = parseBookmeterStores(body) as Record<string, string | undefined>;
          const got: Record<string, string> = {};
          const heldKinds: string[] = [];
          // Never from the listing of another translation (the book's own pages name another's).
          const translator = otherTranslation(a.linkFacts(this.lib, r.calibre_uuid));
          if (translator) {
            out('none', null, `Its Amazon page is another translation (${translator} 訳)`);
            continue;
          }
          // Never from a listing that names another BOOK☆WALKER id, ISBN or Amazon id than the
          // book holds: the listing is another edition than the book's ids (2026-12-20: 「卒業
          // 桜舞う春に、また君と」 holds the 単行本版's BOOK☆WALKER id, its listing is the 文庫's,
          // and the 文庫's ISBN was to be added). More Bookmeter's two-proof rule reads it so.
          const differs = compareIds(
            a.snapshotBook(this.lib, r.calibre_uuid)?.identifiers ?? {},
            listingIds(body),
          ).differ;
          if (differs.length) {
            out(
              'none',
              null,
              `Its 読書メーター listing names another ${differs
                .map((k) => PROOF_LABELS[k])
                .join(', ')} than the book holds`,
            );
            continue;
          }
          for (const k of storeSource(r.source).kinds) {
            const v = k === 'isbn' ? cleanIsbn(st.isbn) : (st[k] ?? null);
            if (!v) continue;
            if (held(r.calibre_uuid)(k, v)) heldKinds.push(k);
            else got[k] = v;
          }
          // Never an ISBN whose own record (openBD) is another volume of the book's series
          // (Ids of another volume, wrong-volume/rules.ts): asked once, the row waits for it.
          let guardWhy: string | null = null;
          if (got.isbn) {
            const book = a.snapshotBook(this.lib, r.calibre_uuid);
            const series = book
              ? (a.calibreExtras(this.lib, book.calibreId)?.series ?? null)
              : null;
            if (book && (bookNumber(book.title, series) !== null || hasKindTag(book.tags ?? []))) {
              if (viaOpenbd && req?.state === 'done')
                absorbOpenbd(db, this.deps.queue, r.request_id!);
              const rec = openbdRecord(db, got.isbn);
              // Asked once, also for a record read before its credits were kept (cleanup.db 58).
              if (!openbdRead(db, got.isbn) && !viaOpenbd) {
                const q = this.deps.queue.enqueue(openbdRequest([got.isbn], this.prio), null);
                db.prepare(
                  `UPDATE series_links_books SET state = 'asked', request_id = ?, updated_at = ?
                   WHERE library_id = ? AND calibre_uuid = ? AND part = ?`,
                ).run(q.id, Date.now(), this.key, r.calibre_uuid, r.part);
                continue;
              }
              if (rec === undefined) {
                delete got.isbn;
                guardWhy = 'openBD never answered for its ISBN';
              } else if (rec) {
                const j = isbnMisfit(
                  {
                    title: book.title,
                    series,
                    tags: book.tags ?? [],
                    chars: readerChars(this.deps.main, this.lib, r.calibre_uuid),
                    authors: book.authors,
                    illustrators: book.illustrators ?? [],
                  },
                  rec,
                );
                if (j.verdict === 'wrong') {
                  delete got.isbn;
                  guardWhy = j.kind
                    ? `Its listing's ISBN is ${j.why} (openBD)`
                    : `Its listing's ISBN is volume ${j.recordNumber} (openBD)`;
                } else if (j.unproven) {
                  delete got.isbn;
                  guardWhy = "Its listing's ISBN is another kind of edition by its label (openBD)";
                }
              }
            }
          }
          const heldWhy = heldKinds.length
            ? `Another book holds its ${heldKinds.map((k) => STORE_LABELS[k] ?? k).join(', ')}`
            : null;
          const why = [heldWhy, guardWhy].filter(Boolean).join('; ') || null;
          if (Object.keys(got).length) out('found', JSON.stringify(got), why);
          else out('none', null, why ?? 'Its 読書メーター listing names none of them');
          continue;
        }
        if (r.part === 'natively') {
          // The only listed volume on the book's series number with its title.
          const book = a.snapshotBook(this.lib, r.calibre_uuid);
          const ex = book ? a.calibreExtras(this.lib, book.calibreId) : null;
          if (!book) {
            out('none', null, "The book is not in the reader's snapshot");
            continue;
          }
          const html = body.toString('utf8');
          // Its entries' types and credits (natively_kinds), so no entry of the other kind of
          // edition is taken: a manga series page named by a series-mate's wrong id gave the
          // light novels of 第七王子 the manga's volumes (wrong-volume/kind.ts).
          absorbNativelySeries(db, html);
          const who = this.kindOf(r.calibre_uuid);
          const all = parseNativelySeries(html);
          const items = all.filter((i) => !this.kinds.refuses(who, 'natively', i.id));
          if (all.length && !items.length) {
            out('none', null, 'The Natively series lists only the other kind of edition');
            continue;
          }
          const pick = pickNativelyItem(items, {
            title: book.title,
            series: ex?.series ?? null,
            index: ex?.seriesIndex ?? null,
          });
          if (!pick) {
            out(
              'none',
              null,
              items.length
                ? 'No one volume of the Natively series is this book'
                : 'The Natively series page lists no volumes',
            );
            continue;
          }
          // Never the other form's page for a book with no format tag yet (the kind rule above
          // judges only tagged books).
          const entryKind = nativelyKind(this.kinds.natively(pick.id)?.type ?? null);
          if (
            untaggedOtherForm(
              book.tags ?? [],
              readerChars(this.deps.main, this.lib, r.calibre_uuid),
              entryKind,
            ) ||
            pictureBookOfText(
              book.tags ?? [],
              book.authors,
              this.kinds.natively(pick.id)?.credits ?? [],
              entryKind,
            )
          ) {
            out('none', pick.id, NAT_OTHER_FORM);
            continue;
          }
          // Never another author's volume on the same number (the entry's credits, just read).
          if (nativelyOtherAuthor(book.authors, this.kinds.natively(pick.id)?.credits ?? [])) {
            out('none', pick.id, 'The Natively page is another author’s book');
            continue;
          }
          if (held(r.calibre_uuid)('natively', pick.id)) {
            out('none', pick.id, 'Another book holds this Natively page');
            continue;
          }
          // Found only with a second proof: the volume's own Natively page, asked once, names
          // an ISBN or Amazon id the book holds (natively-series.ts `nativelyPageNames`). A
          // number and a title alone also fit another edition's volume of the same number.
          const page = this.nativelyAnswer(pick.id);
          if (!page) {
            if (viaPage && req?.key === pick.id) {
              out('none', pick.id, NEVER_ANSWERED);
              continue;
            }
            const q = this.deps.queue.enqueue(
              {
                site: 'natively',
                key: pick.id,
                url: `https://learnnatively.com/book/${pick.id}/`,
                priority: this.prio,
              },
              null,
            );
            db.prepare(
              `UPDATE series_links_books SET state = 'asked', request_id = ?, tries = 0, updated_at = ?
               WHERE library_id = ? AND calibre_uuid = ? AND part = ?`,
            ).run(q.id, Date.now(), this.key, r.calibre_uuid, r.part);
            continue;
          }
          if (!nativelyPageNames(book.identifiers ?? {}, nativelyPageIds(page.toString('utf8')))) {
            out('none', pick.id, NAT_UNPROVEN);
            continue;
          }
          // Two books of the run on one page: neither takes it.
          const twin = db
            .prepare(
              `SELECT calibre_uuid FROM series_links_books WHERE library_id = ? AND part = 'natively'
                 AND state = 'found' AND value = ? AND calibre_uuid != ?`,
            )
            .get(this.key, pick.id, r.calibre_uuid) as { calibre_uuid: string } | undefined;
          // The daily pass: a book outside its series that the card's last run gave the page.
          const outside =
            !twin && this.scoped
              ? (db
                  .prepare(
                    `SELECT calibre_uuid FROM series_links_books WHERE library_id = ? AND part = 'natively'
                       AND value = ? AND calibre_uuid != ? AND (state = 'found'
                         OR why = 'Two books would take this Natively page')`,
                  )
                  .get(this.lib, pick.id, r.calibre_uuid) as { calibre_uuid: string } | undefined)
              : undefined;
          if (outside) {
            out('none', pick.id, 'Two books would take this Natively page');
            continue;
          }
          if (twin) {
            set.run(
              'none',
              pick.id,
              null,
              null,
              'Two books would take this Natively page',
              null,
              Date.now(),
              this.key,
              twin.calibre_uuid,
              'natively',
            );
            out('none', pick.id, 'Two books would take this Natively page');
            continue;
          }
          out('found', pick.id, null, pick.title);
          continue;
        }
        // Amazon: rule B on the series, the book's own search results as its list.
        const group = this.seriesFacts(r.series_id, r.calibre_uuid);
        const f = group.find((x) => x.uuid === r.calibre_uuid);
        if (!f) {
          out('none', null, 'Stage 4 has no record of the book');
          continue;
        }
        f.amazonList = parseAmazonSearch(body).filter(([id]) => KINDLE_ID.test(id));
        const entries = seriesEntries(group, 'amazon');
        const pick = seriesPick(
          linkRules(),
          f,
          entries,
          (id) => a.holdersOf(this.lib, 'amazon_jp', id).length > 0,
        );
        if (!pick)
          out(
            'none',
            null,
            f.amazonList.length ? 'No one Kindle result is this book' : 'Amazon found nothing',
          );
        else if (held(r.calibre_uuid)('amazon_jp', pick.id))
          out('none', pick.id, 'Another book holds this id');
        else if (this.kinds.titleRefused(this.kindOf(r.calibre_uuid), pick.title))
          out('none', pick.id, 'The Kindle result is the other kind of edition');
        else out('found', pick.id, null, pick.title);
      }
    })();
    return 'more';
  }

  /** The series' books as link discovery reads them (the reader's index of this Calibre series). */
  private seriesFacts(seriesId: number, uuid: string): LinkFacts[] {
    const uuids = (
      this.deps
        .main!.prepare(
          `SELECT bs.calibre_uuid AS u FROM books b INDEXED BY books_series CROSS JOIN book_sources bs
             INDEXED BY book_sources_book ON bs.book_id = b.id
           WHERE b.series_id = ? AND bs.kind = 'calibre' AND bs.library_id = ? AND bs.missing_at IS NULL`,
        )
        .all(seriesId, this.lib) as { u: string }[]
    ).map((r) => r.u);
    // The book itself as link discovery reads it; its series-mates only for what rule B reads of
    // them (their saved ids and authors, from the snapshot): stage 4's facts of every member took
    // 1 s for a long series on the NAS (2026-11-29).
    const a = this.deps.analysis;
    return uuids
      .map((u): LinkFacts | null => {
        if (u === uuid) return a.linkFacts(this.lib, u);
        const b = a.snapshotBook(this.lib, u);
        if (!b) return null;
        const ex = a.calibreExtras(this.lib, b.calibreId);
        return {
          uuid: u,
          calibreId: b.calibreId,
          decided: {
            t: b.title,
            au: b.authors,
            se: ex?.series ?? null,
            ix: ex?.seriesIndex ?? null,
            fmt: null,
          },
          calibre: {
            title: b.title,
            authors: b.authors,
            series: ex?.series ?? null,
            index: ex?.seriesIndex ?? null,
            ids: { ...b.identifiers },
          },
          opfTitle: null,
          own: [b.title],
          amazonRejected: null,
          amazon: null,
          amazonList: [],
          ranobedb: null,
          ranobedbList: [],
          bookwalker: null,
          bookwalkerList: [],
        };
      })
      .filter((f): f is LinkFacts => !!f);
  }

  private nativelyFor(r: BookRow, value: string): string | null {
    if (r.part === 'natively') return null;
    const ids = this.deps.analysis.snapshotBook(this.lib, r.calibre_uuid)?.identifiers ?? {};
    if (ids.natively) return null;
    const nat =
      r.part === 'isbn'
        ? this.deps.analysis.nativelyId(
            ids.amazon_jp ?? null,
            storeValues('isbn', value).isbn ?? ids.isbn ?? null,
          )
        : this.deps.analysis.nativelyId(value, ids.isbn ?? null);
    // Never a Natively page of the other kind of edition (runs 1-2 found the manga's by a comic
    // ISBN the book held).
    return nat && !this.kinds.refuses(this.kindOf(r.calibre_uuid), 'natively', nat) ? nat : null;
  }

  /** The book's kind of edition and people, as the kind rule reads them. */
  private kindOf(uuid: string): IdKindBook {
    const book = this.deps.analysis.snapshotBook(this.lib, uuid);
    return {
      kind: book ? bookKind(book.tags ?? [], readerChars(this.deps.main, this.lib, uuid)) : null,
      authors: book?.authors ?? [],
      illustrators: book?.illustrators ?? [],
    };
  }

  private tally(p: SlProgress): void {
    const out: Record<string, number> = {};
    for (const r of this.db
      .prepare(
        `SELECT part, state, COUNT(*) AS n FROM series_links_books WHERE library_id = ? GROUP BY part, state`,
      )
      .all(this.key) as { part: string; state: string; n: number }[])
      out[`${r.part}:${r.state}`] = r.n;
    p.outcomes = out;
  }

  // ------------------------------------------------------------ propose

  /**
   * The book's identifiers change under the pass's analysis id, from the reader's current
   * snapshot (only keys it has none of). Its earlier open row is replaced. Held while another
   * identifiers change of the book is open; never for a book whose identifiers are the user's,
   * nor after the user undid one of this pass's.
   */
  proposeOne(
    run: number,
    uuid: string,
  ): 'proposed' | 'held' | 'nothing' | 'yours' | 'undone' | 'gone' | 'written' {
    const db = this.db;
    const lib = this.lib;
    const found = db
      .prepare(
        `SELECT part, value, natively FROM series_links_books WHERE library_id = ? AND calibre_uuid = ? AND state = 'found'`,
      )
      .all(this.key, uuid) as { part: SlPart; value: string; natively: string | null }[];
    const book = this.deps.analysis.snapshotBook(lib, uuid);
    const aid = this.aid(run);
    const rows = db
      .prepare(
        `SELECT id, state, analysis_id FROM proposed_changes INDEXED BY proposed_changes_book
         WHERE library_id = ? AND calibre_uuid = ? AND field = 'identifiers'`,
      )
      .all(lib, uuid) as { id: number; state: string; analysis_id: string | null }[];
    const mine = rows.filter((r) => r.analysis_id === aid);
    const dropMine = () => {
      for (const m of mine)
        if (m.state === 'proposed')
          db.prepare(
            'DELETE FROM proposed_changes WHERE id = ? AND state = ? AND batch_id IS NULL',
          ).run(m.id, 'proposed');
    };
    if (!found.length || !book) {
      dropMine();
      return 'gone';
    }
    if (mine.some((m) => m.state === 'applied' || m.state === 'queued')) return 'written';
    const ours = (r: { analysis_id: string | null }) =>
      (r.analysis_id ?? '').startsWith(ANALYSIS_PREFIX);
    const setOutcome = db.prepare(
      `UPDATE series_links_books SET proposed = ?, outcome = ?, updated_at = ?
       WHERE library_id = ? AND calibre_uuid = ? AND state = 'found'`,
    );
    if (rows.some((r) => ours(r) && r.state === 'undone')) {
      dropMine();
      setOutcome.run(0, 'undone', Date.now(), this.key, uuid);
      return 'undone';
    }
    const other = rows.some(
      (r) => r.analysis_id !== aid && (r.state === 'proposed' || r.state === 'queued'),
    );
    const add: Record<string, string> = {};
    // A Natively id from the series page and one from a new ISBN/ASIN that disagree: neither.
    const nat = new Set<string>();
    for (const f of found) {
      const v = storeValues(f.part, f.value);
      if (v.natively) nat.add(v.natively);
      if (f.natively) nat.add(f.natively);
      delete v.natively;
      Object.assign(add, v);
    }
    // The volume the series page gave that its own page did not prove is never added, and it
    // still speaks against another id (as it did while it was added by its number alone).
    const unproven = db
      .prepare(
        `SELECT value FROM series_links_books WHERE library_id = ? AND calibre_uuid = ?
           AND part = 'natively' AND state = 'none' AND value IS NOT NULL AND why IN (?, ?, ?)`,
      )
      .get(this.key, uuid, NAT_UNPROVEN, NAT_OTHER_FORM, NEVER_ANSWERED) as
      | { value: string }
      | undefined;
    if (unproven && nat.size) nat.add(unproven.value);
    if (nat.size === 1) add.natively = [...nat][0];
    const { ids, added } = idsWith(book.identifiers, add);
    const now = Date.now();
    let out: 'proposed' | 'held' | 'nothing' | 'yours' = 'proposed';
    db.transaction(() => {
      dropMine();
      if (this.isYours(uuid)) out = 'yours';
      else if (!Object.keys(added).length) out = 'nothing';
      else if (other) out = 'held';
      if (out !== 'proposed') {
        setOutcome.run(0, out, now, this.key, uuid);
        return;
      }
      db.prepare(
        `INSERT INTO proposed_changes (stage, library_id, calibre_id, calibre_uuid, field, old_json, new_json, source,
           evidence_json, class, review_reason, state, analysis_id, created_at, updated_at)
         VALUES (4, ?, ?, ?, 'identifiers', ?, ?, 'series-links', ?, 'auto', NULL, 'proposed', ?, ?, ?)`,
      ).run(
        lib,
        book.calibreId,
        uuid,
        JSON.stringify(book.identifiers),
        JSON.stringify(ids),
        JSON.stringify({ added }),
        aid,
        now,
        now,
      );
      setOutcome.run(1, 'proposed', now, this.key, uuid);
    })();
    return out;
  }

  private proposeChunk(p: SlProgress): boolean {
    const rows = this.db
      .prepare(
        `SELECT DISTINCT calibre_uuid FROM series_links_books
         WHERE library_id = ? AND state = 'found' AND calibre_uuid > ? ORDER BY calibre_uuid LIMIT ${ROWS}`,
      )
      .all(this.key, p.cursor) as { calibre_uuid: string }[];
    if (p.cursor === '')
      p.propose = { done: 0, proposed: 0, held: 0, nothing: 0, yours: 0, undone: 0 };
    if (!rows.length) return false;
    this.deps.analysis.loadSnapshot(this.lib);
    const t0 = performance.now();
    // One transaction per slice (each book's own is a savepoint inside it).
    this.db.transaction(() => {
      for (const [ix, r] of rows.entries()) {
        // At least one a step, however slow the step's start was.
        if (ix > 0 && performance.now() - t0 > SLICE_MS) break;
        p.cursor = r.calibre_uuid;
        p.propose.done++;
        const o = this.proposeOne(p.run, r.calibre_uuid);
        if (o === 'proposed' || o === 'held' || o === 'nothing' || o === 'yours' || o === 'undone')
          p.propose[o]++;
      }
    })();
    return true;
  }

  private proposeStep(st: SlState, p: SlProgress): SlStep {
    if (this.proposeChunk(p)) return 'more';
    // The daily pass has no spot check of its own: it writes under the card's approved rules,
    // else only lists.
    if (this.scoped) this.next(p, p.propose.proposed > 0 && st.mode === 'on' ? 'write' : 'done');
    else {
      this.next(p, p.propose.proposed > 0 ? 'spot' : 'done');
      // An On card whose look under today's rules left nothing: the rules are the approved ones.
      if (st.mode === 'on' && isEmptyLook(p, SL_RULES_VERSION, this.spotCounts().size)) {
        this.approve();
        this.deps.log?.('Store links in a series: the look listed nothing; its rules are approved');
      }
    }
    return 'more';
  }

  // ------------------------------------------------------------ the spot check

  private spotStep(st: SlState, p: SlProgress): SlStep {
    if (p.spot.drawnAt === null) {
      this.drawSpot(p);
      return 'more';
    }
    if (st.mode === 'on' && this.spotPassed()) {
      this.next(p, 'write');
      return 'more';
    }
    return 'idle';
  }

  /** Draws the spot check's links from those proposed, across ISBN and Amazon. */
  drawSpot(p: SlProgress): void {
    const db = this.db;
    const rows = db
      .prepare(
        `SELECT calibre_uuid, part FROM series_links_books WHERE library_id = ? AND state = 'found' AND proposed = 1`,
      )
      .all(this.key) as { calibre_uuid: string; part: SlPart }[];
    const by: Record<string, { calibre_uuid: string; part: SlPart }[]> = {};
    for (const r of rows) (by[r.part] ??= []).push(r);
    const shares = sidSpotShares(
      Object.fromEntries(Object.entries(by).map(([s, v]) => [s, v.length])),
      SL_SPOT_SIZE,
    );
    const put = db.prepare(
      `INSERT OR REPLACE INTO series_links_spot (library_id, calibre_uuid, part, position, verdict, decided_at)
       VALUES (?, ?, ?, ?, NULL, NULL)`,
    );
    let pos = 0;
    db.transaction(() => {
      db.prepare('DELETE FROM series_links_spot WHERE library_id = ?').run(this.key);
      for (const s of Object.keys(by).sort()) {
        const pick = by[s]
          .map((x) => ({ x, k: slSpotOrderKey(p.run, x.calibre_uuid, x.part) }))
          .sort((a, b) => (a.k < b.k ? -1 : a.k > b.k ? 1 : 0))
          .slice(0, shares[s] ?? 0);
        for (const { x } of pick) put.run(this.key, x.calibre_uuid, x.part, pos++);
      }
    })();
    p.spot.drawnAt = Date.now();
    p.spot.size = pos;
    this.deps.log?.(`Store links in a series: the spot check is ready (${pos} links)`);
  }

  spotCounts(): { size: number; right: number; wrong: number; open: number } {
    const rows = this.db
      .prepare(
        'SELECT verdict, COUNT(*) AS n FROM series_links_spot WHERE library_id = ? GROUP BY verdict',
      )
      .all(this.key) as { verdict: string | null; n: number }[];
    const n = (v: string | null) => rows.find((r) => r.verdict === v)?.n ?? 0;
    const size = rows.reduce((a, r) => a + r.n, 0);
    return { size, right: n('right'), wrong: n('wrong'), open: n(null) };
  }

  /** Every link of the spot check marked and none wrong. */
  spotPassed(): boolean {
    const c = this.spotCounts();
    return c.size > 0 && c.open === 0 && c.wrong <= SL_SPOT_MAX_WRONG;
  }

  setVerdict(uuid: string, part: string, verdict: 'right' | 'wrong' | null): void {
    const st = this.state();
    if (st.progress.phase === 'write' || st.progress.phase === 'done')
      throw new Error('The spot check is closed: its links are being written or were written');
    const r = this.db
      .prepare(
        'UPDATE series_links_spot SET verdict = ?, decided_at = ? WHERE library_id = ? AND calibre_uuid = ? AND part = ?',
      )
      .run(verdict, verdict ? Date.now() : null, this.key, uuid, part);
    if (r.changes === 0) throw new Error('Not one of the spot check’s links');
    if (st.mode === 'on' && !this.spotPassed()) this.setMode('analyse');
  }

  // ------------------------------------------------------------ writing (On)

  private async writeStep(st: SlState, p: SlProgress): Promise<SlStep> {
    if (st.mode !== 'on') return 'idle';
    if (!p.write.rebuilt) {
      if (this.proposeChunk(p)) return 'more';
      p.write.rebuilt = true;
      p.cursor = '';
      return 'more';
    }
    const wait = this.deps.writeWait(this.lib);
    if (wait) {
      p.write.waiting = wait;
      return 'wait';
    }
    const r = await this.deps.batches.plan(this.lib, { analysisId: this.aid(p.run) });
    if (r.batch) {
      p.write.batches.push(r.batch.id);
      p.write.waiting = 'A batch is being applied';
      this.deps.log?.(`Store links in a series: batch ${r.batch.id} planned`);
      return 'wait';
    }
    if (r.reason && !/nothing/i.test(r.reason)) {
      p.write.waiting = r.reason;
      return 'wait';
    }
    p.write.waiting = null;
    p.write.finishedAt = Date.now();
    this.next(p, 'done');
    return 'more';
  }

  // ------------------------------------------------------------ the page

  /** The pass's state for the card (counts, the bar, the spot check). */
  status(): {
    mode: SlMode;
    progress: SlProgress;
    proposals: Record<string, number>;
    spot: { size: number; right: number; wrong: number; open: number; passed: boolean };
    emptyLook: boolean;
    bar: { phase: SlPhase; done: number; total: number | null } | null;
    rules: { version: number; approved: number | null };
    /** False while the whole-library look waits for stage 4 (as the other cards send it). */
    stage4Done: boolean;
  } {
    const st = this.state();
    const p = st.progress;
    // From the counts cleanup.db 49's triggers keep (its proposals are stage 4's identifiers; by
    // library and analysis alone it once read every row of the library's proposals, 4.9-10.6 s on
    // the NAS every card poll). Only the states it has, as before.
    const proposals: Record<string, number> = {};
    for (const [state, n] of Object.entries(
      proposalCountsByState(this.db, {
        library: this.lib,
        stage: 4,
        analysis: this.aid(p.run),
        fields: ['identifiers'],
        states: ['proposed', 'queued', 'applied', 'kept', 'skipped', 'undone'],
      }),
    ))
      if (n > 0) proposals[state] = n;
    const c = this.spotCounts();
    const bar =
      p.phase === 'select'
        ? { phase: p.phase, done: p.select.series, total: p.select.totalSeries || null }
        : p.phase === 'ask'
          ? { phase: p.phase, done: p.ask.answered, total: p.ask.total || null }
          : p.phase === 'write'
            ? {
                phase: p.phase,
                done: proposals.applied ?? 0,
                total:
                  (proposals.applied ?? 0) + (proposals.proposed ?? 0) + (proposals.queued ?? 0),
              }
            : null;
    return {
      mode: st.mode,
      progress: p,
      proposals,
      spot: { ...c, passed: this.spotPassed() },
      emptyLook: this.emptyLook(),
      bar,
      rules: { version: SL_RULES_VERSION, approved: this.approvedRules() },
      stage4Done: this.deps.stage4Done(),
    };
  }

  // ------------------------------------------------------------ the daily run's pass

  /**
   * The daily pass for a new-arrivals run: every series one of the run's books is in (with those
   * of books it listed before and never wrote, and those a site never answered for last time)
   * read whole as the card's run reads it, then written (`write`: the card is On and today's
   * rules are the approved ones) or left listed. Returns why the run must wait, 'more' while its
   * turn's slice is used up, or null when this run's part is done.
   */
  async forRun(run: number, uuids: string[], write: boolean): Promise<string | null> {
    if (!this.scoped) throw new Error('forRun is the daily pass’s');
    const main = this.deps.main;
    if (!main) return null;
    const st = this.state();
    if (st.progress.run !== run || !st.progress.scope) {
      if (st.progress.phase === 'write' && st.progress.scope)
        return 'An earlier run’s links are being written';
      const listed = (
        this.db
          .prepare(
            `SELECT DISTINCT calibre_uuid AS u FROM proposed_changes
             WHERE stage = 4 AND field = 'identifiers' AND library_id = ?
               AND analysis_id LIKE '${NEW_PREFIX}%' AND state = 'proposed' AND batch_id IS NULL`,
          )
          .all(this.lib) as { u: string }[]
      ).map((r) => r.u);
      const unanswered = (
        this.db
          .prepare(
            `SELECT DISTINCT calibre_uuid AS u FROM series_links_books WHERE library_id = ? AND why = ?`,
          )
          .all(this.key, NEVER_ANSWERED) as { u: string }[]
      ).map((r) => r.u);
      const fresh = emptySlProgress(run, this.lib);
      fresh.scope = [...new Set([...uuids, ...listed, ...unanswered])].sort();
      fresh.seriesIds = (
        main
          .prepare(
            `SELECT DISTINCT b.series_id AS id FROM book_sources bs JOIN books b ON b.id = bs.book_id
             WHERE bs.kind = 'calibre' AND bs.library_id = ? AND bs.missing_at IS NULL
               AND b.series_id IS NOT NULL
               AND bs.calibre_uuid IN (SELECT value FROM json_each(?)) ORDER BY b.series_id`,
          )
          .all(this.lib, JSON.stringify(fresh.scope)) as { id: number }[]
      ).map((r) => r.id);
      this.startRun(fresh);
    }
    const mode: SlMode = write ? 'on' : 'analyse';
    if (this.state().mode !== mode)
      this.db
        .prepare('UPDATE series_links_state SET mode = ?, updated_at = ? WHERE library_id = ?')
        .run(mode, Date.now(), this.key);
    const t0 = performance.now();
    for (;;) {
      const r = await this.step();
      const p = this.state().progress;
      if (p.phase === 'done') return null;
      if (r === 'wait')
        return p.phase === 'write'
          ? (p.write.waiting ?? 'Writing the links')
          : 'Waiting for the stores’ answers (Bookmeter, Amazon, Natively)';
      if (r === 'idle') return null;
      if (performance.now() - t0 > 200) return SL_PASS_MORE;
    }
  }

  /** The daily pass as the card shows it: its last run and what it listed or wrote. */
  daily(): {
    run: number | null;
    phase: SlPhase;
    books: number;
    listed: number;
    written: number;
    waiting: string | null;
  } {
    const p = this.state().progress;
    const counts = proposalCountsByPrefix(this.db, {
      library: this.lib,
      stage: 4,
      prefix: NEW_PREFIX,
      field: 'identifiers',
      states: ['proposed', 'queued', 'applied'],
    });
    return {
      run: p.scope ? p.run : null,
      phase: p.phase,
      books: p.scope?.length ?? 0,
      listed: (counts.proposed ?? 0) + (counts.queued ?? 0),
      written: counts.applied ?? 0,
      waiting: p.phase === 'write' ? p.write.waiting : null,
    };
  }

  /** New links (state 'found') or the rest, a page at a time, with the books' titles. */
  listLinks(
    part: SlPart | null,
    found: boolean,
    offset: number,
    limit: number,
  ): { total: number; items: SlLinkView[] } {
    const where = `library_id = ? AND ${found ? "state = 'found'" : "state != 'found'"}${part ? ' AND part = ?' : ''}${search.book('calibre_uuid')}`;
    const args: unknown[] = part ? [this.key, part] : [this.key];
    const total = (
      listDb(this.db)
        .prepare(`SELECT COUNT(*) AS n FROM series_links_books WHERE ${where}`)
        .get(...args) as { n: number }
    ).n;
    const rows = listDb(this.db)
      .prepare(
        `SELECT * FROM series_links_books WHERE ${where} ORDER BY series_id, calibre_id LIMIT ? OFFSET ?`,
      )
      .all(...args, limit, offset) as (BookRow & { outcome: string | null })[];
    return { total, items: rows.map((r) => this.view(r)) };
  }

  listSpot(): (SlLinkView & { verdict: string | null })[] {
    const rows = this.db
      .prepare(
        `SELECT b.*, s.verdict FROM series_links_spot s JOIN series_links_books b
           ON b.library_id = s.library_id AND b.calibre_uuid = s.calibre_uuid AND b.part = s.part
         WHERE s.library_id = ? ORDER BY s.position`,
      )
      .all(this.key) as (BookRow & { outcome: string | null; verdict: string | null })[];
    return rows.map((r) => ({ ...this.view(r), verdict: r.verdict }));
  }

  private view(r: BookRow & { outcome?: string | null }): SlLinkView {
    const b = this.deps.analysis.snapshotBook(this.lib, r.calibre_uuid);
    const ex = b ? this.deps.analysis.calibreExtras(this.lib, b.calibreId) : null;
    return {
      uuid: r.calibre_uuid,
      calibreId: r.calibre_id,
      part: r.part,
      state: r.state,
      value: r.value,
      natively: r.natively,
      why: r.why,
      storeTitle: r.title,
      title: b?.title ?? null,
      series: ex?.series ?? null,
      number: ex?.seriesIndex ?? null,
      proposal: r.outcome ?? null,
    };
  }
}
