<script lang="ts">
  /**
   * @license BSD-3-Clause
   * Copyright (c) 2026, ッツ Reader Authors
   * All rights reserved.
   */

  /**
   * Converted books' placeholders on /cleanup (placeholders/pass.ts): the values stage 2 took
   * from calibre's placeholder metadata of a converted EPUB, put back as they were. Off /
   * Preview / On (On asks first), the counts per field, stage 4's look again, the list (paged).
   */
  import { onDestroy, onMount } from 'svelte';
  import type { CleanupApi } from '$lib/cleanup/cleanup-api';
  import {
    PLACEHOLDER_HINTS,
    PLACEHOLDER_MODE_LABELS,
    placeholderItemLine,
    placeholderLines,
    placeholderState,
    type PlaceholderMode,
    type PlaceholderStatus
  } from '$lib/cleanup/placeholders-text';
  import { n } from '$lib/cleanup/cleanup-text';
  import { confirmDestructive } from '$lib/confirm/confirm';
  import { placeholdersOnCopy } from '$lib/confirm/confirm-copy';

  export let api: CleanupApi;

  const MODES: PlaceholderMode[] = ['off', 'analyse', 'on'];
  const POLL_MS = 5000;
  const PAGE = 50;

  let status: PlaceholderStatus | null = null;
  let error = '';
  let busy = false;
  let offset = 0;
  let timer: ReturnType<typeof setTimeout> | undefined;
  let destroyed = false;

  $: lines = placeholderLines(status);

  async function refresh() {
    clearTimeout(timer);
    try {
      status = await api.placeholders(offset);
      error = '';
    } catch (err) {
      error = (err as Error).message;
    }
    if (!destroyed)
      timer = setTimeout(
        () => void refresh(),
        document.visibilityState === 'hidden' ? POLL_MS * 6 : POLL_MS
      );
  }

  onMount(() => void refresh());
  onDestroy(() => {
    destroyed = true;
    clearTimeout(timer);
  });

  async function setMode(mode: PlaceholderMode) {
    if (!status || status.mode === mode || busy) return;
    if (mode === 'on') {
      const ok = await confirmDestructive(placeholdersOnCopy(status.open));
      if (!ok) return;
    }
    error = '';
    busy = true;
    try {
      status = await api.setPlaceholdersMode(mode);
    } catch (err) {
      error = (err as Error).message;
    } finally {
      busy = false;
    }
  }

  function page(to: number) {
    offset = Math.max(0, to);
    void refresh();
  }
</script>

{#if status && status.books > 0}
  <div class="c-tile flex flex-col gap-2 rounded p-3" data-testid="placeholders-card">
    <div class="flex flex-wrap items-center justify-between gap-2">
      <h3 class="font-mincho font-bold">Converted books' titles and covers</h3>
      <div class="flex flex-wrap gap-2" role="radiogroup" aria-label="Converted books">
        {#each MODES as mode (mode)}
          <button
            class="c-btn {status.mode === mode ? 'c-btn-primary' : 'c-btn-secondary'}"
            role="radio"
            aria-checked={status.mode === mode}
            disabled={busy}
            on:click={() => setMode(mode)}
            data-testid="placeholders-mode-{mode}">{PLACEHOLDER_MODE_LABELS[mode]}</button
          >
        {/each}
      </div>
    </div>
    {#if error}<p class="c-notice text-sm" role="alert">{error}</p>{/if}
    <p class="text-sm text-c-muted">
      Books given an EPUB by "Books without an EPUB" from pictures or a text file carried calibre's
      placeholder title "in", its language and a generated cover, and the cleanup wrote them over
      the books' own. Each value it wrote that Calibre still holds is put back as it was.
    </p>
    <p class="text-sm text-c-muted">{PLACEHOLDER_HINTS[status.mode]}</p>
    {#if status.waiting && status.mode === 'on'}
      <p class="text-sm" data-testid="placeholders-waiting">Waiting: {status.waiting}</p>
    {/if}
    <ul class="text-sm" data-testid="placeholders-lines">
      {#each lines as line (line)}<li>{line}</li>{/each}
    </ul>
    {#if status.listTotal > 0}
      <details data-testid="placeholders-list">
        <summary class="cursor-pointer text-sm">The values ({n(status.listTotal)})</summary>
        <ul class="mt-2 flex flex-col gap-1 text-sm">
          {#each status.list as item, i (`${item.calibreId}:${item.field}:${i}`)}
            <li class="flex flex-col">
              <span class="font-bold"
                >{item.title ?? ''} <span class="text-c-muted">({item.calibreId})</span></span
              >
              <span>{placeholderItemLine(item)} · {placeholderState(item)}</span>
            </li>
          {/each}
        </ul>
        {#if status.listTotal > PAGE}
          <div class="mt-2 flex items-center gap-2 text-sm">
            <button
              class="c-btn c-btn-ghost c-btn-sm"
              disabled={offset === 0}
              on:click={() => page(offset - PAGE)}>Previous</button
            >
            <span
              >{n(offset + 1)}–{n(Math.min(offset + PAGE, status.listTotal))} of {n(
                status.listTotal
              )}</span
            >
            <button
              class="c-btn c-btn-ghost c-btn-sm"
              disabled={offset + PAGE >= status.listTotal}
              on:click={() => page(offset + PAGE)}>Next</button
            >
          </div>
        {/if}
      </details>
    {/if}
  </div>
{/if}
