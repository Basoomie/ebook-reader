<script lang="ts">
  /**
   * Under "Open picture books in the picture reader" while it is on: how many books the
   * server has looked at, and plainly when it is not looking at the rest (rule-status.ts).
   */
  import { pagesPassStatus } from '$lib/picture-reader/picture-books';
  import { ruleStatusLine, type RuleStatusLine } from '$lib/picture-reader/rule-status';
  import { onMount } from 'svelte';

  let line: RuleStatusLine | null = null;

  onMount(async () => {
    line = ruleStatusLine(await pagesPassStatus());
  });
</script>

{#if line}
  <p
    class="mt-1 text-sm"
    class:font-medium={line.problem}
    role={line.problem ? 'alert' : undefined}
    data-testid="settings-picture-rule-status"
    data-problem={line.problem}
  >
    {#if line.problem}<span aria-hidden="true">⚠ </span>{/if}{line.text}
  </p>
{/if}
