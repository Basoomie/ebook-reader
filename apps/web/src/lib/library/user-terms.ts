/**
 * @license BSD-3-Clause
 * Copyright (c) 2026, ッツ Reader Authors
 * All rights reserved.
 */

/*
 * The user's own tags as terms, in the web app (2026-12-28; tag-terms.ts `setUserTerms`).
 *
 * A tag added to "Tags you can pick" with a Japanese and an English name is one tag in the
 * Library, like the vocabulary's. The list is the server's (GET /calibre-tags). This device keeps
 * the last list it saw in localStorage, sets it when this module loads (the root layout imports
 * it, so before any page builds from the terms) and asks the server again in the background.
 *
 * A list that differs is set at once (not at the next load): nothing here redraws a page, the
 * tables made from the terms follow by themselves (filter-panel.ts, facets.ts), and the server's
 * own lists already use the new terms, so waiting would only keep the two apart.
 *
 * Nothing here may break a page: every failure leaves the terms as they were.
 */

import type { TagList } from '$lib/calibre-edit/types';
import { setUserTerms, type UserTermInput } from './tag-terms';

export const USER_TERMS_KEY = 'libraryUserTerms';

/** The tags the user added, from the server's list (their own Calibre tag patterns are not tags). */
export function userTermsOfList(list: Pick<TagList, 'groups'>): UserTermInput[] {
  const out: UserTermInput[] = [];
  for (const group of list.groups ?? []) {
    if (group.id === 'yours') continue;
    for (const tag of group.tags ?? []) {
      if (typeof tag.id !== 'string' || tag.id === '') continue;
      // A tag the app started with: only one that was renamed or moved.
      if (tag.builtIn && !tag.former && !tag.moved) continue;
      out.push({
        id: tag.id,
        group: group.id,
        ja: tag.ja ?? null,
        en: tag.en ?? null,
        ...(tag.builtIn ? { start: true } : {}),
        ...(tag.former ? { former: tag.former } : {})
      });
    }
  }
  return out.sort((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
}

type Storage = Pick<globalThis.Storage, 'getItem' | 'setItem'>;

/** The browser's storage, or null (a private window, a server render). */
function deviceStorage(): Storage | null {
  try {
    return typeof window !== 'undefined' && window.localStorage ? window.localStorage : null;
  } catch {
    return null;
  }
}

function readStored(storage: Storage | null): UserTermInput[] | null {
  try {
    const raw = storage?.getItem(USER_TERMS_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as unknown;
    return Array.isArray(parsed) ? (parsed as UserTermInput[]) : null;
  } catch {
    return null;
  }
}

/** Sets the list this device last saw. Returns whether the terms changed. */
export function applyStoredUserTerms(storage: Storage | null = deviceStorage()): boolean {
  try {
    const stored = readStored(storage);
    return stored ? setUserTerms(stored) : false;
  } catch {
    return false;
  }
}

/**
 * Sets the server's list and keeps it for the next start. Also for a page that just changed the
 * list (it has the server's answer). Returns whether the terms changed.
 */
export function applyTagList(
  list: Pick<TagList, 'groups'>,
  storage: Storage | null = deviceStorage()
): boolean {
  try {
    const terms = userTermsOfList(list);
    const text = JSON.stringify(terms);
    try {
      if (storage && storage.getItem(USER_TERMS_KEY) !== text) {
        storage.setItem(USER_TERMS_KEY, text);
      }
    } catch {
      // Storage is full or off: the list is still set for this page.
    }
    return setUserTerms(terms);
  } catch {
    return false;
  }
}

let asking: Promise<boolean> | null = null;

/**
 * Asks the server for the list (only with a connection) and sets it. One request at a time.
 * `load` gives the list or null (no connection); a failure (offline, the cleanup off) keeps the
 * list as it is.
 */
export function refreshUserTerms(
  load: () => Promise<Pick<TagList, 'groups'> | null> = loadFromServer,
  storage: Storage | null = deviceStorage()
): Promise<boolean> {
  asking ??= (async () => {
    try {
      const list = await load();
      return list ? applyTagList(list, storage) : false;
    } catch {
      return false;
    } finally {
      asking = null;
    }
  })();
  return asking;
}

async function loadFromServer(): Promise<Pick<TagList, 'groups'> | null> {
  const [{ getLibraryStore }, { CalibreEditApi }] = await Promise.all([
    import('./library-db'),
    import('$lib/calibre-edit/api')
  ]);
  const connection = await getLibraryStore().getConnection();
  if (!connection) return null;
  return new CalibreEditApi(connection.serverUrl, connection.token).tags();
}

// When the app starts: the list this device last saw, before any page reads the terms.
applyStoredUserTerms();
