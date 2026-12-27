<script context="module" lang="ts">
  /**
   * @license BSD-3-Clause
   * Copyright (c) 2026, ッツ Reader Authors
   * All rights reserved.
   */
  import type { Writable } from 'svelte/store';

  /**
   * Where a panel's "In this run" / "In the last run" block sits (set by the panel, see
   * step-panel.svelte): "Where it stands" places itself right above it, as the prototype's
   * `stepPage` orders the blocks.
   */
  export const RUN_SLOT = 'cleanup-step-run-slot';
  export type RunSlot = Writable<HTMLElement | null>;
</script>

<script lang="ts">
  /**
   * A step's line of the daily run (the prototype's `stepPage`: "In this run" while a run works,
   * else "In the last run"): the line in the large size with its first figure in bold, and the
   * run's bar while this is the step the run is on. Without a title it is only the large line
   * (a run's report). The one drawing of the large line and its bar, for Books and Audiobooks.
   */
  import { getContext, onDestroy } from 'svelte';
  import { leadNumber } from '$lib/cleanup/run-view';
  import StepBlock from './step-block.svelte';

  export let title = '';
  export let line: string;
  /** The run's steps done, 0 to 1, while the run is on this step; null: no bar. */
  export let fraction: number | null = null;
  export let testid = '';

  const slot = title ? getContext<RunSlot | undefined>(RUN_SLOT) : undefined;
  let el: HTMLElement | null = null;
  $: if (slot && el) slot.set(el);
  onDestroy(() => slot?.set(null));
  $: parts = leadNumber(line);
</script>

{#if title}
  <div bind:this={el}>
    <StepBlock {title} {testid}>
      <p class="big">
        {#if parts.lead}<b>{parts.lead}</b>{/if}{parts.rest}
      </p>
      {#if fraction !== null}
        <div class="bar"><i style="width: {fraction * 100}%" /></div>
      {/if}
    </StepBlock>
  </div>
{:else}
  <p class="big" data-testid={testid || undefined}>
    {#if parts.lead}<b>{parts.lead}</b>{/if}{parts.rest}
  </p>
{/if}

<style>
  .big {
    margin: 0;
    font-size: 17px;
  }
  .big b {
    font-weight: 700;
  }
  .bar {
    margin-top: 10px;
    border-radius: 99px;
    height: 8px;
    overflow: hidden;
    background: var(--c-track);
  }
  .bar i {
    display: block;
    border-radius: 99px;
    height: 100%;
    background: var(--c-fill);
    transition: width 0.4s;
  }
  @media (prefers-reduced-motion: reduce) {
    .bar i {
      transition: none;
    }
  }
</style>
