/**
 * @license BSD-3-Clause
 * Copyright (c) 2026, ッツ Reader Authors
 * All rights reserved.
 */

import 'fake-indexeddb/auto';
// Load the store first, like the app does (store.ts and database.service.ts import each other).
import '$lib/data/store';
import { afterEach, describe, expect, it } from 'vitest';
import { localStorage } from '$lib/data/window/local-storage';
import { applyGlobalSettingValue } from '$lib/sync/settings-apply';
import { settingScope } from '$lib/sync/settings-registry';
import {
  becomeSettingsSource,
  onPulledSettings,
  publishAllSettings
} from '$lib/sync/settings-source';
import { openSyncDb, type LocalRecord } from '$lib/sync/sync-db';
import { SyncEngine } from '$lib/sync/sync-engine';
import {
  audiobookHideFor$,
  hideAudiobook,
  hideForListsSomething,
  matchesHideFor,
  normalizeHideFor,
  type HideBook
} from './audiobook-hide';

const MANGA_LIB = 'lib-manga';
const JA_LIB = 'lib-ja';
const SETTING = { libraries: [MANGA_LIB], tags: ['マンガ', '画像のみ'] };

const book = (partial: Partial<HideBook> = {}): HideBook => ({
  libraryId: JA_LIB,
  tags: ['ライトノベル'],
  source: 'calibre',
  ...partial
});
const notLinked = { linked: false, audioOnDevice: false };

afterEach(() => audiobookHideFor$.next({}));

describe('matching a book against the setting', () => {
  it('matches a listed library', () => {
    expect(matchesHideFor(book({ libraryId: MANGA_LIB, tags: [] }), SETTING)).toBe(true);
  });

  it('matches a listed tag in any library', () => {
    expect(matchesHideFor(book({ tags: ['小説', '画像のみ'] }), SETTING)).toBe(true);
    expect(matchesHideFor(book({ tags: ['マンガ'] }), { tags: ['マンガ'] })).toBe(true);
  });

  it('matches when both the library and a tag are listed', () => {
    expect(matchesHideFor(book({ libraryId: MANGA_LIB, tags: ['マンガ'] }), SETTING)).toBe(true);
  });

  it('matches nothing when neither is listed', () => {
    expect(matchesHideFor(book(), SETTING)).toBe(false);
    // Tags match whole and exactly (no part of a tag, no other script).
    expect(matchesHideFor(book({ tags: ['マンガ家'] }), SETTING)).toBe(false);
    expect(matchesHideFor(book({ tags: ['まんが'] }), SETTING)).toBe(false);
  });

  it('matches nothing while the setting is empty or never set (the default)', () => {
    const manga = book({ libraryId: MANGA_LIB, tags: ['マンガ'] });
    for (const empty of [{}, { libraries: [], tags: [] }, null, undefined, 'x', 3]) {
      expect(matchesHideFor(manga, empty)).toBe(false);
      expect(hideForListsSomething(empty)).toBe(false);
    }
    expect(audiobookHideFor$.getValue()).toEqual({});
    expect(matchesHideFor(manga, audiobookHideFor$.getValue())).toBe(false);
  });

  it('never matches an upload, whatever library it was put in or tags it has', () => {
    expect(matchesHideFor(book({ source: 'upload', libraryId: MANGA_LIB }), SETTING)).toBe(false);
    expect(matchesHideFor(book({ source: 'upload', tags: ['マンガ'] }), SETTING)).toBe(false);
    expect(matchesHideFor(null, SETTING)).toBe(false);
  });

  it('reads only clean lists from what is stored', () => {
    expect(
      normalizeHideFor({ libraries: [' lib-manga ', 'lib-manga', 7, ''], tags: 'マンガ', x: 1 })
    ).toEqual({ libraries: ['lib-manga'], tags: [] });
    expect(hideForListsSomething({ tags: ['マンガ'] })).toBe(true);
  });
});

