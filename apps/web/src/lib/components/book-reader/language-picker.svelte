<script lang="ts">
  /**
   * @license BSD-3-Clause
   * Copyright (c) 2026, ッツ Reader Authors
   * All rights reserved.
   */

  /**
   * Every language by name, to search and tap: this device's languages first. A list and not a
   * select, whose arrow keys would pick (and save) every language on the way.
   */
  import { createEventDispatcher } from 'svelte';
  import { listedLanguages } from '$lib/reader-language/language-looks';
  import { languageChoices } from '$lib/library/languages';

  export let current = '';
  export let disabled = false;

  const dispatch = createEventDispatcher<{ pick: string }>();
  const here = listedLanguages().map(({ id, label }) => ({ id, label }));
  const others = languageChoices().filter(({ id }) => !here.some((l) => l.id === id));

  let query = '';

  $: wanted = query.trim().toLowerCase();
  $: matches = [
    { title: 'On this device', languages: here },
    { title: 'Every language', languages: others }
  ]
    .map((group) => ({
      ...group,
      languages: group.languages.filter(({ label }) => label.toLowerCase().includes(wanted))
    }))
    .filter(({ languages }) => languages.length);
</script>

<div class="flex flex-col gap-2" data-testid="language-picker">
  <input
    type="search"
    class="c-input w-full"
    placeholder="Search languages"
    aria-label="Search languages"
    autocomplete="off"
    bind:value={query}
  />
  <div class="picker-list">
    {#each matches as group (group.title)}
      <div role="group" aria-label={group.title}>
        <p class="px-3 pt-2 text-sm text-c-muted">{group.title}</p>
        {#each group.languages as language (language.id)}
          <button
            type="button"
            class="picker-row"
            {disabled}
            aria-current={language.id === current ? 'true' : undefined}
            data-testid="pick-{language.id}"
            on:click={() => dispatch('pick', language.id)}
          >
            <span>{language.label}</span>
            {#if language.id === current}<span class="text-sm">now</span>{/if}
          </button>
        {/each}
      </div>
    {:else}
      <p class="px-3 py-2">No language is called “{query.trim()}”.</p>
    {/each}
  </div>
</div>

<style>
  .picker-list {
    max-height: 40vh;
    overflow-y: auto;
    border: var(--c-border-width) solid var(--c-line);
    border-radius: 10px;
  }

  .picker-row {
    display: flex;
    width: 100%;
    min-height: var(--c-btn-h);
    align-items: center;
    justify-content: space-between;
    padding: 0.25rem 0.75rem;
    text-align: left;
  }

  .picker-row:hover,
  .picker-row[aria-current] {
    background-color: var(--c-tint);
  }
</style>
