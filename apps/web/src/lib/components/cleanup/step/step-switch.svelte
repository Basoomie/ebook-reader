<script lang="ts">
  /**
   * @license BSD-3-Clause
   * Copyright (c) 2026, ッツ Reader Authors
   * All rights reserved.
   */

  /**
   * A switch (the prototype's `.modes`): each choice with the sentence saying what it does, the
   * chosen one marked. Picking asks the owner (on:pick), which keeps its own questions and
   * refusals. A choice that can't be taken yet is disabled and says why.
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
      type="button"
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
    display: grid;
    gap: 8px;
  }
  .sw-o {
    display: flex;
    gap: 12px;
    align-items: flex-start;
    border: var(--c-border-width) solid var(--c-line);
    border-radius: 10px;
    padding: 12px;
    width: 100%;
    text-align: left;
    background: var(--c-raised);
  }
  .sw-o[aria-checked='true'] {
    border-color: var(--c-fill);
    background: var(--c-on-bg);
  }
  .sw-o:disabled:not([aria-checked='true']) {
    opacity: 0.6;
  }
  .sw-o:focus-visible {
    outline: 2px solid var(--c-label);
    outline-offset: 2px;
  }
  i {
    flex: none;
    margin-top: 2px;
    width: 18px;
    height: 18px;
    border: 2px solid var(--c-line-strong);
    border-radius: 50%;
  }
  .sw-o[aria-checked='true'] i {
    border: 5px solid var(--c-fill);
  }
  span {
    min-width: 0;
  }
  b {
    display: block;
  }
  small {
    display: block;
    color: var(--c-muted);
    font-size: 13px;
  }
  .sw-why {
    color: var(--c-ink);
  }
  /* E-ink: the chosen option is a black box, so its words and ring are the colour on black. */
  :global(html.eink) .sw-o[aria-checked='true'],
  :global(html.eink) .sw-o[aria-checked='true'] small {
    color: #fff;
  }
  :global(html.eink) .sw-o[aria-checked='true'] i {
    border-color: #fff;
  }
</style>
