/**
 * "Tags you can pick" (Settings › Library › Editing; design 2026-11-23): one list, used by the
 * book edit form and by the cleanup's tagging of new books. It starts as stage 5's vocabulary
 * (formats, the 22 genres, 14 nonfiction subjects, 43 tags, アニメ化/コミカライズ) plus the
 * user's own tags (the cleanup's `customTags`: PeepoHappyBooks, alpindale, TMW-collection-*).
 *
 * Kept as what differs from the vocabulary (labels taken off, labels added per group), so the
 * vocabulary itself stays the code's. Changing the list writes nothing to any book: it only
 * changes what can be picked from now on. New books' stage 5 asks with the list right away
 * (option a); the library's own stage 5 keeps its fixed vocabulary (so changing the list never
 * re-asks or re-tags the library). The user's own tags are never in the models' question.
 *
 * Two names per tag (2026-12-28, the user: "Nothing should be hardcoded or treated as special. I
 * shouldn't have to make a code change to add or remove a tag for ANY library"): a tag added to
 * the list has a Japanese name, an English name or both, an optional line saying what it means
 * (shown to the models) and an id that never changes. A book is asked about it and gets it only
 * under the name of the book's own language (`tagsFor`), so no book gets a name of the other
 * language. A tag stored before this has its one name as the Japanese one and its id.
 */
import { createHash } from 'crypto';
import type { Format } from '../stage4/rules-v3';
import { ADAPTATIONS, FORMAT_TAGS, GENRES, SUBJECTS, TAGS, type Kind, type Term } from './vocab';

export const TAG_GROUPS = ['format', 'genre', 'subject', 'tag', 'adaptation', 'yours'] as const;
export type TagGroup = (typeof TAG_GROUPS)[number];
export type VocabGroup = Exclude<TagGroup, 'yours'>;

export interface TagListSetting {
  /** Labels of the vocabulary taken off the list. */
  removed: string[];
  /** Tags added, each to a group. */
  added: AddedTag[];
}

export interface AddedTag {
  group: VocabGroup;
  /** The Japanese name ('' for a tag with an English name only). */
  label: string;
  /** The English name. */
  en?: string;
  /** What the tag means, for the models. */
  hint?: string;
  /** Its id where that is not its Japanese name (a renamed tag keeps the id it was asked under). */
  id?: string;
  /** RanobeDB's tag names that mean it, where they are not just its English name. */
  ranobedb?: string[];
}

export type TagLang = 'ja' | 'en';

/** A tag the user added, as the cleanup uses it. */
export interface UserTag {
  id: string;
  group: VocabGroup;
  ja: string | null;
  en: string | null;
  hint: string | null;
  /** RanobeDB's tag names (lower case) that mean it: the ones set, else its English name. */
  ranobedb: string[];
}

/** The site names of a tag the user added (the user, 2026-12-28: "RanobeDB's tags count."). */
export const ranobedbNames = (a: AddedTag): string[] =>
  (a.ranobedb ?? (a.en ? [a.en] : [])).map((n) => n.trim().toLowerCase()).filter(Boolean);

export const addedId = (a: AddedTag): string => a.id ?? (a.label !== '' ? a.label : (a.en ?? ''));
/** The name the lists show: the Japanese one, else the English one. */
export const addedName = (a: AddedTag): string => (a.label !== '' ? a.label : (a.en ?? ''));

/** Every tag the user added to the list. */
export function userTags(list: TagListSetting): UserTag[] {
  return list.added.map((a) => ({
    id: addedId(a),
    group: a.group,
    ja: a.label !== '' ? a.label : null,
    en: a.en ? a.en : null,
    hint: a.hint ? a.hint : null,
    ranobedb: ranobedbNames(a),
  }));
}

/** The user's tags that have a name in a language, with that name. */
export function tagsFor(list: TagListSetting, lang: TagLang): (UserTag & { name: string })[] {
  const out: (UserTag & { name: string })[] = [];
  for (const t of userTags(list)) {
    const name = lang === 'ja' ? t.ja : t.en;
    if (name) out.push({ ...t, name });
  }
  return out;
}

/** The language a library's books are tagged in: English for an English library, else Japanese. */
export const tagLangOf = (language: string | null | undefined): TagLang =>
  (language ?? '').toLowerCase().startsWith('en') ? 'en' : 'ja';

