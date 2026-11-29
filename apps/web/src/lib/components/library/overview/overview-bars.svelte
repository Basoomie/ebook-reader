<script lang="ts">
  import { createEventDispatcher } from 'svelte';
  import type { BarRow } from '$lib/library/overview-text';

  /**
   * The Overview's rows of two bars (docs/design/library-overview.md): the row's name opens its
   * search; each bar shows its details on hover, on tap and on keyboard focus.
   */
  export let rows: BarRow[];
  /** Column headings: the row name, then the two bars. */
  export let heads: [string, string, string];
  /** Phone captions of the two bars. */
  export let caps: [string, string] = ['Library', 'Finished'];
  export let hrefFor: (query: string) => string;
  /** Index of the row marked "your level". */
  export let mark: number | null = null;
  export let markLabel = '';
  export let testid: string;
  /** Clicking a finished bar lists its books (the popup); false offline. */
  export let canOpen = false;

  const dispatch = createEventDispatcher<{ open: number }>();
</script>

<div class="c-stats-card ov-card" data-testid={testid}>
  <div class="ov-thead" aria-hidden="true">
    <span>{heads[0]}</span><span>{heads[1]}</span><span>{heads[2]}</span>
  </div>
  {#each rows as row, i (row.label)}
    <div class="ov-row" class:ov-you={i === mark} data-testid="{testid}-row">
      <div class="ov-label">
        {#if row.query}
          <a class="c-focus" href={hrefFor(row.query)} data-testid="{testid}-link">{row.label}</a>
        {:else}
          <span>{row.label}</span>
        {/if}
        {#if i === mark}<span class="ov-you-tag">{markLabel}</span>{/if}
      </div>
      <div class="ov-cell">
        <span class="ov-cap">{caps[0]}</span>
        <span class="ov-hit" tabindex="0" role="img" aria-label={row.libTip}>
          <span class="ov-track"><span class="ov-fill ov-lib" style:width={row.libWidth} /></span>
          <span class="ov-tip" aria-hidden="true">{row.libTip}</span>
        </span>
        <span class="ov-num">{row.libText}</span>
      </div>
      <div class="ov-cell">
        <span class="ov-cap">{caps[1]}</span>
        {#if canOpen && row.finished > 0}
          <button
            type="button"
            class="ov-hit ov-open"
            aria-label="{row.finTip}. Show these books"
            data-testid="{testid}-open"
            on:click={() => dispatch('open', i)}
          >
            <span class="ov-track"><span class="ov-fill ov-fin" style:width={row.finWidth} /></span>
            <span class="ov-tip" aria-hidden="true"
              >{`${row.finTip}
Click to see them`}</span
            >
          </button>
        {:else}
          <span class="ov-hit" tabindex="0" role="img" aria-label={row.finTip}>
            <span class="ov-track"><span class="ov-fill ov-fin" style:width={row.finWidth} /></span>
            <span class="ov-tip" aria-hidden="true">{row.finTip}</span>
          </span>
        {/if}
        <span class="ov-num"
          >{row.finText}{#if row.more}<span
              class="ov-more"
              title="You read more of this than you own">▲</span
            >{/if}</span
        >
      </div>
    </div>
  {/each}
</div>

<style>
  .ov-card {
    margin-top: 0.875rem;
  }

  .ov-thead,
  .ov-row {
    display: grid;
    grid-template-columns: 11rem minmax(0, 1fr) minmax(0, 1fr);
    gap: 1.25rem 3rem;
    align-items: center;
    padding: 0 1.125rem;
  }

  .ov-thead {
    height: 2.375rem;
    border-bottom: 1px solid var(--c-line);
    color: var(--c-muted);
    font-size: 0.75rem;
    font-weight: 700;
    letter-spacing: 0.06em;
    text-transform: uppercase;
  }

  .ov-row {
    min-height: 3rem;
    border-bottom: 1px solid var(--c-line);
  }

  .ov-row:last-child {
    border-bottom: 0;
  }

  .ov-row.ov-you {
    background-color: var(--c-tint);
  }

  .ov-label {
    display: flex;
    align-items: center;
    gap: 0.5rem;
    min-width: 0;
  }

  .ov-label a {
    display: inline-flex;
    align-items: center;
    min-height: var(--c-btn-h-sm);
    overflow: hidden;
    color: var(--c-link);
    text-overflow: ellipsis;
    white-space: nowrap;
  }

  .ov-label a:hover {
    text-decoration: underline;
  }

  .ov-you-tag {
    border: 1px solid var(--c-seal);
    border-radius: 0.625rem;
    padding: 0 0.4375rem;
    color: var(--c-seal);
    font-size: 0.6875rem;
    font-weight: 700;
    line-height: 1.125rem;
    white-space: nowrap;
  }

  .ov-cell {
    display: flex;
    align-items: center;
    gap: 0.625rem;
    min-width: 0;
  }

  .ov-cap {
    display: none;
    flex: none;
    width: 5.5rem;
    color: var(--c-muted);
    font-size: 0.75rem;
  }

  .ov-hit {
    position: relative;
    display: flex;
    flex: 1;
    align-items: center;
    min-width: 0;
    height: 1.75rem;
    outline: none;
  }

  .ov-open {
    border: 0;
    background: none;
    padding: 0;
    font: inherit;
    cursor: pointer;
  }

  .ov-hit:focus-visible {
    outline: 2px solid var(--c-link);
    outline-offset: 2px;
    border-radius: 0.25rem;
  }

  .ov-track {
    flex: 1;
    min-width: 0;
    height: 0.625rem;
    overflow: hidden;
    border-radius: 0.1875rem;
    background-color: var(--c-track);
  }

  .ov-fill {
    display: block;
    height: 100%;
    border-radius: 0.1875rem;
  }

  .ov-lib {
    background-color: var(--c-fill);
  }

  .ov-fin {
    background-color: var(--c-seal);
  }

  .ov-hit:hover .ov-fill,
  .ov-hit:focus .ov-fill {
    filter: brightness(1.15);
  }

  .ov-tip {
    position: absolute;
    bottom: calc(100% + 0.375rem);
    left: 50%;
    z-index: 20;
    display: none;
    width: max-content;
    max-width: 17.5rem;
    transform: translateX(-50%);
    border-radius: 0.5rem;
    padding: 0.4375rem 0.6875rem;
    background-color: var(--c-ink);
    color: var(--c-bg);
    box-shadow: var(--c-pop-shadow);
    font-size: 0.78125rem;
    line-height: 1.45;
    white-space: pre-line;
    pointer-events: none;
  }

  .ov-hit:hover .ov-tip,
  .ov-hit:focus .ov-tip {
    display: block;
  }

  .ov-num {
    flex: none;
    width: 3.6rem;
    font-size: 0.8125rem;
    font-variant-numeric: tabular-nums;
    text-align: left;
  }

  .ov-more {
    margin-left: 0.125rem;
    color: var(--c-seal);
    font-size: 0.75rem;
    font-weight: 700;
  }

  :global(html.eink) .ov-lib {
    background-color: #888;
  }

  :global(html.eink) .ov-fin {
    background-color: #000;
  }

  @media (max-width: 640px) {
    .ov-thead {
      display: none;
    }

    .ov-row {
      grid-template-columns: minmax(0, 1fr);
      gap: 0;
      padding: 0.25rem 0.875rem 0.5rem;
    }

    .ov-cap {
      display: block;
    }

    .ov-tip {
      max-width: 15rem;
    }
  }
</style>
