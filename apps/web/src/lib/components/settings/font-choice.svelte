<script lang="ts">
  /**
   * @license BSD-3-Clause
   * Copyright (c) 2026, ッツ Reader Authors
   * All rights reserved.
   */

  /**
   * A font of a language's settings: the ones the reader has, with the user's own, or any font
   * installed on this device by its name.
   */
  import { createEventDispatcher, tick } from 'svelte';
  import { withCurrent } from '$lib/reader-language/look-fonts';

  export let fonts: string[];
  export let value: string;
  export let disabled = false;
  export let labelledby: string;
  export let testid = '';

  const dispatch = createEventDispatcher<{ change: string }>();
  const BY_NAME = ' by name';

  let typing = false;
  let nameEl: HTMLInputElement;
  let selectEl: HTMLSelectElement;

  async function pick() {
    if (selectEl.value !== BY_NAME) {
      typing = false;
      dispatch('change', selectEl.value);
      return;
    }
    typing = true;
    await tick();
    nameEl?.focus();
  }

  function useName() {
    const name = nameEl.value.trim();
    typing = false;
    if (name) dispatch('change', name);
  }
</script>

<div class="flex w-full flex-col gap-2 sm:w-64">
  <select
    bind:this={selectEl}
    class="c-input w-full pr-10"
    aria-labelledby={labelledby}
    value={typing ? BY_NAME : value}
    {disabled}
    data-testid={testid || undefined}
    on:change={pick}
  >
    {#each withCurrent(fonts, value) as font (font)}
      <option value={font}>{font}</option>
    {/each}
    <option value={BY_NAME}>Another font on this device…</option>
  </select>
  {#if typing}
    <input
      bind:this={nameEl}
      type="text"
      class="c-input w-full"
      placeholder="Its exact name"
      aria-label="The font’s exact name"
      data-testid={testid ? `${testid}-name` : undefined}
      on:change={useName}
      on:keydown={(e) => e.key === 'Escape' && (typing = false)}
    />
  {/if}
</div>
