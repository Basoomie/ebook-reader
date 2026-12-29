/**
 * "Tags you can pick" for every library (2026-12-28): two names per tag, the user's tags in a
 * question of their own, and nothing in the code that names a tag of the user's.
 */
import { describe, expect, it } from 'vitest';
import {
  DEFAULT_TAG_LIST,
  changeTagList,
  effectiveVocab,
  tagListView,
  tagsFor,
  userTags,
  validTagList,
  type TagListSetting,
} from '../src/cleanup/stage5/tag-list';
import { addsPausedTerm, stage5LabelKinds } from '../src/cleanup/stage5/hold';
import { STAGE5_SPEC } from '../src/cleanup/stage5/prompt';
import { STAGE5_EN_SPEC } from '../src/cleanup/stage5/en/prompt';
import {
  removedTermIds,
  withYourNames,
  withYourTags,
  withoutPaused,
  yourTagsOf,
  yourTagsSpec,
  YOUR_ROLES,
} from '../src/cleanup/stage5/your-tags';

const add = (
  list: TagListSetting,
  c: { add: string; en?: string; hint?: string; group?: 'tag' | 'genre' },
) => changeTagList(list, [], { group: c.group ?? 'tag', ...c }).tagList;

describe('the list: two names per tag', () => {
  it('a tag stored before has its one name as the Japanese one and its id', () => {
    const old = validTagList({ removed: [], added: [{ group: 'tag', label: 'ヤンデレ' }] });
    expect(userTags(old)).toEqual([
      { id: 'ヤンデレ', group: 'tag', ja: 'ヤンデレ', en: null, hint: null },
    ]);
    expect(tagsFor(old, 'en')).toEqual([]);
    expect(tagsFor(old, 'ja').map((t) => t.name)).toEqual(['ヤンデレ']);
    // The edit form's list is as it was.
    expect(effectiveVocab(old).byId.get('ヤンデレ')).toMatchObject({ ja: 'ヤンデレ', kind: 'tag' });
  });

  it('adds a tag with either name or both, and what it means', () => {
    let l = add(DEFAULT_TAG_LIST, { add: 'ヤンデレ', en: 'Yandere', hint: ' obsessive  love ' });
    l = add(l, { add: '', en: 'Slow burn' });
    expect(userTags(l)).toEqual([
      { id: 'ヤンデレ', group: 'tag', ja: 'ヤンデレ', en: 'Yandere', hint: 'obsessive love' },
      { id: 'Slow burn', group: 'tag', ja: null, en: 'Slow burn', hint: null },
    ]);
    expect(tagsFor(l, 'ja').map((t) => t.name)).toEqual(['ヤンデレ']);
    expect(tagsFor(l, 'en').map((t) => t.name)).toEqual(['Yandere', 'Slow burn']);
    expect(() => add(l, { add: '', en: '' })).toThrow(/1 to 100/);
  });

  it('renames either name, moves the group, and the id stays', () => {
    let l = add(DEFAULT_TAG_LIST, { add: 'ヤンデレ' });
    l = changeTagList(l, [], { group: 'tag', edit: 'ヤンデレ', en: 'Yandere' }).tagList;
    l = changeTagList(l, [], { group: 'genre', edit: 'ヤンデレ', ja: '病んデレ' }).tagList;
    expect(userTags(l)).toEqual([
      { id: 'ヤンデレ', group: 'genre', ja: '病んデレ', en: 'Yandere', hint: null },
    ]);
    // Stored and read back the same.
    expect(validTagList(JSON.parse(JSON.stringify(l)))).toEqual(l);
    // A new tag of the old name gets an id of its own.
    l = add(l, { add: 'ヤンデレ' });
    expect(userTags(l).map((t) => t.id)).toEqual(['ヤンデレ', 'ヤンデレ#2']);
    expect(() => changeTagList(l, [], { group: 'tag', edit: 'ヤンデレ', ja: '', en: '' })).toThrow(
      /needs a name/,
    );
    expect(() => changeTagList(l, [], { group: 'tag', edit: 'fantasy', en: 'X' })).toThrow(
      /Only a tag you added/,
    );
  });

  it('refuses a name another tag has in either language', () => {
    const l = add(DEFAULT_TAG_LIST, { add: 'ヤンデレ', en: 'Yandere' });
    expect(() => add(l, { add: 'yandere' })).toThrow(/already in Tags/);
    expect(() => add(l, { add: 'クーデレ', en: 'ヤンデレ' })).toThrow(/already in Tags/);
    // A name of the stage's own terms, Japanese or English.
    expect(() => add(l, { add: 'School' })).toThrow(/already in/);
    expect(() => add(l, { add: 'クーデレ', en: 'school' })).toThrow(/already in/);
    expect(() => changeTagList(l, ['mine'], { group: 'tag', add: 'Mine' })).toThrow(/Your tags/);
  });

  it('shows both names in Settings; a taken-off tag comes back by its name', () => {
    let l = add(DEFAULT_TAG_LIST, { add: 'ヤンデレ', en: 'Yandere', hint: 'x' });
    const tags = tagListView(l, []).groups.find((g) => g.id === 'tag')!.tags;
    expect(tags.find((t) => t.label === 'ヤンデレ')).toEqual({
      label: 'ヤンデレ',
      builtIn: false,
      id: 'ヤンデレ',
      ja: 'ヤンデレ',
      en: 'Yandere',
      hint: 'x',
    });
    const genres = tagListView(l, []).groups.find((g) => g.id === 'genre')!.tags;
    expect(genres.find((t) => t.id === 'school')).toMatchObject({ builtIn: true, en: 'School' });
    l = changeTagList(l, [], { group: 'tag', remove: 'ヤンデレ' }).tagList;
    expect(userTags(l)).toEqual([]);
    l = changeTagList(l, [], { group: 'genre', remove: '学園' }).tagList;
    expect([...removedTermIds(l)]).toEqual(['school']);
    l = changeTagList(l, [], { group: 'genre', add: '学園' }).tagList;
    expect(l).toEqual(DEFAULT_TAG_LIST);
  });
});

