<script lang="ts">
  /**
   * @license BSD-3-Clause
   * Copyright (c) 2026, ッツ Reader Authors
   * All rights reserved.
   */

  /**
   * The question "New books to look at" (the prototype's `decidePanel` with `DEC.arrive`): one
   * card per new file the run could not decide by itself, with the book or the two books, the
   * reason and the choices. A choice is sent at once and the buttons give way to "Your choice:
   * X · Change my choice"; the next run carries it out. The second chip lists the choices no run
   * has carried out yet, each of which can still be changed.
   */
  import { onMount } from 'svelte';
  import { CHOICE_LABELS, reviewCard, type ReviewCard } from '$lib/cleanup/arrivals-text';
  import type { CleanupApi } from '$lib/cleanup/cleanup-api';
  import StepHint from './step/step-hint.svelte';
  import StepListView from './step/step-list-view.svelte';
  import StepQuestion from './step/step-question.svelte';

  export let api: CleanupApi;
  /** The library the page is of (its books’ covers are asked for there). */
  export let libraryId: string | null = api.libraryId;

  const PAGE = 20;
  /** What the open list's search box asks for ('' = the whole list). */
  let finding = '';
  const CHIPS = [
    [
      { id: 'reviews', label: 'To decide' },
      { id: 'chosen', label: 'Your choices (not carried out yet)' }
    ]
  ];

  let picked = ['reviews'];
  let total: number | null = null;
  let offset = 0;
  let cards: ReviewCard[] = [];
  /** What was chosen or taken back here since the page was read (a question's id → the choice's words, null: to decide). */
  let made = new Map<number, string | null>();
  let error = '';
  let busy = false;
  let asked = 0;

  async function load(list: string, at = 0) {
    const mine = ++asked;
    error = '';
    try {
      const r = await api.finding(finding).arrivalsList(list, at, PAGE);
      if (mine !== asked) return;
      made = new Map();
      cards = r.items.map((it) => reviewCard(it, libraryId));
      total = r.total;
      offset = at;
    } catch (err) {
      if (mine === asked) error = (err as Error).message;
    }
  }

  onMount(() => void load('reviews'));

  async function send(card: ReviewCard, decision: string, words: string | null) {
    error = '';
    busy = true;
    try {
      await api.arrivalsDecide(card.id, decision);
      made = new Map(made).set(card.id, words);
    } catch (err) {
      error = (err as Error).message;
    } finally {
      busy = false;
    }
  }

  $: chosenOf = (card: ReviewCard) =>
    made.has(card.id) ? (made.get(card.id) ?? null) : card.chosen;
</script>

<StepHint>
  Each of these is a new file the run could not decide by itself. A choice is carried out by the
  next run and can be changed until then.
</StepHint>
<StepListView
  chips={CHIPS}
  bind:picked
  {total}
  {offset}
  pageSize={PAGE}
  {error}
  emptyText={picked[0] === 'chosen'
    ? 'No choice waits to be carried out.'
    : 'No new book waits for you.'}
  testid="arrivals-question"
  search={(q) => {
    finding = q;
    return load(picked[0]);
  }}
  on:pick={(e) => {
    total = null;
    void load(e.detail.id);
  }}
  on:page={(e) => void load(picked[0], e.detail)}
>
  {#each cards as card (card.id)}
    <StepQuestion
      sides={card.sides}
      lead={card.lead}
      why={card.why}
      choices={card.choices}
      chosen={chosenOf(card)}
      changeable={!(card.kind === 'add_failed' && chosenOf(card) === CHOICE_LABELS.retry)}
      {busy}
      testid="arrivals-review"
      on:choose={(e) =>
        send(card, e.detail, card.choices.find((c) => c.id === e.detail)?.label ?? e.detail)}
      on:change={() => send(card, 'clear', null)}
    />
  {/each}
</StepListView>
