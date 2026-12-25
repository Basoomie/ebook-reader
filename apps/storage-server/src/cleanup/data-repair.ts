import type Database from 'better-sqlite3';
import { isReading, kanaInOrder, numbersAgree } from './sort-readings';

/**
 * Wrong values already in Calibre (2026-12-22): a reviewed list of ids and publishers that
 * belong to another book or edition, each with its proof, removed or replaced through the normal
 * batch path, with the batch's Undo, never marked as the user's.
 *
 * Written as stage 2's changes (identifiers and publisher), never stage 4's: a stage's write
 * accepts a value its own stage wrote as the base (`Stage2Batches.matchingOld`), so an older
 * stage-4 card proposal made before the repair would be written over it and put the wrong value
 * back; over a stage-2 repair it is skipped as changed since its analysis (and the repair, the
 * other way round, is skipped over a card's newer write). The list is made by hand from proof and approved by the user before it
 * is proposed; nothing here judges a value.
 *
 * Once applied, stage 4 never adds a removed id again (`Stage4Analysis.takenOff` reads every
 * applied identifiers change).
 *
 * Sort readings (2026-12-23, the user: "As recommended"): the same list also puts back a title
 * sort (`sort`) or an author sort (`author_sort`) reading that a stage-2/4 title or authors
 * write replaced with the default (decisions.md D5). Its row's `title` column holds the book's
 * current title (sort) or its authors joined by " & " (author_sort), `value` the default Calibre
 * holds now and `new` the reading; the book must still hold that title or those authors, and the
 * reading must still read them (sort-readings.ts), else it is left as changed.
 *
 * Series (2026-12-24): a wrong series or number is replaced whole. Both values are written
 * 「<name> #<number>」 (「マージナル・オペレーション #6」), and the book must still hold the first.
 */
export const SORT_KEYS = ['sort', 'author_sort'] as const;
export type RepairField = 'identifiers' | 'publisher' | 'series' | 'sort' | 'author_sort';
const fieldOfKey = (key: string): RepairField =>
  key === 'publisher' || key === 'series' || key === 'sort' || key === 'author_sort'
    ? key
    : 'identifiers';
export interface RepairSeries {
  name: string;
  index: number;
}
/** 「<name> #<number>」 of a series row, or null. */
function seriesOf(value: string): RepairSeries | null {
  const m = /^(\S.*?) #(\d+(?:\.\d+)?)$/u.exec(value);
  return m ? { name: m[1], index: Number(m[2]) } : null;
}
/** A field's stored value as the list writes it (a series as 「<name> #<number>」). */
const listed = (v: unknown): unknown => {
  const s = v as Partial<RepairSeries> | null;
  return s && typeof s === 'object' && s.name ? `${s.name} #${s.index}` : v;
};
/** A scalar field: the value is the whole field (publisher, series, the sorts). */
const scalar = (f: RepairField): boolean => f !== 'identifiers';
/** The field a write of the other one rewrites too (fieldsWritten in stage2-batches.ts). */
const PARTNER: Partial<Record<RepairField, string>> = { sort: 'title', author_sort: 'authors' };
export const DATA_REPAIR_PREFIX = 'data-repair:';
export const dataRepairAnalysisId = (run: number): string => `${DATA_REPAIR_PREFIX}${run}`;

/**
 * The list's value for an identifier the book does not hold (2026-12-22): `next` is added, only
 * while the book holds no value of that type (never over one: a book that gained one since is
 * left as `changed`).
 */
export const REPAIR_NONE = '-';

/** One value of the reviewed list: taken off the book, `next` put in its place, or added. */
export interface RepairItem {
  calibreId: number;
  /** An identifier type (isbn, natively, bookwalker…), 'publisher', 'series' or a sort. */
  key: string;
  /** The value the book holds now and must lose; REPAIR_NONE: it holds none, `next` is added. */
  value: string;
  /** '' to remove; else the value put in its place. */
  next: string;
  proof: string;
  /** Sorts: the title (sort) or the authors joined by " & " (author_sort) the book must hold. */
  holds?: string;
}

