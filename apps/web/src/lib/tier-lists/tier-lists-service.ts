/**
 * @license BSD-3-Clause
 * Copyright (c) 2026, ッツ Reader Authors
 * All rights reserved.
 */

/**
 * Tier lists (2026-11-28): the synced records. Reads never reject (empty on failure); a
 * save that can't be written rejects so the page can say so. Writes go to the sync engine's
 * IndexedDB mirror and outbox, so lists work offline too.
 */

import { readable, type Readable } from 'svelte/store';
import type { LocalRecord } from '$lib/sync/sync-db';
import type { SyncEngine } from '$lib/sync/sync-engine';
import { listOf, recordData, sortLists, TIER_LIST_KIND, type TierList } from './tier-lists';

export interface TierListDeps {
  getEngine(): Promise<SyncEngine>;
  warn(message: string): void;
}

function message(error: unknown) {
  return (error as Error)?.message ?? String(error);
}

export async function loadLists(deps: TierListDeps): Promise<TierList[]> {
  try {
    const engine = await deps.getEngine();
    const records = await engine.getAll(TIER_LIST_KIND);
    return sortLists(records.map(listOf).filter((l): l is TierList => l !== null));
  } catch (error) {
    deps.warn(`Tier lists: ${message(error)}`);
    return [];
  }
}

export async function loadList(id: string, deps: TierListDeps): Promise<TierList | null> {
  try {
    const record = await (await deps.getEngine()).get(TIER_LIST_KIND, id);
    return record ? listOf(record) : null;
  } catch (error) {
    deps.warn(`Tier lists: ${message(error)}`);
    return null;
  }
}

export async function saveList(list: TierList, deps: TierListDeps): Promise<void> {
  const ok = await (await deps.getEngine()).put(TIER_LIST_KIND, list.id, recordData(list));
  if (!ok) throw new Error('The tier list could not be saved on this device.');
}

export async function deleteList(id: string, deps: TierListDeps): Promise<void> {
  const ok = await (await deps.getEngine()).remove(TIER_LIST_KIND, id);
  if (!ok) throw new Error('The tier list could not be deleted.');
}

/** Calls back when a list changes here or on another device (with the changed ids). */
export async function onListsChanged(
  callback: (ids: string[], remote: boolean) => void,
  deps: TierListDeps
): Promise<() => void> {
  const engine = await deps.getEngine();
  const relevant = (r: LocalRecord) => r.kind === TIER_LIST_KIND;
  const offRemote = engine.onRemoteChange((records) => {
    const ids = records.filter(relevant).map((r) => r.id);
    if (ids.length) callback(ids, true);
  });
  const offLocal = engine.onLocalWrite((r) => {
    if (relevant(r)) callback([r.id], false);
  });
  return () => {
    offRemote();
    offLocal();
  };
}

/** Every list, last edited first, kept current. */
export function listsStore(deps: TierListDeps): Readable<TierList[] | null> {
  return readable<TierList[] | null>(null, (set) => {
    let stopped = false;
    let off: (() => void) | null = null;
    const refresh = () => {
      void loadLists(deps).then((lists) => {
        if (!stopped) set(lists);
      });
    };
    refresh();
    void onListsChanged(refresh, deps)
      .then((stop) => {
        if (stopped) stop();
        else off = stop;
      })
      .catch(() => {});
    return () => {
      stopped = true;
      off?.();
    };
  });
}
