/**
 * @license BSD-3-Clause
 * Copyright (c) 2026, ッツ Reader Authors
 * All rights reserved.
 */

/*
 * One tag across languages (2026-12-07; english-library-plan.md follow-up 1, decided at stop 0).
 *
 * Stage 5 writes each term of its vocabulary with the book's own label: 「ファンタジー」 on a
 * Japanese book, "Fantasy" on an English one (tag-kinds.ts). Calibre keeps them as two tags; the
 * reader shows and searches them as ONE tag, the term, wherever books of both languages meet.
 * Calibre isn't written: every book keeps its own label.
 *
 * - The guard (Q2): an English label counts as its term only where its meaning can't be another
 *   one. A genre, story tag or adaptation label ("Business", "Adult", "Family") only on a book
 *   without the Nonfiction format; a subject label ("History") only on a book without the Novel,
 *   Light novel or Manga format. Otherwise it stays a tag of its own (`plain`): English imports
 *   carry such words as their own subjects ("Business" on business books, not 商売・経営).
 *   Japanese labels are never guarded (stage 5 alone writes them).
 * - The name shown (Q1, the setting "Tag names when the view mixes languages"): a view holding
 *   labels of one language shows that label, exactly as before; a mixed view shows both labels
 *   (the default), both only where the view uses both, or the one most books carry.
 * - A name that is either label, or both joined by " · ", names the whole term (Q7): a group link,
 *   a pinned row, a Recently viewed card, a blur rule, a hidden-audiobook tag.
 *
 * Pure code (no DOM): the server runs it from the query bundle, the offline Library here.
 *
 * The user's own tags (2026-12-28): a tag added to "Tags you can pick" with both a Japanese and an
 * English name is a term like the vocabulary's (`setUserTerms`, given the server's list at run
 * time: the server from the cleanup's settings, the web app from GET /calibre-tags; nothing of
 * the user's is named in code). The vocabulary's terms keep their places in TAG_TERMS; the user's
 * come after them, by id. With no list set, everything is the vocabulary alone.
 */

import {
  ADAPTATION_IDS,
  ADAPTATION_LABELS,
  ADAPTATION_LABELS_EN,
  FORMAT_IDS,
  FORMAT_LABELS,
  FORMAT_LABELS_EN,
  GENRE_IDS,
  GENRE_LABELS,
  GENRE_LABELS_EN,
  STORY_TAG_IDS,
  STORY_TAG_LABELS,
  STORY_TAG_LABELS_EN,
  SUBJECT_IDS,
  SUBJECT_LABELS,
  SUBJECT_LABELS_EN,
  setStartedAs,
  setUserRanks
} from './tag-kinds';
import type { ParsedQuery } from './query/parse';

export type TermKind = 'format' | 'genre' | 'subject' | 'story' | 'adaptation';
export type TermLang = 'ja' | 'en';

export interface TagTerm {
  id: string;
  kind: TermKind;
  ja: string;
  en: string;
}

/** Another name of a term: one it had before a rename, which books may still have. */
export interface FormerName {
  name: string;
  lang: TermLang;
}

const KINDS: [TermKind, readonly string[], readonly string[], readonly string[]][] = [
  ['genre', GENRE_IDS, GENRE_LABELS, GENRE_LABELS_EN],
  ['subject', SUBJECT_IDS, SUBJECT_LABELS, SUBJECT_LABELS_EN],
  ['story', STORY_TAG_IDS, STORY_TAG_LABELS, STORY_TAG_LABELS_EN],
  ['adaptation', ADAPTATION_IDS, ADAPTATION_LABELS, ADAPTATION_LABELS_EN],
  ['format', FORMAT_IDS, FORMAT_LABELS, FORMAT_LABELS_EN]
];

/** Every term of stage 5's vocabulary, with both labels. */
const BUILT_IN_TERMS: readonly TagTerm[] = KINDS.flatMap(([kind, ids, ja, en]) =>
  ids.map((id, i) => ({ id, kind, ja: ja[i], en: en[i] }))
);

