/**
 * English books part D, the fix round (2026-12-06, the user: every change a pure improvement,
 * zero regressions for any book or series): which of stage 4's title, authors and series changes
 * may be written automatically.
 *
 * Calibre's title and authors are stage 2's, decided from the book's own file and measured; stage
 * 4's records are another view of the same book, not proof that Calibre's value is wrong. So a
 * change is automatic only when it mends a defect in Calibre's value that the value itself shows
 * (a file name, an edition note, a repeated subtitle, a name with a year in it…) and keeps its
 * main title or its people; a change that only respells, reorders or recases is never proposed
 * (Calibre's form stays); everything else goes to review. A series is filled automatically where
 * Calibre has none; a different series goes to review.
 *
 * Pure functions.
 */
import { notAPerson, personName, samePerson, splitPeople } from '../../en/names';
import { normEn, titleKeyEn } from '../../en/text';
import {
  cleanSeriesName,
  fileNameLike,
  lowerCaseSubtitle,
  mainTitleKey,
  nameWords,
  peopleMeet,
  SHORT_FORMS,
  sq,
  type SeriesValue,
} from './rules';

export type GuardKind = 'auto' | 'review' | 'none';
export interface Guard {
  kind: GuardKind;
  why: string | null;
  /** The value to propose when it differs from the decision's (Calibre's form of its people). */
  value?: string;
}

const AUTO = (why: string): Guard => ({ kind: 'auto', why });
const REVIEW = (why: string): Guard => ({ kind: 'review', why });
const NONE: Guard = { kind: 'none', why: null };

