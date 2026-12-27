<script lang="ts">
  /**
   * @license BSD-3-Clause
   * Copyright (c) 2026, ッツ Reader Authors
   * All rights reserved.
   */

  /**
   * The cleanup's safety folder (the prototype's `SAFE.kept`, first block; quarantine-trim.md):
   * what it holds and when the next folder goes, why the rest stays, its switch Off / Preview /
   * On (every switch asks first; On with what it deletes), the deletion's bar with time left,
   * why it waits now, what could not be deleted, "List it again" and the disk's state.
   */
  import { onDestroy, onMount } from 'svelte';
  import type { CleanupApi } from '$lib/cleanup/cleanup-api';
  import { bytesText, n } from '$lib/cleanup/cleanup-text';
  import { diskLine, type TrashMode } from '$lib/cleanup/trash-text';
  import { keptLines, quarantineBar, type QuarantineStatus } from '$lib/cleanup/quarantine-text';
  import { askSwitchTo, diskHint, quarantineStats } from '$lib/cleanup/safety-text';
  import { confirmDestructive } from '$lib/confirm/confirm';
  import { quarantineOnCopy } from '$lib/confirm/confirm-copy';
  import { plainWait } from '$lib/cleanup/check-names';
  import { pagePath } from '$lib/data/env';
  import { formatWhen } from '$lib/notes/notes-format';
  import StepBlock from './step/step-block.svelte';
  import StepHint from './step/step-hint.svelte';
  import StepList from './step/step-list.svelte';
  import StepNote from './step/step-note.svelte';
  import StepStats from './step/step-stats.svelte';
  import StepSwitch from './step/step-switch.svelte';
  import StepTool from './step/step-tool.svelte';

  export let api: CleanupApi;
  /** What the server said last (read by the panel for its subtitle). */
  export let status: QuarantineStatus | null = null;
  /** Its own "List it again" and the disk's line; off when the panel draws one for both folders. */
  export let tools = true;

  const asMode = (v: string) => v as TrashMode;
  const POLL_MS = 5000;
  const OPTIONS = [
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
  ];

  let error = '';
  let busy = false;
  let timer: ReturnType<typeof setTimeout> | undefined;
  let destroyed = false;

  $: bar = quarantineBar(status);
  $: disk = diskHint(diskLine(status?.disk));
  $: holds = status && status.listedAt !== null ? quarantineStats(status) : [];
  /** It can be listed again now (not while Off, nor while a listing runs). */
  $: canList = !!status && status.mode !== 'off' && !status.listing;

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

  /** Reads the safety folder now (the panel's "List them again" calls it too). */
  export async function again() {
    if (canList) await act(() => api.quarantineAgain());
  }

  async function setMode(mode: TrashMode) {
    if (!status || status.mode === mode || busy) return;
    const ok =
      mode === 'on'
        ? await confirmDestructive(
            quarantineOnCopy(status.due.folders, bytesText(status.due.bytes), status.keepDays)
          )
        : await askSwitchTo(
            'The safety folder',
            mode,
            OPTIONS.find((o) => o.value === mode)?.what ?? ''
          );
    if (!ok) return;
    await act(() => api.setQuarantineMode(mode));
  }
</script>

<div data-testid="quarantine-card">
  {#if error}<p class="c-notice" role="alert">{error}</p>{/if}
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
          <p data-testid="quarantine-waiting">{plainWait(status.waiting)}</p>
        {/if}
        {#if status.listing}
          <p data-testid="quarantine-listing">
            Listing the safety folder: {n(status.listing.folders)} folders so far
          </p>
        {/if}
        {#if bar}
          <p data-testid="quarantine-bar">
            {bar.label}{bar.eta ? ` · ${bar.eta}` : ''}
          </p>
          <div
            class="qr-bar"
            role="progressbar"
            aria-label="Safety folder deleted"
            aria-valuemin={0}
            aria-valuemax={100}
            aria-valuenow={Math.floor(bar.fraction * 100)}
          >
            <i style="width: {bar.fraction * 100}%" />
          </div>
        {/if}
      </StepBlock>
    {/if}

    <StepBlock title="The cleanup’s safety folder" testid="quarantine-holds">
      <p>
        Every batch that removes or changes books keeps the old files here, so the batch can be
        undone.
      </p>
      {#if holds.length}<StepStats items={holds} />{/if}
      {#each keptLines(status) as line}
        <StepHint>{line}</StepHint>
      {/each}
      <StepHint>
        A batch’s folder is deleted {status.keepDays} days after the batch finished.
        <a class="c-link" href="{pagePath}/cleanup?tab=settings#cleanup-set-disk"
          >Change the days in Settings</a
        >.{#if status.listedAt}{' '}Listed {formatWhen(status.listedAt)}.{/if}
      </StepHint>
    </StepBlock>

    {#if status.failures.length}
      <StepBlock title="Its lists">
        <StepList
          name="Could not be deleted"
          count={status.failures.length}
          testid="quarantine-failures"
        >
          {#each status.failures as x}
            <p>{x.name}: {x.error ?? 'failed'}</p>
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
        options={OPTIONS}
        on:pick={(e) => setMode(asMode(e.detail))}
      />
    </StepBlock>

    {#if tools}
      {#if canList}
        <StepTool
          title="List it again"
          what="Reads the safety folder now instead of waiting for the daily listing."
        >
          <button
            class="c-btn c-btn-secondary c-btn-sm"
            disabled={busy}
            on:click={again}
            data-testid="quarantine-again">List it again</button
          >
        </StepTool>
      {/if}
      {#if disk}<StepHint testid="quarantine-disk">{disk}</StepHint>{/if}
    {/if}
  {:else if !error}
    <p class="qr-wait">Loading…</p>
  {/if}
</div>

<style>
  .qr-bar {
    overflow: hidden;
    border-radius: 99px;
    height: 8px;
    background: var(--c-track);
  }
  .qr-bar i {
    display: block;
    height: 100%;
    background: var(--c-fill);
  }
  .qr-wait {
    color: var(--c-muted);
    font-size: 14px;
  }
</style>
