<script lang="ts">
  /**
   * @license BSD-3-Clause
   * Copyright (c) 2026, ッツ Reader Authors
   * All rights reserved.
   */

  /**
   * Two copies side by side, Left and Right (left = the lower Calibre id), each with its cover,
   * and what the comparison found. In a list it is the prototype's `ROWS.pairs`; with `decide`
   * it is a card of the question “Same text: which copy stays?” (`DEC.pair`): Keep both /
   * Remove the left copy / Remove the right copy, then "Your choice: X · Change my choice".
   * A picture pair has the ghost button “Show the pages”.
   */
  import { createEventDispatcher } from 'svelte';
  import type { CleanupApi, PairDecision, Stage3Pair } from '$lib/cleanup/cleanup-api';
  import { PAIR_CHOICES, pairSides, pairWhy } from '$lib/cleanup/stage3-text';
  import PairPages from './cleanup-pair-pages.svelte';
  import StepPair from './step/step-pair.svelte';
  import StepQuestion from './step/step-question.svelte';

  export let pair: Stage3Pair;
  /** Show the decision buttons. */
  export let decide = false;
  export let busy = false;
  /** Shows a picture pair's pages (left out where no api is given). */
  export let api: CleanupApi | null = null;
  /** The reader library the books are of (their covers). */
  export let library: string | null = null;
  /** A choice made here since the list was read (undefined: the pair's own). */
  export let made: PairDecision | undefined = undefined;
  /**
   * The step removes copies now (its switch is On): a choice to remove a copy is carried out at
   * once and can't be taken back here, so "Change my choice" is left out for it.
   */
  export let removing = true;

  const dispatch = createEventDispatcher<{
    decide: { pair: Stage3Pair; decision: PairDecision };
  }>();

  const choose = (id: string) => dispatch('decide', { pair, decision: id as PairDecision });

  $: sides = pairSides(pair, library);
  $: why = pairWhy(pair, !decide);
  $: decision = made === undefined ? pair.decision : made === 'clear' ? null : made;
  $: chosen = decision ? (PAIR_CHOICES.find((c) => c.id === decision)?.label ?? decision) : null;
  $: pages = !!api && pair.source === 'pictures' && !!pair.pictures;
</script>

{#if decide}
  <StepQuestion
    {sides}
    {why}
    choices={PAIR_CHOICES}
    {chosen}
    changeable={decision === 'keep_both' || !removing}
    {busy}
    testid="cleanup-pair"
    on:choose={(e) => choose(e.detail)}
    on:change={() => dispatch('decide', { pair, decision: 'clear' })}
  >
    {#if pages && api}<PairPages {api} {pair} />{/if}
  </StepQuestion>
{:else if pages && api}
  <StepPair {sides} {why} testid="cleanup-pair"><PairPages {api} {pair} /></StepPair>
{:else}
  <StepPair {sides} {why} testid="cleanup-pair" />
{/if}
