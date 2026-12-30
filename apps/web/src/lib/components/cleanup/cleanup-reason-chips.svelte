<script lang="ts">
  /**
   * @license BSD-3-Clause
   * Copyright (c) 2026, ッツ Reader Authors
   * All rights reserved.
   */

  /** The filter chips of "Copies of books you have": one per reason, with how many. */
  import { createEventDispatcher } from 'svelte';
  import type { CopyReason } from '$lib/cleanup/cleanup-api';

  export let reasons: CopyReason[] = [];
  /** The reason shown ('' = all). */
  export let chosen = '';

  const dispatch = createEventDispatcher<{ choose: string }>();
  $: all = reasons.reduce((sum, r) => sum + r.n, 0);
</script>

{#if reasons.length}
  <div class="flex flex-wrap gap-2" role="group" aria-label="Show by reason">
    {#each [{ id: '', label: 'All', n: all }, ...reasons] as r (r.id)}
      <button
        type="button"
        class="c-chip"
        aria-pressed={chosen === r.id}
        on:click={() => dispatch('choose', r.id)}
      >
        {r.label} · {r.n.toLocaleString('en-US')}
      </button>
    {/each}
  </div>
{/if}
