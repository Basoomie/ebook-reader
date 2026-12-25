<script lang="ts">
  /**
   * @license BSD-3-Clause
   * Copyright (c) 2026, ッツ Reader Authors
   * All rights reserved.
   */

  /**
   * Settings > Audiobooks > Voice models, "Add a model" (the user, 2026-12-25): any language, a
   * model of the list or one by its Hugging Face name. All the languages it reads are filled in
   * from its makers' list; only where they give none the user may tick them. The PC reads a test
   * sentence first, and the model is added only if that works.
   */
  import { createEventDispatcher } from 'svelte';
  import { downloadText, languageName } from '$lib/audio/tts-text';
  import type { TtsModel, TtsModelList, TtsModelOffer, TtsModelOffers } from '$lib/audio/tts-types';
  import { LibraryApiError, type LibraryApi } from '$lib/library/api';
  import { settingDomId } from '$lib/settings/settings-catalog';

  export let api: LibraryApi;
  export let models: TtsModel[];
  /** The languages books can be read aloud in. */
  export let readable: string[];

  const BY_NAME = 'by-name';
  const dispatch = createEventDispatcher<{ added: TtsModelList }>();

  let open = false;
  let offers: TtsModelOffers | null = null;
  let language = 'en';
  let choice = '';
  let name = '';
  /** What Hugging Face said of the name typed. */
  let found: TtsModelOffer | null = null;
  let ticked: string[] = [];
  let busy = false;
  let error = '';

  $: fitting = (offers?.offers ?? []).filter(
    (o) =>
      (o.languages ? o.languages.includes(language) : language !== 'ja') &&
      !models.some((m) => m.source === o.source && (m.tested ?? m.languages)?.includes(language))
  );
  $: if (offers && choice !== BY_NAME && !fitting.some((o) => o.source === choice))
    choice = fitting[0]?.source ?? BY_NAME;
  $: byName = choice === BY_NAME;
  $: offer = byName ? found : (fitting.find((o) => o.source === choice) ?? null);
  $: asksLanguages = !!offer && !offer.languages && !offer.present && language !== 'ja';
  $: others = ticked.filter((l) => l !== language);
  $: resetFor(language, choice, name);

  function resetFor(..._changed: string[]) {
    found = null;
    ticked = [];
    error = '';
  }

  function describe(err: unknown): string {
    if (err instanceof LibraryApiError && (err.kind === 'unreachable' || err.kind === 'timeout')) {
      return 'The library server cannot be reached (offline, or the server is down).';
    }
    return (err as Error).message;
  }

  async function toggle() {
    open = !open;
    if (!open) return;
    error = '';
    try {
      offers = await api.ttsModelOffers();
    } catch (err) {
      error = describe(err);
    }
  }

  async function go() {
    if (busy || (byName && !name.trim())) return;
    busy = true;
    error = '';
    try {
      if (byName && !found) {
        found = await api.checkTtsModel({ source: name.trim(), language });
        return;
      }
      if (!offer) return;
      const list = await api.addTtsModel({
        source: offer.source,
        language,
        ...(asksLanguages ? { languages: others } : {})
      });
      open = false;
      name = '';
      choice = '';
      dispatch('added', list);
    } catch (err) {
      error = describe(err);
    } finally {
      busy = false;
    }
  }

  const facts = (o: TtsModelOffer) =>
    `${o.size ? `Download: ${downloadText(o.size)}. ` : ''}Licence: ${o.licence ?? 'not stated'}.`;
</script>

