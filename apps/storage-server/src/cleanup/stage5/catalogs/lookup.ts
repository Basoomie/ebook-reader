/**
 * One manga work's lookup on the three catalogs, resumable through the fetch queue (no state but
 * the request ids): AniList (the name, an author in common), MyAnimeList (the page AniList names,
 * else a search by the Japanese name whose page has an equal Japanese title and an author in
 * common) and Japanese Wikipedia (the page named like the series, an animanga infobox, an author
 * in its text). A request that failed is put back in line with a growing wait, never taken as
 * "not found" (a refused search never decides a book: lessons 4); only 404/410 is "not found".
 */
import { createHash } from 'crypto';
import type { FetchQueue, RequestSpec } from '../../stage4/queue';
import {
  ANILIST_CATALOG_QUERY,
  parseAniList,
  parseMalPage,
  parseMalPerson,
  parseMalSearch,
  parseWikiPages,
  wikiGenre,
  type MalPage,
} from './parse';
import { malIsSeries, nameKey, pickAniList, pickWiki, wikiTitles } from './match';

/** Raised when the matching or the parsing changes (every work is looked at again, from cache). */
export const CATALOG_RULES_VERSION = 1;

const ANILIST_URL = 'https://graphql.anilist.co';
const RETRY_MIN_MS = 10 * 60_000;
const RETRY_MAX_MS = 2 * 3_600_000;

export interface CatalogResult {
  ani: {
    id: number;
    genres: string[];
    tags: { name: string; rank: number }[];
  } | null;
  mal: {
    id: number;
    how: 'anilist' | 'search';
    genres: string[];
    themes: string[];
  } | null;
  wiki: { title: string; genre: string | null } | null;
}

/** The lookup's own bookkeeping: the request id of each question, and the tries of a failed one. */
export interface LookupState {
  req: Record<string, number>;
  tries: Record<string, number>;
}

export const emptyLookupState = (): LookupState => ({ req: {}, tries: {} });

type Got = { s: 'wait' } | { s: 'none' } | { s: 'ok'; body: Buffer };

class Asker {
  changed = false;
  constructor(
    private readonly q: FetchQueue,
    readonly st: LookupState,
    private readonly priority: number,
    private readonly now: number,
  ) {}

  get(slot: string, spec: () => RequestSpec): Got {
    let id = this.st.req[slot];
    if (id === undefined) {
      id = this.q.enqueue({ ...spec(), priority: this.priority }, null, this.now).id;
      this.st.req[slot] = id;
      this.changed = true;
    }
    const s = this.q.requestState(id);
    if (s === 'gone') return { s: 'none' };
    if (s === 'done') {
      const body = this.q.readAnswer(id);
      if (body) return { s: 'ok', body };
      // The cached answer is gone: asked again once.
      this.retry(id, slot);
      return { s: 'wait' };
    }
    if (s === 'failed') this.retry(id, slot);
    return { s: 'wait' };
  }

  private retry(id: number, slot: string): void {
    const n = (this.st.tries[slot] ?? 0) + 1;
    this.st.tries[slot] = n;
    this.changed = true;
    this.q.requeue(
      id,
      this.priority,
      this.now,
      this.now + Math.min(RETRY_MAX_MS, RETRY_MIN_MS * 2 ** (n - 1)),
    );
  }
}

const aniSpec = (name: string): RequestSpec => ({
  site: 'anilist',
  key: `catalog:${nameKey(name)}`,
  url: ANILIST_URL,
  method: 'POST',
  body: JSON.stringify({ query: ANILIST_CATALOG_QUERY, variables: { s: name.slice(0, 100) } }),
  accept: 'application/json',
});
const malSearchSpec = (name: string): RequestSpec => ({
  site: 'myanimelist',
  key: `search:${nameKey(name)}`,
  url: `https://myanimelist.net/manga.php?q=${encodeURIComponent(name.slice(0, 60))}&cat=manga`,
});
const malPageSpec = (id: number): RequestSpec => ({
  site: 'myanimelist',
  key: `manga:${id}`,
  url: `https://myanimelist.net/manga/${id}`,
});
const malPersonSpec = (path: string): RequestSpec => ({
  site: 'myanimelist',
  key: `people:${path}`,
  url: `https://myanimelist.net${path}`,
});
const wikiSpec = (name: string): RequestSpec => {
  const titles = wikiTitles(name);
  return {
    site: 'jawiki',
    key: `titles:${createHash('sha1').update(titles.join('|')).digest('hex')}`,
    url: `https://ja.wikipedia.org/w/api.php?action=query&format=json&redirects=1&prop=revisions&rvprop=content&rvslots=main&titles=${encodeURIComponent(titles.join('|'))}`,
    accept: 'application/json',
  };
};

