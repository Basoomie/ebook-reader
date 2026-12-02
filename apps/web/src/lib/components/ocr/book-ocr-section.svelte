<script lang="ts">
  /**
   * @license BSD-3-Clause
   * Copyright (c) 2026, ッツ Reader Authors
   * All rights reserved.
   */

  /**
   * Manga part E on the book page: "Text from the pages" for a picture book. Shows the text read
   * so far (method, pages, characters), the job's progress, and reads the pages again with the
   * method picked here (manga / text pages / art book; a new version, the old one kept).
   */
  import { onDestroy, onMount } from 'svelte';
  import type { LibraryApi } from '$lib/library/api';
  import {
    OCR_KIND_HINTS,
    OCR_KIND_LABELS,
    currentLine,
    type BookOcr,
    type OcrKind
  } from '$lib/ocr/ocr-text';

  export let api: LibraryApi;
  export let bookId: string;
  /** From the book's tags: the method picked first. */
  export let suggested: OcrKind = 'scan';

  const KINDS: OcrKind[] = ['manga', 'scan', 'art'];
  let info: BookOcr | null = null;
  let kind: OcrKind = suggested;
  let error = '';
  let busy = false;
  let timer: ReturnType<typeof setTimeout> | undefined;
  let destroyed = false;

  $: active = info?.job && (info.job.state === 'queued' || info.job.state === 'running');

  async function refresh() {
    clearTimeout(timer);
    try {
      info = await api.bookOcr(bookId);
      if (info.current) kind = info.current.kind;
      error = '';
    } catch (err) {
      error = (err as Error).message;
    }
    if (!destroyed && active) timer = setTimeout(() => void refresh(), 10_000);
  }

  onMount(() => void refresh());
  onDestroy(() => {
    destroyed = true;
    clearTimeout(timer);
  });

  async function start() {
    busy = true;
    error = '';
    try {
      await api.startBookOcr(bookId, kind);
      await refresh();
    } catch (err) {
      error = (err as Error).message;
    } finally {
      busy = false;
    }
  }

  async function stop() {
    if (!info?.job) return;
    busy = true;
    try {
      await api.cancelSubtitleJob(info.job.id);
      await refresh();
    } catch (err) {
      error = (err as Error).message;
    } finally {
      busy = false;
    }
  }
</script>

{#if info?.enabled}
  <section class="mt-12" aria-labelledby="details-ocr" data-testid="details-ocr">
    <h2 id="details-ocr" class="font-mincho text-lg font-bold">Text from the pages</h2>
    {#if error}<p class="c-notice mt-2 text-sm" role="alert">{error}</p>{/if}
    {#if info.current}
      <p class="mt-2 text-sm" data-testid="ocr-current">{currentLine(info.current)}</p>
    {:else if !active}
      <p class="mt-2 text-sm text-c-muted">The text of this book's pages has not been read yet.</p>
    {/if}
    {#if active && info.job}
      <div class="mt-2 flex flex-wrap items-center gap-2 text-sm" data-testid="ocr-job">
        <span
          >{info.job.state === 'queued'
            ? 'Waiting for the PC'
            : `Reading the pages${info.job.progress !== null ? ` · ${Math.floor(info.job.progress * 100)} %` : ''}`}</span
        >
        <button class="c-btn c-btn-ghost c-btn-sm" disabled={busy} on:click={stop}>Stop</button>
      </div>
    {:else}
      {#if info.job?.state === 'failed'}
        <p class="mt-2 text-sm" data-testid="ocr-failed">
          The last reading failed: {info.job.error ?? 'unknown error'}
        </p>
      {/if}
      {#if info.pcCanRun === false}
        <p class="mt-2 text-sm text-c-muted">
          The PC program can’t read pages yet (run node main.js build-ocr on the PC).
        </p>
      {/if}
      <div class="mt-3 flex flex-col gap-1" role="radiogroup" aria-label="How to read the pages">
        {#each KINDS as k (k)}
          <label class="flex items-start gap-2 text-sm">
            <input type="radio" bind:group={kind} value={k} class="mt-1" />
            <span
              ><b>{OCR_KIND_LABELS[k]}</b> ·
              <span class="text-c-muted">{OCR_KIND_HINTS[k]}</span></span
            >
          </label>
        {/each}
      </div>
      <div class="mt-2">
        <button
          class="c-btn c-btn-secondary c-btn-sm"
          disabled={busy}
          on:click={start}
          data-testid="ocr-start">{info.current ? 'Read the pages again' : 'Read the pages'}</button
        >
      </div>
    {/if}
  </section>
{/if}
