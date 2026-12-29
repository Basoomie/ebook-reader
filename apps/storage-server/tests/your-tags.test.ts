/**
 * "Tags you can pick" for every library (2026-12-28): two names per tag, the user's tags in a
 * question of their own, and nothing in the code that names a tag of the user's.
 */
import { describe, expect, it } from 'vitest';
import {
  DEFAULT_TAG_LIST,
  changeTagList,
  effectiveVocab,
  siteMaps,
  siteNamesOf,
  tagListView,
  tagsFor,
  userTags,
  validTagList,
  type TagListSetting,
} from '../src/cleanup/stage5/tag-list';
import { addsPausedTerm, stage5LabelKinds } from '../src/cleanup/stage5/hold';
import {
  canonicalTags,
  liveChange,
  liveTags,
  namesInCalibre,
  tagNamesOf,
} from '../src/cleanup/stage5/tag-names';
import { STAGE5_SPEC } from '../src/cleanup/stage5/prompt';
import { catalogTerms } from '../src/cleanup/stage5/catalogs/rules';
import { RANOBEDB_MAP } from '../src/cleanup/stage5/vocab';
import { STAGE5_EN_SPEC } from '../src/cleanup/stage5/en/prompt';
import {
  addedOnly,
  askedAnew,
  pairWithAnew,
  removedTermIds,
  withYourNames,
  withYourTags,
  withoutAsked,
  withoutPaused,
  yourTagsFromRanobedb,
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
      { id: 'ヤンデレ', group: 'tag', ja: 'ヤンデレ', en: null, hint: null, ranobedb: [] },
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
      {
        id: 'ヤンデレ',
        group: 'tag',
        ja: 'ヤンデレ',
        en: 'Yandere',
        hint: 'obsessive love',
        ranobedb: ['yandere'],
      },
      {
        id: 'Slow burn',
        group: 'tag',
        ja: null,
        en: 'Slow burn',
        hint: null,
        ranobedb: ['slow burn'],
      },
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
      {
        id: 'ヤンデレ',
        group: 'genre',
        ja: '病んデレ',
        en: 'Yandere',
        hint: null,
        ranobedb: ['yandere'],
      },
    ]);
    // Stored and read back the same.
    expect(validTagList(JSON.parse(JSON.stringify(l)))).toEqual(l);
    // Books may still have the old name: it is no other tag's until they are renamed.
    expect(() => add(l, { add: 'ヤンデレ' })).toThrow(/earlier name/);
    expect(() => changeTagList(l, [], { group: 'tag', edit: 'ヤンデレ', ja: '', en: '' })).toThrow(
      /needs a name/,
    );
    expect(() => changeTagList(l, [], { group: 'tag', edit: 'nothing', en: 'X' })).toThrow(
      /No such tag/,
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
      sites: {
        ranobedb: ['yandere'],
        aniTag: ['Yandere'],
        mangaupdates: ['Yandere'],
        kakuyomu: ['ヤンデレ'],
      },
      sitesSet: false,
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

describe('a tag you added, stated by RanobeDB', () => {
  const list = add(add(DEFAULT_TAG_LIST, { add: 'ツンデレ', en: 'Tsundere' }), { add: '溺愛' });
  it('is the book’s when the series has a tag of its English name', () => {
    const got = yourTagsFromRanobedb(list, 'ja', [{ name: 'Tsundere' }, { name: 'Comedy' }]);
    expect([...got]).toEqual(['ツンデレ']);
  });
  it('never for a tag without an English name, a book of the other language or no tags', () => {
    expect(yourTagsFromRanobedb(list, 'ja', [{ name: '溺愛' }]).size).toBe(0);
    expect(yourTagsFromRanobedb(list, 'ja', null).size).toBe(0);
    const en = add(DEFAULT_TAG_LIST, { add: '', en: 'Tsundere' });
    expect(yourTagsFromRanobedb(en, 'ja', [{ name: 'tsundere' }]).size).toBe(0);
  });
  it('by the names set for it, kept through a rename and a save', () => {
    const set = validTagList({
      removed: [],
      added: [{ group: 'tag', label: '逆ハーレム', en: 'Reverse harem' }],
      sites: { 逆ハーレム: { ranobedb: ['Otome Harem'] } },
    });
    expect(yourTagsFromRanobedb(set, 'ja', [{ name: 'reverse harem' }]).size).toBe(0);
    expect([...yourTagsFromRanobedb(set, 'ja', [{ name: 'otome harem' }])]).toEqual(['逆ハーレム']);
    const renamed = changeTagList(set, [], {
      group: 'tag',
      edit: '逆ハーレム',
      en: 'Reverse Harem',
    });
    expect(renamed.tagList.sites).toEqual({ 逆ハーレム: { ranobedb: ['otome harem'] } });
    const auto = changeTagList(renamed.tagList, [], {
      group: 'tag',
      edit: '逆ハーレム',
      sites: null,
    });
    expect(auto.tagList.sites).toBeUndefined();
    expect(siteNamesOf(auto.tagList, '逆ハーレム')).toEqual({
      names: {
        ranobedb: ['reverse harem'],
        aniTag: ['Reverse Harem'],
        mangaupdates: ['Reverse Harem'],
        kakuyomu: ['逆ハーレム'],
      },
      set: false,
    });
  });
});

describe('the names catalog sites use for a starting tag', () => {
  it('are the starting list’s own tables while nothing is changed', () => {
    expect(siteMaps(DEFAULT_TAG_LIST)).toBe(siteMaps({ removed: ['ハーレム'], added: [] }));
    expect(siteMaps(DEFAULT_TAG_LIST).ranobedb).toBe(RANOBEDB_MAP);
    expect(siteNamesOf(DEFAULT_TAG_LIST, 'harem')).toEqual({
      names: {
        ranobedb: ['harem'],
        mal: ['Harem', 'Reverse Harem'],
        aniTag: ['Female Harem', 'Male Harem'],
      },
      set: false,
    });
  });
  it('change only for the tag edited: Reverse Harem taken off ハーレム', () => {
    const l = changeTagList(DEFAULT_TAG_LIST, [], {
      group: 'tag',
      edit: 'harem',
      sites: { ranobedb: ['Harem'], mal: ['Harem'], aniTag: ['Female Harem', 'Male Harem'] },
    }).tagList;
    const m = siteMaps(l);
    expect(m.mal['Reverse Harem']).toBeUndefined();
    expect(m.mal.Harem).toEqual(['harem']);
    expect(m.ranobedb.harem).toEqual(['harem']);
    const { harem: _h, ...restNew } = m.mal;
    const {
      Harem: _a,
      'Reverse Harem': _b,
      ...restOld
    } = siteMaps(DEFAULT_TAG_LIST).mal as Record<string, readonly string[]>;
    expect(m.aniGenre).toEqual(siteMaps(DEFAULT_TAG_LIST).aniGenre);
    expect(Object.keys(restNew).filter((k) => k !== 'Harem')).toEqual(Object.keys(restOld));
    expect(validTagList(JSON.parse(JSON.stringify(l)))).toEqual(l);
    const stated = catalogTerms(
      {
        categories: [],
        description: null,
        wikiGenre: null,
        mal: { genres: [], themes: ['Reverse Harem'] },
        ani: { genres: [], tags: [{ name: 'Male Harem', rank: 80 }] },
      },
      m,
    );
    expect(stated.has('harem')).toBe(false);
  });
  it('a site left out keeps the tag’s own names, an empty one has none: shown as they are read', () => {
    const l = changeTagList(DEFAULT_TAG_LIST, [], {
      group: 'tag',
      edit: 'harem',
      sites: { mal: [] },
    }).tagList;
    expect(siteNamesOf(l, 'harem').names).toEqual({
      ranobedb: ['harem'],
      aniTag: ['Female Harem', 'Male Harem'],
    });
    expect(siteMaps(l).ranobedb.harem).toEqual(['harem']);
    expect(siteMaps(l).aniTag['Male Harem']).toEqual(['harem']);
    expect(siteMaps(l).mal.Harem).toBeUndefined();
  });
  it('a format tag has none', () => {
    const manga = tagListView(DEFAULT_TAG_LIST, []).groups.find((g) => g.id === 'format')!.tags;
    expect(() =>
      changeTagList(DEFAULT_TAG_LIST, [], {
        group: 'format',
        edit: manga.find((t) => t.label === 'マンガ')!.id,
        sites: { ranobedb: ['manga'] },
      }),
    ).toThrow(/decided format/);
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

describe('a starting tag whose meaning the user changed', () => {
  const edit = (hint: string, l = DEFAULT_TAG_LIST, id = 'harem') =>
    changeTagList(l, [], { group: 'tag', edit: id, hint }).tagList;
  const changed = edit('one lead, three or more love interests');
  const answers = (a: string[] | null, b: string[] | null) =>
    ({
      answerOf: (_s: unknown, role: string) => {
        const x = role === YOUR_ROLES[0] ? a : b;
        return x ? { state: 'answered', answer: { tags: x } } : null;
      },
    }) as never;

  it('is asked in the question of the user’s tags, and only it', () => {
    expect(yourTagsSpec(DEFAULT_TAG_LIST, 'ja')).toBeNull();
    const spec = yourTagsSpec(changed, 'ja')!;
    expect(spec.asked.map((t) => [t.id, t.name, t.hint])).toEqual([
      ['harem', 'ハーレム', 'one lead, three or more love interests'],
    ]);
    expect(yourTagsSpec(changed, 'en')!.asked[0].name).toBe('Harem');
    const shown = tagListView(changed, []).groups.find((g) => g.id === 'tag')!.tags;
    expect(shown.find((t) => t.id === 'harem')).toMatchObject({
      builtIn: true,
      hint: 'one lead, three or more love interests',
    });
  });
  it('its old answer is not used once the book was asked anew, every other tag stays', () => {
    const spec = yourTagsSpec(changed, 'ja');
    const old = { genres: ['fantasy'], subjects: [], tags: ['harem', 'magic'] };
    const anew = askedAnew(answers([], ['harem']), spec, YOUR_ROLES, 'k');
    expect(withoutAsked(old, anew)).toEqual({ ...old, tags: ['magic'] });
    expect(yourTagsOf(answers([], ['harem']), spec, YOUR_ROLES, 'k').size).toBe(0);
    // Not asked anew (a book from before the change): the old answer stands, untouched.
    expect(withoutAsked(old, askedAnew(answers(['harem'], null), spec, YOUR_ROLES, 'k'))).toBe(old);
  });
  it('on a manga waits with the pair’s other tags; the user’s own tags don’t', () => {
    const given = new Set(['harem', 'marriage', 'ヤンデレ']);
    expect([...addedOnly(given)]).toEqual(['ヤンデレ']);
    expect([...pairWithAnew(new Set(['magic']), given)]).toEqual(['magic', 'harem']);
  });
  it('its own line again is no change; a tag no model is asked about has none', () => {
    expect(edit('', changed).meanings).toBeUndefined();
    expect(validTagList(JSON.parse(JSON.stringify(changed)))).toEqual(changed);
    expect(() =>
      changeTagList(DEFAULT_TAG_LIST, [], { group: 'adaptation', edit: 'anime', hint: 'x' }),
    ).toThrow(/not asked/);
    const off = changeTagList(changed, [], { group: 'tag', remove: 'ハーレム' }).tagList;
    expect(yourTagsSpec(off, 'ja')).toBeNull();
  });
});

describe('a starting tag the user renamed or moved', () => {
  const edit = (change: object, l = DEFAULT_TAG_LIST, id = 'harem') =>
    changeTagList(l, [], { group: 'tag', edit: id, ...change }).tagList;
  const renamed = edit({ ja: 'ハーレムもの' });

  it('shows the new name; the rules still see the one they know', () => {
    const t = tagListView(renamed, [])
      .groups.flatMap((g) => g.tags)
      .find((x) => x.id === 'harem');
    expect(t).toMatchObject({ label: 'ハーレムもの', former: { ja: ['ハーレム'] } });
    const n = tagNamesOf(renamed);
    expect(canonicalTags(['学園', 'ハーレムもの', 'ハーレム'], n)).toEqual(['学園', 'ハーレム']);
    expect(liveTags(['ハーレム', '学園'], n)).toEqual(['ハーレムもの', '学園']);
    expect(namesInCalibre('ハーレム', n)).toEqual(['ハーレムもの', 'ハーレム']);
    expect(validTagList(JSON.parse(JSON.stringify(renamed)))).toEqual(renamed);
  });
  it('is written under the new name, never beside the old one', () => {
    const n = tagNamesOf(renamed);
    const add = { add: ['ハーレム'], remove: [] as string[] };
    expect(liveChange(add, ['学園'], n).add).toEqual(['ハーレムもの']);
    expect(liveChange(add, ['ハーレム'], n).add).toEqual([]);
    expect(
      liveChange({ add: [], remove: ['ハーレム'] }, ['ハーレムもの', '学園'], n).remove,
    ).toEqual(['ハーレムもの']);
  });
  it('nothing renamed: the very same list and change', () => {
    const n = tagNamesOf(DEFAULT_TAG_LIST);
    const tags = ['ハーレム', 'x'];
    const change = { add: ['ハーレム'], remove: ['x'] };
    expect(canonicalTags(tags, n)).toBe(tags);
    expect(liveChange(change, tags, n)).toBe(change);
  });
  it('its earlier name is no other tag’s; its own name back is no change', () => {
    expect(() => changeTagList(renamed, [], { group: 'tag', add: 'ハーレム' })).toThrow(/already/);
    expect(edit({ ja: 'ハーレム' }, renamed).names).toBeUndefined();
    expect(() => edit({ ja: '学園' })).toThrow(/already/);
    expect(() => edit({ ja: '' })).toThrow();
  });
  it('is taken off and put back by the name shown', () => {
    const off = changeTagList(renamed, [], { group: 'tag', remove: 'ハーレムもの' }).tagList;
    expect(off.removed).toEqual(['ハーレム']);
    expect(changeTagList(off, [], { group: 'tag', add: 'ハーレムもの' }).tagList).toEqual(renamed);
  });
  it('moved: listed in the other group, decided as before', () => {
    const l = edit({ group: 'genre' });
    const genre = tagListView(l, []).groups.find((g) => g.id === 'genre')!;
    expect(genre.tags.at(-1)).toMatchObject({ id: 'harem', moved: true });
    expect(effectiveVocab(l).byId.get('harem')!.kind).toBe('tag');
    expect(edit({ group: 'tag' }, l).groups).toBeUndefined();
    expect(() => edit({ group: 'format' })).toThrow(/Formats/);
  });
});