describe("the user's tags in a question of their own", () => {
  const list = add(add(DEFAULT_TAG_LIST, { add: 'ヤンデレ', en: 'Yandere', hint: 'obsessive' }), {
    add: '',
    en: 'Slow burn',
  });

  it('asks only the tags with a name in the language, under that name', () => {
    expect(yourTagsSpec(DEFAULT_TAG_LIST, 'ja')).toBeNull();
    const ja = yourTagsSpec(list, 'ja')!;
    const en = yourTagsSpec(list, 'en')!;
    expect(ja.stage).toBe('calibre5tags');
    expect(en.stage).toBe('calibre5entags');
    expect(ja.system).toContain('  ヤンデレ: a story tag. obsessive');
    expect(ja.system).not.toContain('Slow burn');
    expect(en.system).toContain('  Yandere: a story tag. obsessive');
    expect(en.system).toContain('  Slow burn: a story tag');
    expect(en.system).not.toContain('ヤンデレ');
    // The stage's own models, and never the stage's own question.
    expect(ja.tasks).toBe(STAGE5_SPEC.tasks);
    expect(en.tasks).toBe(STAGE5_EN_SPEC.tasks);
    expect(ja.promptVersion).not.toBe(en.promptVersion);
    // One tag alone (looking for it in existing books) is its own question.
    expect(yourTagsSpec(list, 'en', new Set(['Slow burn']))!.asked.map((t) => t.id)).toEqual([
      'Slow burn',
    ]);
  });

  it('a new meaning or name is a new question; another language’s name is not', () => {
    const v = (l: TagListSetting) => yourTagsSpec(l, 'ja')!.promptVersion;
    const edit = (c: object) =>
      changeTagList(list, [], { group: 'tag', edit: 'ヤンデレ', ...c }).tagList;
    expect(v(edit({ hint: 'other' }))).not.toBe(v(list));
    expect(v(edit({ ja: '病んデレ' }))).not.toBe(v(list));
    expect(v(edit({ en: 'Yan' }))).toBe(v(list));
  });

  it('reads an answer by name or id; a tag is the book’s only when both models give it', () => {
    const spec = yourTagsSpec(list, 'en')!;
    expect(spec.parseAnswer({ tags: ['yandere', 'Slow burn: a story tag', 'Other'] })).toEqual({
      tags: ['Slow burn', 'ヤンデレ'],
    });
    expect(spec.parseAnswer({ genres: [] })).toBeNull();
    const runner = (a: unknown, b: unknown) =>
      ({
        answerOf: (_: unknown, role: string) =>
          (role === YOUR_ROLES[0] ? a : b) as ReturnType<
            Parameters<typeof yourTagsOf>[0]['answerOf']
          >,
      }) as Parameters<typeof yourTagsOf>[0];
    const said = (tags: string[]) => ({ model: 'm', state: 'answered', answer: { tags } });
    const of = (a: unknown, b: unknown) => [...yourTagsOf(runner(a, b), spec, YOUR_ROLES, 'k')];
    expect(of(said(['ヤンデレ', 'Slow burn']), said(['ヤンデレ']))).toEqual(['ヤンデレ']);
    expect(of(said(['ヤンデレ']), null)).toEqual([]);
    expect(of(said(['ヤンデレ']), { model: 'm', state: 'failed', answer: null })).toEqual([]);
    expect(of(said(['gone']), said(['gone']))).toEqual([]);
    expect([...yourTagsOf(runner(said(['x']), said(['x'])), null, YOUR_ROLES, 'k')]).toEqual([]);
  });

  it('adds to a book’s own terms and takes nothing away', () => {
    const own = { terms: { fantasy: ['models'] }, asked: true, oneModel: 0 };
    expect(withYourTags(own, new Set())).toBe(own);
    expect(withYourTags(own, new Set(['ヤンデレ'])).terms).toEqual({
      fantasy: ['models'],
      ヤンデレ: ['list'],
    });
  });
});

