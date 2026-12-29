/**
 * @license BSD-3-Clause
 * Copyright (c) 2026, ッツ Reader Authors
 * All rights reserved.
 */

/**
 * The Library's Filters panel (2026-12-27; design: the approved prototype,
 * .claude/rules/library-features.md). A tick is not a separate filter: it edits the search
 * text, like the chips (chips.ts), so a tick and a typed filter can never disagree and "Save as
 * smart collection" saves both.
 *
 *   include (any)  tag:=恋愛,学園      include (all)  tag:=恋愛 tag:=学園      leave out  -tag:=異世界
 *
 * The Audience rows (2026-12-28) edit `audience:` the same way: audience:female,bl  -audience:bl.
 *
 * A term of the search belongs to the panel when it is an exact tag term (`tag:=`) whose every
 * value is a stage-5 label of one kind (genre, story, …). Everything else stays as typed. Several
 * terms of one kind are "all of them" when each names one tag; a mix such as `tag:=A,B tag:=C`
 * can't be shown with one switch, so the panel then shows and edits the last of them only.
 */

import { foldForSearch } from './fold';
import { parseQuery, type ParsedQuery, type QueryTerm } from './parse';
import { AUDIENCE_TERMS, type AudienceTerm } from '../audience';
import {
  onTermsChange,
  formerNames,
  TAG_TERMS,
  type TagTerm,
  type TermKind,
  type TermLang
} from '../tag-terms';

export type PanelTerm = TagTerm | AudienceTerm;
export type PanelKind = TermKind | 'audience';
const ROWS: PanelTerm[] = [...TAG_TERMS, ...AUDIENCE_TERMS];
/**
 * Every row the panel can show: the stage-5 terms (the user's two-name tags after the
 * vocabulary's, tag-terms.ts), then the Audience rows. One array, changed in place when the
 * user's tags change.
 */
export const PANEL_TERMS: readonly PanelTerm[] = ROWS;

/** One row of the panel, with the label the search names it by. */
export interface PanelValue<T extends PanelTerm = PanelTerm> {
  term: T;
  lang: TermLang;
}

export interface PanelPick {
  include: PanelValue[];
  exclude: PanelValue[];
  /** Books need every included tag (else any of them). */
  all: boolean;
  /** The search's terms these come from. */
  owned: QueryTerm[];
}

export type PanelPicks = ReadonlyMap<PanelKind, PanelPick>;

const foldsOf = (terms: readonly TagTerm[]): [string, PanelValue<TagTerm>][] =>
  terms.flatMap((term) => [
    ...(['ja', 'en'] as const).map((lang): [string, PanelValue<TagTerm>] => [
      foldForSearch(term[lang]),
      { term, lang }
    ]),
    ...formerNames(term).map((f): [string, PanelValue<TagTerm>] => [
      foldForSearch(f.name),
      { term, lang: f.lang }
    ])
  ]);

/** The vocabulary's terms: always the first of TAG_TERMS. */
const BUILT_IN = TAG_TERMS.length;
const BUILT_IN_FOLDS: ReadonlyMap<string, PanelValue<TagTerm>> = new Map(foldsOf(TAG_TERMS));
let BY_FOLD: ReadonlyMap<string, PanelValue<TagTerm>> = BUILT_IN_FOLDS;

// The user's tags changed (tag-terms.ts setUserTerms): a name the vocabulary has stays its own.
onTermsChange(() => {
  ROWS.splice(0, ROWS.length, ...TAG_TERMS, ...AUDIENCE_TERMS);
  const folds = new Map(foldsOf(TAG_TERMS.slice(0, BUILT_IN)));
  for (const [fold, value] of foldsOf(TAG_TERMS.slice(BUILT_IN))) {
    if (!folds.has(fold)) folds.set(fold, value);
  }
  BY_FOLD = folds;
});

/** The stage-5 label a tag name is, in any width or case. */
export function panelLabel(name: string): PanelValue<TagTerm> | undefined {
  return BY_FOLD.get(foldForSearch(name));
}

/** The labels an exact tag term names, or null when it isn't the panel's. */
function valuesOf(term: QueryTerm): PanelValue[] | null {
  if (term.type === 'audience') {
    return AUDIENCE_TERMS.filter((t) => term.values.includes(t.word)).map((t) => ({
      term: t,
      lang: 'ja'
    }));
  }
  if (term.type !== 'field' || term.field !== 'tag') return null;
  const out: PanelValue[] = [];
  for (const m of term.matchers) {
    const value = m.kind === 'text' && m.exact ? panelLabel(m.value) : undefined;
    if (!value || (out.length > 0 && value.term.kind !== out[0].term.kind)) return null;
    if (!out.some((v) => v.term === value.term)) out.push(value);
  }
  return out.length > 0 ? out : null;
}

