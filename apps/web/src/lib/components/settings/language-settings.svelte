<script lang="ts">
  /**
   * @license BSD-3-Clause
   * Copyright (c) 2026, ッツ Reader Authors
   * All rights reserved.
   */

  /**
   * Settings › Reader › Languages (docs/design/reader-languages.md section 14): the languages
   * with a look of their own on this device, adding one, and "Books with no known language".
   */
  import SettingChoice from '$lib/components/settings/setting-choice.svelte';
  import SettingRow from '$lib/components/settings/setting-row.svelte';
  import LanguageLookDialog from '$lib/components/settings/language-look-dialog.svelte';
  import type { ToggleOption } from '$lib/components/button-toggle-group/toggle-option';
  import { dialogManager } from '$lib/data/dialog-manager';
  import {
    customThemes$,
    einkMode$,
    languageLooks$,
    theme$,
    unknownBookLanguage$
  } from '$lib/data/store';
  import { BOOK_LOOK_KEYS, lookOf } from '$lib/reader-language/book-look';
  import {
    addableLanguages,
    changeLanguage,
    languageLabel,
    listedLanguages,
    lookLanguage,
    type ListedLanguage
  } from '$lib/reader-language/language-looks';
  import { themeLook } from '$lib/reader-language/theme-look';
  import { combineLatest, map } from 'rxjs';

  export let existingThemes: ToggleOption<string>[] = [];

  // Japanese's values are settings of their own, so they are watched too.
  const japanese = lookOf('ja').settings;
  const changed$ = combineLatest([
    languageLooks$,
    japanese.writingMode,
    japanese.fontFamilyGroupOne,
    japanese.fontSize,
    theme$,
    customThemes$,
    einkMode$
  ]).pipe(map(() => ({})));

  $: languages = listedLanguages($languageLooks$);
  $: addable = addableLanguages($languageLooks$);
  $: summaries = summariesOf(languages, $changed$);
  // A language set on another device may not be in this device's list.
  $: unknownChoices = languages.some((l) => l.id === $unknownBookLanguage$)
    ? languages
    : [...languages, { id: $unknownBookLanguage$, label: languageLabel($unknownBookLanguage$) }];

  const summariesOf = (list: ListedLanguage[], _changed: unknown) =>
    Object.fromEntries(list.map((l) => [l.id, summary(l)]));

  function summary(language: ListedLanguage) {
    if (language.same) return `Same as ${languageLabel(language.same)}`;
    const { writingMode, fontFamilyGroupOne, fontSize } = lookOf(language.id).settings;
    const set = einkMode$.getValue()
      ? {}
      : themeLook(customThemes$.getValue()[theme$.getValue()], language.id);
    return [
      writingMode.getValue() === 'vertical-rl' ? 'Vertical' : 'Horizontal',
      set.fontFamilyGroupOne ?? fontFamilyGroupOne.getValue(),
      `size ${set.fontSize ?? fontSize.getValue()}`
    ].join(', ');
  }

  function edit(language: string) {
    dialogManager.dialogs$.next([
      { component: LanguageLookDialog, props: { language, existingThemes } }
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
    adding = '';
    addAs = 'en';
  }

  const usedChoices = [
    { id: 'en', text: 'Same as English' },
    { id: 'ja', text: 'Same as Japanese' },
    { id: 'own', text: 'Its own' }
  ];
</script>

<SettingRow id="book-languages" layout="stack" let:labelId>
  <ul class="w-full" aria-labelledby={labelId} data-testid="language-list">
    {#each languages as language (language.id)}
      <li
        class="flex flex-wrap items-center justify-between gap-2 border-t border-c-line py-2 first:border-t-0"
        data-testid="language-{language.id}"
      >
        <span class="min-w-0 flex-1">
          <span class="block font-medium">{language.label}</span>
          <span class="block break-words text-sm text-c-muted">{summaries[language.id]}</span>
        </span>
        {#if language.same}
          <button
            type="button"
            class="c-btn c-btn-secondary c-btn-sm"
            on:click={() => {
              setUsed(language.id, 'own');
              edit(language.id);
            }}>Give it its own</button
          >
        {:else}
          <button
            type="button"
            class="c-btn c-btn-secondary c-btn-sm"
            aria-label="Edit {language.label}"
            on:click={() => edit(language.id)}>Edit</button
          >
        {/if}
        {#if language.id !== 'ja' && language.id !== 'en'}
          <button
            type="button"
            class="c-btn c-btn-ghost c-btn-sm"
            aria-label="Remove {language.label}"
            on:click={() => changeLanguage(language.id, null)}>Remove</button
          >
        {/if}
      </li>
    {/each}
  </ul>
</SettingRow>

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

<SettingRow id="unknown-language" settingKey="unknownBookLanguage" let:labelId>
  <select
    class="c-input w-full max-w-xs pr-10"
    aria-labelledby={labelId}
    bind:value={$unknownBookLanguage$}
    data-testid="unknown-language"
  >
    {#each unknownChoices as language (language.id)}
      <option value={language.id}>
        {language.label}{lookLanguage(language.id, $languageLooks$) ? '' : ' (not set up here)'}
      </option>
    {/each}
  </select>
</SettingRow>
