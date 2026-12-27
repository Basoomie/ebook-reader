<script lang="ts">
  /**
   * @license BSD-3-Clause
   * Copyright (c) 2026, ッツ Reader Authors
   * All rights reserved.
   */

  /**
   * One block of a panel (the prototype's `.block`): a small heading in the label colour, not
   * uppercase, and what it holds. The same blocks, in the same order, for every step. Without a
   * title it is only the spacing.
   */
  export let title = '';
  export let testid = '';
</script>

<section class="sb" data-testid={testid || undefined}>
  {#if title}<h4>{title}</h4>{/if}
  <slot />
</section>

<style>
  .sb {
    margin-bottom: 22px;
  }
  h4 {
    margin: 0 0 8px;
    color: var(--c-label);
    font-size: 14px;
    font-weight: 600;
  }
  .sb :global(p) {
    margin: 0 0 8px;
  }
  .sb :global(p:last-child) {
    margin-bottom: 0;
  }
</style>
