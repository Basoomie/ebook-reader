/**
 * @license BSD-3-Clause
 * Copyright (c) 2026, ッツ Reader Authors
 * All rights reserved.
 */

import { describe, expect, it } from 'vitest';
import { catalogSection, catalogSetting } from '$lib/settings/settings-catalog';
import { GLOBAL_SETTING_SUBJECTS } from '$lib/sync/settings-apply';
import { SETTINGS_REGISTRY } from '$lib/sync/settings-registry';
import { GLOBAL_SETUP } from './global-settings';

/** A value that starts "off or empty". */
function emptyish(v: unknown): boolean {
  if (v === null || v === undefined || v === false || v === '') return true;
  if (Array.isArray(v)) return v.length === 0;
  if (v instanceof Set || v instanceof Map) return v.size === 0;
  if (typeof v === 'object') return Object.keys(v as object).length === 0;
  return false;
}

const valueOf = (key: string): unknown =>
  (GLOBAL_SETTING_SUBJECTS[key] as unknown as { getValue(): unknown }).getValue();

describe('Settings › Setup: shared settings that start off or empty', () => {
  it('lists every one, and nothing else', () => {
    const globals = Object.entries(SETTINGS_REGISTRY)
      .filter(([, s]) => s.scope === 'global')
      .map(([k]) => k);
    // Every shared setting can be read here (the list of subjects is the sync's own).
    expect(globals.filter((k) => !GLOBAL_SETTING_SUBJECTS[k])).toEqual([]);
    const startsEmpty = globals.filter((k) => emptyish(valueOf(k))).sort();
    expect(GLOBAL_SETUP.map((e) => e.key).sort()).toEqual(startsEmpty);
  });

  it('says how each starts and why, and links to where it is set', () => {
    for (const e of GLOBAL_SETUP) {
      expect(e.label.trim(), e.key).not.toBe('');
      expect(e.startsAs.trim(), e.key).not.toBe('');
      expect(e.why.trim(), e.key).not.toBe('');
      if (!e.href) continue;
      const url = new URL(e.href, 'http://reader.test');
      const hash = url.hash.slice(1);
      const tab = (url.searchParams.get('tab') ?? 'reader').toLowerCase();
      const section = hash.startsWith('setting-')
        ? catalogSection(catalogSetting(hash.slice('setting-'.length))?.section ?? '')
        : catalogSection(hash.slice(2));
      expect(section, `${e.key}: ${e.href}`).toBeDefined();
      expect(section!.tab.toLowerCase(), e.key).toBe(tab);
    }
  });
});
