<script lang="ts">
  /**
   * @license BSD-3-Clause
   * Copyright (c) 2026, ッツ Reader Authors
   * All rights reserved.
   */

  /**
   * WP17: Settings > Audiobooks, "Voice models": the models a book can be read with (chosen per
   * book, list editable), laid out exactly like Voices (the user, 2026-12-25): search, sort,
   * language chips, count, pages; one line each, the rest under Details. The PC downloads a model
   * once (shared by every Windows account) and deletes its files after it is removed here. Each
   * language has its own default, made on its chip. A model being added (tts-model-add.svelte)
   * stands under the list until the PC has read a sentence with it.
   */
  import { onDestroy } from 'svelte';
  import SettingsGroup from '$lib/components/settings/settings-group.svelte';
  import PagedList from '$lib/components/settings/paged-list.svelte';
  import TtsModelAdd from '$lib/components/audio/tts-model-add.svelte';
  import type { GpuWorkerStatus } from '$lib/audio/audio-types';
  import {
    ALL,
    downloadText,
    languageFilters,
    languageName,
    modelDefaultFor,
    modelLanguages,
    modelSourceText,
    modelTestText,
    shortLanguages
  } from '$lib/audio/tts-text';
  import type { TtsModel, TtsModelList, TtsModelTest } from '$lib/audio/tts-types';
  import { confirmDestructive } from '$lib/confirm/confirm';
  import { removeTtsModelCopy } from '$lib/confirm/confirm-copy';
  import { LibraryApiError, type LibraryApi } from '$lib/library/api';
  import { compareText, type ListSort } from '$lib/settings/paged-list';

  export let api: LibraryApi;

  const POLL_MS = 2000;

  let available = true;
  let models: TtsModel[] = [];
  let tests: TtsModelTest[] = [];
  /** The languages books can be read aloud in. */
  let readable: string[] = [];
  let worker: GpuWorkerStatus | null = null;
  let now = Date.now();
  let loaded = false;
  let error = '';
  let added = '';
  let started = false;
  let filter = ALL;
  let openId = 0;
  let timer: ReturnType<typeof setTimeout> | undefined;
  let destroyed = false;

  $: if (api && !started) {
    started = true;
    void load();
  }

  // A chip for the languages books are read in, and those a model was tried with.
  $: shown = new Set([...readable, ...models.flatMap((m) => m.tested ?? modelLanguages(m))]);
  $: filters = languageFilters<TtsModel>(
    [...shown].filter((l) => models.some((m) => modelLanguages(m).includes(l))),
    modelLanguages
  );
  $: if (!filters.some((f) => f.id === filter)) filter = ALL;
  $: defaultsHere = (m: TtsModel) =>
    modelDefaultFor(m).filter((l) => (filter === ALL ? shown.has(l) : l === filter));
  $: sorts = [
    {
      id: 'defaults',
      label: 'Defaults first',
      compare: (a, b) => Number(!!defaultsHere(b).length) - Number(!!defaultsHere(a).length)
    },
    { id: 'added', label: 'As added', compare: (a, b) => a.addedAt - b.addedAt || a.id - b.id },
    { id: 'name', label: 'Name', compare: (a, b) => compareText(a.label, b.label) }
  ] as ListSort<TtsModel>[];

  onDestroy(() => {
    destroyed = true;
    clearTimeout(timer);
  });

  const line = (m: TtsModel, chips: Set<string>) =>
    [shortLanguages(modelLanguages(m).filter((l) => chips.has(l))), m.summary ?? '']
      .filter(Boolean)
      .join(', ');
  const names = (codes: string[]) => codes.map(languageName).join(', ');
  const untested = (m: TtsModel) =>
    m.tested ? modelLanguages(m).filter((l) => !m.tested?.includes(l)) : [];
  const searchText = (m: TtsModel) =>
    `${m.label} ${names(modelLanguages(m))} ${m.summary ?? ''} ${m.source}`;

  function describe(err: unknown): string {
    if (err instanceof LibraryApiError && (err.kind === 'unreachable' || err.kind === 'timeout')) {
      return 'The library server cannot be reached (offline, or the server is down).';
    }
    return (err as Error).message;
  }

  function show(r: TtsModelList) {
    // One that was being tried and is in the list now.
    const joined = tests.find(
      (t) =>
        !t.failed &&
        !r.tests?.some((x) => x.id === t.id) &&
        r.models.some((m) => m.source === t.source)
    );
    if (joined) added = `${joined.label} was added.`;
    available = r.available;
    models = r.models;
    tests = r.tests ?? [];
    loaded = true;
    clearTimeout(timer);
    if (!destroyed && tests.some((t) => !t.failed)) timer = setTimeout(() => void load(), POLL_MS);
  }

  async function load() {
    try {
      const [r, l] = await Promise.all([
        api.ttsModels(),
        readable.length ? null : api.languageVoices().catch(() => [])
      ]);
      if (l) readable = l.map((x) => x.language);
      if (r.tests?.length) worker = await api.gpuWorker().catch(() => worker);
      now = Date.now();
      if (!destroyed) show(r);
      error = '';
    } catch (err) {
      error = describe(err);
      // Offline for a moment: a model being tried is asked about again.
      clearTimeout(timer);
      if (!destroyed && tests.some((t) => !t.failed))
        timer = setTimeout(() => void load(), POLL_MS);
    }
  }

  async function onAdded(r: TtsModelList) {
    added = '';
    const known = new Set(models.map((m) => m.id));
    const back = r.models.find((m) => !known.has(m.id));
    show(r);
    if (back) added = `${back.label} was added.`;
    await load();
  }

  async function removeTest(t: TtsModelTest) {
    try {
      await api.removeTtsModelTest(t.id);
      tests = tests.filter((x) => x.id !== t.id);
      await load();
    } catch (err) {
      error = describe(err);
    }
  }

  async function remove(m: TtsModel) {
    const ok = await confirmDestructive({
      ...removeTtsModelCopy(m.label),
      testid: 'tts-model-remove-confirm',
      confirmTestid: 'tts-model-remove-confirm-button'
    });
    if (!ok) return;
    try {
      await api.removeTtsModel(m.id);
      added = '';
      await load();
    } catch (err) {
      error = describe(err);
    }
  }

  async function makeDefault(m: TtsModel) {
    try {
      models = await api.setDefaultTtsModel(m.id, filter === ALL ? undefined : filter);
    } catch (err) {
      error = describe(err);
    }
  }
