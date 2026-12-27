<script lang="ts">
  /**
   * @license BSD-3-Clause
   * Copyright (c) 2026, ッツ Reader Authors
   * All rights reserved.
   */

  /**
   * One of a step's lists (the prototype's `.lrow`): its name and how many it holds. It opens
   * the list in its own panel (the slot), asked for only then (on:open), with ‹ back to the
   * step. An empty list is a plain line saying "none", not a button. `need` makes it the
   * "Waiting on you" row (the prototype's `.ibx`): the count first, and what stays until then.
   */
  import { createEventDispatcher } from 'svelte';
  import { n } from '$lib/cleanup/cleanup-text';
  import StepPanel from './step-panel.svelte';

  export let name: string;
  /** How many it holds; null for a list without a count (the stores, a check's table). */
  export let count: number | null = null;
  /** The line under the opened list's title; without one it is "N entries · from the step “…”". */
  export let sub = '';
  /** The step's name, for that line. */
  export let step = '';
  /** "Waiting on you": what stays as it is until the user decides. */
  export let need = '';
  /** The opened panel's title when it is not the row's name. */
  export let panelTitle = '';
  export let testid = '';
  export let open = false;

  const dispatch = createEventDispatcher<{ open: void; close: void }>();

  function show() {
    open = true;
    dispatch('open');
  }

  $: line =
    sub ||
    [
      count === null ? '' : `${n(count)} ${count === 1 ? 'entry' : 'entries'}`,
      step ? `from the step “${step}”` : ''
    ]
      .filter(Boolean)
      .join(' · ');
</script>

{#if count === 0 && !need}
  <div class="sl is-zero" data-testid={testid || undefined}>
    <span>{name}</span><small>none</small>
  </div>
{:else if need}
  <button type="button" class="sl-need" on:click={show} data-testid={testid || undefined}>
    <b>{n(count ?? 0)}</b>
    <span><span>{name}</span><small>{need}</small></span>
  </button>
{:else}
  <button type="button" class="sl" on:click={show} data-testid={testid || undefined}>
    <span>{name}</span><small>{count === null ? '' : n(count)} ›</small>
  </button>
{/if}

{#if open}
  <StepPanel
    title={panelTitle || name}
    subtitle={line}
    testid={testid ? `${testid}-panel` : undefined}
    on:close={() => {
      open = false;
      dispatch('close');
    }}
  >
    <slot />
  </StepPanel>
{/if}

<style>
  .sl {
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 10px;
    margin-bottom: 6px;
    border: var(--c-border-width) solid var(--c-line);
    border-radius: 10px;
    padding: 10px 12px;
    min-height: 44px;
    width: 100%;
    text-align: left;
    background: var(--c-raised);
  }
  button.sl:hover,
  .sl-need:hover {
    background: var(--c-tint);
  }
  .sl small {
    flex: none;
    color: var(--c-muted);
    font-size: 13px;
    white-space: nowrap;
  }
  .sl.is-zero {
    color: var(--c-muted);
    background: none;
  }
  .sl-need {
    display: flex;
    align-items: center;
    gap: 12px;
    border: var(--c-border-width) solid var(--c-line);
    border-radius: 10px;
    padding: 12px 14px;
    min-height: 60px;
    width: 100%;
    text-align: left;
    background: var(--c-raised);
  }
  .sl-need:hover {
    border-color: var(--c-line-strong);
  }
  .sl-need > b {
    min-width: 60px;
    color: var(--c-warn);
    font-size: 20px;
    text-align: right;
    font-variant-numeric: tabular-nums;
  }
  .sl-need > span > span {
    display: block;
    font-weight: 600;
  }
  .sl-need small {
    display: block;
    color: var(--c-muted);
    font-size: 13px;
  }
  button:focus-visible {
    outline: 2px solid var(--c-label);
    outline-offset: 2px;
  }
</style>
