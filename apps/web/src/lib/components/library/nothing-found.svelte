<script lang="ts">
  /**
   * @license BSD-3-Clause
   * Copyright (c) 2026, ッツ Reader Authors
   * All rights reserved.
   */

  import { createEventDispatcher } from 'svelte';

  /** An empty list's words and, when there is one, the other search to try ("Did you mean"). */
  export let text: string;
  export let suggestion = '';
  export let href = '';
  /** Filters are ticked: offer to clear them. */
  export let clearable = false;

  const dispatch = createEventDispatcher<{ clear: void }>();
</script>

<div class="py-8 text-c-muted">
  <p>{text}</p>
  <div role="status">
    {#if suggestion}
      <p data-testid="did-you-mean">
        Did you mean
        <a class="c-link c-focus inline-block break-words py-3 font-bold underline" {href}
          >{suggestion}</a
        >?
      </p>
    {/if}
  </div>
  {#if clearable}
    <button
      type="button"
      class="c-btn c-btn-secondary mt-4 px-4"
      data-testid="nothing-clear-filters"
      on:click={() => dispatch('clear')}>Clear filters</button
    >
  {/if}
</div>
