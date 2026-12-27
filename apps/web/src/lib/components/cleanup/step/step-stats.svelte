<script lang="ts">
  /**
   * @license BSD-3-Clause
   * Copyright (c) 2026, ッツ Reader Authors
   * All rights reserved.
   */

  /** A step's totals (the prototype's `.stats`): a figure and what it counts, as tiles side by side. */
  export let items: { n: string; label: string }[];
</script>

<div class="st">
  {#each items as item (item.label)}
    <div><b>{item.n}</b><span>{item.label}</span></div>
  {/each}
</div>

<style>
  .st {
    display: grid;
    grid-template-columns: repeat(auto-fit, minmax(150px, 1fr));
    gap: 8px;
    margin-bottom: 8px;
  }
  .st > div {
    border: var(--c-border-width) solid var(--c-line);
    border-radius: 10px;
    padding: 8px 12px;
  }
  b {
    display: block;
    font-size: 20px;
    line-height: 1.2;
    font-variant-numeric: tabular-nums;
  }
  span {
    color: var(--c-muted);
    font-size: 13px;
  }
</style>
