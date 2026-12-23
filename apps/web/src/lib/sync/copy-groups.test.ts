/**
 * @license BSD-3-Clause
 * Copyright (c) 2026, ッツ Reader Authors
 * All rights reserved.
 */

import 'fake-indexeddb/auto';
import { fontSize$, languageLooks$, lineHeight$ } from '$lib/data/store';
import { describe, expect, it } from 'vitest';
import { applyDeviceSettings, readsTheSame } from './apply-device-settings';
import { copyGroups, copyQuestion, groupKeys, namesOf, planCopy } from './copy-groups';
import { keysWithScope } from './settings-registry';

const fonts = ['Source Serif', 'Klee One', 'Noto Serif JP', 'Noto Sans JP'];
const PC = {
  fontFamilyGroupOne: 'Klee One',
  fontSize: '27',
  lineHeight: '1.9',
  firstDimensionMargin: '420',
  theme: 'dark-theme',
  viewMode: null,
  einkMode: '1',
  languageLooks: '{"en":{"own":{"fontSize":24,"lineHeight":1.7}},"de":{"same":"en"}}'
};
const looks = { en: { own: { fontSize: 15, textIndentation: 3 } }, fr: { own: { fontSize: 9 } } };
const target = { fonts, looks };
const planned = (plan: { apply: Record<string, string | null | undefined> }) =>
  JSON.parse(plan.apply.languageLooks ?? 'null');

describe('copying settings by group', () => {
  it('has every per-device setting in exactly one group', () => {
    const grouped = [
      ...groupKeys('language:ja'),
      ...groupKeys('pages'),
      ...groupKeys('other'),
      'languageLooks'
    ];
    expect([...grouped].sort()).toEqual([...keysWithScope('device')].sort());
  });

  it('copies one language and touches nothing else', () => {
    const plan = planCopy(PC, ['language:en'], [], target);
    expect(Object.keys(plan.apply)).toEqual(['languageLooks']);
    // Its size stays this device's; what the other never changed is the starting value again.
    expect(planned(plan)).toEqual({
      en: { own: { lineHeight: 1.7, fontSize: 15 } },
      fr: { own: { fontSize: 9 } }
    });
    expect(planned(planCopy(PC, ['language:en'], ['en'], target)).en).toEqual({
      own: { fontSize: 24, lineHeight: 1.7 }
    });
    expect(planned(planCopy(PC, ['language:de'], [], target)).de.same).toBe('en');
  });

  it('copies Japanese with or without what fits the other screen', () => {
    expect(planCopy(PC, ['language:ja'], [], target).apply).toEqual({
      fontFamilyGroupOne: 'Klee One',
      lineHeight: '1.9'
    });
    expect(planCopy(PC, ['language:ja'], ['ja'], target).apply).toMatchObject({
      fontSize: '27',
      firstDimensionMargin: '420'
    });
  });

  it('copies the theme, or all other settings, without any language', () => {
    expect(planCopy(PC, ['pages'], [], target).apply).toEqual({
      theme: 'dark-theme',
      viewMode: null
    });
    expect(planCopy(PC, ['other'], [], target).apply).toEqual({ einkMode: '1' });
  });

  it('keeps this device’s font where the other’s is missing, and names it', () => {
    const theirs = {
      fontFamilyGroupOne: 'Gone A',
      languageLooks: '{"en":{"own":{"fontFamilyGroupOne":"Gone B"}}}'
    };
    const mine = { en: { own: { fontFamilyGroupOne: 'Klee One' } } };
    const plan = planCopy(theirs, ['language:ja', 'language:en'], [], { fonts, looks: mine });
    expect(plan.missingFonts).toEqual(['Gone A', 'Gone B']);
    expect(plan.apply).not.toHaveProperty('fontFamilyGroupOne');
    expect(planned(plan).en.own.fontFamilyGroupOne).toBe('Klee One');
  });

  it('leaves out a margin that would leave the page blank here', () => {
    const page = { width: 390, height: 844 };
    const theirs = {
      ...PC,
      languageLooks: '{"en":{"own":{"fontSize":24,"firstDimensionMargin":300}}}'
    };
    const mine = { en: { own: { firstDimensionMargin: 12 } } };
    const plan = planCopy(theirs, ['language:ja'], ['ja'], { ...target, page });
    expect(plan.apply).not.toHaveProperty('firstDimensionMargin');
    expect([plan.apply.fontSize, plan.tooWide]).toEqual(['27', 420]);
    const en = planCopy(theirs, ['language:en'], ['en'], { fonts, looks: mine, page });
    expect(planned(en).en.own).toEqual({ fontSize: 24, firstDimensionMargin: 12 });
    const wider = { width: 1707, height: 960 };
    expect(
      planCopy(theirs, ['language:ja'], ['ja'], { ...target, page: wider }).tooWide
    ).toBeUndefined();
  });

  it('offers what the other device has, and says what is the same here', () => {
    applyDeviceSettings({ ...PC, theme: 'light-theme', languageLooks: null });
    const here = { fonts, looks: languageLooks$.getValue(), same: readsTheSame };
    const state = (values: Record<string, string | null>, everything = true) =>
      copyGroups(values, here, everything).map((g) => [g.id, g.differs, g.screenDiffers]);
    expect(state(PC)).toEqual([
      ['language:ja', false, false],
      ['language:en', true, true],
      ['language:de', true, false],
      ['pages', true, false],
      ['other', false, false]
    ]);
    expect(state({ ...PC, fontSize: '20' }, false)[0]).toEqual(['language:ja', false, true]);
    // The same value, stored here and never set there.
    applyDeviceSettings({ fontSize: '20' });
    expect(state({ ...PC, fontSize: null }, false)[0]).toEqual(['language:ja', false, false]);
    // Not used since languages came: only Japanese.
    const { languageLooks: _none, ...old } = PC;
    expect(state(old, false).map(([id]) => id)).toEqual(['language:ja', 'pages']);
    expect(copyGroups({ languageLooks: 'broken' }, here, true)).toEqual([]);
  });

  it('writes to the running reader only what was ticked', () => {
    applyDeviceSettings({ fontSize: '17', lineHeight: '1.5', languageLooks: null });
    applyDeviceSettings(planCopy(PC, ['language:en'], ['en'], { fonts, looks: {} }).apply);
    expect([fontSize$.getValue(), lineHeight$.getValue()]).toEqual([17, 1.5]);
    expect(languageLooks$.getValue()).toEqual({ en: { own: { fontSize: 24, lineHeight: 1.7 } } });
  });

  it('names what is copied and what stays', () => {
    const group = (id: string, label: string) =>
      ({
        id,
        label,
        language: id.split(':')[1] ?? '',
        differs: true,
        screenDiffers: true,
        missingFonts: []
      }) as never;
    const groups = [group('language:en', 'English'), group('pages', 'Theme')];
    expect(namesOf(groups)).toBe('English and the theme');
    const { title, message } = copyQuestion('Desktop', namesOf(groups), groups, []);
    expect(title).toBe('Copy English and the theme from Desktop?');
    expect(message[0]).toContain('stay as they are here');
    expect(copyQuestion('Desktop', 'English', groups, ['en']).message[0]).toContain(
      'with their size'
    );
  });
});