type Branch<T> = { s: 'wait' } | { s: 'done'; value: T };

/**
 * Advances the lookup as far as the answers on hand allow. `done` carries the result; `wait`
 * means a request is out (its id is in the state); `changed` says the state must be saved.
 */
export function advanceLookup(
  q: FetchQueue,
  st: LookupState,
  name: string,
  authors: readonly string[],
  priority: number,
  now = Date.now(),
): { done: CatalogResult | null; changed: boolean } {
  const a = new Asker(q, st, priority, now);

  // AniList.
  const aniRes: Branch<ReturnType<typeof pickAniList>> = (() => {
    const g = a.get('ani', () => aniSpec(name));
    if (g.s === 'wait') return { s: 'wait' };
    if (g.s === 'none') return { s: 'done', value: null };
    const hits = parseAniList(g.body);
    return { s: 'done', value: hits ? pickAniList(name, authors, hits) : null };
  })();

  // Japanese Wikipedia (independent of the others).
  const wikiRes: Branch<CatalogResult['wiki']> = (() => {
    const g = a.get('wiki', () => wikiSpec(name));
    if (g.s === 'wait') return { s: 'wait' };
    if (g.s === 'none') return { s: 'done', value: null };
    const pages = parseWikiPages(g.body);
    const p = pages ? pickWiki(authors, pages) : null;
    return { s: 'done', value: p ? { title: p.title, genre: wikiGenre(p.text) } : null };
  })();

  // MyAnimeList: the page AniList names, else a search.
  const malRes: Branch<CatalogResult['mal']> = (() => {
    if (aniRes.s === 'wait') return { s: 'wait' };
    const malOf = (id: number, how: 'anilist' | 'search', p: MalPage) => ({
      id,
      how,
      genres: p.genres,
      themes: p.themes,
    });
    const idMal = aniRes.value?.hit.idMal ?? null;
    if (idMal) {
      const g = a.get(`mp:${idMal}`, () => malPageSpec(idMal));
      if (g.s === 'wait') return { s: 'wait' };
      const p = g.s === 'ok' ? parseMalPage(g.body.toString('utf8')) : null;
      return { s: 'done', value: p ? malOf(idMal, 'anilist', p) : null };
    }
    const s = a.get('ms', () => malSearchSpec(name));
    if (s.s === 'wait') return { s: 'wait' };
    if (s.s === 'none') return { s: 'done', value: null };
    for (const id of parseMalSearch(s.body.toString('utf8'))) {
      const g = a.get(`mc:${id}`, () => malPageSpec(id));
      if (g.s === 'wait') return { s: 'wait' };
      if (g.s === 'none') continue;
      const p = parseMalPage(g.body.toString('utf8'));
      // Cheap checks first: the Japanese title and the kind, before any people page is asked.
      if (!p || !p.jp || nameKey(p.jp) !== nameKey(name)) continue;
      if (p.type === 'Light Novel' || p.type === 'Novel') continue;
      const names: string[] = [];
      for (const path of p.people) {
        if (!/^\/people\/\d+[\w%.\-/]*$/.test(path)) continue;
        const pg = a.get(`mq:${path}`, () => malPersonSpec(path));
        if (pg.s === 'wait') return { s: 'wait' };
        if (pg.s === 'ok') names.push(...parseMalPerson(pg.body.toString('utf8')));
      }
      if (malIsSeries(name, authors, p, names)) return { s: 'done', value: malOf(id, 'search', p) };
    }
    return { s: 'done', value: null };
  })();

  if (aniRes.s === 'wait' || wikiRes.s === 'wait' || malRes.s === 'wait')
    return { done: null, changed: a.changed };
  const pick = aniRes.value;
  return {
    done: {
      ani: pick ? { id: pick.hit.id, genres: pick.hit.genres, tags: pick.hit.tags } : null,
      mal: malRes.value,
      wiki: wikiRes.value,
    },
    changed: a.changed,
  };
}
