<script lang="ts">
  /**
   * @license BSD-3-Clause
   * Copyright (c) 2026, ッツ Reader Authors
   * All rights reserved.
   */

  /**
   * Manga part E on /cleanup: "Text from the pages", the whole-library run of this library's
   * picture books (Off / On, Pause, the time window; no Preview: Off already shows the list and
   * the time it would take, user 2026-12-02), the share read with the time
   * left, the book being read, the books next and those that could not be read.
   */
  import { onDestroy, onMount } from 'svelte';
  import type { CleanupApi } from '$lib/cleanup/cleanup-api';
  import { n } from '$lib/cleanup/cleanup-text';
  import { pagePath } from '$lib/data/env';
  import { bookDetailsHref } from '$lib/library/format';
  import {
    OCR_KIND_LABELS,
    OCR_MODE_LABELS,
    doneShare,
    timeLeftText,
    type OcrBulkMode,
    type OcrBulkStatus,
    type OcrSettings
  } from '$lib/ocr/ocr-text';

  export let api: CleanupApi;

  const MODES: OcrBulkMode[] = ['off', 'on'];
  const POLL_MS = 15000;
  const HINTS: Record<OcrBulkMode, string> = {
    off: 'Nothing is read.',
    analyse:
      'Lists the picture books that would be read and how long it would take; nothing is read.',
    on: 'Reads the books one at a time on the PC, only while it has no other work.'
  };

  let status: OcrBulkStatus | null = null;
  let settings: OcrSettings | null = null;
  let from = '';
  let to = '';
  let error = '';
  let busy = false;
  let timer: ReturnType<typeof setTimeout> | undefined;
  let destroyed = false;

  $: share = status ? doneShare(status) : null;
  $: left = status ? timeLeftText(status.secondsLeft) : '';

  async function refresh() {
    clearTimeout(timer);
    try {
      status = await api.ocrBulk();
      if (!settings) {
        settings = await api.ocrSettings();
        from = settings.windowFrom;
        to = settings.windowTo;
      }
      error = '';
    } catch (err) {
      error = (err as Error).message;
    }
    if (!destroyed)
      timer = setTimeout(
        () => void refresh(),
        document.visibilityState === 'hidden' ? POLL_MS * 4 : POLL_MS
      );
  }

  onMount(() => void refresh());
  onDestroy(() => {
    destroyed = true;
    clearTimeout(timer);
  });

  async function act(fn: () => Promise<OcrBulkStatus>) {
    error = '';
    busy = true;
    try {
      status = await fn();
    } catch (err) {
      error = (err as Error).message;
    } finally {
      busy = false;
    }
  }

  async function saveWindow() {
    error = '';
    busy = true;
    try {
      settings = await api.saveOcrSettings({ windowFrom: from, windowTo: to });
      status = await api.ocrBulk();
    } catch (err) {
      error = (err as Error).message;
    } finally {
      busy = false;
    }
  }
</script>

<div class="c-tile flex flex-col gap-2 rounded p-3" data-testid="ocr-card">
  <div class="flex flex-wrap items-center justify-between gap-2">
    <h3 class="font-mincho font-bold">Text from the pages</h3>
    {#if status}
      <div class="flex flex-wrap gap-2" role="radiogroup" aria-label="Text from the pages">
        {#each MODES as mode (mode)}
          <button
            class="c-btn {status.mode === mode ? 'c-btn-primary' : 'c-btn-secondary'}"
            role="radio"
            aria-checked={status.mode === mode}
            disabled={busy}
            on:click={() => status?.mode !== mode && act(() => api.setOcrBulkMode(mode))}
            data-testid="ocr-mode-{mode}">{OCR_MODE_LABELS[mode]}</button
          >
        {/each}
      </div>
    {/if}
  </div>
  {#if error}<p class="c-notice text-sm" role="alert">{error}</p>{/if}
  {#if status}
    <p class="text-sm text-c-muted">
      {HINTS[status.mode]} Books tagged マンガ are read as manga, books tagged 画像のみ as text pages;
      a book's own page can read it again another way.
    </p>
    <p class="text-sm" data-testid="ocr-counts">
      {n(status.counts.toRead)} to read ({n(status.counts.manga)} manga, {n(status.counts.other)} other)
      · {n(status.counts.done)} read{status.counts.failed
        ? ` · ${n(status.counts.failed)} could not be read`
        : ''}{left ? ` · ${left} of PC time left` : ''}
    </p>
    {#if share !== null && status.mode === 'on'}
      <div
        class="c-progress h-2 overflow-hidden rounded-full bg-c-track"
        role="progressbar"
        aria-label="Picture books read"
        aria-valuemin={0}
        aria-valuemax={100}
        aria-valuenow={Math.floor(share * 100)}
      >
        <div class="h-full bg-c-fill" style="width: {share * 100}%" />
      </div>
    {/if}
    {#if status.running}
      <p class="text-sm" data-testid="ocr-running">
        Reading: {status.running.title}{status.running.progress !== null
          ? ` · ${Math.floor(status.running.progress * 100)} %`
          : ' · waiting for the PC'}
      </p>
    {/if}
    {#if status.beside}
      <p class="text-sm" data-testid="ocr-beside">
        Also reading: {status.beside.title}{status.beside.progress !== null
          ? ` · ${Math.floor(status.beside.progress * 100)} %`
          : ' · waiting for the PC'}
      </p>
    {/if}
    {#if status.mode === 'on' && status.waiting}
      <p class="text-sm text-c-muted" data-testid="ocr-waiting">{status.waiting}</p>
    {/if}
    {#if status.mode === 'on'}
      <div>
        <button
          class="c-btn c-btn-secondary c-btn-sm"
          disabled={busy}
          on:click={() => act(() => api.setOcrBulkPaused(!status?.paused))}
          data-testid="ocr-pause">{status.paused ? 'Resume' : 'Pause'}</button
        >
      </div>
    {/if}
    <div class="flex flex-wrap items-center gap-2 text-sm">
      <span>Only between</span>
      <input class="c-input w-28" type="time" bind:value={from} aria-label="From" />
      <span>and</span>
      <input class="c-input w-28" type="time" bind:value={to} aria-label="To" />
      <button
        class="c-btn c-btn-ghost c-btn-sm"
        disabled={busy || !settings || (from === settings.windowFrom && to === settings.windowTo)}
        on:click={saveWindow}
        data-testid="ocr-window-save">Save</button
      >
      <span class="text-c-muted">(both empty: any time)</span>
    </div>
    {#if status.next.length}
      <details>
        <summary class="cursor-pointer text-sm">Next ({n(status.counts.toRead)})</summary>
        {#each status.next as b (b.id)}
          <p class="text-sm">
            <a class="underline" href={bookDetailsHref(pagePath, b.id)}>{b.title}</a>
            · {OCR_KIND_LABELS[b.kind]}
          </p>
        {/each}
      </details>
    {/if}
    {#if status.failedBooks.length}
      <details>
        <summary class="cursor-pointer text-sm"
          >Could not be read ({n(status.counts.failed)})</summary
        >
        {#each status.failedBooks as b (b.id)}
          <p class="text-sm">
            <a class="underline" href={bookDetailsHref(pagePath, b.id)}>{b.title}</a>: {b.error ??
              'failed'}
          </p>
        {/each}
      </details>
    {/if}
  {/if}
</div>
