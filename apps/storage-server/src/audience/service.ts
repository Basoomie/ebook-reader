/**
 * Whom each book is for (the Library's Audience filter, 2026-12-28; docs/design/readers-filter.md):
 * worked out from what the cleanup already saved, no request and nothing written to Calibre, and
 * kept in ttsu.db `book_audience`. Yours always wins over the worked-out answer.
 *
 * Runs in a worker thread after an index that changed books, once a day (the cleanup's records
 * can change without the library changing), and after an update with new rules. The first run
 * reads every saved store page once (minutes); the filter shows once it is done.
 */
import { canonicalTags } from '../cleanup/stage5/tag-names';
import type Database from 'better-sqlite3';
import type { Worker } from 'worker_threads';
import { bookListVersion, noteFiguresWrite } from '../catalog/catalog-version';
import { ownCode, startOwnWorker } from '../own-code';
import { setAudienceProgress } from '../progress/sources/audience';
import { saveListed, saveLookedUp, type LookedUp } from './extra';
import type { Fact } from './read';
import { formatOf, UNKNOWN, AUDIENCE_RULES_VERSION, type AudienceValue } from './rules';
import { runAudience, type RunAnswer } from './run';
import { noteDone, saveAnswers, saveFacts } from './store';

const START_MS = 45_000;
/** After an index: once things are quiet, and not more often than this. */
const QUIET_MS = 30_000;
const APART_MS = 10 * 60_000;
const DAY_MS = 86_400_000;

export interface AudienceOptions {
  db: Database.Database;
  cleanup: Database.Database | null;
  /** CACHE_DIR/cleanup (the fetch queue's answers). */
  cache: string | null;
  now?: () => number;
  log?: (line: string) => void;
  /** Instead of the checked list (tests). */
  list?: ReadonlyMap<string, 1 | 2>;
}

export interface BookAudience {
  value: AudienceValue;
  auto: AudienceValue;
  /** You set it. */
  mine: boolean;
  /** Every volume "the whole series" covers, this book among them. */
  volumes: { value: AudienceValue; mine: boolean }[];
}

interface Row {
  book_id: string;
  value: AudienceValue;
  auto: AudienceValue;
  mine: number | null;
}

export class Audience {
  readonly db: Database.Database;
  private readonly now: () => number;
  private readonly log: (line: string) => void;
  private worker: Worker | null = null;
  private timer: NodeJS.Timeout | null = null;
  private running: Promise<void> | null = null;
  private started = false;
  private stopped = false;
  private seen: string | null = null;
  private lastAt = 0;
  /** The last run that looked at every record. */
  private fullAt = 0;
  /** The light novels the last run found nothing about (their lookups: src/audience-lookup/). */
  private unknown: ReadonlySet<string> | null = null;
  private progress: { done: number; total: number } | null = null;

  constructor(private readonly opts: AudienceOptions) {
    this.db = opts.db;
    this.now = opts.now ?? Date.now;
    this.log = opts.log ?? ((l) => console.log(l));
  }

  start(): void {
    this.started = true;
    setAudienceProgress(() => this.progress);
    this.schedule(START_MS);
  }

  stop(): void {
    this.stopped = true;
    setAudienceProgress(null);
    if (this.timer) clearTimeout(this.timer);
    this.timer = null;
    void this.worker?.terminate();
    this.worker = null;
  }

  /** After every index round: a run when books changed since the last one, or it is a day old. */
  wake(): void {
    if (!this.started || this.stopped || this.timer || this.running) return;
    const age = this.now() - this.lastAt;
    const old = this.now() - this.fullAt >= DAY_MS;
    if (bookListVersion(this.db) === this.seen && !old) return;
    this.schedule(Math.max(QUIET_MS, APART_MS - age));
  }

  private schedule(ms: number): void {
    this.timer = setTimeout(() => {
      this.timer = null;
      this.run().catch((err) => {
        if (!this.stopped) console.error('Audience: working it out failed:', err);
      });
    }, ms);
    this.timer.unref?.();
  }

  /** The light novels nothing speaks about; null before the first run. */
  noClue(): ReadonlySet<string> | null {
    return this.unknown;
  }

  /** New light novels' looked-up answers: saved, then shown by a run of its own. */
  async addLookedUp(answers: readonly LookedUp[]): Promise<void> {
    saveLookedUp(this.db, answers, this.now());
    // A run under way may have read the answers before these came.
    await this.running?.catch(() => {});
    await this.run();
  }

  /** Works every book out again (one run at a time). */
  run(): Promise<void> {
    this.running ??= this.runOnce().finally(() => {
      this.running = null;
      this.progress = null;
    });
    return this.running;
  }

