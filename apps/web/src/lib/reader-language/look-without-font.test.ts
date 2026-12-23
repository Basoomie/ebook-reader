/**
 * @license BSD-3-Clause
 * Copyright (c) 2026, ッツ Reader Authors
 * All rights reserved.
 */

import { expect, it } from 'vitest';
import { planSettingsCopy } from '$lib/sync/copy-device-settings';
import { looksWithoutFonts } from './look-without-font';

it('takes a deleted font out of the languages that use it', () => {
  const looks = {
    en: { own: { fontFamilyGroupOne: 'Gone', fontSize: 22 } },
    de: { same: 'en' }
  };
  expect(looksWithoutFonts(looks, (f) => f === 'Gone')).toEqual({
    en: { own: { fontSize: 22 } },
    de: { same: 'en' }
  });
  expect(looksWithoutFonts(looks, () => false)).toBeNull();
});

it('keeps this device’s font where a copied one isn’t here', () => {
  const plan = planSettingsCopy(
    { languageLooks: '{"en":{"own":{"fontFamilyGroupOne":"Theirs","fontSize":22}}}' },
    ['Mine'],
    { en: { own: { fontFamilyGroupOne: 'Mine', fontSize: 18 } } }
  );
  expect(JSON.parse(plan.apply.languageLooks ?? '')).toEqual({
    en: { own: { fontFamilyGroupOne: 'Mine', fontSize: 22 } }
  });
  expect(plan.missingFonts).toEqual(['Theirs']);
});
