/**
 * What BookLive says about a light novel's readers (docs/design/audience-automatic.md, the rule
 * measured 2026-12-28 on 1,594 books; a change of it is measured again first): one search by the
 * series' name (else the title); a result counts only with the same title, an author in common
 * and the category ラノベ, and its 男性向け / 女性向けライトノベル shelf is the answer. No answer: two
 * shelves, "men" for a story whose only lead is a woman, or a volume that says otherwise.
 */
import { authorNames } from '../audience/works';

/** M = male readers, F = female readers. */
export type Side = 'M' | 'F';
const nfkc = (s: string) => s.normalize('NFKC');
const key = (s: string | null | undefined) =>
  nfkc(s ?? '')
    .replace(/[\s!！?？\-ー・:：~〜～♪☆★♡、。,.「」『』（）()[\]【】…‐―*＊]/g, '')
    .toLowerCase();
const first = (s: string, n: number) => Array.from(s).slice(0, n).join('');

/** The words searched: the series' name (else the title) without brackets, subtitle and number. */
export function searchWords(b: { series: string | null; title: string }): string {
  let t = nfkc(b.series || b.title)
    .replace(/[【[(].*?[】\])]/g, '')
    .trim();
  t = t.split(/\s*[~〜～―]| - |:\s|: /)[0].trim();
  t = t.replace(/\s*第?\d+\s*巻?$/, '').trim();
  return first(Array.from(key(t)).length >= 2 ? t : nfkc(b.title), 30);
}

const unhtml = (s: string) =>
  s
    .replace(/<[^>]+>/g, '')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&#0?39;|&#x27;/gi, "'")
    .replace(/&amp;/g, '&')
    .trim();

export interface Hit {
  title: string;
  category: string | null;
  genres: string[];
  authors: string[];
}
export function parseHits(html: string): Hit[] {
  const out: Hit[] = [];
  const re =
    /<li class="item clearfix">([\s\S]*?)<\/h3>([\s\S]*?)(?=<li class="item clearfix">|$)/g;
  for (const [, head, rest] of html.matchAll(re)) {
    const h3 = head.slice(head.lastIndexOf('<h3'));
    const body = rest.slice(0, 6000);
    out.push({
      title: unhtml(h3.slice(h3.indexOf('>') + 1)),
      category: /category-label__text">([^<]*)/.exec(body)?.[1] ?? null,
      genres: [...body.matchAll(/g_ids\/\d+"><span content="([^"]*)"/g)].map((m) => m[1]),
      authors: [...body.matchAll(/\/focus\/author\/a_id\/\d+">([^<]*)/g)].map((m) => unhtml(m[1])),
    });
  }
  return out;
}

const sameName = (a: string, list: string[]) =>
  key(a) !== '' &&
  list.some((y) => key(y) !== '' && (key(y).includes(key(a)) || key(a).includes(key(y))));

/** What the rule needs to know of a book. */
export interface LookupBook {
  title: string;
  authors: readonly string[];
  /** The words searched (searchWords). */
  q: string;
  /** The series' tags name only a female lead. */
  femaleOnly: boolean;
  /** Values volumes of its series have. */
  others: readonly Side[];
}

/** The series' tags name a female lead (or a villainess, an otome game) and no male one. */
export const femaleOnly = (tags: ReadonlySet<string>): boolean =>
  !tags.has('男性主人公') && ['女性主人公', '悪役令嬢', '乙女ゲーム'].some((t) => tags.has(t));

export function booklive(b: LookupBook, hits: readonly Hit[]): { value: Side | null; why: string } {
  const authors = authorNames(b.authors);
  if (!authors.length) return { value: null, why: 'no author on record' };
  const q = first(key(b.q), 12);
  const mine = hits.filter((h) => {
    const t = key(h.title);
    return (
      authors.some((a) => sameName(a, h.authors)) &&
      (t.includes(q) || (Array.from(t).length >= 4 && key(b.title).includes(t)))
    );
  });
  const shelves = new Set<Side>();
  for (const h of mine)
    if (h.category === 'ラノベ')
      for (const g of h.genres)
        if (g.includes('性向けライトノベル')) shelves.add(g.includes('男性') ? 'M' : 'F');
  if (!shelves.size)
    return {
      value: null,
      why: mine.length
        ? 'found, not as light novel'
        : hits.length
          ? 'other books only'
          : 'no results',
    };
  if (shelves.size > 1) return { value: null, why: 'two answers' };
  const [value] = shelves;
  if (value === 'M' && b.femaleOnly) return { value: null, why: 'men, but only a female lead' };
  if (b.others.some((o) => o !== value)) return { value: null, why: 'a volume says otherwise' };
  return { value, why: 'answer' };
}

/** The search as the fetch queue asks it. */
export const searchRequest = (q: string) => ({
  site: 'booklive' as const,
  key: `search:${q}`,
  url: `https://booklive.jp/search/keyword?keyword=${encodeURIComponent(q)}`,
});
