<script lang="ts">
  /**
   * @license BSD-3-Clause
   * Copyright (c) 2026, ッツ Reader Authors
   * All rights reserved.
   */

  /** An empty list's words and, when there is one, the other search to try ("Did you mean"). */
  export let text: string;
  export let suggestion = '';
  export let href = '';
</script>

<div class="py-8 text-c-muted">
  <p>{text}</p>
  <div role="status">
    {#if suggestion}
      <p data-testid="did-you-mean">
        Did you mean
        <a class="c-link c-focus inline-block break-words py-3 font-bold underline" {href}
          >{suggestion}</a
        >?
      </p>
    {/if}
  </div>
</div>
