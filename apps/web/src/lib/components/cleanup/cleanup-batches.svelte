<script lang="ts">
  /**
   * @license BSD-3-Clause
   * Copyright (c) 2026, ッツ Reader Authors
   * All rights reserved.
   */

  /**
   * The batches the sidecar applied (WP20a), newest first, each with its items on request
   * and an Undo (asks first). Undo makes an undo batch the sidecar works through.
   * The list is a page of all batches (`total`, from `offset`); the parent loads the page asked
   * for with `page`. An opened batch shows 200 of its items at a time.
   */
  import { createEventDispatcher } from 'svelte';
  import type { CleanupApi, CleanupBatch, Proposal } from '$lib/cleanup/cleanup-api';
  import {
    batchCountsText,
    batchKindText,
    batchStateText,
    canUndo,
    listsFields,
    n,
    rowKind,
    writesFields
  } from '$lib/cleanup/cleanup-text';
  import { confirmDestructive } from '$lib/confirm/confirm';
  import {
    undoCleanupBatchCopy,
    undoFileMetadataBatchCopy,
    undoOnlineSourcesBatchCopy,
    undoGenresTagsBatchCopy,
    undoMoveBatchCopy,
    undoFormatsBatchCopy
  } from '$lib/confirm/confirm-copy';
  import { formatWhen } from '$lib/notes/notes-format';
  import CopyRow from './cleanup-copy-row.svelte';
  import FieldRow from './cleanup-field-row.svelte';

  export let api: CleanupApi;

  /** Manga part A: a move item's title (its evidence) and state, as the move card names them. */
  function moveItemTitle(item: Proposal): string {
    const ev = item.evidence as { title?: string } | null;
    return ev?.title ?? `Calibre #${item.calibre_id}`;
  }
  const MOVE_ITEM_STATES: Record<string, string> = {
    pending: 'Waiting',
    verified: 'Checked',
    exported: 'Saved to the quarantine',
    tagged: 'Added to the manga library and checked',
    removed: 'Moved',
    restored: 'Moved back',
    skipped: 'Skipped',
    failed: 'Failed'
  };
  const moveItemState = (s: string) => MOVE_ITEM_STATES[s] ?? s;
  // Books without an EPUB (stage 12): an EPUB added to its book, or a copy folded into its twin.
  const FORMAT_ITEM_STATES: Record<string, string> = {
    pending: 'Waiting',
    verified: 'Checked',
    exported: 'Copy saved to the quarantine',
    tagged: 'Its file and tags given to the EPUB book',
    written: 'EPUB added',
    removed: 'Copy folded into its EPUB book',
    restored: 'Taken back',
    skipped: 'Skipped',
    failed: 'Failed'
  };
  const itemState = (stage: number, s: string) =>
    stage === 12 ? (FORMAT_ITEM_STATES[s] ?? s) : moveItemState(s);
  export let batches: CleanupBatch[] = [];
  /** How many batches there are in all, and where the shown page starts. */
  export let total: number | null = null;
  export let offset = 0;
  /** The newest batches when another page is shown: an unfinished batch there holds every Undo. */
  export let newest: CleanupBatch[] | null = null;

  const PAGE = 100;
  const ITEMS_PAGE = 200;

  const dispatch = createEventDispatcher<{ changed: void; page: number }>();

  $: all = total ?? batches.length;
  $: busyList = newest ? [...newest, ...batches] : batches;

  let open: string | null = null;
  let items: (Proposal & { state: string })[] = [];
  let openStage = 1;
  let itemsOffset = 0;
  let itemsLoading = false;
  let itemsError = '';
  let undoError = '';

  async function loadItems(batch: CleanupBatch, from: number) {
    itemsLoading = true;
    itemsError = '';
    try {
      const got = (await api.batch(batch.id, from)).items as (Proposal & { state: string })[];
      if (open !== batch.id) return;
      items = got;
      itemsOffset = from;
    } catch (err) {
      if (open === batch.id) itemsError = (err as Error).message;
    } finally {
      if (open === batch.id) itemsLoading = false;
    }
  }

  async function toggle(batch: CleanupBatch) {
    if (open === batch.id) {
      open = null;
      return;
    }
    open = batch.id;
    openStage = batch.stage;
    items = [];
    itemsOffset = 0;
    await loadItems(batch, 0);
  }

  async function undo(batch: CleanupBatch) {
    undoError = '';
    const count =
      (batch.stage === 12
        ? (batch.counts?.written ?? 0) + (batch.counts?.removed ?? 0)
        : writesFields(batch)
          ? batch.counts?.written
          : batch.counts?.removed) ?? batch.itemCount;
    const copy =
      batch.stage === 5
        ? undoGenresTagsBatchCopy(count)
        : batch.stage === 11
          ? undoMoveBatchCopy(count)
          : batch.stage === 12
            ? undoFormatsBatchCopy(count)
            : batch.stage === 4
              ? undoOnlineSourcesBatchCopy(count)
              : batch.stage === 2
                ? undoFileMetadataBatchCopy(count)
                : undoCleanupBatchCopy(count);
    if (!(await confirmDestructive({ ...copy, testid: 'cleanup-undo-confirm' }))) {
      return;
    }
    try {
      await api.undo(batch.id);
      dispatch('changed');
    } catch (err) {
      undoError = (err as Error).message;
    }
  }
