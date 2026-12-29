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
import { STARTING_NAMES, type CatalogNames } from './catalogs/rules';
import { STARTING_TAGS } from './starting-tags';
import {
  ADAPTATIONS,
  FORMAT_TAGS,
  GENRES,
  RANOBEDB_MAP,
  SUBJECTS,
  TAGS,
  siteMap,
  type Kind,
  type Term,
} from './vocab';

export const TAG_GROUPS = ['format', 'genre', 'subject', 'tag', 'adaptation', 'yours'] as const;
export type TagGroup = (typeof TAG_GROUPS)[number];
export type VocabGroup = Exclude<TagGroup, 'yours'>;

export interface TagListSetting {
  /** Labels of the vocabulary taken off the list. */
  removed: string[];
  /** Tags added, each to a group. */
  added: AddedTag[];
  /**
   * The names catalog sites use for a tag (by the tag's id), where the user changed them: they
   * replace the tag's own (a starting tag's from starting-tags.ts, an added tag's English name).
   */
  sites?: Record<string, SiteNames>;
  /** What a starting tag means, by its id, where the user changed it ('' = no line). */
  meanings?: Record<string, string>;
  /** A starting tag's names, by its id, where the user changed them (tag-names.ts). */
  names?: Record<string, { ja?: string; en?: string }>;
  /** The names a tag had before, by its id: books may still have them until they are renamed. */
  former?: Record<string, { ja?: string[]; en?: string[] }>;
  /** The group a starting tag is shown in, by its id, where the user moved it. */
  groups?: Record<string, VocabGroup>;
}

/** The names each catalog site uses for one tag. */
export interface SiteNames {
  ranobedb?: string[];
  mal?: string[];
  aniGenre?: string[];
  aniTag?: string[];
  /** Only for a tag the user added (site-tags/): Kakuyomu's stories, MangaUpdates' manga. */
  kakuyomu?: string[];
  mangaupdates?: string[];
}
/** The sites the starting tags' own rules read. */
export const SITE_KEYS = ['ranobedb', 'mal', 'aniGenre', 'aniTag'] as const;
/** The sites a tag the user added is looked for on. */
export const ADDED_SITE_KEYS = ['ranobedb', 'aniTag', 'mangaupdates', 'kakuyomu'] as const;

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
export const ranobedbNames = (a: AddedTag, list?: TagListSetting): string[] =>
  (list?.sites?.[addedId(a)]?.ranobedb ?? (a.en ? [a.en] : []))
    .map((n) => n.trim().toLowerCase())
    .filter(Boolean);

/** The names the sites use for a tag as the cleanup reads them, and whether the user set them. */
export function siteNamesOf(list: TagListSetting, id: string): { names: SiteNames; set: boolean } {
  const set = list.sites?.[id];
  const start = STARTING_TAGS.find((e) => e.id === id);
  if (start) {
    const names: SiteNames = {};
    for (const k of SITE_KEYS) {
      const v = set?.[k] ?? start[k];
      if (v?.length) names[k] = [...v];
    }
    return { names, set: !!set };
  }
  const a = list.added.find((x) => addedId(x) === id);
  const names: SiteNames = {};
  if (a) {
    const rdb = ranobedbNames(a, list);
    if (rdb.length) names.ranobedb = rdb;
    for (const k of ['aniTag', 'mangaupdates', 'kakuyomu'] as const) {
      // The catalogs in English use the English name, Kakuyomu the Japanese one.
      const own = k === 'kakuyomu' ? a.label : a.en;
      const v = set?.[k] ?? (own ? [own] : []);
      if (v.length) names[k] = [...v];
    }
  }
  return { names, set: !!set };
}

export interface SiteMaps extends CatalogNames {
  ranobedb: Readonly<Record<string, readonly string[]>>;
}
const STARTING_MAPS: SiteMaps = { ranobedb: RANOBEDB_MAP, ...STARTING_NAMES };