function merge(lists: PanelValue[][]): PanelValue[] {
  const out: PanelValue[] = [];
  for (const v of lists.flat()) if (!out.some((x) => x.term === v.term)) out.push(v);
  return out;
}

/** What the panel shows as picked, per kind (only kinds with a pick). */
export function panelPicks(query: ParsedQuery): PanelPicks {
  const found = new Map<
    PanelKind,
    { on: [QueryTerm, PanelValue[]][]; off: [QueryTerm, PanelValue[]][] }
  >();
  for (const term of query.terms) {
    const values = valuesOf(term);
    if (!values) continue;
    const kind = values[0].term.kind;
    let entry = found.get(kind);
    if (!entry) found.set(kind, (entry = { on: [], off: [] }));
    entry[term.negated ? 'off' : 'on'].push([term, values]);
  }
  const picks = new Map<PanelKind, PanelPick>();
  for (const [kind, { on, off }] of found) {
    const single = on.every(([, values]) => values.length === 1);
    const shown = single ? on : on.slice(-1);
    const include = merge(shown.map(([, v]) => v));
    picks.set(kind, {
      include,
      exclude: merge(off.map(([, v]) => v)),
      all: single && include.length > 1,
      owned: [...shown, ...off].map(([t]) => t)
    });
  }
  return picks;
}

/** The search without the panel's own terms. */
export function withoutPanel(
  query: ParsedQuery,
  picks: PanelPicks = panelPicks(query)
): ParsedQuery {
  const owned = new Set([...picks.values()].flatMap((p) => p.owned));
  return { terms: query.terms.filter((t) => !owned.has(t)) };
}

/** How many tags are picked (the number on the Filters button). */
export function pickedCount(picks: PanelPicks): number {
  let n = 0;
  for (const p of picks.values()) n += p.include.length + p.exclude.length;
  return n;
}

function valueText(v: PanelValue): string {
  if (v.term.kind === 'audience') return v.term.word;
  const label = v.term[v.lang];
  return /[\s,]/.test(label) ? `"${label}"` : label;
}

function pickText(kind: PanelKind, p: Pick<PanelPick, 'include' | 'exclude' | 'all'>): string {
  const field = kind === 'audience' ? 'audience:' : 'tag:=';
  const out: string[] = [];
  if (p.all) out.push(...p.include.map((v) => `${field}${valueText(v)}`));
  else if (p.include.length) out.push(`${field}${p.include.map(valueText).join(',')}`);
  if (p.exclude.length) out.push(`-${field}${p.exclude.map(valueText).join(',')}`);
  return out.join(' ');
}

/** The text with the terms at `spans` taken out and `insert` in the first one's place. */
function replaceTerms(text: string, spans: readonly QueryTerm[], insert: string): string {
  const ordered = [...spans].sort((a, b) => a.start - b.start);
  const parts: string[] = [];
  let at = 0;
  ordered.forEach((t, i) => {
    parts.push(text.slice(at, t.start).trim());
    if (i === 0) parts.push(insert);
    at = t.end;
  });
  parts.push(text.slice(at).trim());
  if (ordered.length === 0) parts.push(insert);
  return parts.filter(Boolean).join(' ');
}

function edit(
  text: string,
  kind: PanelKind,
  change: (pick: PanelPick) => Pick<PanelPick, 'include' | 'exclude' | 'all'>
): string | null {
  const parsed = parseQuery(text);
  if (!parsed.ok) return null;
  const pick = panelPicks(parsed.query).get(kind) ?? {
    include: [],
    exclude: [],
    all: false,
    owned: []
  };
  return replaceTerms(text, pick.owned, pickText(kind, change(pick)));
}

/**
 * The next state of one tag: not picked → included → left out → not picked. `lang` names the
 * label to write; a tag already in the search keeps the label it has. Null: the search doesn't
 * parse.
 */
export function togglePanelTag(text: string, term: PanelTerm, lang: TermLang): string | null {
  return edit(text, term.kind, ({ include, exclude, all }) => {
    const on = include.find((v) => v.term === term);
    const off = exclude.some((v) => v.term === term);
    return {
      include: on ? include.filter((v) => v !== on) : off ? include : [...include, { term, lang }],
      exclude: on
        ? [...exclude.filter((v) => v.term !== term), on]
        : exclude.filter((v) => v.term !== term),
      all
    };
  });
}

/** Any of a kind's included tags, or all of them. */
export function setPanelMode(text: string, kind: PanelKind, all: boolean): string | null {
  return edit(text, kind, (p) => ({ ...p, all }));
}

/** The search without the panel's ticks (typed words, other filters and chips stay). */
export function clearPanel(text: string): string | null {
  const parsed = parseQuery(text);
  if (!parsed.ok) return null;
  const owned = [...panelPicks(parsed.query).values()].flatMap((p) => p.owned);
  return replaceTerms(text, owned, '');
}
