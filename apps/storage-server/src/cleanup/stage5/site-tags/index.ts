/**
 * The user's tags as the free sites state them (docs/design/tag-list-all-libraries.md 3.1): what
 * RanobeDB is for a new novel, Kakuyomu (the author's own tags), AniList and MangaUpdates (their
 * readers') are too. Read once per tag, by the names "Tags you can pick" holds for each site, and
 * kept: a new book is matched with the stored lists, and a tag added later asks for its own.
 *
 *   novel  AniList lists the tag on a novel of the title at `siteTags.anilistMinRank` or more, or
 *          a story of the title by the same author carries it on Kakuyomu
 *   manga  AniList AND MangaUpdates list it for a manga of the title, or Kakuyomu as above
 *
 * (The user, 2026-12-29: "Yes, count it" for Kakuyomu, "yes use anilist"; the measurements are in
 * the plan.) Only Japanese books: no free site was found that tags the English ones. Everything
 * goes through the cleanup's fetch queue at its pace; a site that doesn't answer is waited for,
 * never read as "has no such work".
 */
import type Database from 'better-sqlite3';
import { getSettings } from '../../settings';
import type { FetchQueue, RequestSpec } from '../../stage4/queue';
import { siteNamesOf, type TagListSetting, type UserTag } from '../tag-list';
import {
  ANILIST_TAG_QUERY,
  MANGAUPDATES_API,
  kakuyomuTagUrl,
  kakuyomuWorkUrl,
  mangaUpdatesVotes,
  parseAniListTag,
  parseKakuyomuTag,
  parseKakuyomuWork,
  parseMangaUpdatesSearch,
  parseMangaUpdatesSeries,
  type SitePage,
  type SiteWork,
} from './parse';
import {
  bookKeys,
  catalogKey,
  otherAuthor,
  sameAuthor,
  storyKeys,
  workKeys,
  type SiteBook,
} from './match';

export type ListSite = 'kakuyomu' | 'anilist';
/** Who stated a tag for a book. */
export type SiteSource = 'ranobedb' | 'anilist' | 'anilist+mangaupdates' | 'kakuyomu';

/** Pages asked for ahead of the one being read: a round of the server comes every few seconds. */
const AHEAD = 10;
/** Books matched between two turns of the event loop. */
const SLICE = 500;
/** MangaUpdates pages looked at for one manga. */
const MU_TRIES = 3;
const RETRY_MIN_MS = 60_000;
const RETRY_MAX_MS = 30 * 60_000;
const DAY = 86_400_000;
/** Answers that are not the page expected before a work counts as one nothing is known of. */
const ODD_PAGES = 5;

interface ListRow {
  site: ListSite;
  name: string;
  /** The reading under way (its start; part of its requests' keys), null between readings. */
  reading: number | null;
  next_page: number;
  pages: number | null;
  st_json: string;
  done_at: number | null;
}
interface Asked {
  req: Record<string, number>;
  tries: Record<string, number>;
}
type Got = { s: 'wait' } | { s: 'none' } | { s: 'ok'; body: Buffer };

export interface LookedBook extends SiteBook {
  key: string;
  kind: 'novel' | 'manga';
}
export interface SiteProgress {
  /** Every list has been read once (an older one is used while it is read again). */
  ready: boolean;
  /** Pages. */
  done: number;
  total: number;
  /** The sites still being read. */
  sites: ListSite[];
}
export interface SiteFinds {
  /** The book's key → the tags a site states → who states them. */
  found: Map<string, Map<string, SiteSource[]>>;
  /** The books with such a work: the only ones to look at again. */
  again: Set<string>;
  /** Works whose own page is still asked for, each with how far it is (0 to 1). */
  open: Map<string, number>;
  /** Works whose own page was needed. */
  works: number;
}

interface TagIndex {
  stories: Map<string, SiteWork[]>;
  works: Map<string, SiteWork[]>;
  mu: string[];
}

const parsed = <T>(s: string): T => JSON.parse(s) as T;
const wait = () => new Promise<void>((r) => setImmediate(r));

export class SiteTags {
  constructor(
    private readonly db: Database.Database,
    private readonly queue: FetchQueue,
  ) {}

  private get opts() {
    return getSettings(this.db).siteTags;
  }

