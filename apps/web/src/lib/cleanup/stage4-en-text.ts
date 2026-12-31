/**
 * @license BSD-3-Clause
 * Copyright (c) 2026, ッツ Reader Authors
 * All rights reserved.
 */

/**
 * English books part D: the words of an English library's stage-4 card (Preview only): the
 * lookups' bar and time left, each site's line, the changes per field and the check on the
 * labeled books. Pure (tested).
 */
import { etaText, n, pauseTitle, type ProgressBar } from './cleanup-text';

export const EN4_FIELDS = [
  'title',
  'authors',
  'series',
  'isbn',
  'publisher',
  'asin',
  'goodreads'
] as const;
export type En4Field = (typeof EN4_FIELDS)[number];

export const EN4_FIELD_NAMES: Record<En4Field, string> = {
  title: 'Title',
  authors: 'Authors',
  series: 'Series and number',
  isbn: 'ISBN',
  publisher: 'Publisher',
  asin: 'Kindle id (Amazon US)',
  goodreads: 'Goodreads id'
};

export const EN4_SITE_NAMES: Record<string, string> = {
  'amazon-us-search': 'Amazon US Kindle search',
  'amazon-us-dp': 'Amazon US product pages',
  goodreads: 'Goodreads',
  openlibrary: 'Open Library',
  'googlebooks-en': 'Google Books (book pages)',
  jnovel: 'J-Novel Club',
  ranobedb: 'RanobeDB'
};

/** A field a check holds, in words: "Illustrators: held by a check (fewer than 20 …)". */
export function en4PauseLine(p: { field: string; reason: string; detail: string | null }): string {
  const name = (EN4_FIELD_NAMES as Record<string, string>)[p.field] ?? p.field;
  const why = p.reason === 'gate' ? 'held by a check' : pauseTitle(p.reason);
  return `${name.charAt(0).toUpperCase()}${name.slice(1)}: ${why}${p.detail ? ` (${p.detail})` : ''}`;
}

export interface En4Progress {
  phase: 'read' | 'lookups' | 'done';
  books: number;
  read: number;
  waiting: number;
  decided: number;
  errors: number;
  changes: Partial<Record<En4Field, number>>;
  review: Partial<Record<En4Field, number>>;
  startedAt: number;
  finishedAt: number | null;
  error: string | null;
}

export interface En4Site {
  site: string;
  open: number;
  answered: number;
  failed: number;
  waitingUntil: number | null;
  waitingReason: string | null;
  paused: string | null;
  paceSeconds: number;
  expected: number;
}

export interface En4FieldScore {
  n: number;
  applied: number;
  right: number;
  percent: number | null;
}

export interface En4Gate {
  evaluatedAt: number;
  labeled: Record<string, number>;
  sets: Record<string, Partial<Record<En4Field, En4FieldScore>>>;
  fields: Partial<
    Record<En4Field, { ok: boolean; percent: number | null; bar: number; why: string | null }>
  >;
  error: string | null;
}

export interface En4Status {
  english: true;
  progress: En4Progress | null;
  sites: En4Site[];
  secondsLeft: number | null;
  atLeast: boolean;
  mode: string;
  waiting: string | null;
  running: boolean;
  gate: En4Gate | null;
  pauses: { field: string; reason: string; detail: string | null }[];
  fetcherOnline: boolean;
  /** Part E: stage 4 On's proposals, the spot check and what was written (null before). */
  write?: En4Write | null;
}

/** The AI models' check of an English library's lookups (the stage's `progress.en4ai`). */
export interface En4Ai {
  phase?: string;
  items?: number;
  decided?: number;
  cost?: { costUsd?: number } | null;
  wait?: string | null;
  error?: string | null;
}

const EN4_AI_PHASES: Record<string, string> = {
  evidence: 'gathering what the models read',
  models: 'asking both models',
  decide: 'deciding every field',
  gate: 'checking the labeled books',
  done: 'done'
};

/** The AI models' check in one line: where it is, the books decided, what it has cost. */
export function en4AiLine(ai: En4Ai | null | undefined): string | null {
  if (!ai?.phase) return null;
  const parts = [`The AI models’ check: ${EN4_AI_PHASES[ai.phase] ?? ai.phase}`];
  if (ai.items && (ai.phase === 'decide' || ai.phase === 'gate' || ai.phase === 'done'))
    parts.push(`${n(ai.decided ?? 0)} of ${n(ai.items)} books decided`);
  const usd = ai.cost?.costUsd;
  if (typeof usd === 'number' && usd > 0) parts.push(`$${usd.toFixed(2)} spent`);
  return parts.join(' · ');
}