const TERMS: TagTerm[] = [...BUILT_IN_TERMS];

/** The vocabulary as it started: a rename or a move changes the term itself, in place. */
const STARTED: ReadonlyMap<string, Readonly<TagTerm>> = new Map(
  BUILT_IN_TERMS.map((t) => [t.id, { ...t }])
);
let FORMER: ReadonlyMap<string, readonly FormerName[]> = new Map();

/** The names a term had before (a renamed tag; empty for every other). */
export function formerNames(term: TagTerm): readonly FormerName[] {
  return FORMER.get(term.id) ?? [];
}

/**
 * Every term: the vocabulary's (always the same places), then the user's two-name tags by id
 * (`setUserTerms`). One array for the life of the page or server: it is changed in place.
 */
export const TAG_TERMS: readonly TagTerm[] = TERMS;

type Label = { term: TagTerm; lang: TermLang };

const labelsOf = (terms: readonly TagTerm[]): [string, Label][] =>
  terms.flatMap((term): [string, Label][] => [
    [term.ja, { term, lang: 'ja' }],
    [term.en, { term, lang: 'en' }]
  ]);

const BUILT_IN_LABELS: ReadonlyMap<string, Label> = new Map(labelsOf(BUILT_IN_TERMS));

let BY_LABEL: ReadonlyMap<string, Label> = BUILT_IN_LABELS;

let BY_ID: ReadonlyMap<string, TagTerm> = new Map(BUILT_IN_TERMS.map((t) => [t.id, t]));

/** A tag the user added to "Tags you can pick", as the server's list gives it. */
export interface UserTermInput {
  /** The tag's own id (never changes). */
  id: string;
  /** The list's group: genre, subject, tag (story tags), adaptation. Any other makes no term. */
  group: string;
  ja?: string | null;
  en?: string | null;
  /** A tag the app started with that the user renamed or moved. */
  start?: boolean;
  /** The names it had before: books may still have them. */
  former?: { ja?: string[]; en?: string[] };
}
interface CleanInput {
  id: string;
  group: string;
  ja: string | null;
  en: string | null;
  start?: true;
  former?: { ja?: string[]; en?: string[] };
}

/** The prefix of a user term's id: it can never be a vocabulary id. */
export const USER_TERM_PREFIX = 'user:';

const GROUP_KIND: Readonly<Record<string, Exclude<TermKind, 'format'>>> = {
  genre: 'genre',
  subject: 'subject',
  tag: 'story',
  adaptation: 'adaptation'
};

let userInput: readonly CleanInput[] = [];
let version = 0;
const listeners: (() => void)[] = [];

/** Counts the changes of the user's terms (0: never set). Tables made from TAG_TERMS follow it. */
export function termsVersion(): number {
  return version;
}

/** Called after each change of the user's terms (tables made from TAG_TERMS at module load). */
export function onTermsChange(listener: () => void): void {
  listeners.push(listener);
}

/** The user's tags as last set (cleaned, by id): what another thread needs to set the same. */
export function userTermInputs(): readonly UserTermInput[] {
  return userInput;
}

