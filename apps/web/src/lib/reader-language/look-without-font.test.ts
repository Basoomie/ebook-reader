/**
 * @license BSD-3-Clause
 * Copyright (c) 2026, ッツ Reader Authors
 * All rights reserved.
 */

import { expect, it } from 'vitest';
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
