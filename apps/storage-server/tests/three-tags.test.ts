/**
 * ヤンデレ, ツンデレ and 逆ハーレム for new books (2026-12-28, the user's "add ヤンデレ, ツンデレ, and
 * 逆ハーレム so that future runs apply them automatically"): the English question, its answers and
 * the planner's hold. The manga side is in stage5-manga-sources and arrivals-manga-genres.
 */
import Database from 'better-sqlite3';
import { afterAll, describe, expect, it } from 'vitest';
import { migrateCleanup } from '../src/cleanup/cleanup-db';
import { setRuleCodeResolver } from '../src/cleanup/lang/scope';
import { enOwnTerms } from '../src/cleanup/stage5/en/decide';
import { enLabel } from '../src/cleanup/stage5/en/labels';
import { STAGE5_EN_SPEC, stage5EnSpecFor } from '../src/cleanup/stage5/en/prompt';
import { stage5Holds } from '../src/cleanup/stage5/hold';
import { STAGE5_SPEC } from '../src/cleanup/stage5/prompt';
import type { TagListSetting } from '../src/cleanup/stage5/tag-list';

const three: TagListSetting = {
  removed: [],
  added: ['ヤンデレ', 'ツンデレ', '逆ハーレム', 'クーデレ'].map((label) => ({
    group: 'tag',
    label,
  })),
} as unknown as TagListSetting;
const ALL = new Set(['ヤンデレ', 'ツンデレ', '逆ハーレム']);
const none = { removed: [], added: [] } as unknown as TagListSetting;
const raw = { genres: ['romance'], subjects: [], tags: ['ヤンデレ', 'クーデレ', 'nonsense'] };

describe("a new English book's question", () => {
  it("is the library's own until one of the three is on the list; no other list tag is asked", () => {
    expect(stage5EnSpecFor(none, ALL)).toBe(STAGE5_EN_SPEC);
    // Held: no English book is asked about them until they are measured on English books.
    expect(stage5EnSpecFor(three)).toBe(STAGE5_EN_SPEC);
    const spec = stage5EnSpecFor(three, ALL);
    expect(spec.promptVersion).toMatch(/^calibre5en-v1-list-[0-9a-f]{10}$/);
    expect(spec.system).toContain('ヤンデレ: Yandere');
    expect(spec.system).toContain('逆ハーレム: Reverse harem');
    expect(spec.system).not.toContain('クーデレ');
    expect(STAGE5_EN_SPEC.system).not.toContain('Yandere');
  });

  it('keeps the three in its answers, also when collected under the library question', () => {
    const spec = stage5EnSpecFor(three, ALL);
    const own = spec.parseAnswer(raw, {} as never) as { tags: string[] };
    expect(own.tags).toEqual(['ヤンデレ']);
    const late = STAGE5_EN_SPEC.parseVersion?.(spec.promptVersion, raw) as { tags: string[] };
    expect(late.tags).toEqual(['ヤンデレ']);
    expect(STAGE5_EN_SPEC.parseVersion?.(STAGE5_EN_SPEC.promptVersion, raw)).toBeUndefined();
    // The library's own answers never carry one.
    expect((STAGE5_EN_SPEC.parseAnswer(raw, {} as never) as { tags: string[] }).tags).toEqual([]);
  });

  it('the Japanese question keeps every list tag of an answer asked with a list', () => {
    const late = STAGE5_SPEC.parseVersion?.('calibre5-v1-list-93466025f7', {
      genres: ['romance'],
      subjects: [],
      tags: ['ヤンデレ', 'harem'],
    }) as { tags: string[] };
    expect(late.tags).toContain('ヤンデレ');
    expect(STAGE5_SPEC.parseVersion?.('calibre5-v1', {})).toBeUndefined();
  });

  it('gives a tag only when both models do, with its English label', () => {
    const a = { genres: ['romance'], subjects: [], tags: ['ヤンデレ', 'ツンデレ'] } as never;
    const b = { genres: ['romance'], subjects: [], tags: ['ヤンデレ'] } as never;
    const { ids } = enOwnTerms(a, b, 'novel', '');
    expect(ids).toContain('ヤンデレ');
    expect(ids).not.toContain('ツンデレ');
    expect(enLabel('ヤンデレ')).toBe('Yandere');
    expect(enLabel('クーデレ')).toBeNull();
  });
});

describe("the planner's hold in an English library whose story tags are paused", () => {
  afterAll(() => setRuleCodeResolver(null));
  it('lets a change through that adds only the three, and holds one with a story tag beside', () => {
    const db = new Database(':memory:');
    migrateCleanup(db);
    setRuleCodeResolver((id) => (id === 'en-lib' ? 'en' : 'ja'));
    const paused = [{ field: 'tags', reason: 'gate' as const, detail: null, pausedAt: 0 }];
    const en = stage5Holds(db, 'en-lib', paused, three);
    const ch = (add: string[]) => JSON.stringify({ add, remove: [], imported: [] });
    expect(en('u', ch(['Yandere', 'Reverse harem']))).toBe(false);
    expect(en('u', ch(['Yandere', 'Harem']))).toBe(true);
    expect(en('u', ch(['Harem']))).toBe(true);
    // A Japanese library is as before: a paused set holds the list's tags too.
    const ja = stage5Holds(db, 'ja-lib', paused, three);
    expect(ja('u', ch(['ヤンデレ']))).toBe(true);
  });
});
