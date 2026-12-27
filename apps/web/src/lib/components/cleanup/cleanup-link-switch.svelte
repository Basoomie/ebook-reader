<script lang="ts">
  /**
   * @license BSD-3-Clause
   * Copyright (c) 2026, ッツ Reader Authors
   * All rights reserved.
   */

  /**
   * The end of a store-link step's panel, as the prototype's `stepPage` draws it: "Its switch"
   * (Off / Preview / On with the step's own sentence for each, and the hints under it) and "Run it
   * again" (one tool whose button repeats its title, "Working…" while the step works).
   */
  import { createEventDispatcher } from 'svelte';
  import {
    AGAIN_NEW_BOOKS,
    AGAIN_TITLE,
    AGAIN_WHAT,
    AGAIN_WORKING,
    switchOptions,
    type LinkStepId,
    type LinkStepMode,
    type SwitchOption
  } from '$lib/cleanup/link-steps';
  import { STEP } from '$lib/cleanup/run-steps';
  import StepBlock from './step/step-block.svelte';
  import StepHint from './step/step-hint.svelte';
  import StepSwitch from './step/step-switch.svelte';
  import StepTool from './step/step-tool.svelte';

  export let step: LinkStepId;
  export let mode: LinkStepMode;
  /** On can be chosen. */
  export let onReady = true;
  /** The choices, when they are not the step's plain three (a choice closed for its own reason). */
  export let options: SwitchOption[] | null = null;
  /** The lines under the switch. */
  export let hints: string[] = [];
  export let busy = false;
  /** The step has "Run it again". */
  export let again = true;
  /** It works over every book now: the button reads "Working…". */
  export let working = false;
  /** "Run it again" can be pressed now. */
  export let canAgain = true;
  export let testid = '';

  const dispatch = createEventDispatcher<{ pick: LinkStepMode; again: void }>();
  const asMode = (v: string) => v as LinkStepMode;
</script>

<StepBlock title="Its switch">
  <StepSwitch
    label={STEP[step]?.n ?? 'Switch'}
    value={mode}
    {busy}
    testid={testid ? `${testid}-mode` : ''}
    options={options ?? switchOptions(step, onReady)}
    on:pick={(e) => dispatch('pick', asMode(e.detail))}
  />
  {#each hints.filter(Boolean) as hint, i}
    <StepHint
      ><span data-testid={testid ? `${testid}-${i === 0 ? 'daily' : 'on-hint'}` : undefined}
        >{hint}</span
      ></StepHint
    >
  {/each}
</StepBlock>

{#if again}
  <StepBlock title="Run it again">
    <StepTool title={AGAIN_TITLE} what="{AGAIN_WHAT} {AGAIN_NEW_BOOKS}">
      <button
        type="button"
        class="c-btn c-btn-secondary c-btn-sm"
        disabled={busy || working || !canAgain}
        on:click={() => dispatch('again')}
        data-testid={testid ? `${testid}-again` : undefined}
        >{working ? AGAIN_WORKING : AGAIN_TITLE}</button
      >
    </StepTool>
  </StepBlock>
{/if}
