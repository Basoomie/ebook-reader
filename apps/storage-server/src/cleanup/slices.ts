/**
 * Library-wide work on the main thread in slices (decisions.md "The server's stalls" and
 * "Stage 3's reclassify and group step in slices"): at most a slice of main-thread time between
 * two turns of the event loop, reads page by page by a key (each page a finished `.all()`, so no
 * statement or iterator stays open across a turn), and writes in one transaction per slice
 * (none open across a turn).
 */
import type Database from 'better-sqlite3';
import { performance } from 'perf_hooks';

/** At most this much main-thread time (ms) between two turns of the event loop. */
export const SLICE_MS = 25;
/** The first page of a keyset read (rows); later pages are sized to fit the slice. */
const FIRST_PAGE_ROWS = 500;
const MIN_PAGE_ROWS = 50;
const MAX_PAGE_ROWS = 20_000;

/**
 * Work written as steps: a generator that yields where the event loop may have a turn. One body
 * serves both the callers that need the answer at once and the page's requests.
 */
export type Steps<T> = Generator<void, T, void>;

/** All the steps at once. */
export function runSteps<T>(steps: Steps<T>): T {
  for (;;) {
    const r = steps.next();
    if (r.done) return r.value;
  }
}

/** The steps with a turn of the event loop between them whenever a slice is used up. */
export async function runStepsSliced<T>(steps: Steps<T>, o: SliceOptions = {}): Promise<T> {
  const sl = new Slicer(o);
  for (;;) {
    const r = steps.next();
    if (r.done) return r.value;
    await sl.maybeTurn();
  }
}

export interface SliceOptions {
  /** Main-thread time between turns (ms); 0 = a turn at every chance (tests). */
  sliceMs?: number;
  /** Rows per page; fixed when given with sliceMs 0 (tests), else only the first page's size. */
  pageRows?: number;
  /**
   * Tests: awaited at every turn. A promise that never settles stands in for a restart at that
   * point (the work stops there, with what it committed).
   */
  onTurn?: () => void | Promise<void>;
}

export class Slicer {
  readonly sliceMs: number;
  readonly pageRows: number;
  private at = performance.now();
  /** Turns taken and the longest stretch between two of them (ms), for the logs. */
  turns = 0;
  longest = 0;
  private label = '';
  private labelAt = performance.now();
  /** Each named part's longest stretch without a turn (ms), for the logs. */
  private readonly parts = new Map<string, number>();

  constructor(private readonly o: SliceOptions = {}) {
    this.sliceMs = o.sliceMs ?? SLICE_MS;
    this.pageRows = o.pageRows ?? FIRST_PAGE_ROWS;
  }

  private close(): void {
    if (!this.label) return;
    const ms = performance.now() - Math.max(this.at, this.labelAt);
    if (ms > (this.parts.get(this.label) ?? 0)) this.parts.set(this.label, ms);
  }

  /** Names the work from here on (the logs say which part held the thread longest). */
  part(label: string): void {
    this.close();
    this.label = label;
    this.labelAt = performance.now();
  }

  /** The longest stretch and the parts that held the thread longest, in words for the logs. */
  summary(): string {
    this.close();
    this.longest = Math.max(this.longest, this.used());
    const top = [...this.parts]
      .sort((a, b) => b[1] - a[1])
      .slice(0, 3)
      .map(([k, ms]) => `${k} ${Math.round(ms)} ms`);
    return `${this.turns} slices, the longest ${Math.round(this.longest)} ms (${top.join(', ')})`;
  }

  /** Main-thread time since the last turn (ms). */
  used(): number {
    return performance.now() - this.at;
  }

  due(): boolean {
    return this.used() >= this.sliceMs;
  }

  async turn(): Promise<void> {
    this.close();
    this.longest = Math.max(this.longest, this.used());
    this.turns++;
    if (this.o.onTurn) await this.o.onTurn();
    await new Promise<void>((r) => setImmediate(r));
    this.at = performance.now();
  }

  async maybeTurn(): Promise<void> {
    if (this.due()) await this.turn();
  }

  /** The next page's size after a page of `rows` rows took `ms`. */
  nextPage(rows: number, ms: number): number {
    if (this.sliceMs <= 0) return rows;
    const fit = Math.round((rows * this.sliceMs * 0.6) / Math.max(ms, 0.5));
    return Math.min(MAX_PAGE_ROWS, Math.max(MIN_PAGE_ROWS, fit));
  }
}

/**
 * Every row of a keyset query, page by page with a turn between pages. `page(limit, last)` reads
 * the rows after `last` (null: from the start) in the key's order, at most `limit` of them; it
 * must return them as a finished array. `each` sees every row in order (it may turn). With
 * `writes`, what they gathered is committed before each turn between pages.
 */
export async function forEachPage<T>(
  sl: Slicer,
  page: (limit: number, last: T | null) => T[],
  each: (row: T) => void | Promise<void>,
  writes?: SlicedWrites,
): Promise<void> {
  let limit = sl.pageRows;
  let last: T | null = null;
  for (;;) {
    const t = performance.now();
    const rows = page(limit, last);
    limit = sl.nextPage(limit, performance.now() - t);
    for (const r of rows) await each(r);
    if (rows.length === 0) return;
    last = rows[rows.length - 1];
    if (sl.due()) {
      writes?.flush();
      await sl.turn();
    }
  }
}

/** Every row of a keyset query (see forEachPage), in the key's order. */
export async function allPages<T>(
  sl: Slicer,
  page: (limit: number, last: T | null) => T[],
): Promise<T[]> {
  const out: T[] = [];
  await forEachPage(sl, page, (r) => {
    out.push(r);
  });
  return out;
}

/**
 * Writes gathered as they are decided and committed one transaction per slice: `flush` runs
 * `check` first (it may throw to stop before writing, e.g. when the work was replaced), then
 * every write so far in one transaction.
 */
export class SlicedWrites {
  private ops: (() => void)[] = [];

  constructor(
    private readonly db: Database.Database,
    private readonly sl: Slicer,
    private readonly check: () => void = () => {},
  ) {}

  add(op: () => void): void {
    this.ops.push(op);
  }

  /** Commits what is gathered and turns, when the slice is used up. */
  async maybeFlush(): Promise<void> {
    if (!this.sl.due()) return;
    this.flush();
    await this.sl.turn();
  }

  flush(): void {
    this.check();
    if (this.ops.length === 0) return;
    const ops = this.ops;
    this.ops = [];
    this.db.transaction(() => {
      for (const op of ops) op();
    })();
  }
}
