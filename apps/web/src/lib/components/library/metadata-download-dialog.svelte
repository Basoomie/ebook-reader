<script lang="ts">
  /**
   * @license BSD-3-Clause
   * Copyright (c) 2026, ッツ Reader Authors
   * All rights reserved.
   */

  /**
   * Downloads the details Calibre keeps of books, never the book files (2026-12-26):
   * - from Settings > Data: every book of the ticked libraries, as Excel, CSV or Calibre's own
   *   database;
   * - from select mode's Download menu (`ids`): the selected books, as Excel or CSV.
   *
   * The server makes the file (a bar with the time left and Cancel), then the browser
   * downloads it itself. Closes once the download starts; a failure stays here with its reason.
   */
  import { createEventDispatcher, onDestroy, onMount } from 'svelte';
  import BulkDownloadProgress from '$lib/components/library/bulk-download-progress.svelte';
  import Modal from '$lib/components/modal/modal.svelte';
  import ModalSection from '$lib/components/modal/modal-section.svelte';
  import type { LibraryApi } from '$lib/library/api';
  import {
    bookCount,
    formatChoices,
    libraryLine,
    progressText,
    type MetadataFormat,
    type MetadataLibrary
  } from '$lib/library/metadata-download';
  import { listTitles, saveLink, whenReady } from '$lib/library/zip-job';
  import { formatWhen } from '$lib/notes/notes-format';

  export let api: LibraryApi;
  /** The selected books; absent = whole libraries. */
  export let ids: string[] | undefined = undefined;
  /** How many of `ids` are in Calibre (the menu's count). */
  export let count = ids?.length ?? 0;

  const dispatch = createEventDispatcher<{ close: void }>();
  const choices = formatChoices(ids !== undefined);

  let libraries: MetadataLibrary[] | null = null;
  let ticked = new Set<string>();
  let format: MetadataFormat = 'xlsx';
  let descriptions = true;
  let share = false;
  let error = '';
  /** Books the finished file doesn't hold: said here, so the dialog stays open. */
  let leftOut = '';

  let progress: { done: number; total: number; startedAt: number } | null = null;
  let controller: AbortController | undefined;
  let token = '';

  onMount(async () => {
    if (ids) return;
    try {
      libraries = await api.metadataLibraries();
      ticked = new Set(libraries.filter((l) => l.books !== null).map((l) => l.id));
    } catch (err) {
      error = `Couldn’t list your libraries: ${(err as Error).message}`;
    }
  });

  onDestroy(cancel);

  function cancel() {
    controller?.abort();
    controller = undefined;
    if (token) void api.cancelZip(token).catch(() => undefined);
    token = '';
    progress = null;
  }

  function toggle(id: string, on: boolean) {
    const next = new Set(ticked);
    if (on) next.add(id);
    else next.delete(id);
    ticked = next;
  }

  async function download() {
    if (progress) return;
    error = '';
    leftOut = '';
    const ctl = new AbortController();
    controller = ctl;
    progress = { done: 0, total: 0, startedAt: Date.now() };
    try {
      const started = await api.startMetadata({
        format,
        descriptions,
        share: share && format !== 'calibre',
        ...(ids ? { ids } : { libraries: [...ticked] })
      });
      if (ctl.signal.aborted) {
        void api.cancelZip(started).catch(() => undefined);
        return;
      }
      token = started;
      const file = await whenReady(api, token, ctl.signal, (done, total) => {
        if (progress) progress = { ...progress, done, total };
      });
      if (!file) return;
      saveLink(api.absolute(file.url));
      token = '';
      if (file.skipped.length) {
        leftOut = `The download has started, without ${bookCount(file.skipped.length)} no longer in Calibre: ${listTitles(file.skipped)}`;
      } else {
        dispatch('close');
      }
    } catch (err) {
      if (!ctl.signal.aborted) error = (err as Error).message;
    } finally {
      if (controller === ctl) {
        controller = undefined;
        token = '';
        progress = null;
      }
    }
  }
</script>