export const DEFAULT_TAG_LIST: TagListSetting = { removed: [], added: [] };

export const GROUP_TITLES: Record<TagGroup, string> = {
  format: 'Formats',
  genre: 'Genres',
  subject: 'Nonfiction subjects',
  tag: 'Tags',
  adaptation: 'Adaptations',
  yours: 'Your tags',
};

const KIND_OF: Record<VocabGroup, Kind> = {
  format: 'format',
  genre: 'genre',
  subject: 'subject',
  tag: 'tag',
  adaptation: 'adaptation',
};

export interface Vocab {
  genres: Term[];
  subjects: Term[];
  tags: Term[];
  adaptations: Term[];
  formats: Partial<Record<Format, Term>>;
  byId: Map<string, Term & { kind: Kind }>;
  /** Differs from the code's vocabulary (then the arrivals' question has its own version). */
  isDefault: boolean;
  hash: string;
}

const lower = (s: string) => s.toLowerCase();

export function effectiveVocab(list: TagListSetting): Vocab {
  const off = new Set(list.removed.map(lower));
  const keep = (terms: readonly Term[]) => terms.filter((t) => !off.has(lower(t.ja)));
  const added = (g: VocabGroup): Term[] =>
    list.added
      .filter((a) => a.group === g && !off.has(lower(addedName(a))))
      .map((a) => ({
        id: addedId(a),
        ja: addedName(a),
        en: a.en ? a.en : addedName(a),
        ...(a.hint ? { hint: a.hint } : {}),
      }));
  const formats: Partial<Record<Format, Term>> = {};
  for (const [f, t] of Object.entries(FORMAT_TAGS) as [Format, Term][])
    if (!off.has(lower(t.ja))) formats[f] = t;
  const v = {
    genres: [...keep(GENRES), ...added('genre')],
    subjects: [...keep(SUBJECTS), ...added('subject')],
    tags: [...keep(TAGS), ...added('tag')],
    adaptations: [...keep(ADAPTATIONS), ...added('adaptation')],
    formats,
  };
  const byId = new Map<string, Term & { kind: Kind }>();
  for (const [kind, terms] of [
    ['genre', v.genres],
    ['subject', v.subjects],
    ['tag', v.tags],
    ['adaptation', v.adaptations],
    ['format', [...Object.values(formats), ...added('format')]],
  ] as [Kind, Term[]][])
    for (const t of terms) byId.set(t.id, { ...t, kind });
  const isDefault = list.removed.length === 0 && list.added.length === 0;
  const hash = createHash('sha1')
    .update(
      JSON.stringify(
        [...list.removed].sort().concat(list.added.map((a) => `${a.group}:${a.label}`).sort()),
      ),
    )
    .digest('hex')
    .slice(0, 10);
  return { ...v, byId, isDefault, hash };
}

export interface TagView {
  /** The name the lists show (the Japanese one, else the English one). */
  label: string;
  builtIn: boolean;
  /** The tag's id (absent for the user's own Calibre tags, which are patterns). */
  id?: string;
  ja?: string | null;
  en?: string | null;
  hint?: string | null;
}

export interface TagListView {
  groups: { id: TagGroup; title: string; tags: TagView[] }[];
}

/** The list as Settings shows it (the user's own tags as their patterns). */
export function tagListView(list: TagListSetting, customTags: string[]): TagListView {
  const v = effectiveVocab(list);
  const mine = new Map(list.added.map((a) => [`${a.group}:${addedId(a)}`, a] as const));
  const group = (id: VocabGroup, terms: Term[]): TagListView['groups'][number] => ({
    id,
    title: GROUP_TITLES[id],
    tags: terms.map((t) => {
      const a = mine.get(`${id}:${t.id}`);
      return a
        ? {
            label: addedName(a),
            builtIn: false,
            id: t.id,
            ja: a.label !== '' ? a.label : null,
            en: a.en ? a.en : null,
            hint: a.hint ? a.hint : null,
          }
        : { label: t.ja, builtIn: true, id: t.id, ja: t.ja, en: t.en, hint: t.hint ?? null };
    }),
  });
  const formats = [
    ...Object.values(v.formats),
    ...list.added
      .filter(
        (a) => a.group === 'format' && !list.removed.some((r) => lower(r) === lower(addedName(a))),
      )
      .map((a) => ({ id: addedId(a), ja: addedName(a), en: a.en ? a.en : addedName(a) })),
  ] as Term[];
  return {
    groups: [
      group('format', formats),
      group('genre', v.genres),
      group('subject', v.subjects),
      group('tag', v.tags),
      group('adaptation', v.adaptations),
      {
        id: 'yours',
        title: GROUP_TITLES.yours,
        tags: customTags.map((t) => ({ label: t, builtIn: false })),
      },
    ],
  };
}

