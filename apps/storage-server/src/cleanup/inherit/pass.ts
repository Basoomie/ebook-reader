/**
 * Replaced books (cleanup.db v42; rules in rules.ts): the pass that gives a new arrival kept
 * over a library book the old record's values it lacks. Its own Off / Preview / On per Calibre
 * library (Preview after the deploy: the proposals are listed, nothing is written).
 *
 * - Every replacement an On run applied since WP20g (an undo record of a stage 1/3 removal under
 *   `arrivals:<run>` whose kept copy a run added and that no Undo put back) is looked at once:
 *   the old record's values as the reader's index last read them (the reader keeps a removed
 *   book's record), the kept copy's as they are now.
 * - The changes are proposals of the stage that writes each field under the analysis
 *   `inherit` (never a stage's own, so no stage's own On plans them), written by those stages'
 *   field batches when the pass is On (stage 4, then 2, then 5), with their checks and Undo.
 * - What the cleanup knew of the old value comes with it (stage2-batches.ts `written`): a value
 *   the cleanup had written counts as written by it on the kept copy too, Calibre's own value as
 *   Calibre's own. A later decision then treats the kept copy as it treated the old book.
 * - A new-arrivals On run asks this pass for its own replacements right after its removals
 *   (run.ts phase `inherit`), so its stages 2-5 see the kept copy with the old record's values.
 * - Once a value is written, an open review item of another analysis proposing that same value
 *   for the same field is closed (Calibre has it now).
 * - Rules 2 (rules.ts, 2026-12-20): the replacements looked at under earlier rules are looked at
 *   once more for what the new rules give (the published date, the rating, every tag), a slice a
 *   step. A stage whose changes are all held by a paused field never makes the pass or a
 *   new-arrivals run wait: the next stage is planned, and the run goes on.
 */
import type Database from 'better-sqlite3';
import { getSettings } from '../settings';
import { catalogValues, bookOfUuid } from '../edits/catalog';
import { yoursOf } from '../edits/yours';
import type { Stage2Batches } from '../stage2-batches';
import {
  INHERIT_RULES_VERSION,
  mergeInherit,
  type InheritField,
  type InheritTagRules,
  type InheritValues,
} from './rules';
import { EVERY_FIELD_PAUSED, PROPOSED_TWICE_REASON, TWO_VALUES_REASON } from '../stage2-batches';
import { stage5LabelKinds } from '../stage5/hold';
import { FORMAT_TAGS, isRemovedTag } from '../stage5/vocab';
import { EN_FORMAT_LABELS } from '../stage5/en/labels';
import { ruleCodeOf } from '../lang/scope';
import { isbnDigits } from '../shared-ids/rules';
import { lookupRequest } from '../shared-ids/records';
import type { FetchQueue } from '../stage4/queue';
import { absorbOpenbd, openbdRecord, openbdRequest } from '../wrong-volume/openbd';
import { judgeGoogle, readGooglePage, type GoogleBook } from './google';
import { found, listDb, searching } from '../list-search';

export const INHERIT_ANALYSIS = 'inherit';
const SOURCE = 'inherit';
/** Replacements looked at in one step (each reads a few rows of both databases). */
const STEP_PAIRS = 200;
/** What rules 2 added: the only fields a look again gives (the others were decided then). */
const AGAIN_FIELDS: ReadonlySet<InheritField> = new Set(['pubdate', 'rating', 'tags']);
/**
 * Records looked at again in one step (timed on a copy of the live databases, 2026-12-20: 200
 * took 140-290 ms on the PC, too long for one slice of the server's thread).
 */
const AGAIN_STEP = 25;
/** The Google pages and openBD records asked: behind the daily arrivals' own requests. */
const GOOGLE_PRIORITY = -3;
/** A page nobody could read is asked this many times, then its id is left out. */
const GOOGLE_TRIES = 3;
const GOOGLE_RETRY_MS = 30 * 60_000;
/** Old Google ids judged in one step (each reads one saved page). */
const GOOGLE_STEP = 10;
/** A write the reader's copy of Calibre has not shown by then no longer holds an id back. */
const GOOGLE_INDEX_WAIT_MS = 24 * 3600_000;

export type InheritMode = 'off' | 'analyse' | 'on';

export interface InheritDeps {
  db: Database.Database;
  main: Database.Database;
  batches: {
    stage2: Pick<Stage2Batches, 'plan'>;
    stage4: Pick<Stage2Batches, 'plan'>;
    stage5: Pick<Stage2Batches, 'plan'>;
  };
  /** The fetch queue, for the Google page of an id taken over (null: no such id is given). */
  queue: Pick<FetchQueue, 'enqueue' | 'readAnswer' | 'requeue' | 'requestState'> | null;
  /** Why the pass's write must wait now (another write, the safety checks), or null. */
  writeWait: (libraryId: string) => string | null;
  log?: (msg: string) => void;
}

export interface InheritPair {
  removedUuid: string;
  removedId: number;
  keptUuid: string;
  keptId: number;
  changeId: number;
  run: number | null;
}

/** An old record's Google id whose page (or its ISBN's record) is not read yet. */
interface GooglePending {
  kept: string;
  google: string;
  fromUuid: string;
  fromCalibreId: number;
  run: number | null;
  request: number;
  tries: number;
}

