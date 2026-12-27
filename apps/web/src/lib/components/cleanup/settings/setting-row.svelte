<script lang="ts">
  /**
   * @license BSD-3-Clause
   * Copyright (c) 2026, ッツ Reader Authors
   * All rights reserved.
   */

  /**
   * One setting: its name with what it does on the left, its control (the slot) on the right;
   * on a phone the control goes under the words. `wide` puts the control under the words on
   * every screen (the list of libraries, a choice whose words don't fit the column). `several`
   * is for a setting whose control is not one box (a password with Remove, a list, a segmented
   * choice): a group instead of one label, so a click on the words presses nothing. While
   * searching, a setting that doesn't match is hidden.
   */
  import { getContext } from 'svelte';
  import type { Readable } from 'svelte/store';

  export let label: string;
  export let help = '';
  export let wide = false;
  export let several = false;
  export let testid: string | undefined = undefined;
  /** The DOM id links from Settings › Setup name. */
  export let id: string | undefined = undefined;

  const query = getContext<Readable<string>>('cleanup-settings-query');
  const groupName = getContext<string | undefined>('cleanup-settings-group') ?? '';

  $: hit = !$query || `${label} ${help} ${groupName}`.toLowerCase().includes($query);
</script>

{#if several}
  <div
    {id}
    class="cs-row"
    class:cs-wide={wide}
    hidden={!hit}
    role="group"
    aria-label={label}
    data-testid={testid}
  >
    <span class="cs-text">
      <span class="cs-label">{label}</span>
      {#if help}<small>{help}</small>{/if}
    </span>
    <span class="cs-ctl"><slot /></span>
  </div>
{:else}
  <label {id} class="cs-row" class:cs-wide={wide} hidden={!hit} data-testid={testid}>
    <span class="cs-text">
      <span class="cs-label">{label}</span>
      {#if help}<small>{help}</small>{/if}
    </span>
    <span class="cs-ctl"><slot /></span>
  </label>
{/if}
