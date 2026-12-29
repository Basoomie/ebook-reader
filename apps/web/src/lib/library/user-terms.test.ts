/**
 * @license BSD-3-Clause
 * Copyright (c) 2026, ッツ Reader Authors
 * All rights reserved.
 */

import { afterEach, describe, expect, it } from 'vitest';
import { FacetIndex, facetCounts, newBits, setBit } from './facets';
import { PANEL_TERMS, panelLabel, panelPicks, togglePanelTag } from './query/filter-panel';
import { parseQuery } from './query/parse';
import { sortTags, startedAs } from './tag-kinds';
import {
  TAG_TERMS,
  bookHasTag,
  bookTags,
  labelGuard,
  setUserTerms,
  termById,
  termNameParts,
  termOfGroupName,
  termOfLabel,
  termsVersion,
  type UserTermInput
} from './tag-terms';
import {
  USER_TERMS_KEY,
  applyStoredUserTerms,
  applyTagList,
  refreshUserTerms,
  userTermsOfList
} from './user-terms';

/** Made-up tags, as a user could add them in Settings (nothing in the code names them). */
const TWO: UserTermInput = { id: 'zz-two', group: 'tag', ja: '双子', en: 'Twins' };
const GENRE: UserTermInput = { id: 'aa-genre', group: 'genre', ja: '音楽', en: 'Music' };
const SUBJECT: UserTermInput = { id: 'mm-subj', group: 'subject', ja: '旅行記', en: 'Travel' };
const ONE: UserTermInput = { id: 'one', group: 'genre', ja: '群像劇', en: null };

const BUILT_IN = TAG_TERMS.map((t) => ({ ...t }));
const snapshot = () => ({
  terms: TAG_TERMS.map((t) => ({ ...t })),
  panel: PANEL_TERMS.map((t) => t.id),
  fantasy: termOfLabel('Fantasy'),
  sorted: sortTags(['友情', 'お気に入り', 'アニメ化', 'ライトノベル', '恋愛', '双子', 'Twins'])
});
const before = snapshot();

afterEach(() => {
  setUserTerms([]);
});

function memoryStorage(initial: Record<string, string> = {}) {
  const data = new Map(Object.entries(initial));
  return {
    data,
    getItem: (k: string) => data.get(k) ?? null,
    setItem: (k: string, v: string) => void data.set(k, v)
  };
}