describe('an English new book', () => {
  it('gets the names it lacks, never one the user took off', () => {
    const ch = { add: ['Fantasy'], remove: [], imported: [] };
    expect(withYourNames(ch, [], [], [])).toBe(ch);
    expect(withYourNames(ch, ['Yandere', 'Slow burn'], ['yandere'], []).add).toEqual([
      'Fantasy',
      'Slow burn',
    ]);
    expect(withYourNames(ch, ['Yandere'], [], ['Yandere'])).toBe(ch);
  });

  it('while story tags are paused: everything else, and then it only adds', () => {
    const list = add(DEFAULT_TAG_LIST, { add: 'ヤンデレ', en: 'Yandere' });
    const kinds = stage5LabelKinds(list);
    kinds.set('fantasy', 'genre');
    kinds.set('harem', 'tag');
    kinds.set('yandere', 'tag');
    const mine = new Set(['yandere', 'ヤンデレ']);
    // The planner's hold with English story tags paused, the user's tags left out of it.
    const held = (sets: string[]) => (json: string) =>
      addsPausedTerm(
        (JSON.parse(json) as { add: string[] }).add.filter((l) => !mine.has(l.toLowerCase())),
        new Set(sets),
        kinds,
      );
    const ch = { add: ['Fantasy', 'Harem', 'Yandere'], remove: ['fic'], imported: ['fic'] };
    expect(withoutPaused(ch, held([]))).toBe(ch);
    expect(withoutPaused(ch, held(['tags']))).toEqual({
      add: ['Fantasy', 'Yandere'],
      remove: [],
      imported: [],
    });
    expect(withoutPaused(ch, held(['tags', 'genres'])).add).toEqual(['Yandere']);
    // The user's tag alone is never held by the stage's own pauses.
    const only = { add: ['Yandere'], remove: [], imported: [] };
    expect(withoutPaused(only, held(['tags', 'genres']))).toBe(only);
  });
});
