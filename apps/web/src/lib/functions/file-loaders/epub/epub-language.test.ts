/**
 * @license BSD-3-Clause
 * Copyright (c) 2026, ッツ Reader Authors
 * All rights reserved.
 */

import { expect, it } from 'vitest';
import { epubLanguage } from './epub-language';

it('reads the first usable tag, also one with attributes', () => {
  expect(epubLanguage('ja')).toBe('ja');
  expect(epubLanguage(' en-us ')).toBe('en-US');
  expect(epubLanguage({ '#text': 'en', '@_id': 'x' })).toBe('en');
  expect(epubLanguage(['en_US', { '@_id': 'x' }, 'en-GB'])).toBe('en-GB');
  for (const none of [undefined, '', {}, [], 'not a tag']) expect(epubLanguage(none)).toBe('');
});
