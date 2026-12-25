<script lang="ts">
  /**
   * @license BSD-3-Clause
   * Copyright (c) 2026, ッツ Reader Authors
   * All rights reserved.
   */

  /**
   * Settings > Audiobooks > Voices, Edit (the user, 2026-12-25): a voice's name, its language and
   * the words of its clip. The server refuses another language for a default voice.
   */
  import { createEventDispatcher } from 'svelte';
  import { languageName, voiceLanguage } from '$lib/audio/tts-text';
  import type { LanguageVoice, VoicePreset } from '$lib/audio/tts-types';
  import { LibraryApiError, type LibraryApi } from '$lib/library/api';

  export let api: LibraryApi;
  export let voice: VoicePreset;
  export let languages: LanguageVoice[];

  const dispatch = createEventDispatcher<{ saved: VoicePreset; cancel: void }>();
  let name = voice.name;
  let language = voiceLanguage(voice);
  let words = voice.words ?? '';
  let saving = false;
  let error = '';

  $: moved = language !== voiceLanguage(voice);
  $: wordsChanged = !!words.trim() && words.trim() !== (voice.words ?? '');

  async function save() {
    if (saving || !name.trim()) return;
    saving = true;
    error = '';
    try {
      const saved = await api.editVoice(voice.id, {
        name: name.trim(),
        ...(moved ? { language } : {}),
        ...(wordsChanged ? { words: words.trim() } : {})
      });
      dispatch('saved', saved);
    } catch (err) {
      error =
        err instanceof LibraryApiError && (err.kind === 'unreachable' || err.kind === 'timeout')
          ? 'The library server cannot be reached (offline, or the server is down).'
          : (err as Error).message;
    } finally {
      saving = false;
    }
  }
</script>

<form
  class="grid w-full gap-3 text-sm"
  data-testid="voice-edit-form"
  on:submit|preventDefault={save}
>
  <div class="grid gap-3 sm:grid-cols-2">
    <label class="grid gap-1">
      <span class="text-c-muted">Name</span>
      <input
        class="c-input w-full text-base"
        maxlength="60"
        bind:value={name}
        data-testid="voice-edit-name"
      />
    </label>
    {#if languages.length > 1}
      <label class="grid gap-1">
        <span class="text-c-muted">Language spoken in it</span>
        <select
          class="c-input block w-full text-base"
          bind:value={language}
          data-testid="voice-edit-language"
        >
          {#each languages as l (l.language)}
            <option value={l.language}>{l.name}</option>
          {/each}
        </select>
      </label>
    {/if}
  </div>
  <label class="grid gap-1">
    <span class="text-c-muted">What is said in it, word for word</span>
    <textarea
      class="c-input min-h-[7rem] py-2 text-base"
      lang={language}
      maxlength="4000"
      bind:value={words}
      data-testid="voice-edit-words"
    />
    <span class="text-c-muted" data-testid="voice-edit-hint">
      {#if language === 'ja'}
        Japanese books don't need it.
      {:else if moved && !wordsChanged}
        After you save, the PC listens to it again in {languageName(language)} and writes this down.
      {:else}
        Every word of it: with a part missing, the voice rambles or skips text.
      {/if}
    </span>
  </label>
  {#if error}
    <p class="c-notice" role="alert" data-testid="voice-edit-error">{error}</p>
  {/if}
  <div class="flex flex-wrap gap-2">
    <button
      class="c-btn c-btn-secondary c-btn-sm"
      data-testid="voice-edit-save"
      disabled={saving || !name.trim()}
    >
      {saving ? 'Saving…' : 'Save'}
    </button>
    <button
      type="button"
      class="c-btn c-btn-ghost c-btn-sm"
      data-testid="voice-edit-cancel"
      on:click={() => dispatch('cancel')}
    >
      Cancel
    </button>
  </div>
</form>
