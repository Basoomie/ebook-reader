<script lang="ts">
  /**
   * @license BSD-3-Clause
   * Copyright (c) 2026, ッツ Reader Authors
   * All rights reserved.
   */

  /**
   * The two marks of a row of "Your check of N …" (the prototype's `ROWS.spot`): Right and Wrong,
   * the pressed one tinted; pressing it again takes the mark back. Once the step is writing or has
   * written, the marks are final and the row says which one it has.
   */
  import { createEventDispatcher } from 'svelte';

  export let verdict: 'right' | 'wrong' | null | undefined = null;
  /** The server takes no more marks. */
  export let closed = false;
  export let busy = false;
  /** Prefix of the buttons' test ids ("wv" gives wv-right, wv-wrong, wv-marked). */
  export let testid = '';

  const dispatch = createEventDispatcher<{ mark: 'right' | 'wrong' }>();
</script>

{#if closed}
  <span class="lm-done" data-testid={testid ? `${testid}-marked` : undefined}
    >{verdict === 'right'
      ? 'You marked it right.'
      : verdict === 'wrong'
        ? 'You marked it wrong.'
        : 'Not marked.'}</span
  >
{:else}
  <button
    type="button"
    class="c-btn c-btn-secondary c-btn-sm"
    aria-pressed={verdict === 'right'}
    disabled={busy}
    on:click={() => dispatch('mark', 'right')}
    data-testid={testid ? `${testid}-right` : undefined}>Right</button
  >
  <button
    type="button"
    class="c-btn c-btn-secondary c-btn-sm"
    aria-pressed={verdict === 'wrong'}
    disabled={busy}
    on:click={() => dispatch('mark', 'wrong')}
    data-testid={testid ? `${testid}-wrong` : undefined}>Wrong</button
  >
{/if}

<style>
  .lm-done {
    color: var(--c-muted);
    font-size: 13px;
  }
</style>
