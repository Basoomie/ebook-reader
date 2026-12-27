<script lang="ts">
  /**
   * @license BSD-3-Clause
   * Copyright (c) 2026, ッツ Reader Authors
   * All rights reserved.
   */

  /**
   * Under a list (the prototype's `.pager`): "1–20 of N" at the left with Previous and Next at
   * the right; "N in all" when the list fits on one page; nothing when it is empty.
   */
  import { createEventDispatcher } from 'svelte';
  import { n } from '$lib/cleanup/cleanup-text';

  export let total: number;
  export let offset = 0;
  export let pageSize = 20;
  export let disabled = false;
  export let testid = '';

  const dispatch = createEventDispatcher<{ page: number }>();
</script>

{#if total > pageSize}
  <div class="pg" data-testid={testid || undefined}>
    <span>{n(offset + 1)}–{n(Math.min(total, offset + pageSize))} of {n(total)}</span>
    <button
      type="button"
      class="c-btn c-btn-secondary c-btn-sm"
      disabled={disabled || offset === 0}
      on:click={() => dispatch('page', Math.max(0, offset - pageSize))}>Previous</button
    >
    <button
      type="button"
      class="c-btn c-btn-secondary c-btn-sm"
      disabled={disabled || offset + pageSize >= total}
      on:click={() => dispatch('page', offset + pageSize)}>Next</button
    >
  </div>
{:else if total > 0}
  <div class="pg" data-testid={testid || undefined}><span>{n(total)} in all</span></div>
{/if}

<style>
  .pg {
    display: flex;
    align-items: center;
    justify-content: flex-end;
    gap: 8px;
    margin: 10px 0;
    color: var(--c-muted);
    font-size: 13px;
  }
  span {
    margin-right: auto;
  }
</style>
