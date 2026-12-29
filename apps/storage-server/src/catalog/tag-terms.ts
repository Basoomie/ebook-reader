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
 *
 * The user's own tags (2026-12-28): a tag added to "Tags you can pick" with a Japanese and an
 * English name is a term too, after the vocabulary's (the bundle's `setUserTerms`; its id starts
 * with `user:`). The list is the cleanup's setting, in another database, so it is given here:
 * `applyUserTerms` when the server starts and after every change of the list (user-terms.ts),
 * `setThreadUserTerms` in the search worker. A program that was never given the list (the CLI,
 * a test) keeps the vocabulary's terms and leaves the user's rows in the table as they are.
 */
import type Database from 'better-sqlite3';
import { noteCatalogWrite } from './catalog-version';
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

/** A tag the user added, as the cleanup's list has it (the bundle's UserTermInput). */
export interface UserTermInput {
  id: string;
  /** genre, subject, tag, adaptation; any other group makes no term. */
  group: string;
  ja?: string | null;
  en?: string | null;
  /** A tag the app started with that the user renamed or moved. */
  start?: boolean;
  /** The names it had before: books may still have them. */
  former?: { ja?: string[]; en?: string[] };
}

interface TermsBundle {
  TAG_TERMS: readonly TagTerm[];
  USER_TERM_PREFIX: string;
  setUserTerms(list: readonly UserTermInput[]): boolean;
  userTermInputs(): readonly UserTermInput[];
  termsVersion(): number;
  TERM_SEPARATOR: string;
  formerNames(term: TagTerm): readonly { name: string; lang: TermLang }[];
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

/** The vocabulary's terms: always the first of TAG_TERMS, whatever the user added. */
const BUILT_IN = TAG_TERMS.length - TAG_TERMS.filter(isUserTerm).length;

function isUserTerm(term: { id: string }): boolean {
  return term.id.startsWith(bundle.USER_TERM_PREFIX);
}

const termIndex = new Map<string, number>(TAG_TERMS.map((t, i) => [t.id, i]));
/** Each term's place in TAG_TERMS. One map: it follows the user's terms. */
export const TERM_INDEX: ReadonlyMap<string, number> = termIndex;

/** This program was given the user's list (applyUserTerms): term_labels is made exactly its rows. */
let listGiven = false;

/** The user's tags as last set here: what the search worker is given (search-runner.ts). */
export const userTermInputs = (): readonly UserTermInput[] => bundle.userTermInputs();
/** Counts the changes of the user's terms in this thread. */
export const termsVersion = (): number => bundle.termsVersion();

/**
 * Sets the user's terms in this thread only (the search worker: its connection is read-only, the
 * main thread keeps the table). Returns whether they changed.
 */
export function setThreadUserTerms(list: readonly UserTermInput[]): boolean {
  const changed = bundle.setUserTerms(list);
  if (changed) {
    termIndex.clear();
    TAG_TERMS.forEach((t, i) => termIndex.set(t.id, i));
  }
  return changed;
}

/**
 * Sets the user's terms (the whole list; empty = the vocabulary alone) and makes term_labels hold
 * exactly their labels. Everything kept per catalog version is worked out again when they change.
 */
export function applyUserTerms(db: Database.Database, list: readonly UserTermInput[]): boolean {
  const changed = setThreadUserTerms(list);
  listGiven = true;
  const rows = syncTermLabels(db);
  if (changed || rows) noteCatalogWrite(db);
  return changed || rows;
}

type LabelRow = [string, string, string, TermLang, string, string | null, string | null];

/** The rows term_labels holds: one per label. */
function wantedRows(terms: readonly TagTerm[] = TAG_TERMS): LabelRow[] {
  const row = (term: TagTerm, lang: TermLang, name: string): LabelRow => [
    name,
    foldForSearch(name),
    term.id,
    lang,
    term.kind,
    bundle.labelGuard(term, lang),
    bundle.termRaises(term),
  ];
  return [
    ...terms.flatMap((term) => (['ja', 'en'] as const).map((lang) => row(term, lang, term[lang]))),
    // The names a renamed tag had: books not renamed yet are found by them.
    ...terms.flatMap((term) => bundle.formerNames(term).map((f) => row(term, f.lang, f.name))),
  ];
}

/**
 * Makes term_labels hold exactly the bundle's labels (when the database opens). Returns whether it
 * changed. Reads only when it is already right.
 */
export function syncTermLabels(db: Database.Database): boolean {
  let want = wantedRows();
  const have = db
    .prepare(
      'SELECT label, label_fold, term, lang, kind, guard, raises FROM term_labels ORDER BY rowid',
    )
    .raw()
    .all() as LabelRow[];
  if (!listGiven) {
    // Not told the user's list (the CLI beside a running server, a database just opened): only
    // the vocabulary's rows are this program's to set. The user's stay as the server wrote them.
    const builtIn = wantedRows(TAG_TERMS.slice(0, BUILT_IN));
    const own = new Set(builtIn.map((r) => r[0]));
    // A tag the user renamed or moved: the server wrote its rows, this program was not told.
    const vocabulary = new Set(builtIn.map((r) => r[2]));
    const mine = have.filter((r) => vocabulary.has(r[2]));
    const held = new Map(mine.map((r) => [r[0], r[2]]));
    if (mine.length > builtIn.length && builtIn.every((r) => held.get(r[0]) === r[2])) return false;
    const kept = have.filter((r) => r[2].startsWith(bundle.USER_TERM_PREFIX) && !own.has(r[0]));
    want = [...builtIn, ...kept];
  }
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
