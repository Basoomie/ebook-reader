/**
 * @license BSD-3-Clause
 * Copyright (c) 2026, ッツ Reader Authors
 * All rights reserved.
 */

import { readdirSync, readFileSync } from 'node:fs';
import { get } from 'svelte/store';
import { beforeEach, describe, expect, it } from 'vitest';
import { SETTINGS_CATALOG } from '$lib/settings/settings-catalog';
import { addingLanguage$, pickedLanguage$, showLanguageRow } from './language-section';

const dir = 'src/lib/components/settings/';
const markup = readdirSync(dir)
  .filter((f) => f.endsWith('.svelte'))
  .map((f) => readFileSync(dir + f, 'utf8'))
  .join('\n');

/** The opening tags of a row, wherever the Settings page draws it. */
const rows = (id: string) => markup.match(new RegExp(`<SettingRow\\s+id="${id}"[^]*?>`, 'g')) ?? [];

describe('Settings › Reader › Languages', () => {
  it('has every setting once, each with an explanation (the user, 2026-12-23)', () => {
    const settings = SETTINGS_CATALOG.filter((s) => s.section === 'reader-languages');
    expect(settings.length).toBeGreaterThan(20);
    for (const { id, description } of settings) {
      const found = rows(id);
      expect(found.length, id).toBe(1);
      expect(!!description || /description=/.test(found.join()), id).toBe(true);
    }
  });
});

describe('showLanguageRow: Search settings turns to a language that has the setting', () => {
  beforeEach(() => {
    pickedLanguage$.set('ja');
    addingLanguage$.set(false);
  });

  it('stays on the picked language when it has it', () => {
    showLanguageRow('font-size', 'en');
    expect(get(pickedLanguage$)).toBe('en');
  });

  it('goes to another when it does not', () => {
    showLanguageRow('hide-furigana', 'en');
    expect(get(pickedLanguage$)).toBe('ja');
    showLanguageRow('page-columns', 'ja');
    expect(get(pickedLanguage$)).toBe('en');
    showLanguageRow('text-orientation', 'en');
    expect(get(pickedLanguage$)).toBe('ja');
  });

  it('opens "Add a language"', () => {
    showLanguageRow('add-language', 'ja');
    expect(get(addingLanguage$)).toBe(true);
  });
});