/** An edition note at the end of a title ("… Illustrated", "…: 50th Anniversary Edition"). */
const EDITION_NOTE =
  /(?:[\s:,(]+(?:(?:\d+(?:st|nd|rd|th)\s+)?anniversary|illustrated|annotated|unabridged|kindle|deluxe|revised|expanded|special|collector'?s)(?:\s+edition)?\)?|[\s:,(]+edition\)?)$/i;

/** A genre or format word in the subtitle's place ("Ishmael: A Novel"). */
const GENRE_SUB =
  /:\s+an?\s+(?:novel|memoir|thriller|mystery|romance|novella|love story|true story|fable)$/i;

/** What in a title shows it is not the book's title as printed, or null. */
export function titleDefect(t: string, people: readonly string[]): string | null {
  const s = t.trim();
  if (s === '') return 'empty';
  if (fileNameLike(s)) return 'a file name';
  if (/\.(?:mobi|epub|pdf|azw3?|txt|docx?)\b|pdfdrive|z-?lib|libgen|\bwww\./i.test(s))
    return 'a file name';
  if (/^[A-Z][\w'’-]+,\s+[A-Z][\w.'’ -]*?\s+[-–]\s+\S/.test(s)) return 'the author before it';
  if (/\s[:·]\s|\s·|·\s/.test(s)) return 'a catalogue separator';
  const parts = s.split(/\s*:\s+/).map((x) => sq(x));
  if (parts.length >= 2 && new Set(parts).size < parts.length) return 'a repeated subtitle';
  if (EDITION_NOTE.test(s)) return 'an edition note';
  const by = /\s+by\s+(.+)$/i.exec(s);
  if (by && peopleMeet([by[1]], people)) return 'the author in it';
  const words = s.split(/\s+/).filter((w) => /^[A-Za-z]{4,}/.test(w));
  if (words.length >= 3 && words.filter((w) => /^[a-z]/.test(w)).length > words.length / 2)
    return 'not capitalised';
  return null;
}

/** A title's key for "the same title": apostrophes, a genre subtitle and an edition note aside. */
function sameTitleKey(t: string): string {
  return titleKeyEn(t.replace(GENRE_SUB, '').replace(EDITION_NOTE, '').replace(/[’‘]/g, "'"));
}

/** Whether stage 4's title may replace Calibre's. */
export function guardTitle(old: string, neu: string, people: readonly string[]): Guard {
  if (titleDefect(neu, people) !== null) return NONE;
  if (sameTitleKey(old) === sameTitleKey(neu) || sq(old) === sq(neu)) return NONE;
  const defect = titleDefect(old, people);
  if (defect !== null) {
    const main = mainTitleKey(neu);
    if (main.length >= 3 && sq(old).includes(main)) return AUTO(`Calibre's title has ${defect}`);
    return REVIEW(`Calibre's title has ${defect}, and the new one has another main title`);
  }
  // Calibre's title is sound: it is the book's own reading (stage 2). A record may only add the
  // subtitle Calibre's lacks, and that is a proposal; another subtitle or main title is another
  // edition's or a catalogue's form, never proposed.
  const m = /^(.+?)(?:\s*[:：]\s+|\s+[-–—]\s+)(.+)$/.exec(neu);
  if (!m || sq(m[1]) !== sq(old)) return NONE;
  const sub = m[2];
  if (lowerCaseSubtitle(neu)) return NONE; // a catalogue's lower-case form, not the printed one
  const parts = sub.split(/,\s+/);
  if (parts.length >= 4 && parts.every((x) => /^(?:and\s+)?[A-Z]\S*\s+\S/.test(x))) return NONE; // the works an omnibus collects, not a subtitle
  return REVIEW("the records add a subtitle Calibre's title lacks");
}

/** A credit that is no person's name as printed ("Wattles| W. D.| 1860-1911", "Edited by …"). */
export function personDefect(n: string): boolean {
  const s = n.trim();
  if (notAPerson(s)) return true;
  if (/[|\d]/.test(s)) return true;
  if (/\b(?:edited|translated|foreword|introduction|illustrated|compiled)\b/i.test(s)) return true;
  if (/\sby\s/i.test(s)) return true;
  return s.split(/\s+/).length >= 6;
}

/**
 * One person under two spellings: the same name, the same words in another order, or the same
 * surname with the same first initial or a first name and its short form ("Tony"/"Anthony").
 */
function samePersonLoose(a: string, b: string): boolean {
  if (samePerson(a, b) || normEn(a) === normEn(b)) return true;
  const x = nameWords(a);
  const y = nameWords(b);
  if (x.length === 0 || y.length === 0) return false;
  if (x.length > 1 && [...x].sort().join(' ') === [...y].sort().join(' ')) return true;
  if (x[x.length - 1] !== y[y.length - 1]) return false;
  if (x[0][0] === y[0][0]) return true;
  return SHORT_FORMS.some(([l, sh]) => (x[0] === l && y[0] === sh) || (x[0] === sh && y[0] === l));
}

/** Whether stage 4's authors may replace Calibre's. */
export function guardAuthors(
  old: readonly string[],
  neu: readonly string[],
  ctx: { title: string; pages: readonly string[] } | null = null,
): Guard {
  const people = (xs: readonly string[]) =>
    xs.flatMap((x) =>
      splitPeople(x)
        .map((p) => personName(p))
        .filter((p) => p !== ''),
    );
  const o = old.filter((x) => x.trim() !== '');
  const n = people(neu);
  if (n.length === 0 || n.some(personDefect)) return NONE;
  if (o.length === 0 || o.some(personDefect))
    return AUTO("Calibre's authors are not names as printed");
  // Calibre's form of each person it already credits stays ("Zhuge Liang", not "Liang Zhuge").
  const value: string[] = [];
  for (const q of n) {
    const v = o.find((p) => samePersonLoose(p, q)) ?? q;
    if (!value.includes(v)) value.push(v);
  }
  const added = value.filter((q) => !o.includes(q));
  const dropped = o.filter((p) => !value.includes(p));
  // The same people, only respelled or in another order: Calibre's form stays.
  if (added.length === 0 && dropped.length === 0) return NONE;
  // Someone added must be printed beside the book's own title in its pages (its title page, its
  // catalogue record): a name only the stores give is an editor of another edition's or a list's.
  if (added.length && !(ctx && added.every((q) => printedBeside(q, ctx.title, ctx.pages))))
    return NONE;
  // Someone added and someone dropped: the records credit other people than the book does.
  if (added.length && dropped.length) return NONE;
  return {
    kind: 'review',
    why:
      dropped.length === 0
        ? 'the book credits more people than Calibre: a co-author'
        : 'no record credits someone Calibre does (a translator, an editor, a foreword)',
    value: value.join(' & '),
  };
}

/** Whether the book's pages print a person's surname right after its main title. */
export function printedBeside(name: string, title: string, pages: readonly string[]): boolean {
  const fold = (x: string) =>
    ` ${x
      .normalize('NFKD')
      .replace(/[\u0300-\u036f]/g, '')
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, ' ')
      .trim()} `;
  const words = nameWords(name);
  if (words.length === 0) return false;
  const sur = ` ${words[words.length - 1]} `;
  const main = fold(
    title.replace(/\s*[([][^)\]]*[)\]]\s*$/, '').split(/\s*[:：]\s+|\s+[-–—]\s+/)[0],
  ).trim();
  if (main.length < 3) return false;
  const text = fold(pages.join(' '));
  for (let i = text.indexOf(main); i >= 0; i = text.indexOf(main, i + 1))
    if (text.slice(i, i + main.length + 250).includes(sur)) return true;
  return false;
}

/** Whether stage 4's series may replace Calibre's. */
export function guardSeries(
  oldName: string | null,
  oldNumber: number | null,
  neu: SeriesValue,
): Guard {
  if (!oldName) return AUTO('Calibre has no series');
  const same = sq(cleanSeriesName(oldName)) === sq(cleanSeriesName(neu.name));
  if (same && (oldNumber ?? null) === (neu.number ?? null)) return NONE;
  return REVIEW('Calibre holds another series or number');
}
