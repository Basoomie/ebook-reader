<script lang="ts">
  /**
   * @license BSD-3-Clause
   * Copyright (c) 2026, ッツ Reader Authors
   * All rights reserved.
   */

  /**
   * Settings › Reader › Languages (docs/design/reader-languages.md section 15; the user,
   * 2026-12-23: option A): pick a language and everything that is set per language is below it,
   * each setting once. Then what is shared by every language.
   */
  import SettingChoice from '$lib/components/settings/setting-choice.svelte';
  import SettingRow from '$lib/components/settings/setting-row.svelte';
  import SettingsServerFontsDialog from '$lib/components/settings/settings-server-fonts-dialog.svelte';
  import RemoveLanguageDialog from '$lib/components/settings/remove-language-dialog.svelte';
  import LanguageLookRows from '$lib/components/settings/language-look-rows.svelte';
  import type { ToggleOption } from '$lib/components/button-toggle-group/toggle-option';
  import { dialogManager } from '$lib/data/dialog-manager';
  import { languageLooks$, unknownBookLanguage$ } from '$lib/data/store';
  import { BOOK_LOOK_KEYS, lookOf } from '$lib/reader-language/book-look';
  import {
    addableLanguages,
    changeLanguage,
    isAdded,
    languageLabel,
    listedLanguages
  } from '$lib/reader-language/language-looks';
  import { addingLanguage$, pickedLanguage$ } from '$lib/reader-language/language-section';

  export let existingThemes: ToggleOption<string>[] = [];

  $: languages = listedLanguages($languageLooks$, $unknownBookLanguage$);
  $: addable = addableLanguages($languageLooks$, $unknownBookLanguage$);
  // A language that was just removed (here or in another tab) is not shown any more.
  $: picked = languages.find(({ id }) => id === $pickedLanguage$) ?? languages[0];

  /** Its settings in a few words, for the question before they are deleted. */
  function summary(language: string) {
    const { writingMode, fontFamilyGroupOne, fontSize } = lookOf(language).settings;
    return [
      writingMode.getValue() === 'vertical-rl' ? 'Vertical' : 'Horizontal',
      fontFamilyGroupOne.getValue(),
      `size ${fontSize.getValue()}`
    ].join(', ');
  }

  function pick(language: string) {
    $pickedLanguage$ = language;
    $addingLanguage$ = false;
  }

  /** Asks first, with what the language is used for. */
  function remove(language: string) {
    dialogManager.dialogs$.next([
      { component: RemoveLanguageDialog, props: { language, summary: summary(language) } }
    ]);
  }

  let adding = '';
  let addAs: 'en' | 'ja' | 'own' = 'en';

  /** Its own settings, starting from what English has here now. */
  function ownFromEnglish() {
    const { settings } = lookOf('en');
    return Object.fromEntries(BOOK_LOOK_KEYS.map((key) => [key, settings[key].getValue()]));
  }

  function setUsed(language: string, as: 'en' | 'ja' | 'own') {
    changeLanguage(language, as === 'own' ? { own: ownFromEnglish() } : { same: as });
  }

  function add() {
    setUsed(adding, addAs);
    $pickedLanguage$ = adding;
    $addingLanguage$ = false;
    adding = '';
    addAs = 'en';
  }

  const usedChoices = [
    { id: 'en', text: 'Same as English' },
    { id: 'ja', text: 'Same as Japanese' },
    { id: 'own', text: 'Its own' }
  ];
</script>

