/**
 * Ids of another volume (plan approved by the user 2026-11-30, "Approve the plan"; measurement
 * `.tmp-e2e/sdc/wi-report.md`, rules in rules.ts): a book whose ISBN's own record (openBD, the
 * publisher's registration) is another volume of its series loses that ISBN, and the ids that
 * followed it to the same wrong volume (stage 4 looks Natively up by ISBN). Removals only; the
 * book's own ISBN comes back through Store links in a series (its 読書メーター listing's store list),
 * whose guard never adds an ISBN whose record is another volume. One pass per Calibre library with
 * its own Off / Preview / On (wrong_volume_state, cleanup.db 52).
 *
 * Phases, each resumable (cursors and rows in cleanup.db), in slices of about 25 ms:
 *   select   every book of the reader's Calibre snapshot whose ISBN can be judged: a series and a
 *            number its own title prints (a title that is the series name is 1). Books whose
 *            identifiers are the user's are never looked at.
 *   ask      openBD, one POST per 1,000 ISBNs not read before (openbd_records), behind everything
 *            else; a refused request is put back in line, never decided from nothing.
 *   decide   rules.ts judgeIsbn; for a wrong ISBN, the book's Natively, BOOK☆WALKER and Amazon ids
 *            whose own stored record prints the same wrong number (followedWrong).
 *   propose  one identifiers change per book (the keys it loses, while it still holds those
 *            values), judged again from the reader's current snapshot, under this pass's analysis
 *            id (stage 4's own On never plans them).
 *   spot     50 removals drawn across the kinds; the user marks each. On needs every one marked
 *            and none wrong.
 *   write    On only: the proposals made again from the reader's current snapshot, then written
 *            through stage 4's field batches (Undo per batch).
 *
 * Never: a book whose identifiers are the user's is touched, a change the user undid is made
 * again, an id is added, a value the book no longer holds is removed.
 */
import type Database from 'better-sqlite3';
import { createHash } from 'crypto';
import { performance } from 'perf_hooks';
import { proposalCountsByState } from '../proposal-counts';
import { idsWithout, sidSpotShares } from '../shared-ids/pass';
import type { Stage2Batches } from '../stage2-batches';
import type { Stage4Analysis } from '../stage4/analysis';
import { parseAmazonDp, parseBwDetail } from '../stage4/parse';
import type { FetchQueue } from '../stage4/queue';
import { isbn13From10 } from '../stage4/store-links';
import { absorbOpenbd, openbdRecord, openbdRequest, readerChars } from './openbd';
import type { OpenbdRecord } from './rules';
import { bookNumber, followedWrong, hasKindTag, isbnMisfit, OPENBD_BATCH } from './rules';

/** Ids a 読書メーター listing gives (its own id, its store list, and Natively found by its ISBN). */
const LISTING_KEYS = [
  'bookmeter',
  'rakuten',
  'honto',
  'ebookjapan',
  'unext',
  'bookwalker',
  'natively',
];

export type WvMode = 'off' | 'analyse' | 'on';
export const WV_PHASES = ['select', 'ask', 'decide', 'propose', 'spot', 'write', 'done'] as const;
export type WvPhase = (typeof WV_PHASES)[number];
/** The ids removed: the ISBN, and those that followed it. */
export const WV_KEYS = ['isbn', 'natively', 'bookwalker', 'amazon_jp'] as const;

export const WV_SPOT_SIZE = 50;
export const WV_SPOT_MAX_WRONG = 0;
/** Behind the daily arrivals, the stages and the other passes (store links -4, ratings -5). */
export const WV_PRIORITY = -4;

const SLICE_MS = 25;
const ROWS = 200;
/** A request openBD kept refusing: put back in line after 10 min, doubled, at most 2 h, 6 times. */
const RETRY_MS = 10 * 60_000;
const RETRY_MAX_MS = 2 * 3600_000;
const TRIES = 6;
const ANALYSIS_PREFIX = 'wrong-volume:';
export const wvAnalysisId = (run: number): string => `${ANALYSIS_PREFIX}${run}`;

/** A Calibre ISBN as a 13-digit ISBN (hyphens, spaces and ISBN-10 accepted), else null. */
export function isbn13Of(v: string | null | undefined): string | null {
  if (!v) return null;
  const d = v.replace(/[^0-9Xx]/g, '').toUpperCase();
  if (/^97[89]\d{10}$/.test(d)) return d;
  return d.length === 10 ? isbn13From10(d) : null;
}

export interface WvProgress {
  run: number;
  libraryId: string | null;
  phase: WvPhase;
  /** select: the last Calibre id read; propose: the last uuid. */
  cursor: string;
  startedAt: number | null;
  phaseStartedAt: number | null;
  select: { books: number; total: number; judgeable: number; yours: number };
  ask: { requests: number; answered: number; total: number };
  decide: { done: number; total: number };
  /** Rows by verdict once judged. */
  verdicts: Record<string, number>;
  /** Removals by key. */
  removals: Record<string, number>;
  propose: {
    done: number;
    total: number;
    proposed: number;
    held: number;
    nothing: number;
    yours: number;
    undone: number;
    changed: number;
  };
  spot: { drawnAt: number | null; size: number };
  write: { rebuilt: boolean; batches: string[]; waiting: string | null; finishedAt: number | null };
  times: Record<string, number>;
  longestStepMs: number;
  finishedAt: number | null;
}