/** A book as the reader's Calibre snapshot holds it now. */
export interface RepairBook {
  uuid: string;
  calibreId: number;
  identifiers: Record<string, string>;
  publisher: string | null;
  series?: RepairSeries | null;
  /** Calibre holds an EPUB of it (the write path writes no book without one). */
  epub: boolean;
  /** For sort rows: the title, its sort, the authors in order and their sort. */
  title?: string;
  titleSort?: string | null;
  authors?: string[];
  authorSort?: string | null;
}

export type RepairOutcome =
  /** Proposed for writing. */
  | 'proposed'
  /** The book is gone from Calibre. */
  | 'gone'
  /**
   * The book has no EPUB: the write path writes no such book (stage 2's batches skip it), so it
   * waits for one (the "Books without an EPUB" pass), as the RanobeDB series pass's books do.
   */
  | 'noepub'
  /** None of its listed values is held any more (changed or removed since the list). */
  | 'changed'
  /** The field is the user's own (an edit): never touched. */
  | 'yours'
  /** Another change of the field is open: left until it is decided. */
  | 'held'
  /**
   * An earlier repair took off or replaced one of these values already (in any state: an Undo
   * puts it back, and the repair never takes it again). Another value of the field is not.
   */
  | 'done';

export interface RepairPlan {
  calibreId: number;
  uuid: string | null;
  field: RepairField;
  outcome: RepairOutcome;
  /** Listed values the book no longer holds (left out of the change). */
  stale: RepairItem[];
  /** The values the change takes off or replaces. */
  items: RepairItem[];
  old: unknown;
  next: unknown;
}

const HEADER = ['lib', 'id', 'title', 'key', 'value', 'new', 'proof'];

/** The reviewed list (tab separated, with the header row), its rows of one library key. */
export function parseRepairList(text: string, libKey: string): RepairItem[] {
  const lines = text.split(/\r?\n/).filter((l) => l.trim() !== '');
  const head = lines.shift()?.split('\t') ?? [];
  if (HEADER.some((h, i) => head[i] !== h))
    throw new Error(`The list's first row must be: ${HEADER.join(' ')}`);
  const out: RepairItem[] = [];
  for (const [n, line] of lines.entries()) {
    const c = line.split('\t');
    if (c.length < HEADER.length) throw new Error(`Row ${n + 2} has ${c.length} columns`);
    if (c[0] !== libKey) continue;
    const calibreId = Number(c[1]);
    if (!Number.isInteger(calibreId) || calibreId <= 0) throw new Error(`Row ${n + 2}: no book id`);
    if (!c[3] || !c[4]) throw new Error(`Row ${n + 2}: no key or value`);
    const sortKey = (SORT_KEYS as readonly string[]).includes(c[3]);
    if ((c[3] === 'publisher' || sortKey) && !c[5])
      throw new Error(`Row ${n + 2}: a ${c[3]} is replaced`);
    if (c[3] === 'series' && (!seriesOf(c[4]) || !seriesOf(c[5])))
      throw new Error(`Row ${n + 2}: a series row reads "<name> #<number>" in both columns`);
    if (c[4] === REPAIR_NONE && (scalar(fieldOfKey(c[3])) || !c[5]))
      throw new Error(`Row ${n + 2}: only an identifier is added, and it needs its value`);
    if (sortKey && !c[2]) throw new Error(`Row ${n + 2}: a sort row names the title or authors`);
    out.push({
      calibreId,
      key: c[3],
      value: c[4],
      next: c[5] ?? '',
      proof: c[6] ?? '',
      ...(sortKey ? { holds: c[2] } : {}),
    });
  }
  return out;
}

/**
 * Each listed book's change, judged on the book as Calibre holds it now: only values it still
 * holds are taken off, and a book whose field is the user's, or has another open change, is left.
 */
