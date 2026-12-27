<script lang="ts">
  /**
   * @license BSD-3-Clause
   * Copyright (c) 2026, ッツ Reader Authors
   * All rights reserved.
   */

  /**
   * "Changes made" (the prototype's `SAFE.changes`): every batch written to Calibre, 20 to a
   * page, kept fresh while the panel is open so a batch being written shows its state. The
   * batches that added new books are a list of the step "Add the books" (`on:step`).
   */
  import { FIND_OVER, newestOnly } from '$lib/cleanup/list-find';
  import { createEventDispatcher, onDestroy, onMount } from 'svelte';
  import type { CleanupApi, CleanupBatch } from '$lib/cleanup/cleanup-api';
  import { batchesSubtitle, type MoveNames } from '$lib/cleanup/safety-text';
  import { STEP } from '$lib/cleanup/run-steps';
  import CleanupBatches from './cleanup-batches.svelte';
  import StepHint from './step/step-hint.svelte';
  import StepListView from './step/step-list-view.svelte';

  export let api: CleanupApi;
  /** The names of the libraries books are moved to. */
  export let names: MoveNames = {};
  /** Whether this library has a daily run (the line about the batches of added books). */
  export let arrivals = true;
  /** The line under the panel's title (read by the panel). */
  export let subtitle = '';

  const PAGE = 20;
  /** What the open list's search box asks for ('' = the whole list). */
  let finding = '';
  const newest = newestOnly();
  const POLL_MS = 5000;

  const dispatch = createEventDispatcher<{ step: string }>();

  let batches: CleanupBatch[] = [];
  let total: number | null = null;
  /** Every batch, whatever is searched for. */
  let all: number | null = null;
  let offset = 0;
  /** The newest batches while an older page is shown: one of them unfinished holds every Undo. */
  let newestPage: CleanupBatch[] | null = null;
  let error = '';
  let timer: ReturnType<typeof setTimeout> | undefined;
  let destroyed = false;

  async function refresh() {
    clearTimeout(timer);
    const at = offset;
    const fresh = newest();
    try {
      const [first, page] = await Promise.all([
        api.batches(0, PAGE),
        at > 0 || finding ? api.finding(finding).batches(at, PAGE) : null
      ]);
      // A page asked for meanwhile has its own answer coming.
      if (at === offset && fresh()) {
        const shown = page ?? first;
        batches = shown.batches;
        total = shown.total ?? first.total ?? first.batches.length;
        all = first.total ?? first.batches.length;
        newestPage = page ? first.batches : null;
        error = '';
      }
    } catch (err) {
      if (fresh()) error = (err as Error).message;
    }
    if (!destroyed)
      timer = setTimeout(
        () => void refresh(),
        document.visibilityState === 'hidden' ? POLL_MS * 6 : POLL_MS
      );
  }

  function page(to: number) {
    offset = Math.max(0, to);
    return refresh();
  }

  onMount(() => void refresh());
  onDestroy(() => {
    destroyed = true;
    clearTimeout(timer);
  });

  $: subtitle = batchesSubtitle(all);
</script>

<div data-testid="cleanup-batches-section">
  <StepHint>
    A batch is one group of changes written to Calibre together. Undo puts every book of the batch
    back as it was.{(all ?? 0) > FIND_OVER
      ? ' Search for a book to see every batch that changed it.'
      : ''}
  </StepHint>
  {#if error}<p class="c-notice" role="alert">{error}</p>{/if}
  {#if total === null}
    {#if !error}<p class="sc-wait">Loading…</p>{/if}
  {:else}
    <StepListView
      {total}
      {all}
      pageSize={PAGE}
      ownPager
      emptyText="No batch has been written yet."
      search={(q) => {
        finding = q;
        return page(0);
      }}
    >
      <CleanupBatches
        {api}
        {batches}
        {total}
        {offset}
        newest={newestPage}
        searched={finding}
        {names}
        pageSize={PAGE}
        on:changed={() => void refresh()}
        on:page={(e) => void page(e.detail)}
      />
    </StepListView>
  {/if}
  {#if arrivals}
    <StepHint>
      The batches that added new books are listed, with their Undo, in the step “{STEP.add?.n ??
        'Add the books'}”:
      <button type="button" class="c-link" on:click={() => dispatch('step', 'add')}
        >open that step</button
      >.
    </StepHint>
  {/if}
</div>

<style>
  .sc-wait {
    color: var(--c-muted);
    font-size: 14px;
  }
</style>
