<script lang="ts">
  /**
   * @license BSD-3-Clause
   * Copyright (c) 2026, ッツ Reader Authors
   * All rights reserved.
   */

  /** "Every number of this step (N)": the step's own figures as plain lines, folded (the prototype's `details.tech`). */
  import StepMore from './step-more.svelte';

  export let lines: string[];
  export let label = 'Every number of this step';
  export let open = false;
  export let testid = '';
</script>

{#if lines.length}
  <StepMore {label} count={lines.length} {lines} {open} {testid} />
{/if}
