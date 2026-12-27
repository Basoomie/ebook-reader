<script lang="ts">
  /**
   * @license BSD-3-Clause
   * Copyright (c) 2026, ッツ Reader Authors
   * All rights reserved.
   */

  /**
   * "Where it stands" of a step's panel (the prototype's `workBlock`): shown only while the step
   * works over the whole library. One line per piece of work, "what it is doing · how far ·
   * time left", with its bar; `text` is a sentence saying what it waits for, when it waits.
   *
   * The prototype's order is "Where it stands", then "In this run" / "In the last run": in a
   * panel that shows the run's block (step/step-run.svelte) this block places itself right above
   * it, wherever the step's own component draws it.
   */
  import { getContext } from 'svelte';
  import type { ProgressBar } from '$lib/cleanup/cleanup-text';
  import StepBlock from './step/step-block.svelte';
  import { RUN_SLOT, type RunSlot } from './step/step-run.svelte';

  export let bars: ProgressBar[] = [];
  export let text = '';
  export let title = 'Where it stands';
  export let testid = '';

  // Only the step's own "Where it stands" moves; a bar inside another block stays there.
  const slot = getContext<RunSlot | undefined>(RUN_SLOT);
  function place(node: HTMLElement) {
    if (!slot || !title) return {};
    const stop = slot.subscribe((run) => {
      if (run?.parentNode && run.previousSibling !== node) run.parentNode.insertBefore(node, run);
    });
    return { destroy: stop };
  }
</script>

{#if bars.length || text}
  <div use:place>
    <StepBlock {title} {testid}>
      {#each bars as bar (bar.label)}
        <p class="wk">
          {bar.label} · {Math.floor(bar.fraction * 100)} %{bar.eta ? ` · ${bar.eta}` : ''}
        </p>
        <div
          class="wk-bar"
          role="progressbar"
          aria-label={bar.label}
          aria-valuemin={0}
          aria-valuemax={100}
          aria-valuenow={Math.floor(bar.fraction * 100)}
        >
          <i style="width: {bar.fraction * 100}%" />
        </div>
      {/each}
      {#if text}<p class="wk wk-wait">{text}</p>{/if}
      <slot />
    </StepBlock>
  </div>
{/if}

<style>
  .wk {
    margin: 0 0 6px;
    font-size: 14px;
  }
  .wk-wait {
    margin: 0;
    color: var(--c-muted);
  }
  .wk-bar {
    margin-bottom: 10px;
    border-radius: 99px;
    height: 8px;
    overflow: hidden;
    background: var(--c-track);
  }
  .wk-bar:last-child {
    margin-bottom: 0;
  }
  .wk-bar i {
    display: block;
    border-radius: 99px;
    height: 100%;
    background: var(--c-fill);
    transition: width 0.4s;
  }
  @media (prefers-reduced-motion: reduce) {
    .wk-bar i {
      transition: none;
    }
  }
</style>
