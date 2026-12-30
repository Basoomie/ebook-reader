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
  /** How many reasons show before "more": they come biggest first, and there can be dozens. */
  const FIRST = 5;
  let open = false;
  $: all = reasons.reduce((sum, r) => sum + r.n, 0);
  // The chosen reason stays in sight, also when it is a small one.
  $: shown =
    open || reasons.length <= FIRST + 1
      ? reasons
      : reasons.filter((r, i) => i < FIRST || r.id === chosen);
</script>

{#if reasons.length}
  <div class="flex flex-wrap gap-2" role="group" aria-label="Show by reason">
    {#each [{ id: '', label: 'All', n: all }, ...shown] as r (r.id)}
      <button
        type="button"
        class="c-chip max-w-full py-1 text-left"
        aria-pressed={chosen === r.id}
        on:click={() => dispatch('choose', r.id)}
      >
        {r.label} · {r.n.toLocaleString('en-US')}
      </button>
    {/each}
    {#if reasons.length > FIRST + 1}
      <button type="button" class="c-chip" aria-expanded={open} on:click={() => (open = !open)}>
        {open ? 'Fewer reasons' : `${reasons.length - shown.length} more reasons`}
      </button>
    {/if}
  </div>
{/if}
