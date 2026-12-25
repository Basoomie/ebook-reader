/**
 * Where a card's Evidence line may come from (the user, 2026-12-24: official health guidance and
 * reviews that combine many studies): MedlinePlus health topics, and PubMed's records typed
 * systematic review, meta-analysis or guideline, with their abstracts. Both are the US National
 * Library of Medicine's, free and without a key. Only the search words are sent.
 */
import type { EvidenceLookup, EvidencePage } from './evidence';
import { KeptFetch, type KeptFetchOptions } from './kept-fetch';
import { decoded, plain } from './plain-text';

const REVIEWS =
  '(systematic review[pt] OR meta-analysis[pt] OR practice guideline[pt] OR guideline[pt]) AND english[la] AND hasabstract NOT retracted publication[pt]';
/** Words no title is found by. */
const SMALL = /^(?:a|an|and|as|at|by|for|in|is|not|of|on|or|the|to|with)$/i;

/**
 * Every word in the title or abstract. Asked after the plain search, for the places it left empty:
 * the plain one knows synonyms and subject headings, but takes a name alone for an author's, so a
 * method named after a person was never found.
 */
export function inTitles(words: string): string {
  return (words.match(/[\p{L}\p{N}][\p{L}\p{N}'’-]*/gu) ?? [])
    .filter((w) => !SMALL.test(w))
    .map((w) => `${w}[tiab]`)
    .join(' AND ');
}

const TOPICS = 2;
const RECORDS = 5;

export function medlinePages(xml: string): EvidencePage[] {
  return [...xml.matchAll(/<document\b[^>]*\burl="([^"]+)"[^>]*>([\s\S]*?)<\/document>/g)].flatMap(
    ([, url, body]) => {
      const field = (name: string) =>
        // The summary is HTML inside the XML: decoded twice, its tags dropped in between.
        decoded(
          plain(
            decoded(
              new RegExp(`<content name="${name}">([\\s\\S]*?)</content>`).exec(body)?.[1] ?? '',
            ),
          ),
        );
      const title = field('title');
      const text = field('FullSummary');
      return title && text
        ? [{ site: 'MedlinePlus', kind: 'official health guidance', title, year: '', url, text }]
        : [];
    },
  );
}

export function pubmedPages(xml: string): EvidencePage[] {
  return [...xml.matchAll(/<PubmedArticle>([\s\S]*?)<\/PubmedArticle>/g)].flatMap(([, a]) => {
    const text = [...a.matchAll(/<AbstractText\b([^>]*)>([\s\S]*?)<\/AbstractText>/g)]
      .map(([, at, t]) => {
        const label = /\bLabel="([^"]*)"/.exec(at)?.[1];
        return `${label ? `${decoded(label)}: ` : ''}${decoded(plain(t))}`;
      })
      .join('\n');
    const id = /<PMID\b[^>]*>(\d+)<\/PMID>/.exec(a)?.[1];
    const title = decoded(
      plain(/<ArticleTitle\b[^>]*>([\s\S]*?)<\/ArticleTitle>/.exec(a)?.[1] ?? ''),
    );
    const types = [...a.matchAll(/<PublicationType\b[^>]*>([^<]*)</g)].map((m) => m[1]);
    // The search asks for these types only; what comes back is looked at all the same.
    const kind = ['Practice Guideline', 'Guideline', 'Meta-Analysis', 'Systematic Review'].find(
      (k) => types.includes(k),
    );
    if (!id || !title || !text || !kind || types.includes('Retracted Publication')) return [];
    return [
      {
        site: 'PubMed',
        kind: kind.toLowerCase(),
        title: title.replace(/\.$/, ''),
        year: /<PubDate>[\s\S]*?(\d{4})[\s\S]*?<\/PubDate>/.exec(a)?.[1] ?? '',
        url: `https://pubmed.ncbi.nlm.nih.gov/${id}/`,
        text,
      },
    ];
  });
}

export function healthEvidence(cacheFile: string, o: KeptFetchOptions = {}): EvidenceLookup {
  const web = new KeptFetch<EvidencePage[]>(cacheFile, { pauseMs: 500, ...o });
  const eutils = (tool: string, params: Record<string, string>) =>
    `https://eutils.ncbi.nlm.nih.gov/entrez/eutils/${tool}.fcgi?${new URLSearchParams({ db: 'pubmed', ...params })}`;
  /** The reviews' numbers, best match first; null when PubMed doesn't know a word. */
  const found = async (words: string, term: string): Promise<string[] | null> => {
    const url = eutils('esearch', {
      retmode: 'json',
      sort: 'relevance',
      retmax: String(RECORDS),
      term: `(${term}) AND ${REVIEWS}`,
    });
    const { esearchresult: r } = (await (await web.get('PubMed', words, url)).json()) as {
      esearchresult?: { idlist?: string[]; errorlist?: { phrasesnotfound?: string[] } };
    };
    // An answer without a list is an error of the site's, not "nothing found".
    if (!r?.idlist) throw new Error(`PubMed gave no list for "${words}"`);
    return r.errorlist?.phrasesnotfound?.length ? null : r.idlist;
  };
  return {
    guidance: (words) =>
      web.kept(`medlineplus:${words}`, async () => {
        const url = `https://wsearch.nlm.nih.gov/ws/query?${new URLSearchParams({
          db: 'healthTopics',
          term: words,
          retmax: String(TOPICS),
        })}`;
        return medlinePages(await (await web.get('MedlinePlus', words, url)).text());
      }),
    reviews: (words) =>
      web.kept(`pubmed2:${words}`, async () => {
        const plainly = await found(words, words);
        // A word PubMed doesn't know is dropped from the search: what is left finds anything.
        if (!plainly) return [];
        const titles = plainly.length < RECORDS ? inTitles(words) : '';
        const more = titles ? ((await found(words, titles)) ?? []) : [];
        const ids = [...new Set([...plainly, ...more])].slice(0, RECORDS);
        if (!ids.length) return [];
        const url = eutils('efetch', { retmode: 'xml', id: ids.join(',') });
        return pubmedPages(await (await web.get('PubMed', words, url)).text());
      }),
  };
}
