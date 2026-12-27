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
  import { createEventDispatcher, onDestroy, onMount } from 'svelte';
  import type { CleanupApi, CleanupBatch } from '$lib/cleanup/cleanup-api';
  import { batchesSubtitle, type MoveNames } from '$lib/cleanup/safety-text';
  import { STEP } from '$lib/cleanup/run-steps';
  import CleanupBatches from './cleanup-batches.svelte';
  import StepHint from './step/step-hint.svelte';

  export let api: CleanupApi;
  /** The names of the libraries books are moved to. */
  export let names: MoveNames = {};
  /** Whether this library has a daily run (the line about the batches of added books). */
  export let arrivals = true;
  /** The line under the panel's title (read by the panel). */
  export let subtitle = '';

  const PAGE = 20;
  const POLL_MS = 5000;

  const dispatch = createEventDispatcher<{ step: string }>();

  let batches: CleanupBatch[] = [];
  let total: number | null = null;
  let offset = 0;
  /** The newest batches while an older page is shown: one of them unfinished holds every Undo. */
  let newest: CleanupBatch[] | null = null;
  let error = '';
  let timer: ReturnType<typeof setTimeout> | undefined;
  let destroyed = false;

  async function refresh() {
    clearTimeout(timer);
    const at = offset;
    try {
      const [first, page] = await Promise.all([
        api.batches(0, PAGE),
        at > 0 ? api.batches(at, PAGE) : null
      ]);
      // A page asked for meanwhile has its own answer coming.
      if (at === offset) {
        const shown = page ?? first;
        batches = shown.batches;
        total = shown.total ?? first.total ?? first.batches.length;
        newest = page ? first.batches : null;
        error = '';
      }
    } catch (err) {
      error = (err as Error).message;
    }
    if (!destroyed)
      timer = setTimeout(
        () => void refresh(),
        document.visibilityState === 'hidden' ? POLL_MS * 6 : POLL_MS
      );
  }

  function page(to: number) {
    offset = Math.max(0, to);
    void refresh();
  }

  onMount(() => void refresh());
  onDestroy(() => {
    destroyed = true;
    clearTimeout(timer);
  });

  $: subtitle = batchesSubtitle(total);
</script>

<div data-testid="cleanup-batches-section">
  <StepHint>
    A batch is one group of changes written to Calibre together. Undo puts every book of the batch
    back as it was.
  </StepHint>
  {#if error}<p class="c-notice" role="alert">{error}</p>{/if}
  {#if total === null}
    {#if !error}<p class="sc-wait">Loading…</p>{/if}
  {:else}
    <CleanupBatches
      {api}
      {batches}
      {total}
      {offset}
      {newest}
      {names}
      pageSize={PAGE}
      on:changed={() => void refresh()}
      on:page={(e) => page(e.detail)}
    />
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