interface Progress {
  /** Old Google ids waiting for their page: given later, by themselves, once proven. */
  google?: GooglePending[];
  /** Old Google ids not given: how many, by why. */
  googleHeld?: Record<string, number>;
  /** The pass's write: when its first batch was planned and how many were written then. */
  write?: { startedAt: number; writtenAtStart: number };
  waiting?: string | null;
  /** The pass's applied proposals up to this id have closed the review items they answer. */
  closedUpTo?: number;
  /** Every undo record up to this rowid has been looked at (a poll then reads one number). */
  scannedTo?: number;
  /** The one-time look again at copies refused for two changes of one field (1: done). */
  regrouped?: number;
  /** The rules every recorded replacement was looked at with (absent: the rules before 2). */
  rules?: number;
  /** The look again under new rules: every record up to this old book's uuid is done. */
  againAfter?: string;
}

/** What the cleanup knew of the old record's value (stage2-batches.ts `written`). */
export interface InheritProvenance {
  /** The old record's applied_values row of the field (the cleanup wrote it), else null. */
  applied: { value_json: string; source: string; batch_id: string | null } | null;
  /** Whether that write was the models' unconfirmed value (a best guess). */
  unconfirmed: boolean;
}

export interface InheritEvidence {
  title: string;
  inherit: {
    fromUuid: string;
    fromCalibreId: number;
    run: number | null;
    /** Identifiers and tags merge into the kept copy's own: written as the cleanup's. */
    provenance: InheritProvenance | 'merged';
  };
  unconfirmed?: boolean;
  /** The Calibre ids of every library book the copy replaced, when several. */
  from?: number[];
  /** Found by the look again under newer rules (the replacement itself is older). */
  again?: boolean;
  /** A Google id among the ids: what proved it is this book's volume. */
  google?: 'isbn' | 'title';
}

/** The new arrivals run's line while this pass writes its batch (the run waits for the batch). */
export const INHERIT_WRITING = 'Writing the values the replaced books had';

export class InheritPass {
  constructor(
    private readonly deps: InheritDeps,
    readonly libraryId: string,
  ) {}

  private get db() {
    return this.deps.db;
  }

  state(): { mode: InheritMode; progress: Progress } {
    const r = this.db
      .prepare('SELECT mode, progress_json FROM calibre_inherit_state WHERE library_id = ?')
      .get(this.libraryId) as { mode: InheritMode; progress_json: string } | undefined;
    return {
      mode: r?.mode ?? 'analyse',
      progress: r ? (JSON.parse(r.progress_json) as Progress) : {},
    };
  }

  private saveProgress(p: Progress, now = Date.now()) {
    this.db
      .prepare(
        `INSERT INTO calibre_inherit_state (library_id, progress_json, updated_at) VALUES (?, ?, ?)
         ON CONFLICT(library_id) DO UPDATE SET progress_json = excluded.progress_json,
           updated_at = excluded.updated_at`,
      )
      .run(this.libraryId, JSON.stringify(p), now);
  }

  setMode(mode: InheritMode, now = Date.now()): void {
    this.db
      .prepare(
        `INSERT INTO calibre_inherit_state (library_id, mode, updated_at) VALUES (?, ?, ?)
         ON CONFLICT(library_id) DO UPDATE SET mode = excluded.mode, updated_at = excluded.updated_at`,
      )
      .run(this.libraryId, mode, now);
    this.deps.log?.(`Replaced books: set ${mode === 'analyse' ? 'Preview' : mode}`);
  }

  /**
   * The replacements not looked at yet: removals of an arrivals run (stage 1 or 3, applied, not
   * undone) whose kept copy a run added (`calibre_known_books` origin import). `run`: only that
   * run's.
   */
  pending(limit = STEP_PAIRS, run: number | null = null, after = 0): InheritPair[] {
    const rows = this.db
      .prepare(
        `SELECT u.removed_uuid, u.removed_calibre_id, u.kept_uuid, u.kept_calibre_id, u.change_id,
           p.analysis_id
         FROM undo_records u JOIN proposed_changes p ON p.id = u.change_id
         WHERE u.library_id = ? AND u.rowid > ? AND u.restored_at IS NULL AND p.field = 'book'
           AND p.stage IN (1, 3) AND p.analysis_id ${run === null ? "LIKE 'arrivals:%'" : '= ?'}
           AND EXISTS (SELECT 1 FROM calibre_known_books k
             WHERE k.calibre_uuid = u.kept_uuid AND +k.library_id = u.library_id AND +k.origin = 'import')
           AND NOT EXISTS (SELECT 1 FROM calibre_inherits i
             WHERE i.library_id = u.library_id AND i.removed_uuid = u.removed_uuid)
         ORDER BY u.created_at, u.change_id LIMIT ?`,
      )
      .all(
        ...(run === null
          ? [this.libraryId, after, limit]
          : [this.libraryId, after, `arrivals:${run}`, limit]),
      ) as {
      removed_uuid: string;
      removed_calibre_id: number;
      kept_uuid: string;
      kept_calibre_id: number;
      change_id: number;
      analysis_id: string;
    }[];
    return rows.map((r) => ({
      removedUuid: r.removed_uuid,
      removedId: r.removed_calibre_id,
      keptUuid: r.kept_uuid,
      keptId: r.kept_calibre_id,
      changeId: r.change_id,
      run: Number(r.analysis_id.slice('arrivals:'.length)) || null,
    }));
  }

