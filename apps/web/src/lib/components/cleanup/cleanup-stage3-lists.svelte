<script lang="ts">
  /**
   * @license BSD-3-Clause
   * Copyright (c) 2026, ッツ Reader Authors
   * All rights reserved.
   */

  /**
   * “Same text in other files”: the step's question and lists (the prototype's `decidePanel`
   * with `DEC.pair`, and the lists of `lists6.js`).
   * - `question`: only the question “Same text: which copy stays?”: one card per pair for
   *   review, with both books, what the comparison found and the three choices; a choice is
   *   sent at once and can be changed.
   * - otherwise: the block "Waiting on you" (the same question, opened from its row) and the
   *   block "Its lists": the copies by what became of them, the pairs by what the comparison
   *   called them, the single books, and under "More lists" the ones that only check the
   *   cleanup's work. The slot `more` adds rows to that fold (`moreCount` says how many).
   */
  import { newestOnly } from '$lib/cleanup/list-find';
  import { createEventDispatcher, onMount } from 'svelte';
  import type { CleanupApi, PairDecision, Stage3Book, Stage3Pair } from '$lib/cleanup/cleanup-api';
  import { n } from '$lib/cleanup/cleanup-text';
  import { STEP } from '$lib/cleanup/run-steps';
  import {
    BOOK_LISTS,
    copyLists,
    pairLists,
    pairQuestion,
    stage3BookLines,
    type PairListDef
  } from '$lib/cleanup/stage3-text';
  import PairRow from './cleanup-pair-row.svelte';
  import ProposalList from './cleanup-proposal-list.svelte';
  import StepBlock from './step/step-block.svelte';
  import StepBook from './step/step-book.svelte';
  import StepHint from './step/step-hint.svelte';
  import StepList from './step/step-list.svelte';
  import StepListView from './step/step-list-view.svelte';
  import StepMore from './step/step-more.svelte';

  export let api: CleanupApi;
  /** Only the question's cards (the panel names it). */
  export let question = false;
  /** The step is on Preview: what is left is listed, not removed. */
  export let preview = false;
  /**
   * The step's switch is On: a copy you chose to remove is removed at once, so that choice can
   * no longer be changed here (its batch's Undo brings the copy back). True unless told.
   */
  export let on = true;
  /** The library's copies are told by their pages. */
  export let pictures = false;
  /** Days a removed copy is kept in the safety folder; null: not known. */
  export let keepDays: number | null = null;
  /** Rows the owner adds to "More lists". */
  export let moreCount = 0;

  const dispatch = createEventDispatcher<{ changed: void }>();
  const PAGE = 20;
  /** What the open list's search box asks for ('' = the whole list). */
  let finding = '';
  const newest = newestOnly();
  const step = STEP.s3.n;

  interface Page<T> {
    total: number | null;
    /** The list's own count (not a random draw's). */
    count: number | null;
    items: T[];
    offset: number;
    error: string;
    random: boolean;
  }
  const blank = <T,>(): Page<T> => ({
    total: null,
    count: null,
    items: [],
    offset: 0,
    error: '',
    random: false
  });

  $: q = pairQuestion(pictures);
  $: pairDefs = pairLists(pictures).filter((d) => !(pictures && d.id === 'pictures'));
  $: copyDefs = copyLists(preview);
  $: library = api.libraryId;

  let review: Page<Stage3Pair> = blank();
  let pairs: Record<string, Page<Stage3Pair>> = {};
  let books: Record<string, Page<Stage3Book>> = {};
  /** Choices made here since the page was read (a pair's id → the choice; 'clear': taken back). */
  let made = new Map<number, PairDecision>();
  let busy = false;
  let actionError = '';

  const viewOf = (d: PairListDef) => (pictures && d.id === 'duplicate' ? 'pictures' : d.id);

  async function loadReview(at = 0) {
    const fresh = newest('review');
    try {
      const r = await api.finding(finding).stage3Pairs('review', { offset: at, limit: PAGE });
      if (!fresh()) return;
      made = new Map();
      review = {
        ...blank(),
        total: r.total,
        count: finding ? review.count : r.total,
        items: r.items,
        offset: at
      };
    } catch (err) {
      if (!fresh()) return;
      review = { ...review, error: (err as Error).message };
    }
  }

  async function loadPairs(d: PairListDef, at = 0) {
    const fresh = newest(d.id);
    const was = pairs[d.id] ?? blank<Stage3Pair>();
    try {
      const r = await api.finding(finding).stage3Pairs(viewOf(d), { offset: at, limit: PAGE });
      if (!fresh()) return;
      pairs = {
        ...pairs,
        [d.id]: {
          ...blank(),
          total: r.total,
          count: finding ? was.count : r.total,
          items: r.items,
          offset: at
        }
      };
    } catch (err) {
      if (!fresh()) return;
      pairs = { ...pairs, [d.id]: { ...was, error: (err as Error).message } };
    }
  }

  /** 30 pairs of the list's kind, drawn by the server. */
  async function loadRandom(d: PairListDef) {
    const fresh = newest(d.id);
    const was = pairs[d.id] ?? blank<Stage3Pair>();
    try {
      const r = await api.stage3Pairs('examples', { cls: d.random });
      if (!fresh()) return;
      pairs = {
        ...pairs,
        [d.id]: {
          ...was,
          total: r.items.length,
          items: r.items,
          offset: 0,
          error: '',
          random: true
        }
      };
    } catch (err) {
      pairs = { ...pairs, [d.id]: { ...was, error: (err as Error).message } };
    }
  }

  async function loadBooks(id: string, at = 0) {
    const fresh = newest(id);
    const was = books[id] ?? blank<Stage3Book>();
    try {
      // The server sends 50 from the place asked for; a page here is the first 20 of them.
      const r = await api.finding(finding).stage3Books(id, at);
      if (!fresh()) return;
      books = {
        ...books,
        [id]: {
          ...blank(),
          total: r.total,
          count: finding ? was.count : r.total,
          items: r.items.slice(0, PAGE),
          offset: at
        }
      };
    } catch (err) {
      if (!fresh()) return;
      books = { ...books, [id]: { ...was, error: (err as Error).message } };
    }
  }

  onMount(() => {
    void loadReview();
    if (question) return;
    for (const d of pairLists(pictures)) void loadPairs(d);
    for (const b of BOOK_LISTS) void loadBooks(b.id);
  });

  async function decide(event: CustomEvent<{ pair: Stage3Pair; decision: PairDecision }>) {
    const { pair, decision } = event.detail;
    busy = true;
    actionError = '';
    try {
      await api.decidePair(pair.id, decision);
      made = new Map(made).set(pair.id, decision);
      dispatch('changed');
    } catch (err) {
      actionError = (err as Error).message;
    } finally {
      busy = false;
    }
  }

  $: mainPairs = pairDefs.filter((d) => !d.more);
  $: morePairs = pairDefs.filter((d) => d.more);
