<script lang="ts">
  /**
   * @license BSD-3-Clause
   * Copyright (c) 2026, ッツ Reader Authors
   * All rights reserved.
   */

  /**
   * The inside of a list's panel (the prototype's `listPanel`): the filter chips of its
   * definition, its search box, its rows (the slot), and the pager. While loading, on an error
   * and when empty it says so in the rows' place.
   *
   * The box is there once the whole list (the most it held while nothing was searched for) is
   * more than one page, and stays when a filter leaves fewer. `search` reads the list's first
   * page again for a text ('' is the whole list) inside the picked filter; the list shows
   * nothing from the search it had once its panel closes.
   */
  import { createEventDispatcher, onDestroy } from 'svelte';
  import {
    FIND_OVER,
    FIND_WAIT_MS,
    findCount,
    nothingFound,
    type FindBy
  } from '$lib/cleanup/list-find';
  import StepChips from './step-chips.svelte';
  import StepEmpty from './step-empty.svelte';
  import StepFind from './step-find.svelte';
  import StepHint from './step-hint.svelte';
  import StepPager from './step-pager.svelte';

  /** The list's chips: one row per filter (none: no chips). */
  export let chips: { id: string; label: string }[][] = [];
  export let picked: string[] = [];
  /** null while the first page is loading. */
  export let total: number | null;
  export let offset = 0;
  export let pageSize = 20;
  export let error = '';
  export let emptyTitle = 'None';
  export let emptyText = 'This list is empty right now.';
  export let testid = '';
  /** Searches the whole list; without it the list has no box (runs, checks, samples). */
  export let search: ((text: string) => Promise<unknown>) | null = null;
  export let searchBy: FindBy = 'books';
  /** A sentence above the box, there only with it. */
  export let searchHint = '';
  /** The search the list was opened with (a batch found by a book). */
  export let searched = '';
  /** Rows of the whole list, when the page knows it without asking the list. */
  export let all: number | null = null;
  /** The rows (the slot) come with their own pager. */
  export let ownPager = false;
  export let disabled = false;
  export let pagerTestid = '';

  const dispatch = createEventDispatcher<{
    pick: { row: number; id: string; value: string[] };
    page: number;
  }>();

  let text = searched;
  /** The text the shown rows were searched with. */
  let shown = searched;
  let busy = false;
  /** An answer is on its way (or the typing has not paused yet). */
  let waits = false;
  /** Rows of the whole list. */
  let whole = 0;
  let asked = 0;
  let timer: ReturnType<typeof setTimeout> | undefined;

  $: if (shown === '' && !busy && total !== null && total > whole) whole = total;
  $: if (all !== null && all > whole) whole = all;

  async function run(q: string, mine: number) {
    try {
      await search?.(q);
    } finally {
      if (mine === asked) {
        shown = q;
        busy = false;
        waits = false;
      }
    }
  }

  function find(typed: string) {
    const q = typed.trim();
    const mine = ++asked;
    clearTimeout(timer);
    if (q === shown && !waits) return;
    waits = true;
    busy = q !== '';
    if (q === '') void run(q, mine);
    else timer = setTimeout(() => void run(q, mine), FIND_WAIT_MS);
  }

  onDestroy(() => {
    clearTimeout(timer);
    asked += 1;
    if (shown !== '' || waits) void search?.('');
  });
</script>

<div data-testid={testid || undefined}>
  {#if chips.length}
    <StepChips rows={chips} bind:value={picked} on:pick={(e) => dispatch('pick', e.detail)} />
  {/if}
  {#if search && whole > FIND_OVER}
    {#if searchHint}<StepHint>{searchHint}</StepHint>{/if}
    <StepFind
      by={searchBy}
      bind:text
      found={text === '' || (error && !busy) ? '' : findCount(shown !== '', busy, total)}
      on:find={(e) => find(e.detail)}
    />
  {/if}
  {#if error}
    <p class="c-notice" role="alert">{error}</p>
  {:else if total === null}
    <p class="lv-wait">Loading…</p>
  {:else if total === 0 && shown !== ''}
    <StepEmpty
      plain
      title="Nothing found"
      text={nothingFound(searchBy, shown, chips, picked)}
      testid="list-find-none"
    />
  {:else if total === 0}
    <StepEmpty title={emptyTitle} text={emptyText} />
  {:else}
    <slot />
    <!-- The box already says how many it found. -->
    {#if !ownPager && (shown === '' || total > pageSize)}
      <StepPager
        {total}
        {offset}
        {pageSize}
        {disabled}
        testid={pagerTestid}
        on:page={(e) => dispatch('page', e.detail)}
      />
    {/if}
  {/if}
</div>

<style>
  .lv-wait {
    color: var(--c-muted);
    font-size: 14px;
  }
</style>
