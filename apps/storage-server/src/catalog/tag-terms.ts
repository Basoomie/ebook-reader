/**
 * One tag across languages (2026-12-07; the web app's lib/library/tag-terms.ts, run from the query
 * bundle): stage 5's Japanese and English labels of a term are one tag in the reader. Calibre
 * keeps both labels; nothing here writes to it.
 *
 * The labels live in `term_labels` (migration 42), filled from the bundle whenever the database
 * opens, so SQL can find a tag's term by name (tags.name and term_labels.label are both unique):
 *
 *   term_labels(label, label_fold, term, lang, kind, guard, raises)
 *
 * `guard` is what keeps a label from its term on a book (Q2: 'nf' = the book carries the
 * Nonfiction format, 'fic' = a fiction format), `raises` the guard a format's labels raise.
 */
import type Database from 'better-sqlite3';
import { foldForSearch } from './fold';
import { QUERY_BUNDLE, type ParsedQuery } from './query-parser';

export type TermLang = 'ja' | 'en';
export type TermGuard = 'nf' | 'fic';
export type TagLabelMode = 'both' | 'used' | 'most';

export interface TagTerm {
  id: string;
  kind: 'format' | 'genre' | 'subject' | 'story' | 'adaptation';
  ja: string;
  en: string;
}

export interface LabelCounts {
  ja: number;
  en: number;
}

export interface LabelView {
  mode: TagLabelMode;
  mixed: boolean;
  majority: TermLang;
  only: TermLang | null;
}

interface TermsBundle {
  TAG_TERMS: readonly TagTerm[];
  TERM_SEPARATOR: string;
  labelGuard(term: TagTerm, lang: TermLang): TermGuard | null;
  termRaises(term: TagTerm): TermGuard | null;
  termOfLabel(name: string): { term: TagTerm; lang: TermLang } | undefined;
  termOfGroupName(name: string): TagTerm | undefined;
  termGroupName(term: TagTerm, counts: LabelCounts, view: LabelView): string;
  labelView(counts: LabelCounts, mode: TagLabelMode, only?: TermLang | null): LabelView;
  queryLabelLang(query: ParsedQuery): TermLang | null;
  bookTags(
    tags: readonly string[],
  ): { tag: string; term: TagTerm | null; lang: TermLang | null; plain: boolean }[];
  isTagLabelMode(value: unknown): value is TagLabelMode;
  DEFAULT_TAG_LABEL_MODE: TagLabelMode;
  normalizeLangCode(code: string): string | null;
  shortLangCode(code: string): string;
  bookLanguages(codes: readonly string[] | null | undefined): string[];
  languageName(code: string): string;
}

// eslint-disable-next-line @typescript-eslint/no-require-imports
const bundle = require(QUERY_BUNDLE) as TermsBundle;

export const TAG_TERMS = bundle.TAG_TERMS;
export const TERM_SEPARATOR = bundle.TERM_SEPARATOR;
export const termOfLabel = bundle.termOfLabel;
export const termOfGroupName = bundle.termOfGroupName;
export const termGroupName = bundle.termGroupName;
export const labelView = bundle.labelView;
export const queryLabelLang = bundle.queryLabelLang;
export const bookTags = bundle.bookTags;
export const isTagLabelMode = bundle.isTagLabelMode;
export const DEFAULT_TAG_LABEL_MODE = bundle.DEFAULT_TAG_LABEL_MODE;
export const normalizeLangCode = bundle.normalizeLangCode;
export const shortLangCode = bundle.shortLangCode;
export const bookLanguages = bundle.bookLanguages;
export const languageName = bundle.languageName;
export const labelGuard = bundle.labelGuard;
export const termRaises = bundle.termRaises;

export const TERM_INDEX: ReadonlyMap<string, number> = new Map(TAG_TERMS.map((t, i) => [t.id, i]));

/** The rows term_labels holds: one per label. */
function wantedRows(): [string, string, string, TermLang, string, string | null, string | null][] {
  return TAG_TERMS.flatMap((term) =>
    (['ja', 'en'] as const).map(
      (lang) =>
        [
          term[lang],
          foldForSearch(term[lang]),
          term.id,
          lang,
          term.kind,
          bundle.labelGuard(term, lang),
          bundle.termRaises(term),
        ] as [string, string, string, TermLang, string, string | null, string | null],
    ),
  );
}

/**
 * Makes term_labels hold exactly the bundle's labels (when the database opens). Returns whether it
 * changed. Reads only when it is already right.
 */
export function syncTermLabels(db: Database.Database): boolean {
  const want = wantedRows();
  const have = db
    .prepare(
      'SELECT label, label_fold, term, lang, kind, guard, raises FROM term_labels ORDER BY rowid',
    )
    .raw()
    .all() as unknown[][];
  if (JSON.stringify(have) === JSON.stringify(want)) return false;
  db.transaction(() => {
    db.prepare('DELETE FROM term_labels').run();
    const insert = db.prepare(
      `INSERT INTO term_labels (label, label_fold, term, lang, kind, guard, raises)
       VALUES (?, ?, ?, ?, ?, ?, ?)`,
    );
    for (const row of want) insert.run(...row);
  })();
  return true;
}

/**
 * SQL: the book `book` (a column) raises guard `guard` (a column or literal): one of its tags is a
 * label of a format that raises it.
 */
export function raisesSql(book: string, guard: string): string {
  return `EXISTS (SELECT 1 FROM book_tags gb JOIN tags gt ON gt.id = gb.tag_id
                   JOIN term_labels gl ON gl.label = gt.name
                  WHERE gb.book_id = ${book} AND gl.raises = ${guard})`;
}

/**
 * SQL: the label `l` (a term_labels alias) is kept from its term on book `book` by the guard.
 */
export function guardedSql(label: string, book: string): string {
  return `(${label}.guard IS NOT NULL AND ${raisesSql(book, `${label}.guard`)})`;
}