export function planRepairs(
  db: Database.Database,
  libraryId: string,
  items: RepairItem[],
  bookOf: (calibreId: number) => RepairBook | null,
  analysisId: string,
): RepairPlan[] {
  const yours = db.prepare(
    `SELECT 1 FROM user_fields WHERE library_id = ? AND calibre_uuid = ? AND field = ?`,
  );
  const open = db.prepare(
    `SELECT analysis_id FROM proposed_changes INDEXED BY proposed_changes_book
     WHERE library_id = ? AND calibre_uuid = ? AND field = ? AND state IN ('proposed', 'queued')`,
  );
  const before = db.prepare(
    `SELECT old_json, new_json FROM proposed_changes INDEXED BY proposed_changes_book
     WHERE library_id = ? AND calibre_uuid = ? AND field = ? AND analysis_id LIKE '${DATA_REPAIR_PREFIX}%'
       AND analysis_id <> ?`,
  );
  /** An earlier repair of the book's field took this value off or replaced it. */
  const repairedBefore = (uuid: string, field: string, its: RepairItem[]): boolean =>
    (
      before.all(libraryId, uuid, field, analysisId) as {
        old_json: string | null;
        new_json: string | null;
      }[]
    ).some((r) => {
      const o = JSON.parse(r.old_json ?? 'null') as unknown;
      const n = JSON.parse(r.new_json ?? 'null') as unknown;
      return its.some((it) =>
        scalar(field as RepairField)
          ? listed(o) === it.value && listed(n) !== it.value
          : it.value === REPAIR_NONE
            ? (o as Record<string, string> | null)?.[it.key] === undefined &&
              (n as Record<string, string> | null)?.[it.key] === it.next
            : (o as Record<string, string> | null)?.[it.key] === it.value &&
              (n as Record<string, string> | null)?.[it.key] !== it.value,
      );
    });
  const groups = new Map<string, RepairItem[]>();
  for (const it of items) {
    const field = fieldOfKey(it.key);
    const k = `${it.calibreId}|${field}`;
    groups.set(k, [...(groups.get(k) ?? []), it]);
  }
  const out: RepairPlan[] = [];
  for (const [k, its] of groups) {
    const field = k.split('|')[1] as RepairPlan['field'];
    const calibreId = its[0].calibreId;
    const book = bookOf(calibreId);
    const plan: RepairPlan = {
      calibreId,
      uuid: book?.uuid ?? null,
      field,
      outcome: 'proposed',
      stale: [],
      items: [],
      old: null,
      next: null,
    };
    out.push(plan);
    if (!book) {
      plan.outcome = 'gone';
      continue;
    }
    if (field === 'identifiers') {
      const ids = { ...book.identifiers };
      for (const it of its) {
        if (it.value === REPAIR_NONE ? it.key in ids : ids[it.key] !== it.value) {
          plan.stale.push(it);
          continue;
        }
        if (it.next) ids[it.key] = it.next;
        else delete ids[it.key];
        plan.items.push(it);
      }
      plan.old = book.identifiers;
      plan.next = ids;
    } else if (field === 'sort' || field === 'author_sort') {
      // Only one row per book and field; the book must still hold the title or authors the
      // reading was proven for, the default the restore replaces, and the reading must read them.
      const it = its[0];
      const held = field === 'sort' ? (book.title ?? null) : (book.authors ?? []).join(' & ');
      const now = field === 'sort' ? (book.titleSort ?? null) : (book.authorSort ?? null);
      const reads =
        isReading(it.next) &&
        (field === 'sort'
          ? kanaInOrder(held ?? '', it.next) && numbersAgree(held ?? '', it.next)
          : (book.authors ?? []).length === it.next.split(' & ').length &&
            (book.authors ?? []).every(
              (a, i) =>
                kanaInOrder(a, it.next.split(' & ')[i]) && numbersAgree(a, it.next.split(' & ')[i]),
            ));
      (its.length === 1 && held === it.holds && now === it.value && reads
        ? plan.items
        : plan.stale
      ).push(...its);
      plan.old = now;
      plan.next = plan.items[0]?.next ?? null;
    } else if (field === 'series') {
      const it = its[0];
      (its.length === 1 && listed(book.series ?? null) === it.value ? plan.items : plan.stale).push(
        ...its,
      );
      plan.old = book.series ?? null;
      plan.next = plan.items.length ? seriesOf(it.next) : null;
    } else {
      for (const it of its) (book.publisher === it.value ? plan.items : plan.stale).push(it);
      plan.old = book.publisher;
      plan.next = plan.items[0]?.next ?? null;
    }
    if (!plan.items.length) plan.outcome = 'changed';
    else if (!book.epub) plan.outcome = 'noepub';
    else if (
      yours.get(libraryId, book.uuid, field) ||
      (PARTNER[field] && yours.get(libraryId, book.uuid, PARTNER[field]))
    )
      plan.outcome = 'yours';
    else if (repairedBefore(book.uuid, field, plan.items)) plan.outcome = 'done';
    else if (
      [field, ...(PARTNER[field] ? [PARTNER[field]] : [])].some((f) =>
        (open.all(libraryId, book.uuid, f) as { analysis_id: string | null }[]).some(
          (r) => r.analysis_id !== analysisId,
        ),
      )
    )
      plan.outcome = 'held';
  }
  return out;
}

