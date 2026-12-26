<script lang="ts">
  /**
   * @license BSD-3-Clause
   * Copyright (c) 2026, ッツ Reader Authors
   * All rights reserved.
   */

  /**
   * A step's switch: each choice with what it does, the chosen one marked. Picking asks the
   * card (on:pick), which keeps its own questions and refusals.
   */
  import { createEventDispatcher } from 'svelte';

  export let label: string;
  export let value: string;
  export let options: {
    value: string;
    label: string;
    what: string;
    disabled?: boolean;
    why?: string;
  }[];
  export let busy = false;
  export let testid = '';

  const dispatch = createEventDispatcher<{ pick: string }>();
</script>

<div class="sw" role="radiogroup" aria-label={label}>
  {#each options as o (o.value)}
    <button
      class="sw-o"
      role="radio"
      aria-checked={value === o.value}
      disabled={busy || (!!o.disabled && value !== o.value)}
      on:click={() => value !== o.value && dispatch('pick', o.value)}
      data-testid={testid ? `${testid}-${o.value}` : undefined}
    >
      <i aria-hidden="true"></i>
      <span>
        <b>{o.label}</b>
        <small>{o.what}</small>
        {#if o.disabled && o.why && value !== o.value}<small class="sw-why">{o.why}</small>{/if}
      </span>
    </button>
  {/each}
</div>

<style>
  .sw {
    display: flex;
    flex-direction: column;
    gap: 0.4rem;
  }
  .sw-o {
    display: flex;
    gap: 0.65rem;
    align-items: flex-start;
    border: var(--c-border-width) solid var(--c-line);
    border-radius: 10px;
    padding: 0.6rem 0.75rem;
    min-height: var(--c-btn-h, 3rem);
    text-align: left;
    background: var(--c-raised);
  }
  .sw-o[aria-checked='true'] {
    border-color: var(--c-line-strong);
    background: var(--c-tint);
  }
  .sw-o:disabled {
    opacity: 0.6;
  }
  i {
    flex: none;
    margin-top: 0.2rem;
    width: 1rem;
    height: 1rem;
    border: 2px solid var(--c-line-strong);
    border-radius: 999px;
  }
  .sw-o[aria-checked='true'] i {
    border-color: var(--c-fill);
    background: radial-gradient(var(--c-fill) 45%, transparent 50%);
  }
  span {
    display: flex;
    flex-direction: column;
    gap: 0.1rem;
    min-width: 0;
  }
  small {
    color: var(--c-muted);
    font-size: 0.825rem;
  }
  .sw-why {
    color: var(--c-ink);
  }
</style>
