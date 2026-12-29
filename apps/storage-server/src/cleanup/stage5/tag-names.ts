/**
 * The names a tag has and had (docs/design/tag-list-all-libraries.md, steps 1.3, 1.6 and 3.3).
 *
 * The cleanup's rules know a starting tag by its id and its starting name. The user can rename it
 * in "Tags you can pick", and books keep the old name until they are renamed in Calibre. So the
 * names are translated in two places only: where tags are read from a Calibre copy (`canonicalTags`:
 * every name a tag has or had → the one the rules know) and where they are written (`liveTags`: the
 * one the rules know → the user's name). With nothing renamed both give back the very list.
 */
import type { TagListSetting } from './tag-list';
import { STARTING_TAGS } from './starting-tags';

export interface TagNames {
  /** Any name of a renamed tag, lower case → the name the rules know. */
  canonical: ReadonlyMap<string, string>;
  /** The name the rules know, lower case → the user's. */
  live: ReadonlyMap<string, string>;
  /** Changes when a name does: part of the key of anything kept from a Calibre copy. */
  version: string;
}

const NONE: TagNames = { canonical: new Map(), live: new Map(), version: '' };
const lower = (s: string) => s.toLowerCase();

export function tagNamesOf(list: TagListSetting): TagNames {
  if (!list.names && !list.former) return NONE;
  const canonical = new Map<string, string>();
  const live = new Map<string, string>();
  const put = (known: string, now: string, had: readonly string[]) => {
    for (const n of [known, now, ...had]) canonical.set(lower(n), known);
    if (known !== now) live.set(lower(known), now);
  };
  for (const e of STARTING_TAGS) {
    const now = list.names?.[e.id];
    const had = list.former?.[e.id];
    if (!now && !had) continue;
    put(e.ja, now?.ja ?? e.ja, had?.ja ?? []);
    put(e.en, now?.en ?? e.en, had?.en ?? []);
  }
  for (const a of list.added) {
    const id = a.id ?? (a.label !== '' ? a.label : (a.en ?? ''));
    const had = list.former?.[id];
    if (!had) continue;
    if (a.label !== '') put(a.label, a.label, had.ja ?? []);
    if (a.en) put(a.en, a.en, had.en ?? []);
  }
  if (!canonical.size) return NONE;
  return { canonical, live, version: JSON.stringify([...canonical, ...live]) };
}

let current: TagNames = NONE;
let from = '';

/** Called where the settings are read (settings.ts), so every reader of Calibre's tags follows them. */
export function useTagNames(list: TagListSetting): void {
  const key =
    list.names || list.former ? JSON.stringify([list.names, list.former, list.added]) : '';
  if (key === from) return;
  from = key;
  current = tagNamesOf(list);
}
export const currentTagNames = (): TagNames => current;

const mapped = (tags: string[], by: ReadonlyMap<string, string>): string[] => {
  if (!by.size || !tags.some((t) => by.has(lower(t)))) return tags;
  const out: string[] = [];
  const seen = new Set<string>();
  for (const t of tags) {
    const n = by.get(lower(t)) ?? t;
    if (seen.has(lower(n))) continue;
    seen.add(lower(n));
    out.push(n);
  }
  return out;
};

/** One tag read from Calibre, under the name the rules know. */
export const canonicalTag = (tag: string, names = current): string =>
  names.canonical.get(lower(tag)) ?? tag;
/** A book's tags read from Calibre, under the names the rules know (a tag's two names are one). */
export const canonicalTags = (tags: string[], names = current): string[] =>
  mapped(tags, names.canonical);
/** Adds a tag read from Calibre to a book's list, under the name the rules know, once. */
export function pushTag(tags: string[] | undefined, tag: string): void {
  if (!tags) return;
  const n = canonicalTag(tag);
  if (n === tag || !tags.includes(n)) tags.push(n);
}
/** Tags to show or write, under the user's names. */
export const liveTags = (tags: string[], names = current): string[] => mapped(tags, names.live);

/** Every name Calibre may hold for these tags, as JSON for an SQL list (`json_each`). */
export const namesJson = (...known: string[]): string =>
  JSON.stringify(known.flatMap((k) => namesInCalibre(k)));

/** A stored tag change as the lists show it: under the user's names. */
export const shownChange = <T extends { add?: string[]; remove?: string[] }>(c: T): T => ({
  ...c,
  ...(c.add ? { add: liveTags(c.add) } : {}),
  ...(c.remove ? { remove: liveTags(c.remove) } : {}),
});
/** A stored value of any field as the lists show it. */
export function shownValue(field: string, value: unknown): unknown {
  if (field !== 'tags' || !current.live.size || value === null) return value;
  if (Array.isArray(value)) return liveTags(value as string[]);
  return typeof value === 'object' ? shownChange(value as { add?: string[] }) : value;
}

/** Every name Calibre may hold for a tag the rules know by this name. */
export function namesInCalibre(known: string, names = current): string[] {
  const out = [names.live.get(lower(known)) ?? known];
  for (const [n, k] of names.canonical)
    if (lower(k) === lower(known) && !out.some((x) => lower(x) === n)) out.push(n);
  return out;
}

/**
 * A change the rules decided, as it is written to a book: added under the user's name, unless the
 * book has the tag under an earlier one (renaming books is a step of its own); taken off under
 * whichever name the book has.
 */
export function liveChange<T extends { add: string[]; remove: string[] }>(
  change: T,
  held: readonly string[],
  names = current,
): T {
  if (!names.canonical.size) return change;
  const known = (t: string) => lower(canonicalTag(t, names));
  const has = new Set(held.map(known));
  const off = new Set(change.remove.map(known));
  return {
    ...change,
    add: liveTags(
      change.add.filter((t) => !has.has(known(t)) || off.has(known(t))),
      names,
    ),
    remove: held.filter((t) => off.has(known(t))),
  };
}