/**
 * The planned changes proposed under `analysisId` (stage 2; automatic, decided by 'repair', so
 * stage 2's planner writes them as a batch).
 * A book's open change of this analysis is replaced. Returns how many were proposed.
 */
export function proposeRepairs(
  db: Database.Database,
  libraryId: string,
  plans: RepairPlan[],
  analysisId: string,
  now = Date.now(),
): number {
  const drop = db.prepare(
    `DELETE FROM proposed_changes WHERE analysis_id = ? AND library_id = ? AND calibre_uuid = ?
       AND field = ? AND state = 'proposed' AND batch_id IS NULL`,
  );
  const ins = db.prepare(
    `INSERT INTO proposed_changes (stage, library_id, calibre_id, calibre_uuid, field, old_json, new_json, source,
       evidence_json, class, review_reason, state, analysis_id, decided_by, decided_at, created_at, updated_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, 'data-repair', ?, 'auto', NULL, 'proposed', ?, 'repair', ?, ?, ?)`,
  );
  let n = 0;
  db.transaction(() => {
    for (const p of plans) {
      if (!p.uuid) continue;
      drop.run(analysisId, libraryId, p.uuid, p.field);
      if (p.outcome !== 'proposed') continue;
      ins.run(
        2,
        libraryId,
        p.calibreId,
        p.uuid,
        p.field,
        JSON.stringify(p.old),
        JSON.stringify(p.next),
        JSON.stringify({
          repair: p.items.map((i) => ({
            key: i.key,
            value: i.value,
            ...(i.next ? { next: i.next } : {}),
            proof: i.proof,
          })),
        }),
        analysisId,
        now,
        now,
        now,
      );
      n++;
    }
  })();
  return n;
}

/**
 * The ids a written repair took off this book or replaced (any run, `data-repair:<n>`): the
 * Bookmeter links card never proposes one of them again (2026-12-23: once the 「[N巻]」 rule read
 * a listing's own page, the KADOKAWA listings data-repair:1 took off 22194 and 58754 came back
 * as their best other candidate; their states were keep and unseen, so nothing was proposed).
 * Read by the book's index; an Undo (state undone) frees the id again.
 */
