/**
 * "Did you mean" (2026-12-24, docs/design/did-you-mean.md): one other search to offer when a
 * library search finds nothing. It never changes a search or its results; the page shows it as a
 * link. In this order:
 *
 * 1. The same kanji written another way (kanji-forms.ts): 凛として → 凜として, as the library has it.
 * 2. One slip (a missing, extra or wrong letter, or two swapped) in a word of 5 or more Latin
 *    letters or katakana that is inside no word of the library.
 *
 * Only plain text and title:, author:, illustrator: and series: text is looked at; never tag:,
 * `=`, /patterns/ or excluded (-) terms. The names are read and compared in the search worker
 * (search-runner.ts `suggestions`), kept until the book list changes. A candidate carries the
 * books that have the word; the API offers it only when the open list has one of them.
 */
import type Database from 'better-sqlite3';
import { foldForSearch } from './fold';
import { commonForms, hasKanjiForms } from './kanji-forms';
import { SQL_BOOK_FROM, visibilitySql } from './queries';
import { parseQuery, usesRegex, type Matcher, type QueryTerm } from './query-parser';
import { figureNeeds } from './series-figures';

export interface SuggestionJob {
  query: string;
  /** bookListVersion of the main connection: the names are read again when it changes. */
  version: string;
}

export interface Candidate {
  query: string;
  /** Books having the changed word (whichever list is open). */
  ids: string[];
}

const RUNS = [/[\p{Script=Latin}\p{M}]+/gu, /[\u30a1-\u30fa\u30fc]+/gu];
/** Shorter words are never compared: another short word is too often one letter away. */
const MIN_WORD = 5;
/** A library word this long can be one letter short of a typed word. */
const MIN_LIBRARY_WORD = MIN_WORD - 1;
const PER_WORD = 5;
const MAX_CANDIDATES = 5;

interface Name {
  text: string;
  common: string;
  ids: string[];
}
interface Names {
  version: string;
  names: Name[];
  /** Per script of RUNS: each word's books. */
  words: Map<string, string[]>[];
}

const cache = new WeakMap<Database.Database, Names>();

function readNames(db: Database.Database, version: string): Names {
  const hit = cache.get(db);
  if (hit && hit.version === version) return hit;
  cache.delete(db);
  const where = visibilitySql({})
    .map((c) => c.sql)
    .join(' AND ');
  const byText = new Map<string, Name>();
  const add = (raw: string, id: string) => {
    const text = foldForSearch(raw);
    const name = byText.get(text);
    if (!name) byText.set(text, { text, common: commonForms(text), ids: [id] });
    else if (name.ids[name.ids.length - 1] !== id) name.ids.push(id);
  };
  const series = new Map(
    db.prepare('SELECT id, name FROM series').raw().all() as [number, string][],
  );
  const visible = new Map<string, string>();
  for (const [id, title, seriesId] of db
    .prepare(`SELECT b.id, b.title, b.series_id ${SQL_BOOK_FROM} WHERE ${where}`)
    .raw()
    .iterate() as IterableIterator<[string, string, number | null]>) {
    // One string per book, shared by every list of ids.
    visible.set(id, id);
    add(title, id);
    const name = seriesId === null ? undefined : series.get(seriesId);
    if (name !== undefined) add(name, id);
  }
  for (const [links, table, key] of [
    ['book_authors', 'authors', 'author_id'],
    ['book_illustrators', 'illustrators', 'illustrator_id'],
  ]) {
    for (const [bookId, name] of db
      .prepare(`SELECT l.book_id, n.name FROM ${links} l JOIN ${table} n ON n.id = l.${key}`)
      .raw()
      .iterate() as IterableIterator<[string, string]>) {
      const id = visible.get(bookId);
      if (id !== undefined) add(name, id);
    }
  }
  const names = [...byText.values()];
  const words = RUNS.map((run) => {
    const books = new Map<string, Set<string>>();
    for (const name of names) {
      for (const word of name.text.match(run) ?? []) {
        if (word.length < MIN_LIBRARY_WORD) continue;
        let ids = books.get(word);
        if (!ids) books.set(word, (ids = new Set()));
        for (const id of name.ids) ids.add(id);
      }
    }
    return new Map([...books].map(([word, ids]) => [word, [...ids]]));
  });
  const read = { version, names, words };
  cache.set(db, read);
  return read;
}

/** Whether one missing, extra or wrong letter, or two swapped neighbours, turns `a` into `b`. */
export function isOneSlip(a: string, b: string): boolean {
  if (a === b || Math.abs(a.length - b.length) > 1) return false;
  let start = 0;
  while (start < a.length && a[start] === b[start]) start += 1;
  let endA = a.length;
  let endB = b.length;
  while (endA > start && endB > start && a[endA - 1] === b[endB - 1]) {
    endA -= 1;
    endB -= 1;
  }
  const left = endA - start;
  const right = endB - start;
  if (left <= 1 && right <= 1) return true;
  return left === 2 && right === 2 && a[start] === b[start + 1] && a[start + 1] === b[start];
}

const KEYS = new Map<string, [number, number]>();
['qwertyuiop', 'asdfghjkl', 'zxcvbnm'].forEach((row, y) =>
  [...row].forEach((key, x) => KEYS.set(key, [x + y * 0.5, y])),
);