/** Part E: the proposals made from the decided changes and the spot check of their store ids. */
export interface En4Write {
  progress: {
    analysisId: string;
    proposedAt: number;
    books: number;
    auto: Record<string, number>;
    review: Record<string, number>;
    held: {
      elsewhere: number;
      twice: number;
      paused: number;
      undone: number;
      series?: number;
      yours?: number;
    };
  } | null;
  spot: { size: number; right: number; wrong: number; open: number };
  spotPassed: boolean;
  remaining: number;
  written: number;
}

export type En4SpotKind = 'amazon' | 'goodreads' | 'isbn';

export const EN4_SPOT_KIND_NAMES: Record<string, string> = {
  amazon: 'Kindle id (Amazon US)',
  goodreads: 'Goodreads id',
  isbn: 'ISBN'
};

export interface En4SpotItem {
  uuid: string;
  calibreId: number | null;
  kind: En4SpotKind;
  value: string;
  position: number;
  verdict: 'right' | 'wrong' | null;
  title: string | null;
  authors: string[] | null;
  url: string | null;
  from: string | null;
}

const WRITE_FIELD_NAMES: Record<string, string> = {
  title: 'titles',
  authors: 'author lists',
  series: 'series and numbers',
  identifiers: 'store id changes'
};

function sum(r: Record<string, number>): number {
  return Object.values(r).reduce((a, b) => a + b, 0);
}

/**
 * The card's lines about stage 4 On: what would be written (automatic, per field), what waits in
 * Review, the store ids held back and why, and what is written and left.
 */
export function en4WriteLines(w: En4Write | null | undefined): string[] {
  if (!w?.progress) return [];
  const p = w.progress;
  const lines: string[] = [];
  const auto = Object.entries(p.auto).filter(([, v]) => v > 0);
  if (auto.length)
    lines.push(
      `Would write ${n(sum(p.auto))} changes on ${n(p.books)} books: ${auto
        .map(([f, v]) => `${n(v)} ${WRITE_FIELD_NAMES[f] ?? f}`)
        .join(', ')}.`
    );
  else lines.push('Nothing to write: no change is sure.');
  if (sum(p.review) > 0)
    lines.push(`${n(sum(p.review))} changes wait in “Best guesses you can check”.`);
  const h = p.held;
  const held: string[] = [];
  if (h.elsewhere)
    held.push(`${n(h.elsewhere)} another book holds (to “Best guesses you can check”)`);
  if (h.twice) held.push(`${n(h.twice)} found for two books (to “Best guesses you can check”)`);
  if (h.paused) held.push(`${n(h.paused)} of a paused kind (left out)`);
  if (h.undone) held.push(`${n(h.undone)} an Undo took back (left out)`);
  if (held.length) lines.push(`Store ids held back: ${held.join(', ')}.`);
  if (h.series)
    lines.push(
      `${n(h.series)} series ${h.series === 1 ? 'goes' : 'go'} to “Best guesses you can check”: Amazon names or numbers ${h.series === 1 ? 'it' : 'them'} otherwise.`
    );
  if (h.yours)
    lines.push(
      `${n(h.yours)} ${h.yours === 1 ? 'change is' : 'changes are'} left alone: the field is yours.`
    );
  if (w.written > 0 || w.remaining > 0)
    lines.push(`Written: ${n(w.written)}${w.remaining > 0 ? `, ${n(w.remaining)} left` : ''}.`);
  return lines;
}

/** The spot check's line: how many are marked, and what On waits for. */
export function en4SpotLine(w: En4Write | null | undefined): string | null {
  if (!w?.progress || w.spot.size === 0) return null;
  const s = w.spot;
  if (s.wrong > 0)
    return `Your check: ${n(s.wrong)} marked wrong. On stays off until the cause is fixed and the changes are listed again.`;
  if (s.open > 0)
    return `Your check: ${n(s.right)} of ${n(s.size)} store ids marked right. Open each link and mark it; On needs every one right.`;
  return `Your check passed: all ${n(s.size)} store ids right.`;
}

