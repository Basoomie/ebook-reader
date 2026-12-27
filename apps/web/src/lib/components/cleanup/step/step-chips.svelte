<script lang="ts">
  /**
   * @license BSD-3-Clause
   * Copyright (c) 2026, ッツ Reader Authors
   * All rights reserved.
   */

  /**
   * A list's filter chips (the prototype's `.filters`): one row per filter, one chip pressed in
   * each. The rows come from a definition, so a list has chips only where its definition has.
   */
  import { createEventDispatcher } from 'svelte';

  export let rows: { id: string; label: string }[][];
  /** The pressed chip's id of each row (default: each row's first). */
  export let value: string[] = [];
  export let disabled = false;
  export let testid = '';

  const dispatch = createEventDispatcher<{ pick: { row: number; id: string; value: string[] } }>();

  $: picked = rows.map((r, i) => value[i] ?? r[0]?.id ?? '');

  function pick(row: number, id: string) {
    if (picked[row] === id) return;
    const next = [...picked];
    next[row] = id;
    value = next;
    dispatch('pick', { row, id, value: next });
  }
</script>

{#each rows as row, i}
  {#if row.length > 1}
    <div
      class="ch"
      role="group"
      aria-label="Show"
      data-testid={testid ? `${testid}-${i}` : undefined}
    >
      {#each row as c (c.id)}
        <button
          type="button"
          class="ch-c"
          aria-pressed={picked[i] === c.id}
          {disabled}
          on:click={() => pick(i, c.id)}>{c.label}</button
        >
      {/each}
    </div>
  {/if}
{/each}

<style>
  .ch {
    display: flex;
    flex-wrap: wrap;
    gap: 6px;
    margin-bottom: 12px;
  }
  .ch-c {
    border: var(--c-border-width) solid var(--c-line-strong);
    border-radius: 99px;
    padding: 4px 12px;
    min-height: 34px;
    font-size: 13px;
    background: none;
  }
  .ch-c[aria-pressed='true'] {
    border-color: transparent;
    background: var(--c-on-bg);
    color: var(--c-on-ink);
  }
  :global(html.eink) .ch-c[aria-pressed='true'] {
    border-color: var(--c-ink);
  }
  .ch-c:focus-visible {
    outline: 2px solid var(--c-label);
    outline-offset: 2px;
  }
  @media (pointer: coarse) {
    .ch-c {
      min-height: 44px;
    }
  }
</style>
