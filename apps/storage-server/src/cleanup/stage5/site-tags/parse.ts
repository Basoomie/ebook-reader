/**
 * The free sites' answers for a tag, pure parsers (docs/design/tag-list-all-libraries.md 3.1):
 * Kakuyomu's tag pages and story pages, AniList's works with a tag, MangaUpdates' search and
 * series pages. Nothing here knows any tag: the names asked come from "Tags you can pick".
 * null = not the page expected (never read as "no work has the tag").
 */

/** A work a site lists under a tag. */
export interface SiteWork {
  id: string;
  /** null where the site doesn't say (Kakuyomu: the story, whatever was made of it). */
  kind: 'novel' | 'manga' | null;
  titles: string[];
  /** Its author's names, as the list shows them (AniList: its staff). */
  authors: string[];
  /** AniList's rank of the tag (percent); 100 where the author gave it. */
  score: number;
}

export interface SitePage {
  works: SiteWork[];
  /** Pages in all, where the site says so. */
  pages: number | null;
  /** Another page follows. */
  more: boolean;
}

const str = (x: unknown): x is string => typeof x === 'string' && x.trim() !== '';
const text = (html: string) =>
  html
    .replace(/<[^>]*>/g, '')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&#0?39;/g, "'")
    .replace(/&amp;/g, '&')
    .trim();

// ---------------------------------------------------------------------------------- Kakuyomu

export const KAKUYOMU_PER_PAGE = 50;
export const kakuyomuTagUrl = (tag: string, page: number) =>
  `https://kakuyomu.jp/tags/${encodeURIComponent(tag)}?page=${page}`;
export const kakuyomuWorkUrl = (id: string) => `https://kakuyomu.jp/works/${id}`;

/** One page of a tag's stories, most popular first. */
export function parseKakuyomuTag(html: string, page: number): SitePage | null {
  const total = html.match(/([\d,]+)\s*作品/);
  const cards = html.split(/<h3 class="widget-workCard-title">/).slice(1);
  if (!total && !cards.length) return null;
  const works: SiteWork[] = [];
  for (const c of cards) {
    const w = c.match(
      /<a href="\/works\/(\d+)"[^>]*widget-workCard-titleLabel[^>]*>([\s\S]*?)<\/a>/,
    );
    if (!w) continue;
    const a = c.match(/<a[^>]*widget-workCard-authorLabel[^>]*>([\s\S]*?)<\/a>/);
    works.push({
      id: w[1],
      kind: null,
      titles: [text(w[2])],
      authors: a ? [text(a[1])] : [],
      score: 100,
    });
  }
  const n = total ? Number(total[1].replace(/,/g, '')) : null;
  const pages = n === null ? null : Math.ceil(n / KAKUYOMU_PER_PAGE);
  return { works, pages, more: works.length > 0 && (pages === null || page < pages) };
}

/** A story's own page: every name of its author (the account's, and the one the book is by). */
export function parseKakuyomuWork(html: string, id: string): { authors: string[] } | null {
  const d = html.match(/id="__NEXT_DATA__"[^>]*>([\s\S]*?)<\/script>/);
  if (!d) return null;
  try {
    const all = (
      JSON.parse(d[1]) as {
        props?: { pageProps?: { __APOLLO_STATE__?: Record<string, Record<string, unknown>> } };
      }
    ).props?.pageProps?.__APOLLO_STATE__;
    const w = all?.[`Work:${id}`];
    if (!all || !w) return null;
    const u = all[(w.author as { __ref?: string } | null)?.__ref ?? ''];
    return { authors: [u?.activityName, w.alternateAuthorName, u?.name].filter(str) };
  } catch {
    return null;
  }
}

// ----------------------------------------------------------------------------------- AniList