export function emptyWvProgress(run = 1, libraryId: string | null = null): WvProgress {
  return {
    run,
    libraryId,
    phase: 'select',
    cursor: '',
    startedAt: null,
    phaseStartedAt: null,
    select: { books: 0, total: 0, judgeable: 0, yours: 0 },
    ask: { requests: 0, answered: 0, total: 0 },
    decide: { done: 0, total: 0 },
    verdicts: {},
    removals: {},
    propose: {
      done: 0,
      total: 0,
      proposed: 0,
      held: 0,
      nothing: 0,
      yours: 0,
      undone: 0,
      changed: 0,
    },
    spot: { drawnAt: null, size: 0 },
    write: { rebuilt: false, batches: [], waiting: null, finishedAt: null },
    times: {},
    longestStepMs: 0,
    finishedAt: null,
  };
}

export interface WvState {
  libraryId: string;
  mode: WvMode;
  progress: WvProgress;
  updatedAt: number;
}

export interface WrongVolumeDeps {
  db: Database.Database;
  /** ttsu.db (the reader's character counts: a book's kind is judged by its count too). */
  main: Database.Database | null;
  analysis: Stage4Analysis;
  queue: FetchQueue;
  batches: Stage2Batches;
  libraryId: string;
  /** Why a write must wait now (a batch open, stages 1-3 writing, the safety checks), else null. */
  writeWait: (libraryId: string) => string | null;
  log?: (m: string) => void;
}

export type WvStep = 'more' | 'wait' | 'idle';

interface BookRow {
  calibre_uuid: string;
  calibre_id: number;
  isbn: string;
  title: string;
  series: string;
  book_number: number;
  state: string;
  request_id: number | null;
  tries: number;
  verdict: string | null;
  record_title: string | null;
  record_number: number | null;
  why: string | null;
  removals_json: string | null;
  proposed: number;
  outcome: string | null;
}

/** A removal as the page shows it. */
export interface WvRemovalView {
  uuid: string;
  calibreId: number;
  title: string;
  series: string;
  bookNumber: number;
  isbn: string;
  recordTitle: string | null;
  recordNumber: number | null;
  why: string | null;
  removals: Record<string, string>;
  outcome: string | null;
}

/** The draw's order: a fixed hash of the run, the book and the key. */
export function wvSpotOrderKey(run: number, uuid: string, key: string): string {
  return createHash('sha256').update(`wv-spot:${run}:${uuid}:${key}`).digest('hex');
}

export class WrongVolumePass {
  private readonly db: Database.Database;
  private readonly lib: string;
  /** The snapshot's Calibre ids in order, kept while the snapshot is the same. */
  private ids: { stamp: number; list: number[] } | null = null;

  constructor(private readonly deps: WrongVolumeDeps) {
    this.db = deps.db;
    this.lib = deps.libraryId;
  }

  // ------------------------------------------------------------ state

  state(): WvState {
    this.db
      .prepare(`INSERT OR IGNORE INTO wrong_volume_state (library_id, updated_at) VALUES (?, 0)`)
      .run(this.lib);
    const r = this.db
      .prepare('SELECT * FROM wrong_volume_state WHERE library_id = ?')
      .get(this.lib) as { mode: WvMode; progress_json: string; updated_at: number };
    const stored = JSON.parse(r.progress_json) as Partial<WvProgress>;
    return {
      libraryId: this.lib,
      mode: r.mode,
      progress: stored.phase ? { ...emptyWvProgress(), ...stored } : emptyWvProgress(),
      updatedAt: r.updated_at,
    };
  }

  private save(p: WvProgress): void {
    this.db
      .prepare(`INSERT OR IGNORE INTO wrong_volume_state (library_id, updated_at) VALUES (?, 0)`)
      .run(this.lib);
    this.db
      .prepare(
        'UPDATE wrong_volume_state SET progress_json = ?, updated_at = ? WHERE library_id = ?',
      )
      .run(JSON.stringify(p), Date.now(), this.lib);
  }

  /** Off / Preview / On. On only after the spot check passed. */
  setMode(mode: WvMode): void {
    if (mode === 'on' && !this.spotPassed())
      throw new Error(
        'On needs the spot check first: every one of its removals marked, none wrong',
      );
    this.state();
    this.db
      .prepare('UPDATE wrong_volume_state SET mode = ?, updated_at = ? WHERE library_id = ?')
      .run(mode, Date.now(), this.lib);
    this.deps.log?.(`Ids of another volume: ${mode === 'analyse' ? 'Preview' : mode}`);
  }

