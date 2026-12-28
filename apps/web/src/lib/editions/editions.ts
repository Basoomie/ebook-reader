/**
 * @license BSD-3-Clause
 * Copyright (c) 2026, ッツ Reader Authors
 * All rights reserved.
 */

/**
 * Editions in other languages and manga adaptations (2026-12-08, docs/design/ln-original-links.md):
 * the small switch "日本語 | English | Manga" on the book page. Pure: the server's answer in,
 * the switch's parts and their links out.
 */

export interface EditionBook {
  id: string;
  title: string;
  libraryId: string;
  lang: string;
}

export interface EditionSeries {
  name: string;
  libraryId: string;
}

export interface EditionsAnswer {
  /** This book's own kind: its library's language, or 'manga'; null while editions are off. */
  kind: string | null;
  books: EditionBook[];
  manga: EditionSeries[];
  novels: (EditionSeries & { lang: string })[];
  missing: { lang: string; title: string }[];
}

/** One part of the switch: the current edition (no target) or another one. */
export interface EditionPart {
  key: string;
  label: string;
  current: boolean;
  /** Where it goes: one link, or a choice when several copies or series answer. */
  targets: { label: string; href: string }[];
}

const ORDER = ['ja', 'en', 'manga'];

export function editionLabel(key: string): string {
  if (key === 'ja') return '日本語';
  if (key === 'en') return 'English';
  if (key === 'manga') return 'Manga';
  return key.toUpperCase();
}

function langKey(lang: string): string {
  const l = lang.toLowerCase();
  if (l === 'jpn' || l.startsWith('ja')) return 'ja';
  if (l === 'eng' || l.startsWith('en')) return 'en';
  return l;
}

export interface EditionLinks {
  book(id: string): string;
  /** A series page, in that series' own library when the device shows another one. */
  series(name: string, libraryId: string): string;
}

/**
 * The switch's parts in the order 日本語, English, Manga (others after), only the editions
 * present in the libraries; none when this book has no other edition.
 */
export function editionParts(answer: EditionsAnswer | null, links: EditionLinks): EditionPart[] {
  if (!answer?.kind) return [];
  const own = answer.kind === 'manga' ? 'manga' : langKey(answer.kind);
  const parts = new Map<string, EditionPart['targets']>();
  const add = (key: string, label: string, href: string) => {
    if (key === own) return;
    const list = parts.get(key) ?? [];
    if (!list.some((t) => t.href === href)) list.push({ label, href });
    parts.set(key, list);
  };
  for (const b of answer.books) add(langKey(b.lang), b.title, links.book(b.id));
  for (const s of answer.manga) add('manga', s.name, links.series(s.name, s.libraryId));
  for (const s of answer.novels) add(langKey(s.lang), s.name, links.series(s.name, s.libraryId));
  if (!parts.size) return [];
  const keys = [own, ...parts.keys()].sort((a, b) => rank(a) - rank(b) || a.localeCompare(b));
  return keys.map((key) => ({
    key,
    label: editionLabel(key),
    current: key === own,
    targets: parts.get(key) ?? []
  }));
}

function rank(key: string): number {
  const i = ORDER.indexOf(key);
  return i < 0 ? ORDER.length : i;
}

/** Editions RanobeDB knows that no library holds, for the optional line. */
export function missingEditions(
  answer: EditionsAnswer | null,
  parts: EditionPart[]
): { label: string; title: string }[] {
  if (!answer?.kind) return [];
  const shown = new Set(parts.map((p) => p.key));
  const own = answer.kind === 'manga' ? 'manga' : langKey(answer.kind);
  const out: { label: string; title: string }[] = [];
  for (const m of answer.missing) {
    const key = langKey(m.lang);
    if (key === own || shown.has(key) || out.some((o) => o.label === editionLabel(key))) continue;
    out.push({ label: editionLabel(key), title: m.title });
  }
  return out;
}
