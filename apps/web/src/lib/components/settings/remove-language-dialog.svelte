<script lang="ts">
  /**
   * @license BSD-3-Clause
   * Copyright (c) 2026, ッツ Reader Authors
   * All rights reserved.
   */

  /**
   * "Remove Spanish?": what goes and what the language is used for here, before it is removed.
   * The one books with no known language are taken for needs another picked in its place. A
   * question, so Cancel sits beside the action and has the focus (modal.svelte, alertdialog).
   */
  import { createEventDispatcher, onMount } from 'svelte';
  import Modal from '$lib/components/modal/modal.svelte';
  import { languageLooks$, unknownBookLanguage$ } from '$lib/data/store';
  import {
    languageLabel,
    listedLanguages,
    removeLanguage
  } from '$lib/reader-language/language-looks';
  import { languageUse, type LanguageUse } from '$lib/reader-language/language-use';

  export let language: string;
  /** Its settings in a few words, as in the list. */
  export let summary = '';

  const dispatch = createEventDispatcher<{ close: void }>();
  const label = languageLabel(language);
  const hasOwn = !!$languageLooks$[language]?.own;
  const forUnknown = $unknownBookLanguage$ === language;
  const others = listedLanguages().filter((l) => l.id !== language);

  let instead = forUnknown ? 'ja' : $unknownBookLanguage$;
  let use: LanguageUse | null = null;

  onMount(async () => {
    use = await languageUse(language);
  });

  const books = (n: number) => (n === 1 ? '1 book' : `${n.toLocaleString()} books`);

  function remove() {
    removeLanguage(language, instead);
    dispatch('close');
  }
</script>

<Modal
  title="Remove {label}?"
  size="sm"
  role="alertdialog"
  testid="remove-language-dialog"
  describedby="remove-language-body"
  initialFocus="[data-confirm-cancel]"
  on:close={() => dispatch('close')}
>
  <div id="remove-language-body" class="space-y-3 pt-3">
    {#if hasOwn}
      <p>
        Its settings on this device are deleted{summary ? ` (${summary})` : ''}. This can’t be
        undone.
      </p>
    {:else}
      <p>It leaves the list on this device. No books are deleted.</p>
    {/if}
    {#if forUnknown}
      <label class="block">
        <span class="mb-1 block">
          Books with no known language are taken for {label}, on all your devices. Take them for
          this instead:
        </span>
        <select
          class="c-input w-full pr-10"
          bind:value={instead}
          data-testid="remove-language-instead"
        >
          {#each others as other (other.id)}
            <option value={other.id}>{other.label}</option>
          {/each}
        </select>
      </label>
    {/if}
    {#if !use}
      <p class="text-sm text-c-muted" role="status">Checking which books use it…</p>
    {:else}
      {#if use.inLibrary === 'failed'}
        <p data-testid="remove-language-books">
          Your library server didn’t answer, so books in {label} couldn’t be counted. Any you have will
          look like {languageLabel(instead)} books on this device.
        </p>
      {:else if use.inLibrary}
        <p data-testid="remove-language-books">
          Your library has {books(use.inLibrary)} in {label}. On this device
          {use.inLibrary === 1 ? 'it' : 'they'} will look like {languageLabel(instead)} books.
        </p>
      {/if}
      {#if use.shownWith}
        <p data-testid="remove-language-shown">
          {books(use.shownWith)}
          {use.shownWith === 1 ? 'is' : 'are'} shown with {label} settings. On this device
          {use.shownWith === 1 ? 'it goes' : 'they go'} back to the settings of
          {use.shownWith === 1 ? 'its' : 'their'} own language.
        </p>
      {/if}
    {/if}
  </div>
  <svelte:fragment slot="footer">
    <button
      type="button"
      class="c-btn c-btn-secondary"
      data-confirm-cancel
      on:click={() => dispatch('close')}>Cancel</button
    >
    <button
      type="button"
      class="c-btn c-btn-danger"
      disabled={!use}
      data-testid="remove-language-confirm"
      on:click={remove}>Remove {label}</button
    >
  </svelte:fragment>
</Modal>