  /** The tags a Japanese book can get, with the names each site has for them. */
  private wanted(
    list: TagListSetting,
    tags: readonly UserTag[],
  ): { site: ListSite; name: string }[] {
    const out = new Map<string, { site: ListSite; name: string }>();
    for (const t of tags) {
      if (!t.ja) continue;
      const n = siteNamesOf(list, t.id).names;
      for (const name of n.kakuyomu ?? [])
        out.set(`kakuyomu:${name.toLowerCase()}`, { site: 'kakuyomu', name });
      for (const name of n.aniTag ?? [])
        out.set(`anilist:${name.toLowerCase()}`, { site: 'anilist', name });
    }
    return [...out.values()];
  }

  // ------------------------------------------------------------------------------- the lists

  /** Reads on in the tags' lists (also one grown old, which stays in use meanwhile). */
  step(
    list: TagListSetting,
    tags: readonly UserTag[],
    priority: number,
    now = Date.now(),
  ): SiteProgress {
    const out: SiteProgress = { ready: true, done: 0, total: 0, sites: [] };
    const fresh = this.opts.relistDays * DAY;
    for (const w of this.wanted(list, tags)) {
      if (!this.on(w.site)) continue;
      const name = w.name.toLowerCase();
      this.db
        .prepare(
          `INSERT OR IGNORE INTO site_tag_lists (site, name, next_page, st_json) VALUES (?, ?, 1, '{}')`,
        )
        .run(w.site, name);
      let r = this.listRow(w.site, name);
      const whole = (l: ListRow) => {
        out.done += l.pages ?? 1;
        out.total += l.pages ?? 1;
      };
      if (r.reading === null) {
        if (r.done_at !== null && (fresh === 0 || now - r.done_at < fresh)) {
          whole(r);
          continue;
        }
        this.db
          .prepare(
            `UPDATE site_tag_lists SET reading = ?, next_page = 1, pages = NULL, st_json = '{}'
             WHERE site = ? AND name = ?`,
          )
          .run(now, w.site, name);
        r = this.listRow(w.site, name);
      }
      const done = this.readList(r, w.name, priority, now);
      const after = this.listRow(w.site, name);
      const read = after.next_page - 1;
      if (done || r.done_at !== null) whole(after);
      else {
        out.done += read;
        out.total += Math.max(after.pages ?? 0, read + 1);
        out.ready = false;
        if (!out.sites.includes(w.site)) out.sites.push(w.site);
      }
    }
    return out;
  }

  private on(site: ListSite | 'mangaupdates'): boolean {
    return getSettings(this.db).fetch.sites[site]?.enabled !== false;
  }

  private listRow(site: ListSite, name: string): ListRow {
    return this.db
      .prepare('SELECT * FROM site_tag_lists WHERE site = ? AND name = ?')
      .get(site, name) as ListRow;
  }

