/**
 * @license BSD-3-Clause
 * Copyright (c) 2026, ッツ Reader Authors
 * All rights reserved.
 */

import { writable } from 'svelte/store';
import { lookOf } from '$lib/reader-language/book-look';
import { listedLanguages } from '$lib/reader-language/language-looks';

/**
 * Settings › Reader › Languages shows one language at a time: the one picked, and whether
 * "Add a language" is open. Here, not in the component, so "Search settings" can turn to a
 * language that has the setting looked for.
 */
export const pickedLanguage$ = writable('ja');
export const addingLanguage$ = writable(false);

const VERTICAL_ONLY = ['font-kerning', 'font-vpal', 'text-orientation'];
const HORIZONTAL_ONLY = ['page-columns'];

/** Whether a language's settings include a row (its id in the settings catalog). */
export function hasLanguageRow(language: string, vertical: boolean, row: string): boolean {
  if (VERTICAL_ONLY.includes(row)) return vertical;
  if (HORIZONTAL_ONLY.includes(row)) return !vertical;
  if (row === 'hide-furigana' || row === 'furigana-style') return language === 'ja';
  return true;
}

/** Turns the section to where a row is shown: the picked language if it has it, else another. */
export function showLanguageRow(row: string, picked: string) {
  if (row === 'add-language') {
    addingLanguage$.set(true);
    return;
  }
  const own = listedLanguages().filter((l) => !l.same);
  const has = ({ id }: { id: string }) =>
    hasLanguageRow(id, lookOf(id).settings.writingMode.getValue() === 'vertical-rl', row);
  const current = own.find(({ id }) => id === picked);
  const target = current && has(current) ? current : own.find(has);
  if (target) pickedLanguage$.set(target.id);
}
