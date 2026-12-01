<script lang="ts">
  /**
   * @license BSD-3-Clause
   * Copyright (c) 2026, ッツ Reader Authors
   * All rights reserved.
   */

  /**
   * Calibre's trash on /cleanup (disk1-paced-deletes.md): Off / Preview / On (On asks first),
   * each trash folder with what is due, a folder renamed aside deleted only on the user's word,
   * the deletion's bar with time left, why it waits now, and disk1's state.
   */
  import { onDestroy, onMount } from 'svelte';
  import type { CleanupApi } from '$lib/cleanup/cleanup-api';
  import { bytesText, n } from '$lib/cleanup/cleanup-text';
  import {
    TRASH_HINTS,
    TRASH_MODE_LABELS,
    diskLine,
    dueTotal,
    folderLine,
    trashBar,
    type TrashFolder,
    type TrashMode,
    type TrashStatus
  } from '$lib/cleanup/trash-text';
  import { confirmDestructive } from '$lib/confirm/confirm';
  import { trashFolderCopy, trashOnCopy } from '$lib/confirm/confirm-copy';

  export let api: CleanupApi;

  const MODES: TrashMode[] = ['off', 'analyse', 'on'];
  const POLL_MS = 5000;

  let status: TrashStatus | null = null;
  let error = '';
  let busy = false;
  let timer: ReturnType<typeof setTimeout> | undefined;
  let destroyed = false;

  $: bar = trashBar(status);
  $: disk = diskLine(status?.disk);

  async function refresh() {
    clearTimeout(timer);
    try {
      status = await api.trash();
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

  async function act(fn: () => Promise<TrashStatus>) {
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
      const due = dueTotal(status);
      const ok = await confirmDestructive(
        trashOnCopy(due.entries, bytesText(due.bytes), status.keepDays)
      );
      if (!ok) return;
    }
    await act(() => api.setTrashMode(mode));
  }

  async function chooseFolder(f: TrashFolder, yes: boolean) {
    if (yes) {
      const ok = await confirmDestructive(trashFolderCopy(f.folder, f.entries, bytesText(f.bytes)));
      if (!ok) return;
    }
    await act(() => api.chooseTrashFolder(f.folder, yes));
  }
</script>

<div class="c-tile flex flex-col gap-2 rounded p-3" data-testid="trash-card">
  <div class="flex flex-wrap items-center justify-between gap-2">
    <h3 class="font-mincho font-bold">Calibre’s trash</h3>
    {#if status}
      <div class="flex flex-wrap gap-2" role="radiogroup" aria-label="Calibre’s trash">
        {#each MODES as mode (mode)}
          <button
            class="c-btn {status.mode === mode ? 'c-btn-primary' : 'c-btn-secondary'}"
            role="radio"
            aria-checked={status.mode === mode}
            disabled={busy}
            on:click={() => setMode(mode)}
            data-testid="trash-mode-{mode}">{TRASH_MODE_LABELS[mode]}</button
          >
        {/each}
      </div>
    {/if}
  </div>
  {#if error}<p class="c-notice text-sm" role="alert">{error}</p>{/if}
  {#if status}
    <p class="text-sm text-c-muted">{TRASH_HINTS[status.mode]}</p>
    {#if status.pause}
      <div class="c-notice flex flex-wrap items-center gap-2 text-sm" role="alert">
        <span>Paused: {status.pause.detail ?? status.pause.reason}</span>
        <button
          class="c-btn c-btn-secondary c-btn-sm"
          disabled={busy}
          on:click={() => act(() => api.trashResume())}
          data-testid="trash-resume">Resume</button
        >
      </div>
    {/if}
    {#if status.waiting && !status.pause}
      <p class="text-sm text-c-muted" data-testid="trash-waiting">{status.waiting}</p>
    {/if}
    {#if status.listing}
      <p class="text-sm" data-testid="trash-listing">
        Listing the trash{status.listing.folder ? ` (${status.listing.folder})` : ''}: {n(
          status.listing.entries
        )} entries so far
      </p>
    {/if}
    {#if bar}
      <div class="flex flex-col gap-1" data-testid="trash-bar">
        <div class="flex flex-wrap justify-between gap-x-4 text-sm">
          <span>{bar.label}{bar.eta ? ` · ${bar.eta}` : ''}</span>
          <span>{Math.floor(bar.fraction * 100)} %</span>
        </div>
        <div
          class="c-progress h-2 overflow-hidden rounded-full bg-c-track"
          role="progressbar"
          aria-label="Calibre’s trash deleted"
          aria-valuemin={0}
          aria-valuemax={100}
          aria-valuenow={Math.floor(bar.fraction * 100)}
        >
          <div class="h-full bg-c-fill" style="width: {bar.fraction * 100}%" />
        </div>
      </div>
    {/if}
    {#each status.folders as f (f.folder)}
      <div class="flex flex-wrap items-center gap-2 text-sm" data-testid="trash-folder-{f.folder}">
        <span>{folderLine(f, status.keepDays)}</span>
        {#if f.folder.startsWith('old-') && !f.removedAt && f.entries > 0}
          {#if f.confirmedAt}
            <button
              class="c-btn c-btn-ghost c-btn-sm"
              disabled={busy}
              on:click={() => chooseFolder(f, false)}
              data-testid="trash-keep-{f.folder}">Keep it</button
            >
          {:else}
            <button
              class="c-btn c-btn-secondary c-btn-sm"
              disabled={busy}
              on:click={() => chooseFolder(f, true)}
              data-testid="trash-delete-{f.folder}">Delete this folder…</button
            >
          {/if}
        {/if}
      </div>
    {/each}
    {#if status.mode !== 'off' && status.listedAt}
      <p class="text-sm text-c-muted">
        Listed {new Date(status.listedAt).toLocaleString()} · removed books are deleted after {status.keepDays}
        days (Settings › Deleting on disk1)
      </p>
    {/if}
    {#if status.failures.length}
      <details>
        <summary class="cursor-pointer text-sm"
          >Could not be deleted ({n(status.failures.length)})</summary
        >
        {#each status.failures as x}
          <p class="text-sm">{x.folder}/{x.name}: {x.error ?? 'failed'}</p>
        {/each}
      </details>
    {/if}
    {#if disk}<p class="text-sm text-c-muted" data-testid="trash-disk">{disk}</p>{/if}
    {#if status.mode !== 'off' && !status.listing}
      <div>
        <button
          class="c-btn c-btn-ghost c-btn-sm"
          disabled={busy}
          on:click={() => act(() => api.trashAgain())}
          data-testid="trash-again">List it again</button
        >
      </div>
    {/if}
  {/if}
</div>
