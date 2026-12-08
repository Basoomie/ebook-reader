/**
 * @license BSD-3-Clause
 * Copyright (c) 2026, ッツ Reader Authors
 * All rights reserved.
 */

import { describe, expect, it } from 'vitest';
import { termNameParts } from './tag-terms';

describe('termNameParts', () => {
  it('splits a term named by both labels, either order', () => {
    expect(termNameParts('ファンタジー · Fantasy')).toEqual(['ファンタジー', 'Fantasy']);
    expect(termNameParts('Fantasy · ファンタジー')).toEqual(['Fantasy', 'ファンタジー']);
  });
  it('leaves one label, a plain tag and labels of two terms alone', () => {
    expect(termNameParts('Fantasy')).toBeNull();
    expect(termNameParts('Business')).toBeNull();
    expect(termNameParts('ファンタジー · Isekai')).toBeNull();
    expect(termNameParts('PeepoHappyBooks')).toBeNull();
    expect(termNameParts(null)).toBeNull();
  });
});
