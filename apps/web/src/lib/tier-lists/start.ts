/**
 * @license BSD-3-Clause
 * Copyright (c) 2026, ッツ Reader Authors
 * All rights reserved.
 */

/**
 * Tier lists: make a new list (asking its name, starting ranks and unit) and open it.
 * Used by the tier lists page, a collection's header and the Library's Select mode.
 */

import { goto } from '$app/navigation';
import NewTierListDialog from '$lib/components/tier-lists/new-tier-list-dialog.svelte';
import { dialogManager } from '$lib/data/dialog-manager';
import { pagePath } from '$lib/data/env';
import { randomId } from '$lib/functions/secure-context';
import { tierListsApi } from '$lib/sync/sync-service';
import { newList, type PresetId, type TierUnit } from './tier-lists';

export function tierListHref(id: string): string {
  return `${pagePath}/tier-lists/list?id=${encodeURIComponent(id)}`;
}

/**
 * Asks, saves and opens the new list. `items` (book ids, in order) go on the shelf: a list
 * made from chosen books ranks books. Resolves to false when the dialog was closed; rejects
 * when the list can't be saved.
 */
export async function startTierList(
  options: { name?: string; items?: readonly string[] } = {}
): Promise<boolean> {
  const answer = await dialogManager.open<{ name: string; preset: PresetId; unit: TierUnit }>(
    NewTierListDialog,
    { initialName: options.name ?? '', fixedUnit: options.items ? 'book' : null }
  );
  if (!answer) return false;
  const list = newList(randomId(), { ...answer, items: options.items }, Date.now());
  await tierListsApi().save(list);
  await goto(tierListHref(list.id));
  return true;
}
