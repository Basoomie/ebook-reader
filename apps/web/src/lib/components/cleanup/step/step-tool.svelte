<script lang="ts">
  /**
   * @license BSD-3-Clause
   * Copyright (c) 2026, ッツ Reader Authors
   * All rights reserved.
   */

  /** An action of a step (the prototype's `.tool`): its name, what it does in a sentence or two, its button (slot). */
  export let title: string;
  export let what = '';
  export let testid = '';
</script>

<div class="tl" data-testid={testid || undefined}>
  <div>
    <b>{title}</b>
    {#if what}<p>{what}</p>{/if}
    <slot name="more" />
  </div>
  {#if $$slots.default}<div class="tl-acts"><slot /></div>{/if}
</div>

<style>
  .tl {
    display: flex;
    flex-wrap: wrap;
    align-items: center;
    justify-content: space-between;
    gap: 12px;
    margin-bottom: 8px;
    border: var(--c-border-width) solid var(--c-line);
    border-radius: 10px;
    padding: 12px;
  }
  .tl > div:first-child {
    flex: 1 1 14rem;
    min-width: 0;
  }
  .tl p {
    margin: 2px 0 0;
    color: var(--c-muted);
    font-size: 13px;
  }
  .tl-acts {
    display: flex;
    flex-wrap: wrap;
    align-items: center;
    gap: 8px;
  }
</style>
