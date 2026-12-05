/**
 * English books part C: stage 2's changes for one book of an English library (the English
 * counterpart of stage2-rules.ts's proposeStage2). Pure functions.
 *
 * english-library is filled by the import, and Calibre takes a new book's title and authors
 * from the file's own fields. So the two cases are:
 *
 *  - Calibre still holds what it took from the file: the decided title and authors (decide.ts)
 *    are written, automatically when the rules are sure, else they go to review;
 *  - Calibre holds something else (yours, or a later stage's): nothing is written by itself. A
 *    value that differs from the decided one in more than its spelling is shown for review.
 *
 * The series the file gives is kept with the title change's evidence only (it is part D's to
 * decide). An Anna's Archive ISBN is never written here: it is checked against a record of the
 * same book first (part D). A file's own ASIN is the US store's: `amazon`.
 */
import { CALIBRE_AUTHOR_WORDS } from '../calibre-names';
import {
  type ApplyGroup,
  type CalibreFacts,
  type FieldProposal,
  type FileFacts,
  type Stage2Options,
  calibreAuthorsUnknown,
  calibreLanguage,
  coverProposal,
  keepNamesShort,
  owns,
} from '../stage2-rules';
import { titleSort } from '../title-rules';
import { decideEn, type EnDecision } from './decide';
import type { EnCreator } from './names';
import { nameKeyEn, tidySpaces, titleKeyEn } from './text';

/** Amazon US identifier key in Calibre. */
export const AMAZON_US = 'amazon';

const sameList = (a: readonly string[], b: readonly string[]) =>
  a.length === b.length && a.every((x, i) => x === b[i]);
const keySet = (names: readonly string[]) =>
  [...new Set(names.map((n) => nameKeyEn(n)).filter((k) => k !== ''))].sort().join('|');

/**
 * The authors Calibre takes from the file when it adds the book: every creator without a role
 * or with the author's, each split where Calibre splits a name (&, "and", "with").
 */
export function calibreAuthorsFromFile(creators: readonly EnCreator[]): string[] {
  return creators
    .filter((c) => !c.role || c.role === 'aut')
    .flatMap((c) => c.name.split(/\s*&\s*|,?\s+(?:and|with)\s+/i))
    .map((x) => x.trim())
    .filter((x) => x !== '');
}

/** Calibre's title is the file's own: what it took when the book was added, or what stage 2 wrote. */
export function titleGroupEn(cal: CalibreFacts, file: FileFacts): ApplyGroup {
  if (owns(cal, 'title')) return 'conflict';
  if (cal.wroteHere?.includes('title')) return 'agree';
  return titleKeyEn(cal.title) === titleKeyEn(file.title ?? '') ? 'agree' : 'conflict';
}

/** Calibre's authors are the file's own, or it has none. */
export function authorGroupEn(cal: CalibreFacts, file: FileFacts): ApplyGroup {
  if (owns(cal, 'authors')) return 'conflict';
  if (cal.wroteHere?.includes('authors')) return 'agree';
  if (calibreAuthorsUnknown(cal.authors)) return 'agree';
  return keySet(cal.authors) === keySet(calibreAuthorsFromFile(file.en?.creators ?? []))
    ? 'agree'
    : 'conflict';
}

/** What the English rules decide from one file's facts (null when they weren't read). */
export function decideFileEn(file: FileFacts, sourceName: string | null): EnDecision | null {
  if (!file.en) return null;
  return decideEn(file.title, file.en.creators, file.en, sourceName);
}

function titleProposalsEn(cal: CalibreFacts, file: FileFacts, d: EnDecision): FieldProposal[] {
  if (owns(cal, 'title')) return [];
  const value = d.title.title;
  if (value === '' || value === cal.title) return [];
  const group = titleGroupEn(cal, file);
  const proposal = (cls: 'auto' | 'review', reason: string | null): FieldProposal => ({
    field: 'title',
    old: cal.title,
    new: value,
    class: cls,
    source: 'file-unconfirmed',
    group,
    reason,
    extra: { sort: { old: cal.titleSort, new: titleSort(value) } },
  });
  if (group === 'agree') {
    return [proposal(d.title.problem ? 'review' : 'auto', d.title.problem)];
  }
  // Calibre has its own title: only a real difference is shown.
  if (titleKeyEn(value) === titleKeyEn(cal.title)) return [];
  return [
    proposal('review', d.title.problem ?? "Calibre has its own title, different from the file's"),
  ];
}