export const ANILIST_PER_PAGE = 50;
/** Japanese works with a tag (never adult ones), a page at a time. */
export const ANILIST_TAG_QUERY = `query ($t: String, $p: Int) { Page(page: $p, perPage: ${ANILIST_PER_PAGE}) { pageInfo { hasNextPage } media(type: MANGA, tag: $t, minimumTagRank: 1, countryOfOrigin: JP, isAdult: false, sort: ID) { id format title { native romaji } synonyms tags { name rank } staff(perPage: 8) { edges { node { name { native full alternative } } } } } } }`;

export function parseAniListTag(body: Buffer | string, tag: string): SitePage | null {
  try {
    const page = (JSON.parse(body.toString()) as { data?: { Page?: Record<string, any> } }).data
      ?.Page;
    if (!Array.isArray(page?.media)) return null;
    const works = (page.media as Record<string, any>[]).flatMap((m) => {
      const rank = (m.tags ?? []).find(
        (t: any) => str(t?.name) && t.name.toLowerCase() === tag.toLowerCase(),
      )?.rank;
      if (typeof rank !== 'number') return [];
      return [
        {
          id: String(m.id),
          kind: m.format === 'NOVEL' ? ('novel' as const) : ('manga' as const),
          titles: [m.title?.native, m.title?.romaji, ...(m.synonyms ?? [])].filter(str),
          authors: ((m.staff?.edges ?? []) as any[])
            .flatMap((e) => [
              e?.node?.name?.native,
              e?.node?.name?.full,
              ...(e?.node?.name?.alternative ?? []),
            ])
            .filter(str),
          score: rank,
        },
      ];
    });
    return { works, pages: null, more: page.pageInfo?.hasNextPage === true };
  } catch {
    return null;
  }
}

// ------------------------------------------------------------------------------ MangaUpdates

export const MANGAUPDATES_API = 'https://api.mangaupdates.com/v1/';

/** The manga a search found: their ids with the titles it shows (the one that matched too). */
export function parseMangaUpdatesSearch(
  body: Buffer | string,
): { id: string; titles: string[] }[] | null {
  try {
    const r = (JSON.parse(body.toString()) as { results?: Record<string, any>[] }).results;
    if (!Array.isArray(r)) return null;
    return r.flatMap((x) =>
      x?.record?.series_id === undefined
        ? []
        : [
            {
              id: String(x.record.series_id),
              titles: [x.hit_title, x.record.title].filter(str).map(text),
            },
          ],
    );
  } catch {
    return null;
  }
}

/** A manga's page: every title, and its categories with the readers' votes for less against. */
export function parseMangaUpdatesSeries(
  body: Buffer | string,
): { titles: string[]; categories: Record<string, number> } | null {
  try {
    const j = JSON.parse(body.toString()) as Record<string, any>;
    if (!str(j.title)) return null;
    const categories: Record<string, number> = {};
    for (const c of (j.categories ?? []) as Record<string, any>[])
      if (str(c?.category))
        categories[c.category] = (Number(c.votes_plus) || 0) - (Number(c.votes_minus) || 0);
    return {
      titles: [j.title, ...((j.associated ?? []) as any[]).map((a) => a?.title)]
        .filter(str)
        .map(text),
      categories,
    };
  } catch {
    return null;
  }
}

/**
 * How MangaUpdates words a category about a character: the word itself, or the word and whose
 * trait it is ("… Character/s", "… Female Lead"). Any other longer category is another thing.
 */
const MU_ROLES =
  /^(?:character(?:\/s|s)?|protagonist|(?:fe)?male lead|(?:fe)?male protagonist|seme|uke)$/;

/** The readers' votes MangaUpdates has for a tag's name on a manga (null: not listed). */
export function mangaUpdatesVotes(
  categories: Readonly<Record<string, number>>,
  names: readonly string[],
): number | null {
  let best: number | null = null;
  for (const [cat, votes] of Object.entries(categories)) {
    const c = cat.toLowerCase();
    const is = names.some((raw) => {
      const n = raw.toLowerCase();
      return c === n || (c.startsWith(`${n} `) && MU_ROLES.test(c.slice(n.length + 1)));
    });
    if (is && (best === null || votes > best)) best = votes;
  }
  return best;
}
