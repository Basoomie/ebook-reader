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
    diskLine,
    dueTotal,
    folderLine,
    folderName,
    trashBar,
    type TrashFolder,
    type TrashMode,
    type TrashStatus
  } from '$lib/cleanup/trash-text';
  import { confirmDestructive } from '$lib/confirm/confirm';
  import { trashFolderCopy, trashOnCopy } from '$lib/confirm/confirm-copy';
  import { plainWait } from '$lib/cleanup/check-names';
  import StepBlock from './step/step-block.svelte';
  import StepList from './step/step-list.svelte';
  import StepNote from './step/step-note.svelte';
  import StepStats from './step/step-stats.svelte';
  import StepSwitch from './step/step-switch.svelte';
  import StepTool from './step/step-tool.svelte';

  export let api: CleanupApi;

  const asMode = (v: string) => v as TrashMode;
  const POLL_MS = 5000;

  let status: TrashStatus | null = null;
  let error = '';
  let busy = false;
  let timer: ReturnType<typeof setTimeout> | undefined;
  let destroyed = false;

  $: bar = trashBar(status);
  $: disk = diskLine(status?.disk);
  /** Calibre's own folders (removed books, removed formats) and the ones renamed aside. */
  $: kept = (status?.folders ?? []).filter((f) => !f.folder.startsWith('old-'));
  $: aside = (status?.folders ?? []).filter((f) => f.folder.startsWith('old-'));
  $: dueNow = dueTotal(status);
  $: freed = kept.reduce((a, f) => a + f.freed, 0);
  $: gone = kept.reduce((a, f) => a + f.deleted, 0);
  $: holds = [
    ...kept.map((f) => ({
      n: n(f.entries),
      label: `${folderName(f.folder).toLowerCase()} (${bytesText(f.bytes)})`
    })),
    ...(dueNow.entries
      ? [
          {
            n: n(dueNow.entries),
            label: `older than ${status?.keepDays ?? 0} days (${bytesText(dueNow.bytes)})`
          }
        ]
      : []),
    ...(gone ? [{ n: n(gone), label: `deleted so far (${bytesText(freed)} freed)` }] : [])
  ];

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

<div class="flex flex-col gap-4" data-testid="trash-card">
  <div>
    <p class="font-bold">Calibre’s trash</p>
    <p class="text-sm text-c-muted">Books removed in Calibre go to Calibre’s trash first.</p>
  </div>
  {#if error}<p class="c-notice text-sm" role="alert">{error}</p>{/if}
  {#if status}
    {#if status.pause}
      <StepNote text={status.pause.detail ?? status.pause.reason}>
        <button
          class="c-btn c-btn-primary c-btn-sm"
          disabled={busy}
          on:click={() => act(() => api.trashResume())}
          data-testid="trash-resume">Resume</button
        >
      </StepNote>
    {/if}

    {#if (status.waiting && !status.pause) || status.listing || bar}
      <StepBlock title="Where it stands">
        {#if status.waiting && !status.pause}
          <p class="text-sm text-c-muted" data-testid="trash-waiting">
            {plainWait(status.waiting)}
          </p>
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
      </StepBlock>
    {/if}

    {#if status.folders.length}
      <StepBlock title="What it holds">
        {#if holds.length}<StepStats items={holds} />{/if}
        {#each aside as f (f.folder)}
          <div data-testid="trash-folder-{f.folder}">
            <StepTool title={folderLine(f, status.keepDays)}>
              {#if !f.removedAt && f.entries > 0}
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
            </StepTool>
          </div>
        {/each}
        {#if status.mode !== 'off' && status.listedAt}
          <p class="text-sm text-c-muted">
            Listed {new Date(status.listedAt).toLocaleString()} · removed books are deleted after {status.keepDays}
            days (Settings › Storage and deleting)
          </p>
        {/if}
      </StepBlock>
    {/if}

    {#if status.failures.length}
      <StepBlock title="Its lists">
        <StepList
          name="Could not be deleted"
          count={status.failures.length}
          testid="trash-failures"
        >
          {#each status.failures as x}
            <p class="text-sm">{x.folder}/{x.name}: {x.error ?? 'failed'}</p>
          {/each}
        </StepList>
      </StepBlock>
    {/if}

    <StepBlock title="Its switch">
      <StepSwitch
        label="Calibre’s trash"
        value={status.mode}
        {busy}
        testid="trash-mode"
        options={[
          {
            value: 'off',
            label: 'Off',
            what: 'Nothing is read or deleted here. Calibre empties its trash itself after its own days, all at once.'
          },
          {
            value: 'analyse',
            label: 'Preview',
            what: 'Lists the trash and shows what would be deleted. Deletes nothing.'
          },
          {
            value: 'on',
            label: 'On',
            what: 'Deletes books that have been in the trash longer than the days set, a few GB at a time.'
          }
        ]}
        on:pick={(e) => setMode(asMode(e.detail))}
      />
    </StepBlock>

    {#if status.mode !== 'off' && !status.listing}
      <StepBlock title="Run it again">
        <StepTool
          title="List it again"
          what="Reads the trash folder now instead of waiting for the daily listing."
        >
          <button
            class="c-btn c-btn-secondary c-btn-sm"
            disabled={busy}
            on:click={() => act(() => api.trashAgain())}
            data-testid="trash-again">List it again</button
          >
        </StepTool>
      </StepBlock>
    {/if}

    <details class="text-sm">
      <summary class="cursor-pointer"
        >Every number of Calibre’s trash{#if kept.length + (disk ? 1 : 0) > 0}{' '}({n(
            kept.length + (disk ? 1 : 0)
          )}){/if}</summary
      >
      <p class="mt-1">A book deleted from the trash is gone for good.</p>
      {#each kept as f (f.folder)}
        <p class="mt-1" data-testid="trash-folder-{f.folder}">
          {folderLine(f, status.keepDays)}
        </p>
      {/each}
      {#if disk}<p class="mt-1" data-testid="trash-disk">{disk}</p>{/if}
    </details>
  {:else if !error}
    <p class="text-sm text-c-muted">Loading…</p>
  {/if}
</div>