{#if progress}
  <BulkDownloadProgress
    heading={format === 'calibre' ? 'Preparing Calibre’s database' : 'Preparing the file'}
    done={progress.done}
    total={progress.total}
    countText={progressText(format, progress.done, progress.total)}
    startedAt={progress.startedAt}
    on:cancel={cancel}
  />
{:else}
  <Modal
    title={ids ? `Details of ${bookCount(count)}` : 'Download Calibre metadata'}
    size="md"
    testid="metadata-download"
    on:close
  >
    {#if !ids}
      <ModalSection title="Libraries">
        {#if libraries?.length}
          <ul class="flex flex-col gap-1">
            {#each libraries as library (library.id)}
              <li>
                <label class="flex items-start gap-3 py-2">
                  <input
                    type="checkbox"
                    class="mt-1"
                    checked={ticked.has(library.id)}
                    disabled={library.books === null}
                    data-testid="metadata-library"
                    on:change={(e) => toggle(library.id, e.currentTarget.checked)}
                  />
                  <span class="min-w-0">
                    <span class="block font-medium [overflow-wrap:anywhere]">{library.name}</span>
                    <span class="block text-sm text-c-muted">
                      {libraryLine(library, formatWhen)}
                    </span>
                  </span>
                </label>
              </li>
            {/each}
          </ul>
        {:else if libraries}
          <p class="text-sm text-c-muted">The server has no Calibre library switched on.</p>
        {:else if !error}
          <p class="text-sm text-c-muted">Loading your libraries…</p>
        {/if}
      </ModalSection>
    {/if}
    <ModalSection title="File type">
      <div class="flex flex-col gap-1" role="radiogroup" aria-label="File type">
        {#each choices as choice (choice.id)}
          <label class="flex items-start gap-3 py-2">
            <input
              type="radio"
              class="mt-1"
              value={choice.id}
              bind:group={format}
              data-testid="metadata-format-{choice.id}"
            />
            <span class="min-w-0">
              <span class="block font-medium">{choice.label}</span>
              <span class="block text-sm text-c-muted">{choice.hint}</span>
            </span>
          </label>
        {/each}
      </div>
    </ModalSection>
    <ModalSection title="What it holds">
      <label class="flex items-start gap-3 py-2" class:opacity-60={format === 'calibre'}>
        {#if format === 'calibre'}
          <input type="checkbox" class="mt-1" checked disabled />
        {:else}
          <input
            type="checkbox"
            class="mt-1"
            bind:checked={descriptions}
            data-testid="metadata-descriptions"
          />
        {/if}
        <span class="min-w-0">
          <span class="block font-medium">Include descriptions</span>
          <span class="block text-sm text-c-muted">
            {format === 'calibre'
              ? 'Calibre’s database always has them.'
              : 'Without them the file is much smaller.'}
          </span>
        </span>
      </label>
      <label class="flex items-start gap-3 py-2" class:opacity-60={format === 'calibre'}>
        {#if format === 'calibre'}
          <input type="checkbox" class="mt-1" disabled />
        {:else}
          <input type="checkbox" class="mt-1" bind:checked={share} data-testid="metadata-share" />
        {/if}
        <span class="min-w-0">
          <span class="block font-medium">Copy to share</span>
          <span class="block text-sm text-c-muted">
            {format === 'calibre'
              ? 'Not possible: it is an exact copy of your own library file.'
              : 'For someone else: leaves out your ratings, own tags, file formats and when you added a book, and IDs that can show where a file came from.'}
          </span>
        </span>
      </label>
    </ModalSection>
    <svelte:fragment slot="footer">
      {#if error}
        <p class="c-modal-error" role="alert" data-testid="metadata-error">
          <span aria-hidden="true">⚠</span>{error}
        </p>
      {:else if leftOut}
        <p class="text-sm" role="status" data-testid="metadata-left-out">{leftOut}</p>
      {/if}
      <button
        type="button"
        class="c-btn c-btn-primary"
        disabled={!ids && !ticked.size}
        data-testid="metadata-start"
        on:click={download}
      >
        Download
      </button>
    </svelte:fragment>
  </Modal>
{/if}
