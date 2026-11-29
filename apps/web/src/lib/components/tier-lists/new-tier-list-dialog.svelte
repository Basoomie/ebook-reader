<script lang="ts">
  /**
   * @license BSD-3-Clause
   * Copyright (c) 2026, ッツ Reader Authors
   * All rights reserved.
   */

  /**
   * Tier lists (2026-11-28): New tier list. A name, the starting ranks (four sets) and
   * whether it ranks books or series (one card per series). Answers through `resolver`.
   */
  import { createEventDispatcher } from 'svelte';
  import Modal from '$lib/components/modal/modal.svelte';
  import {
    DEFAULT_LIST_NAME,
    MAX_LIST_NAME,
    PRESETS,
    type PresetId,
    type TierUnit
  } from '$lib/tier-lists/tier-lists';

  export let initialName = '';
  /** Books chosen elsewhere (a collection, Select): a book list only. */
  export let fixedUnit: TierUnit | null = null;
  export let resolver: (
    value: { name: string; preset: PresetId; unit: TierUnit } | undefined
  ) => void = () => {};

  const dispatch = createEventDispatcher<{ close: void }>();

  let name = initialName;
  let preset: PresetId = 'sabc';
  let unit: TierUnit = fixedUnit ?? 'book';
  let done = false;

  function finish(value: { name: string; preset: PresetId; unit: TierUnit } | undefined) {
    if (done) return;
    done = true;
    resolver(value);
    dispatch('close');
  }

  function create() {
    finish({ name: name.trim() || DEFAULT_LIST_NAME, preset, unit });
  }
</script>

<Modal
  title="New tier list"
  size="sm"
  testid="tier-new"
  initialFocus="[data-testid='tier-new-name']"
  on:close={() => finish(undefined)}
>
  <form class="flex flex-col gap-5" on:submit|preventDefault={create}>
    <label class="flex flex-col gap-1.5">
      <span class="text-sm font-medium">Name</span>
      <input
        class="c-input"
        bind:value={name}
        maxlength={MAX_LIST_NAME}
        placeholder={DEFAULT_LIST_NAME}
        data-testid="tier-new-name"
      />
    </label>
    <fieldset class="flex flex-col gap-2">
      <legend class="mb-1.5 text-sm font-medium">Starting ranks</legend>
      <div class="flex flex-wrap gap-2">
        {#each PRESETS as p (p.id)}
          <button
            type="button"
            class="c-btn c-btn-secondary c-btn-sm px-3"
            aria-pressed={preset === p.id}
            data-testid="tier-new-preset-{p.id}"
            on:click={() => (preset = p.id)}>{p.label}</button
          >
        {/each}
      </div>
      <p class="text-sm text-c-muted">You can rename every rank later, and add up to 8.</p>
    </fieldset>
    {#if fixedUnit === null}
      <fieldset class="flex flex-col gap-1">
        <legend class="mb-1.5 text-sm font-medium">Rank</legend>
        <label class="flex min-h-[2.75rem] items-center gap-3">
          <input
            type="radio"
            class="h-5 w-5"
            bind:group={unit}
            value="book"
            data-testid="tier-new-books"
          />
          Books
        </label>
        <label class="flex min-h-[2.75rem] items-center gap-3">
          <input
            type="radio"
            class="h-5 w-5"
            bind:group={unit}
            value="series"
            data-testid="tier-new-series"
          />
          Series (one card per series, with its first volume's cover)
        </label>
      </fieldset>
    {/if}
    <button type="submit" class="hidden" tabindex="-1" aria-hidden="true" />
  </form>
  <svelte:fragment slot="footer">
    <button
      type="button"
      class="c-btn c-btn-primary"
      data-testid="tier-new-create"
      on:click={create}
    >
      Create
    </button>
  </svelte:fragment>
</Modal>
