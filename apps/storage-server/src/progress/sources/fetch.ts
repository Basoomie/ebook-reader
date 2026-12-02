/**
 * The cleanup's fetch queue, one entry per site with requests queued or out (fetch_request_counts,
 * kept by triggers). The steps that look things up online wait on it (need 'fetch'), so a stuck
 * queue alerts once, here, and not once per pass behind it.
 *
 * A site that backs off or is paused (fetch_sites, or its shared key: 'amazon' for every Amazon
 * queue), or whose next request is due later (put back in line), waits; the fetch helper offline
 * waits too (its own alert, fetch_offline).
 */
import { registerProgressSource } from '../registry';
import type { ProgressEntry, ProgressWait } from '../types';

const DUE_SQL = `
  WITH RECURSIVE pr(p) AS (
    SELECT (SELECT priority FROM fetch_requests WHERE site = @site AND state = 'queued'
            ORDER BY priority DESC LIMIT 1)
    UNION ALL
    SELECT (SELECT priority FROM fetch_requests WHERE site = @site AND state = 'queued'
              AND priority < pr.p ORDER BY priority DESC LIMIT 1)
    FROM pr WHERE pr.p IS NOT NULL
  )
  SELECT MIN((SELECT next_at FROM fetch_requests WHERE site = @site AND state = 'queued'
              AND priority = pr.p ORDER BY next_at LIMIT 1)) AS next
  FROM pr WHERE pr.p IS NOT NULL`;

registerProgressSource({
  id: 'fetch-queue',
  tables: [],
  list(env) {
    const db = env.cleanupDb;
    if (!db) return [];
    const rows = db
      .prepare('SELECT site, state, n FROM fetch_request_counts WHERE n > 0')
      .all() as {
      site: string;
      state: string;
      n: number;
    }[];
    const bySite = new Map<string, Record<string, number>>();
    for (const r of rows) {
      const m = bySite.get(r.site) ?? {};
      m[r.state] = r.n;
      bySite.set(r.site, m);
    }
    const sites = db
      .prepare('SELECT site, backoff_until, backoff_reason, paused_reason FROM fetch_sites')
      .all() as {
      site: string;
      backoff_until: number | null;
      backoff_reason: string | null;
      paused_reason: string | null;
    }[];
    const siteRow = new Map(sites.map((s) => [s.site, s]));
    const helpers = env.helpers?.();
    const due = db.prepare(DUE_SQL);
    const out: ProgressEntry[] = [];
    for (const [site, c] of bySite) {
      const open = (c.queued ?? 0) + (c.leased ?? 0);
      if (open === 0) continue;
      const answered = (c.done ?? 0) + (c.gone ?? 0) + (c.failed ?? 0);
      let wait: ProgressWait | null = null;
      for (const key of [site, site.split('-')[0]]) {
        const s = siteRow.get(key);
        if (!s) continue;
        if (s.paused_reason) wait = { reason: 'fetch', text: `${key} paused: ${s.paused_reason}` };
        else if (s.backoff_until && s.backoff_until > env.now)
          wait = {
            reason: 'fetch',
            text: `${key} backs off${s.backoff_reason ? ` (${s.backoff_reason})` : ''}`,
          };
        if (wait) break;
      }
      if (!wait && helpers?.fetchOnline === false)
        wait = { reason: 'helper', text: 'the fetch helper is offline' };
      if (!wait && !c.leased) {
        const next = (due.get({ site }) as { next: number | null } | undefined)?.next ?? null;
        if (next !== null && next > env.now)
          wait = { reason: 'fetch', text: 'every request left is put back in line for later' };
      }
      out.push({
        key: `fetch:${site}`,
        title: `Online lookups at ${site}`,
        link: '/cleanup',
        step: 'asking',
        part: null,
        done: answered,
        total: answered + open,
        marks: [c.queued ?? 0, c.leased ?? 0],
        wait,
      });
    }
    return out;
  },
});