/** The words differ in one letter, and the two letters are neighbours on the keyboard. */
export function isNeighbourKey(a: string, b: string): boolean {
  if (a.length !== b.length) return false;
  const at = [...a].findIndex((c, i) => c !== b[i]);
  const p = KEYS.get(a[at]);
  const q = KEYS.get(b[at]);
  if (!p || !q || a.slice(at + 1) !== b.slice(at + 1)) return false;
  return Math.abs(p[0] - q[0]) <= 1 && Math.abs(p[1] - q[1]) <= 1;
}

/** Library words one slip from `word`, best first; none when the library has `word`. */
function similarWords(word: string, words: Map<string, string[]>): [string, string[]][] {
  if (word.length < MIN_WORD) return [];
  const hits: { word: string; ids: string[]; key: number }[] = [];
  for (const [other, ids] of words) {
    if (other.includes(word)) return [];
    if (isOneSlip(word, other))
      hits.push({ word: other, ids, key: Number(isNeighbourKey(word, other)) });
  }
  hits.sort((a, b) => b.key - a.key || b.ids.length - a.ids.length || (a.word < b.word ? -1 : 1));
  return hits.slice(0, PER_WORD).map((h) => [h.word, h.ids]);
}

/** The library's own spellings of `text` when it has the text only in other kanji forms. */
function otherSpellings(text: string, names: Name[]): [string, string[]][] {
  if (!hasKanjiForms(text)) return [];
  const key = commonForms(text);
  const length = [...key].length;
  const found = new Map<string, Set<string>>();
  for (const name of names) {
    const at = name.common.indexOf(key);
    if (at < 0) continue;
    // By code point: 𠮷 takes two units, its common form 吉 one.
    const from = [...name.common.slice(0, at)].length;
    const spelling = [...name.text].slice(from, from + length).join('');
    if (spelling === text) return [];
    let ids = found.get(spelling);
    if (!ids) found.set(spelling, (ids = new Set()));
    for (const id of name.ids) ids.add(id);
  }
  return [...found]
    .sort((a, b) => b[1].size - a[1].size || (a[0] < b[0] ? -1 : 1))
    .slice(0, PER_WORD)
    .map(([spelling, ids]) => [spelling, [...ids]]);
}

interface Piece {
  text: string;
  start: number;
  end: number;
}

/** The searched texts and where they stand in the query. */
function textPieces(query: string): Piece[] {
  const parsed = parseQuery(query);
  if (!parsed.ok) return [];
  const pieces: Piece[] = [];
  for (const term of parsed.query.terms) {
    const matchers = textMatchers(term);
    if (!matchers) continue;
    const slice = query.slice(term.start, term.end);
    let at = term.type === 'field' ? slice.search(/[:：]/) + 1 : 0;
    for (const m of matchers) {
      if (m.kind !== 'text' || m.value === '') continue;
      const found = slice.indexOf(m.value, at);
      if (found < 0) break;
      at = found + m.value.length;
      if (!m.exact) pieces.push({ text: m.value, start: term.start + found, end: term.start + at });
    }
  }
  return pieces;
}

function textMatchers(term: QueryTerm): Matcher[] | null {
  if (term.negated) return null;
  if (term.type === 'any') return [term.matcher];
  return term.type === 'field' && term.field !== 'tag' ? term.matchers : null;
}

type Change = Piece & { options: [string, string[]][] };

/** Every combination of the changes, the best of each first. */
function applyChanges(query: string, changes: Change[]): Candidate[] {
  let out: Candidate[] = [{ query, ids: [] }];
  // From the end, so the earlier places stay right.
  for (const change of [...changes].sort((a, b) => b.start - a.start)) {
    out = out
      .flatMap((c) =>
        change.options.map(([text, ids]) => ({
          query: c.query.slice(0, change.start) + text + c.query.slice(change.end),
          ids,
        })),
      )
      .slice(0, MAX_CANDIDATES);
  }
  return changes.length ? out : [];
}

/** Other searches to offer for `job.query`, best first. */
export function suggestionCandidates(db: Database.Database, job: SuggestionJob): Candidate[] {
  const pieces = textPieces(job.query);
  if (pieces.length === 0) return [];
  const { names, words } = readNames(db, job.version);
  const kanji = pieces
    .map((p) => ({ ...p, options: otherSpellings(foldForSearch(p.text), names) }))
    .filter((c) => c.options.length);
  const slips = RUNS.map((run, script) =>
    pieces.flatMap((p) =>
      [...p.text.matchAll(run)].map((m) => {
        const start = p.start + m.index;
        return {
          text: m[0],
          start,
          end: start + m[0].length,
          options: similarWords(foldForSearch(m[0]), words[script]),
        };
      }),
    ),
  ).map((changes) => changes.filter((c) => c.options.length));
  return [kanji, ...slips].flatMap((changes) => applyChanges(job.query, changes));
}

/** Whether a search can have a suggestion at all (cheap: no library read). */
export function asksForSuggestion(
  query: string | undefined,
  scope: string | undefined,
  by?: 'series' | 'author' | 'tag',
): boolean {
  if (!query) return false;
  for (const text of [query, scope ?? '']) {
    const parsed = parseQuery(text);
    // A pattern could run forever on the main thread.
    if (!parsed.ok || usesRegex(parsed.query)) return false;
  }
  // On the Series tab rating: and the like test the series, not each book.
  if (by === 'series' && figureNeeds({ by, query }).index) return false;
  return textPieces(query).length > 0;
}
