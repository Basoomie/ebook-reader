import { readFileSync } from 'fs';
import path from 'path';
import { describe, expect, it } from 'vitest';
import { ANI_GENRES, ANI_TAGS, MAL_IDS } from '../src/cleanup/stage5/catalogs/rules';
import { STARTING_TAGS } from '../src/cleanup/stage5/starting-tags';
import {
  ADAPTATIONS,
  FORMAT_TAGS,
  GENRES,
  RANOBEDB_MAP,
  SUBJECTS,
  TAGS,
} from '../src/cleanup/stage5/vocab';

/** The tables as the code held them on 2026-12-28, before they became the list's entries. */
const frozen = JSON.parse(
  readFileSync(path.join(__dirname, 'fixtures', 'stage5-vocab-frozen.json'), 'utf8'),
);
const sets = (m: Record<string, readonly string[]>) =>
  Object.fromEntries(Object.entries(m).map(([k, v]) => [k, [...v].sort()]));

describe('the starting list gives the tables the code held', () => {
  it('names, meanings and order (the models’ question is built from them)', () => {
    expect(JSON.stringify(GENRES)).toBe(JSON.stringify(frozen.GENRES));
    expect(JSON.stringify(SUBJECTS)).toBe(JSON.stringify(frozen.SUBJECTS));
    expect(JSON.stringify(TAGS)).toBe(JSON.stringify(frozen.TAGS));
    expect(JSON.stringify(ADAPTATIONS)).toBe(JSON.stringify(frozen.ADAPTATIONS));
    expect(JSON.stringify(FORMAT_TAGS)).toBe(JSON.stringify(frozen.FORMAT_TAGS));
  });
  it('every site’s names', () => {
    expect(sets(RANOBEDB_MAP)).toEqual(sets(frozen.RANOBEDB_MAP));
    expect(MAL_IDS).toEqual(frozen.MAL_IDS);
    expect(ANI_GENRES).toEqual(frozen.ANI_GENRES);
    expect(ANI_TAGS).toEqual(frozen.ANI_TAGS);
  });
  it('one entry per id and per name', () => {
    for (const k of ['id', 'ja', 'en'] as const)
      expect(new Set(STARTING_TAGS.map((e) => e[k])).size).toBe(STARTING_TAGS.length);
  });
});