function cleanInputs(list: readonly UserTermInput[]): CleanInput[] {
  const seen = new Set<string>();
  const out: CleanInput[] = [];
  for (const raw of Array.isArray(list) ? list : []) {
    if (!raw || typeof raw.id !== 'string' || raw.id === '' || typeof raw.group !== 'string') {
      continue;
    }
    const start = raw.start === true && STARTED.has(raw.id);
    if ((!start && !GROUP_KIND[raw.group]) || seen.has(raw.id)) continue;
    const name = (v: unknown) => (typeof v === 'string' && v.trim() !== '' ? v.trim() : null);
    const ja = name(raw.ja);
    const en = name(raw.en);
    if (ja === null && en === null) continue;
    seen.add(raw.id);
    const names = (v: unknown) =>
      Array.isArray(v) ? v.map(name).filter((n): n is string => n !== null) : [];
    const had = { ja: names(raw.former?.ja), en: names(raw.former?.en) };
    out.push({
      id: raw.id,
      group: raw.group,
      ja,
      en,
      ...(start ? { start: true as const } : {}),
      ...(had.ja.length || had.en.length ? { former: had } : {})
    });
  }
  return out.sort((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
}

/**
 * Sets the tags the user added to "Tags you can pick" (the whole list each time; an empty list
 * leaves the vocabulary alone). A tag with both names becomes a term after the vocabulary's, in
 * id order; every tag gets its place on the book page within its group (tag-kinds.ts). Never a
 * format: the five formats have their own meaning. A name the vocabulary has stays the
 * vocabulary's, a tag whose two names are equal is no term, and of two tags with one name the
 * first by id has it. Returns whether anything changed.
 */
export function setUserTerms(list: readonly UserTermInput[]): boolean {
  const input = cleanInputs(list);
  if (JSON.stringify(input) === JSON.stringify(userInput)) return false;
  const before = new Map(TERMS.slice(BUILT_IN_TERMS.length).map((t) => [t.id, t]));
  const former = new Map<string, FormerName[]>();
  const startedAs = new Map<string, string>();
  const moved = new Set<string>();
  // The vocabulary's terms: as they started, then with the user's names and groups.
  for (const term of BUILT_IN_TERMS) Object.assign(term, STARTED.get(term.id));
  for (const tag of input) {
    const term = tag.start && BUILT_IN_TERMS.find((t) => t.id === tag.id);
    if (!term) continue;
    const start = STARTED.get(term.id)!;
    term.ja = tag.ja ?? start.ja;
    term.en = tag.en ?? start.en;
    const kind = GROUP_KIND[tag.group];
    if (kind && start.kind !== 'format' && kind !== start.kind) {
      term.kind = kind;
      moved.add(start.ja).add(start.en);
    }
    // Its starting names are always its own, whatever the list remembers.
    for (const lang of ['ja', 'en'] as const) {
      const had = [...new Set([start[lang], ...(tag.former?.[lang] ?? [])])];
      for (const name of [term[lang], ...had])
        if (name !== start[lang]) startedAs.set(name, start[lang]);
      const names = had.filter((n) => n !== term[lang]).map((name) => ({ name, lang }));
      if (names.length) former.set(term.id, [...(former.get(term.id) ?? []), ...names]);
    }
  }
  const labels = new Map(labelsOf(BUILT_IN_TERMS));
  for (const term of BUILT_IN_TERMS)
    for (const f of former.get(term.id) ?? []) labels.set(f.name, { term, lang: f.lang });
  const taken = new Set([...labels.keys()].map((l) => l.toLowerCase()));
  const terms: TagTerm[] = [];
  const ranks: { kind: Exclude<TermKind, 'format'>; names: string[] }[] = [];
  for (const tag of input) {
    const kind = GROUP_KIND[tag.group];
    if (tag.start) {
      const start = STARTED.get(tag.id)!;
      if (!moved.has(start.ja)) continue;
      const term = BY_ID.get(tag.id)!;
      const names = [term.ja, term.en, ...(former.get(tag.id) ?? []).map((f) => f.name)];
      ranks.push({ kind, names });
      continue;
    }
    const had = [...(tag.former?.ja ?? []), ...(tag.former?.en ?? [])];
    const names = [tag.ja, tag.en, ...had].filter((n): n is string => n !== null);
    ranks.push({ kind, names });
    const { ja, en } = tag;
    if (ja === null || en === null || ja === en) continue;
    if (taken.has(ja.toLowerCase()) || taken.has(en.toLowerCase())) continue;
    if (ja.toLowerCase() === en.toLowerCase()) continue;
    const id = `${USER_TERM_PREFIX}${tag.id}`;
    // The same term as before stays the same object (a pick held by an open panel).
    const old = before.get(id);
    const term =
      old && old.kind === kind && old.ja === ja && old.en === en ? old : { id, kind, ja, en };
    terms.push(term);
    taken.add(ja.toLowerCase());
    taken.add(en.toLowerCase());
    labels.set(ja, { term, lang: 'ja' });
    labels.set(en, { term, lang: 'en' });
    for (const lang of ['ja', 'en'] as const)
      for (const name of tag.former?.[lang] ?? []) {
        if (taken.has(name.toLowerCase())) continue;
        taken.add(name.toLowerCase());
        labels.set(name, { term, lang });
        former.set(id, [...(former.get(id) ?? []), { name, lang }]);
      }
  }
  FORMER = former;
  setStartedAs(startedAs, moved);
  userInput = input;
  TERMS.splice(BUILT_IN_TERMS.length, TERMS.length - BUILT_IN_TERMS.length, ...terms);
  BY_LABEL = labels;
  BY_ID = new Map(TERMS.map((t) => [t.id, t]));
  setUserRanks(ranks);
  version += 1;
  for (const listener of listeners) listener();
  return true;
}

/** The term a tag name is a label of, and the label's language. */
export function termOfLabel(name: string): { term: TagTerm; lang: TermLang } | undefined {
  return BY_LABEL.get(name);
}

export function termById(id: string): TagTerm | undefined {
  return BY_ID.get(id);
}

/** The guard a format's labels raise on their book: Nonfiction 'nf', a fiction format 'fic'. */
export type TermGuard = 'nf' | 'fic';

const NONFICTION = 'fmt_nonfiction';
const FICTION_FORMATS: ReadonlySet<string> = new Set(['fmt_light_novel', 'fmt_novel', 'fmt_manga']);

/** The guard that keeps a label from counting as its term on a book (Q2), or null. */
export function labelGuard(term: TagTerm, lang: TermLang): TermGuard | null {
  if (lang !== 'en') return null;
  // By the kind it started as: a tag moved to another group still means the same thing.
  const kind = STARTED.get(term.id)?.kind ?? term.kind;
  if (kind === 'genre' || kind === 'story' || kind === 'adaptation') return 'nf';
  if (kind === 'subject') return 'fic';
  return null;
}

/** The guard a term raises on the book that carries it (either label), or null. */
export function termRaises(term: TagTerm): TermGuard | null {
  if (term.id === NONFICTION) return 'nf';
  return FICTION_FORMATS.has(term.id) ? 'fic' : null;
}

/** The guards a book's tags raise. */
export function bookGuards(tags: readonly string[]): Set<TermGuard> {
  const out = new Set<TermGuard>();
  for (const tag of tags) {
    const label = BY_LABEL.get(tag);
    const raised = label ? termRaises(label.term) : null;
    if (raised) out.add(raised);
  }
  return out;
}

/** What one of a book's tags is: a term (`term`), or a tag of its own (`plain`: a guarded label). */
export interface BookTag {
  tag: string;
  term: TagTerm | null;
  lang: TermLang | null;
  /** A label the guard kept from its term: a tag of its own, named like the label. */
  plain: boolean;
}

/** Each of a book's tags, as the term it counts as or a tag of its own. */
export function bookTags(tags: readonly string[]): BookTag[] {
  let guards: Set<TermGuard> | null = null;
  return tags.map((tag) => {
    const label = BY_LABEL.get(tag);
    if (!label) return { tag, term: null, lang: null, plain: false };
    const guard = labelGuard(label.term, label.lang);
    if (guard && (guards ??= bookGuards(tags)).has(guard)) {
      return { tag, term: null, lang: null, plain: true };
    }
    return { tag, term: label.term, lang: label.lang, plain: false };
  });
}

/** The separator between the two labels of one term ("ファンタジー · Fantasy"). */
export const TERM_SEPARATOR = ' · ';

/**
 * The term a group name names: either label, or both labels joined by the separator (either
 * order). Undefined for any other name.
 */
export function termOfGroupName(name: string): TagTerm | undefined {
  const label = BY_LABEL.get(name);
  if (label) return label.term;
  const parts = name.split(TERM_SEPARATOR);
  if (parts.length !== 2) return undefined;
  const a = BY_LABEL.get(parts[0]);
  const b = BY_LABEL.get(parts[1]);
  return a && b && a.term === b.term && a.lang !== b.lang ? a.term : undefined;
}

/**
 * A term name with both labels, split for display ("ファンタジー · Fantasy" -> the first label and
 * the second, shown as a muted subtitle). Null for any other name (one label, a plain tag).
 */
export function termNameParts(name: string | null): [string, string] | null {
  if (!name) return null;
  const parts = name.split(TERM_SEPARATOR);
  if (parts.length !== 2 || BY_LABEL.has(name)) return null;
  return termOfGroupName(name) ? [parts[0], parts[1]] : null;
}

/**
 * Does a book carry the tag a name names (Q7)? Its own tag of exactly that name (as before), or,
 * for a name of a term, a tag that counts as that term on it.
 */
export function bookHasTag(tags: readonly string[], name: string): boolean {
  if (tags.includes(name)) return true;
  const term = termOfGroupName(name);
  if (!term) return false;
  return bookTags(tags).some((t) => t.term === term);
}

/** The setting "Tag names when the view mixes languages" (synced). */
export type TagLabelMode = 'both' | 'used' | 'most';
export const TAG_LABEL_MODES: readonly TagLabelMode[] = ['both', 'used', 'most'];
export const DEFAULT_TAG_LABEL_MODE: TagLabelMode = 'both';

export function isTagLabelMode(value: unknown): value is TagLabelMode {
  return typeof value === 'string' && (TAG_LABEL_MODES as readonly string[]).includes(value);
}

/** How many of a view's books carry each label of a term (or, for a view, any label). */
export interface LabelCounts {
  ja: number;
  en: number;
}

/** A view's labels: is it mixed, which language most of its labels are, and its own language. */
export interface LabelView {
  mode: TagLabelMode;
  /** Labels of both languages in the view (one library of one language never is). */
  mixed: boolean;
  /** The language of most labels in the view (ties: Japanese). */
  majority: TermLang;
  /** One language asked for (a `lang:ja` / `lang:en` search): its labels only. */
  only: TermLang | null;
}

/** The label view of a view whose books carry these labels. */
export function labelView(
  counts: LabelCounts,
  mode: TagLabelMode,
  only: TermLang | null = null
): LabelView {
  return {
    mode,
    mixed: counts.ja > 0 && counts.en > 0,
    majority: counts.en > counts.ja ? 'en' : 'ja',
    only
  };
}

/**
 * The name a term's group shows in a view: one-language views their own label (as before the
 * shared tags); mixed views by the setting, the label most of the term's books carry first.
 */
export function termGroupName(term: TagTerm, counts: LabelCounts, view: LabelView): string {
  if (view.only) return term[view.only];
  const first: TermLang =
    counts.ja === counts.en ? view.majority : counts.ja > counts.en ? 'ja' : 'en';
  const second: TermLang = first === 'ja' ? 'en' : 'ja';
  if (!view.mixed) return term[counts[first] > 0 ? first : second];
  switch (view.mode) {
    case 'most':
      return term[first];
    case 'used':
      return counts.ja > 0 && counts.en > 0
        ? `${term[first]}${TERM_SEPARATOR}${term[second]}`
        : term[counts[first] > 0 ? first : second];
    default:
      return `${term[first]}${TERM_SEPARATOR}${term[second]}`;
  }
}

/**
 * The one label language a search asks for (`lang:ja`, `lang:en`, as a plain term, not negated):
 * its views show that language's labels. Null otherwise.
 */
export function queryLabelLang(query: ParsedQuery): TermLang | null {
  const langs = new Set<TermLang>();
  for (const t of query.terms) {
    if (t.type !== 'lang' || t.negated || t.none || t.codes.length !== 1) continue;
    if (t.codes[0] === 'jpn') langs.add('ja');
    else if (t.codes[0] === 'eng') langs.add('en');
  }
  return langs.size === 1 ? [...langs][0] : null;
}