  /** The answered pages of a list, in order; true once it is read to its end. */
  private readList(r: ListRow, shown: string, priority: number, now: number): boolean {
    const st: Asked = { ...{ req: {}, tries: {} }, ...parsed<Partial<Asked>>(r.st_json) };
    const cap = this.opts.maxPages;
    let page = r.next_page;
    let pages = r.pages;
    let ended = false;
    const work = this.db.prepare(
      `INSERT INTO site_tag_works (site, name, work_id, kind, titles_json, authors_json, score, seen)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?)
       ON CONFLICT (site, name, work_id) DO UPDATE SET kind = excluded.kind,
         titles_json = excluded.titles_json, authors_json = excluded.authors_json,
         score = excluded.score, seen = excluded.seen`,
    );
    this.db.transaction(() => {
      // A few pages a turn, so a round of the server stays short.
      for (let turn = 0; turn < AHEAD && !ended; turn++) {
        const last = Math.min(cap, pages ?? cap);
        // The first page says how many there are (Kakuyomu); AniList says only "one more".
        const ahead = page === 1 ? 1 : r.site === 'kakuyomu' ? AHEAD : 2;
        for (let p = page; p <= Math.min(last, page + ahead - 1); p++)
          this.ask(st, `p${p}`, () => this.listSpec(r, shown, p), priority, now);
        const got = this.ask(st, `p${page}`, () => this.listSpec(r, shown, page), priority, now);
        if (got.s === 'wait') break;
        const read: SitePage | null =
          got.s === 'none'
            ? { works: [], pages, more: false }
            : r.site === 'kakuyomu'
              ? parseKakuyomuTag(got.body.toString('utf8'), page)
              : parseAniListTag(got.body, shown);
        if (!read) {
          // Not the page expected: asked again, never taken as the end of the list.
          this.again(st, `p${page}`, priority, now);
          break;
        }
        for (const w of read.works)
          work.run(
            r.site,
            r.name,
            w.id,
            w.kind,
            JSON.stringify(w.titles),
            JSON.stringify(w.authors),
            w.score,
            r.reading,
          );
        pages = read.pages ?? pages;
        this.queue.forgetAnswer(st.req[`p${page}`]);
        delete st.req[`p${page}`];
        page++;
        ended = !read.more || page > cap;
      }
      if (ended) {
        this.db
          .prepare('DELETE FROM site_tag_works WHERE site = ? AND name = ? AND seen <> ?')
          .run(r.site, r.name, r.reading);
        this.db
          .prepare(
            `UPDATE site_tag_lists SET reading = NULL, next_page = 1, pages = ?, st_json = '{}', done_at = ?
             WHERE site = ? AND name = ?`,
          )
          .run(page - 1, now, r.site, r.name);
      } else
        this.db
          .prepare(
            'UPDATE site_tag_lists SET next_page = ?, pages = ?, st_json = ? WHERE site = ? AND name = ?',
          )
          .run(page, pages, JSON.stringify(st), r.site, r.name);
    })();
    return ended;
  }

  private listSpec(r: ListRow, shown: string, page: number): RequestSpec {
    const key = `tag:${r.name}:${r.reading}:${page}`;
    return r.site === 'kakuyomu'
      ? { site: 'kakuyomu', key, url: kakuyomuTagUrl(shown, page) }
      : {
          site: 'anilist',
          key,
          url: 'https://graphql.anilist.co',
          method: 'POST',
          body: JSON.stringify({ query: ANILIST_TAG_QUERY, variables: { t: shown, p: page } }),
          accept: 'application/json',
        };
  }

  private ask(
    st: Asked,
    slot: string,
    spec: () => RequestSpec,
    priority: number,
    now: number,
  ): Got {
    const id = (st.req[slot] ??= this.queue.enqueue({ ...spec(), priority }, null, now).id);
    const s = this.queue.requestState(id);
    if (s === 'gone') return { s: 'none' };
    if (s === 'done') {
      const body = this.queue.readAnswer(id);
      if (body) return { s: 'ok', body };
      this.again(st, slot, priority, now);
    } else if (s === 'failed') this.again(st, slot, priority, now);
    return { s: 'wait' };
  }

  private again(st: Asked, slot: string, priority: number, now: number): void {
    const n = (st.tries[slot] ?? 0) + 1;
    st.tries[slot] = n;
    const later = now + Math.min(RETRY_MAX_MS, RETRY_MIN_MS * 2 ** (n - 1));
    this.queue.requeue(st.req[slot], priority, now, later);
  }

  /** A work's page that isn't the one expected: asked again, a few times. False: given up. */
  private odd(st: Asked, slot: string, priority: number, now: number): boolean {
    const k = `odd:${slot}`;
    st.tries[k] = (st.tries[k] ?? 0) + 1;
    if (st.tries[k] >= ODD_PAGES) return false;
    this.again(st, slot, priority, now);
    return true;
  }

  // ------------------------------------------------------------------------- a work's own page

