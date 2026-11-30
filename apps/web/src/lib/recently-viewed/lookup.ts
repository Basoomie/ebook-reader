/**
 * @license BSD-3-Clause
 * Copyright (c) 2026, ッツ Reader Authors
 * All rights reserved.
 */

import type { GroupListQuery } from '$lib/library/api';
import type { CatalogBook, CatalogGroup, CatalogGroupPage } from '$lib/library/types';
import type { ViewedEntry, ViewedGroup, ViewedGroupBy } from './recently-viewed';

/** The lookup takes at most this many ids per request. */
const LOOKUP_BATCH = 200;

/**
 * Recently viewed: the catalog's cards of the given books, in the given order. Books the
 * library no longer has (or hides) are left out.
 */
export async function lookupInOrder(
  source: { lookup(ids: readonly string[]): Promise<{ books: CatalogBook[] }> },
  ids: readonly string[]
): Promise<CatalogBook[]> {
  const byId = new Map<string, CatalogBook>();
  for (let i = 0; i < ids.length; i += LOOKUP_BATCH) {
    const { books } = await source.lookup(ids.slice(i, i + LOOKUP_BATCH));
    for (const book of books) byId.set(book.id, book);
  }
  return ids.map((id) => byId.get(id)).filter((b): b is CatalogBook => !!b);
}

/** One card of Recently viewed: a book, or a series, author or tag (part 2, 2026-11-30). */
export type ViewedItem =
  | { entry: ViewedEntry; book: CatalogBook; group?: undefined }
  | { entry: ViewedEntry; group: CatalogGroup; book?: undefined };

/** At most this many names per group request (the server's MAX_GROUP_NAMES). */
const GROUP_NAMES_BATCH = 100;
/** And at most about this much of the address (a name of kanji is 9 characters per one). */
const GROUP_NAMES_CHARS = 4000;

/** Names in requests small enough for one address each. */
function nameBatches(names: readonly string[]): string[][] {
  const out: string[][] = [];
  let batch: string[] = [];
  let chars = 0;
  for (const name of names) {
    const size = encodeURIComponent(name).length + 7;
    if (batch.length && (batch.length >= GROUP_NAMES_BATCH || chars + size > GROUP_NAMES_CHARS)) {
      out.push(batch);
      batch = [];
      chars = 0;
    }
    batch.push(name);
    chars += size;
  }
  if (batch.length) out.push(batch);
  return out;
}

/**
 * The cards of viewed entries, in their order: books from the lookup, series, authors and
 * tags from the group list by exact name (one request per kind and library, more for many
 * names). What the library no longer has (or hides) is left out.
 */
export async function lookupViewed(
  source: {
    lookup(ids: readonly string[]): Promise<{ books: CatalogBook[] }>;
    groups(query: GroupListQuery): Promise<CatalogGroupPage>;
  },
  entries: readonly ViewedEntry[]
): Promise<ViewedItem[]> {
  const bookIds = entries.filter((e) => !e.group).map((e) => e.id);
  const books = new Map((await lookupInOrder(source, bookIds)).map((b) => [b.id, b]));
  // Asked per kind and library.
  const asks = new Map<string, { by: ViewedGroupBy; library: string; names: Set<string> }>();
  for (const e of entries) {
    if (!e.group) continue;
    const key = `${e.group.by}\n${e.group.library}`;
    const ask = asks.get(key) ?? { by: e.group.by, library: e.group.library, names: new Set() };
    ask.names.add(e.group.name);
    asks.set(key, ask);
  }
  const groups = new Map<string, CatalogGroup>();
  await Promise.all(
    [...asks.values()].map(async (ask) => {
      for (const names of nameBatches([...ask.names])) {
        const page = await source.groups({
          by: ask.by,
          library: ask.library || undefined,
          names,
          limit: names.length
        });
        for (const g of page.groups) {
          if (g.name !== null) groups.set(`${ask.by}\n${ask.library}\n${g.name}`, g);
        }
      }
    })
  );
  const out: ViewedItem[] = [];
  for (const entry of entries) {
    if (entry.group) {
      const { by, library, name } = entry.group;
      const group = groups.get(`${by}\n${library}\n${name}`);
      if (group) out.push({ entry, group });
    } else {
      const book = books.get(entry.id);
      if (book) out.push({ entry, book });
    }
  }
  return out;
}

/** The address of a viewed series, author or tag: its page in the Library. */
export function viewedGroupHref(base: string, group: ViewedGroup): string {
  const params = new URLSearchParams();
  params.set('tab', group.by === 'series' ? 'series' : group.by === 'author' ? 'authors' : 'tags');
  params.set('group', group.name);
  // Always given ('' = every library), so the device's own library filter doesn't apply.
  params.set('lib', group.library);
  return `${base}/library?${params.toString()}`;
}
