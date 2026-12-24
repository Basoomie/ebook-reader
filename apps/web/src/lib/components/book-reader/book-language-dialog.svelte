<script lang="ts">
  /**
   * @license BSD-3-Clause
   * Copyright (c) 2026, ッツ Reader Authors
   * All rights reserved.
   */

  /**
   * The open book's language, how it was decided and Change: the user's own mark, which the
   * server saves to Calibre by itself. Then "Show with": another language's settings for this
   * book only (docs/design/reader-languages.md sections 5, 14 and 16).
   */
  import { createEventDispatcher, onDestroy } from 'svelte';
  import { pagePath } from '$lib/data/env';
  import Modal from '$lib/components/modal/modal.svelte';
  import ModalSection from '$lib/components/modal/modal-section.svelte';
  import LanguagePicker from '$lib/components/book-reader/language-picker.svelte';
  import SettingChoice from '$lib/components/settings/setting-choice.svelte';
  import { languageLooks$, unknownBookLanguage$ } from '$lib/data/store';
  import { lookOf } from '$lib/reader-language/book-look';
  import {
    addableLanguages,
    languageLabel,
    listedLanguages,
    lookLanguage,
    usableShowWith
  } from '$lib/reader-language/language-looks';
  import {
    markStanding,
    standingWords,
    type MarkStanding
  } from '$lib/reader-language/language-mark';
  import { languageReason } from '$lib/reader-language/language-words';
  import type { OpenedLanguage } from '$lib/reader-language/opened-language';

  export let title = '';
  export let opened: OpenedLanguage;
  /** Marks the book's language and shows it that way. Throws when it can't be saved. */
  export let onMark: (language: string) => Promise<OpenedLanguage>;
  /** Saves the choice and shows the book with it. Throws when it can't be saved. */
  export let onShowWith: (language: string | null) => Promise<void>;

  const dispatch = createEventDispatcher<{ close: void }>();
  const OWN = '';

  let showWith = usableShowWith(opened.showWith) ?? OWN;
  let failed = '';
  let saving = false;

  let picking = false;
  let markFailed = '';
  /** Where the mark stands in Calibre; null until the server was asked. */
  let standing: MarkStanding | null = null;
  let asking: ReturnType<typeof setTimeout> | undefined;
  let closed = false;
  const ASK_AGAIN_MS = 3000;

  async function askStanding() {
    clearTimeout(asking);
    const { bookId, language, from } = opened;
    if (from !== 'mark' || !bookId) return;
    const answer = await markStanding(bookId, language);
    if (closed || opened.language !== language) return;
    standing = answer;
    if (answer.state === 'waiting' || answer.state === 'no_answer')
      asking = setTimeout(() => void askStanding(), ASK_AGAIN_MS);
  }

  void askStanding();
  onDestroy(() => {
    closed = true;
    clearTimeout(asking);
  });

  async function mark({ detail }: CustomEvent<string>) {
    markFailed = '';
    saving = true;
    try {
      opened = await onMark(detail);
      showWith = usableShowWith(opened.showWith) ?? OWN;
      picking = false;
      standing = null;
      void askStanding();
    } catch (error) {
      markFailed = `Not saved: ${(error as Error)?.message ?? error}`;
    } finally {
      saving = false;
    }
  }

  $: addable = !listed && addableLanguages($languageLooks$).some((l) => l.id === opened.language);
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
    <div class="flex items-start justify-between gap-3">
      <p class="min-w-0" data-testid="book-language-reason">{languageReason(opened)}</p>
      <button
        type="button"
        class="c-btn c-btn-secondary c-btn-sm shrink-0"
        aria-expanded={picking}
        data-testid="book-language-change"
        on:click={() => (picking = !picking)}>{picking ? 'Keep it' : 'Change'}</button
      >
    </div>
    {#if opened.from === 'mark'}
      <p class="mt-1 text-sm" role="status" data-testid="book-language-standing">
        {opened.bookId
          ? standingWords(standing)
          : 'The library server doesn’t know this book, so only this device remembers it.'}
      </p>
    {/if}
    {#if !listed}
      <p class="mt-2 text-sm" data-testid="book-language-no-settings">
        {#if addable}
          {languageLabel(opened.language)} has no settings on this device, so the book is shown with
          those of {languageLabel($unknownBookLanguage$)}.
          <a class="c-link" href="{pagePath}/settings?tab=reader#setting-book-languages"
            >Add {languageLabel(opened.language)} in Settings</a
          >
        {:else}
          {languageLabel(opened.language)} is read from right to left, which the reader can’t do yet.
        {/if}
      </p>
    {/if}
    {#if picking}
      <div class="mt-3">
        <p class="mb-2 text-sm">
          The reader uses what you pick at once, on every device, and saves it to Calibre by itself.
        </p>
        <LanguagePicker current={opened.language} disabled={saving} on:pick={mark} />
      </div>
    {/if}
    {#if markFailed}<p class="mt-2" role="alert">{markFailed}</p>{/if}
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
