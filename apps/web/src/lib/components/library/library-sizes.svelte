<script lang="ts">
  /**
   * @license BSD-3-Clause
   * Copyright (c) 2026, ッツ Reader Authors
   * All rights reserved.
   */

  /** The value of Settings > Data > "Library sizes" (the user's approved mock, 2026-12-27). */
  import type { LibrarySizeRow } from '$lib/library/library-sizes';

  export let sizes: LibrarySizeRow[] | 'error';
</script>

{#if sizes === 'error'}
  <p data-testid="library-sizes-error">Couldn’t read the sizes. Reload the page to try again.</p>
{:else}
  <ul>
    {#each sizes as row (row.id)}
      <li data-testid="library-size">
        <span class="name">{row.name}</span>
        <span class="size">{row.size}</span>
        <span class="detail">{row.detail || '\u00a0'}</span>
      </li>
    {/each}
  </ul>
  <p class="note">Book files in every format. Covers and Calibre’s trash aren’t counted.</p>
{/if}

<style>
  ul {
    display: grid;
    gap: 0.625rem;
  }

  li {
    display: grid;
    grid-template-columns: minmax(0, 1fr) auto;
    column-gap: 1rem;
    align-items: baseline;
  }

  .name {
    overflow-wrap: anywhere;
  }

  .size {
    text-align: right;
    font-variant-numeric: tabular-nums;
    white-space: nowrap;
  }

  .detail,
  .note {
    font-size: 0.875rem;
    line-height: 1.5;
    color: var(--c-muted);
  }

  .detail {
    grid-column: 1 / -1;
  }

  .note {
    margin-top: 0.625rem;
    line-height: 1.45;
  }

  /* The row's title stands beside the first library, not the middle of the list. */
  :global(.s-row.s-info[data-testid='library-sizes']) {
    align-items: start;
  }

  @media (min-width: 768px) {
    ul {
      gap: 0.25rem;
    }

    li {
      grid-template-columns: 8.25rem 4.25rem minmax(0, 1fr);
    }

    .detail {
      grid-column: auto;
    }
  }
</style>
