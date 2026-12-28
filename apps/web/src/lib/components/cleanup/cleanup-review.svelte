<script lang="ts">
  /**
   * @license BSD-3-Clause
   * Copyright (c) 2026, ッツ Reader Authors
   * All rights reserved.
   */

  /**
   * “Best guesses you can check” (the prototype's `review` panel): the values a step was not
   * sure of. Nothing waits for them. One card per value: the book with its cover, "Calibre has
   * A, the file says B", and Apply / Keep as is. An answer is sent at once; the server takes
   * the row off the list and has no way to take an answer back, so an answered card says so.
   */
  import { newestOnly } from '$lib/cleanup/list-find';
  import { onMount } from 'svelte';
  import type { CleanupApi, Proposal } from '$lib/cleanup/cleanup-api';
  import { n, rowKind } from '$lib/cleanup/cleanup-text';
  import { REVIEW_HINT, fieldEvidence, proposalTitle, reviewWhy } from '$lib/cleanup/stage2-text';
  import CopyRow from './cleanup-copy-row.svelte';
  import StepHint from './step/step-hint.svelte';
  import StepListView from './step/step-list-view.svelte';
  import StepPair from './step/step-pair.svelte';
  import StepQuestion from './step/step-question.svelte';

  export let api: CleanupApi;
  /** The line under the panel's title (read by the panel). */
  export let subtitle = '';

  const PAGE = 20;
  /** What the open list's search box asks for ('' = the whole list). */
  let finding = '';
  const newest = newestOnly();
  const CHOICES = [
    { id: 'apply', label: 'Apply' },
    { id: 'keep', label: 'Keep as is' }
  ];

  let total: number | null = null;
  let offset = 0;
  let items: Proposal[] = [];
  let error = '';
  let actionError = '';
  let busy = false;
  /** Answers given on this page (a row's id → the answer). */
  let made = new Map<number, 'apply' | 'keep'>();

  $: library = api.libraryId;
  $: subtitle = total === null ? '' : `${n(total)} in all · optional: nothing waits for these`;

  /** A page: the first 20 of the 50 the server sends from the place asked for. */
  async function load(at = 0) {
    const fresh = newest();
    error = '';
    try {
      let got = await api.finding(finding).review(at);
      // The page emptied (its last rows were answered): the page before it.
      if (got.items.length === 0 && at > 0 && got.total > 0) {
        at = Math.max(0, Math.floor((got.total - 1) / PAGE) * PAGE);
        got = await api.finding(finding).review(at);
      }
      if (!fresh()) return;
      made = new Map();
      items = got.items.slice(0, PAGE);
      total = got.total;
      offset = at;
    } catch (err) {
      if (!fresh()) return;
      error = `The list could not be loaded: ${(err as Error).message}`;
    }
  }
  onMount(() => void load());

  async function decide(item: Proposal, decision: 'apply' | 'keep') {
    busy = true;
    actionError = '';
    try {
      await api.decide(item.id, decision);
      made = new Map(made).set(item.id, decision);
    } catch (err) {
      actionError = (err as Error).message;
    } finally {
      busy = false;
    }
  }

  /** Another page: the answered rows have left the server's list, so the next one starts sooner. */
  function page(to: number) {
    void load(to > offset ? Math.max(0, to - made.size) : to);
  }

  const side = (item: Proposal) => [
    {
      title: proposalTitle(item) || `Calibre #${item.calibre_id}`,
      lines: [(fieldEvidence(item)?.authors ?? []).join(' & ')],
      library,
      calibreId: item.calibre_id
    }
  ];
  const answer = (a: 'apply' | 'keep' | undefined) =>
    a ? `Your choice: ${a === 'apply' ? 'Apply' : 'Keep as is'}.` : '';
</script>

<StepHint>{REVIEW_HINT}</StepHint>
{#if actionError}<p class="c-notice" role="alert">{actionError}</p>{/if}
<StepListView
  {total}
  {offset}
  pageSize={PAGE}
  {error}
  emptyText="No best guess waits to be checked. Pairs of copies with the same text are answered in the step “Same text in other files”."
  testid="cleanup-review"
  search={(q) => {
    finding = q;
    return load();
  }}
  on:page={(e) => page(e.detail)}
>
  {#each items as item (item.id)}
    {#if rowKind(item, item.stage) === 'field'}
      {#if made.has(item.id)}
        <StepPair
          sides={side(item)}
          why={reviewWhy(item)}
          lead={answer(made.get(item.id))}
          testid="cleanup-review-row"
        />
      {:else}
        <StepQuestion
          sides={side(item)}
          why={reviewWhy(item)}
          choices={CHOICES}
          {busy}
          testid="cleanup-review-row"
          on:choose={(e) => decide(item, e.detail === 'apply' ? 'apply' : 'keep')}
        />
      {/if}
    {:else if made.has(item.id)}
      <CopyRow {item} {library} answered testid="cleanup-review-row">
        <span>{answer(made.get(item.id))}</span>
      </CopyRow>
    {:else}
      <CopyRow {item} {library} testid="cleanup-review-row">
        {#each CHOICES as c (c.id)}
          <button
            type="button"
            class="c-btn c-btn-secondary c-btn-sm"
            disabled={busy}
            on:click={() => decide(item, c.id === 'apply' ? 'apply' : 'keep')}>{c.label}</button
          >
        {/each}
      </CopyRow>
    {/if}
  {/each}
</StepListView>
{#if error}
  <button class="c-btn c-btn-secondary c-btn-sm" on:click={() => void load(offset)}
    >Try again</button
  >
{/if}
