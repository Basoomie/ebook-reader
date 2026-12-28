<script lang="ts">
  /**
   * @license BSD-3-Clause
   * Copyright (c) 2026, ッツ Reader Authors
   * All rights reserved.
   */

  /**
   * The book page's 対象 row (2026-12-28, the approved prototype): whom the book is for, and
   * Change: your own answer for this book or for its whole series (volumes to come included).
   * Yours is kept in the reader only, never in Calibre.
   */
  import { createEventDispatcher, onDestroy } from 'svelte';
  import {
    AUDIENCE_NAMES,
    AUDIENCE_NAMES_EN,
    changesAudience,
    type AudienceValue,
    type BookAudience
  } from '$lib/library/audience';
  import type { LibraryApi } from '$lib/library/api';
  import Modal from '$lib/components/modal/modal.svelte';
  import ModalSection from '$lib/components/modal/modal-section.svelte';

  /** "女性向け · BL". */
  export let text: string;
  export let mine = false;
  export let bookId: string;
  export let title: string;
  export let english = false;
  /** Null while the server can't be reached: nothing to change then. */
  export let api: LibraryApi | null;

  const dispatch = createEventDispatcher<{ saved: BookAudience }>();
  const VALUES: AudienceValue[] = [1, 2, 3, 4];

  let now: BookAudience | null = null;
  let value: AudienceValue | null = null;
  let series = true;
  let busy = false;
  let error = '';
  let done = '';
  let doneTimer: ReturnType<typeof setTimeout> | undefined;

  onDestroy(() => clearTimeout(doneTimer));

  $: names = english ? AUDIENCE_NAMES_EN : AUDIENCE_NAMES;
  $: many = (now?.volumes.length ?? 0) > 1;
  $: whole = many && series;
  $: canSave = now !== null && !busy && changesAudience(now, value, whole);

  function say(message: string) {
    done = message;
    clearTimeout(doneTimer);
    doneTimer = setTimeout(() => (done = ''), 4000);
  }

  async function open() {
    if (!api || busy) return;
    busy = true;
    error = '';
    try {
      const { audience } = await api.bookAudience(bookId);
      now = audience;
      value = audience?.value ?? null;
      series = true;
      if (!audience) say('This book has no audience any more.');
    } catch (err) {
      say(`Could not open it: ${(err as Error).message}`);
    } finally {
      busy = false;
    }
  }

  async function save() {
    if (!api || !canSave) return;
    busy = true;
    error = '';
    try {
      const { audience, saved } = await api.setBookAudience(bookId, value, whole);
      now = null;
      say(saved > 1 ? `Saved for ${saved.toLocaleString('en')} books.` : 'Saved.');
      if (audience) dispatch('saved', audience);
    } catch (err) {
      error = `Not saved: ${(err as Error).message}`;
    } finally {
      busy = false;
    }
  }
</script>

<span class="flex items-center justify-between gap-3">
  <span data-testid="audience-now">
    {text}
    {#if mine}
      <small class="whitespace-nowrap text-xs text-c-muted" data-testid="audience-mine"
        >Set by you</small
      >
    {/if}
  </span>
  <button
    type="button"
    class="c-btn c-btn-secondary c-btn-sm px-3"
    aria-label="Change the audience"
    disabled={!api}
    title={api
      ? undefined
      : 'Changing it needs the library server, which can’t be reached right now'}
    data-testid="audience-change"
    on:click={open}>Change</button
  >
</span>

{#if now}
  <Modal title="Audience" subtitle={title} testid="audience-window" on:close={() => (now = null)}>
    <ModalSection title="Who is it for?">
      <div role="radiogroup" aria-label="Who is it for?">
        {#each VALUES as v (v)}
          <label class="flex min-h-[2.75rem] cursor-pointer items-center gap-3">
            <input
              type="radio"
              name="audience"
              class="h-5 w-5 flex-none text-[var(--c-sel-bg)]"
              value={v}
              bind:group={value}
              data-testid="audience-value-{v}"
            />
            {names[v]}
          </label>
        {/each}
        {#if now.mine}
          <label class="flex min-h-[2.75rem] cursor-pointer items-center gap-3">
            <input
              type="radio"
              name="audience"
              class="h-5 w-5 flex-none text-[var(--c-sel-bg)]"
              value={null}
              bind:group={value}
              data-testid="audience-value-auto"
            />
            Go back to the automatic answer
          </label>
        {/if}
      </div>
    </ModalSection>
    {#if many}
      <ModalSection title="Change it for">
        <div role="radiogroup" aria-label="Change it for">
          <label class="flex min-h-[2.75rem] cursor-pointer items-center gap-3">
            <input
              type="radio"
              name="audience-scope"
              class="h-5 w-5 flex-none text-[var(--c-sel-bg)]"
              value={true}
              bind:group={series}
              data-testid="audience-series"
            />
            The whole series: all {now.volumes.length.toLocaleString('en')} volumes here, and new ones
          </label>
          <label class="flex min-h-[2.75rem] cursor-pointer items-center gap-3">
            <input
              type="radio"
              name="audience-scope"
              class="h-5 w-5 flex-none text-[var(--c-sel-bg)]"
              value={false}
              bind:group={series}
              data-testid="audience-one"
            />
            Only this book
          </label>
        </div>
      </ModalSection>
    {/if}
    {#if error}<p class="px-5 pb-3 text-sm font-medium text-c-seal" role="alert">{error}</p>{/if}
    <svelte:fragment slot="footer">
      <button
        type="button"
        class="c-btn c-btn-primary"
        disabled={!canSave}
        data-testid="audience-save"
        on:click={save}>Save</button
      >
    </svelte:fragment>
  </Modal>
{/if}

{#if done}
  <p
    class="fixed inset-x-0 bottom-20 z-40 sm:bottom-6 mx-auto w-fit max-w-[90vw] rounded-[10px] bg-[var(--c-sel-bg)] px-4 py-2.5 text-sm text-[var(--c-sel-ink)] shadow-lg"
    role="status"
    data-testid="audience-done"
  >
    {done}
  </p>
{/if}
