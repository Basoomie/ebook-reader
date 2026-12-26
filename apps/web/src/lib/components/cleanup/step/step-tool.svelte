<script lang="ts">
  /**
   * @license BSD-3-Clause
   * Copyright (c) 2026, ッツ Reader Authors
   * All rights reserved.
   */

  /** An action of a step: what it is called, what it does in one or two sentences, its button (slot). */
  export let title: string;
  export let what = '';
</script>

<div class="tl">
  <div>
    <b>{title}</b>
    {#if what}<p>{what}</p>{/if}
    <slot name="more" />
  </div>
  <div class="tl-acts"><slot /></div>
</div>

<style>
  .tl {
    display: flex;
    flex-wrap: wrap;
    align-items: center;
    gap: 0.5rem 1rem;
    border: var(--c-border-width) solid var(--c-line);
    border-radius: 10px;
    padding: 0.65rem 0.8rem;
  }
  .tl > div:first-child {
    flex: 1 1 14rem;
    min-width: 0;
  }
  p {
    color: var(--c-muted);
    font-size: 0.875rem;
  }
  .tl-acts {
    display: flex;
    flex-wrap: wrap;
    align-items: center;
    gap: 0.5rem;
  }
</style>
