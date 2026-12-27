<!--
  @license BSD-3-Clause
  Copyright (c) 2026, ッツ Reader Authors
  All rights reserved.
-->
<script lang="ts">
  /**
   * The switch to the newly built audiobook library, as rows of "How the library was built":
   * where it stands, then one row per action that applies now. Switch, Undo, Delete <library>-old
   * and Set the missing covers each ask first; a pause shows why with Continue (and Cancel while
   * nothing is renamed or deleted yet); the links report as a file; its details folded.
   */
  import type {
    AudioStatus,
    AudioSwitchStatus,
    CleanupApi,
    SwitchAction
  } from '$lib/cleanup/cleanup-api';
  import {
    coversLines,
    SWITCH_HINT,
    switchBar,
    switchLines,
    switchPauseLine,
    switchStateLine
  } from '$lib/cleanup/audio-switch-text';
  import { plainWords } from '$lib/cleanup/audio-text';
  import { bytesText } from '$lib/cleanup/cleanup-text';
  import StepWork from './cleanup-step-work.svelte';
  import StepNote from './step/step-note.svelte';
  import StepTech from './step/step-tech.svelte';
  import StepTool from './step/step-tool.svelte';
  import { confirmDestructive } from '$lib/confirm/confirm';
  import { libraryCopy, libraryText } from '$lib/cleanup/audio-library-text';
  import { deleteOldCopy, switchCopy, undoSwitchCopy } from '$lib/confirm/confirm-copy';

  export let api: CleanupApi;
  export let sw: AudioSwitchStatus;
  /** Bytes of the old library (from stage 6's walk), for the deletion's question. */
  export let oldBytes: number | null = null;
  export let onStatus: (s: AudioStatus) => void;
  /** WP22b: the audiobook library shown (its folder names in the words). */
  export let library = 'japanese';
  $: L = (s: string | null | undefined) => libraryText(s, library);

  let busy = false;
  let error = '';

  $: state = sw.state ?? 'none';
  $: p = sw.progress ?? null;
  $: bar = switchBar(sw);
  $: covers = coversLines(sw);
  $: lines = switchLines(p);
  // The record's lines in the page's own words (no folder names or internal words).
  $: details = [L(SWITCH_HINT), ...lines.map(L), ...covers.lines].map(plainWords);
  $: coversOn = state === 'switched' || state === 'deleted';

  async function run(fn: () => Promise<AudioStatus>) {
    error = '';
    busy = true;
    try {
      onStatus(await fn());
    } catch (err) {
      error = (err as Error).message;
    } finally {
      busy = false;
    }
  }

  async function start(action: SwitchAction) {
    const copy =
      action === 'switch'
        ? switchCopy()
        : action === 'undo'
          ? undoSwitchCopy()
          : deleteOldCopy(oldBytes ? bytesText(oldBytes) : null);
    if (!(await confirmDestructive(libraryCopy(copy, library)))) return;
    await run(() => api.audioSwitchStart(action));
  }

  async function startCovers() {
    // The prototype's question, word for word.
    const ok = await confirmDestructive({
      title: 'Set the missing covers?',
      message: [
        'Books of the original build with no cover in Audiobookshelf get the store’s cover.'
      ],
      confirmLabel: 'Set the missing covers',
      irreversible: false,
      danger: false
    });
    if (!ok) return;
    await run(() => api.audioCovers('start'));
  }

  async function downloadReport() {
    error = '';
    try {
      const blob = await api.audioSwitchLinksCsv();
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = 'audiobooks-switch-links.csv';
      document.body.appendChild(a);
      a.click();
      a.remove();
      setTimeout(() => URL.revokeObjectURL(url), 10_000);
    } catch (err) {
      error = (err as Error).message;
    }
  }
</script>