function authorProposalsEn(
  cal: CalibreFacts,
  file: FileFacts,
  d: EnDecision,
  o: Required<Stage2Options>,
): FieldProposal[] {
  if (owns(cal, 'authors')) return [];
  const value: string[] = [];
  for (const n of d.people.authors) {
    const v = o.spelling('author', tidySpaces(n));
    if (v !== '' && !value.some((x) => x.toLowerCase() === v.toLowerCase())) value.push(v);
  }
  if (value.length === 0 || sameList(value, cal.authors)) return [];
  const group = authorGroupEn(cal, file);
  let problem = d.people.problem;
  // Calibre would write such a name as two authors.
  if (!problem && value.some((n) => n.includes('&') || CALIBRE_AUTHOR_WORDS.test(n)))
    problem = 'An author\'s name holds "&", "and" or "with", which Calibre splits';
  const proposal = (cls: 'auto' | 'review', reason: string | null): FieldProposal => ({
    field: 'authors',
    old: cal.authors,
    new: value,
    class: cls,
    source: 'file-unconfirmed',
    group,
    reason,
    // Calibre keeps a stale author_sort unless it is sent empty (then it computes "Last, First").
    extra: { author_sort: { old: cal.authorSort, new: '' } },
  });
  if (group === 'agree') return [proposal(problem ? 'review' : 'auto', problem)];
  if (keySet(value) === keySet(cal.authors)) return [];
  return [proposal('review', problem ?? "Calibre has its own author, different from the file's")];
}

function identifierProposalEn(
  cal: CalibreFacts,
  file: FileFacts,
  o: Required<Stage2Options>,
): FieldProposal | null {
  const asin = file.asin;
  if (!asin) return null;
  const current = cal.identifiers[AMAZON_US];
  if (current && current.toUpperCase() === asin) return null;
  // Another book carries the same id: one of them is wrong ("Reality Transurfing 3" carried its
  // omnibus's B00PY8ICSA, run 43): never written by itself.
  const elsewhere = o.amazonElsewhere?.(asin) ?? false;
  return {
    field: 'identifiers',
    old: cal.identifiers,
    new: { ...cal.identifiers, [AMAZON_US]: asin },
    class: current || elsewhere ? 'review' : 'auto',
    source: 'file',
    group: null,
    reason: current
      ? `Calibre already has another Amazon id (${current})`
      : elsewhere
        ? `Another book's file or Calibre record carries the same Amazon id (${asin})`
        : null,
  };
}

function publisherProposalEn(
  cal: CalibreFacts,
  file: FileFacts,
  o: Required<Stage2Options>,
): FieldProposal | null {
  if (cal.publisher && cal.publisher.trim() !== '') return null;
  const raw = file.publishers.map((p) => tidySpaces(p)).find((p) => p !== '');
  if (!raw) return null;
  return {
    field: 'publisher',
    old: cal.publisher,
    new: o.spelling('publisher', raw),
    class: 'auto',
    source: 'file',
    group: null,
    reason: null,
  };
}

/**
 * ISO 639-2's codes that name no language: undetermined, uncoded, multiple, no linguistic
 * content. A file's "und" is no language (Calibre doesn't keep it: the test run's write of
 * ["und"] was refused, 2026-12-04), so none is ever proposed.
 */
const NOT_A_LANGUAGE = new Set(['und', 'mis', 'mul', 'zxx']);

function languageProposalEn(cal: CalibreFacts, file: FileFacts): FieldProposal | null {
  if (cal.languages.length > 0) return null;
  const langs = [
    ...new Set(
      file.languages.map(calibreLanguage).filter((l): l is string => !!l && !NOT_A_LANGUAGE.has(l)),
    ),
  ];
  if (langs.length === 0) return null;
  return {
    field: 'languages',
    old: cal.languages,
    new: langs,
    class: 'auto',
    source: 'file',
    group: null,
    reason: null,
  };
}

function illustratorProposalEn(
  cal: CalibreFacts,
  d: EnDecision,
  o: Required<Stage2Options>,
): FieldProposal | null {
  if (cal.illustrators === null || cal.illustrators.length > 0) return null;
  const names: string[] = [];
  for (const n of d.people.illustrators) {
    const v = o.spelling('illustrator', tidySpaces(n));
    if (v && !names.some((x) => x.toLowerCase() === v.toLowerCase()) && !v.includes(','))
      names.push(v);
  }
  if (names.length === 0) return null;
  return {
    field: 'illustrator',
    old: [],
    new: names,
    class: 'auto',
    source: 'file',
    group: null,
    reason: null,
  };
}

/** Every change stage 2 proposes for one book of an English library. */
export function proposeStage2En(
  cal: CalibreFacts,
  file: FileFacts,
  options: Stage2Options = {},
  sourceName: string | null = null,
): FieldProposal[] {
  const d = decideFileEn(file, sourceName);
  if (!d) return [];
  const o: Required<Stage2Options> = {
    spelling: options.spelling ?? ((_k, n) => n),
    coverSameDistance: options.coverSameDistance ?? 5,
    coverLargerFactor: options.coverLargerFactor ?? 1.1,
    calibreId: options.calibreId ?? 999999,
    amazonElsewhere: options.amazonElsewhere ?? null,
  };
  const out: FieldProposal[] = [
    ...titleProposalsEn(cal, file, d),
    ...authorProposalsEn(cal, file, d, o),
  ];
  for (const p of [
    coverProposal(cal, file, o),
    identifierProposalEn(cal, file, o),
    publisherProposalEn(cal, file, o),
    languageProposalEn(cal, file),
    illustratorProposalEn(cal, d, o),
  ]) {
    if (p) out.push(p);
  }
  keepNamesShort(cal, file, out, o.calibreId, titleGroupEn);
  return out;
}