/**
 * Every site's names → the starting tags they mean, with the names the user changed (a site left
 * out of the change keeps the tag's own, as `siteNamesOf` shows it; an empty list means none). The very
 * tables of the starting list while none is changed (so nothing is decided differently).
 */
export function siteMaps(list: TagListSetting): SiteMaps {
  const set = list.sites;
  if (!set || !STARTING_TAGS.some((e) => set[e.id])) return STARTING_MAPS;
  const entries = STARTING_TAGS.map((e) => ({ ...e, ...set[e.id] }));
  return {
    ranobedb: siteMap(entries, (e) => e.ranobedb?.map((n) => n.toLowerCase())),
    mal: siteMap(entries, (e) => e.mal),
    aniGenre: siteMap(entries, (e) => e.aniGenre),
    aniTag: siteMap(entries, (e) => e.aniTag),
  };
}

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
    ranobedb: ranobedbNames(a, list),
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

/** A starting tag's name as the user has it. */
export const startName = (
  list: TagListSetting,
  t: { id: string; ja: string; en: string },
  lang: TagLang,
): string => list.names?.[t.id]?.[lang] ?? t[lang];

/** The kinds of starting tag the models are asked about (a format and an adaptation are decided elsewhere). */
const MEANING_GROUPS: ReadonlySet<string> = new Set(['genre', 'subject', 'tag']);

/**
 * The tags asked in the question of their own (your-tags.ts): the ones the user added, and the
 * starting tags whose meaning they changed, with the new meaning. The stage's own question stays
 * as it is, so no other tag of any book can change with it.
 */
