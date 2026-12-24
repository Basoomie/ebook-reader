<script lang="ts">
  /**
   * @license BSD-3-Clause
   * Copyright (c) 2026, ッツ Reader Authors
   * All rights reserved.
   */

  /** Under "can't be done for this language": the way out when the book's language is wrong. */
  import { createEventDispatcher } from 'svelte';

  export let language: string;
  /** Edit details can be opened for this book now. */
  export let canEdit: boolean;

  const dispatch = createEventDispatcher<{ edit: void }>();
</script>

{#if canEdit}
  <button
    class="c-link min-h-[2.75rem]"
    data-testid="audio-set-language"
    on:click={() => dispatch('edit')}
  >
    Not {language}? Set the book's language
  </button>
{:else}
  <p class="text-c-muted">Not {language}? Open the book and set its language in the reader.</p>
{/if}