  /**
   * What a work's own page says: a Kakuyomu story's author names, or the categories MangaUpdates
   * has for an AniList manga. undefined while it is asked for; null: the site has no such page.
   */
  private detail<T>(
    site: 'kakuyomu' | 'mangaupdates',
    w: SiteWork,
    priority: number,
    now: number,
  ): T | null | undefined {
    const row = this.db
      .prepare('SELECT * FROM site_work_details WHERE site = ? AND work_id = ?')
      .get(site, w.id) as
      | { opened_at: number; st_json: string; done_at: number | null; result_json: string | null }
      | undefined;
    const fresh = this.opts.relistDays * DAY;
    const stale = row?.done_at != null && fresh > 0 && now - row.done_at >= fresh;
    if (row?.done_at != null && !stale)
      return row.result_json === null ? null : parsed<T>(row.result_json);
    const opened = !row || stale ? now : row.opened_at;
    const st: Asked = {
      ...{ req: {}, tries: {} },
      ...(row && !stale ? parsed<Partial<Asked>>(row.st_json) : {}),
    };
    const res = (
      site === 'kakuyomu'
        ? this.story(st, w, opened, priority, now)
        : this.mangaUpdates(st, w, opened, priority, now)
    ) as T | null | undefined;
    this.db
      .prepare(
        `INSERT INTO site_work_details (site, work_id, opened_at, st_json, done_at, result_json)
         VALUES (?, ?, ?, ?, ?, ?)
         ON CONFLICT (site, work_id) DO UPDATE SET opened_at = excluded.opened_at,
           st_json = excluded.st_json, done_at = excluded.done_at, result_json = excluded.result_json`,
      )
      .run(
        site,
        w.id,
        opened,
        res === undefined ? JSON.stringify(st) : '{}',
        res === undefined ? null : now,
        res ? JSON.stringify(res) : null,
      );
    return res;
  }

  /** How far a work's own pages are: one more answer may be needed than those asked for. */
  private howFar(site: string, id: string): number {
    const row = this.db
      .prepare('SELECT st_json FROM site_work_details WHERE site = ? AND work_id = ?')
      .get(site, id) as { st_json: string } | undefined;
    const asked = Object.keys(row ? (parsed<Partial<Asked>>(row.st_json).req ?? {}) : {}).length;
    return asked < 2 ? 0 : (asked - 1) / (asked + 1);
  }

  private story(st: Asked, w: SiteWork, opened: number, priority: number, now: number) {
    const g = this.ask(
      st,
      'w',
      () => ({ site: 'kakuyomu', key: `work:${w.id}:${opened}`, url: kakuyomuWorkUrl(w.id) }),
      priority,
      now,
    );
    if (g.s === 'wait') return undefined;
    if (g.s === 'none') return null;
    const p = parseKakuyomuWork(g.body.toString('utf8'), w.id);
    if (!p) return this.odd(st, 'w', priority, now) ? undefined : null;
    this.queue.forgetAnswer(st.req.w);
    return p;
  }

  private mangaUpdates(st: Asked, w: SiteWork, opened: number, priority: number, now: number) {
    const keys = new Set(w.titles.map(catalogKey).filter((k): k is string => k !== null));
    // The Japanese title first, then the one in Latin letters.
    for (const [i, title] of w.titles.slice(0, 2).entries()) {
      const s = this.ask(
        st,
        `s${i}`,
        () => ({
          site: 'mangaupdates',
          key: `search:${w.id}:${i}:${opened}`,
          url: `${MANGAUPDATES_API}series/search`,
          method: 'POST',
          body: JSON.stringify({ search: title.slice(0, 200), type: ['Manga'], perpage: 10 }),
          accept: 'application/json',
        }),
        priority,
        now,
      );
      if (s.s === 'wait') return undefined;
      const hits = s.s === 'ok' ? parseMangaUpdatesSearch(s.body) : [];
      if (!hits) {
        if (this.odd(st, `s${i}`, priority, now)) return undefined;
        continue;
      }
      const same = hits.filter((h) => h.titles.some((t) => keys.has(catalogKey(t) ?? '')));
      for (const h of same.slice(0, MU_TRIES)) {
        const g = this.ask(
          st,
          `m${h.id}`,
          () => ({
            site: 'mangaupdates',
            key: `series:${h.id}:${opened}`,
            url: `${MANGAUPDATES_API}series/${h.id}`,
            accept: 'application/json',
          }),
          priority,
          now,
        );
        if (g.s === 'wait') return undefined;
        if (g.s === 'none') continue;
        const p = parseMangaUpdatesSeries(g.body);
        if (!p) {
          if (this.odd(st, `m${h.id}`, priority, now)) return undefined;
          continue;
        }
        if (p.titles.some((t) => keys.has(catalogKey(t) ?? ''))) return p;
      }
    }
    return null;
  }

  // -------------------------------------------------------------------------------- the books

