/**
 * @license BSD-3-Clause
 * Copyright (c) 2026, ッツ Reader Authors
 * All rights reserved.
 */

/**
 * Renaming a tag on the books that carry its earlier name: which page the tag's dialog shows, and
 * its words (the drawing the user approved 2026-12-29).
 */
import type { TagGroupId, TagPair, TagRename } from './types';

export type RenamePage = 'edit' | 'saved' | 'list' | 'run' | 'done';

export const isRunning = (r: TagRename | null): boolean =>
  !!r?.job && ['running', 'stopping', 'undoing'].includes(r.job.state);

/** The page a tag opens on. A rename to a name the tag no longer has is history. */
export function openingPage(r: TagRename | null, names: (string | null | undefined)[]): RenamePage {
  if (!r) return 'edit';
  if (isRunning(r)) return 'run';
  if (r.job && r.job.renamed > 0 && r.job.pairs.every((p) => names.includes(p.to))) return 'done';
  return r.books > 0 ? 'saved' : 'edit';
}

const KINDS: Record<TagGroupId, string> = {
  format: 'Format tag',
  genre: 'Genre',
  subject: 'Nonfiction subject',
  tag: 'Story tag',
  adaptation: 'Adaptation',
  yours: 'Your tag'
};
export const kindText = (group: TagGroupId): string => KINDS[group];

export const booksText = (n: number): string =>
  `${n.toLocaleString('en-US')} ${n === 1 ? 'book' : 'books'}`;

export const oldNames = (pairs: TagPair[], joiner = ' or '): string =>
  [...new Set(pairs.map((p) => p.from))].join(joiner);

export const pairsText = (pairs: TagPair[]): string =>
  pairs.map((p) => `${p.from} → ${p.to}`).join(' · ');

const have = (n: number): string => (n === 1 ? 'has' : 'have');

export const stillText = (r: TagRename): string =>
  `${booksText(r.books)} in Calibre still ${have(r.books)} ${oldNames(r.pairs)}.`;

export function doneText(r: TagRename): string {
  const job = r.job!;
  if (r.books === 0) return `Renamed on ${booksText(job.renamed)}.`;
  const rest = `${r.books.toLocaleString('en-US')} still ${have(r.books)} ${oldNames(r.pairs)}.`;
  return job.state === 'stopped'
    ? `Stopped. Renamed on ${booksText(job.renamed)}, ${rest}`
    : `Renamed on ${booksText(job.renamed)}. ${rest}`;
}

export const undoneText = (r: TagRename): string =>
  `Undone: the ${booksText(r.job!.undone)} ${have(r.job!.undone)} ${oldNames(r.job!.pairs)} again.`;