  /** The book's values as the reader's index last read them; a removed book's record too. */
  private values(
    uuid: string,
    removed: boolean,
  ): { values: InheritValues; title: string; authors: string[]; calibreId: number } | null {
    const src = this.deps.main
      .prepare(
        `SELECT book_id, calibre_id FROM book_sources
         WHERE library_id = ? AND kind = 'calibre' AND calibre_uuid = ?${removed ? '' : ' AND missing_at IS NULL'}
         ORDER BY missing_at IS NULL DESC LIMIT 1`,
      )
      .get(this.libraryId, uuid) as { book_id: string; calibre_id: number } | undefined;
    if (!src) return null;
    const v = catalogValues(this.deps.main, src.book_id);
    if (!v) return null;
    const series = v.series as { name: string | null; index: number | null };
    return {
      title: v.title,
      authors: (v.authors as string[]) ?? [],
      calibreId: src.calibre_id,
      values: {
        series: { name: series.name ?? null, index: series.index ?? null },
        identifiers: (v.identifiers ?? {}) as Record<string, string>,
        publisher: (v.publisher as string | null) ?? null,
        languages: (v.languages as string[]) ?? [],
        illustrator: (v.illustrator as string[]) ?? [],
        tags: (v.tags as string[]) ?? [],
        pubdate: typeof v.pubdate === 'number' ? v.pubdate : null,
        rating: typeof v.rating === 'number' && v.rating > 0 ? v.rating : null,
      },
    };
  }

  /** The format tags of this library (stage 5's own and "Tags you can pick"), lower-case. */
  private formatLabels(): Set<string> {
    const out = new Set<string>(Object.values(FORMAT_TAGS).map((t) => t.ja.toLowerCase()));
    for (const [l, k] of stage5LabelKinds(getSettings(this.db).tagList))
      if (k === 'format') out.add(l);
    if (ruleCodeOf(this.libraryId) === 'en') for (const l of EN_FORMAT_LABELS) out.add(l);
    return out;
  }

  /**
   * Which of an old record's tags the kept copy takes over (rules.ts): the tags the cleanup
   * added to the kept copy that it no longer holds were taken off by the user.
   */
  private tagRules(keptUuid: string, keptTags: string[], formats: Set<string>): InheritTagRules {
    const r = this.db
      .prepare(
        `SELECT value_json FROM applied_values
         WHERE library_id = ? AND calibre_uuid = ? AND field = 'tags'`,
      )
      .get(this.libraryId, keptUuid) as { value_json: string } | undefined;
    let added: string[] = [];
    try {
      const v = r ? (JSON.parse(r.value_json) as { added?: unknown }) : null;
      if (v && Array.isArray(v.added))
        added = v.added.filter((x): x is string => typeof x === 'string');
    } catch {
      added = [];
    }
    const has = new Set(keptTags.map((t) => t.toLowerCase()));
    return {
      removed: isRemovedTag,
      format: (t) => formats.has(t.toLowerCase()),
      takenOff: new Set(added.map((t) => t.toLowerCase()).filter((t) => !has.has(t))),
    };
  }

  private provenance(uuid: string, field: string): InheritProvenance {
    const r = this.db
      .prepare(
        `SELECT a.value_json, a.source, a.batch_id,
           json_extract(c.evidence_json, '$.unconfirmed') AS guess
         FROM applied_values a LEFT JOIN proposed_changes c ON c.id = a.change_id
         WHERE a.library_id = ? AND a.calibre_uuid = ? AND a.field = ?`,
      )
      .get(this.libraryId, uuid, field) as
      | { value_json: string; source: string; batch_id: string | null; guess: number | null }
      | undefined;
    return r
      ? {
          applied: { value_json: r.value_json, source: r.source, batch_id: r.batch_id },
          unconfirmed: !!r.guess,
        }
      : { applied: null, unconfirmed: false };
  }

  /** Every replacement of one kept copy (applied, not undone), looked at or not. */
  private pairsOfKept(keptUuid: string): InheritPair[] {
    const rows = this.db
      .prepare(
        `SELECT u.removed_uuid, u.removed_calibre_id, u.kept_uuid, u.kept_calibre_id, u.change_id,
           p.analysis_id
         FROM undo_records u JOIN proposed_changes p ON p.id = u.change_id
         WHERE u.library_id = ? AND u.kept_uuid = ? AND u.restored_at IS NULL AND p.field = 'book'
           AND p.stage IN (1, 3) AND p.analysis_id LIKE 'arrivals:%'
         ORDER BY u.created_at, u.change_id`,
      )
      .all(this.libraryId, keptUuid) as {
      removed_uuid: string;
      removed_calibre_id: number;
      kept_uuid: string;
      kept_calibre_id: number;
      change_id: number;
      analysis_id: string;
    }[];
    return rows.map((r) => ({
      removedUuid: r.removed_uuid,
      removedId: r.removed_calibre_id,
      keptUuid: r.kept_uuid,
      keptId: r.kept_calibre_id,
      changeId: r.change_id,
      run: Number(r.analysis_id.slice('arrivals:'.length)) || null,
    }));
  }