  /** A new run from the start (books added or changed since). Refused while writing. */
  again(): void {
    const p = this.state().progress;
    if (p.phase === 'write')
      throw new Error('The removals are being written: wait for that to end');
    this.startRun(emptyWvProgress(p.run + 1, this.lib));
    this.deps.log?.('Ids of another volume: looking again from the start');
  }

  private startRun(fresh: WvProgress): void {
    const db = this.db;
    db.transaction(() => {
      db.prepare(
        `DELETE FROM proposed_changes WHERE stage = 4 AND field = 'identifiers' AND library_id = ?
           AND analysis_id LIKE '${ANALYSIS_PREFIX}%' AND state = 'proposed' AND batch_id IS NULL`,
      ).run(this.lib);
      db.prepare('DELETE FROM wrong_volume_books WHERE library_id = ?').run(this.lib);
      db.prepare('DELETE FROM wrong_volume_spot WHERE library_id = ?').run(this.lib);
      this.save(fresh);
    })();
  }

  /** One step of the pass; 'idle' when there is nothing to do now, 'wait' on the requests. */
  async step(): Promise<WvStep> {
    const st = this.state();
    if (st.mode === 'off') return 'idle';
    const p = st.progress;
    if (p.libraryId !== this.lib) {
      this.startRun(emptyWvProgress(p.run + (p.libraryId ? 1 : 0), this.lib));
      return 'more';
    }
    if (p.phase === 'done') return 'idle';
    p.startedAt ??= Date.now();
    p.phaseStartedAt ??= Date.now();
    const phase = p.phase;
    // Read before the step is timed: the reader's snapshot (stage 4's own, once per change).
    if (phase === 'select' || phase === 'decide' || phase === 'propose' || phase === 'write')
      this.deps.analysis.loadSnapshot(this.lib);
    const t = performance.now();
    let r: WvStep;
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

  private next(p: WvProgress, phase: WvPhase): void {
    this.deps.log?.(`Ids of another volume: ${p.phase} done; ${phase} next`);
    p.phase = phase;
    p.cursor = '';
    p.phaseStartedAt = Date.now();
    if (phase === 'done') p.finishedAt = Date.now();
  }

  private async phaseStep(st: WvState, p: WvProgress): Promise<WvStep> {
    switch (p.phase) {
      case 'select':
        return this.selectStep(p);
      case 'ask':
        return this.askStep(p);
      case 'decide':
        return this.decideStep(p);
      case 'propose':
        return this.proposeStep(p);
      case 'spot':
        return this.spotStep(st, p);
      case 'write':
        return this.writeStep(st, p);
      default:
        return 'idle';
    }
  }

  private isYours(uuid: string): boolean {
    return !!this.db
      .prepare(
        `SELECT 1 FROM user_fields WHERE library_id = ? AND calibre_uuid = ? AND field = 'identifiers'`,
      )
      .get(this.lib, uuid);
  }

  // ------------------------------------------------------------ select

  private snapshotIds(): number[] {
    const a = this.deps.analysis;
    const stamp = a.snapshotStamp(this.lib);
    if (this.ids?.stamp !== stamp) {
      const list = [...a.loadSnapshot(this.lib).books.keys()].sort((x, y) => x - y);
      this.ids = { stamp, list };
    }
    return this.ids.list;
  }

  private selectStep(p: WvProgress): WvStep {
    const a = this.deps.analysis;
    const ids = this.snapshotIds();
    const snap = a.loadSnapshot(this.lib);
    if (p.cursor === '') p.select.total = ids.length;
    const after = p.cursor ? Number(p.cursor) : -1;
    // The first id after the cursor (the list is sorted).
    let lo = 0;
    let hi = ids.length;
    while (lo < hi) {
      const mid = (lo + hi) >> 1;
      if (ids[mid] <= after) lo = mid + 1;
      else hi = mid;
    }
    if (lo >= ids.length) {
      p.ask.total = (
        this.db
          .prepare(`SELECT COUNT(*) AS n FROM wrong_volume_books WHERE library_id = ?`)
          .get(this.lib) as { n: number }
      ).n;
      this.next(p, 'ask');
      return 'more';
    }
    const put = this.db.prepare(
      `INSERT OR IGNORE INTO wrong_volume_books (library_id, calibre_uuid, calibre_id, isbn, title, series, book_number, state, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, 'open', ?)`,
    );
    const t0 = performance.now();
    this.db.transaction(() => {
      for (let i = lo; i < ids.length; i++) {
        if (performance.now() - t0 > SLICE_MS) break;
        const b = snap.books.get(ids[i]);
        p.cursor = String(ids[i]);
        p.select.books++;
        if (!b) continue;
        const isbn = isbn13Of(b.identifiers.isbn);
        if (!isbn) continue;
        const series = a.calibreExtras(this.lib, b.calibreId)?.series ?? null;
        const nb = bookNumber(b.title, series);
        // Judged by its volume (a series and a number its title prints) or by its kind of
        // edition (a format tag; its character count is read when it is decided).
        if ((nb === null || !series) && !hasKindTag(b.tags ?? [])) continue;
        if (this.isYours(b.uuid)) {
          p.select.yours++;
          continue;
        }
        put.run(this.lib, b.uuid, b.calibreId, isbn, b.title, series ?? '', nb ?? 0, Date.now());
        p.select.judgeable++;
      }
    })();
    return 'more';
  }

  // ------------------------------------------------------------ ask

  private askStep(p: WvProgress): WvStep {
    const db = this.db;
    const t0 = performance.now();
    // Open rows: those whose ISBN was read before are answered at once; the rest asked in one
    // POST of up to OPENBD_BATCH ISBNs.
    const open = db
      .prepare(
        `SELECT calibre_uuid, isbn FROM wrong_volume_books WHERE library_id = ? AND state = 'open'
         ORDER BY calibre_uuid LIMIT ${OPENBD_BATCH}`,
      )
      .all(this.lib) as { calibre_uuid: string; isbn: string }[];
    if (open.length) {
      const known = db.prepare('SELECT 1 FROM openbd_records WHERE isbn = ?');
      const set = db.prepare(
        `UPDATE wrong_volume_books SET state = ?, request_id = ?, updated_at = ? WHERE library_id = ? AND calibre_uuid = ?`,
      );
      const ask = open.filter((r) => !known.get(r.isbn));
      const q = ask.length
        ? this.deps.queue.enqueue(
            openbdRequest(
              ask.map((r) => r.isbn),
              WV_PRIORITY,
            ),
            null,
          )
        : null;
      if (q) p.ask.requests++;
      db.transaction(() => {
        for (const r of open)
          if (q && ask.includes(r)) set.run('asked', q.id, Date.now(), this.lib, r.calibre_uuid);
          else {
            set.run('answered', null, Date.now(), this.lib, r.calibre_uuid);
            p.ask.answered++;
          }
      })();
      return 'more';
    }
    // Answered requests: every ISBN they named into openbd_records, their rows answered;
    // refused: put back in line (never decided from nothing).
    const reqs = db
      .prepare(
        `SELECT DISTINCT b.request_id AS id, r.state AS rstate, MAX(b.tries) AS tries
         FROM wrong_volume_books b JOIN fetch_requests r ON r.id = b.request_id
         WHERE b.library_id = ? AND b.state = 'asked' AND r.state IN ('done', 'gone', 'failed')
         GROUP BY b.request_id LIMIT 20`,
      )
      .all(this.lib) as { id: number; rstate: string; tries: number }[];
    for (const r of reqs) {
      if (performance.now() - t0 > SLICE_MS) break;
      if (r.rstate === 'failed' && r.tries + 1 < TRIES) {
        const wait = Math.min(RETRY_MAX_MS, RETRY_MS * 2 ** r.tries);
        this.deps.queue.requeue(r.id, WV_PRIORITY, Date.now(), Date.now() + wait);
        db.prepare(
          `UPDATE wrong_volume_books SET tries = tries + 1, updated_at = ? WHERE library_id = ? AND request_id = ? AND state = 'asked'`,
        ).run(Date.now(), this.lib, r.id);
        continue;
      }
      const ok = r.rstate === 'done' && absorbOpenbd(db, this.deps.queue, r.id);
      const n = db
        .prepare(
          `UPDATE wrong_volume_books SET state = ?, updated_at = ? WHERE library_id = ? AND request_id = ? AND state = 'asked'`,
        )
        .run(ok ? 'answered' : 'refused', Date.now(), this.lib, r.id).changes;
      p.ask.answered += n;
    }
    const waiting = (
      db
        .prepare(
          `SELECT COUNT(*) AS n FROM wrong_volume_books WHERE library_id = ? AND state = 'asked'`,
        )
        .get(this.lib) as { n: number }
    ).n;
    if (waiting) return reqs.length ? 'more' : 'wait';
    p.decide.total = (
      db
        .prepare(
          `SELECT COUNT(*) AS n FROM wrong_volume_books WHERE library_id = ? AND state IN ('answered', 'refused')`,
        )
        .get(this.lib) as { n: number }
    ).n;
    this.next(p, 'decide');
    return 'more';
  }

  // ------------------------------------------------------------ decide

  /** The reader's character count of a book (null: not counted, or not in the reader). */
  private charsOf(uuid: string): number | null {
    return readerChars(this.deps.main, this.lib, uuid);
  }

  /** The book's ISBN against its record: another volume, or the other kind of edition. */
  private misfit(
    uuid: string,
    title: string,
    series: string | null,
    tags: readonly string[],
    rec: OpenbdRecord | null,
  ): ReturnType<typeof isbnMisfit> {
    return isbnMisfit({ title, series: series || null, tags, chars: this.charsOf(uuid) }, rec);
  }

  /** The ids added in the same applied identifiers change that added this ISBN. */
  private addedWithIsbn(uuid: string, isbn: string | undefined): Record<string, string> {
    if (!isbn) return {};
    for (const r of this.db
      .prepare(
        `SELECT old_json, new_json FROM proposed_changes INDEXED BY proposed_changes_book
         WHERE library_id = ? AND calibre_uuid = ? AND field = 'identifiers' AND state = 'applied'
         ORDER BY created_at, id`,
      )
      .all(this.lib, uuid) as { old_json: string | null; new_json: string | null }[]) {
      const o = JSON.parse(r.old_json ?? '{}') as Record<string, string>;
      const n = JSON.parse(r.new_json ?? '{}') as Record<string, string>;
      if (n.isbn === isbn && o.isbn !== isbn)
        return Object.fromEntries(Object.entries(n).filter(([k, v]) => o[k] !== v));
    }
    return {};
  }

  /** The title of an id's own stored record (Natively's page, BOOK☆WALKER's, Amazon's). */
  private idRecordTitle(key: string, value: string): string | null {
    if (key === 'natively') {
      const r = this.db
        .prepare('SELECT title FROM natively_books WHERE natively_id = ?')
        .get(value) as { title: string | null } | undefined;
      return r?.title ?? null;
    }
    const site = key === 'bookwalker' ? 'bookwalker' : key === 'amazon_jp' ? 'amazon-dp' : null;
    if (!site) return null;
    const reqKey = site === 'bookwalker' ? `https://bookwalker.jp/de${value}/` : value;
    const r = this.db
      .prepare(`SELECT id FROM fetch_requests WHERE site = ? AND key = ? AND state = 'done'`)
      .get(site, reqKey) as { id: number } | undefined;
    const body = r ? this.deps.queue.readAnswer(r.id) : null;
    if (!body) return null;
    try {
      const t = site === 'bookwalker' ? parseBwDetail(body).title : parseAmazonDp(body).title;
      // A copy, so the page it was cut from isn't kept alive by it.
      return t ? Buffer.from(t, 'utf8').toString('utf8') : null;
    } catch {
      return null;
    }
  }

  private decideStep(p: WvProgress): WvStep {
    const db = this.db;
    const rows = db
      .prepare(
        `SELECT * FROM wrong_volume_books WHERE library_id = ? AND state IN ('answered', 'refused')
         LIMIT ${ROWS}`,
      )
      .all(this.lib) as BookRow[];
    if (!rows.length) {
      this.tally(p);
      p.propose.total = p.verdicts.wrong ?? 0;
      this.next(p, 'propose');
      return 'more';
    }
    const a = this.deps.analysis;
    const set = db.prepare(
      `UPDATE wrong_volume_books SET state = 'judged', verdict = ?, record_title = ?, record_number = ?,
         why = ?, removals_json = ?, updated_at = ? WHERE library_id = ? AND calibre_uuid = ?`,
    );
    const t0 = performance.now();
    db.transaction(() => {
      for (const r of rows) {
        if (performance.now() - t0 > SLICE_MS) break;
        p.decide.done++;
        if (r.state === 'refused') {
          set.run(
            'unknown',
            null,
            null,
            'openBD never answered',
            null,
            Date.now(),
            this.lib,
            r.calibre_uuid,
          );
          continue;
        }
        const rec = openbdRecord(db, r.isbn);
        const book = a.snapshotBook(this.lib, r.calibre_uuid);
        const j = this.misfit(r.calibre_uuid, r.title, r.series, book?.tags ?? [], rec ?? null);
        let removals: Record<string, string> | null = null;
        if (j.verdict === 'wrong') {
          const ids = book?.identifiers ?? {};
          removals = {};
          if (ids.isbn) removals.isbn = ids.isbn;
          if (j.kind) {
            // The other kind of edition: the ids its 読書メーター listing gave in the same change
            // as the ISBN (the novel's listing on a manga, the manga's on a novel), while held.
            for (const [k, v] of Object.entries(this.addedWithIsbn(r.calibre_uuid, ids.isbn)))
              if (LISTING_KEYS.includes(k) && ids[k] === v) removals[k] = v;
          } else if (j.recordNumber !== null) {
            for (const key of ['natively', 'bookwalker', 'amazon_jp'] as const) {
              const v = ids[key];
              if (
                v &&
                followedWrong(this.idRecordTitle(key, v), r.series, j.recordNumber, r.book_number)
              )
                removals[key] = v;
            }
          }
        }
        set.run(
          j.verdict,
          rec?.title ?? null,
          j.recordNumber,
          j.why,
          removals ? JSON.stringify(removals) : null,
          Date.now(),
          this.lib,
          r.calibre_uuid,
        );
      }
    })();
    return 'more';
  }

  private tally(p: WvProgress): void {
    const v: Record<string, number> = {};
    for (const r of this.db
      .prepare(
        `SELECT verdict, COUNT(*) AS n FROM wrong_volume_books WHERE library_id = ? AND state = 'judged' GROUP BY verdict`,
      )
      .all(this.lib) as { verdict: string; n: number }[])
      v[r.verdict] = r.n;
    p.verdicts = v;
    const k: Record<string, number> = {};
    for (const r of this.db
      .prepare(
        `SELECT removals_json FROM wrong_volume_books INDEXED BY wrong_volume_books_verdict
         WHERE library_id = ? AND verdict = 'wrong'`,
      )
      .all(this.lib) as { removals_json: string | null }[])
      for (const key of Object.keys(JSON.parse(r.removals_json ?? '{}')))
        k[key] = (k[key] ?? 0) + 1;
    p.removals = k;
  }

  // ------------------------------------------------------------ propose

  /**
   * The book's identifiers change under the pass's analysis id, from the reader's current
   * snapshot: the ISBN judged again from the book's title and series now (a book renamed since,
   * or holding another ISBN now, is left alone), the keys it loses while it still holds those
   * values. Held while another identifiers change of the book is open; never made for a book
   * whose identifiers are the user's, nor after the user undid one of this pass's.
   */
  proposeOne(
    run: number,
    uuid: string,
  ): 'proposed' | 'held' | 'nothing' | 'yours' | 'undone' | 'changed' | 'gone' | 'written' {
    const db = this.db;
    const lib = this.lib;
    const row = db
      .prepare(`SELECT * FROM wrong_volume_books WHERE library_id = ? AND calibre_uuid = ?`)
      .get(lib, uuid) as BookRow | undefined;
    const book = this.deps.analysis.snapshotBook(lib, uuid);
    const aid = wvAnalysisId(run);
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
    if (!row || row.verdict !== 'wrong' || !book) {
      dropMine();
      return 'gone';
    }
    if (mine.some((m) => m.state === 'applied' || m.state === 'queued')) return 'written';
    const ours = (r: { analysis_id: string | null }) =>
      (r.analysis_id ?? '').startsWith(ANALYSIS_PREFIX);
    const setOutcome = db.prepare(
      'UPDATE wrong_volume_books SET proposed = ?, outcome = ?, updated_at = ? WHERE library_id = ? AND calibre_uuid = ?',
    );
    if (rows.some((r) => ours(r) && r.state === 'undone')) {
      dropMine();
      setOutcome.run(0, 'undone', Date.now(), lib, uuid);
      return 'undone';
    }
    // Judged again from the book as it is now.
    const series = this.deps.analysis.calibreExtras(lib, book.calibreId)?.series ?? null;
    const now13 = isbn13Of(book.identifiers.isbn);
    const rec = now13 ? openbdRecord(db, now13) : undefined;
    const again =
      now13 === row.isbn
        ? this.misfit(uuid, book.title, series, book.tags ?? [], rec ?? null)
        : null;
    if (
      !again ||
      again.verdict !== 'wrong' ||
      again.recordNumber !== row.record_number ||
      again.why !== row.why
    ) {
      dropMine();
      setOutcome.run(0, 'changed', Date.now(), lib, uuid);
      return 'changed';
    }
    const other = rows.some(
      (r) => r.analysis_id !== aid && (r.state === 'proposed' || r.state === 'queued'),
    );
    const { ids, removed } = idsWithout(
      book.identifiers,
      JSON.parse(row.removals_json ?? '{}') as Record<string, string>,
    );
    const now = Date.now();
    let out: 'proposed' | 'held' | 'nothing' | 'yours' = 'proposed';
    db.transaction(() => {
      dropMine();
      if (this.isYours(uuid)) out = 'yours';
      else if (!removed.isbn) out = 'nothing';
      else if (other) out = 'held';
      if (out !== 'proposed') {
        setOutcome.run(0, out, now, lib, uuid);
        return;
      }
      db.prepare(
        `INSERT INTO proposed_changes (stage, library_id, calibre_id, calibre_uuid, field, old_json, new_json, source,
           evidence_json, class, review_reason, state, analysis_id, created_at, updated_at)
         VALUES (4, ?, ?, ?, 'identifiers', ?, ?, 'wrong-volume', ?, 'auto', NULL, 'proposed', ?, ?, ?)`,
      ).run(
        lib,
        book.calibreId,
        uuid,
        JSON.stringify(book.identifiers),
        JSON.stringify(ids),
        JSON.stringify({
          removed,
          record: row.record_title,
          recordNumber: row.record_number,
          bookNumber: row.book_number,
        }),
        aid,
        now,
        now,
      );
      setOutcome.run(1, 'proposed', now, lib, uuid);
    })();
    return out;
  }

  private proposeChunk(p: WvProgress): boolean {
    const rows = this.db
      .prepare(
        `SELECT calibre_uuid FROM wrong_volume_books INDEXED BY wrong_volume_books_verdict
         WHERE library_id = ? AND verdict = 'wrong' AND calibre_uuid > ? ORDER BY calibre_uuid LIMIT ${ROWS}`,
      )
      .all(this.lib, p.cursor) as { calibre_uuid: string }[];
    if (p.cursor === '')
      p.propose = {
        done: 0,
        total: p.verdicts.wrong ?? 0,
        proposed: 0,
        held: 0,
        nothing: 0,
        yours: 0,
        undone: 0,
        changed: 0,
      };
    if (!rows.length) return false;
    const t0 = performance.now();
    this.db.transaction(() => {
      for (const r of rows) {
        if (performance.now() - t0 > SLICE_MS) break;
        p.cursor = r.calibre_uuid;
        p.propose.done++;
        const o = this.proposeOne(p.run, r.calibre_uuid);
        if (o !== 'gone' && o !== 'written') p.propose[o]++;
      }
    })();
    return true;
  }

  private proposeStep(p: WvProgress): WvStep {
    if (this.proposeChunk(p)) return 'more';
    this.next(p, p.propose.proposed > 0 ? 'spot' : 'done');
    return 'more';
  }

  // ------------------------------------------------------------ the spot check

  private spotStep(st: WvState, p: WvProgress): WvStep {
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

  /** Draws the spot check's removals from those proposed, across the kinds. */
  drawSpot(p: WvProgress): void {
    const db = this.db;
    const rows = db
      .prepare(
        `SELECT calibre_uuid, removals_json FROM wrong_volume_books INDEXED BY wrong_volume_books_verdict
         WHERE library_id = ? AND verdict = 'wrong' AND proposed = 1`,
      )
      .all(this.lib) as { calibre_uuid: string; removals_json: string | null }[];
    const by: Record<string, { uuid: string; key: string }[]> = {};
    for (const r of rows)
      for (const key of Object.keys(JSON.parse(r.removals_json ?? '{}')))
        (by[key] ??= []).push({ uuid: r.calibre_uuid, key });
    const shares = sidSpotShares(
      Object.fromEntries(Object.entries(by).map(([s, v]) => [s, v.length])),
      WV_SPOT_SIZE,
    );
    const put = db.prepare(
      `INSERT OR REPLACE INTO wrong_volume_spot (library_id, calibre_uuid, key, position, verdict, decided_at)
       VALUES (?, ?, ?, ?, NULL, NULL)`,
    );
    let pos = 0;
    db.transaction(() => {
      db.prepare('DELETE FROM wrong_volume_spot WHERE library_id = ?').run(this.lib);
      for (const s of Object.keys(by).sort()) {
        const pick = by[s]
          .map((x) => ({ x, k: wvSpotOrderKey(p.run, x.uuid, x.key) }))
          .sort((a, b) => (a.k < b.k ? -1 : a.k > b.k ? 1 : 0))
          .slice(0, shares[s] ?? 0);
        for (const { x } of pick) put.run(this.lib, x.uuid, x.key, pos++);
      }
    })();
    p.spot.drawnAt = Date.now();
    p.spot.size = pos;
    this.deps.log?.(`Ids of another volume: the spot check is ready (${pos} removals)`);
  }

  spotCounts(): { size: number; right: number; wrong: number; open: number } {
    const rows = this.db
      .prepare(
        'SELECT verdict, COUNT(*) AS n FROM wrong_volume_spot WHERE library_id = ? GROUP BY verdict',
      )
      .all(this.lib) as { verdict: string | null; n: number }[];
    const n = (v: string | null) => rows.find((r) => r.verdict === v)?.n ?? 0;
    const size = rows.reduce((a, r) => a + r.n, 0);
    return { size, right: n('right'), wrong: n('wrong'), open: n(null) };
  }

  /** Every removal of the spot check marked and none wrong. */
  spotPassed(): boolean {
    const c = this.spotCounts();
    return c.size > 0 && c.open === 0 && c.wrong <= WV_SPOT_MAX_WRONG;
  }

  setVerdict(uuid: string, key: string, verdict: 'right' | 'wrong' | null): void {
    const st = this.state();
    if (st.progress.phase === 'write' || st.progress.phase === 'done')
      throw new Error('The spot check is closed: its removals are being written or were written');
    const r = this.db
      .prepare(
        'UPDATE wrong_volume_spot SET verdict = ?, decided_at = ? WHERE library_id = ? AND calibre_uuid = ? AND key = ?',
      )
      .run(verdict, verdict ? Date.now() : null, this.lib, uuid, key);
    if (r.changes === 0) throw new Error('Not one of the spot check’s removals');
    if (st.mode === 'on' && !this.spotPassed()) this.setMode('analyse');
  }

  // ------------------------------------------------------------ writing (On)

  private async writeStep(st: WvState, p: WvProgress): Promise<WvStep> {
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
    const r = await this.deps.batches.plan(this.lib, { analysisId: wvAnalysisId(p.run) });
    if (r.batch) {
      p.write.batches.push(r.batch.id);
      p.write.waiting = 'A batch is being applied';
      this.deps.log?.(`Ids of another volume: batch ${r.batch.id} planned`);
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

  private viewOf(r: BookRow): WvRemovalView {
    return {
      uuid: r.calibre_uuid,
      calibreId: r.calibre_id,
      title: r.title,
      series: r.series,
      bookNumber: r.book_number,
      isbn: r.isbn,
      recordTitle: r.record_title,
      recordNumber: r.record_number,
      why: r.why,
      removals: JSON.parse(r.removals_json ?? '{}') as Record<string, string>,
      outcome: r.outcome,
    };
  }

  /** The removals (verdict wrong) or the books left as they are, a page at a time. */
  list(wrong: boolean, offset: number, limit: number): { total: number; items: WvRemovalView[] } {
    const where = wrong
      ? `library_id = ? AND state = 'judged' AND verdict = 'wrong'`
      : `library_id = ? AND state = 'judged' AND verdict = 'unknown'`;
    const total = (
      this.db
        .prepare(`SELECT COUNT(*) AS n FROM wrong_volume_books WHERE ${where}`)
        .get(this.lib) as {
        n: number;
      }
    ).n;
    const items = (
      this.db
        .prepare(
          `SELECT * FROM wrong_volume_books WHERE ${where} ORDER BY series, book_number, calibre_uuid LIMIT ? OFFSET ?`,
        )
        .all(this.lib, limit, offset) as BookRow[]
    ).map((r) => this.viewOf(r));
    return { total, items };
  }

  listSpot(): { key: string; verdict: 'right' | 'wrong' | null; book: WvRemovalView }[] {
    const rows = this.db
      .prepare(
        `SELECT s.key AS spot_key, s.verdict AS spot_verdict, b.* FROM wrong_volume_spot s
         JOIN wrong_volume_books b ON b.library_id = s.library_id AND b.calibre_uuid = s.calibre_uuid
         WHERE s.library_id = ? ORDER BY s.position`,
      )
      .all(this.lib) as (BookRow & { spot_key: string; spot_verdict: 'right' | 'wrong' | null })[];
    return rows.map((r) => ({ key: r.spot_key, verdict: r.spot_verdict, book: this.viewOf(r) }));
  }

  /** The pass's proposals by state (written, still to write, set aside). */
  proposalCounts(run: number): Record<string, number> {
    return proposalCountsByState(this.db, {
      library: this.lib,
      stage: 4,
      analysis: wvAnalysisId(run),
      fields: ['identifiers'],
      states: ['proposed', 'queued', 'applied', 'skipped', 'undone'],
    });
  }

  /** The card: mode, phase, its bar, the counts and the spot check. */
  status(now = Date.now()): unknown {
    const st = this.state();
    const p = st.progress;
    const proposals = this.proposalCounts(p.run);
    const open =
      p.phase === 'ask'
        ? (
            this.db
              .prepare(
                `SELECT COUNT(*) AS n FROM wrong_volume_books WHERE library_id = ? AND state IN ('open', 'asked')`,
              )
              .get(this.lib) as { n: number }
          ).n
        : 0;
    return {
      mode: st.mode,
      progress: p,
      bar: wvBar(p, now, {
        written: (proposals.applied ?? 0) + (proposals.skipped ?? 0),
        toWrite: (proposals.proposed ?? 0) + (proposals.queued ?? 0),
        askOpen: open,
      }),
      proposals,
      spot: { ...this.spotCounts(), passed: this.spotPassed() },
      spotSize: WV_SPOT_SIZE,
    };
  }
}

// ---------------------------------------------------------------- the card's bar

export interface WvBar {
  phase: WvPhase;
  done: number;
  total: number | null;
  /** The time left; null until there is something to measure from. */
  leftMs: number | null;
}

const MIN_MEASURED = 50;

/** The phase's bar and time left, at the pace this phase has had since it started. */
export function wvBar(
  p: WvProgress,
  now: number,
  w: { written: number; toWrite: number; askOpen: number },
): WvBar {
  const rate = (done: number, total: number): number | null => {
    const ms = now - (p.phaseStartedAt ?? now);
    if (total <= done) return 0;
    if (done < MIN_MEASURED || ms <= 0) return null;
    return Math.round(((total - done) * ms) / done);
  };
  const bar = (done: number, total: number): WvBar => ({
    phase: p.phase,
    done,
    total: total || null,
    leftMs: total ? rate(done, total) : null,
  });
  switch (p.phase) {
    case 'select':
      return bar(p.select.books, p.select.total);
    case 'ask':
      return bar(Math.max(0, p.ask.total - w.askOpen), p.ask.total);
    case 'decide':
      return bar(p.decide.done, p.decide.total);
    case 'propose':
      return bar(p.propose.done, p.propose.total);
    case 'write': {
      const total = w.written + w.toWrite;
      return { phase: p.phase, done: w.written, total: total || null, leftMs: null };
    }
    default:
      return { phase: p.phase, done: 0, total: null, leftMs: null };
  }
}