</script>

{#if undoError}<p class="c-notice font-bold" role="alert">{undoError}</p>{/if}
{#if batches.length === 0}
  <p class="text-sm text-c-muted">
    {all > 0 ? 'No batches on this page.' : 'No batches yet.'}
  </p>
  {#if offset > 0}
    <div class="flex gap-2">
      <button
        class="c-btn c-btn-secondary"
        data-testid="cleanup-batches-newer"
        on:click={() => dispatch('page', Math.max(0, offset - PAGE))}>Newer</button
      >
    </div>
  {/if}
{:else}
  {#if all > batches.length}
    <p class="text-sm text-c-muted" data-testid="cleanup-batches-range">
      {n(offset + 1)}–{n(offset + batches.length)} of {n(all)}, newest first
    </p>
  {/if}
  <ul class="flex flex-col gap-3" data-testid="cleanup-batches">
    {#each batches as batch (batch.id)}
      <li class="c-tile flex flex-col gap-2 rounded p-3" data-testid="cleanup-batch">
        <div class="flex flex-wrap items-center justify-between gap-2">
          <div class="flex flex-col">
            <span class="font-bold">{batchKindText(batch)} · {batchStateText(batch)}</span>
            <span class="text-sm text-c-muted">
              {formatWhen(batch.createdAt)} · {batchCountsText(batch)}
              {#if batch.error}· {batch.error}{/if}
            </span>
            {#if batch.kind === 'apply'}
              <details class="text-sm text-c-muted">
                <summary class="cursor-pointer">Where its safety copy is</summary>
                <span class="break-all">calibre-quarantine/{batch.id}/</span>
              </details>
            {/if}
          </div>
          <div class="flex flex-wrap gap-2">
            <button
              class="c-btn c-btn-ghost"
              on:click={() => toggle(batch)}
              aria-expanded={open === batch.id}
            >
              {open === batch.id ? 'Hide' : 'Show'}
              {listsFields(batch)
                ? 'changes'
                : batch.stage === 11 || batch.stage === 12
                  ? 'books'
                  : 'copies'}
            </button>
            {#if canUndo(batch, busyList)}
              <button
                class="c-btn c-btn-secondary"
                on:click={() => undo(batch)}
                data-testid="cleanup-undo"
              >
                Undo
              </button>
            {/if}
          </div>
        </div>
        {#if open === batch.id}
          {#if itemsError}
            <p class="c-notice" role="alert">{itemsError}</p>
          {:else if items.length === 0}
            <p class="text-sm text-c-muted" data-testid="cleanup-batch-empty">
              {itemsLoading
                ? 'Loading…'
                : itemsOffset > 0
                  ? 'Nothing on this page.'
                  : 'This batch has nothing in it.'}
            </p>
          {:else}
            {#if batch.itemCount > items.length || itemsOffset > 0}
              <p class="text-sm text-c-muted" data-testid="cleanup-batch-range">
                {n(itemsOffset + 1)}–{n(itemsOffset + items.length)} of {n(batch.itemCount)}
              </p>
            {/if}
            <ul class="flex flex-col gap-2">
              {#each items as item (item.id)}
                {#if rowKind(item, openStage) === 'field'}
                  <FieldRow {item} state={item.state} detail={item.detail ?? null} />
                {:else if openStage === 11 || openStage === 12}
                  <!-- Manga part A: a moved book (its title, the state, and why it failed). -->
                  <li
                    class="c-tile flex flex-col gap-1 rounded p-3 text-sm"
                    data-testid="move-item"
                  >
                    <span class="font-bold">{moveItemTitle(item)}</span>
                    <span class="text-c-muted"
                      >Calibre #{item.calibre_id} · {itemState(openStage, item.state)}</span
                    >
                    {#if item.detail}<span>{item.detail}</span>{/if}
                  </li>
                {:else}
                  <CopyRow {item} state={item.state} stage={openStage} />
                {/if}
              {/each}
            </ul>
          {/if}
          {#if !itemsError && (itemsOffset > 0 || batch.itemCount > itemsOffset + items.length)}
            <div class="flex gap-2">
              <button
                class="c-btn c-btn-secondary c-btn-sm"
                disabled={itemsLoading || itemsOffset === 0}
                on:click={() => loadItems(batch, Math.max(0, itemsOffset - ITEMS_PAGE))}
                >Previous</button
              >
              <button
                class="c-btn c-btn-secondary c-btn-sm"
                disabled={itemsLoading ||
                  items.length === 0 ||
                  itemsOffset + items.length >= batch.itemCount}
                on:click={() => loadItems(batch, itemsOffset + ITEMS_PAGE)}>Next</button
              >
            </div>
          {/if}
        {/if}
      </li>
    {/each}
  </ul>
  {#if all > batches.length}
    <div class="flex gap-2">
      <button
        class="c-btn c-btn-secondary"
        disabled={offset === 0}
        data-testid="cleanup-batches-newer"
        on:click={() => dispatch('page', Math.max(0, offset - PAGE))}>Newer</button
      >
      <button
        class="c-btn c-btn-secondary"
        disabled={offset + batches.length >= all}
        data-testid="cleanup-batches-older"
        on:click={() => dispatch('page', offset + PAGE)}>Older</button
      >
    </div>
  {/if}
{/if}
