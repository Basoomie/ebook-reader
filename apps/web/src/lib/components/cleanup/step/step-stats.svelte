<script lang="ts">
  /**
   * @license BSD-3-Clause
   * Copyright (c) 2026, ッツ Reader Authors
   * All rights reserved.
   */

  /** A step's totals: a figure and what it counts, side by side. */
  export let items: { n: string; label: string }[];
</script>

<div class="st">
  {#each items as item (item.label)}
    <div><b>{item.n}</b><span>{item.label}</span></div>
  {/each}
</div>

<style>
  .st {
    display: flex;
    flex-wrap: wrap;
    gap: 0.5rem;
  }
  .st > div {
    display: flex;
    flex: 1 1 8rem;
    flex-direction: column;
    border: var(--c-border-width) solid var(--c-line);
    border-radius: 10px;
    padding: 0.5rem 0.75rem;
    background: var(--c-raised);
  }
  b {
    font-size: 1.25rem;
    font-variant-numeric: tabular-nums;
  }
  span {
    color: var(--c-muted);
    font-size: 0.825rem;
  }
</style>
