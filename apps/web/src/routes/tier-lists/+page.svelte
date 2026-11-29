<script lang="ts">
  /**
   * @license BSD-3-Clause
   * Copyright (c) 2026, ッツ Reader Authors
   * All rights reserved.
   */

  /**
   * Tier lists (2026-11-28, docs/design/tier-lists.md): your lists, last edited first, each
   * with its first covers. New tier list, Duplicate and Delete… (asks first). Opened from
   * the app menu.
   */
  import AppBottomBar from '$lib/components/app-nav/app-bottom-bar.svelte';
  import AppHeader from '$lib/components/app-nav/app-header.svelte';
  import CataloguePageHeader from '$lib/components/catalogue-page-header.svelte';
  import MessageDialog from '$lib/components/message-dialog.svelte';
  import { confirmDestructive } from '$lib/confirm/confirm';
  import { deleteTierListCopy } from '$lib/confirm/confirm-copy';
  import { pxScreen } from '$lib/css-classes';
  import { dialogManager } from '$lib/data/dialog-manager';
  import { formatPageTitle } from '$lib/functions/format-page-title';
  import { randomId } from '$lib/functions/secure-context';
  import { libraryRequestTimeoutSeconds$ } from '$lib/library/settings';
  import type { CatalogBook } from '$lib/library/types';
  import { tierListsApi } from '$lib/sync/sync-service';
  import { openTierCatalog, type TierCatalog } from '$lib/tier-lists/catalog';
  import { startTierList, tierListHref } from '$lib/tier-lists/start';
  import { allItems, duplicateList, itemCount, type TierList } from '$lib/tier-lists/tier-lists';
  import { faPlus } from '@fortawesome/free-solid-svg-icons';
  import { onMount } from 'svelte';
  import Fa from 'svelte-fa';

  const api = tierListsApi();
  const lists = api.lists;
  const PREVIEW = 8;

  let catalog: TierCatalog | null | undefined;
  let books = new Map<string, CatalogBook>();
  let previewKey = '';

  onMount(async () => {
    catalog = await openTierCatalog(Number($libraryRequestTimeoutSeconds$) || 0).catch(() => null);
  });

  $: wanted = ($lists ?? []).flatMap((l) => allItems(l).slice(0, PREVIEW));
  $: if (catalog && wanted.join(',') !== previewKey) void loadPreviews(catalog, wanted);

  async function loadPreviews(c: TierCatalog, ids: string[]) {
    previewKey = ids.join(',');
    const missing = [...new Set(ids)].filter((id) => !books.has(id));
    if (!missing.length) return;
    try {
      const found = await c.lookup(missing);
      books = new Map([...books, ...found.map((b) => [b.id, b] as const)]);
    } catch {
      // No covers: the lists are still shown.
    }
  }

  function showMessage(title: string, message: string) {
    dialogManager.dialogs$.next([{ component: MessageDialog, props: { title, message } }]);
  }

  async function create() {
    try {
      await startTierList();
    } catch (error) {
      showMessage('Not created', (error as Error).message);
    }
  }

  async function duplicate(list: TierList) {
    try {
      await api.save(duplicateList(list, randomId(), Date.now()));
    } catch (error) {
      showMessage('Not duplicated', (error as Error).message);
    }
  }

  async function remove(list: TierList) {
    if (
      !(await confirmDestructive({
        ...deleteTierListCopy(list.name),
        testid: 'tier-delete-confirm'
      }))
    )
      return;
    try {
      await api.remove(list.id);
    } catch (error) {
      showMessage('Not deleted', (error as Error).message);
    }
  }

  // Reactive, so the covers are drawn when the looked-up books arrive.
  $: thumb = (id: string): string => {
    const book = books.get(id);
    return book && catalog ? catalog.thumbnail(book.thumbnail) : '';
  };

  function plural(n: number, one: string, many: string) {
    return `${n.toLocaleString('en')} ${n === 1 ? one : many}`;
  }
</script>

<svelte:head>
  <title>{formatPageTitle('Tier lists')}</title>
</svelte:head>

<AppHeader title="Tier lists" />

<div class="{pxScreen} pb-24 pt-16 xl:pt-14" data-testid="tier-lists-page">
  <CataloguePageHeader jp="番付表" title="Tier lists">
    <button class="c-btn c-btn-primary px-4" data-testid="tier-new" on:click={create}>
      <Fa icon={faPlus} />
      New tier list
    </button>
  </CataloguePageHeader>

  {#if $lists === null}
    <p class="py-8 text-c-muted">Loading…</p>
  {:else if !$lists.length}
    <div class="py-10 text-c-muted" data-testid="tier-lists-empty">
      <p>Rank the books you've read and share the result as one picture.</p>
      <p class="mt-1">
        Make one here, or from a collection or the books you select in the Library.
      </p>
    </div>
  {:else}
    <ul class="grid grid-cols-1 gap-3 py-4 md:grid-cols-2" data-testid="tier-lists">
      {#each $lists as list (list.id)}
        <li class="c-panel flex min-w-0 flex-col gap-3 rounded p-4" data-testid="tier-list-row">
          <a
            class="c-focus flex min-w-0 flex-col gap-3"
            href={tierListHref(list.id)}
            data-testid="tier-list-open"
          >
            <span class="flex flex-wrap items-baseline justify-between gap-x-3">
              <span class="min-w-0 break-words font-mincho text-xl font-bold">{list.name}</span>
              <span class="text-sm text-c-muted">
                {plural(list.ranks.length, 'rank', 'ranks')} · {plural(
                  itemCount(list),
                  list.unit === 'series' ? 'series' : 'book',
                  list.unit === 'series' ? 'series' : 'books'
                )}
              </span>
            </span>
            {#if list.subtitle}
              <span class="-mt-2 text-sm text-c-muted">{list.subtitle}</span>
            {/if}
            <span class="flex h-[4.5rem] min-w-0 gap-1.5 overflow-hidden" aria-hidden="true">
              {#each allItems(list).slice(0, PREVIEW) as id (id)}
                <span class="c-tier-mini">
                  {#if thumb(id)}<img src={thumb(id)} alt="" loading="lazy" />{/if}
                </span>
              {/each}
            </span>
          </a>
          <span class="flex gap-2">
            <button
              class="c-btn c-btn-ghost c-btn-sm px-3"
              data-testid="tier-list-duplicate"
              on:click={() => duplicate(list)}>Duplicate</button
            >
            <button
              class="c-btn c-btn-ghost c-btn-sm px-3"
              data-testid="tier-list-delete"
              on:click={() => remove(list)}>Delete…</button
            >
          </span>
        </li>
      {/each}
    </ul>
  {/if}
</div>

<AppBottomBar />

<style>
  .c-tier-mini {
    display: block;
    width: 3rem;
    flex: none;
    aspect-ratio: 2 / 3;
    overflow: hidden;
    border-radius: 3px;
    background: var(--c-soft-bg);
  }

  .c-tier-mini img {
    width: 100%;
    height: 100%;
    object-fit: cover;
  }
</style>