export function repairTookOff(
  db: Database.Database,
  libraryId: string,
  uuid: string,
): (key: string, value: string) => boolean {
  const gone = new Set<string>();
  for (const r of db
    .prepare(
      `SELECT old_json, new_json, analysis_id FROM proposed_changes INDEXED BY proposed_changes_book
       WHERE library_id = ? AND calibre_uuid = ? AND field = 'identifiers' AND state = 'applied'`,
    )
    .all(libraryId, uuid) as {
    old_json: string | null;
    new_json: string | null;
    analysis_id: string | null;
  }[]) {
    if (!(r.analysis_id ?? '').startsWith(DATA_REPAIR_PREFIX)) continue;
    const o = (r.old_json ? JSON.parse(r.old_json) : null) as Record<string, string> | null;
    const n = (r.new_json ? JSON.parse(r.new_json) : null) as Record<string, string> | null;
    for (const [k, v] of Object.entries(o ?? {})) if (v && n?.[k] !== v) gone.add(`${k}\n${v}`);
  }
  return (key, value) => gone.has(`${key}\n${value}`);
}

/** This analysis's proposals by state (what is left to write, written, undone). */
export function repairCounts(
  db: Database.Database,
  libraryId: string,
  analysisId: string,
): Record<string, number> {
  const out: Record<string, number> = {};
  for (const r of db
    .prepare(
      `SELECT state, COUNT(*) AS n FROM proposed_changes INDEXED BY proposed_changes_counts
       WHERE stage = 2 AND library_id = ? AND field IN ('identifiers', 'publisher', 'series', 'sort', 'author_sort')
         AND analysis_id = ?
       GROUP BY state`,
    )
    .all(libraryId, analysisId) as { state: string; n: number }[])
    out[r.state] = r.n;
  return out;
}

/** The planner of one stage's field writes (`Stage2Batches.plan`). */
export interface RepairPlanner {
  plan(
    libraryId: string,
    opts: { analysisId?: string },
  ): Promise<{ batch: { id: string } | null; reason: string | null }>;
}

export interface RepairWriteDeps {
  db: Database.Database;
  batches: { stage2: RepairPlanner };
  /** Why a write must wait now (a batch open, stages 1-3 writing, the safety checks), else null. */
  writeWait: (libraryId: string) => string | null;
  log?: (m: string) => void;
}

/**
 * The analyses with repairs left to write in a library (read from proposed_changes_counts every
 * 5 s round: a range of analysis_id, never LIKE).
 */
export function openRepairAnalyses(db: Database.Database, libraryId: string): string[] {
  const out = new Set<string>();
  for (const field of ['identifiers', 'publisher', 'series', ...SORT_KEYS])
    for (const r of db
      .prepare(
        `SELECT DISTINCT analysis_id FROM proposed_changes INDEXED BY proposed_changes_counts
         WHERE stage = 2 AND library_id = ? AND state = 'proposed' AND field = ? AND class = 'auto'
           AND analysis_id >= '${DATA_REPAIR_PREFIX}' AND analysis_id < 'data-repair;'`,
      )
      .all(libraryId, field) as { analysis_id: string }[])
      out.add(r.analysis_id);
  return [...out].sort();
}

/**
 * Plans the next batch of a library's repairs (stage 2's planner). Returns the batch planned, or why nothing was (null when nothing is left).
 */
export async function writeNextRepair(
  deps: RepairWriteDeps,
  libraryId: string,
): Promise<{ batch: string | null; reason: string | null }> {
  const aids = openRepairAnalyses(deps.db, libraryId);
  if (!aids.length) return { batch: null, reason: null };
  const wait = deps.writeWait(libraryId);
  if (wait) return { batch: null, reason: wait };
  let why: string | null = null;
  for (const analysisId of aids) {
    const r = await deps.batches.stage2.plan(libraryId, { analysisId });
    if (r.batch) {
      deps.log?.(`Wrong values repaired: batch ${r.batch.id} planned (${analysisId})`);
      return { batch: r.batch.id, reason: null };
    }
    if (r.reason && !/nothing/i.test(r.reason)) why ??= r.reason;
  }
  return { batch: null, reason: why };
}