  private async runOnce(): Promise<void> {
    const started = this.now();
    this.lastAt = started;
    const seen = bookListVersion(this.db);
    const full = started - this.fullAt >= DAY_MS;
    const { changes, inherited, listed, overruled, noClue } = await this.answers(full);
    if (full) this.fullAt = started;
    if (listed.length) saveListed(this.db, listed, started);
    await saveAnswers(this.db, changes, inherited);
    noteDone(this.db, AUDIENCE_RULES_VERSION, this.now());
    this.seen = seen;
    this.unknown = new Set(noClue);
    noteFiguresWrite(this.db);
    if (changes.length || inherited.length)
      this.log(
        `Audience: ${changes.length} books changed, ${inherited.length} new volumes follow your ` +
          `choice (${Math.round((this.now() - started) / 1000)} s)`,
      );
    if (overruled.length)
      this.log(
        `Audience: the rules now say otherwise than the extra answer: ${overruled.join(', ')}`,
      );
  }

  private answers(full: boolean): Promise<RunAnswer> {
    const { db, cleanup, cache, list } = this.opts;
    const save = (facts: Fact[]) => saveFacts(db, facts);
    // In-memory databases (tests) have no file a thread could open.
    if (db.memory || cleanup?.memory)
      return runAudience({ ttsu: db, cleanup, cache, list, save, full });
    return new Promise((resolve, reject) => {
      const worker = startOwnWorker(ownCode(__filename, 'worker'), {
        workerData: { ttsu: db.name, cleanup: cleanup?.name ?? null, cache, list, full },
      });
      worker.unref();
      this.worker = worker;
      const end = (settle: () => void) => {
        if (this.worker === worker) this.worker = null;
        void worker.terminate();
        settle();
      };
      worker.on(
        'message',
        (m: {
          facts?: Fact[];
          progress?: { done: number; total: number };
          answer?: RunAnswer;
          error?: string;
        }) => {
          if (this.stopped) return;
          if (m.facts) save(m.facts);
          else if (m.progress) this.progress = m.progress;
          else if (m.answer) end(() => resolve(m.answer as RunAnswer));
          else if (m.error) end(() => reject(new Error(m.error)));
        },
      );
      worker.on('error', (err) => end(() => reject(err)));
      worker.on('exit', () => reject(new Error('the audience worker stopped')));
    });
  }

  /** The volumes a "whole series" correction covers: the series' books of the same format. */
  private volumes(bookId: string): Row[] {
    const rows = this.db
      .prepare(
        `SELECT a.book_id, a.value, a.auto, a.mine
           FROM books me JOIN books b ON b.series_id = me.series_id OR b.id = me.id
           JOIN book_audience a ON a.book_id = b.id AND a.auto IS NOT NULL
          WHERE me.id = ?
            AND EXISTS (SELECT 1 FROM book_sources s WHERE s.book_id = b.id
                          AND s.kind IN ('calibre', 'upload') AND s.missing_at IS NULL)`,
      )
      .all(bookId) as Row[];
    const tags = this.db
      .prepare(
        'SELECT t.name FROM book_tags bt JOIN tags t ON t.id = bt.tag_id WHERE bt.book_id = ?',
      )
      .pluck();
    const format = (id: string) => formatOf(canonicalTags(tags.all(id) as string[]));
    const mine = format(bookId);
    return rows.filter((r) => r.book_id === bookId || format(r.book_id) === mine);
  }

  /** A book's audience for its page; null: it has none (a plain novel, nonfiction). */
  of(bookId: string): BookAudience | null {
    const rows = this.volumes(bookId);
    const own = rows.find((r) => r.book_id === bookId);
    if (!own) return null;
    return {
      value: own.value,
      auto: own.auto,
      mine: !!own.mine,
      volumes: rows.map((r) => ({ value: r.value, mine: !!r.mine })),
    };
  }

  /**
   * Your answer for a book, or for every volume of its series and the ones to come. `null` goes
   * back to the worked-out answer.
   */
  set(bookId: string, value: AudienceValue | null, series: boolean): number {
    const rows = this.volumes(bookId);
    if (!rows.some((r) => r.book_id === bookId)) return 0;
    const ids = series ? rows.map((r) => r.book_id) : [bookId];
    // One volume back to automatic while its series stays set: marked, or the next run would
    // give it the series' answer again.
    const mine = value ?? (series ? null : 0);
    const put = this.db.prepare(
      'UPDATE book_audience SET mine = ?, mine_series = ?, mine_at = ? WHERE book_id = ?',
    );
    this.db.transaction(() => {
      for (const id of ids) put.run(mine, series && value ? 1 : 0, this.now(), id);
    })();
    noteFiguresWrite(this.db);
    return ids.length;
  }
}

export const isAudienceValue = (v: unknown): v is AudienceValue =>
  typeof v === 'number' && Number.isInteger(v) && v >= 1 && v <= UNKNOWN;
