<script lang="ts">
  /**
   * @license BSD-3-Clause
   * Copyright (c) 2026, ッツ Reader Authors
   * All rights reserved.
   */

  /**
   * The open book's language and how it was decided, and "Show with": another language's
   * settings for this book only (docs/design/reader-languages.md sections 5 and 14).
   */
  import { createEventDispatcher } from 'svelte';
  import Modal from '$lib/components/modal/modal.svelte';
  import ModalSection from '$lib/components/modal/modal-section.svelte';
  import SettingChoice from '$lib/components/settings/setting-choice.svelte';
  import { lookOf } from '$lib/reader-language/book-look';
  import {
    languageLabel,
    listedLanguages,
    lookLanguage,
    usableShowWith
  } from '$lib/reader-language/language-looks';
  import { languageReason } from '$lib/reader-language/language-words';
  import type { OpenedLanguage } from '$lib/reader-language/opened-language';

  export let title = '';
  export let opened: OpenedLanguage;
  /** Saves the choice and shows the book with it. Throws when it can't be saved. */
  export let onShowWith: (language: string | null) => Promise<void>;

  const dispatch = createEventDispatcher<{ close: void }>();
  const OWN = '';

  let showWith = usableShowWith(opened.showWith) ?? OWN;
  let failed = '';
  let saving = false;

  $: listed = lookLanguage(opened.language) !== null;
  $: options = [
    { id: OWN, text: listed ? `${languageLabel(opened.language)} (its own)` : 'As usual' },
    ...listedLanguages()
      .filter((l) => !l.same && l.id !== lookLanguage(opened.language))
      .map((l) => ({ id: l.id, text: `${l.label} settings` }))
  ];
  $: writing =
    lookOf(showWith || lookLanguage(opened.language) || 'ja').settings.writingMode.getValue() ===
    'vertical-rl'
      ? 'vertical'
      : 'horizontal';

  async function pick(language: string) {
    failed = '';
    saving = true;
    try {
      await onShowWith(language || null);
      opened = { ...opened, showWith: language || null };
    } catch (error) {
      failed = `Not saved: ${(error as Error)?.message ?? error}`;
      showWith = usableShowWith(opened.showWith) ?? OWN;
    } finally {
      saving = false;
    }
  }
</script>

<Modal
  title="Language of this book"
  subtitle={title}
  size="sm"
  zIndex={60}
  testid="book-language-dialog"
  on:close={() => dispatch('close')}
>
  <ModalSection title={languageLabel(opened.language)}>
    <p data-testid="book-language-reason">{languageReason(opened)}</p>
    {#if !listed}
      <p class="mt-2 text-sm">
        {languageLabel(opened.language)} has no settings of its own yet: add it in Settings › Reader
        › Languages.
      </p>
    {/if}
  </ModalSection>
  <ModalSection
    title="Show with"
    hint="Only how this book looks, on every device that has the language. Its language stays the same, and nothing is sent to Calibre."
  >
    <SettingChoice
      {options}
      bind:value={showWith}
      label="Show this book with"
      disabled={saving}
      testid="book-show-with"
      on:change={({ detail }) => void pick(detail)}
    />
    <p class="mt-2 text-sm">Now {writing}.</p>
    {#if failed}<p class="mt-2" role="alert">{failed}</p>{/if}
  </ModalSection>
</Modal>
