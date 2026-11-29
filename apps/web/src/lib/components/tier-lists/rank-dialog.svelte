<script lang="ts" context="module">
  export type RankAnswer =
    | { action: 'rename'; name: string }
    | { action: 'up' | 'down' | 'clear' | 'delete' };
</script>

<script lang="ts">
  /**
   * @license BSD-3-Clause
   * Copyright (c) 2026, ッツ Reader Authors
   * All rights reserved.
   */

  /**
   * Tier lists: one rank's name and actions, opened from the rank's name or its ⋯ (a sheet
   * on phones, so nothing is hidden under the bottom bar). Save renames; Move up, Move down,
   * Back to shelf and Delete rank answer at once (Delete asks again on the page when the
   * rank holds books).
   */
  import { createEventDispatcher } from 'svelte';
  import { faArrowDown, faArrowUp, faTrashCan } from '@fortawesome/free-solid-svg-icons';
  import Fa from 'svelte-fa';
  import Modal from '$lib/components/modal/modal.svelte';
  import { MAX_RANK_NAME } from '$lib/tier-lists/tier-lists';

  export let name: string;
  export let count: number;
  export let canUp: boolean;
  export let canDown: boolean;
  export let canDelete: boolean;
  export let resolver: (value: RankAnswer | undefined) => void = () => {};

  const dispatch = createEventDispatcher<{ close: void }>();
  let draft = name;
  let done = false;

  function finish(value: RankAnswer | undefined) {
    if (done) return;
    done = true;
    resolver(value);
    dispatch('close');
  }

  function save() {
    const next = draft.trim();
    finish(next && next !== name ? { action: 'rename', name: next } : undefined);
  }
</script>

<Modal
  title="Rank"
  subtitle={name}
  size="sm"
  testid="tier-rank-dialog"
  dirty={draft.trim() !== name}
  initialFocus="[data-testid='tier-rank-input']"
  on:close={() => finish(undefined)}
>
  <form class="flex flex-col gap-4" on:submit|preventDefault={save}>
    <label class="flex flex-col gap-1.5">
      <span class="text-sm font-medium">Name</span>
      <input
        class="c-input"
        bind:value={draft}
        maxlength={MAX_RANK_NAME}
        enterkeyhint="done"
        data-testid="tier-rank-input"
      />
      <span class="text-sm text-c-muted">Up to {MAX_RANK_NAME} characters.</span>
    </label>
    <div class="flex flex-wrap gap-2">
      <button
        type="button"
        class="c-btn c-btn-secondary c-btn-sm px-3"
        disabled={!canUp}
        data-testid="tier-rank-up"
        on:click={() => finish({ action: 'up' })}><Fa icon={faArrowUp} />Move up</button
      >
      <button
        type="button"
        class="c-btn c-btn-secondary c-btn-sm px-3"
        disabled={!canDown}
        data-testid="tier-rank-down"
        on:click={() => finish({ action: 'down' })}><Fa icon={faArrowDown} />Move down</button
      >
      <button
        type="button"
        class="c-btn c-btn-secondary c-btn-sm px-3"
        disabled={!count}
        data-testid="tier-rank-clear"
        on:click={() => finish({ action: 'clear' })}>Back to shelf ({count})</button
      >
      <button
        type="button"
        class="c-btn c-btn-ghost c-btn-sm px-3"
        disabled={!canDelete}
        data-testid="tier-rank-delete"
        on:click={() => finish({ action: 'delete' })}><Fa icon={faTrashCan} />Delete rank</button
      >
    </div>
    <button type="submit" class="hidden" tabindex="-1" aria-hidden="true" />
  </form>
  <svelte:fragment slot="footer">
    <button type="button" class="c-btn c-btn-primary" data-testid="tier-rank-save" on:click={save}>
      Save
    </button>
  </svelte:fragment>
</Modal>
