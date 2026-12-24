/** Wikipedia articles for the terms on cards: plain text by title. Only the titles are sent. */
import { KeptFetch, type KeptFetchOptions } from './kept-fetch';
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
  o: KeptFetchOptions = {},
): Pick<TermLookup, 'pages' | 'search'> {
  const web = new KeptFetch<SourcePage | null | string[]>(cacheFile, o);
  const ask = async (what: string, params: Record<string, string>): Promise<Answer> => {
    const url = `https://${lang}.wikipedia.org/w/api.php?${new URLSearchParams({
      action: 'query',
      format: 'json',
      formatversion: '2',
      ...params,
    })}`;
    return (await (await web.get('Wikipedia', what, url)).json()) as Answer;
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
  return {
    pages: async (titles) => {
      const out = new Map<string, SourcePage | null>();
      for (const t of new Set(titles)) out.set(t, await web.kept(t, () => one(t)));
      return out;
    },
    search: (term) =>
      web.kept(`search:${term}`, async () => {
        const a = await ask(term, { list: 'search', srsearch: term, srlimit: '3' });
        return (a.query?.search ?? []).map((x) => x.title);
      }),
  };
}
