<script lang="ts">
  /**
   * @license BSD-3-Clause
   * Copyright (c) 2026, ッツ Reader Authors
   * All rights reserved.
   */

  /**
   * A setting with a few fixed choices (Off / On, Off / Preview / On), drawn as one segmented
   * control: the chosen one is filled. The value is never changed here: `change` carries the
   * choice, and the page puts it into the settings it saves.
   */
  import { createEventDispatcher } from 'svelte';

  type Choice = { value: string | boolean; label: string };
  const OFF_ON: Choice[] = [
    { value: false, label: 'Off' },
    { value: true, label: 'On' }
  ];

  export let value: string | boolean | undefined;
  export let options: Choice[] = OFF_ON;
  /** What the choice is about, read out with it. */
  export let label: string;
  export let testid: string | undefined = undefined;

  const dispatch = createEventDispatcher<{ change: string | boolean }>();
</script>

<div
  class="cs-seg"
  role="radiogroup"
  aria-label={label}
  data-testid={testid}
  data-value={String(value)}
>
  {#each options as o (o.label)}
    <button
      type="button"
      role="radio"
      aria-checked={o.value === value}
      on:click={() => {
        if (o.value !== value) dispatch('change', o.value);
      }}>{o.label}</button
    >
  {/each}
</div>

<style>
  .cs-seg {
    display: inline-flex;
    gap: 2px;
    justify-self: start;
    padding: 3px;
    border-radius: 10px;
    background: var(--c-soft-bg);
  }
  .cs-seg button {
    min-height: 34px;
    padding: 6px 12px;
    border: 0;
    border-radius: 8px;
    background: none;
    color: var(--c-muted);
    font-size: 14px;
    font-weight: 600;
    white-space: nowrap;
  }
  .cs-seg button[aria-checked='true'] {
    background: var(--c-btn-bg);
    color: var(--c-btn-ink);
  }
  .cs-seg button:focus-visible {
    outline: 2px solid var(--c-label);
    outline-offset: 2px;
  }
  /* E-ink: the track is white, so it gets a line. */
  :global(html.eink) .cs-seg {
    border: var(--c-border-width) solid var(--c-ink);
  }
</style>
