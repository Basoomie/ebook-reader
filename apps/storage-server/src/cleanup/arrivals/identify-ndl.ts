/**
 * Manga part C held books, plan H (2026-12-01; the user: "yes"): a print edition never sold
 * digitally (よつばと! before its digital release, the old 美少女戦士セーラームーン, 鉄腕アトム in
 * 講談社's 手塚治虫漫画全集) has no BOOK☆WALKER record of its own, or only another edition's. NDL
 * Search holds the print records: those of the book's work and volume number with an ISBN are
 * candidates, and a candidate counts only when its cover (NDL's thumbnail by ISBN) is the book's
 * first page, as a store record's must be. Exactly one ISBN so shown identifies the book (title,
 * people, series, number and ISBN; no store link: none is sold); none or several: it waits for you.
 */
import { personKey } from '../stage4/ndl-credits';

/** At most this many candidates' covers are asked for (one request each). */
export const NDL_COVERS_MAX = 6;

export interface NdlPrint {
  isbn: string;
  title: string;
  vol: string;
  creators: string[];
}

const unescape = (s: string): string =>
  s
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'")
    .replace(/&amp;/g, '&')
    .trim();

/** NDL Search's OpenSearch items with their ISBN (pure); null when the body is not an answer. */
export function parseNdlPrints(body: Buffer | string): NdlPrint[] | null {
  const h = typeof body === 'string' ? body : body.toString('utf8');
  if (!/<rss[\s>]/.test(h) || !/<channel>/.test(h)) return null;
  const out: NdlPrint[] = [];
  for (const m of h.matchAll(/<item>([\s\S]*?)<\/item>/g)) {
    const s = m[1];
    const isbn = /<dc:identifier xsi:type="dcndl:ISBN(?:13)?">([^<]*)<\/dc:identifier>/.exec(
      s,
    )?.[1];
    const digits = (isbn ?? '').replace(/[^0-9Xx]/g, '');
    if (digits.length !== 10 && digits.length !== 13) continue;
    out.push({
      isbn: digits.toUpperCase(),
      title: unescape(/<title>([^<]*)<\/title>/.exec(s)?.[1] ?? ''),
      vol: unescape(/<dcndl:volume>([^<]*)<\/dcndl:volume>/.exec(s)?.[1] ?? ''),
      creators: [...s.matchAll(/<dc:creator>([^<]*)<\/dc:creator>/g)].map((x) => unescape(x[1])),
    });
  }
  return out;
}

/** A work's name as NDL's main title is compared (the part before 「 : 」 or 「 = 」). */
function workOf(title: string, key: (s: string) => string): string {
  return key(title.split(/\s[:=]\s|：|＝/u)[0]);
}

/**
 * The prints of the book's work and volume (pure): NDL's main title is the work's name (by
 * `key`, the identification's own name key), its volume the book's number. One per ISBN, in
 * NDL's order, at most NDL_COVERS_MAX.
 */
export function ndlCandidates(
  prints: NdlPrint[],
  work: string,
  volume: number | null,
  key: (s: string) => string,
): NdlPrint[] {
  const want = key(work);
  if (!want || volume === null) return [];
  const seen = new Set<string>();
  const out: NdlPrint[] = [];
  for (const p of prints) {
    const v = Number(p.vol.normalize('NFKC').replace(/\D/g, '')) || null;
    if (v !== volume || workOf(p.title, key) !== want || seen.has(p.isbn)) continue;
    seen.add(p.isbn);
    out.push(p);
    if (out.length >= NDL_COVERS_MAX) break;
  }
  return out;
}

/** NDL's creator (「あずま, きよひこ, 1968-」) as a name: dates and the comma aside. */
export function ndlName(creator: string): string {
  return creator
    .normalize('NFKC')
    .replace(/,?\s*\d{4}-(\d{4})?\s*$/u, '')
    .replace(/\s*,\s*/gu, '')
    .trim();
}

/** The creators' names, one each (by personKey). */
export function ndlNames(creators: string[]): string[] {
  const out: string[] = [];
  const keys = new Set<string>();
  for (const c of creators) {
    const n = ndlName(c);
    const k = personKey(n);
    if (n && k && !keys.has(k)) {
      keys.add(k);
      out.push(n);
    }
  }
  return out;
}

/** NDL Search's thumbnail of an ISBN's record. */
export function ndlThumbnailUrl(isbn: string): string {
  return `https://ndlsearch.ndl.go.jp/thumbnail/${isbn}.jpg`;
}

/** The title search for a work (NDL Search's OpenSearch, printed books). */
export function ndlSearchUrl(work: string): string {
  return `https://ndlsearch.ndl.go.jp/api/opensearch?${new URLSearchParams({ title: work, cnt: '100' }).toString()}`;
}
