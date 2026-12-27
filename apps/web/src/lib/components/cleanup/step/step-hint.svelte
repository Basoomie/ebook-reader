<script lang="ts">
  /**
   * @license BSD-3-Clause
   * Copyright (c) 2026, ッツ Reader Authors
   * All rights reserved.
   */

  /** A small grey sentence of a panel (the prototype's `.hint`). */
  export let testid = '';
</script>

<p class="sh" data-testid={testid || undefined}><slot /></p>

<style>
  .sh {
    margin: 8px 0;
    color: var(--c-muted);
    font-size: 13px;
  }
  .sh :global(b) {
    color: var(--c-ink);
  }
  .sh :global(a),
  .sh :global(button.c-link) {
    text-decoration: underline;
  }
</style>
