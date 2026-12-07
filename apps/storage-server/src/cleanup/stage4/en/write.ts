/**
 * English books part E: an English library's stage 4 On. Part D's changes (the AI check changes
 * none: ai-decide.ts version 2) become stage-4 proposals under their own analysis (`en4:<run>`),
 * the store ids of the spot check are drawn from them, and On writes them through stage 4's
 * field batches (stage2-batches.ts, as the Japanese stage 4).
 *
 *   propose  every decided book's changes against Calibre now (en4_books.changes_json, made from
 *            the snapshot read last): title, authors and series as part D's guard made them
 *            (automatic or review); the store ids it adds (ISBN, Amazon US, Goodreads) as one
 *            identifiers change per book. Never an id another book of the library holds, nor one
 *            the run would give to two books, nor one of a kind the gate paused, nor a value an
 *            Undo took back (those go to review or are left out, counted). An id Calibre holds
 *            another value of stays review (part D). Proposed again whenever part D or the AI
 *            check decided again, or the pauses changed; only proposals not in a batch are
 *            replaced.
 *   spot     `en4.spotSize` (50) of the ids added automatically to unlabeled books, drawn in turn
 *            across Amazon US, Goodreads and ISBN in a fixed order; the user marks each. A drawn
 *            id stays drawn (with its mark) while it is still the one proposed.
 *   write    On only with every id of the spot check marked and none wrong: stage 4's planner
 *            with this run's analysis (the checks against Calibre now, the long-name fit, the
 *            cross-book hold, the field pauses).
 */
import { createHash } from 'node:crypto';
import type Database from 'better-sqlite3';
import { AMAZON_US } from '../../en/stage2-rules';
import { getSettings } from '../../settings';
import { listFieldPauses } from '../../stage2-gate';
import type { BatchRow } from '../../batches';
import { getStage, updateStage } from '../../stages';
import { labeledEnBooks } from './ai-gate';
import type { EnStage4, En4Change } from './analysis';
import type { EnDecisions } from './rules';
import { to13 } from './parse';
import { ON_RUN_ANALYSIS } from '../../arrivals/held-books';

const STAGE = 4;
const progressKey = 'en4write';

/** The store id kinds stage 4 adds, by part D's field name. */
export const EN4_ID_KINDS = { isbn: 'isbn', asin: AMAZON_US, goodreads: 'goodreads' } as const;
type IdField = keyof typeof EN4_ID_KINDS;
const isIdField = (f: string): f is IdField => f in EN4_ID_KINDS;

export interface En4WriteProgress {
  /** The proposals' analysis id (`en4:<library>:<n>`). */
  analysisId: string;
  /** What it was proposed from: part D's and the AI check's finish times and the pauses. */
  source: string;
  proposedAt: number;
  books: number;
  /** Proposals by field, automatic and review. */
  auto: Record<string, number>;
  review: Record<string, number>;
  /** Store ids left out or sent to review, by why. */
  held: {
    elsewhere: number;
    twice: number;
    paused: number;
    undone: number;
    series?: number;
    /** Changes of a field that is yours: skipped at once, never written. */
    yours?: number;
  };
}

export interface En4SpotItem {
  uuid: string;
  calibreId: number | null;
  kind: string;
  value: string;
  position: number;
  verdict: 'right' | 'wrong' | null;
  title: string;
  authors: string[];
  url: string;
  from: string | null;
}

export interface En4WriteDeps {
  db: Database.Database;
  libraryId: string;
  en4: EnStage4;
  /** Part E's AI check: done (and not due again) before anything is proposed. */
  aiDone: () => boolean;
  plan: (
    libraryId: string,
    opts: { analysisId: string },
  ) => Promise<{ batch: BatchRow | null; reason: string | null }>;
  log?: (m: string) => void;
}

/** Each kind's page, for the spot check. */
export function en4IdUrl(kind: string, value: string): string {
  if (kind === AMAZON_US) return `https://www.amazon.com/dp/${encodeURIComponent(value)}`;
  if (kind === 'goodreads')
    return `https://www.goodreads.com/book/show/${encodeURIComponent(value)}`;
  return `https://openlibrary.org/isbn/${encodeURIComponent(value)}`;
}