export function askedTags(list: TagListSetting, lang: TagLang): (UserTag & { name: string })[] {
  const out = tagsFor(list, lang);
  const off = new Set(list.removed.map(lower));
  for (const e of STARTING_TAGS) {
    const hint = list.meanings?.[e.id];
    if (hint === undefined || !MEANING_GROUPS.has(e.group) || off.has(lower(e.ja))) continue;
    out.push({
      id: e.id,
      group: e.group as VocabGroup,
      ja: startName(list, e, 'ja'),
      en: startName(list, e, 'en'),
      hint: hint || null,
      ranobedb: [],
      name: startName(list, e, lang),
    });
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
  /** The names it had before: books may still have them. */
  former?: { ja?: string[]; en?: string[] };
  /** The user moved it out of the group it started in. */
  moved?: boolean;
  /** The names the catalog sites use for it, as the cleanup reads them. */
  sites?: SiteNames;
  /** The user changed those names (else they are the tag's own). */
  sitesSet?: boolean;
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
      const s = siteNamesOf(list, t.id);
      const had = list.former?.[t.id];
      const sites = { sites: s.names, sitesSet: s.set, ...(had ? { former: had } : {}) };
      return a
        ? {
            ...sites,
            label: addedName(a),
            builtIn: false,
            id: t.id,
            ja: a.label !== '' ? a.label : null,
            en: a.en ? a.en : null,
            hint: a.hint ? a.hint : null,
          }
        : {
            ...sites,
            label: startName(list, t, 'ja'),
            builtIn: true,
            id: t.id,
            ja: startName(list, t, 'ja'),
            en: startName(list, t, 'en'),
            hint: list.meanings?.[t.id] ?? t.hint ?? null,
          };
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
  const shown = [
    group('format', formats),
    group('genre', v.genres),
    group('subject', v.subjects),
    group('tag', v.tags),
    group('adaptation', v.adaptations),
  ];
  // A starting tag the user moved is listed at the end of its new group.
  for (const [id, to] of Object.entries(list.groups ?? {})) {
    const at = shown.find((g) => g.tags.some((t) => t.builtIn && t.id === id));
    const into = shown.find((g) => g.id === to);
    if (!at || !into || at === into) continue;
    const [tag] = at.tags.splice(
      at.tags.findIndex((t) => t.builtIn && t.id === id),
      1,
    );
    into.tags.push({ ...tag, moved: true });
  }
  return {
    groups: [
      ...shown,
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
  const next: TagListSetting = {
    removed: [...list.removed],
    added: [...list.added],
    ...(list.sites ? { sites: { ...list.sites } } : {}),
    ...(list.meanings ? { meanings: { ...list.meanings } } : {}),
    ...(list.names ? { names: { ...list.names } } : {}),
    ...(list.former ? { former: { ...list.former } } : {}),
    ...(list.groups ? { groups: { ...list.groups } } : {}),
  };
  let custom = [...customTags];
  if (!(TAG_GROUPS as readonly string[]).includes(change.group))
    throw new TagListError(`No such group: ${change.group}`);
  if (change.edit !== undefined) {
    if (change.group === 'yours') throw new TagListError('Your own Calibre tags have one name');
    const i = next.added.findIndex((a) => addedId(a) === change.edit);
    if (i < 0) {
      // A starting tag: its names, its group, what it means and the names the sites use for it.
      const start = ALL_BUILT_IN.find((t) => t.id === change.edit);
      if (!start) throw new TagListError('No such tag');
      if (change.sites !== undefined && Object.values(FORMAT_TAGS).some((t) => t.id === start.id))
        throw new TagListError(
          'A format tag comes from the book’s decided format, not from a site',
        );
      for (const lang of ['ja', 'en'] as const) {
        const raw = change[lang];
        if (raw === undefined) continue;
        const name = tagName(raw, false);
        nameFree(next, custom, name, lang, start.id);
        const was = startName(next, start, lang);
        if (name === was) continue;
        const { [lang]: _was, ...other } = next.names?.[start.id] ?? {};
        setById(next, 'names', start.id, {
          ...other,
          ...(name === start[lang] ? {} : { [lang]: name }),
        });
        setFormer(next, start.id, lang, was, name);
      }
      const own = STARTING_TAGS.find((e) => e.id === start.id)!.group as VocabGroup;
      if (change.group !== (next.groups?.[start.id] ?? own)) {
        if (own === 'format' || change.group === 'format')
          throw new TagListError('A tag can’t be moved into or out of Formats');
        const { [start.id]: _own, ...others } = next.groups ?? {};
        next.groups =
          change.group === own ? others : { ...others, [start.id]: change.group as VocabGroup };
        if (!Object.keys(next.groups).length) delete next.groups;
      }
      if (change.hint !== undefined) {
        const kind = STARTING_TAGS.find((e) => e.id === start.id)?.group ?? '';
        if (!MEANING_GROUPS.has(kind))
          throw new TagListError('The AI models are not asked about this tag');
        setMeaning(next, start.id, tagHint(change.hint));
      }
      setSites(next, start.id, change.sites);
      return { tagList: next, customTags: custom };
    }
    const was = next.added[i];
    const id = addedId(was);
    const ja = change.ja !== undefined ? tagName(change.ja, true) : was.label;
    const en = change.en !== undefined ? tagName(change.en, true) : (was.en ?? '');
    const hint = change.hint !== undefined ? tagHint(change.hint) : (was.hint ?? '');
    if (ja === '' && en === '') throw new TagListError('A tag needs a name');
    nameFree(next, custom, ja, 'ja', id);
    nameFree(next, custom, en, 'en', id);
    next.added[i] = addedTag(change.group, id, ja, en, hint);
    if (was.label !== '' && ja !== '' && ja !== was.label) setFormer(next, id, 'ja', was.label, ja);
    if (was.en && en !== '' && en !== was.en) setFormer(next, id, 'en', was.en, en);
    setSites(next, id, change.sites);
    return { tagList: next, customTags: custom };
  }
  const typed = tagName(change.add ?? change.remove ?? '', change.add !== undefined && !!change.en);
  // A renamed starting tag is taken off and put back by the name shown; the list keeps its own.
  const renamed = ALL_BUILT_IN.find((t) =>
    [t.ja, startName(next, t, 'ja')].some((n) => lower(n) === lower(typed)),
  );
  const label = renamed ? renamed.ja : typed;
  if (change.add !== undefined) {
    const en = change.group === 'yours' ? '' : tagName(change.en ?? '', true);
    if (label === '' && en === '') throw new TagListError('A tag is 1 to 100 characters');
    // Put back under its own name: that name is no other tag's.
    const back =
      renamed && next.removed.some((r) => lower(r) === lower(renamed.ja)) ? renamed.id : null;
    nameFree(next, custom, label, 'ja', back);
    nameFree(next, custom, en, 'en', null);
    if (change.group === 'yours') custom.push(label);
    else {
      const wasOff = next.removed.findIndex((r) => lower(r) === lower(label));
      if (wasOff >= 0 && shownGroup(next, label) === change.group && en === '')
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
      else if (shownGroup(next, label) === change.group) next.removed.push(label);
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
  /** With `edit`: the names the sites use for it; null = back to the tag's own. */
  sites?: SiteNames | null;
}

function siteList(raw: unknown, lower: boolean): string[] {
  if (!Array.isArray(raw) || raw.length > 20 || raw.some((n) => typeof n !== 'string'))
    throw new TagListError('A site’s names are a short list of names');
  const out: string[] = [];
  for (const n of raw as string[]) {
    const name = lower ? n.trim().toLowerCase() : n.trim();
    if ([...name].length > 60) throw new TagListError('A site’s name is at most 60 characters');
    if (name !== '' && !out.includes(name)) out.push(name);
  }
  return out;
}

/** The changed names as stored: every site named (an empty list = no name on that site). */
function cleanSites(raw: unknown): SiteNames {
  if (!raw || typeof raw !== 'object') throw new TagListError('A tag’s site names are lists');
  const r = raw as Record<string, unknown>;
  const out: SiteNames = {};
  for (const k of new Set([...SITE_KEYS, ...ADDED_SITE_KEYS]))
    if (r[k] !== undefined) out[k] = siteList(r[k], k === 'ranobedb');
  return out;
}

function setSites(list: TagListSetting, id: string, sites: SiteNames | null | undefined): void {
  if (sites === undefined) return;
  const all = { ...(list.sites ?? {}) };
  if (sites === null) delete all[id];
  else all[id] = cleanSites(sites);
  if (Object.keys(all).length) list.sites = all;
  else delete list.sites;
}

function setById(
  list: TagListSetting,
  key: 'names' | 'former',
  id: string,
  value: Record<string, unknown>,
): void {
  const all = { ...(list[key] ?? {}) } as Record<string, unknown>;
  if (Object.keys(value).length) all[id] = value;
  else delete all[id];
  if (Object.keys(all).length) (list as unknown as Record<string, unknown>)[key] = all;
  else delete list[key];
}

/** A tag got another name: the one it had is remembered, the one it has now is no earlier one. */
function setFormer(
  list: TagListSetting,
  id: string,
  lang: TagLang,
  was: string,
  now: string,
): void {
  const had = { ...(list.former?.[id] ?? {}) };
  const names = [...(had[lang] ?? []), was].filter(
    (n, i, all) => lower(n) !== lower(now) && all.findIndex((x) => lower(x) === lower(n)) === i,
  );
  if (names.length) had[lang] = names;
  else delete had[lang];
  setById(list, 'former', id, had);
}

/** The group a starting tag (by its starting name) is listed in. */
function shownGroup(list: TagListSetting, label: string): VocabGroup | null {
  const t = ALL_BUILT_IN.find((x) => lower(x.ja) === lower(label));
  return (t && list.groups?.[t.id]) ?? builtInGroup(label);
}

/** A starting tag's meaning; its own line again = not changed. */
function setMeaning(list: TagListSetting, id: string, hint: string): void {
  const all = { ...(list.meanings ?? {}) };
  if (hint === (STARTING_TAGS.find((e) => e.id === id)?.hint ?? '')) delete all[id];
  else all[id] = hint;
  if (Object.keys(all).length) list.meanings = all;
  else delete list.meanings;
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
    if (t.id === self) continue;
    // Its starting names stay its own after a rename: the cleanup's rules know it by them.
    const ja = [t.ja, startName(list, t, 'ja')].some((n) => lower(n) === l);
    const en = [t.en, startName(list, t, 'en')].some((n) => lower(n) === l);
    if (en || (ja && (lang === 'en' || !off.has(lower(t.ja)))))
      throw new TagListError(`${name} is already in ${GROUP_TITLES[shownGroup(list, t.ja)!]}`);
  }
  for (const [id, had] of Object.entries(list.former ?? {}))
    if (id !== self && [...(had.ja ?? []), ...(had.en ?? [])].some((n) => lower(n) === l))
      throw new TagListError(`${name} is the earlier name of another tag`);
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
    added.push(
      addedTag(
        a.group as VocabGroup,
        id,
        label,
        en,
        typeof a.hint === 'string' ? a.hint.trim() : '',
      ),
    );
  }
  const out: TagListSetting = { removed: removed.map((r) => r.trim()), added };
  const rawSites = (value as { sites?: unknown } | null)?.sites;
  if (rawSites !== undefined && rawSites !== null) {
    if (typeof rawSites !== 'object' || Object.keys(rawSites).length > 600)
      throw new TagListError('The tags’ site names are one entry per tag');
    for (const [id, s] of Object.entries(rawSites as Record<string, unknown>))
      setSites(out, id, cleanSites(s));
  }
  const meanings = (value as { meanings?: unknown } | null)?.meanings;
  if (meanings !== undefined && meanings !== null) {
    if (typeof meanings !== 'object')
      throw new TagListError('The tags’ meanings are one line per tag');
    for (const [id, m] of Object.entries(meanings as Record<string, unknown>))
      if (typeof m === 'string' && STARTING_TAGS.some((e) => e.id === id))
        setMeaning(out, id, tagHint(m));
  }
  readNames(out, value as Record<string, unknown> | null);
  return out;
}

/** The stored names, earlier names and groups; one that isn't a name is left out. */
function readNames(out: TagListSetting, v: Record<string, unknown> | null): void {
  const entries = (x: unknown) =>
    x && typeof x === 'object' ? Object.entries(x as Record<string, unknown>) : [];
  const start = new Map(STARTING_TAGS.map((e) => [e.id, e]));
  const isName = (x: unknown): x is string =>
    typeof x === 'string' && x.trim() !== '' && !x.includes(',');
  for (const [id, raw] of entries(v?.names)) {
    const e = start.get(id);
    if (!e) continue;
    const n: Record<string, unknown> = {};
    for (const [lang, name] of entries(raw))
      if ((lang === 'ja' || lang === 'en') && isName(name) && name !== e[lang]) n[lang] = name;
    if (Object.keys(n).length) setById(out, 'names', id, n);
  }
  const known = new Set([...start.keys(), ...out.added.map(addedId)]);
  for (const [id, raw] of entries(v?.former)) {
    if (!known.has(id)) continue;
    const n: Record<string, unknown> = {};
    for (const [lang, names] of entries(raw))
      if ((lang === 'ja' || lang === 'en') && Array.isArray(names) && names.some(isName))
        n[lang] = names.filter(isName);
    if (Object.keys(n).length) setById(out, 'former', id, n);
  }
  for (const [id, g] of entries(v?.groups)) {
    const own = start.get(id)?.group;
    if (own && own !== 'format' && g !== own && g !== 'format' && g !== 'yours')
      if ((TAG_GROUPS as readonly unknown[]).includes(g))
        out.groups = { ...(out.groups ?? {}), [id]: g as VocabGroup };
  }
}

export { KIND_OF };