export class TagListError extends Error {}

/**
 * One change to the list: a label added to a group or taken off. Your tags are the cleanup's
 * customTags (a trailing * matches any ending). Returns both settings to save.
 */
export function changeTagList(
  list: TagListSetting,
  customTags: string[],
  change: TagListChange,
): { tagList: TagListSetting; customTags: string[] } {
  const next: TagListSetting = { removed: [...list.removed], added: [...list.added] };
  let custom = [...customTags];
  if (!(TAG_GROUPS as readonly string[]).includes(change.group))
    throw new TagListError(`No such group: ${change.group}`);
  if (change.edit !== undefined) {
    if (change.group === 'yours') throw new TagListError('Your own Calibre tags have one name');
    const i = next.added.findIndex((a) => addedId(a) === change.edit);
    if (i < 0) throw new TagListError('Only a tag you added can be changed');
    const was = next.added[i];
    const id = addedId(was);
    const ja = change.ja !== undefined ? tagName(change.ja, true) : was.label;
    const en = change.en !== undefined ? tagName(change.en, true) : (was.en ?? '');
    const hint = change.hint !== undefined ? tagHint(change.hint) : (was.hint ?? '');
    if (ja === '' && en === '') throw new TagListError('A tag needs a name');
    nameFree(next, custom, ja, 'ja', id);
    nameFree(next, custom, en, 'en', id);
    next.added[i] = {
      ...addedTag(change.group, id, ja, en, hint),
      ...(was.ranobedb ? { ranobedb: was.ranobedb } : {}),
    };
    return { tagList: next, customTags: custom };
  }
  const label = tagName(change.add ?? change.remove ?? '', change.add !== undefined && !!change.en);
  if (change.add !== undefined) {
    const en = change.group === 'yours' ? '' : tagName(change.en ?? '', true);
    if (label === '' && en === '') throw new TagListError('A tag is 1 to 100 characters');
    nameFree(next, custom, label, 'ja', null);
    nameFree(next, custom, en, 'en', null);
    if (change.group === 'yours') custom.push(label);
    else {
      const wasOff = next.removed.findIndex((r) => lower(r) === lower(label));
      if (wasOff >= 0 && builtInGroup(label) === change.group && en === '')
        next.removed.splice(wasOff, 1);
      else {
        if (wasOff >= 0) next.removed.splice(wasOff, 1);
        // The id is the first name the tag had, and no other tag's.
        const taken = new Set([...ALL_BUILT_IN.map((t) => t.id), ...next.added.map(addedId)]);
        let id = label !== '' ? label : en;
        for (let n = 2; taken.has(id); n++) id = `${label !== '' ? label : en}#${n}`;
        next.added.push(addedTag(change.group, id, label, en, tagHint(change.hint ?? '')));
      }
    }
  } else {
    if (label === '') throw new TagListError('A tag is 1 to 100 characters');
    if (change.group === 'yours') custom = custom.filter((t) => lower(t) !== lower(label));
    else {
      const i = next.added.findIndex(
        (a) =>
          a.group === change.group &&
          (lower(addedName(a)) === lower(label) || addedId(a) === label),
      );
      if (i >= 0) next.added.splice(i, 1);
      else if (builtInGroup(label) === change.group) next.removed.push(label);
      else throw new TagListError(`${label} is not in ${GROUP_TITLES[change.group]}`);
    }
  }
  return { tagList: next, customTags: custom };
}

/** One change to the list: a tag added, taken off, or (`edit`: its id) given other names. */
export interface TagListChange {
  group: TagGroup;
  add?: string;
  remove?: string;
  edit?: string;
  ja?: string;
  en?: string;
  hint?: string;
}

const ALL_BUILT_IN: readonly Term[] = [
  ...Object.values(FORMAT_TAGS),
  ...GENRES,
  ...SUBJECTS,
  ...TAGS,
  ...ADAPTATIONS,
];

