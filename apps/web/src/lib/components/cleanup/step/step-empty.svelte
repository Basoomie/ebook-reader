<script lang="ts">
  /**
   * @license BSD-3-Clause
   * Copyright (c) 2026, ッツ Reader Authors
   * All rights reserved.
   */

  /** An empty list or section (the prototype's `.card.empty`): a green word and one sentence. */
  export let title = 'None';
  export let text = 'This list is empty right now.';
  export let testid = '';
  /** Nothing matched a search: not good news, so the word is not green. */
  export let plain = false;
</script>

<div class="se" class:plain data-testid={testid || undefined}><b>{title}</b>{text}</div>

<style>
  .se {
    border: var(--c-border-width) solid var(--c-line);
    border-radius: 10px;
    padding: 22px;
    background: var(--c-raised);
    color: var(--c-muted);
    text-align: center;
  }
  b {
    display: block;
    margin-bottom: 2px;
    color: var(--c-ok);
    font-size: 18px;
  }
  .plain b {
    color: var(--c-ink);
  }
</style>
