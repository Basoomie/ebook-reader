/**
 * Manga genres from the catalogs (2026-12-05), pure parsers of the three sources' answers:
 * AniList's GraphQL JSON, MyAnimeList's manga pages (HTML) and Japanese Wikipedia's API (JSON
 * with the page's wikitext). Fixtures: tests/fixtures/manga-catalogs (cut from the real answers).
 */

/** AniList's search: the fields the match and the rule read (idMal leads to MyAnimeList). */
export const ANILIST_CATALOG_QUERY = `query ($s: String) { Page(perPage: 5) { media(search: $s, type: MANGA) { id idMal format title { romaji english native } synonyms genres tags { name rank isMediaSpoiler } staff(perPage: 8) { edges { role node { name { full native } } } } } } }`;

export interface AniHit {
  id: number;
  idMal: number | null;
  format: string | null;
  titles: string[];
  genres: string[];
  /** Non-spoiler tags with their rank (percent). */
  tags: { name: string; rank: number }[];
  /** The staff's names, native and full. */
  staff: string[];
}

export function parseAniList(body: Buffer | string | null): AniHit[] | null {
  if (!body) return null;
  try {
    const j = JSON.parse(body.toString()) as {
      data?: { Page?: { media?: Record<string, any>[] } };
    };
    const media = j.data?.Page?.media;
    if (!Array.isArray(media)) return null;
    return media.map((m) => ({
      id: Number(m.id),
      idMal: typeof m.idMal === 'number' ? m.idMal : null,
      format: typeof m.format === 'string' ? m.format : null,
      titles: [m.title?.native, m.title?.romaji, m.title?.english, ...(m.synonyms ?? [])].filter(
        (x): x is string => typeof x === 'string' && x.length > 0,
      ),
      genres: Array.isArray(m.genres) ? m.genres.filter((x: unknown) => typeof x === 'string') : [],
      tags: (Array.isArray(m.tags) ? m.tags : [])
        .filter((t: any) => t && !t.isMediaSpoiler && typeof t.name === 'string')
        .map((t: any) => ({ name: t.name as string, rank: Number(t.rank) || 0 })),
      staff: ((m.staff?.edges ?? []) as any[])
        .flatMap((e) => [e?.node?.name?.native, e?.node?.name?.full])
        .filter((x): x is string => typeof x === 'string' && x.length > 0),
    }));
  } catch {
    return null;
  }
}

export interface MalPage {
  /** The Japanese title ("Japanese:" row). */
  jp: string | null;
  type: string | null;
  genres: string[];
  themes: string[];
  demographics: string[];
  /** The author pages ("/people/<id>/…"), at most three. */
  people: string[];
}

const dark = (html: string, label: string): string | null => {
  const m = html.match(
    new RegExp(`<span class="dark_text">${label}:</span>([\\s\\S]*?)(?:</div>|<br>)`),
  );
  return m ? m[1] : null;
};
const titles = (blk: string | null): string[] =>
  blk ? [...blk.matchAll(/title="([^"]+)"/g)].map((x) => x[1]) : [];

/** A MyAnimeList manga page, or null when it isn't one (no Information block). */
export function parseMalPage(html: string | null): MalPage | null {
  if (!html || !/<span class="dark_text">Type:<\/span>/.test(html)) return null;
  const jpRow = (html.match(/<span class="dark_text">Japanese:<\/span>\s*([^<]+)</) ?? [])[1];
  const type = (html.match(/<span class="dark_text">Type:<\/span>\s*(?:<a[^>]*>)?([^<]+)</) ??
    [])[1];
  const authors =
    (html.match(/<span class="dark_text">Authors:<\/span>([\s\S]*?)<\/div>/) ?? [])[1] ?? '';
  return {
    jp: jpRow?.trim() || null,
    type: type?.trim() || null,
    genres: titles(dark(html, 'Genres?')),
    themes: titles(dark(html, 'Themes?')),
    demographics: titles(dark(html, 'Demographics?')),
    people: [...authors.matchAll(/href="(\/people\/\d+[^"]*)"/g)].map((m) => m[1]).slice(0, 3),
  };
}

/** The manga ids of a MyAnimeList search page, in order, at most three. */
export function parseMalSearch(html: string | null): number[] {
  if (!html) return [];
  const ids: number[] = [];
  for (const m of html.matchAll(/myanimelist\.net\/manga\/(\d+)\//g)) {
    const id = Number(m[1]);
    if (!ids.includes(id)) ids.push(id);
    if (ids.length === 3) break;
  }
  return ids;
}

/** A MyAnimeList people page: the Japanese names (family+given, given+family, alternates). */
export function parseMalPerson(html: string | null): string[] {
  if (!html) return [];
  const grab = (l: string) => (html.match(new RegExp(`${l}:</span>\\s*([^<]*)<`)) ?? [])[1] ?? '';
  const fam = grab('Family name').trim();
  const giv = grab('Given name').trim();
  const alt = grab('Alternate names');
  return [fam + giv, giv + fam, ...alt.split(',').map((x) => x.trim())].filter(Boolean);
}

export interface WikiPage {
  title: string;
  text: string;
}

/** The pages of a Wikipedia API answer (revisions with the wikitext). */
export function parseWikiPages(body: Buffer | string | null): WikiPage[] | null {
  if (!body) return null;
  try {
    const j = JSON.parse(body.toString()) as {
      query?: { pages?: Record<string, any> };
    };
    const pages = j.query?.pages;
    if (!pages) return null;
    return Object.values(pages)
      .filter((p) => p?.revisions?.[0]?.slots?.main?.['*'])
      .map((p) => ({ title: String(p.title), text: String(p.revisions[0].slots.main['*']) }));
  } catch {
    return null;
  }
}

/** The page has an animanga infobox (a manga or anime work's page, not a person's or a place's). */
export const isAnimanga = (wikitext: string): boolean => /Infobox animanga/i.test(wikitext);

/** The infobox's ジャンル line, markup removed ("コメディ・ホームドラマ"), or null. */
export function wikiGenre(wikitext: string): string | null {
  const m = wikitext.match(/\|[ \t]*ジャンル[ \t]*=[ \t]*([^\n]*)/);
  if (!m) return null;
  const t = m[1]
    .replace(/<ref[^>]*\/>|<ref[\s\S]*?<\/ref>/g, '')
    .replace(/\{\{[^}]*\}\}/g, '')
    .replace(/\[\[(?:[^\]|]*\|)?([^\]]*)\]\]/g, '$1')
    .replace(/<br\s*\/?>/g, '、')
    .trim();
  return t || null;
}