<div class="add" id={settingDomId('voice-model-add')}>
  <div class="add-head">
    <span class="font-semibold">Add a model</span>
    <button
      class="c-btn c-btn-secondary c-btn-sm add-toggle"
      data-testid="tts-model-add-open"
      aria-expanded={open}
      on:click={toggle}
    >
      {open ? 'Close' : 'Add…'}
    </button>
  </div>
  {#if open && offers}
    <form class="add-body" data-testid="tts-model-add-form" on:submit|preventDefault={go}>
      <div class="grid gap-3 sm:grid-cols-2">
        <label class="grid gap-1 text-sm">
          <span class="text-c-muted">Language</span>
          <select
            class="c-input block w-full text-base"
            bind:value={language}
            on:change={() => (choice = name.trim() ? BY_NAME : '')}
            data-testid="tts-model-language"
          >
            {#each offers.languages as l (l.code)}
              <option value={l.code}>{l.name}</option>
            {/each}
          </select>
        </label>
        <label class="grid gap-1 text-sm">
          <span class="text-c-muted">Model</span>
          <select
            class="c-input block w-full text-base"
            bind:value={choice}
            data-testid="tts-model-choice"
          >
            {#each fitting as o (o.source)}
              <option value={o.source}>{o.label}{o.present ? ' (already on your PC)' : ''}</option>
            {/each}
            <option value={BY_NAME}>Another model, by name…</option>
          </select>
        </label>
      </div>
      {#if byName}
        <label class="grid gap-1 text-sm">
          <span class="text-c-muted">Hugging Face name</span>
          <input
            class="c-input w-full text-base"
            placeholder="Aratako/Irodori-TTS-v4.1-Small"
            autocomplete="off"
            autocapitalize="off"
            spellcheck="false"
            bind:value={name}
            data-testid="tts-model-source"
          />
        </label>
      {/if}
      <p class="text-sm text-c-muted" data-testid="tts-model-facts">
        {#if offer}
          {offer.present ? `No download. ${languageName(language)} is added to it.` : facts(offer)}
          {#if offer.languages && offer.languages.length > 1 && !offer.present}
            Reads {offer.languages.map(languageName).join(', ')}.
          {/if}
        {:else}
          The app first checks that your PC can run it, and says so if it can't.
        {/if}
        {#if !readable.includes(language)}
          Books in {languageName(language)} can't be read aloud yet, so this model waits until {languageName(
            language
          )} is set up.
        {/if}
      </p>
      {#if asksLanguages}
        <details class="text-sm" data-testid="tts-model-ticks">
          <summary class="add-ticks">
            Its makers don't list its languages. Others it reads ({others.length} ticked)
          </summary>
          <div class="grid grid-cols-2 gap-x-3 sm:grid-cols-4">
            {#each offers.languages.filter((l) => l.code !== language && l.code !== 'ja') as l (l.code)}
              <label class="flex min-h-[2.75rem] items-center gap-2">
                <input
                  type="checkbox"
                  class="h-5 w-5 shrink-0"
                  value={l.code}
                  bind:group={ticked}
                />
                {l.name}
              </label>
            {/each}
          </div>
        </details>
      {/if}
      {#if error}
        <p class="c-notice" role="alert" data-testid="tts-model-add-error">{error}</p>
      {/if}
      <div class="flex flex-wrap items-center gap-3">
        <button
          class="c-btn c-btn-secondary"
          data-testid="tts-model-add"
          disabled={busy || (byName && !name.trim())}
        >
          {#if byName && !found}
            {busy ? 'Checking…' : 'Check this model'}
          {:else}
            {busy ? 'Adding…' : 'Add and test'}
          {/if}
        </button>
        {#if offer}
          <span class="flex-1 basis-60 text-sm text-c-muted">
            Your PC reads one test sentence. If that fails, the model isn't added.
          </span>
        {/if}
      </div>
    </form>
  {:else if open && error}
    <p class="c-notice mx-4 mb-4 text-sm sm:mx-5" role="alert">{error}</p>
  {/if}
</div>

<style>
  .add {
    border-top: 1px solid var(--c-line);
  }

  .add-head {
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 1rem;
    padding: 0.75rem 1rem;
  }

  .add-toggle {
    width: 5rem;
  }

  .add-body {
    display: grid;
    gap: 0.75rem;
    padding: 0 1rem 1rem;
  }

  .add-ticks {
    min-height: 2.75rem;
    padding: 0.625rem 0;
    cursor: pointer;
  }

  @media (min-width: 640px) {
    .add-head {
      padding: 0.75rem 1.25rem;
    }

    .add-body {
      padding: 0 1.25rem 1.25rem;
    }
  }
</style>