</script>

{#if loaded && available}
  <SettingsGroup id="audio-models" testid="tts-models">
    <svelte:fragment slot="before">
      {#if error}
        <p class="c-notice mb-3" role="alert" data-testid="tts-models-error">{error}</p>
      {/if}
    </svelte:fragment>
    {#if models.length === 0}
      <p class="px-5 py-4" data-testid="tts-models-empty">No models. Add one below.</p>
    {:else}
      <PagedList
        items={models}
        pageSize={8}
        text={searchText}
        searchLabel="Search models"
        {sorts}
        {filters}
        bind:filter
        fullTools
        label="Models"
        testid="tts-models-tools"
        let:rows
      >
        <ul data-testid="tts-models-list">
          {#each rows as m (m.id)}
            <li class="s-item c-hover-row" data-testid="tts-model" data-source={m.source}>
              <div class="s-item-main">
                <div class="s-item-title font-mincho text-[15px]">{m.label}</div>
                <div class="s-item-meta" data-testid="tts-model-line">{line(m, shown)}</div>
              </div>
              <div class="s-item-actions">
                {#if defaultsHere(m).length}
                  <span class="c-count" data-testid="tts-model-is-default"
                    >{filter === ALL
                      ? `Default for ${shortLanguages(defaultsHere(m))}`
                      : 'Default'}</span
                  >
                {:else if m.supportsClip !== false}
                  <button
                    class="c-btn c-btn-secondary c-btn-sm"
                    data-testid="tts-model-default"
                    on:click={() => makeDefault(m)}
                  >
                    Make default
                  </button>
                {/if}
                <button
                  class="c-btn c-btn-secondary c-btn-sm details"
                  data-testid="tts-model-details"
                  aria-expanded={openId === m.id}
                  on:click={() => (openId = openId === m.id ? 0 : m.id)}
                >
                  {openId === m.id ? 'Hide' : 'Details'}
                </button>
              </div>
              {#if openId === m.id}
                <div class="grid w-full gap-1 text-sm" data-testid="tts-model-more">
                  <p data-testid="tts-model-languages">
                    Reads {names(m.tested ?? modelLanguages(m))}.
                    {#if untested(m).length}
                      <span class="text-c-muted">Not tested: {names(untested(m))}.</span>
                    {/if}
                  </p>
                  {#if m.note}<p data-testid="tts-model-note">{m.note}</p>{/if}
                  {#if m.licence}<p>Licence: {m.licence}</p>{/if}
                  {#if m.size}<p>Download: {downloadText(m.size)}</p>{/if}
                  <p class="break-all text-xs text-c-muted">{modelSourceText(m)}</p>
                  <div class="mt-1">
                    <button
                      class="c-btn c-btn-secondary c-btn-sm danger"
                      data-testid="tts-model-remove"
                      on:click={() => remove(m)}
                    >
                      Remove…
                    </button>
                  </div>
                </div>
              {/if}
            </li>
          {/each}
        </ul>
      </PagedList>
    {/if}
    {#if tests.length || added}
      <ul class="tests" aria-live="polite">
        {#each tests as t (t.id)}
          <li class="s-item c-hover-row" data-testid="tts-model-test" data-failed={t.failed}>
            <div class="s-item-main">
              <div class="s-item-title font-mincho text-[15px]">{t.label}</div>
              <div class="text-sm" data-testid="tts-model-test-text">
                {modelTestText(t, worker, now)}
              </div>
            </div>
            <div class="s-item-actions">
              <button
                class="c-btn c-btn-secondary c-btn-sm"
                data-testid="tts-model-test-remove"
                on:click={() => removeTest(t)}
              >
                {t.failed ? 'Dismiss' : 'Stop'}
              </button>
            </div>
          </li>
        {/each}
        {#if added}<li class="s-item text-sm" data-testid="tts-model-added">{added}</li>{/if}
      </ul>
    {/if}
    <TtsModelAdd {api} {models} {readable} on:added={(ev) => onAdded(ev.detail)} />
  </SettingsGroup>
{/if}

<style>
  .danger {
    color: var(--c-danger);
  }

  .details {
    /* As wide for Hide as for Details: nothing moves under the finger. */
    width: 5rem;
  }

  .tests {
    border-top: 1px solid var(--c-line);
  }
</style>
