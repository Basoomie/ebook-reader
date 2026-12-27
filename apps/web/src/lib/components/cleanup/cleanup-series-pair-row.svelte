<script lang="ts">
  /**
   * @license BSD-3-Clause
   * Copyright (c) 2026, ッツ Reader Authors
   * All rights reserved.
   */

  /**
   * One pair of "Series under two names" as a question card (the prototype's `decidePanel` card):
   * each name with its first book's cover, its books and "Open the series", why the pair has its
   * answer with the evidence, then Merge / Keep separate; after the user's choice the card reads
   * "Your choice: … · Change my choice" (without the link for a merge the server has written).
   * Each listed book keeps the links to its store pages, small, at the end of its line. Merge is not offered where two books would share a
   * number: the reason line says so.
   */
  import { createEventDispatcher } from 'svelte';
  import { pagePath } from '$lib/data/env';
  import { libraryQueryHref } from '$lib/library/format';
  import {
    pairCard,
    seriesQuery,
    type SeriesPair,
    type SeriesPairChoice
  } from '$lib/cleanup/series-pairs-text';
  import StepQuestion from './step/step-question.svelte';

  export let pair: SeriesPair;
  export let library: string | null = null;
  export let busy = false;
  /**
   * The step is On: a merge is written at once and stays (taking it back is the batch's Undo),
   * so a chosen merge shows no "Change my choice".
   */
  export let writing = true;

  const dispatch = createEventDispatcher<{
    decide: { pair: SeriesPair; choice: SeriesPairChoice };
  }>();
  const asChoice = (v: string) => v as SeriesPairChoice;

  function seriesHref(name: string): string | null {
    const q = seriesQuery(name);
    return q ? libraryQueryHref(pagePath, q) : null;
  }

  $: card = pairCard(pair, library, seriesHref);
</script>

<StepQuestion
  sides={card.sides}
  why={card.why}
  choices={card.choices}
  chosen={card.chosen}
  changeable={pair.decision?.decision !== 'merged' || !writing}
  {busy}
  testid="series-pair"
  on:choose={(e) => dispatch('decide', { pair, choice: asChoice(e.detail) })}
  on:change={() => dispatch('decide', { pair, choice: 'clear' })}
/>
