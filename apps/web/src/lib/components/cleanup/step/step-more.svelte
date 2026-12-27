<script lang="ts">
  /**
   * @license BSD-3-Clause
   * Copyright (c) 2026, ッツ Reader Authors
   * All rights reserved.
   */

  /**
   * A fold under a step's lists or at the end of its panel (the prototype's `details.tech`):
   * "More lists, for checking the cleanup’s work (N)" with list rows in the slot, or with
   * `lines` "Every number of this step (N)" as plain lines.
   */
  import { n } from '$lib/cleanup/cleanup-text';

  /** The fold's words before the count. */
  export let label = 'More lists, for checking the cleanup’s work';
  /** How many it holds; left out when null. */
  export let count: number | null = null;
  /** Plain lines (the step's numbers); the slot comes after them. */
  export let lines: string[] = [];
  export let open = false;
  export let testid = '';
</script>

<details class="sm" class:is-lists={!lines.length} bind:open data-testid={testid || undefined}>
  <summary>{label}{count === null ? '' : ` (${n(count)})`}</summary>
  {#each lines as line}<p>{line}</p>{/each}
  <slot />
</details>

<style>
  .sm {
    color: var(--c-muted);
    font-size: 13px;
  }
  .sm.is-lists {
    margin-top: 8px;
  }
  summary {
    min-height: 32px;
    color: var(--c-link);
    font-size: 14px;
    cursor: pointer;
  }
  summary:focus-visible {
    outline: 2px solid var(--c-label);
    outline-offset: 2px;
  }
  p {
    margin: 6px 0;
  }
</style>
