<script lang="ts">
  /**
   * @license BSD-3-Clause
   * Copyright (c) 2026, ッツ Reader Authors
   * All rights reserved.
   */

  /**
   * The cleanup quarantine on /cleanup (quarantine-trim.md): Off / Preview / On (On asks first),
   * what it holds, what is due, why the rest stays, the deletion's bar with time left, why it
   * waits now, and disk1's state.
   */
  import { onDestroy, onMount } from 'svelte';
  import type { CleanupApi } from '$lib/cleanup/cleanup-api';
  import { bytesText, n } from '$lib/cleanup/cleanup-text';
  import { TRASH_MODE_LABELS, diskLine, type TrashMode } from '$lib/cleanup/trash-text';
  import {
    QUARANTINE_HINTS,
    dueLine,
    holdsLine,
    keptLines,
    quarantineBar,
    type QuarantineStatus
  } from '$lib/cleanup/quarantine-text';
  import { confirmDestructive } from '$lib/confirm/confirm';
  import { quarantineOnCopy } from '$lib/confirm/confirm-copy';

  export let api: CleanupApi;

  const MODES: TrashMode[] = ['off', 'analyse', 'on'];
  const POLL_MS = 5000;

  let status: QuarantineStatus | null = null;
  let error = '';
  let busy = false;
  let timer: ReturnType<typeof setTimeout> | undefined;
  let destroyed = false;

  $: bar = quarantineBar(status);
  $: disk = diskLine(status?.disk);

  async function refresh() {
    clearTimeout(timer);
    try {
      status = await api.quarantine();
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

  async function act(fn: () => Promise<QuarantineStatus>) {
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

  async function setMode(mode: TrashMode) {
    if (!status || status.mode === mode || busy) return;
    if (mode === 'on') {
      const ok = await confirmDestructive(
        quarantineOnCopy(status.due.folders, bytesText(status.due.bytes), status.keepDays)
      );
      if (!ok) return;
    }
    await act(() => api.setQuarantineMode(mode));
  }
</script>

<div class="c-tile flex flex-col gap-2 rounded p-3" data-testid="quarantine-card">
  <div class="flex flex-wrap items-center justify-between gap-2">
    <h3 class="font-mincho font-bold">Cleanup quarantine</h3>
    {#if status}
      <div class="flex flex-wrap gap-2" role="radiogroup" aria-label="Cleanup quarantine">
        {#each MODES as mode (mode)}
          <button
            class="c-btn {status.mode === mode ? 'c-btn-primary' : 'c-btn-secondary'}"
            role="radio"
            aria-checked={status.mode === mode}
            disabled={busy}
            on:click={() => setMode(mode)}
            data-testid="quarantine-mode-{mode}">{TRASH_MODE_LABELS[mode]}</button
          >
        {/each}
      </div>
    {/if}
  </div>
  {#if error}<p class="c-notice text-sm" role="alert">{error}</p>{/if}
  {#if status}
    <p class="text-sm text-c-muted">{QUARANTINE_HINTS[status.mode]}</p>
    {#if status.pause}
      <div class="c-notice flex flex-wrap items-center gap-2 text-sm" role="alert">
        <span>Paused: {status.pause.detail ?? status.pause.reason}</span>
        <button
          class="c-btn c-btn-secondary c-btn-sm"
          disabled={busy}
          on:click={() => act(() => api.quarantineResume())}
          data-testid="quarantine-resume">Resume</button
        >
      </div>
    {/if}
    {#if status.waiting && !status.pause}
      <p class="text-sm text-c-muted" data-testid="quarantine-waiting">{status.waiting}</p>
    {/if}
    {#if status.listing}
      <p class="text-sm" data-testid="quarantine-listing">
        Listing the quarantine: {n(status.listing.folders)} folders so far
      </p>
    {/if}
    {#if bar}
      <div class="flex flex-col gap-1" data-testid="quarantine-bar">
        <div class="flex flex-wrap justify-between gap-x-4 text-sm">
          <span>{bar.label}{bar.eta ? ` · ${bar.eta}` : ''}</span>
          <span>{Math.floor(bar.fraction * 100)} %</span>
        </div>
        <div
          class="c-progress h-2 overflow-hidden rounded-full bg-c-track"
          role="progressbar"
          aria-label="Cleanup quarantine deleted"
          aria-valuemin={0}
          aria-valuemax={100}
          aria-valuenow={Math.floor(bar.fraction * 100)}
        >
          <div class="h-full bg-c-fill" style="width: {bar.fraction * 100}%" />
        </div>
      </div>
    {/if}
    {#if status.mode !== 'off' && status.listedAt}
      <p class="text-sm" data-testid="quarantine-holds">{holdsLine(status)}</p>
      <p class="text-sm" data-testid="quarantine-due">To delete: {dueLine(status)}</p>
      {#each keptLines(status) as line}
        <p class="text-sm text-c-muted">{line}</p>
      {/each}
      {#if status.deleted.folders}
        <p class="text-sm">
          Deleted so far: {n(status.deleted.folders)} folders ({bytesText(
            status.deleted.freedBytes
          )} freed)
        </p>
      {/if}
      <p class="text-sm text-c-muted">
        Listed {new Date(status.listedAt).toLocaleString()} · a batch’s folder is deleted {status.keepDays}
        days after the batch finished (Settings › Deleting on disk1)
      </p>
    {/if}
    {#if status.failures.length}
      <details>
        <summary class="cursor-pointer text-sm"
          >Could not be deleted ({n(status.failures.length)})</summary
        >
        {#each status.failures as x}
          <p class="text-sm">{x.name}: {x.error ?? 'failed'}</p>
        {/each}
      </details>
    {/if}
    {#if disk && status.mode !== 'off'}<p class="text-sm text-c-muted">{disk}</p>{/if}
    {#if status.mode !== 'off' && !status.listing}
      <div>
        <button
          class="c-btn c-btn-ghost c-btn-sm"
          disabled={busy}
          on:click={() => act(() => api.quarantineAgain())}
          data-testid="quarantine-again">List it again</button
        >
      </div>
    {/if}
  {/if}
</div>