/** "Can it be trusted?" in one sentence: your check of the store ids, then the labeled books. */
export function en4TrustLine(
  w: En4Write | null | undefined,
  heldBack: string[] | null,
  checked = true
): { ok: boolean; text: string } | null {
  const parts: string[] = [];
  let ok = true;
  if (w?.progress && w.spot.size > 0) {
    const s = w.spot;
    ok = w.spotPassed;
    parts.push(
      s.wrong > 0
        ? `Your check: ${n(s.wrong)} of ${n(s.size)} store ids marked wrong. On stays closed until the cause is fixed and the changes are listed again.`
        : s.open > 0
          ? `Your check: ${n(s.right)} of ${n(s.size)} store ids marked right so far. On opens when every one is marked right.`
          : `Your check: all ${n(s.size)} store ids marked right.`
    );
  }
  if (heldBack && (checked || heldBack.length)) {
    if (heldBack.length) ok = false;
    parts.push(
      heldBack.length
        ? checked
          ? `Held back on the labeled books: ${heldBack.join(', ')}. Every other field passes.`
          : `Held back: ${heldBack.join(', ')}. Too few books were ever measured to trust it, so it is listed and never written.`
        : 'On the labeled books every field is at or above its bar.'
    );
  }
  return parts.length ? { ok, text: parts.join(' ') } : null;
}

/** Whether a stage-4 status is an English library's. */
export function isEn4Status(s: unknown): s is En4Status {
  return !!s && typeof s === 'object' && (s as { english?: unknown }).english === true;
}

/** The lookups' bar: books decided of the library's books, with the time left. */
export function en4Bar(s: En4Status): ProgressBar | null {
  const p = s.progress;
  if (!p || p.phase === 'done' || p.books === 0) return null;
  const eta =
    s.secondsLeft === null
      ? null
      : `${s.atLeast ? 'at least ' : ''}${etaText(s.secondsLeft * 1000)}`;
  return {
    label:
      p.phase === 'read'
        ? `Reading the books (${n(p.books)})`
        : `Looking up books: ${n(p.decided + p.errors)} of ${n(p.books)} decided`,
    fraction: p.books > 0 ? Math.min(1, (p.decided + p.errors) / p.books) : 0,
    eta
  };
}

/**
 * A site's line: answered, left, and why it waits (a refusal waits with the back-off). `bare`
 * leaves the store's name and "paused (…)" out, for a row that has both beside the line.
 */
export function en4SiteLine(s: En4Site, now = Date.now(), bare = false): string {
  const name = EN4_SITE_NAMES[s.site] ?? s.site;
  const parts = [bare ? `${n(s.answered)} answered` : `${name}: ${n(s.answered)} answered`];
  if (s.open > 0) parts.push(`${n(s.open)} ${bare ? 'to ask' : 'waiting'}`);
  if (s.failed > 0) parts.push(`${n(s.failed)} given up`);
  if (s.paused) {
    if (!bare) parts.push(`paused (${s.paused})`);
  } else if (s.waitingUntil && s.waitingUntil > now)
    parts.push(
      `refused: waiting ${Math.max(1, Math.round((s.waitingUntil - now) / 60_000))} min${s.waitingReason ? ` (${s.waitingReason})` : ''}`
    );
  return parts.join(' · ');
}

/** The changes per field against Calibre, for the table (review shown apart). */
export function en4ChangeRows(
  p: En4Progress | null
): { field: En4Field; name: string; changes: number; review: number }[] {
  if (!p) return [];
  return EN4_FIELDS.map((f) => ({
    field: f,
    name: EN4_FIELD_NAMES[f],
    changes: p.changes[f] ?? 0,
    review: p.review[f] ?? 0
  })).filter((r) => r.changes > 0);
}

/** The check on the labeled books, per field: right when applied, the bar and the verdict. */
export function en4GateRows(g: En4Gate | null): {
  field: En4Field;
  name: string;
  percent: string;
  applied: string;
  bar: number;
  ok: boolean;
  why: string | null;
}[] {
  if (!g) return [];
  const all = g.sets['fresh+labels'] ?? {};
  return EN4_FIELDS.map((f) => {
    const s = all[f];
    const v = g.fields[f];
    return {
      field: f,
      name: EN4_FIELD_NAMES[f],
      percent: s?.percent === null || s?.percent === undefined ? '—' : `${s.percent} %`,
      applied: s ? `${n(s.right)} of ${n(s.applied)}` : '—',
      bar: v?.bar ?? 95,
      ok: v?.ok ?? false,
      why: v?.why ?? null
    };
  });
}