<div class="as" data-testid="audio-switch">
  {#if error}<p class="c-notice" role="alert">{error}</p>{/if}
  {#if state === 'none' || state === 'running' || sw.pause}
    <p class="as-line" data-testid="audio-switch-state">{plainWords(L(switchStateLine(sw)))}</p>
  {/if}
  {#if bar}
    <StepWork
      title=""
      bars={[{ ...bar, label: L(bar.label) }]}
      text={p?.waiting && state === 'running' && !sw.pause ? L(p.waiting) : ''}
      testid="audio-switch-progress"
    />
  {/if}
  {#if sw.pause}
    <StepNote text={plainWords(L(switchPauseLine(sw)))} testid="audio-switch-pause">
      <button
        class="c-btn c-btn-secondary c-btn-sm"
        disabled={busy}
        on:click={() => run(() => api.audioSwitchResume())}>Continue</button
      >
      {#if sw.cancellable}
        <button
          class="c-btn c-btn-ghost c-btn-sm"
          disabled={busy}
          on:click={() => run(() => api.audioSwitchCancel())}
          data-testid="audio-switch-cancel">Cancel (nothing is renamed yet)</button
        >
      {/if}
    </StepNote>
  {/if}
  <div data-testid="audio-switch-actions">
    {#if state === 'none'}
      <StepTool
        title="Switch to the new library"
        what={sw.refusals?.switch.length
          ? `Can’t switch yet: ${plainWords(L(sw.refusals.switch.join('; ')))}`
          : 'The new library takes the place of the one in use; the old one is kept beside it until you delete it.'}
        testid="audio-switch-refusals"
      >
        <button
          class="c-btn c-btn-secondary c-btn-sm"
          disabled={busy || !!sw.refusals?.switch.length}
          on:click={() => start('switch')}
          data-testid="audio-switch-start">Switch to the new library</button
        >
      </StepTool>
    {/if}
    {#if coversOn}
      <StepTool
        title="Set the missing covers"
        what="Gives the store’s cover to books of the original build that have none in Audiobookshelf."
      >
        {#if sw.covers?.pause}
          <button
            class="c-btn c-btn-secondary c-btn-sm"
            disabled={busy}
            on:click={() => run(() => api.audioCovers('resume'))}>Continue the covers</button
          >
        {/if}
        <button
          class="c-btn c-btn-secondary c-btn-sm"
          disabled={busy || !!sw.covers?.refusals.length}
          on:click={startCovers}
          data-testid="audio-switch-covers">Set the missing covers</button
        >
      </StepTool>
      {#if covers.bar}
        <StepWork title="" bars={[covers.bar]} testid="audio-covers-progress" />
      {/if}
    {/if}
    {#if p}
      <StepTool
        title="The links report (CSV)"
        what="Each reader link that was pointed at the new library at the switch."
      >
        <button
          class="c-btn c-btn-secondary c-btn-sm"
          on:click={downloadReport}
          data-testid="audio-switch-report">Download</button
        >
      </StepTool>
    {/if}
    {#if state === 'switched'}
      <StepTool
        title="Undo the switch"
        what={sw.refusals?.undo.length
          ? `Can’t be undone now: ${plainWords(L(sw.refusals.undo.join('; ')))}`
          : 'Puts the old library back as the one in use. Possible until the old library is deleted.'}
      >
        <button
          class="c-btn c-btn-secondary c-btn-sm"
          disabled={busy || !!sw.refusals?.undo.length}
          on:click={() => start('undo')}
          data-testid="audio-switch-undo">Undo the switch</button
        >
      </StepTool>
      <StepTool
        title="Delete the old library"
        what={sw.refusals?.delete.length
          ? `Can’t delete the old library yet: ${plainWords(L(sw.refusals.delete.join('; ')))}`
          : 'Deletes the old library’s folder for good. After that the switch can’t be undone. Your downloads stay.'}
      >
        <button
          class="c-btn c-btn-danger c-btn-sm"
          disabled={busy || !!sw.refusals?.delete.length}
          on:click={() => start('delete')}
          data-testid="audio-switch-delete">Delete the old library</button
        >
      </StepTool>
    {/if}
  </div>
  <StepTech lines={details} label="Details of the switch" testid="audio-switch-details" />
</div>

<style>
  .as-line {
    margin: 0 0 10px;
    font-size: 14px;
  }
</style>
