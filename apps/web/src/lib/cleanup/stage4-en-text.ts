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
import { etaText, n, type ProgressBar } from './cleanup-text';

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

/** A site's line: answered, left, and why it waits (a refusal waits with the back-off). */
export function en4SiteLine(s: En4Site, now = Date.now()): string {
  const name = EN4_SITE_NAMES[s.site] ?? s.site;
  const parts = [`${name}: ${n(s.answered)} answered`];
  if (s.open > 0) parts.push(`${n(s.open)} waiting`);
  if (s.failed > 0) parts.push(`${n(s.failed)} given up`);
  if (s.paused) parts.push(`paused (${s.paused})`);
  else if (s.waitingUntil && s.waitingUntil > now)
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
