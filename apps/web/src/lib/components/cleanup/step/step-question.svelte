<script lang="ts">
  /**
   * @license BSD-3-Clause
   * Copyright (c) 2026, ッツ Reader Authors
   * All rights reserved.
   */

  /**
   * One question for the user (a card of the prototype's `decidePanel`): the book or the two
   * books, the reason, and a button per choice. Once a choice is made the buttons give way to
   * "Your choice: X · Change my choice" (`chosen` is the choice's words; null: not chosen).
   * Extra buttons that decide nothing (Play the start, Show the pages) go in the slot.
   */
  import { createEventDispatcher } from 'svelte';
  import StepPair from './step-pair.svelte';
  import type { BookSide, Choice } from './step-types';

  export let sides: BookSide[];
  export let why = '';
  export let lead = '';
  export let choices: Choice[];
  export let chosen: string | null = null;
  /** The link that takes the choice back. */
  export let changeLabel = 'Change my choice';
  export let busy = false;
  export let testid = '';

  const dispatch = createEventDispatcher<{ choose: string; change: void }>();
</script>

<StepPair {sides} {why} {lead} {testid}>
  {#if chosen !== null}
    <span class="q-chose" data-testid={testid ? `${testid}-chosen` : undefined}
      >Your choice: {chosen} ·
      <button type="button" class="c-link" disabled={busy} on:click={() => dispatch('change')}
        >{changeLabel}</button
      ></span
    >
  {:else}
    {#each choices as c (c.id)}
      <button
        type="button"
        class="c-btn c-btn-secondary c-btn-sm"
        disabled={busy}
        on:click={() => dispatch('choose', c.id)}>{c.label}</button
      >
    {/each}
    <slot />
  {/if}
</StepPair>

<style>
  .q-chose {
    color: var(--c-ok);
    font-size: 14px;
    font-weight: 600;
  }
  .q-chose button {
    font-weight: 400;
    text-decoration: underline;
    text-underline-offset: 3px;
  }
</style>
