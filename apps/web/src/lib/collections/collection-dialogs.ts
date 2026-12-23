/**
 * @license BSD-3-Clause
 * Copyright (c) 2026, ッツ Reader Authors
 * All rights reserved.
 */

import CollectionActionsDialog, {
  type CollectionAction
} from '$lib/components/collections/collection-actions-dialog.svelte';
import CollectionEditDialog from '$lib/components/collections/collection-edit-dialog.svelte';
import { dialogManager, type Dialog } from '$lib/data/dialog-manager';
import { confirmDestructive } from '$lib/confirm/confirm';
import { deleteCollectionCopy } from '$lib/confirm/confirm-copy';
import type { CollectionsApi } from '$lib/sync/sync-service';
import { isPinnedToHome, setPinnedToHome } from '$lib/home/pins';
import { homeRows$ } from '$lib/home/settings';
import type { BuiltinCollection } from './builtins';
import type { AddTo, Collection, CollectionType } from './collections';

/**
 * The dialog flows shared by the Collections page and a collection's own view (WP8b):
 * new collection, the "⋯" actions, rename, change the search, delete.
 */

function ask<T>(component: Dialog['component'], props: Record<string, unknown>): Promise<T> {
  return new Promise<T>((resolve) => {
    dialogManager.dialogs$.next([{ component, props: { ...props, resolver: resolve } }]);
  });
}

/** New collection; resolves to its id, or undefined when canceled. */
export function newCollection(
  api: CollectionsApi,
  preset: { type?: CollectionType; query?: string; chooseType?: boolean } = {}
): Promise<string | undefined> {
  return ask<string | undefined>(CollectionEditDialog, {
    mode: 'new',
    type: preset.type ?? 'manual',
    query: preset.query ?? '',
    chooseType: preset.chooseType ?? true,
    save: (v: { name: string; type: CollectionType; query: string; addTo: AddTo }) =>
      api.create({
        name: v.name,
        type: v.type,
        query: v.type === 'smart' ? v.query : null,
        addTo: v.addTo
      })
  });
}

/**
 * A collection's cover rule (2026-11-21): whether its covers are blurred now, and how to
 * switch it (rejects when it could not be saved).
 */
export interface CollectionCoverRule {
  blurred: boolean;
  set(blur: boolean): Promise<void>;
}

/** The "⋯" of a built-in list (WP7b): "Pin to Home" / "Unpin from Home", and its cover rule. */
export async function builtinMenu(
  builtin: BuiltinCollection,
  cover?: CollectionCoverRule
): Promise<void> {
  const pin = { type: 'builtin', ref: builtin.id } as const;
  const action = await ask<CollectionAction | undefined>(CollectionActionsDialog, {
    name: builtin.name,
    type: 'builtin',
    pinned: isPinnedToHome(homeRows$.getValue(), pin),
    blurred: cover ? cover.blurred : null
  });
  if (action === 'pin' || action === 'unpin') setPinnedToHome(pin, action === 'pin');
  else if ((action === 'blur' || action === 'unblur') && cover) await cover.set(action === 'blur');
}

/** The "⋯" of a collection. Resolves to 'deleted' when it was deleted. */
export async function collectionMenu(
  api: CollectionsApi,
  collection: Collection,
  cover?: CollectionCoverRule
): Promise<CollectionAction | 'deleted' | undefined> {
  const pin = { type: 'collection', ref: collection.id } as const;
  const action = await ask<CollectionAction | undefined>(CollectionActionsDialog, {
    name: collection.name,
    type: collection.type,
    addTo: collection.type === 'manual' ? collection.addTo : null,
    pinned: isPinnedToHome(homeRows$.getValue(), pin),
    blurred: cover ? cover.blurred : null
  });
  if (action === 'pin' || action === 'unpin') {
    setPinnedToHome(pin, action === 'pin');
  } else if ((action === 'blur' || action === 'unblur') && cover) {
    await cover.set(action === 'blur');
  } else if (action === 'add-top' || action === 'add-bottom') {
    await api.setAddTo(collection.id, action === 'add-top' ? 'top' : 'bottom');
  } else if (action === 'rename') {
    await ask(CollectionEditDialog, {
      mode: 'rename',
      name: collection.name,
      type: collection.type,
      save: async (v: { name: string }) => {
        await api.rename(collection.id, v.name);
        return collection.id;
      }
    });
  } else if (action === 'search') {
    await ask(CollectionEditDialog, {
      mode: 'search',
      name: collection.name,
      type: 'smart',
      query: collection.query ?? '',
      save: async (v: { query: string }) => {
        await api.setQuery(collection.id, v.query);
        return collection.id;
      }
    });
  } else if (action === 'delete') {
    // WP19: the shared confirmation (same test ids as the old dialog).
    const confirmed = await confirmDestructive({
      ...deleteCollectionCopy(collection.name),
      testid: 'collection-delete-dialog',
      confirmTestid: 'collection-delete-confirm'
    });
    if (!confirmed) return undefined;
    await api.remove(collection.id);
    return 'deleted';
  }
  return action;
}
