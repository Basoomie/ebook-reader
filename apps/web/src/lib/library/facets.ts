/**
 * @license BSD-3-Clause
 * Copyright (c) 2026, ッツ Reader Authors
 * All rights reserved.
 */

/**
 * The numbers beside the Filters panel's tags (2026-12-27): for each tag, how many books the list
 * would have with it, given everything else in the search. Every book is one bit; a tag, and the
 * books the rest of the search finds, are sets of bits, so a tick costs a few bit counts instead
 * of 86 searches. Pure code: the server runs it from the query bundle, the offline Library here.
 *
 * What a number counts:
 * - a tag not picked, or included: the books that match the rest of the search and have it. With
 *   "any", the kind's other included tags don't narrow it; with "all" they do.
 * - a tag left out: the books it hides.
 * Other kinds' picks and the kind's other left-out tags always narrow it.
 */

import { PANEL_TERMS, type PanelPick, type PanelPicks, type PanelTerm } from './query/filter-panel';
import { answerIs, AUDIENCE_GENRES, AUDIENCE_TERMS } from './audience';
import { termsVersion, type TermLang } from './tag-terms';

/** The stage-5 terms first (the server numbers them so), then the Audience rows. */
let termAt: ReadonlyMap<PanelTerm, number> = new Map(PANEL_TERMS.map((t, i) => [t, i]));
let termAtVersion = termsVersion();
/** Made again when the user's tags change (tag-terms.ts): an index is built for one list of rows. */
const TERM_AT = {
  get(term: PanelTerm): number | undefined {
    if (termAtVersion !== termsVersion()) {
      termAt = new Map(PANEL_TERMS.map((t, i) => [t, i]));
      termAtVersion = termsVersion();
    }
    return termAt.get(term);
  }
};

export type Bits = Uint32Array;

export function newBits(size: number): Bits {
  return new Uint32Array((size + 31) >>> 5);
}

export function setBit(bits: Bits, i: number): void {
  bits[i >>> 5] |= 1 << (i & 31);
}

function popcount(v: number): number {
  let x = v - ((v >>> 1) & 0x55555555);
  x = (x & 0x33333333) + ((x >>> 2) & 0x33333333);
  return Math.imul((x + (x >>> 4)) & 0x0f0f0f0f, 0x01010101) >>> 24;
}

export function countBits(bits: Bits): number {
  let n = 0;
  for (let i = 0; i < bits.length; i++) n += popcount(bits[i]);
  return n;
}

/** Which books each tag finds. The two labels of a term can find different books (tag-terms.ts). */
export class FacetIndex {
  private readonly found: Record<TermLang, Bits>[];

  /** Whom the books are for is known: the Audience rows get their numbers. */
  hasAudience = false;

  constructor(readonly size: number) {
    this.found = PANEL_TERMS.map(() => ({ ja: newBits(size), en: newBits(size) }));
    // BL and TL are the genres themselves.
    for (const t of AUDIENCE_TERMS) {
      const genre = AUDIENCE_GENRES[t.word];
      if (!genre) continue;
      const { ja } = this.found[TERM_AT.get(genre) as number];
      this.found[TERM_AT.get(t) as number] = { ja, en: ja };
    }
  }

  /** The book carries the term: both labels find it. */
  addTerm(book: number, term: number): void {
    setBit(this.found[term].ja, book);
    setBit(this.found[term].en, book);
  }

  /** Only this label finds the book (a guarded label, a tag spelled in another width or case). */
  addLabel(book: number, term: number, lang: TermLang): void {
    setBit(this.found[term][lang], book);
  }

  /** Every book's audience anew (book number, answer), or null: not known on this server. */
  setAudience(answers: Iterable<readonly [number, number]> | null): void {
    const rows = AUDIENCE_TERMS.filter((t) => !AUDIENCE_GENRES[t.word]);
    this.hasAudience = answers !== null;
    const bits = rows.map((t) => {
      const b = newBits(this.size);
      this.found[TERM_AT.get(t) as number] = { ja: b, en: b };
      return b;
    });
    for (const [book, value] of answers ?? [])
      rows.forEach((t, i) => answerIs(value, t.word) && setBit(bits[i], book));
  }

  /** The rows with numbers. */
  terms(): readonly PanelTerm[] {
    return this.hasAudience ? PANEL_TERMS : PANEL_TERMS.filter((t) => t.kind !== 'audience');
  }

  of(term: PanelTerm, lang: TermLang): Bits {
    return this.found[TERM_AT.get(term) as number][lang];
  }
}

