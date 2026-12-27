<script lang="ts">
  /**
   * @license BSD-3-Clause
   * Copyright (c) 2026, ッツ Reader Authors
   * All rights reserved.
   */

  /**
   * One id that no record settles, in "Ids no record settles, never changed": the books that
   * hold it side by side with their covers, the id with what its record says, and its page.
   */
  import { sidUnsettled, type SidGroup } from '$lib/cleanup/shared-ids-text';
  import StepPair from './step/step-pair.svelte';

  export let g: SidGroup;
  export let library: string | null = null;

  $: row = sidUnsettled(g, library);
</script>

<StepPair sides={row.sides} why={row.why} testid="sid-group">
  {#each row.links as l (l.url)}
    <a class="c-link sg-a" href={l.url} target="_blank" rel="noopener noreferrer">{l.label}</a>
  {/each}
</StepPair>

<style>
  .sg-a {
    font-size: 13px;
    overflow-wrap: anywhere;
  }
</style>