  /** The stored lists of a tag, by title. */
  private index(list: TagListSetting, t: UserTag): TagIndex {
    const n = siteNamesOf(list, t.id).names;
    const out: TagIndex = { stories: new Map(), works: new Map(), mu: n.mangaupdates ?? [] };
    const read = this.db.prepare(
      `SELECT work_id, kind, titles_json, authors_json, score FROM site_tag_works
       WHERE site = ? AND name = ?`,
    );
    const put = (to: Map<string, SiteWork[]>, key: string, w: SiteWork) => {
      const l = to.get(key);
      if (!l) to.set(key, [w]);
      else if (!l.some((x) => x.id === w.id)) l.push(w);
    };
    for (const [site, names] of [
      ['kakuyomu', n.kakuyomu ?? []],
      ['anilist', n.aniTag ?? []],
    ] as const)
      for (const name of names)
        for (const r of read.all(site, name.toLowerCase()) as {
          work_id: string;
          kind: SiteWork['kind'];
          titles_json: string;
          authors_json: string;
          score: number;
        }[]) {
          const w: SiteWork = {
            id: r.work_id,
            kind: r.kind,
            titles: parsed<string[]>(r.titles_json),
            authors: parsed<string[]>(r.authors_json),
            score: r.score,
          };
          if (site === 'kakuyomu')
            for (const k of w.titles.flatMap(storyKeys)) put(out.stories, k, w);
          else for (const k of w.titles.flatMap(workKeys)) put(out.works, k, w);
        }
    return out;
  }

  /**
   * The tags the stored lists state for these books. A work whose own page is needed (the author
   * of a story, MangaUpdates' word on a manga) is asked for: call again until `open` is empty.
   */
  async find(
    list: TagListSetting,
    tags: readonly UserTag[],
    books: Iterable<LookedBook>,
    priority: number,
    now = Date.now(),
    /** False: only what is stored, nothing asked for. */
    asking = true,
  ): Promise<SiteFinds> {
    const mine = tags.filter((t) => t.ja).map((t) => ({ t, ix: this.index(list, t) }));
    const out: SiteFinds = { found: new Map(), again: new Set(), open: new Map(), works: 0 };
    const { anilistMinRank: min, mangaUpdatesMinVotes: votes } = this.opts;
    const details = new Map<string, unknown>();
    const detail = <T>(site: 'kakuyomu' | 'mangaupdates', w: SiteWork): T | null | undefined => {
      const k = `${site}:${w.id}`;
      if (!details.has(k)) {
        const d =
          asking && this.on(site)
            ? this.detail<T>(site, w, priority, now)
            : this.stored<T>(site, w.id);
        details.set(k, d);
        out.works++;
        if (d === undefined) out.open.set(k, this.howFar(site, w.id));
      }
      if (details.get(k) === undefined) open = true;
      return details.get(k) as T | null | undefined;
    };
    let n = 0;
    let open = false;
    for (const b of books) {
      open = false;
      if (++n % SLICE === 0) await wait();
      const keys = bookKeys(b);
      for (const { t, ix } of mine) {
        const by = new Set<SiteSource>();
        for (const k of keys.story)
          for (const w of ix.stories.get(k) ?? [])
            if (
              sameAuthor(b.authors, w.authors) ||
              sameAuthor(b.authors, detail<{ authors: string[] }>('kakuyomu', w)?.authors ?? [])
            )
              by.add('kakuyomu');
        for (const k of keys.catalog)
          for (const w of ix.works.get(k) ?? []) {
            if (w.kind !== b.kind || otherAuthor(b.authors, w.authors)) continue;
            if (b.kind === 'novel') {
              if (w.score >= min) by.add('anilist');
              continue;
            }
            const mu = detail<{ categories: Record<string, number> }>('mangaupdates', w);
            if (mu && (mangaUpdatesVotes(mu.categories, ix.mu) ?? -Infinity) >= votes)
              by.add('anilist+mangaupdates');
          }
        if (open) out.again.add(b.key);
        if (!by.size) continue;
        const got = out.found.get(b.key) ?? new Map<string, SiteSource[]>();
        got.set(t.id, [...by].sort());
        out.found.set(b.key, got);
      }
    }
    return out;
  }

  private stored<T>(site: string, id: string): T | null {
    const r = this.db
      .prepare('SELECT result_json FROM site_work_details WHERE site = ? AND work_id = ?')
      .get(site, id) as { result_json: string | null } | undefined;
    return r?.result_json ? parsed<T>(r.result_json) : null;
  }
}
