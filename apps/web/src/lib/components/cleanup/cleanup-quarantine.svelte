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
  import { diskLine, type TrashMode } from '$lib/cleanup/trash-text';
  import {
    dueLine,
    keptLines,
    quarantineBar,
    type QuarantineStatus
  } from '$lib/cleanup/quarantine-text';
  import { confirmDestructive } from '$lib/confirm/confirm';
  import { quarantineOnCopy } from '$lib/confirm/confirm-copy';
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

  let status: QuarantineStatus | null = null;
  let error = '';
  let busy = false;
  let timer: ReturnType<typeof setTimeout> | undefined;
  let destroyed = false;

  $: bar = quarantineBar(status);
  $: disk = diskLine(status?.disk);
  $: holds = status
    ? [
        { n: n(status.folders), label: `batch folders kept (${bytesText(status.bytes)})` },
        ...(status.deleted.folders
          ? [
              {
                n: n(status.deleted.folders),
                label: `folders deleted so far (${bytesText(status.deleted.freedBytes)} freed)`
              }
            ]
          : [])
      ]
    : [];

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

<div class="flex flex-col gap-4" data-testid="quarantine-card">
  <div>
    <p class="font-bold">The cleanup’s safety folder</p>
    <p class="text-sm text-c-muted">
      Every batch that removes or changes books keeps the old files here, so the batch can be
      undone.
    </p>
  </div>
  {#if error}<p class="c-notice text-sm" role="alert">{error}</p>{/if}
  {#if status}
    {#if status.pause}
      <StepNote text={status.pause.detail ?? status.pause.reason}>
        <button
          class="c-btn c-btn-primary c-btn-sm"
          disabled={busy}
          on:click={() => act(() => api.quarantineResume())}
          data-testid="quarantine-resume">Resume</button
        >
      </StepNote>
    {/if}

    {#if (status.waiting && !status.pause) || status.listing || bar}
      <StepBlock title="Where it stands">
        {#if status.waiting && !status.pause}
          <p class="text-sm text-c-muted" data-testid="quarantine-waiting">
            {plainWait(status.waiting)}
          </p>
        {/if}
        {#if status.listing}
          <p class="text-sm" data-testid="quarantine-listing">
            Listing the safety folder: {n(status.listing.folders)} folders so far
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
              aria-label="Safety folder deleted"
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

    {#if status.mode !== 'off' && status.listedAt}
      <StepBlock title="What it holds" testid="quarantine-holds">
        <StepStats items={holds} />
        <p class="text-sm" data-testid="quarantine-due">To delete: {dueLine(status)}</p>
        {#each keptLines(status) as line}
          <p class="text-sm text-c-muted">{line}</p>
        {/each}
        <p class="text-sm text-c-muted">
          Listed {new Date(status.listedAt).toLocaleString()} · a batch’s folder is deleted {status.keepDays}
          days after the batch finished (Settings › Storage and deleting)
        </p>
      </StepBlock>
    {/if}

    {#if status.failures.length}
      <StepBlock title="Its lists">
        <StepList
          name="Could not be deleted"
          count={status.failures.length}
          testid="quarantine-failures"
        >
          {#each status.failures as x}
            <p class="text-sm">{x.name}: {x.error ?? 'failed'}</p>
          {/each}
        </StepList>
      </StepBlock>
    {/if}

    <StepBlock title="Its switch">
      <StepSwitch
        label="The safety folder"
        value={status.mode}
        {busy}
        testid="quarantine-mode"
        options={[
          {
            value: 'off',
            label: 'Off',
            what: 'Nothing is read or deleted. Every batch keeps its folder for good.'
          },
          {
            value: 'analyse',
            label: 'Preview',
            what: 'Lists the folders and shows what would be deleted. Deletes nothing.'
          },
          {
            value: 'on',
            label: 'On',
            what: 'Deletes folders of batches finished longer ago than the days set, a few GB at a time.'
          }
        ]}
        on:pick={(e) => setMode(asMode(e.detail))}
      />
    </StepBlock>

    {#if status.mode !== 'off' && !status.listing}
      <StepBlock title="Run it again">
        <StepTool
          title="List it again"
          what="Reads the safety folder now instead of waiting for the daily listing."
        >
          <button
            class="c-btn c-btn-secondary c-btn-sm"
            disabled={busy}
            on:click={() => act(() => api.quarantineAgain())}
            data-testid="quarantine-again">List it again</button
          >
        </StepTool>
      </StepBlock>
    {/if}

    <details class="text-sm">
      <summary class="cursor-pointer"
        >Every number of the safety folder{#if disk && status.mode !== 'off'}{' '}(1){/if}</summary
      >
      <p class="mt-1">A folder deleted from the safety folder is gone for good.</p>
      {#if disk && status.mode !== 'off'}<p class="mt-1">{disk}</p>{/if}
    </details>
  {:else if !error}
    <p class="text-sm text-c-muted">Loading…</p>
  {/if}
</div>
