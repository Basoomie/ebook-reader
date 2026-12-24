/**
 * The dictionary a term's meaning comes from first: Wiktionary's English entries, free and
 * without a key. Only the term is sent. Phrases it has no entry for go to an encyclopedia.
 */
import { KeptFetch, type KeptFetchOptions } from './kept-fetch';
import { decoded, plain } from './plain-text';
import { entryTitle, type SourcePage } from './terms';

interface Entry {
  partOfSpeech: string;
  definitions: { definition: string }[];
}

/** An entry as text, its senses numbered; '' when it only points to another entry. */
export function entryText(entries: Entry[]): string {
  const senses = entries.flatMap((e) =>
    e.definitions
      .map((d) => decoded(plain(d.definition)))
      .filter(
        (d) =>
          d &&
          !/^(alternative|obsolete|archaic|dated|rare) (form|spelling|letter-case form) of /i.test(
            d,
          ),
      )
      .map((d) => `(${e.partOfSpeech.toLowerCase()}) ${d}`),
  );
  return senses.map((s, i) => `${i + 1}. ${s}`).join('\n');
}

export function wiktionaryEntry(
  lang: string,
  cacheFile: string,
  o: KeptFetchOptions = {},
): (term: string) => Promise<SourcePage | null> {
  const web = new KeptFetch<SourcePage | null>(cacheFile, { pauseMs: 700, ...o });
  return async (term) => {
    if (lang !== 'en') return null;
    return web.kept(`en:${term}`, async () => {
      const name = encodeURIComponent(term.replace(/ /g, '_'));
      const url = `https://en.wiktionary.org/api/rest_v1/page/definition/${name}`;
      const res = await web.get('Wiktionary', term, url, true);
      if (!res) return null;
      const text = entryText(((await res.json()) as { en?: Entry[] }).en ?? []);
      if (!text) return null;
      return {
        site: 'Wiktionary',
        title: entryTitle(term),
        url: `https://en.wiktionary.org/wiki/${name}`,
        text,
      };
    });
  };
}
