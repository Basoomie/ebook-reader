<script lang="ts">
  /**
   * @license BSD-3-Clause
   * Copyright (c) 2026, ッツ Reader Authors
   * All rights reserved.
   */

  /**
   * The Overview's Series figures (Started, Partway, Caught up) as a list of series, the most
   * recently read first (docs/design/library-overview.md). A series' name opens it in the
   * Library; its bar opens its books (overview-finished-dialog.svelte) on top.
   */
  import { createEventDispatcher } from 'svelte';
  import Modal from '$lib/components/modal/modal.svelte';
  import type { OverviewPartway } from '$lib/library/overview';

  export let title: string;
  export let subtitle: string;
  export let series: OverviewPartway[];
  export let hrefFor: (query: string) => string;
  export let openSeries: (s: OverviewPartway) => void;
  /** Set by dialogManager.open (no answer). */
  export let resolver: (value: undefined) => void = () => {};

  const PAGE = 60;
  const dispatch = createEventDispatcher<{ close: void }>();
  let shown = PAGE;

  function close() {
    resolver(undefined);
    dispatch('close');
  }

  function sentinel(node: HTMLElement) {
    if (typeof IntersectionObserver === 'undefined') return {};
    const io = new IntersectionObserver((entries) => {
      if (entries.some((e) => e.isIntersecting)) shown += PAGE;
    });
    io.observe(node);
    return { destroy: () => io.disconnect() };
  }
</script>

<Modal {title} {subtitle} size="md" testid="overview-series-dialog" on:close={close}>
  <div class="py-1">
    {#each series.slice(0, shown) as s (s.library + s.name)}
      <div class="ov-srow" data-testid="overview-series-row">
        <a class="ov-sname c-focus" href={hrefFor(s.query)} on:click={close}>{s.name}</a>
        <button
          type="button"
          class="ov-bar"
          aria-label="{s.finished} of {s.total} finished. Show the books of {s.name}"
          data-testid="overview-series-open"
          on:click={() => openSeries(s)}
        >
          <span class="ov-track"
            ><span
              class="ov-fill"
              style:width="{s.total ? (s.finished / s.total) * 100 : 0}%"
            /></span
          >
        </button>
        <span class="ov-of">{s.finished} of {s.total}</span>
      </div>
    {/each}
    {#if shown < series.length}
      <p class="py-4 text-center text-sm text-c-muted" use:sentinel>
        {series.length - shown} more as you scroll
      </p>
    {:else if series.length === 0}
      <p class="py-4 text-center text-sm text-c-muted">No series here.</p>
    {/if}
  </div>
</Modal>

<style>
  .ov-srow {
    display: grid;
    grid-template-columns: minmax(0, 1fr) 11.25rem 4rem;
    gap: 1rem;
    align-items: center;
    min-height: 2.875rem;
    border-bottom: 1px solid var(--c-line);
    padding: 0 0.25rem;
  }

  .ov-srow:last-of-type {
    border-bottom: 0;
  }

  .ov-sname {
    display: inline-flex;
    align-items: center;
    min-height: var(--c-btn-h-sm);
    overflow: hidden;
    color: var(--c-link);
    font-size: 0.90625rem;
    text-overflow: ellipsis;
    white-space: nowrap;
  }

  .ov-bar {
    display: flex;
    align-items: center;
    height: 2.75rem;
    border: 0;
    background: none;
    padding: 0;
    cursor: pointer;
  }

  .ov-bar:focus-visible {
    outline: 2px solid var(--c-link);
    outline-offset: 2px;
    border-radius: 0.25rem;
  }

  .ov-track {
    flex: 1;
    height: 0.625rem;
    overflow: hidden;
    border-radius: 0.1875rem;
    background-color: var(--c-track);
  }

  .ov-fill {
    display: block;
    height: 100%;
    border-radius: 0.1875rem;
    background-color: var(--c-seal);
  }

  .ov-bar:hover .ov-fill {
    filter: brightness(1.15);
  }

  .ov-of {
    color: var(--c-muted);
    font-size: 0.8125rem;
    font-variant-numeric: tabular-nums;
  }

  :global(html.eink) .ov-fill {
    background-color: #000;
  }

  @media (max-width: 640px) {
    .ov-srow {
      grid-template-columns: minmax(0, 1fr) 4rem;
      gap: 0 0.625rem;
      padding: 0.25rem;
    }

    .ov-bar {
      grid-row: 2;
      grid-column: 1 / -1;
      height: 1.75rem;
    }
  }
</style>
