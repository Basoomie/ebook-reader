/**
 * @license BSD-3-Clause
 * Copyright (c) 2026, ッツ Reader Authors
 * All rights reserved.
 */

import { describe, expect, it } from 'vitest';
import { fewerStagesWhy, stagesOf, type StagesWhyLibrary } from './run-steps';

const jp: StagesWhyLibrary = {
  name: 'japanese-library',
  language: 'ja',
  primary: true,
  rules: { stages: [1, 2, 3, 4, 5], passes: true }
};
const manga: StagesWhyLibrary = { ...jp, name: 'manga-library', primary: false };
const en: StagesWhyLibrary = {
  name: 'english-library',
  language: 'en',
  primary: false,
  rules: { stages: [1, 2, 3, 4, 5], passes: false }
};

describe('why a library has fewer stages than the first one', () => {
  it('says how many, where there are more, and why each missing stage is not needed', () => {
    expect(fewerStagesWhy(en, [jp, manga, en])).toBe(
      'Four stages here, six in the Japanese libraries: English books are looked up in other stores (Amazon US, Goodreads, Open Library, Google Books), which need no “Check store links” stage, and nothing moves out of this library.'
    );
  });

  it('names the one library that has more by its own name', () => {
    expect(fewerStagesWhy(en, [jp, en])).toMatch(/^Four stages here, six in japanese-library: /);
  });

  it('says nothing for the first library or one with as many stages', () => {
    expect(fewerStagesWhy(jp, [jp, manga, en])).toBe('');
    expect(fewerStagesWhy(manga, [jp, manga, en])).toBe('');
    expect(fewerStagesWhy(en, [en])).toBe('');
  });
});

describe('the stage “Move to its library”', () => {
  const shape = { stages: [1, 2, 3, 4, 5], passes: true, converts: false, langMove: true };
  const move = (primary: boolean) =>
    stagesOf({ ...shape, primary }).find((g) => g.n === 'Move to its library');

  it('moves manga and English books out of the first library', () => {
    expect(move(true)?.d).toBe('Manga and English books go to their own library.');
    expect(move(true)?.steps).toEqual(['mv', 'lm']);
  });

  it('says in the manga library why there is no step that moves manga', () => {
    expect(move(false)?.d).toBe(
      'English books go to their own library. (Manga is already home here, so there is no “move manga” step.)'
    );
    expect(move(false)?.steps).toEqual(['lm']);
  });
});
