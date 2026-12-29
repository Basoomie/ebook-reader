/**
 * The only hosts the fetch container ever talks to (https only). The server hands out the
 * requests; anything outside this list is refused here, whatever the server asks.
 * WP21c (the audiobook cleanup) added Audible's catalog API and its sample audio, kikubon and
 * audiobook.jp, and audiobook.jp's sample audio, which lives on Google's shared storage host:
 * that host is allowed only under audiobook.jp's own sample folder (found on its product pages
 * 2026-11-19: `<audio id="sample-audio" src="https://storage.googleapis.com/otobank-abjp-core-prod.appspot.com/audios/sample/<id>.mp3">`).
 */
export const ALLOWED_HOSTS: readonly string[] = [
  'www.amazon.co.jp',
  'm.media-amazon.com',
  'images-na.ssl-images-amazon.com',
  'bookwalker.jp',
  'rimg.bookwalker.jp',
  'ranobedb.org',
  'id.ndl.go.jp',
  'bookmeter.com',
  'learnnatively.com',
  'api.audible.co.jp',
  'samples.audible.com',
  'kikubon.jp',
  'audiobook.jp',
  // Store ids on several books (1.5.0, 2026-11-28): NDL Search's ISBN records.
  'ndlsearch.ndl.go.jp',
  // The English audiobook library (1.6.0, WP22a): Audible US's and UK's catalog API (their
  // sample audio is on samples.audible.com, above).
  'api.audible.com',
  'api.audible.co.uk',
  // Manga part C (1.7.0, 2026-11-30): an English series folder's Japanese title (AniList's API).
  'graphql.anilist.co',
  // Ids of another volume (1.8.0, 2026-11-30): openBD's records of ISBNs (the publisher's
  // registration; one POST names up to 1,000 ISBNs).
  'api.openbd.jp',
  // Manga genres from the catalogs (1.9.0, 2026-12-05): MyAnimeList's manga pages and search
  // (its API refuses clients without a key) and Japanese Wikipedia's API (a page's infobox).
  'myanimelist.net',
  'ja.wikipedia.org',
  // English books part D (1.10.0, 2026-12-05): Amazon US's Kindle search and pages, Goodreads'
  // book pages (never its search: the server asks only /book/ paths), Open Library's API and
  // J-Novel Club's API. Only the main fetcher is given these (the server's queue).
  'www.amazon.com',
  'www.goodreads.com',
  'openlibrary.org',
  'labs.j-novel.club',
  // Whom a new light novel is for (1.11.0, 2026-12-28): BookLive's search.
  'booklive.jp',
  // The user's tags on the free sites (1.12.0, 2026-12-29): Kakuyomu's tag and story pages, and
  // MangaUpdates' API.
  'kakuyomu.jp',
  'api.mangaupdates.com'
];

/** Hosts allowed only under one path (a shared host: only this site's folder on it). */
export const ALLOWED_PREFIXES: readonly { host: string; path: string }[] = [
  { host: 'storage.googleapis.com', path: '/otobank-abjp-core-prod.appspot.com/audios/sample/' },
  // Google Books' book pages (1.5.0, 2026-11-28: a google id's volume; its API refuses requests
  // without a key).
  { host: 'books.google.co.jp', path: '/books' },
  // English books part D (1.10.0): Google Books' English book pages by ISBN (keyless).
  { host: 'books.google.com', path: '/books' }
];

/** The request goes to an allowed host over https (no login part, default port). */
export function allowedUrl(raw: string): URL | null {
  let u: URL;
  try {
    u = new URL(raw);
  } catch {
    return null;
  }
  if (u.protocol !== 'https:' || u.username || u.password || (u.port && u.port !== '443'))
    return null;
  if (ALLOWED_HOSTS.includes(u.hostname)) return u;
  // The path as the server will see it (URL normalises "..", so it can't climb out).
  return ALLOWED_PREFIXES.some((p) => p.host === u.hostname && u.pathname.startsWith(p.path))
    ? u
    : null;
}

/** Sites that refuse a browser-style agent and answer a program that names itself. */
const NAMED = new Set(['ja.wikipedia.org', 'booklive.jp', 'kakuyomu.jp', 'api.mangaupdates.com']);
export const namesItself = (hostname: string): boolean => NAMED.has(hostname);