function tagName(raw: string, mayBeEmpty: boolean): string {
  const name = raw.trim();
  if ((name === '' && !mayBeEmpty) || [...name].length > 100)
    throw new TagListError('A tag is 1 to 100 characters');
  if (name.includes(',')) throw new TagListError('A tag can’t contain a comma');
  return name;
}

function tagHint(raw: string): string {
  const hint = raw.replace(/\s+/g, ' ').trim();
  if ([...hint].length > 200) throw new TagListError('What a tag means is at most 200 characters');
  return hint;
}

function addedTag(group: VocabGroup, id: string, ja: string, en: string, hint: string): AddedTag {
  return {
    group,
    label: ja,
    ...(en !== '' ? { en } : {}),
    ...(hint !== '' ? { hint } : {}),
    ...(id !== (ja !== '' ? ja : en) ? { id } : {}),
  };
}

/**
 * A name must be no other tag's name in either language: Calibre holds one tag per name, and the
 * reader shows a tag's two names as one tag.
 */
function nameFree(
  list: TagListSetting,
  customTags: readonly string[],
  name: string,
  lang: TagLang,
  self: string | null,
): void {
  if (name === '') return;
  const l = lower(name);
  const off = new Set(list.removed.map(lower));
  for (const t of ALL_BUILT_IN) {
    if (lower(t.en) === l || (lower(t.ja) === l && (lang === 'en' || !off.has(l))))
      throw new TagListError(`${name} is already in ${GROUP_TITLES[builtInGroup(t.ja)!]}`);
  }
  for (const a of list.added) {
    if (addedId(a) === self) continue;
    if (lower(a.label) === l || lower(a.en ?? '') === l)
      throw new TagListError(`${name} is already in ${GROUP_TITLES[a.group]}`);
  }
  if (customTags.some((t) => lower(t) === l))
    throw new TagListError(`${name} is already in ${GROUP_TITLES.yours}`);
}

function builtInGroup(label: string): VocabGroup | null {
  const l = lower(label);
  for (const [g, terms] of [
    ['format', Object.values(FORMAT_TAGS)],
    ['genre', GENRES],
    ['subject', SUBJECTS],
    ['tag', TAGS],
    ['adaptation', ADAPTATIONS],
  ] as [VocabGroup, readonly Term[]][])
    if (terms.some((t) => lower(t.ja) === l)) return g;
  return null;
}

export function validTagList(value: unknown): TagListSetting {
  const v = (value ?? {}) as { removed?: unknown; added?: unknown };
  if (
    !Array.isArray(v.removed) ||
    !Array.isArray(v.added) ||
    v.removed.length > 500 ||
    v.added.length > 500
  )
    throw new TagListError('Tags you can pick must be a list');
  const removed = v.removed.filter((x): x is string => typeof x === 'string' && x.trim() !== '');
  const added: TagListSetting['added'] = [];
  for (const a of v.added as Record<string, unknown>[]) {
    const opt = (x: unknown) => x === undefined || typeof x === 'string';
    const en = typeof a?.en === 'string' ? a.en.trim() : '';
    if (
      typeof a?.label !== 'string' ||
      (a.label.trim() === '' && en === '') ||
      a.label.includes(',') ||
      en.includes(',') ||
      !opt(a.en) ||
      !opt(a.hint) ||
      !opt(a.id) ||
      !(TAG_GROUPS as readonly string[]).includes(a.group as string) ||
      a.group === 'yours'
    )
      throw new TagListError('Each added tag needs a group and a name');
    const label = a.label.trim();
    const id = typeof a.id === 'string' && a.id !== '' ? a.id : label !== '' ? label : en;
    const rdb = a.ranobedb;
    if (
      rdb !== undefined &&
      !(Array.isArray(rdb) && rdb.length <= 20 && rdb.every((n) => typeof n === 'string'))
    )
      throw new TagListError('A tag’s RanobeDB names are a short list of names');
    added.push({
      ...addedTag(
        a.group as VocabGroup,
        id,
        label,
        en,
        typeof a.hint === 'string' ? a.hint.trim() : '',
      ),
      ...(rdb ? { ranobedb: (rdb as string[]).map((n) => n.trim()).filter(Boolean) } : {}),
    });
  }
  return { removed: removed.map((r) => r.trim()), added };
}

export { KIND_OF };
