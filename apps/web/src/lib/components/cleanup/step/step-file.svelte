<script lang="ts">
  /**
   * @license BSD-3-Clause
   * Copyright (c) 2026, ッツ Reader Authors
   * All rights reserved.
   */

  /**
   * A row that is not a book (the prototype's `.frow`): a file's path in the fixed-width face,
   * or a name in bold, with small grey lines under it. Buttons go in the slot.
   */
  export let name: string;
  /** A file path: drawn in the fixed-width face and allowed to break anywhere. */
  export let path = false;
  export let lines: string[] = [];
  export let testid = '';
</script>

<div class="fr" data-testid={testid || undefined}>
  {#if path}<code>{name}</code>{:else}<b>{name}</b>{/if}
  {#each lines.filter(Boolean) as line}<small>{line}</small>{/each}
  <slot name="lines" />
  {#if $$slots.default}<div class="fr-acts"><slot /></div>{/if}
</div>

<style>
  .fr {
    margin-bottom: 8px;
    border: var(--c-border-width) solid var(--c-line);
    border-radius: 10px;
    padding: 10px 12px;
    background: var(--c-raised);
  }
  b {
    display: block;
    font-size: 14px;
  }
  code {
    display: block;
    font-size: 13px;
    overflow-wrap: anywhere;
  }
  small {
    display: block;
    margin-top: 3px;
    color: var(--c-muted);
    font-size: 13px;
    overflow-wrap: anywhere;
  }
  .fr-acts {
    display: flex;
    flex-wrap: wrap;
    gap: 8px;
    margin-top: 8px;
  }
</style>