</script>

{#if question}
  <StepHint>{q.hint}</StepHint>
  {#if actionError}<p class="c-notice" role="alert">{actionError}</p>{/if}
  <StepListView
    total={review.error ? null : review.total}
    offset={review.offset}
    pageSize={PAGE}
    error={review.error}
    emptyText="No pair waits for you."
    testid="cleanup-stage3-question"
    search={(q) => {
      finding = q;
      return loadReview();
    }}
    on:page={(e) => void loadReview(e.detail)}
  >
    {#each review.items as pair (pair.id)}
      <PairRow
        {api}
        {pair}
        {library}
        {busy}
        removing={on}
        decide
        made={made.get(pair.id)}
        on:decide={decide}
      />
    {/each}
  </StepListView>
{:else}
  {#if review.count}
    <StepBlock title="Waiting on you">
      <StepList
        name={q.title}
        count={review.count}
        need={q.until}
        sub="{n(review.count)} to decide · {q.until} · from the step “{step}”"
        testid="cleanup-stage3-need"
        on:close={() => void loadReview()}
      >
        <svelte:self {api} {pictures} question on:changed />
      </StepList>
    </StepBlock>
  {/if}

  <StepBlock title="Its lists" testid="cleanup-stage3-lists">
    {#if actionError}<p class="c-notice" role="alert">{actionError}</p>{/if}
    {#each copyDefs.slice(0, 2) as c (c.state)}
      <ProposalList
        {api}
        stage={3}
        state={c.state}
        name={c.name}
        {step}
        {keepDays}
        testid="cleanup-stage3-{c.state}"
      />
    {/each}
    {#each mainPairs as d (d.id)}
      <StepList
        name={d.name}
        count={pairs[d.id]?.count ?? null}
        {step}
        testid="cleanup-stage3-pairs-{d.id}"
        on:open={() => void loadPairs(d)}
      >
        <StepListView
          total={pairs[d.id]?.error ? null : (pairs[d.id]?.total ?? null)}
          offset={pairs[d.id]?.offset ?? 0}
          pageSize={pairs[d.id]?.random ? 30 : PAGE}
          error={pairs[d.id]?.error ?? ''}
          search={(q) => {
            finding = q;
            return loadPairs(d);
          }}
          on:page={(e) => void loadPairs(d, e.detail)}
        >
          {#each pairs[d.id]?.items ?? [] as pair (pair.id)}
            <PairRow
              {api}
              {pair}
              {library}
              {busy}
              removing={on}
              decide={!!pair.decision || made.has(pair.id)}
              made={made.get(pair.id)}
              on:decide={decide}
            />
          {/each}
        </StepListView>
        {#if d.random && !finding && (pairs[d.id]?.count ?? 0) > 30}
          <StepHint>
            {#if pairs[d.id]?.random}
              30 drawn at random.
              <button type="button" class="c-link" on:click={() => void loadPairs(d)}
                >Show the whole list</button
              >
            {:else}
              <button type="button" class="c-link" on:click={() => void loadRandom(d)}
                >Show 30 at random instead</button
              >, to check a sample by eye.
            {/if}
          </StepHint>
        {/if}
      </StepList>
    {/each}
    {#each BOOK_LISTS as b (b.id)}
      <StepList
        name={b.name}
        count={books[b.id]?.count ?? null}
        {step}
        testid="cleanup-stage3-books-{b.id}"
        on:open={() => void loadBooks(b.id)}
      >
        <StepListView
          total={books[b.id]?.error ? null : (books[b.id]?.total ?? null)}
          offset={books[b.id]?.offset ?? 0}
          pageSize={PAGE}
          error={books[b.id]?.error ?? ''}
          search={(q) => {
            finding = q;
            return loadBooks(b.id);
          }}
          on:page={(e) => void loadBooks(b.id, e.detail)}
        >
          {#each books[b.id]?.items ?? [] as book (book.calibre_id)}
            <StepBook
              card
              title={book.title ?? '(no title)'}
              lines={stage3BookLines(book)}
              {library}
              calibreId={book.calibre_id}
              testid="cleanup-stage3-book"
            />
          {/each}
        </StepListView>
      </StepList>
    {/each}
    {#each copyDefs.slice(2) as c (c.state)}
      <ProposalList
        {api}
        stage={3}
        state={c.state}
        name={c.name}
        {step}
        {keepDays}
        testid="cleanup-stage3-{c.state}"
      />
    {/each}
    <StepMore count={morePairs.length + 1 + moreCount} testid="cleanup-stage3-more">
      {#each morePairs as d (d.id)}
        <StepList
          name={d.name}
          count={pairs[d.id]?.count ?? null}
          {step}
          testid="cleanup-stage3-pairs-{d.id}"
          on:open={() => void loadPairs(d)}
        >
          {#if d.id === 'spread'}
            <StepHint>
              Copies with extra text inside the chapters (author’s notes, commentary), most first.
            </StepHint>
          {/if}
          <StepListView
            total={pairs[d.id]?.error ? null : (pairs[d.id]?.total ?? null)}
            offset={pairs[d.id]?.offset ?? 0}
            pageSize={pairs[d.id]?.random ? 30 : PAGE}
            error={pairs[d.id]?.error ?? ''}
            search={(q) => {
              finding = q;
              return loadPairs(d);
            }}
            on:page={(e) => void loadPairs(d, e.detail)}
          >
            {#each pairs[d.id]?.items ?? [] as pair (pair.id)}
              <PairRow
                {api}
                {pair}
                {library}
                {busy}
                removing={on}
                decide={!!pair.decision || made.has(pair.id)}
                made={made.get(pair.id)}
                on:decide={decide}
              />
            {/each}
          </StepListView>
          {#if d.random && !finding && (pairs[d.id]?.count ?? 0) > 30}
            <StepHint>
              {#if pairs[d.id]?.random}
                30 drawn at random.
                <button type="button" class="c-link" on:click={() => void loadPairs(d)}
                  >Show the whole list</button
                >
              {:else}
                <button type="button" class="c-link" on:click={() => void loadRandom(d)}
                  >Show 30 at random instead</button
                >, to check a sample by eye.
              {/if}
            </StepHint>
          {/if}
        </StepList>
      {/each}
      <slot name="more" />
      <ProposalList
        {api}
        stage={3}
        spot
        name="A random 30 of the removed copies, to check by eye"
        {step}
        {keepDays}
        testid="cleanup-stage3-spot"
      />
    </StepMore>
  </StepBlock>
{/if}