/** Each book's groups (series or authors): a grouped tab counts groups, not books. */
export interface FacetGroups {
  /** Where each book's groups start in `ids` (size + 1 entries). */
  starts: Int32Array;
  ids: Int32Array;
  /** Group ids are below this. */
  count: number;
}

/** Groups from (book, group) pairs. */
export function facetGroups(
  size: number,
  pairs: readonly (readonly [number, number])[],
  count: number
) {
  const starts = new Int32Array(size + 1);
  for (const [book] of pairs) starts[book + 1] += 1;
  for (let i = 0; i < size; i++) starts[i + 1] += starts[i];
  const next = starts.slice();
  const ids = new Int32Array(pairs.length);
  for (const [book, group] of pairs) ids[next[book]++] = group;
  return { starts, ids, count } satisfies FacetGroups;
}

/** Counts the books, or the different groups they are in. */
function counter(groups: FacetGroups | null): (bits: Bits) => number {
  if (!groups) return countBits;
  const seen = new Int32Array(groups.count);
  let turn = 0;
  return (bits) => {
    turn += 1;
    let n = 0;
    for (let w = 0; w < bits.length; w++) {
      for (let v = bits[w]; v !== 0; v &= v - 1) {
        const book = (w << 5) + 31 - Math.clz32(v & -v);
        for (let k = groups.starts[book]; k < groups.starts[book + 1]; k++) {
          if (seen[groups.ids[k]] !== turn) {
            seen[groups.ids[k]] = turn;
            n += 1;
          }
        }
      }
    }
    return n;
  };
}

function narrow(target: Bits, by: Bits): void {
  for (let i = 0; i < target.length; i++) target[i] &= by[i];
}

function without(target: Bits, by: Bits): void {
  for (let i = 0; i < target.length; i++) target[i] &= ~by[i];
}

/** The books one kind's included tags find (null: none included). */
function included(index: FacetIndex, pick: PanelPick): Bits | null {
  if (pick.include.length === 0) return null;
  const out = index.of(pick.include[0].term, pick.include[0].lang).slice();
  for (const v of pick.include.slice(1)) {
    const bits = index.of(v.term, v.lang);
    for (let i = 0; i < out.length; i++) out[i] = pick.all ? out[i] & bits[i] : out[i] | bits[i];
  }
  return out;
}

/**
 * Every tag's number, by term id, and the list's own total. `rest`: the books the search finds without the panel's own
 * terms (filter-panel.ts withoutPanel). `lang`: the labels the panel shows.
 */
export function facetCounts(
  index: FacetIndex,
  rest: Bits,
  picks: PanelPicks,
  lang: TermLang,
  groups: FacetGroups | null = null
): { total: number; counts: Record<string, number> } {
  const count = counter(groups);
  const kinds = new Set(index.terms().map((t) => t.kind));
  const inOf = new Map([...picks].map(([kind, pick]) => [kind, included(index, pick)]));
  const list = rest.slice();
  for (const [kind, pick] of picks) {
    const inc = inOf.get(kind);
    if (inc) narrow(list, inc);
    for (const v of pick.exclude) without(list, index.of(v.term, v.lang));
  }
  const out: Record<string, number> = {};
  for (const kind of kinds) {
    const others = rest.slice();
    for (const [k, pick] of picks) {
      if (k === kind) continue;
      const inc = inOf.get(k);
      if (inc) narrow(others, inc);
      for (const v of pick.exclude) without(others, index.of(v.term, v.lang));
    }
    const own = picks.get(kind);
    const inc = inOf.get(kind) ?? null;
    for (const term of PANEL_TERMS) {
      if (term.kind !== kind) continue;
      const on = own?.include.find((v) => v.term === term);
      const off = own?.exclude.find((v) => v.term === term);
      const books = others.slice();
      for (const v of own?.exclude ?? []) if (v !== off) without(books, index.of(v.term, v.lang));
      if (inc && (own?.all || off)) narrow(books, inc);
      narrow(books, index.of(term, on?.lang ?? off?.lang ?? lang));
      out[term.id] = count(books);
    }
  }
  return { total: count(list), counts: out };
}

/** What the panel asks for (GET /facets). */
export interface FacetAnswer {
  /** The labels to show: the language of most tags in the picked library. */
  lang: TermLang;
  counts: Record<string, number>;
  /** What the list itself has with every pick: the number in its header. */
  total: number;
  /** Books with each tag in every library: the rows' fixed order. */
  totals: Record<string, number>;
}

export function facetTotals(index: FacetIndex): Record<string, number> {
  return Object.fromEntries(index.terms().map((t) => [t.id, countBits(index.of(t, 'ja'))]));
}