describe('hiding the audiobook UI', () => {
  const manga = book({ libraryId: MANGA_LIB, tags: ['マンガ'] });

  it('hides a matching book without a linked audiobook ("No audiobook" too)', () => {
    expect(hideAudiobook(manga, SETTING, notLinked)).toBe(true);
  });

  it('shows a matching book with a linked audiobook', () => {
    expect(hideAudiobook(manga, SETTING, { linked: true, audioOnDevice: false })).toBe(false);
  });

  it('shows a matching book whose audio is stored on this device', () => {
    expect(hideAudiobook(manga, SETTING, { linked: false, audioOnDevice: true })).toBe(false);
  });

  it('shows a matching book whose link could not be read (unknown never hides)', () => {
    expect(hideAudiobook(manga, SETTING, { linked: null, audioOnDevice: false })).toBe(false);
  });

  it('shows books that do not match, uploads, and everything while the setting is empty', () => {
    expect(hideAudiobook(book(), SETTING, notLinked)).toBe(false);
    expect(hideAudiobook({ ...manga, source: 'upload' }, SETTING, notLinked)).toBe(false);
    expect(hideAudiobook(manga, {}, notLinked)).toBe(false);
  });
});

describe('the setting on every device', () => {
  const DESKTOP = '22222222-2222-4222-8222-222222222222';
  const PHONE = '11111111-1111-4111-8111-111111111111';
  let run = 0;

  async function device(deviceId: string) {
    run += 1;
    const name = `audiobook-hide-${run}`;
    const e = await SyncEngine.open({ openDb: () => openSyncDb(name), newId: () => deviceId });
    /** Puts other devices' records into this device's mirror, as a pull does. */
    const pull = async (records: LocalRecord[]) => {
      const db = await openSyncDb(name);
      for (const r of records) await db.put('records', r);
      db.close();
      return records;
    };
    return { e, pull };
  }

  it('is a global (synced) setting', () => {
    expect(settingScope('audiobookHideFor')).toBe('global');
  });

  it('set on one device, it hides the same books on another, and changes flow both ways', async () => {
    // The desktop is the settings source; it fills in the setting through the real subject.
    const desktop = await device(DESKTOP);
    await becomeSettingsSource(desktop.e, localStorage, [], () => {});
    audiobookHideFor$.next(SETTING);
    const desktopDeps = {
      apply: () => {},
      readStored: (key: string) => localStorage.getItem(key) ?? null
    };
    await publishAllSettings(desktop.e, localStorage, desktopDeps);
    const record = await desktop.e.get('setting', 'global:audiobookHideFor');
    expect(JSON.parse((record?.data as { value: string }).value)).toEqual(SETTING);

    // The phone pulls the marker and the setting, and adopts it.
    const phone = await device(PHONE);
    const phoneValues: Record<string, string> = {};
    const phoneDeps = {
      apply: (key: string, raw: string | null) => {
        if (raw !== null) phoneValues[key] = raw;
      },
      readStored: (key: string) => phoneValues[key] ?? null
    };
    const marker = await desktop.e.get('migration', 'settings-source');
    await phone.pull([marker!, record!]);
    await onPulledSettings(phone.e, [marker!, record!], phoneDeps);
    expect(phoneValues.audiobookHideFor).toBeDefined();

    // Applied to the phone's real subject, the same books are hidden.
    audiobookHideFor$.next({});
    applyGlobalSettingValue('audiobookHideFor', phoneValues.audiobookHideFor);
    expect(normalizeHideFor(audiobookHideFor$.getValue())).toEqual(SETTING);
    const manga = book({ libraryId: MANGA_LIB });
    expect(hideAudiobook(manga, audiobookHideFor$.getValue(), notLinked)).toBe(true);
    expect(hideAudiobook(book(), audiobookHideFor$.getValue(), notLinked)).toBe(false);

    // The phone empties it; the desktop takes the empty value and hides nothing.
    phoneValues.audiobookHideFor = JSON.stringify({ libraries: [], tags: [] });
    await publishAllSettings(
      phone.e,
      { getItem: (k: string) => phoneValues[k] ?? null },
      phoneDeps
    );
    const fromPhone = await phone.e.get('setting', 'global:audiobookHideFor');
    expect(fromPhone?.deviceId).toBe(PHONE);
    const applied: [string, string | null][] = [];
    await desktop.pull([fromPhone!]);
    const keys = await onPulledSettings(desktop.e, [fromPhone!], {
      apply: (key, raw) => {
        applied.push([key, raw]);
        applyGlobalSettingValue(key, raw);
      },
      readStored: desktopDeps.readStored
    });
    expect(keys).toEqual(['audiobookHideFor']);
    expect(hideForListsSomething(audiobookHideFor$.getValue())).toBe(false);
    expect(hideAudiobook(manga, audiobookHideFor$.getValue(), notLinked)).toBe(false);
  });
});
