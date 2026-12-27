<script lang="ts">
  /**
   * @license BSD-3-Clause
   * Copyright (c) 2026, ッツ Reader Authors
   * All rights reserved.
   */

  /**
   * One row of a store-link step's list (the prototype's `ROWS.changes` and `ROWS.spot`): the
   * book with its cover, the field, the old value struck through and the new one, where it came
   * from, and the pages outside the app it can be checked on. `decided` makes it a row of the
   * user's check: the label reads "What the step decided" and the slot holds Right / Wrong.
   */
  import { DECIDED, type ChangeRow } from '$lib/cleanup/link-steps';
  import StepChange from './step/step-change.svelte';

  export let row: ChangeRow;
  export let decided = false;
  export let testid = '';
</script>

<StepChange
  book={row.book}
  field={decided ? DECIDED : row.field}
  old={row.old}
  now={row.now}
  text={row.text}
  source={row.source}
  {testid}
>
  {#each row.links as l}
    <a class="c-link lc-a" href={l.url} target="_blank" rel="noopener noreferrer">{l.label}</a>
  {/each}
  <slot />
</StepChange>

<style>
  .lc-a {
    align-self: center;
    font-size: 13px;
    overflow-wrap: anywhere;
  }
</style>
