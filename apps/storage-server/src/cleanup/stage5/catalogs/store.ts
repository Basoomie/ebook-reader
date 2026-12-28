/**
 * The manga works of a library and their catalog lookups (cleanup.db 65 manga_catalog_units):
 * one row per work (series name, else the title, with its authors), opened by stage 5's
 * `catalogs` phase, advanced in slices through the fetch queue, kept across runs (a work already
 * looked up is not asked again unless CATALOG_RULES_VERSION changed: then it is decided again
 * from the cached answers).
 */
import type Database from 'better-sqlite3';
import { createHash } from 'crypto';
import type { FetchQueue } from '../../stage4/queue';
import { authorNames, nameKey } from './match';
import {
  CATALOG_RULES_VERSION,
  advanceLookup,
  emptyLookupState,
  type CatalogResult,
  type LookupState,
} from './lookup';

/** A work's identity: its name and its authors (so two works of one name stay apart). */
export function unitKeyOf(name: string, authors: readonly string[]): string {
  const a = authorNames(authors).map(nameKey).sort().join('|');
  return createHash('sha1')
    .update(`${nameKey(name)}\n${a}`)
    .digest('hex')
    .slice(0, 24);
}

export interface CatalogUnitIn {
  name: string;
  authors: string[];
  /** Labeled books' works are looked up first. */
  priority: number;
}

export interface CatalogCounts {
  total: number;
  done: number;
}

interface Row {
  unit_key: string;
  name: string;
  authors_json: string;
  st_json: string;
  priority: number;
}

export class MangaCatalogs {
  constructor(
    private readonly db: Database.Database,
    private readonly queue: FetchQueue,
  ) {}

  /** Opens the works (a new one, or one looked up under older rules). */
  ensure(libraryId: string, units: readonly CatalogUnitIn[]): void {
    const now = Date.now();
    const ins = this.db.prepare(
      `INSERT INTO manga_catalog_units (library_id, unit_key, name, authors_json, rules, state, st_json, priority, updated_at)
       VALUES (?, ?, ?, ?, ?, 'open', '{}', ?, ?)
       ON CONFLICT (library_id, unit_key) DO UPDATE SET
         priority = MAX(priority, excluded.priority),
         state = CASE WHEN rules <> excluded.rules THEN 'open' ELSE state END,
         st_json = CASE WHEN rules <> excluded.rules THEN '{}' ELSE st_json END,
         rules = excluded.rules`,
    );
    this.db.transaction(() => {
      for (const u of units)
        ins.run(
          libraryId,
          unitKeyOf(u.name, u.authors),
          u.name,
          JSON.stringify(u.authors),
          CATALOG_RULES_VERSION,
          u.priority,
          now,
        );
    })();
  }

  /** The library's works looked up and in all (the card's bar). */
  progress(libraryId: string): CatalogCounts {
    const r = this.db
      .prepare(
        `SELECT COUNT(*) AS total, COALESCE(SUM(state = 'done'), 0) AS done
         FROM manga_catalog_units WHERE library_id = ?`,
      )
      .get(libraryId) as { total: number; done: number };
    return r;
  }

  /**
   * Advances up to `limit` open works (labeled first, then the longest-waiting). Returns how many
   * finished and how many changed (a request asked, a retry).
   */
  step(libraryId: string, limit: number): { finished: number; moved: number; open: number } {
    const rows = this.db
      .prepare(
        `SELECT unit_key, name, authors_json, st_json, priority FROM manga_catalog_units
         WHERE library_id = ? AND state = 'open'
         ORDER BY priority DESC, updated_at LIMIT ?`,
      )
      .all(libraryId, limit) as Row[];
    const r = this.advance(libraryId, rows);
    const open = (
      this.db
        .prepare(
          `SELECT COUNT(*) AS n FROM manga_catalog_units WHERE library_id = ? AND state = 'open'`,
        )
        .get(libraryId) as { n: number }
    ).n;
    return { ...r, open };
  }

  /**
   * Advances only these works (a new-arrivals run's own, whatever else the library has open).
   * `open`: those of them still without an answer.
   */
  stepUnits(
    libraryId: string,
    keys: readonly string[],
  ): { finished: number; moved: number; open: string[] } {
    const get = this.db.prepare(
      `SELECT unit_key, name, authors_json, st_json, priority FROM manga_catalog_units
       WHERE library_id = ? AND unit_key = ? AND state = 'open'`,
    );
    const openRows = () =>
      [...new Set(keys)].flatMap((k) => (get.get(libraryId, k) as Row | undefined) ?? []);
    const r = this.advance(libraryId, openRows());
    return { ...r, open: openRows().map((x) => x.unit_key) };
  }

  /** One work's result, or null while it has none. */
  resultOf(libraryId: string, key: string): CatalogResult | null {
    const r = this.db
      .prepare(
        `SELECT result_json FROM manga_catalog_units
         WHERE library_id = ? AND unit_key = ? AND state = 'done' AND result_json IS NOT NULL`,
      )
      .get(libraryId, key) as { result_json: string } | undefined;
    return r ? (JSON.parse(r.result_json) as CatalogResult) : null;
  }

  private advance(libraryId: string, rows: Row[]): { finished: number; moved: number } {
    const now = Date.now();
    let finished = 0;
    let moved = 0;
    const done = this.db.prepare(
      `UPDATE manga_catalog_units SET state = 'done', result_json = ?, st_json = ?, updated_at = ?
       WHERE library_id = ? AND unit_key = ?`,
    );
    const keep = this.db.prepare(
      `UPDATE manga_catalog_units SET st_json = ?, updated_at = ? WHERE library_id = ? AND unit_key = ?`,
    );
    this.db.transaction(() => {
      for (const r of rows) {
        const st = { ...emptyLookupState(), ...(JSON.parse(r.st_json) as Partial<LookupState>) };
        const res = advanceLookup(
          this.queue,
          st,
          r.name,
          JSON.parse(r.authors_json) as string[],
          r.priority,
          now,
        );
        if (res.done) {
          done.run(JSON.stringify(res.done), JSON.stringify(st), now, libraryId, r.unit_key);
          finished += 1;
          moved += 1;
        } else {
          keep.run(JSON.stringify(st), now, libraryId, r.unit_key);
          if (res.changed) moved += 1;
        }
      }
    })();
    return { finished, moved };
  }

  /** Every finished work's result of a library, by unit key (one read per decide). */
  results(libraryId: string): Map<string, CatalogResult> {
    const out = new Map<string, CatalogResult>();
    for (const r of this.db
      .prepare(
        `SELECT unit_key, result_json FROM manga_catalog_units
         WHERE library_id = ? AND state = 'done' AND result_json IS NOT NULL`,
      )
      .iterate(libraryId) as Iterable<{ unit_key: string; result_json: string }>)
      out.set(r.unit_key, JSON.parse(r.result_json) as CatalogResult);
    return out;
  }
}