const idKey = (kind: string, value: string) =>
  `${kind}\n${kind === 'isbn' ? to13(value) || value : value.trim().toLowerCase()}`;

/** "Name [n]" (part D's series change) as Calibre's series and number. */
export function seriesValue(s: string): { name: string; index: number | null } | null {
  const m = /^(.*) \[(.*)\]$/su.exec(s);
  if (!m || !m[1]) return null;
  const n = m[2] === '' ? null : Number(m[2]);
  return { name: m[1], index: n === null || Number.isFinite(n) ? n : null };
}

export interface En4ProposalRow {
  uuid: string;
  calibreId: number;
  field: 'title' | 'authors' | 'series' | 'identifiers';
  old: unknown;
  new: unknown;
  source: string;
  evidence: Record<string, unknown>;
  auto: boolean;
  why: string | null;
}

/**
 * The proposals of one book (pure): part D's changes as stage 4's fields. `held(kind, value)`
 * says why an id is not added automatically (another book holds it, the run gives it to two
 * books, its kind is paused, an Undo took it back), or null.
 */
/** A stored record of part D (en4_books.heard_json), as far as the series guard reads it. */
export interface En4HeardRecord {
  record?: { source?: string; series?: string; number?: string | number; title?: string };
}

/** A series name with its spelling forms folded (case, "Series", "Light Novel", a leading "The"). */
function foldSeries(s: string): string {
  return s
    .normalize('NFKC')
    .toLowerCase()
    .replace(/[’']/g, "'")
    .replace(/\((light novels?|manga)\)/g, ' ')
    .replace(/\blight novels?\b/g, ' ')
    .replace(/\bseries\b/g, ' ')
    .replace(/^\s*the\s+/, '')
    .replace(/[^a-z0-9']+/g, ' ')
    .trim();
}

const AMAZON_TITLE_SERIES = /\(([^()]+?),? (?:Book|Volume|Vol\.?|Part) ([0-9.]+)\)\s*$/i;

/**
 * The series guard of stage 4 On (the user's choice at the rehearsal, "Amazon disagrees"): a
 * series is held to review when Amazon's page or Amazon's own title ("(X Book N)") names another
 * series or another number than the decided one. Goodreads alone never holds it (numbers follow
 * Amazon). Returns why, or null.
 */
export function amazonSeriesDoubt(
  name: string,
  index: number | null,
  heard: readonly En4HeardRecord[],
): string | null {
  const key = foldSeries(name);
  for (const h of heard) {
    const r = h.record;
    if (!r || (r.source !== 'amazon-dp' && r.source !== 'amazon-search')) continue;
    const said: [string, string | number | undefined][] = [];
    if (r.series) said.push([r.series, r.number]);
    const m = AMAZON_TITLE_SERIES.exec(r.title ?? '');
    if (m) said.push([m[1], m[2]]);
    for (const [n, num] of said) {
      if (foldSeries(n) !== key) return `Amazon names the series ${n}`;
      if (num !== undefined && num !== '' && index !== null && Number(num) !== index)
        return `Amazon numbers it ${num}`;
    }
  }
  return null;
}

export function en4Proposals(
  book: {
    uuid: string;
    calibreId: number;
    identifiers: Record<string, string>;
    authorsNow: string[];
  },
  changes: readonly En4Change[],
  decisions: EnDecisions | null,
  held: (kind: string, value: string) => { why: string; leaveOut: boolean } | null,
  heard: readonly En4HeardRecord[] = [],
): {
  rows: En4ProposalRow[];
  held: { kind: string; value: string; why: string }[];
  seriesHeld: boolean;
} {
  const rows: En4ProposalRow[] = [];
  const heldIds: { kind: string; value: string; why: string }[] = [];
  let seriesHeld = false;
  const added: Record<string, string> = {};
  const from: Record<string, string> = {};
  for (const c of changes) {
    if (c.field === 'title')
      rows.push({
        uuid: book.uuid,
        calibreId: book.calibreId,
        field: 'title',
        old: c.old,
        new: c.new,
        source: `en4:${c.from}`,
        evidence: { from: c.from },
        auto: !c.review,
        why: c.review ? c.why : null,
      });
    else if (c.field === 'authors') {
      // The decided list (a name may hold " & "); part D's guard value is its joined form.
      const list =
        decisions?.authors && decisions.authors.authors.join(' & ') === c.new
          ? decisions.authors.authors
          : c.new.split(' & ');
      rows.push({
        uuid: book.uuid,
        calibreId: book.calibreId,
        field: 'authors',
        old: book.authorsNow,
        new: list,
        source: `en4:${c.from}`,
        evidence: { from: c.from },
        auto: !c.review,
        why: c.review ? c.why : null,
      });
    } else if (c.field === 'series') {
      const v = seriesValue(c.new);
      if (!v) continue;
      const doubt = c.review ? null : amazonSeriesDoubt(v.name, v.index, heard);
      if (doubt) seriesHeld = true;
      rows.push({
        uuid: book.uuid,
        calibreId: book.calibreId,
        field: 'series',
        old: c.old ? seriesValue(c.old) : null,
        new: v,
        source: `en4:${c.from}`,
        evidence: { from: c.from },
        auto: !c.review && !doubt,
        why: c.review ? c.why : doubt,
      });
    } else if (isIdField(c.field)) {
      const kind = EN4_ID_KINDS[c.field];
      if (c.review) {
        // Another value in Calibre: review, alone (never with the automatic additions).
        rows.push({
          uuid: book.uuid,
          calibreId: book.calibreId,
          field: 'identifiers',
          old: book.identifiers,
          new: { ...book.identifiers, [kind]: c.new },
          source: `en4:${c.from}`,
          evidence: { replaced: { [kind]: c.new }, from: { [kind]: c.from } },
          auto: false,
          why: c.why,
        });
        continue;
      }
      const h = held(kind, c.new);
      if (h) {
        heldIds.push({ kind, value: c.new, why: h.why });
        if (!h.leaveOut)
          rows.push({
            uuid: book.uuid,
            calibreId: book.calibreId,
            field: 'identifiers',
            old: book.identifiers,
            new: { ...book.identifiers, [kind]: c.new },
            source: `en4:${c.from}`,
            evidence: { added: { [kind]: c.new }, from: { [kind]: c.from } },
            auto: false,
            why: h.why,
          });
        continue;
      }
      added[kind] = c.new;
      from[kind] = c.from;
    }
  }
  if (Object.keys(added).length)
    rows.push({
      uuid: book.uuid,
      calibreId: book.calibreId,
      field: 'identifiers',
      old: book.identifiers,
      new: { ...book.identifiers, ...added },
      source: `en4:${Object.values(from).join(',')}`,
      evidence: { added, from },
      auto: true,
      why: null,
    });
  return { rows, held: heldIds, seriesHeld };
}

/** The spot check's draw (pure): in turn across the kinds, each kind in a fixed hashed order. */
export function drawEn4Spot(
  candidates: readonly { uuid: string; kind: string; value: string }[],
  size: number,
  seed: string,
): { uuid: string; kind: string; value: string }[] {
  const order = (c: { uuid: string; kind: string }) =>
    createHash('sha256').update(`${seed}:${c.uuid}:${c.kind}`).digest('hex');
  const kinds = [AMAZON_US, 'goodreads', 'isbn'];
  const by = kinds.map((k) =>
    candidates
      .filter((c) => c.kind === k)
      .map((c) => ({ c, o: order(c) }))
      .sort((a, b) => (a.o < b.o ? -1 : a.o > b.o ? 1 : 0))
      .map((x) => x.c),
  );
  const out: { uuid: string; kind: string; value: string }[] = [];
  for (let i = 0; out.length < size && by.some((l) => i < l.length); i++)
    for (const l of by) if (i < l.length && out.length < size) out.push(l[i]);
  return out;
}

export class En4Write {
  constructor(private readonly deps: En4WriteDeps) {}

  private get db(): Database.Database {
    return this.deps.db;
  }

  private get lib(): string {
    return this.deps.libraryId;
  }

  progress(): En4WriteProgress | null {
    const st = getStage(this.db, this.lib, STAGE);
    const p = (st.progress as Record<string, unknown> | null)?.[progressKey] as
      | En4WriteProgress
      | undefined;
    return p && p.analysisId ? p : null;
  }

  private save(w: En4WriteProgress): void {
    const st = getStage(this.db, this.lib, STAGE);
    updateStage(this.db, this.lib, STAGE, {
      progress: { ...(st.progress ?? {}), [progressKey]: w } as Record<string, unknown>,
    });
  }

  /** What the proposals are made from now; null while part D or the AI check has work. */
  private sourceNow(): string | null {
    const p = this.deps.en4.progress();
    if (!p || p.phase !== 'done' || this.deps.en4.needsWork() || !this.deps.aiDone()) return null;
    const st = getStage(this.db, this.lib, STAGE).progress as Record<string, unknown> | null;
    const ai = st?.en4ai as { finishedAt?: number | null } | undefined;
    const pauses = listFieldPauses(this.db, this.lib, STAGE)
      .map((x) => x.field)
      .sort()
      .join(',');
    return `${p.finishedAt ?? 0}|${ai?.finishedAt ?? 0}|${pauses}`;
  }

  /** Whether the proposals are due (part D and the AI check done, and decided since). */
  needsPropose(): boolean {
    const src = this.sourceNow();
    return src !== null && this.progress()?.source !== src;
  }

  /** Whether proposals of the current decisions are there (On may plan them). */
  ready(): boolean {
    const src = this.sourceNow();
    return src !== null && this.progress()?.source === src;
  }

  /** The proposals of every decided book, made again (proposals in a batch are left alone). */
  async propose(): Promise<En4WriteProgress | null> {
    const source = this.sourceNow();
    if (source === null) return null;
    await this.deps.en4.readBooks();
    const prev = this.progress();
    const n = prev ? Number(prev.analysisId.split(':').pop()) + 1 : 1;
    const analysisId = `en4:${this.lib}:${Number.isFinite(n) ? n : 1}`;
    const { held, out } = this.proposalsOf(null);
    const now = Date.now();
    const insert = this.db.prepare(
      `INSERT INTO proposed_changes (stage, library_id, calibre_id, calibre_uuid, field, old_json, new_json, source,
         evidence_json, class, review_reason, state, analysis_id, created_at, updated_at)
       VALUES (4, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'proposed', ?, ?, ?)`,
    );
    const w: En4WriteProgress = {
      analysisId,
      source,
      proposedAt: now,
      books: new Set(out.map((r) => r.uuid)).size,
      auto: {},
      review: {},
      held,
    };
    this.db.transaction(() => {
      this.db
        .prepare(
          `DELETE FROM proposed_changes WHERE stage = 4 AND library_id = ? AND state = 'proposed'
             AND batch_id IS NULL AND analysis_id LIKE 'en4:%'`,
        )
        .run(this.lib);
      for (const r of out)
        insert.run(
          this.lib,
          r.calibreId,
          r.uuid,
          r.field,
          JSON.stringify(r.old ?? null),
          JSON.stringify(r.new),
          r.source,
          JSON.stringify(r.evidence),
          r.auto ? 'auto' : 'review',
          r.why,
          analysisId,
          now,
          now,
        );
      // The counts as the rows stand: a field that is yours turns its rows to skipped at the insert
      // (cleanup.db's user-field triggers), never written, so they are counted apart.
      w.auto = {};
      w.review = {};
      w.held.yours = 0;
      const books = new Set<string>();
      for (const r of this.db
        .prepare(
          `SELECT calibre_uuid, field, class, state FROM proposed_changes
             WHERE stage = 4 AND library_id = ? AND analysis_id = ?`,
        )
        .all(this.lib, analysisId) as {
        calibre_uuid: string;
        field: string;
        class: string;
        state: string;
      }[]) {
        if (r.state === 'skipped') {
          w.held.yours++;
          continue;
        }
        const t = r.class === 'auto' ? w.auto : w.review;
        t[r.field] = (t[r.field] ?? 0) + 1;
        books.add(r.calibre_uuid);
      }
      w.books = books.size;
      this.save(w);
      this.drawSpot(analysisId);
    })();
    this.deps.log?.(
      `English stage 4: ${out.length} changes proposed on ${w.books} books (${Object.values(w.auto).reduce((a, x) => a + x, 0)} automatic)`,
    );
    return w;
  }

  /**
   * The proposals of the decided books (pure over the stored decisions): the library's (`only`
   * null: every decided book but those an arrivals run hasn't finished with, and no field an
   * arrivals run's change of the book still holds open) or an arrivals run's own books (part I).
   * The guards are the same for both: an id another book holds, one the decisions would give to
   * two books (every decided book of the library counted, the run's and the library's), a kind
   * the gate paused, one an Undo took back.
   */
  private proposalsOf(only: ReadonlySet<string> | null): {
    held: En4WriteProgress['held'];
    out: En4ProposalRow[];
  } {
    const paused = new Set(listFieldPauses(this.db, this.lib, STAGE).map((x) => x.field));
    const holders = this.deps.en4.identifierHolders();
    const undone = this.undoneIds();
    const heldBooks = only ? new Set<string>() : (this.deps.en4.heldBooks?.() ?? new Set<string>());
    const books = this.db
      .prepare(
        `SELECT calibre_uuid, calibre_id, decision_json, changes_json, heard_json FROM en4_books
         WHERE library_id = ? AND state = 'decided' AND changes_json IS NOT NULL ORDER BY calibre_id`,
      )
      .all(this.lib) as {
      calibre_uuid: string;
      calibre_id: number;
      decision_json: string | null;
      changes_json: string;
      heard_json: string | null;
    }[];
    // The ids the decisions would add automatically, by value: one given to two books goes to
    // neither.
    const runIds = new Map<string, Set<string>>();
    const parsed = books.map((b) => ({
      b,
      changes: JSON.parse(b.changes_json) as En4Change[],
      decisions: b.decision_json ? (JSON.parse(b.decision_json) as EnDecisions) : null,
      heard: b.heard_json ? (JSON.parse(b.heard_json) as En4HeardRecord[]) : [],
    }));
    for (const { b, changes } of parsed)
      for (const c of changes)
        if (isIdField(c.field) && !c.review) {
          const k = idKey(EN4_ID_KINDS[c.field], c.new);
          let s = runIds.get(k);
          if (!s) runIds.set(k, (s = new Set()));
          s.add(b.calibre_uuid);
        }
    const pauseOf: Record<string, string> = {
      [AMAZON_US]: 'asin',
      goodreads: 'goodreads',
      isbn: 'isbn',
    };
    // The fields an arrivals run's change still holds open (proposed or queued): never proposed
    // by the library beside it (its run writes it, or a later On run once its field resumes).
    const openArrivals = new Set(
      only
        ? []
        : (
            this.db
              .prepare(
                `SELECT calibre_uuid, field FROM proposed_changes INDEXED BY proposed_changes_counts
                 WHERE stage = 4 AND library_id = ? AND state IN ('proposed', 'queued')
                   AND analysis_id LIKE 'arrivals:%' AND ${ON_RUN_ANALYSIS}`,
              )
              .all(this.lib) as { calibre_uuid: string; field: string }[]
          ).map((r) => `${r.calibre_uuid}\n${r.field}`),
    );
    const held = { elsewhere: 0, twice: 0, paused: 0, undone: 0, series: 0 };
    const out: En4ProposalRow[] = [];
    for (const { b, changes, decisions, heard } of parsed) {
      if (only ? !only.has(b.calibre_uuid) : heldBooks.has(b.calibre_uuid)) continue;
      const now = this.deps.en4.calibreNow(b.calibre_uuid);
      const r = en4Proposals(
        {
          uuid: b.calibre_uuid,
          calibreId: b.calibre_id,
          identifiers: now.identifiers,
          authorsNow: now.authors,
        },
        changes,
        decisions,
        (kind, value) => {
          const k = idKey(kind, value);
          if (paused.has(pauseOf[kind])) {
            held.paused++;
            return { why: 'paused', leaveOut: true };
          }
          if (undone.has(`${b.calibre_uuid}\n${k}`)) {
            held.undone++;
            return { why: 'undone', leaveOut: true };
          }
          if ([...(holders.get(k) ?? [])].some((u) => u !== b.calibre_uuid)) {
            held.elsewhere++;
            return { why: 'Another book of the library holds this id', leaveOut: false };
          }
          if ((runIds.get(k)?.size ?? 0) > 1) {
            held.twice++;
            return { why: 'The same id would go to several books', leaveOut: false };
          }
          return null;
        },
        heard,
      );
      if (r.seriesHeld) held.series++;
      out.push(...r.rows.filter((x) => !openArrivals.has(`${x.uuid}\n${x.field}`)));
    }
    return { held, out };
  }

  /**
   * English books part I: an arrivals run's stage-4 proposals of its own books, under the run's
   * analysis (`arrivals:<run>`), with the library's guards (proposalsOf); no spot check (the
   * user's answer "As Japanese", 2026-12-07: the run's On writes them like the Japanese
   * arrivals' ids). Proposed again on each call: the run's own open proposals of these books and
   * the library's (`en4:…`) not in a batch are replaced. Returns the counts as the rows stand.
   */
  async proposeArrivals(
    uuids: readonly string[],
    analysisId: string,
  ): Promise<{
    books: number;
    auto: Record<string, number>;
    review: Record<string, number>;
    held: En4WriteProgress['held'];
  }> {
    await this.deps.en4.readBooks();
    const { held, out } = this.proposalsOf(new Set(uuids));
    const now = Date.now();
    const insert = this.db.prepare(
      `INSERT INTO proposed_changes (stage, library_id, calibre_id, calibre_uuid, field, old_json, new_json, source,
         evidence_json, class, review_reason, state, analysis_id, created_at, updated_at)
       VALUES (4, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'proposed', ?, ?, ?)`,
    );
    const del = this.db.prepare(
      `DELETE FROM proposed_changes INDEXED BY proposed_changes_book
       WHERE library_id = ? AND calibre_uuid = ? AND stage = 4 AND state = 'proposed' AND decided_by IS NULL
         AND (analysis_id = ? OR analysis_id LIKE 'en4:%')
         AND id NOT IN (SELECT change_id FROM batch_items)`,
    );
    const res = {
      books: 0,
      auto: {} as Record<string, number>,
      review: {} as Record<string, number>,
      held: { ...held, yours: 0 },
    };
    this.db.transaction(() => {
      for (const u of uuids) del.run(this.lib, u, analysisId);
      for (const r of out)
        insert.run(
          this.lib,
          r.calibreId,
          r.uuid,
          r.field,
          JSON.stringify(r.old ?? null),
          JSON.stringify(r.new),
          r.source,
          JSON.stringify(r.evidence),
          r.auto ? 'auto' : 'review',
          r.why,
          analysisId,
          now,
          now,
        );
      const books = new Set<string>();
      for (const r of this.db
        .prepare(
          `SELECT calibre_uuid, field, class, state FROM proposed_changes INDEXED BY proposed_changes_counts
             WHERE stage = 4 AND library_id = ? AND analysis_id = ? AND state IN ('proposed', 'skipped')`,
        )
        .all(this.lib, analysisId) as {
        calibre_uuid: string;
        field: string;
        class: string;
        state: string;
      }[]) {
        if (r.state === 'skipped') {
          res.held.yours++;
          continue;
        }
        const t = r.class === 'auto' ? res.auto : res.review;
        t[r.field] = (t[r.field] ?? 0) + 1;
        books.add(r.calibre_uuid);
      }
      res.books = books.size;
    })();
    this.deps.log?.(
      `English stage 4: ${out.length} changes proposed on ${res.books} new books under ${analysisId}`,
    );
    return res;
  }

  /** The ids an Undo took back from a book (`uuid\nkind\nvalue`): never added again. */
  private undoneIds(): Set<string> {
    const out = new Set<string>();
    for (const r of this.db
      .prepare(
        `SELECT calibre_uuid, evidence_json FROM proposed_changes
         WHERE stage = 4 AND library_id = ? AND field = 'identifiers' AND state = 'undone'
           AND (analysis_id LIKE 'en4:%' OR analysis_id LIKE 'arrivals:%')`,
      )
      .iterate(this.lib) as Iterable<{ calibre_uuid: string; evidence_json: string | null }>) {
      const ev = r.evidence_json
        ? (JSON.parse(r.evidence_json) as { added?: Record<string, string> })
        : {};
      for (const [k, v] of Object.entries(ev.added ?? {}))
        out.add(`${r.calibre_uuid}\n${idKey(k, v)}`);
    }
    return out;
  }

  /**
   * The spot check: the drawn ids whose value is no longer proposed automatically go (unless
   * written: those stay with their marks), and the draw is filled up to its size from the ids
   * added automatically to unlabeled books. Runs in propose's transaction.
   */
  private drawSpot(analysisId: string): void {
    const size = getSettings(this.db).en4.spotSize;
    const rows = this.db
      .prepare(
        `SELECT calibre_uuid, evidence_json FROM proposed_changes
         WHERE stage = 4 AND library_id = ? AND analysis_id = ? AND field = 'identifiers'
           AND class = 'auto' AND state = 'proposed'`,
      )
      .all(this.lib, analysisId) as { calibre_uuid: string; evidence_json: string }[];
    const proposed = new Map<string, string>();
    for (const r of rows) {
      const ev = JSON.parse(r.evidence_json) as { added?: Record<string, string> };
      for (const [k, v] of Object.entries(ev.added ?? {}))
        proposed.set(`${r.calibre_uuid}\n${k}`, v);
    }
    const written = new Set(
      (
        this.db
          .prepare(
            `SELECT calibre_uuid, evidence_json FROM proposed_changes
             WHERE stage = 4 AND library_id = ? AND field = 'identifiers'
               AND state IN ('queued', 'applied') AND analysis_id LIKE 'en4:%'`,
          )
          .all(this.lib) as { calibre_uuid: string; evidence_json: string | null }[]
      ).flatMap((r) =>
        Object.entries(
          (r.evidence_json
            ? (JSON.parse(r.evidence_json) as { added?: Record<string, string> })
            : {}
          ).added ?? {},
        ).map(([k, v]) => `${r.calibre_uuid}\n${k}\n${v}`),
      ),
    );
    const spot = this.db
      .prepare('SELECT calibre_uuid, kind, value FROM en4_spot WHERE library_id = ?')
      .all(this.lib) as { calibre_uuid: string; kind: string; value: string }[];
    const drop = this.db.prepare(
      'DELETE FROM en4_spot WHERE library_id = ? AND calibre_uuid = ? AND kind = ?',
    );
    let kept = 0;
    for (const s of spot) {
      const key = `${s.calibre_uuid}\n${s.kind}`;
      if (proposed.get(key) === s.value || written.has(`${key}\n${s.value}`)) kept++;
      else drop.run(this.lib, s.calibre_uuid, s.kind);
    }
    if (kept >= size) return;
    const labeled = new Set(
      (() => {
        const f = this.deps.en4.labelsFile();
        try {
          return f ? [...labeledEnBooks(this.db, this.lib, f).keys()] : [];
        } catch {
          return [];
        }
      })(),
    );
    const inSpot = new Set(
      (
        this.db
          .prepare('SELECT calibre_uuid, kind FROM en4_spot WHERE library_id = ?')
          .all(this.lib) as { calibre_uuid: string; kind: string }[]
      ).map((r) => `${r.calibre_uuid}\n${r.kind}`),
    );
    const candidates = [...proposed]
      .map(([key, value]) => {
        const [uuid, kind] = key.split('\n');
        return { uuid, kind, value };
      })
      .filter((c) => !labeled.has(c.uuid) && !inSpot.has(`${c.uuid}\n${c.kind}`));
    const max =
      (
        this.db
          .prepare('SELECT MAX(position) AS m FROM en4_spot WHERE library_id = ?')
          .get(this.lib) as { m: number | null }
      ).m ?? 0;
    const add = this.db.prepare(
      `INSERT INTO en4_spot (library_id, calibre_uuid, kind, value, position, verdict, decided_at)
       VALUES (?, ?, ?, ?, ?, NULL, NULL)`,
    );
    drawEn4Spot(candidates, size - kept, `${this.lib}:spot`).forEach((c, i) =>
      add.run(this.lib, c.uuid, c.kind, c.value, max + i + 1),
    );
  }

  spotCounts(): { size: number; right: number; wrong: number; open: number } {
    const rows = this.db
      .prepare('SELECT verdict, COUNT(*) AS n FROM en4_spot WHERE library_id = ? GROUP BY verdict')
      .all(this.lib) as { verdict: string | null; n: number }[];
    const c = { size: 0, right: 0, wrong: 0, open: 0 };
    for (const r of rows) {
      c.size += r.n;
      if (r.verdict === 'right') c.right += r.n;
      else if (r.verdict === 'wrong') c.wrong += r.n;
      else c.open += r.n;
    }
    return c;
  }

  /** Every id of the spot check marked and none wrong (an empty check, nothing to add, passes). */
  spotPassed(): boolean {
    if (!this.progress()) return false;
    const c = this.spotCounts();
    return c.open === 0 && c.wrong === 0;
  }

  setVerdict(uuid: string, kind: string, verdict: 'right' | 'wrong' | null): void {
    const r = this.db
      .prepare(
        'UPDATE en4_spot SET verdict = ?, decided_at = ? WHERE library_id = ? AND calibre_uuid = ? AND kind = ?',
      )
      .run(verdict, verdict ? Date.now() : null, this.lib, uuid, kind);
    if (r.changes === 0) throw new Error('Not one of the spot check’s ids');
  }

  listSpot(): En4SpotItem[] {
    const rows = this.db
      .prepare(
        `SELECT s.calibre_uuid, s.kind, s.value, s.position, s.verdict, b.calibre_id
         FROM en4_spot s LEFT JOIN en4_books b ON b.library_id = s.library_id AND b.calibre_uuid = s.calibre_uuid
         WHERE s.library_id = ? ORDER BY s.position`,
      )
      .all(this.lib) as {
      calibre_uuid: string;
      kind: string;
      value: string;
      position: number;
      verdict: 'right' | 'wrong' | null;
      calibre_id: number | null;
    }[];
    const fromOf = this.db.prepare(
      `SELECT evidence_json FROM proposed_changes WHERE stage = 4 AND library_id = ? AND calibre_uuid = ?
         AND field = 'identifiers' AND analysis_id LIKE 'en4:%' ORDER BY id DESC LIMIT 1`,
    );
    return rows.map((r) => {
      const now = this.deps.en4.calibreNow(r.calibre_uuid);
      const ev = fromOf.get(this.lib, r.calibre_uuid) as { evidence_json: string } | undefined;
      const from = ev
        ? ((JSON.parse(ev.evidence_json) as { from?: Record<string, string> }).from?.[r.kind] ??
          null)
        : null;
      return {
        uuid: r.calibre_uuid,
        calibreId: r.calibre_id,
        kind: r.kind,
        value: r.value,
        position: r.position,
        verdict: r.verdict,
        title: now.title,
        authors: now.authors,
        url: en4IdUrl(r.kind, r.value),
        from,
      };
    });
  }

  /** On: plans the next batch of this run's automatic proposals (the spot check passed). */
  async write(): Promise<{ batch: BatchRow | null; reason: string | null }> {
    const w = this.progress();
    if (!w || !this.ready()) return { batch: null, reason: 'Waiting for the proposals' };
    if (!this.spotPassed())
      return { batch: null, reason: 'Waiting for the spot check (every id marked, none wrong)' };
    return this.deps.plan(this.lib, { analysisId: w.analysisId });
  }

  /** Automatic proposals of this run still to write. */
  remaining(): number {
    const w = this.progress();
    if (!w) return 0;
    return (
      this.db
        .prepare(
          `SELECT COUNT(*) AS n FROM proposed_changes WHERE stage = 4 AND library_id = ?
             AND analysis_id = ? AND state = 'proposed' AND class = 'auto'`,
        )
        .get(this.lib, w.analysisId) as { n: number }
    ).n;
  }

  /** For the card. */
  status(): {
    progress: En4WriteProgress | null;
    spot: { size: number; right: number; wrong: number; open: number };
    spotPassed: boolean;
    remaining: number;
    written: number;
  } {
    const written = (
      this.db
        .prepare(
          `SELECT COUNT(*) AS n FROM proposed_changes WHERE stage = 4 AND library_id = ?
             AND analysis_id LIKE 'en4:%' AND state = 'applied'`,
        )
        .get(this.lib) as { n: number }
    ).n;
    return {
      progress: this.progress(),
      spot: this.spotCounts(),
      spotPassed: this.spotPassed(),
      remaining: this.remaining(),
      written,
    };
  }
}
