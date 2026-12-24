/**
 * Wikipedia articles for the terms on cards: plain text by title, one request at a time with a
 * pause (the site refuses faster asking), each answer kept in a file so a run started again asks
 * nothing twice and gets the same text. Only the article titles are sent.
 */
import { existsSync, readFileSync, writeFileSync } from 'fs';
import type { SourcePage, TermLookup } from './terms';

interface Page {
  title: string;
  missing?: boolean;
  extract?: string;
  pageprops?: Record<string, string>;
}
interface Answer {
  query?: { pages?: Page[]; search?: { title: string }[] };
}

export function wikipediaLookup(
  lang: string,
  cacheFile: string,
  o: { pauseMs?: number; tries?: number; fetchImpl?: typeof fetch } = {},
): TermLookup {
  const { pauseMs = 1500, tries = 5, fetchImpl = fetch } = o;
  const cache: Record<string, SourcePage | null | string[]> = existsSync(cacheFile)
    ? (JSON.parse(readFileSync(cacheFile, 'utf8')) as Record<string, SourcePage | null | string[]>)
    : {};
  const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));
  const ask = async (what: string, params: Record<string, string>): Promise<Answer> => {
    const url = `https://${lang}.wikipedia.org/w/api.php?${new URLSearchParams({
      action: 'query',
      format: 'json',
      formatversion: '2',
      ...params,
    })}`;
    let why = '';
    for (let n = 1; n <= tries; n++) {
      await wait(pauseMs * n);
      const res = await fetchImpl(url, {
        headers: { 'User-Agent': 'ebook-reader-cards/1.0' },
        signal: AbortSignal.timeout(30_000),
      }).catch((e: Error) => {
        why = e.message;
        return null;
      });
      if (!res) continue;
      if (!res.ok) {
        why = `status ${res.status}`;
        await wait(Math.min(60, Number(res.headers.get('retry-after')) || 0) * 1000);
        continue;
      }
      return (await res.json()) as Answer;
    }
    // A refused request is never "no such article".
    throw new Error(`Wikipedia did not answer for "${what}": ${why}`);
  };
  const one = async (title: string): Promise<SourcePage | null> => {
    const a = await ask(title, {
      redirects: '1',
      prop: 'extracts|pageprops',
      explaintext: '1',
      titles: title,
    });
    const p = a.query?.pages?.[0];
    if (!p || p.missing || !p.extract || (p.pageprops && 'disambiguation' in p.pageprops))
      return null;
    return {
      site: 'Wikipedia',
      title: p.title,
      url: `https://${lang}.wikipedia.org/wiki/${encodeURIComponent(p.title.replace(/ /g, '_'))}`,
      text: p.extract,
    };
  };
  const kept = async <T extends SourcePage | null | string[]>(
    key: string,
    get: () => Promise<T>,
  ) => {
    if (!(key in cache)) {
      cache[key] = await get();
      writeFileSync(cacheFile, JSON.stringify(cache));
    }
    return cache[key] as T;
  };
  return {
    pages: async (titles) => {
      const out = new Map<string, SourcePage | null>();
      for (const t of new Set(titles)) out.set(t, await kept(t, () => one(t)));
      return out;
    },
    search: (term) =>
      kept(`search:${term}`, async () => {
        const a = await ask(term, { list: 'search', srsearch: term, srlimit: '3' });
        return (a.query?.search ?? []).map((x) => x.title);
      }),
  };
}