  /**
   * Looks at the replacements given: proposals for what each kept copy lacks. A copy that
   * replaced several library books is decided with all of them (one change per field: the write
   * refuses two changes of one field, live 2026-11-28: 19 copies), and a field the pass already
   * proposed or wrote for the copy is not proposed again. `again`: the look again under newer
   * rules, only what they added (tags also where earlier tags were written: the change only adds
   * what the copy lacks now); the record of the first look keeps its fields.
   */
  propose(
    pairs: InheritPair[],
    now = Date.now(),
    again = false,
  ): { pairs: number; changes: number } {
    const customTags = getSettings(this.db).customTags;
    const formats = this.formatLabels();
    const insert = this.db.prepare(
      `INSERT INTO proposed_changes (stage, library_id, calibre_id, calibre_uuid, field, old_json,
         new_json, source, evidence_json, class, review_reason, state, analysis_id, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, '${SOURCE}', ?, ?, ?, 'proposed', '${INHERIT_ANALYSIS}', ?, ?)`,
    );
    const record = this.db.prepare(
      `INSERT OR REPLACE INTO calibre_inherits (library_id, removed_uuid, removed_calibre_id, kept_uuid,
         kept_calibre_id, removal_change_id, state, fields_json, decided_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    );
    const done = this.db.prepare(
      `SELECT field, MAX(state IN ('proposed', 'queued')) AS open
       FROM proposed_changes INDEXED BY proposed_changes_book
       WHERE library_id = ? AND calibre_uuid = ? AND source = '${SOURCE}'
         AND analysis_id = '${INHERIT_ANALYSIS}' AND state IN ('proposed', 'queued', 'applied')
       GROUP BY field`,
    );
    const earlier = this.db.prepare(
      'SELECT state, fields_json FROM calibre_inherits WHERE library_id = ? AND removed_uuid = ?',
    );
    let changes = 0;
    let looked = 0;
    const progress = this.state().progress;
    let asked = false;
    this.db.transaction(() => {
      for (const keptUuid of [...new Set(pairs.map((p) => p.keptUuid))]) {
        const all = this.pairsOfKept(keptUuid);
        for (const p of pairs)
          if (p.keptUuid === keptUuid && !all.some((a) => a.removedUuid === p.removedUuid))
            all.push(p);
        looked += all.length;
        const kept = bookOfUuid(this.deps.main, this.libraryId, keptUuid)
          ? this.values(keptUuid, false)
          : null;
        const olds = all.map((pair) => ({ pair, old: this.values(pair.removedUuid, true) }));
        const known = olds.filter((o) => o.old !== null) as {
          pair: InheritPair;
          old: { values: InheritValues; title: string; authors: string[]; calibreId: number };
        }[];
        const rec = (p: InheritPair, state: string, fields: string[]) => {
          // A look again adds to the first look's record, never takes from it.
          const first = again
            ? (earlier.get(this.libraryId, p.removedUuid) as
                | { state: string; fields_json: string }
                | undefined)
            : undefined;
          if (first) {
            if (state === 'gone') return;
            fields = [...new Set([...(JSON.parse(first.fields_json) as string[]), ...fields])];
            if (first.state === 'proposed') state = 'proposed';
          }
          record.run(
            this.libraryId,
            p.removedUuid,
            p.removedId,
            p.keptUuid,
            kept?.calibreId ?? p.keptId,
            p.changeId,
            state,
            JSON.stringify(fields),
            now,
          );
        };
        if (!kept || known.length === 0) {
          for (const { pair } of olds) rec(pair, 'gone', []);
          continue;
        }
        const yours = new Set(yoursOf(this.db, this.libraryId, keptUuid).map((y) => y.field));
        for (const r of done.all(this.libraryId, keptUuid) as { field: string; open: number }[])
          if (r.open || !(again && r.field === 'tags')) yours.add(r.field);
        const list = mergeInherit(
          known.map((k) => k.old.values),
          kept.values,
          customTags,
          yours,
          this.tagRules(keptUuid, kept.values.tags, formats),
        ).filter((c) => !again || AGAIN_FIELDS.has(c.field));
        // An old Google id is given only once its own page proves it (google.ts).
        const idsAt = list.findIndex((c) => c.field === 'identifiers');
        let proof: 'isbn' | 'title' | null = null;
        if (idsAt >= 0 && !('google' in kept.values.identifiers)) {
          const ids = list[idsAt].value as Record<string, string>;
          if (ids.google) {
            const series = list.find((c) => c.field === 'series' && !c.conflict)?.value as
              | InheritValues['series']
              | undefined;
            const from = known.find((k) => k.old.values.identifiers.google === ids.google)!.pair;
            const j = this.judge(ids.google, {
              title: kept.title,
              authors: kept.authors,
              series: series ?? kept.values.series,
              isbn: ids.isbn ?? null,
            });
            if ('request' in j) {
              progress.google = [
                ...(progress.google ?? []).filter((g) => g.kept !== keptUuid),
                {
                  kept: keptUuid,
                  google: ids.google,
                  fromUuid: from.removedUuid,
                  fromCalibreId: from.removedId,
                  run: from.run,
                  request: j.request,
                  tries: 0,
                },
              ];
            } else if (j.proven) proof = j.by;
            else this.held(progress, j.why);
            asked = true;
            if (!proof) {
              const { google: _left, ...rest } = ids;
              if (Object.keys(rest).length === Object.keys(kept.values.identifiers).length)
                list.splice(idsAt, 1);
              else list[idsAt] = { ...list[idsAt], value: rest };
            }
          }
        }
        for (const c of list) {
          const src = c.from === null ? known[0].pair : known[c.from].pair;
          const prov = c.from === null ? null : this.provenance(src.removedUuid, c.field);
          const ev: InheritEvidence = {
            title: kept.title,
            inherit: {
              fromUuid: src.removedUuid,
              fromCalibreId: src.removedId,
              run: src.run,
              provenance: prov ?? 'merged',
            },
            ...(known.length > 1 ? { from: known.map((k) => k.pair.removedId) } : {}),
            ...(prov?.unconfirmed ? { unconfirmed: true } : {}),
            ...(again ? { again: true } : {}),
            ...(c.field === 'identifiers' && proof ? { google: proof } : {}),
          };
          insert.run(
            c.stage,
            this.libraryId,
            kept.calibreId,
            keptUuid,
            c.field,
            JSON.stringify(c.before ?? null),
            JSON.stringify(c.value),
            JSON.stringify(ev),
            c.conflict ? 'review' : 'auto',
            c.conflict,
            now,
            now,
          );
          changes++;
        }
        for (const { pair, old } of olds)
          rec(
            pair,
            !old ? 'gone' : list.length ? 'proposed' : 'nothing',
            list.map((c) => c.field),
          );
      }
      if (asked) this.saveProgress(progress, now);
    })();
    return { pairs: looked, changes };
  }

  private held(p: Progress, why: string): void {
    p.googleHeld = { ...p.googleHeld, [why]: (p.googleHeld?.[why] ?? 0) + 1 };
  }

  /** Whether an old Google id is the kept copy's own volume, or the request its answer waits on. */
  private judge(
    google: string,
    book: Omit<GoogleBook, 'isbnRecord'>,
  ): { proven: true; by: 'isbn' | 'title' } | { proven: false; why: string } | { request: number } {
    const queue = this.deps.queue;
    const spec = lookupRequest('google', google, GOOGLE_PRIORITY);
    if (!queue || !spec) return { proven: false, why: 'its page can’t be asked' };
    const { id } = queue.enqueue(spec, null);
    const state = queue.requestState(id);
    if (state === 'gone') return { proven: false, why: 'Google has no page of it' };
    if (state !== 'done') return { request: id };
    const body = queue.readAnswer(id);
    const page = body ? readGooglePage(body) : null;
    if (!page) return { proven: false, why: 'its page can’t be read' };
    const isbn = book.isbn ? isbnDigits(book.isbn) : '';
    const read = () => (isbn ? openbdRecord(this.db, isbn) : null);
    let v = judgeGoogle(page, { ...book, isbnRecord: read() });
    if (v.proven || !v.wait) return v;
    const q = queue.enqueue(openbdRequest([isbn], GOOGLE_PRIORITY), null);
    if (queue.requestState(q.id) !== 'done') return { request: q.id };
    if (!absorbOpenbd(this.db, this.deps.queue as FetchQueue, q.id))
      return { proven: false, why: 'openBD’s record of the ISBN can’t be read' };
    v = judgeGoogle(page, { ...book, isbnRecord: read() });
    return v;
  }

  /**
   * The old Google ids whose page was not read when the replacement was looked at: each one
   * answered since is given by itself when proven, else left out. Never waited for: neither a
   * run nor the pass's other values depend on it. Returns whether something was settled.
   */
  private googleStep(now: number): boolean {
    const queue = this.deps.queue;
    const p = this.state().progress;
    if (!queue || !p.google?.length) return false;
    const mine = this.db.prepare(
      `SELECT state, new_json, updated_at FROM proposed_changes INDEXED BY proposed_changes_book
       WHERE library_id = ? AND calibre_uuid = ? AND field = 'identifiers'
         AND source = '${SOURCE}' AND analysis_id = '${INHERIT_ANALYSIS}'`,
    );
    const openIds = this.db.prepare(
      `SELECT 1 FROM proposed_changes INDEXED BY proposed_changes_book
       WHERE library_id = ? AND calibre_uuid = ? AND field = 'identifiers'
         AND class = 'auto' AND state IN ('proposed', 'queued') LIMIT 1`,
    );
    const stay: GooglePending[] = [];
    let settled = 0;
    let moved = false;
    let given = 0;
    this.db.transaction(() => {
      for (const g of p.google!) {
        if (settled >= GOOGLE_STEP) {
          stay.push(g);
          continue;
        }
        const state = queue.requestState(g.request);
        if (state === 'failed') {
          if (g.tries + 1 >= GOOGLE_TRIES) {
            this.held(p, 'its page can’t be read');
            settled++;
            continue;
          }
          queue.requeue(g.request, GOOGLE_PRIORITY, now, now + GOOGLE_RETRY_MS);
          stay.push({ ...g, tries: g.tries + 1 });
          moved = true;
          continue;
        }
        // Another change of the copy's ids is open: this one adds to what that leaves.
        if (
          (state !== null && state !== 'done' && state !== 'gone') ||
          openIds.get(this.libraryId, g.kept)
        ) {
          stay.push(g);
          continue;
        }
        const kept = bookOfUuid(this.deps.main, this.libraryId, g.kept)
          ? this.values(g.kept, false)
          : null;
        const before = mine.all(this.libraryId, g.kept) as {
          state: string;
          new_json: string;
          updated_at: number;
        }[];
        const has = (json: string) => JSON.parse(json) as Record<string, string>;
        if (
          !kept ||
          'google' in kept.values.identifiers ||
          before.some((b) => has(b.new_json).google === g.google) ||
          yoursOf(this.db, this.libraryId, g.kept).some((y) => y.field === 'identifiers')
        ) {
          settled++;
          continue;
        }
        // The pass's own first write must be in the reader's copy, or this one's base is older.
        if (
          before.some(
            (b) =>
              b.state === 'applied' &&
              now - b.updated_at < GOOGLE_INDEX_WAIT_MS &&
              Object.keys(has(b.new_json)).some((t) => !(t in kept.values.identifiers)),
          )
        ) {
          stay.push(g);
          continue;
        }
        const j = this.judge(g.google, {
          title: kept.title,
          authors: kept.authors,
          series: kept.values.series,
          isbn: kept.values.identifiers.isbn ?? null,
        });
        if ('request' in j) {
          if (j.request !== g.request) moved = true;
          stay.push({ ...g, request: j.request, tries: j.request === g.request ? g.tries : 0 });
          continue;
        }
        settled++;
        if (!j.proven) {
          this.held(p, j.why);
          continue;
        }
        const ev: InheritEvidence = {
          title: kept.title,
          inherit: {
            fromUuid: g.fromUuid,
            fromCalibreId: g.fromCalibreId,
            run: g.run,
            provenance: 'merged',
          },
          google: j.by,
        };
        this.db
          .prepare(
            `INSERT INTO proposed_changes (stage, library_id, calibre_id, calibre_uuid, field, old_json,
               new_json, source, evidence_json, class, state, analysis_id, created_at, updated_at)
             VALUES (4, ?, ?, ?, 'identifiers', ?, ?, '${SOURCE}', ?, 'auto', 'proposed',
               '${INHERIT_ANALYSIS}', ?, ?)`,
          )
          .run(
            this.libraryId,
            kept.calibreId,
            g.kept,
            JSON.stringify(kept.values.identifiers),
            JSON.stringify({ ...kept.values.identifiers, google: g.google }),
            JSON.stringify(ev),
            now,
            now,
          );
        given++;
      }
      if (settled || moved) {
        p.google = stay;
        this.saveProgress(p, now);
      }
    })();
    if (given) this.deps.log?.(`Replaced books: ${given} Google ids proven and proposed`);
    return settled > 0;
  }

  /**
   * Once (live 2026-11-28): the changes the write refused because one copy had two of them for
   * one field are taken out, and their copies' replacements looked at again (merged).
   */
  private regroup(now: number): void {
    const p = this.state().progress;
    if ((p.regrouped ?? 0) >= 1) return;
    const kept = (
      this.db
        .prepare(
          `SELECT DISTINCT calibre_uuid AS u FROM proposed_changes
           WHERE source = '${SOURCE}' AND library_id = ? AND analysis_id = '${INHERIT_ANALYSIS}'
             AND state = 'skipped' AND review_reason IN (?, ?)`,
        )
        .all(this.libraryId, TWO_VALUES_REASON, PROPOSED_TWICE_REASON) as { u: string }[]
    ).map((r) => r.u);
    this.db.transaction(() => {
      for (const u of kept) {
        this.db
          .prepare(
            `DELETE FROM proposed_changes WHERE source = '${SOURCE}' AND library_id = ?
               AND calibre_uuid = ? AND analysis_id = '${INHERIT_ANALYSIS}' AND state = 'skipped'
               AND review_reason IN (?, ?) AND id NOT IN (SELECT change_id FROM batch_items)`,
          )
          .run(this.libraryId, u, TWO_VALUES_REASON, PROPOSED_TWICE_REASON);
        this.db
          .prepare('DELETE FROM calibre_inherits WHERE library_id = ? AND kept_uuid = ?')
          .run(this.libraryId, u);
      }
      p.regrouped = 1;
      if (kept.length) p.scannedTo = 0;
      this.saveProgress(p, now);
    })();
    if (kept.length)
      this.deps.log?.(`Replaced books: ${kept.length} copies looked at again (merged)`);
  }

  /**
   * Rules 2: the replacements looked at under earlier rules, looked at once more for what the
   * new rules give, 25 records a step (each reads a few rows of both databases). Returns
   * whether a slice was done. A database with no earlier look is marked at once.
   */
  private lookAgain(now: number): boolean {
    const p = this.state().progress;
    if ((p.rules ?? 1) >= INHERIT_RULES_VERSION) return false;
    const rows = this.db
      .prepare(
        `SELECT removed_uuid, kept_uuid FROM calibre_inherits
         WHERE library_id = ? AND removed_uuid > ? AND state <> 'gone'
         ORDER BY removed_uuid LIMIT ?`,
      )
      .all(this.libraryId, p.againAfter ?? '', AGAIN_STEP) as {
      removed_uuid: string;
      kept_uuid: string;
    }[];
    if (rows.length === 0) {
      p.rules = INHERIT_RULES_VERSION;
      delete p.againAfter;
      this.saveProgress(p, now);
      return false;
    }
    const pairs = [...new Set(rows.map((r) => r.kept_uuid))].flatMap((u) => this.pairsOfKept(u));
    const r = pairs.length ? this.propose(pairs, now, true) : { pairs: 0, changes: 0 };
    // propose() saved nothing of the progress: the mark moves on with this slice.
    p.againAfter = rows[rows.length - 1].removed_uuid;
    this.saveProgress(p, now);
    if (r.changes)
      this.deps.log?.(
        `Replaced books: ${r.changes} more values proposed for ${r.pairs} books looked at again`,
      );
    return true;
  }

  /** Open proposals of the pass (proposed or queued), all or of one run's replacements. */
  open(run: number | null = null): number {
    return (
      this.db
        .prepare(
          `SELECT COUNT(*) AS n FROM proposed_changes
           WHERE source = '${SOURCE}' AND library_id = ? AND analysis_id = '${INHERIT_ANALYSIS}'
             AND state IN ('proposed', 'queued')
             AND class = 'auto'${run === null ? '' : " AND json_extract(evidence_json, '$.inherit.run') = ?"}`,
        )
        .get(...(run === null ? [this.libraryId] : [this.libraryId, run])) as { n: number }
    ).n;
  }

  /**
   * Plans the next batch of the pass's proposals (stage 4, then 2, then 5). Returns the batch
   * planned, or why nothing was (null when nothing is left). A stage whose changes are all held
   * by a paused field is passed over: the next stage's are planned, and the answer says so only
   * when no stage had a batch.
   */
  async writeNext(now = Date.now()): Promise<{ batch: string | null; reason: string | null }> {
    const wait = this.deps.writeWait(this.libraryId);
    if (wait) return { batch: null, reason: wait };
    let held = false;
    for (const stage of ['stage4', 'stage2', 'stage5'] as const) {
      const r = await this.deps.batches[stage].plan(this.libraryId, {
        analysisId: INHERIT_ANALYSIS,
      });
      if (r.batch) {
        const p = this.state().progress;
        if (!p.write) {
          p.write = { startedAt: now, writtenAtStart: this.counts().applied ?? 0 };
          this.saveProgress(p, now);
        }
        this.deps.log?.(`Replaced books: batch ${r.batch.id} planned (${stage})`);
        return { batch: r.batch.id, reason: null };
      }
      if (r.reason === EVERY_FIELD_PAUSED) held = true;
      else if (r.reason && !/nothing/i.test(r.reason)) return { batch: null, reason: r.reason };
    }
    return { batch: null, reason: held ? EVERY_FIELD_PAUSED : null };
  }

  /**
   * Closes the open review items another analysis made for a field the pass has written with the
   * same value (Calibre has it now: 薬屋のひとりごと's series, "a best guess: listed, not written").
   */
  closeAnswered(now = Date.now()): number {
    const p = this.state().progress;
    const written = this.db
      .prepare(
        `SELECT id, calibre_uuid, field, new_json FROM proposed_changes
         WHERE source = '${SOURCE}' AND library_id = ? AND analysis_id = '${INHERIT_ANALYSIS}'
           AND state = 'applied' AND id > ? ORDER BY id`,
      )
      .all(this.libraryId, p.closedUpTo ?? 0) as {
      id: number;
      calibre_uuid: string;
      field: string;
      new_json: string;
    }[];
    if (written.length === 0) return 0;
    const close = this.db.prepare(
      `UPDATE proposed_changes SET state = 'skipped', decided_at = ?, updated_at = ?,
         review_reason = 'Calibre has this value now: taken over from the book this copy replaced'
       WHERE library_id = ? AND calibre_uuid = ? AND field = ? AND new_json = ?
         AND state = 'proposed' AND class = 'review'
         AND (analysis_id IS NULL OR analysis_id <> '${INHERIT_ANALYSIS}')`,
    );
    let n = 0;
    this.db.transaction(() => {
      for (const w of written)
        n += close.run(now, now, this.libraryId, w.calibre_uuid, w.field, w.new_json).changes;
      p.closedUpTo = written[written.length - 1].id;
      this.saveProgress(p, now);
    })();
    return n;
  }

  /**
   * The replacements not looked at yet (all, or one run's), proposed 200 at a time. Returns
   * whether some were found. Once none is left, the undo records up to the newest are marked
   * looked at: a later poll reads one number until a new removal is applied.
   */
  private scanNew(run: number | null, now: number): boolean {
    const top =
      (this.db.prepare('SELECT MAX(rowid) AS m FROM undo_records').get() as { m: number | null })
        .m ?? 0;
    const p = this.state().progress;
    const from = p.scannedTo ?? 0;
    if (from >= top) return false;
    const pairs = this.pending(STEP_PAIRS, run, from);
    if (pairs.length > 0) {
      const r = this.propose(pairs, now);
      if (r.changes)
        this.deps.log?.(`Replaced books: ${r.changes} values proposed for ${r.pairs} books`);
      return true;
    }
    // A run asks only for its own: the others wait for the pass's own scan.
    if (run === null) {
      p.scannedTo = top;
      this.saveProgress(p, now);
    }
    return false;
  }

  /** One step: looks at new replacements (Preview and On), writes when On. */
  async step(now = Date.now()): Promise<'more' | 'wait' | 'idle'> {
    const { mode } = this.state();
    if (mode === 'off') return 'idle';
    this.regroup(now);
    if (this.lookAgain(now)) return 'more';
    if (this.scanNew(null, now)) return 'more';
    if (this.googleStep(now)) return 'more';
    if (mode !== 'on') return 'idle';
    this.closeAnswered(now);
    if (this.open() === 0) return 'idle';
    const w = await this.writeNext(now);
    const p = this.state().progress;
    if (p.waiting !== (w.batch ? null : w.reason)) {
      p.waiting = w.batch ? null : w.reason;
      this.saveProgress(p, now);
    }
    return 'wait';
  }

  /**
   * A new-arrivals On run, right after its removals: its own replacements proposed and written
   * (when the pass is On) before its stages 2-5 read the kept copies. Returns why the run must
   * wait, or null when it can go on (nothing to write, or the pass is not On).
   */
  async forRun(run: number, now = Date.now()): Promise<string | null> {
    if (this.state().mode !== 'on') return null;
    while (this.scanNew(run, now));
    if (this.open(run) === 0) {
      this.closeAnswered(now);
      return null;
    }
    const w = await this.writeNext(now);
    if (w.batch) return INHERIT_WRITING;
    // Held by a paused field: those wait for their gate, the run doesn't (its stages go on with
    // the kept copy as it is; the pass writes them once the field is lifted, if still wanted).
    return w.reason === EVERY_FIELD_PAUSED ? null : (w.reason ?? null);
  }

  counts(): Record<string, number> {
    const out: Record<string, number> = {};
    for (const r of this.db
      .prepare(
        `SELECT CASE WHEN class = 'review' AND state = 'proposed' THEN 'review' ELSE state END AS st, COUNT(*) AS n FROM proposed_changes
         WHERE source = '${SOURCE}' AND library_id = ? AND analysis_id = '${INHERIT_ANALYSIS}'
         GROUP BY st`,
      )
      .all(this.libraryId) as { st: string; n: number }[])
      out[r.st] = r.n;
    return out;
  }

  /** The card: books looked at, values by field and state, and a page of the list. */
  view(
    offset = 0,
    limit = 50,
  ): {
    books: Record<string, number>;
    fields: { field: string; state: string; n: number }[];
    items: {
      id: number;
      calibreId: number;
      title: string;
      field: string;
      before: unknown;
      value: unknown;
      state: string;
      reason: string | null;
    }[];
    total: number;
  } {
    const books: Record<string, number> = {};
    for (const r of this.db
      .prepare(
        'SELECT state, COUNT(*) AS n FROM calibre_inherits WHERE library_id = ? GROUP BY state',
      )
      .all(this.libraryId) as { state: string; n: number }[])
      books[r.state] = r.n;
    const fields = this.db
      .prepare(
        `SELECT field, CASE WHEN class = 'review' AND state = 'proposed' THEN 'review' ELSE state END AS state, COUNT(*) AS n FROM proposed_changes
         WHERE source = '${SOURCE}' AND library_id = ? AND analysis_id = '${INHERIT_ANALYSIS}'
         GROUP BY 1, 2 ORDER BY 1, 2`,
      )
      .all(this.libraryId) as { field: string; state: string; n: number }[];
    const ofBook = found.book('calibre_uuid');
    const rows = listDb(this.db)
      .prepare(
        `SELECT id, calibre_id, field, old_json, new_json, state, review_reason,
           json_extract(evidence_json, '$.title') AS title
         FROM proposed_changes
         WHERE source = '${SOURCE}' AND library_id = ? AND analysis_id = '${INHERIT_ANALYSIS}'${ofBook}
         ORDER BY calibre_id, id LIMIT ? OFFSET ?`,
      )
      .all(this.libraryId, limit, offset) as {
      id: number;
      calibre_id: number;
      field: string;
      old_json: string | null;
      new_json: string | null;
      state: string;
      review_reason: string | null;
      title: string | null;
    }[];
    return {
      books,
      fields,
      items: rows.map((r) => ({
        id: r.id,
        calibreId: r.calibre_id,
        title: r.title ?? '',
        field: r.field,
        before: r.old_json ? JSON.parse(r.old_json) : null,
        value: r.new_json ? JSON.parse(r.new_json) : null,
        state: r.state,
        reason: r.review_reason,
      })),
      total: searching()
        ? (
            listDb(this.db)
              .prepare(
                `SELECT COUNT(*) AS n FROM proposed_changes
                 WHERE source = '${SOURCE}' AND library_id = ? AND analysis_id = '${INHERIT_ANALYSIS}'${ofBook}`,
              )
              .get(this.libraryId) as { n: number }
          ).n
        : fields.reduce((s, f) => s + f.n, 0),
    };
  }
}
