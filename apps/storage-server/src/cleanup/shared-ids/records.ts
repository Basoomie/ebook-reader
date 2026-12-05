/**
 * The records a shared value is looked up in (shared-store-ids.md step 3), read into the titles
 * they give: an ISBN's NDL Search record, a google id's Google Books page, an ASIN's Amazon page.
 * Pure. `null`: the page is not one we know how to read (never decides anything); `[]`: the
 * record says there is no such book.
 */
import { unescapeHtml } from '../stage4/ref-text';
import { parseAmazonDp, parseBwDetail } from '../stage4/parse';
import type { RequestSpec } from '../stage4/queue';
import { isbnDigits, recordSiteOf } from './rules';

const text = (b: Buffer | string): string => (typeof b === 'string' ? b : b.toString('utf8'));
const clean = (s: string): string =>
  unescapeHtml(s.replace(/<!\[CDATA\[([\s\S]*?)\]\]>/g, '$1'))
    .replace(/\s+/g, ' ')
    .trim();

/**
 * NDL Search's OpenSearch answer: each item's title, and its title with the volume
 * (<dcndl:volume>3</dcndl:volume>: 「探偵はもう、死んでいる。」 + 「3」).
 */
export function parseNdlSearch(body: Buffer | string): string[] | null {
  const h = text(body);
  if (!/<rss[\s>]/.test(h) || !/<channel>/.test(h)) return null;
  const total = /<openSearch:totalResults>(\d+)<\/openSearch:totalResults>/.exec(h);
  const out: string[] = [];
  for (const m of h.matchAll(/<item>([\s\S]*?)<\/item>/g)) {
    const it = m[1];
    const t = /<title>([\s\S]*?)<\/title>/.exec(it);
    if (!t) continue;
    const title = clean(t[1]);
    if (!title) continue;
    // With a volume, the title and the volume together only: the bare title is every volume's.
    const vols = [...it.matchAll(/<dcndl:volume>([\s\S]*?)<\/dcndl:volume>/g)]
      .map((v) => clean(v[1]))
      .filter(Boolean);
    // 「ソード・オラトリア : ダンジョンに出会いを求めるのは間違っているだろうか外伝」 13: also the
    // title alone, the subtitle alone and the subtitle after the volume, each with the volume.
    const parts = /^(.+?)\s*:\s*(.+)$/.exec(title);
    for (const vol of vols.length ? vols : ['']) {
      const v = vol ? ` ${vol}` : '';
      out.push(`${title}${v}`);
      if (parts && vol) {
        out.push(`${parts[1]}${v}`, `${parts[2]}${v}`, `${parts[1]}${v} ${parts[2]}`);
      }
    }
  }
  if (!out.length && total && total[1] !== '0') return null;
  return [...new Set(out)];
}

/**
 * A Google Books book page: its og:title, and the page title with the subtitle
 * (「特級ギルドへようこそ!: 看板娘の…」 - author - Google ブックス).
 */
export function parseGoogleBooksPage(body: Buffer | string): string[] | null {
  const h = text(body);
  const og = /<meta property="og:title" content="([^"]*)"/.exec(h);
  const ti = /<title>([^<]*)<\/title>/.exec(h);
  if (!og && !ti) return null;
  const out: string[] = [];
  if (og) out.push(clean(og[1]));
  if (ti) {
    const full = clean(ti[1]);
    const m =
      /^(.*) - [^-]*? - Google ブックス$/u.exec(full) ?? /^(.*) - Google ブックス$/u.exec(full);
    if (m) {
      out.push(m[1].trim());
      // 「title: subtitle」: the title alone and the two together.
      const c = /^(.*?): (.*)$/.exec(m[1].trim());
      if (c) out.push(`${c[1]} ${c[2]}`);
    } else if (!og) return null;
  }
  return [...new Set(out.filter(Boolean))];
}

/** An Amazon product page's title (stage 4's own parser). */
export function parseAmazonRecord(body: Buffer | string): string[] | null {
  const p = parseAmazonDp(body);
  return p.title ? [p.title] : null;
}

/** The request that looks a value up, or null when its key is never looked up. */
export function lookupRequest(key: string, value: string, priority: number): RequestSpec | null {
  const site = recordSiteOf(key);
  if (!site) return null;
  if (site === 'bookmeter') {
    if (!/^\d{1,10}$/.test(value)) return null;
    return { site, key: `book:${value}`, url: `https://bookmeter.com/books/${value}`, priority };
  }
  if (site === 'bookwalker') {
    if (!/^[0-9a-f-]{20,40}$/.test(value)) return null;
    // Stage 4's own key (the page's address): a page asked before is answered from the cache.
    const url = `https://bookwalker.jp/de${value}/`;
    return { site, key: url, url, priority };
  }
  if (site === 'ndlsearch') {
    const d = isbnDigits(value);
    if (d.length !== 13) return null;
    return {
      site,
      key: `isbn:${d}`,
      url: `https://ndlsearch.ndl.go.jp/api/opensearch?isbn=${d}`,
      priority,
    };
  }
  if (site === 'googlebooks') {
    if (!/^[A-Za-z0-9_-]{6,20}$/.test(value)) return null;
    return {
      site,
      key: `id:${value}`,
      url: `https://books.google.co.jp/books?id=${encodeURIComponent(value)}&hl=ja`,
      priority,
    };
  }
  if (!/^[A-Z0-9]{10}$/.test(value)) return null;
  // Stage 4's own key: an ASIN's page asked before is answered from the cache.
  return { site, key: value, url: `https://www.amazon.co.jp/dp/${value}`, priority };
}

/** The titles a looked-up record gives (see above), by the request's site. */
export function recordTitles(site: string, body: Buffer | string): string[] | null {
  if (site === 'ndlsearch') return parseNdlSearch(body);
  if (site === 'googlebooks') return parseGoogleBooksPage(body);
  if (site === 'amazon-dp') return parseAmazonRecord(body);
  if (site === 'bookmeter') return parseBookmeterBook(body);
  if (site === 'bookwalker') {
    const t = parseBwDetail(body).title;
    return t ? [t] : null;
  }
  return null;
}

/** A 読書メーター book page's title: 「『化物語(上)』｜感想・レビュー - 読書メーター」. */
export function parseBookmeterBook(body: Buffer | string): string[] | null {
  const h = text(body);
  const t = /<title>([^<]*)<\/title>/.exec(h);
  if (!t) return null;
  const m = /^『(.*)』｜/u.exec(clean(t[1]));
  return m && m[1].trim() ? [m[1].trim()] : null;
}