describe('the tags you added, as terms', () => {
  it('changes nothing with an empty list', () => {
    expect(setUserTerms([])).toBe(false);
    expect(termsVersion()).toBe(0);
    expect(snapshot()).toEqual(before);
    // Unknown to the code: both names are plain tags, ordered among the rest.
    expect(termOfLabel('双子')).toBeUndefined();
    expect(before.sorted.others).toEqual([
      '恋愛',
      '友情',
      'アニメ化',
      'お気に入り',
      '双子',
      'Twins'
    ]);
  });

  it('pairs the two names of a tag, after the vocabulary, by id', () => {
    expect(setUserTerms([TWO, GENRE, ONE])).toBe(true);
    // The vocabulary's terms keep their places and are the same objects' values.
    expect(TAG_TERMS.slice(0, BUILT_IN.length)).toEqual(BUILT_IN);
    expect(TAG_TERMS.slice(BUILT_IN.length)).toEqual([
      { id: 'user:aa-genre', kind: 'genre', ja: '音楽', en: 'Music' },
      { id: 'user:zz-two', kind: 'story', ja: '双子', en: 'Twins' }
    ]);
    const term = termById('user:zz-two');
    expect(termOfLabel('双子')).toEqual({ term, lang: 'ja' });
    expect(termOfLabel('Twins')).toEqual({ term, lang: 'en' });
    expect(termOfGroupName('双子 · Twins')).toBe(term);
    expect(termNameParts('Twins · 双子')).toEqual(['Twins', '双子']);
    expect(bookHasTag(['Twins', 'Novel'], '双子')).toBe(true);
    expect(bookTags(['双子', 'Twins']).map((t) => t.term)).toEqual([term, term]);
    // A tag with one name is no term.
    expect(termOfLabel('群像劇')).toBeUndefined();
    // The same list again changes nothing; the term stays the same object.
    expect(setUserTerms([ONE, GENRE, TWO])).toBe(false);
    expect(termById('user:zz-two')).toBe(term);
  });

  it('guards the English name like the vocabulary’s of its kind', () => {
    setUserTerms([TWO, GENRE, SUBJECT]);
    const story = termById('user:zz-two')!;
    const subject = termById('user:mm-subj')!;
    expect(labelGuard(story, 'en')).toBe('nf');
    expect(labelGuard(story, 'ja')).toBeNull();
    expect(labelGuard(termById('user:aa-genre')!, 'en')).toBe('nf');
    expect(labelGuard(subject, 'en')).toBe('fic');
    // "Twins" on a Nonfiction book is the book's own subject, not the story tag.
    expect(bookTags(['Twins', 'Nonfiction'])[0]).toEqual({
      tag: 'Twins',
      term: null,
      lang: null,
      plain: true
    });
    expect(bookTags(['双子', 'ノンフィクション'])[0].term).toBe(story);
    expect(bookTags(['Travel', 'Novel'])[0].plain).toBe(true);
    expect(bookTags(['Travel', 'Nonfiction'])[0].term).toBe(subject);
    expect(bookHasTag(['Twins', 'Nonfiction'], '双子')).toBe(false);
  });

  it('orders them within their group on the book page, one name or two', () => {
    setUserTerms([TWO, GENRE, ONE]);
    expect(
      sortTags(['お気に入り', 'Twins', '友情', 'アニメ化', '群像劇', '音楽', 'スポーツ', '転生'])
    ).toEqual({
      formats: [],
      // Genres (the vocabulary's first), story tags (the same), adaptations, then the rest.
      others: ['スポーツ', '音楽', '群像劇', '転生', '友情', 'Twins', 'アニメ化', 'お気に入り']
    });
  });

  it('never makes a format, and a vocabulary name stays the vocabulary’s', () => {
    setUserTerms([
      { id: 'f', group: 'format', ja: '絵本', en: 'Picture book' },
      { id: 'y', group: 'yours', ja: '自分', en: 'Mine' },
      // Names the vocabulary has (any case), and two equal names.
      { id: 'clash', group: 'genre', ja: 'ファンタジー', en: 'Epic' },
      { id: 'clash2', group: 'tag', ja: '壮大', en: 'fantasy' },
      { id: 'same', group: 'tag', ja: 'Solo', en: 'Solo' },
      // Two tags with one name: the first by id has it.
      { id: 'a1', group: 'tag', ja: '剣士', en: 'Swordsman' },
      { id: 'a2', group: 'tag', ja: '剣客', en: 'Swordsman' }
    ]);
    expect(TAG_TERMS.slice(BUILT_IN.length)).toEqual([
      { id: 'user:a1', kind: 'story', ja: '剣士', en: 'Swordsman' }
    ]);
    expect(termOfLabel('ファンタジー')).toEqual(
      before.fantasy && { ...before.fantasy, lang: 'ja' }
    );
    expect(termOfLabel('Fantasy')).toEqual(before.fantasy);
    expect(termOfLabel('絵本')).toBeUndefined();
    expect(sortTags(['絵本', 'お気に入り', 'マンガ'])).toEqual({
      formats: ['マンガ'],
      others: ['絵本', 'お気に入り']
    });
    // The vocabulary's own label keeps its place whatever the list says.
    expect(sortTags(['転生', 'ファンタジー']).others).toEqual(['ファンタジー', '転生']);
  });

  it('turns the names back into plain tags when the tag is removed', () => {
    setUserTerms([TWO, GENRE]);
    expect(setUserTerms([GENRE])).toBe(true);
    expect(termOfLabel('双子')).toBeUndefined();
    expect(termOfLabel('Twins')).toBeUndefined();
    expect(termById('user:zz-two')).toBeUndefined();
    expect(bookTags(['Twins'])[0]).toEqual({ tag: 'Twins', term: null, lang: null, plain: false });
    expect(setUserTerms([])).toBe(true);
    expect(snapshot()).toEqual(before);
  });

  it('ignores a list that is not one', () => {
    expect(setUserTerms(null as unknown as UserTermInput[])).toBe(false);
    expect(
      setUserTerms([null, { id: 1 }, { id: 'x', group: 'tag' }] as unknown as UserTermInput[])
    ).toBe(false);
    expect(snapshot()).toEqual(before);
  });
});

describe('the Filters panel with the tags you added', () => {
  it('offers a two-name tag in its group and reads it from the search', () => {
    setUserTerms([TWO, GENRE]);
    const term = termById('user:zz-two')!;
    expect(PANEL_TERMS.map((t) => t.id)).toEqual([
      ...before.panel.slice(0, BUILT_IN.length),
      'user:aa-genre',
      'user:zz-two',
      ...before.panel.slice(BUILT_IN.length)
    ]);
    expect(panelLabel('ｔｗｉｎｓ')).toEqual({ term, lang: 'en' });
    expect(togglePanelTag('tag:=転生', term, 'ja')).toBe('tag:=転生,双子');
    const parsed = parseQuery('tag:=Twins');
    expect(parsed.ok && panelPicks(parsed.query).get('story')?.include).toEqual([
      { term, lang: 'en' }
    ]);
    setUserTerms([]);
    expect(PANEL_TERMS.map((t) => t.id)).toEqual(before.panel);
    expect(panelLabel('Twins')).toBeUndefined();
  });

  it('counts both names as one row, and the rows after it stay right', () => {
    setUserTerms([TWO]);
    const term = termById('user:zz-two')!;
    const index = new FacetIndex(3);
    index.addTerm(0, TAG_TERMS.indexOf(term));
    index.addTerm(1, TAG_TERMS.indexOf(term));
    index.setAudience([
      [0, 1],
      [2, 2]
    ]);
    const rest = newBits(3);
    [0, 1, 2].forEach((i) => setBit(rest, i));
    const { counts, total } = facetCounts(index, rest, new Map(), 'ja');
    expect(total).toBe(3);
    expect(counts['user:zz-two']).toBe(2);
    expect(counts['audience-male']).toBe(1);
    expect(counts['audience-female']).toBe(1);
    expect(counts.fantasy).toBe(0);
  });
});

