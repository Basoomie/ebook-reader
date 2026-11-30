/**
 * The fetch queue's figures for the stage-4 and audiobook cards (the server's stalls, part 4,
 * 2026-11-30): the same numbers as counting fetch_requests and joining each site's last 501
 * attempts to their requests, without reading the whole queue on each look (565,000 requests;
 * 0.1-0.4 s on the NAS for the counts and up to 0.35 s for the joins, 3-6 times that under load).
 */
import type Database from 'better-sqlite3';

/** Requests per site and state: COUNT(*) GROUP BY site, state, kept by cleanup.db 51's triggers. */
export function fetchRequestCounts(
  db: Database.Database,
  sites?: readonly string[],
): { site: string; state: string; n: number }[] {
  const only = sites ? `AND site IN (${sites.map(() => '?').join(', ')})` : '';
  return db
    .prepare(
      `SELECT site, state, n FROM fetch_request_counts WHERE n <> 0 ${only} ORDER BY site, state`,
    )
    .all(...(sites ?? [])) as { site: string; state: string; n: number }[];
}

/** A site's attempts in the last `ms`: their count, refusals, errors, mean time, the first. */
export function recentAttempts(
  db: Database.Database,
  sites: readonly string[],
  since: number,
): {
  site: string;
  n: number;
  challenges: number;
  errors: number;
  ms: number | null;
  first: number;
}[] {
  // One site at a time on its (site, at) index: the whole-table GROUP BY read every attempt.
  const one = db.prepare(
    `SELECT site, COUNT(*) AS n, SUM(outcome = 'challenge') AS challenges, SUM(outcome = 'error') AS errors,
       AVG(ms) AS ms, MIN(at) AS first FROM fetch_attempts WHERE site = ? AND at >= ? GROUP BY site`,
  );
  return sites.flatMap(
    (s) =>
      one.all(s, since) as {
        site: string;
        n: number;
        challenges: number;
        errors: number;
        ms: number | null;
        first: number;
      }[],
  );
}

/** Each database's requests' creation times by site, read while no request was deleted. */
const created = new WeakMap<
  Database.Database,
  { deleted: number; bySite: Map<string, Map<number, number>> }
>();

/**
 * A site's last 501 attempts, newest first, with their requests' creation times: exactly
 * `SELECT a.at, r.created_at FROM fetch_attempts a JOIN fetch_requests r ON r.id = a.request_id
 * WHERE a.site = ? ORDER BY a.at DESC LIMIT 501`. A request's created_at never changes and an
 * attempt is never changed or deleted, so a creation time read once stays right until a request
 * is deleted (counted by cleanup.db 51's trigger; the join would then leave its attempts out and
 * reach further back). Only the attempts are read each time (on their index); a request not read
 * before is looked up by id; any request missing sends it to the join itself.
 */
export function lastAttempts(
  db: Database.Database,
  site: string,
): { at: number; created: number }[] {
  const deleted = (
    db.prepare(`SELECT n FROM fetch_request_marks WHERE name = 'deleted'`).get() as { n: number }
  ).n;
  let state = created.get(db);
  if (!state || state.deleted !== deleted) {
    state = { deleted, bySite: new Map() };
    created.set(db, state);
  }
  const known = state.bySite.get(site) ?? new Map<number, number>();
  const rows = db
    .prepare(
      `SELECT a.at, a.request_id FROM fetch_attempts a WHERE a.site = ? ORDER BY a.at DESC LIMIT 501`,
    )
    .all(site) as { at: number; request_id: number }[];
  const one = db.prepare('SELECT created_at FROM fetch_requests WHERE id = ?');
  const now = new Map<number, number>();
  const out: { at: number; created: number }[] = [];
  for (const r of rows) {
    let c = known.get(r.request_id) ?? now.get(r.request_id);
    if (c === undefined) {
      const found = one.get(r.request_id) as { created_at: number } | undefined;
      if (!found) {
        state.bySite.delete(site);
        return db
          .prepare(
            `SELECT a.at, r.created_at AS created FROM fetch_attempts a
             JOIN fetch_requests r ON r.id = a.request_id
             WHERE a.site = ? ORDER BY a.at DESC LIMIT 501`,
          )
          .all(site) as { at: number; created: number }[];
      }
      c = found.created_at;
    }
    now.set(r.request_id, c);
    out.push({ at: r.at, created: c });
  }
  // Only this window's requests are kept (the next window shares most of them).
  state.bySite.set(site, now);
  return out;
}