<div class="lang-card" data-testid="language-list">
  <SettingRow id="book-languages" layout="stack" let:labelId>
    <div class="flex flex-wrap gap-2" role="group" aria-labelledby={labelId}>
      {#each languages as language (language.id)}
        <button
          type="button"
          class="c-chip"
          aria-pressed={!$addingLanguage$ && language.id === picked.id}
          data-testid="language-{language.id}"
          on:click={() => pick(language.id)}>{language.label}</button
        >
      {/each}
      <button
        type="button"
        class="c-chip"
        aria-pressed={$addingLanguage$}
        data-testid="add-language-open"
        on:click={() => ($addingLanguage$ = !$addingLanguage$)}>+ Add a language</button
      >
    </div>
  </SettingRow>
  {#if $addingLanguage$}
    <SettingRow id="add-language" layout="stack" let:labelId>
      <div class="flex w-full flex-col gap-3">
        <select
          class="c-input w-full max-w-xs pr-10"
          aria-labelledby={labelId}
          bind:value={adding}
          data-testid="add-language"
        >
          <option value="">Pick a language</option>
          {#each addable as language (language.id)}
            <option value={language.id}>{language.label}</option>
          {/each}
        </select>
        {#if adding}
          <SettingChoice
            options={usedChoices}
            bind:value={addAs}
            label="Settings of {languageLabel(adding)} books"
            testid="add-language-as"
          />
          <div>
            <button
              type="button"
              class="c-btn c-btn-primary"
              data-testid="add-language-go"
              on:click={add}>Add {languageLabel(adding)}</button
            >
          </div>
        {/if}
      </div>
    </SettingRow>
  {:else}
    <!-- At the top, in red: under all of its settings it was not found (the user, 2026-12-23). -->
    <SettingRow
      title={picked.label}
      description={isAdded(picked.id)
        ? 'You added this language.'
        : 'Built in, so it can’t be removed.'}
      layout="inline"
      testid="language-picked"
    >
      <button
        type="button"
        class="c-btn c-btn-danger-line"
        class:invisible={!isAdded(picked.id)}
        data-testid="language-remove"
        on:click={() => remove(picked.id)}>Remove {picked.label}…</button
      >
    </SettingRow>
  {/if}
</div>

{#if !$addingLanguage$}
  <div class="lang-card" data-testid="language-look-{picked.id}">
    {#if picked.same}
      <SettingRow
        title="Same as {languageLabel(picked.same)}"
        description="{picked.label} books use the settings of {languageLabel(
          picked.same
        )} books. Its own start as a copy of English’s."
        testid="language-same"
      >
        <button
          type="button"
          class="c-btn c-btn-secondary"
          data-testid="language-own"
          on:click={() => setUsed(picked.id, 'own')}>Give it its own</button
        >
      </SettingRow>
    {:else}
      {#key picked.id}
        <LanguageLookRows language={picked.id} {existingThemes} />
      {/key}
    {/if}
  </div>
{/if}

<div class="lang-card">
  <h3 class="lang-head">For every language</h3>
  <SettingRow id="unknown-language" settingKey="unknownBookLanguage" let:labelId>
    <select
      class="c-input w-full max-w-xs pr-10"
      aria-labelledby={labelId}
      bind:value={$unknownBookLanguage$}
      data-testid="unknown-language"
    >
      {#each languages as language (language.id)}
        <option value={language.id}>{language.label}</option>
      {/each}
    </select>
  </SettingRow>
  <SettingRow id="custom-fonts" layout="inline">
    <button
      type="button"
      class="c-btn c-btn-secondary"
      data-testid="open-server-fonts"
      on:click={() => dialogManager.dialogs$.next([{ component: SettingsServerFontsDialog }])}
    >
      Manage fonts
    </button>
  </SettingRow>
</div>

<style>
  .lang-card {
    background-color: var(--c-raised);
    border: var(--c-border-width) solid var(--c-line);
    border-radius: 0.5rem;
    overflow: hidden;
  }

  .lang-card + .lang-card {
    margin-top: 1rem;
  }

  .lang-card :global(.lang-head) {
    padding: 0.75rem 1rem;
    background-color: var(--c-tint);
    font-weight: 700;
  }

  .lang-card > :global(* + *) {
    border-top: 1px solid var(--c-line);
  }

  @media (min-width: 640px) {
    .lang-card :global(.lang-head) {
      padding-inline: 1.25rem;
    }
  }
</style>