describe('the list this device keeps', () => {
  const list = {
    groups: [
      {
        id: 'genre' as const,
        title: 'Genres',
        tags: [
          {
            label: 'ファンタジー',
            builtIn: true,
            id: 'fantasy',
            ja: 'ファンタジー',
            en: 'Fantasy'
          },
          { label: '音楽', builtIn: false, id: 'aa-genre', ja: '音楽', en: 'Music' }
        ]
      },
      {
        id: 'tag' as const,
        title: 'Tags',
        tags: [{ label: '双子', builtIn: false, id: 'zz-two', ja: '双子', en: 'Twins' }]
      },
      { id: 'yours' as const, title: 'Your tags', tags: [{ label: 'Mine-*', builtIn: false }] }
    ]
  };

  it('reads the tags you added from the server’s list', () => {
    expect(userTermsOfList(list)).toEqual([
      { id: 'aa-genre', group: 'genre', ja: '音楽', en: 'Music' },
      { id: 'zz-two', group: 'tag', ja: '双子', en: 'Twins' }
    ]);
  });

  it('sets the stored list at the start, and nothing without one or with a broken one', () => {
    expect(applyStoredUserTerms(null)).toBe(false);
    expect(applyStoredUserTerms(memoryStorage())).toBe(false);
    expect(applyStoredUserTerms(memoryStorage({ [USER_TERMS_KEY]: '{not json' }))).toBe(false);
    expect(applyStoredUserTerms(memoryStorage({ [USER_TERMS_KEY]: '{"a":1}' }))).toBe(false);
    expect(snapshot()).toEqual(before);
    const stored = memoryStorage({ [USER_TERMS_KEY]: JSON.stringify([TWO]) });
    expect(applyStoredUserTerms(stored)).toBe(true);
    expect(termOfLabel('Twins')?.term.id).toBe('user:zz-two');
  });

  it('keeps the server’s list and sets it at once; a failure keeps the terms', async () => {
    const storage = memoryStorage();
    expect(await refreshUserTerms(() => Promise.resolve(list), storage)).toBe(true);
    expect(JSON.parse(storage.data.get(USER_TERMS_KEY)!)).toEqual(userTermsOfList(list));
    expect(termOfLabel('Music')?.term.id).toBe('user:aa-genre');
    // The same list: nothing changes. No connection, or the server can't be asked: as it was.
    expect(await refreshUserTerms(() => Promise.resolve(list), storage)).toBe(false);
    expect(await refreshUserTerms(() => Promise.resolve(null), storage)).toBe(false);
    expect(await refreshUserTerms(() => Promise.reject(new Error('offline')), storage)).toBe(false);
    expect(termOfLabel('Music')?.term.id).toBe('user:aa-genre');
    // Storage that refuses writes: the list is still set for this page.
    const full = {
      getItem: () => null,
      setItem: () => {
        throw new Error('full');
      }
    };
    expect(applyTagList({ groups: [] }, full)).toBe(true);
    expect(termOfLabel('Music')).toBeUndefined();
  });
});

describe('a starting tag the user renamed or moved', () => {
  const harem = () => termById('harem')!;
  afterEach(() => setUserTerms([]));
  it('old and new names are one tag', () => {
    setUserTerms([
      {
        id: 'harem',
        group: 'tag',
        ja: 'ハーレムもの',
        en: 'Harem',
        start: true,
        former: { ja: ['ハーレム'] }
      }
    ]);
    expect(termOfLabel('ハーレム')?.term).toBe(harem());
    expect(termOfLabel('ハーレムもの')?.term).toBe(harem());
    expect(harem().ja).toBe('ハーレムもの');
    expect(bookHasTag(['ハーレム'], 'ハーレムもの')).toBe(true);
    setUserTerms([]);
    expect(harem().ja).toBe('ハーレム');
    expect(termOfLabel('ハーレムもの')).toBeUndefined();
  });
  it('a renamed format is still the format', () => {
    setUserTerms([
      {
        id: 'fmt_manga',
        group: 'format',
        ja: '漫画',
        en: 'Manga',
        start: true,
        former: { ja: ['マンガ'] }
      }
    ]);
    expect(sortTags(['学園', '漫画']).formats).toEqual(['漫画']);
    expect(startedAs('漫画')).toBe('マンガ');
  });
  it('moved: shown with its new group, guarded as before', () => {
    const guard = labelGuard(harem(), 'en');
    setUserTerms([{ id: 'harem', group: 'subject', ja: 'ハーレム', en: 'Harem', start: true }]);
    expect(harem().kind).toBe('subject');
    expect(labelGuard(harem(), 'en')).toBe(guard);
  });
});
