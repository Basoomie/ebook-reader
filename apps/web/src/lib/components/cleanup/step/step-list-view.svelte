<script lang="ts">
  /**
   * @license BSD-3-Clause
   * Copyright (c) 2026, ッツ Reader Authors
   * All rights reserved.
   */

  /**
   * The inside of a list's panel (the prototype's `listPanel`): the filter chips of its
   * definition, its rows (the slot), and the pager. While loading, on an error and when empty
   * it says so in the rows' place.
   */
  import { createEventDispatcher } from 'svelte';
  import StepChips from './step-chips.svelte';
  import StepEmpty from './step-empty.svelte';
  import StepPager from './step-pager.svelte';

  /** The list's chips: one row per filter (none: no chips). */
  export let chips: { id: string; label: string }[][] = [];
  export let picked: string[] = [];
  /** null while the first page is loading. */
  export let total: number | null;
  export let offset = 0;
  export let pageSize = 20;
  export let error = '';
  export let emptyTitle = 'None';
  export let emptyText = 'This list is empty right now.';
  export let testid = '';

  const dispatch = createEventDispatcher<{
    pick: { row: number; id: string; value: string[] };
    page: number;
  }>();
</script>

<div data-testid={testid || undefined}>
  {#if chips.length}
    <StepChips rows={chips} bind:value={picked} on:pick={(e) => dispatch('pick', e.detail)} />
  {/if}
  {#if error}
    <p class="c-notice" role="alert">{error}</p>
  {:else if total === null}
    <p class="lv-wait">Loading…</p>
  {:else if total === 0}
    <StepEmpty title={emptyTitle} text={emptyText} />
  {:else}
    <slot />
    <StepPager {total} {offset} {pageSize} on:page={(e) => dispatch('page', e.detail)} />
  {/if}
</div>

<style>
  .lv-wait {
    color: var(--c-muted);
    font-size: 14px;
  }
</style>
