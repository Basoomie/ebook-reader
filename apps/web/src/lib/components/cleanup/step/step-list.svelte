<script lang="ts">
  /**
   * @license BSD-3-Clause
   * Copyright (c) 2026, ッツ Reader Authors
   * All rights reserved.
   */

  /**
   * One of a step's lists: its name and how many it holds. It opens the list in its own panel
   * (the slot), asked for only then (on:open). An empty list is a plain line saying "none".
   * `need` makes it the "Waiting on you" row: the count first, and what stays until then.
   */
  import { createEventDispatcher } from 'svelte';
  import Modal from '$lib/components/modal/modal.svelte';
  import { n } from '$lib/cleanup/cleanup-text';
  import { portal } from './portal';

  export let name: string;
  /** How many it holds; null for a list without a count (the stores, a check's table). */
  export let count: number | null = null;
  /** The line under the opened list's title. */
  export let sub = '';
  /** "Waiting on you": what stays as it is until the user decides. */
  export let need = '';
  export let testid = '';
  export let open = false;

  const dispatch = createEventDispatcher<{ open: void; close: void }>();

  function show() {
    open = true;
    dispatch('open');
  }
</script>

{#if count === 0}
  <div class="sl is-zero" data-testid={testid || undefined}>
    <span>{name}</span><small>none</small>
  </div>
{:else if need}
  <button class="sl is-need" on:click={show} data-testid={testid || undefined}>
    <b>{n(count ?? 0)}</b>
    <span><span>{name}</span><small>{need}</small></span>
  </button>
{:else}
  <button class="sl" on:click={show} data-testid={testid || undefined}>
    <span>{name}</span><small>{count === null ? '' : n(count)} ›</small>
  </button>
{/if}

{#if open}
  <div use:portal>
    <Modal
      title={name}
      subtitle={sub}
      size="xl"
      placement="side"
      testid={testid ? `${testid}-panel` : undefined}
      on:close={() => {
        open = false;
        dispatch('close');
      }}
    >
      <div class="sl-body"><slot /></div>
    </Modal>
  </div>
{/if}

<style>
  .sl {
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 0.75rem;
    border: var(--c-border-width) solid var(--c-line);
    border-radius: 10px;
    padding: 0.6rem 0.8rem;
    min-height: var(--c-btn-h, 3rem);
    width: 100%;
    text-align: left;
    background: var(--c-raised);
  }
  button.sl:hover {
    background: var(--c-tint);
  }
  .sl small {
    color: var(--c-muted);
    font-size: 0.875rem;
    white-space: nowrap;
  }
  .sl.is-zero {
    color: var(--c-muted);
    background: none;
  }
  .sl.is-need {
    justify-content: flex-start;
    border-color: var(--c-seal);
  }
  .sl.is-need > b {
    min-width: 3ch;
    font-size: 1.4rem;
    font-variant-numeric: tabular-nums;
  }
  .sl.is-need > span {
    display: flex;
    flex-direction: column;
    font-weight: 700;
  }
  .sl.is-need small {
    font-weight: 400;
    white-space: normal;
  }
  .sl-body {
    display: flex;
    flex-direction: column;
    gap: 0.75rem;
  }
</style>
