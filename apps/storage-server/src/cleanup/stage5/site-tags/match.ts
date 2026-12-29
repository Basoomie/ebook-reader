/**
 * Which library books a site's work is: the same title (whole, whatever its punctuation, width
 * and volume number), and for a story on Kakuyomu the same author too, since anybody can publish
 * one under any title there. Measured 2026-12-29 (docs/design/tag-list-all-libraries.md).
 */
import { authorNames } from '../catalogs/match';

const strip = (s: string) =>
  s
    .normalize('NFKC')
    .toLowerCase()
    .replace(/[\p{P}\p{S}\s]/gu, '');

/** The brackets a story's title adds ("【書籍化】…"). */
const noNotes = (s: string) => s.normalize('NFKC').replace(/【[^】]*】|\[[^\]]*\]|《[^》]*》/g, '');

/** A volume's title without its number ("… 3巻", "… （上）"). */
export const withoutVolume = (s: string): string =>
  s
    .normalize('NFKC')
    .replace(/\s*(?:[（(【[]?(?:第?\d+(?:\.\d+)?(?:巻|話)?|[上中下])[)）】\]]?)\s*$/u, '')
    .trim();

/** Shorter names are too common to say which work it is. */
const CATALOG_MIN = 3;
const STORY_MIN = 8;

export const catalogKey = (s: string): string | null => {
  const k = strip(s);
  return k.length >= CATALOG_MIN ? k : null;
};

/** A story's keys: its title, and the part before a subtitle between waves. */
export function storyKeys(title: string): string[] {
  const out = new Set<string>();
  for (const t of [title, title.split(/[~〜～]/)[0]]) {
    const k = strip(noNotes(t));
    if (k.length >= STORY_MIN) out.add(k);
  }
  return [...out];
}

/** A catalog work's keys: its title, and the part before a subtitle between waves. */
export function workKeys(title: string): string[] {
  const whole = catalogKey(title);
  const before = strip(title.split(/[~〜～]/)[0]);
  return [...new Set([...(whole ? [whole] : []), ...(before.length >= STORY_MIN ? [before] : [])])];
}

export interface SiteBook {
  title: string;
  series: string | null;
  authors: string[];
}

/** The names a book's work may be listed under: its series, and its title without the volume. */
export function bookKeys(b: SiteBook): { catalog: string[]; story: string[] } {
  const names = [b.title, withoutVolume(b.title)];
  if (b.series) names.push(b.series, withoutVolume(b.series));
  const catalog = new Set<string>();
  const story = new Set<string>();
  for (const n of names) {
    const c = catalogKey(n);
    if (c) catalog.add(c);
    const s = strip(noNotes(n));
    if (s.length >= STORY_MIN) story.add(s);
  }
  return { catalog: [...catalog], story: [...story] };
}

/** One of the book's authors is one of the names (either may carry more than the name). */
export function sameAuthor(authors: readonly string[], names: readonly string[]): boolean {
  const theirs = names.map(strip).filter((n) => n.length >= 2);
  return authorNames(authors).some((a) => {
    const me = strip(a);
    return me.length >= 2 && theirs.some((n) => n.includes(me) || me.includes(n));
  });
}

/** A catalog's work whose people are all others is another work of the same name. */
export function otherAuthor(authors: readonly string[], staff: readonly string[]): boolean {
  if (!staff.length || !authorNames(authors).length) return false;
  // A name in another script says nothing (AniList has some people in Latin letters only).
  const own = authorNames(authors).map(strip);
  const native = staff.map(strip).filter((n) => /[^\u0020-\u024f]/.test(n));
  if (!native.length || own.every((a) => !/[^\u0020-\u024f]/.test(a))) return false;
  return !sameAuthor(authors, staff);
}
