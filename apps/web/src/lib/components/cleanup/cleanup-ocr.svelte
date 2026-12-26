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
    doneShare,
    timeLeftText,
    type OcrBulkMode,
    type OcrBulkStatus,
    type OcrSettings
  } from '$lib/ocr/ocr-text';
  import StepBlock from './step/step-block.svelte';
  import StepList from './step/step-list.svelte';
  import StepNote from './step/step-note.svelte';
  import StepStats from './step/step-stats.svelte';
  import StepSwitch from './step/step-switch.svelte';
  import StepTool from './step/step-tool.svelte';

  export let api: CleanupApi;

  const asMode = (v: string) => v as OcrBulkMode;
  const POLL_MS = 15000;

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
  $: totals = status
    ? [
        {
          n: n(status.counts.toRead),
          label: `to read (${n(status.counts.manga)} manga, ${n(status.counts.other)} other)`
        },
        { n: n(status.counts.done), label: 'read' },
        ...(left ? [{ n: left, label: 'of PC time' }] : [])
      ]
    : [];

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

<div class="flex flex-col gap-4" data-testid="ocr-card">
  {#if error}<p class="c-notice text-sm" role="alert">{error}</p>{/if}
  {#if status}
    {#if status.mode === 'on' && status.paused}
      <StepNote text="You paused the reading. The switch stays On.">
        <button
          class="c-btn c-btn-primary c-btn-sm"
          disabled={busy}
          on:click={() => act(() => api.setOcrBulkPaused(!status?.paused))}
          data-testid="ocr-pause">Resume</button
        >
      </StepNote>
    {/if}

    {#if status.mode === 'on' || status.running || status.beside}
      <StepBlock title="Where it stands">
        {#if share !== null && status.mode === 'on'}
          <div class="flex flex-col gap-1">
            <div class="flex flex-wrap justify-between gap-x-4 text-sm">
              <span>{n(status.counts.done)} read</span>
              <span>{Math.floor(share * 100)} %{left ? ` · ${left} of PC time left` : ''}</span>
            </div>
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
      </StepBlock>
    {/if}

    <StepBlock title="All your books so far" testid="ocr-counts">
      <StepStats items={totals} />
      <p class="text-sm text-c-muted">
        Books tagged マンガ are read as manga, books tagged 画像のみ as text pages; a book’s own
        page can read it again another way.
      </p>
    </StepBlock>

    <StepBlock title="Its lists">
      <StepList
        name="Next to read"
        count={status.next.length ? status.counts.toRead : 0}
        sub={status.next.length < status.counts.toRead
          ? `The next ${n(status.next.length)} of ${n(status.counts.toRead)}.`
          : ''}
        testid="ocr-next"
      >
        {#each status.next as b (b.id)}
          <p class="text-sm">
            <a class="underline" href={bookDetailsHref(pagePath, b.id)}>{b.title}</a>
            · {OCR_KIND_LABELS[b.kind]}
          </p>
        {/each}
      </StepList>
      <StepList
        name="Could not be read"
        count={status.failedBooks.length ? status.counts.failed : 0}
        sub={status.failedBooks.length < status.counts.failed
          ? `${n(status.failedBooks.length)} of the ${n(status.counts.failed)} are shown.`
          : ''}
        testid="ocr-failed"
      >
        {#each status.failedBooks as b (b.id)}
          <p class="text-sm">
            <a class="underline" href={bookDetailsHref(pagePath, b.id)}>{b.title}</a>: {b.error ??
              'failed'}
          </p>
        {/each}
      </StepList>
    </StepBlock>

    <StepBlock title="When it may read">
      <StepTool
        title="Only between"
        what="Both empty means any time. The PC is used only while it has no other work."
      >
        <input class="c-input w-28" type="time" bind:value={from} aria-label="From" />
        <span class="text-sm">and</span>
        <input class="c-input w-28" type="time" bind:value={to} aria-label="To" />
        <button
          class="c-btn c-btn-secondary c-btn-sm"
          disabled={busy || !settings || (from === settings.windowFrom && to === settings.windowTo)}
          on:click={saveWindow}
          data-testid="ocr-window-save">Save</button
        >
      </StepTool>
      {#if status.mode === 'on' && !status.paused}
        <StepTool title="Pause" what="Stops the reading until you resume. The switch stays On.">
          <button
            class="c-btn c-btn-secondary c-btn-sm"
            disabled={busy}
            on:click={() => act(() => api.setOcrBulkPaused(!status?.paused))}
            data-testid="ocr-pause">Pause</button
          >
        </StepTool>
      {/if}
    </StepBlock>

    <StepBlock title="Its switch">
      <StepSwitch
        label="Text from the pages"
        value={status.mode}
        {busy}
        testid="ocr-mode"
        options={[
          { value: 'off', label: 'Off', what: 'Nothing is read.' },
          {
            value: 'on',
            label: 'On',
            what: 'Reads the books one at a time on the PC, only while it has no other work.'
          }
        ]}
        on:pick={(e) => act(() => api.setOcrBulkMode(asMode(e.detail)))}
      />
    </StepBlock>
  {:else if !error}
    <p class="text-sm text-c-muted">Loading…</p>
  {/if}
</div>
