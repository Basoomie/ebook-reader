<script lang="ts">
  /**
   * @license BSD-3-Clause
   * Copyright (c) 2026, ッツ Reader Authors
   * All rights reserved.
   */

  /**
   * Calibre's trash (the prototype's `SAFE.kept`; disk1-paced-deletes.md): what it holds, its
   * switch Off / Preview / On (every switch asks first; On with what it deletes), the block
   * "Trash folders Calibre set aside" with "Delete this folder…" / "Keep it" (only while such a
   * folder exists; deleted only on the user's word), the deletion's bar with time left, why it
   * waits now, what could not be deleted, "List it again" and the disk's state.
   */
  import { onDestroy, onMount } from 'svelte';
  import type { CleanupApi } from '$lib/cleanup/cleanup-api';
  import { bytesText, n } from '$lib/cleanup/cleanup-text';
  import {
    diskLine,
    dueTotal,
    trashBar,
    type TrashFolder,
    type TrashMode,
    type TrashStatus
  } from '$lib/cleanup/trash-text';
  import {
    asideLine,
    askSwitchTo,
    diskHint,
    trashAside,
    trashStats
  } from '$lib/cleanup/safety-text';
  import { confirmDestructive } from '$lib/confirm/confirm';
  import { trashFolderCopy, trashOnCopy } from '$lib/confirm/confirm-copy';
  import { plainWait } from '$lib/cleanup/check-names';
  import StepBlock from './step/step-block.svelte';
  import StepHint from './step/step-hint.svelte';
  import StepList from './step/step-list.svelte';
  import StepNote from './step/step-note.svelte';
  import StepStats from './step/step-stats.svelte';
  import StepSwitch from './step/step-switch.svelte';
  import StepTool from './step/step-tool.svelte';

  export let api: CleanupApi;
  /** What the server said last (read by the panel for its subtitle and figure). */
  export let status: TrashStatus | null = null;
  /** Under the safety folder in the same panel: "Calibre’s own trash", its switch in the block. */
  export let second = false;
  /** Its own "List it again" and the disk's line; off when the panel draws one for both folders. */
  export let tools = true;

  const asMode = (v: string) => v as TrashMode;
  const POLL_MS = 5000;
  const OPTIONS = [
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
  ];

  let error = '';
  let busy = false;
  let timer: ReturnType<typeof setTimeout> | undefined;
  let destroyed = false;

  $: bar = trashBar(status);
  $: disk = diskHint(diskLine(status?.disk));
  /** The folders Calibre set aside (`old-…`): kept until the user chooses. */
  $: aside = trashAside(status).filter((f) => !f.removedAt && f.entries > 0);
  $: holds = status && status.mode !== 'off' && status.listedAt !== null ? trashStats(status) : [];
  /** It can be listed again now (not while Off, nor while a listing runs). */
  $: canList = !!status && status.mode !== 'off' && !status.listing;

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

  /** Reads the trash folder now (the panel's "List them again" calls it too). */
  export async function again() {
    if (canList) await act(() => api.trashAgain());
  }

  async function setMode(mode: TrashMode) {
    if (!status || status.mode === mode || busy) return;
    let ok: boolean;
    if (mode === 'on') {
      const due = dueTotal(status);
      ok = await confirmDestructive(
        trashOnCopy(due.entries, bytesText(due.bytes), status.keepDays)
      );
    } else
      ok = await askSwitchTo(
        'Calibre’s trash',
        mode,
        OPTIONS.find((o) => o.value === mode)?.what ?? ''
      );
    if (!ok) return;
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

<div data-testid="trash-card">
  {#if error}<p class="c-notice" role="alert">{error}</p>{/if}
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
      <StepBlock title={second ? 'Where Calibre’s trash stands' : 'Where it stands'}>
        {#if status.waiting && !status.pause}
          <p data-testid="trash-waiting">{plainWait(status.waiting)}</p>
        {/if}
        {#if status.listing}
          <p data-testid="trash-listing">
            Listing the trash{status.listing.folder ? ` (${status.listing.folder})` : ''}: {n(
              status.listing.entries
            )} entries so far
          </p>
        {/if}
        {#if bar}
          <p data-testid="trash-bar">{bar.label}{bar.eta ? ` · ${bar.eta}` : ''}</p>
          <div
            class="tr-bar"
            role="progressbar"
            aria-label="Calibre’s trash deleted"
            aria-valuemin={0}
            aria-valuemax={100}
            aria-valuenow={Math.floor(bar.fraction * 100)}
          >
            <i style="width: {bar.fraction * 100}%" />
          </div>
        {/if}
      </StepBlock>
    {/if}

    <StepBlock title={second ? 'Calibre’s own trash' : 'Calibre’s trash'} testid="trash-holds">
      {#if second || !holds.length}<p>Books removed in Calibre go to Calibre’s trash first.</p>{/if}
      {#if holds.length}
        <StepStats items={holds} />
        <StepHint>Listed about once a day.</StepHint>
      {/if}
      {#if second}
        <StepSwitch
          label="Calibre’s trash"
          value={status.mode}
          {busy}
          testid="trash-mode"
          options={OPTIONS}
          on:pick={(e) => setMode(asMode(e.detail))}
        />
      {/if}
    </StepBlock>

    {#if !second}
      <StepBlock title="Its switch">
        <StepSwitch
          label="Calibre’s trash"
          value={status.mode}
          {busy}
          testid="trash-mode"
          options={OPTIONS}
          on:pick={(e) => setMode(asMode(e.detail))}
        />
      </StepBlock>
    {/if}

    {#if status.failures.length}
      <StepBlock title={second ? 'Calibre’s trash: its lists' : 'Its lists'}>
        <StepList
          name="Could not be deleted"
          count={status.failures.length}
          testid="trash-failures"
        >
          {#each status.failures as x}
            <p>{x.folder}/{x.name}: {x.error ?? 'failed'}</p>
          {/each}
        </StepList>
      </StepBlock>
    {/if}

    {#if aside.length}
      <StepBlock title="Trash folders Calibre set aside" testid="trash-aside">
        <p>
          An older trash folder that Calibre no longer reads. Its books can’t be restored by
          Calibre; the cleanup’s safety copies stay. It is kept until you choose.
        </p>
        {#each aside as f (f.folder)}
          <StepTool title={f.folder} what={asideLine(f)} testid="trash-folder-{f.folder}">
            {#if f.confirmedAt}
              <button
                class="c-btn c-btn-secondary c-btn-sm"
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
          </StepTool>
        {/each}
      </StepBlock>
    {/if}

    {#if tools}
      {#if canList}
        <StepTool
          title="List it again"
          what="Reads the trash folder now instead of waiting for the daily listing."
        >
          <button
            class="c-btn c-btn-secondary c-btn-sm"
            disabled={busy}
            on:click={again}
            data-testid="trash-again">List it again</button
          >
        </StepTool>
      {/if}
      {#if disk}<StepHint testid="trash-disk">{disk}</StepHint>{/if}
    {/if}
  {:else if !error}
    <p class="tr-wait">Loading…</p>
  {/if}
</div>

<style>
  .tr-bar {
    overflow: hidden;
    border-radius: 99px;
    height: 8px;
    background: var(--c-track);
  }
  .tr-bar i {
    display: block;
    height: 100%;
    background: var(--c-fill);
  }
  .tr-wait {
    color: var(--c-muted);
    font-size: 14px;
  }
</style>
