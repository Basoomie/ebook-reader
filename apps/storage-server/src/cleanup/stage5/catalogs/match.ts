/**
 * Which catalog entry is the book's series (measured 2026-12-05 on 218 labeled units: MyAnimeList
 * 132 same / 0 different, Wikipedia 41 same / 1 harmless). Equal name AND an author in common, or
 * no match: a look-alike title is never taken.
 */
import { isAnimanga, type AniHit, type MalPage, type WikiPage } from './parse';

/** The name compared: NFKC, no spaces or punctuation, lower case. */
export const nameKey = (s: string | null | undefined): string =>
  (s ?? '')
    .normalize('NFKC')
    .replace(/[\s!！?？\-ー・:：~〜～♪☆、。,.「」『』（）()]/g, '')
    .toLowerCase();

/** Names of the book's authors, roles and brackets taken off ("原作:" "漫画:" "(…)"). */
export function authorNames(authors: readonly string[]): string[] {
  return authors
    .filter((a) => a && a !== 'Unknown')
    .flatMap((a) => a.split(/[,，、/／;；]/))
    .map((a) =>
      a
        .replace(/^(原作|漫画|作画|著|原案|キャラクター原案)[:：]/, '')
        .replace(/[(（][^)）]*[)）]/g, '')
        .trim(),
    )
    .filter((a) => nameKey(a).length >= 2);
}

/** One of the book's authors is in the text. */
export function authorIn(authors: readonly string[], text: string): boolean {
  const t = nameKey(text);
  return authorNames(authors).some((a) => t.includes(nameKey(a)));
}

export interface AniPick {
  hit: AniHit;
  /** true: an author of the book is in the staff; null: the entry lists no staff. */
  author: boolean | null;
}

/** AniList: a manga (never a novel) named like the series, whose staff doesn't contradict. */
export function pickAniList(
  name: string,
  authors: readonly string[],
  hits: readonly AniHit[],
): AniPick | null {
  const k = nameKey(name);
  if (!k) return null;
  for (const hit of hits) {
    if (hit.format === 'NOVEL') continue;
    if (!hit.titles.some((t) => nameKey(t) === k)) continue;
    const author = hit.staff.length ? authorIn(authors, hit.staff.join(' ')) : null;
    if (author === false) continue;
    return { hit, author };
  }
  return null;
}

/**
 * MyAnimeList's page is the series: its Japanese title equals the name, it is no novel, and one
 * of its authors (the people pages' Japanese names) is one of the book's.
 */
export function malIsSeries(
  name: string,
  authors: readonly string[],
  page: MalPage,
  personNames: readonly string[],
): boolean {
  if (!page.jp || nameKey(page.jp) !== nameKey(name)) return false;
  if (page.type === 'Light Novel' || page.type === 'Novel') return false;
  const mine = authorNames(authors);
  return mine.some((a) =>
    personNames.some((n) => {
      const x = nameKey(n);
      const y = nameKey(a);
      return (
        !!x && (x === y || (x.length >= 3 && y.includes(x)) || (y.length >= 3 && x.includes(y)))
      );
    }),
  );
}

/** The title variants Wikipedia is asked for (the page named like the series, or "(漫画)"). */
export function wikiTitles(name: string): string[] {
  const nf = name.normalize('NFKC');
  return [...new Set([name, `${name} (漫画)`, nf, `${nf} (漫画)`])];
}

/** Wikipedia: the work's page (an animanga infobox) with an author of the book in its text. */
export function pickWiki(authors: readonly string[], pages: readonly WikiPage[]): WikiPage | null {
  const ordered = [...pages].sort(
    (a, b) => (/\(漫画\)/.test(b.title) ? 1 : 0) - (/\(漫画\)/.test(a.title) ? 1 : 0),
  );
  for (const p of ordered) {
    if (!isAnimanga(p.text)) continue;
    if (authorNames(authors).length && !authorIn(authors, p.text)) continue;
    return p;
  }
  return null;
}
