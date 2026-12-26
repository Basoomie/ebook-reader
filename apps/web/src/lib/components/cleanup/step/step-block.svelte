<script lang="ts">
  /**
   * @license BSD-3-Clause
   * Copyright (c) 2026, ッツ Reader Authors
   * All rights reserved.
   */

  /** One block of a step's panel: a small heading and what it holds. The same blocks, in the same order, for every step. */
  export let title: string;
  export let testid = '';
</script>

<section class="sb" data-testid={testid || undefined}>
  <h4>{title}</h4>
  <slot />
</section>

<style>
  .sb {
    display: flex;
    flex-direction: column;
    gap: 0.5rem;
  }
  h4 {
    color: var(--c-muted);
    font-size: 0.8rem;
    font-weight: 700;
    letter-spacing: 0.04em;
    text-transform: uppercase;
  }
</style>
