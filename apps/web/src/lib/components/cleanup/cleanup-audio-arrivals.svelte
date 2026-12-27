<script lang="ts">
  /**
   * @license BSD-3-Clause
   * Copyright (c) 2026, ッツ Reader Authors
   * All rights reserved.
   */

  /**
   * Pieces of an audiobook library's daily run, as its panels show them: `pause` (what stopped
   * the run, with Resume), `stands` (the working step's bar and time left; while an earlier step
   * runs again, that step's bar), `switch` (the prototype's run switch: Off / Preview / On, each
   * asked first, and where its time is set), `plan` (the plan's file) and `report` (every number
   * of the last run, folded). "Run now" is on the page itself.
   */
  import { libraryCopy, libraryText } from '$lib/cleanup/audio-library-text';
  import type {
    AudioStageMode,
    AudioStageRow,
    AudioStatus,
    CleanupApi
  } from '$lib/cleanup/cleanup-api';
  import {
    STAGE7_HINTS,
    designLines,
    reportLines,
    stage7Bar,
    stage7Summary
  } from '$lib/cleanup/audio-arrivals-text';
  import { plainWords } from '$lib/cleanup/audio-text';
  import type { ProgressBar } from '$lib/cleanup/cleanup-text';
  import { confirmDestructive } from '$lib/confirm/confirm';
  import { arrivalsOnCopy } from '$lib/confirm/confirm-copy';
  import { pagePath } from '$lib/data/env';
  import StepWork from './cleanup-step-work.svelte';
  import StepHint from './step/step-hint.svelte';
  import StepTech from './step/step-tech.svelte';
  import StepBlock from './step/step-block.svelte';
  import StepNote from './step/step-note.svelte';
  import StepSwitch from './step/step-switch.svelte';
  import StepTool from './step/step-tool.svelte';

  export let api: CleanupApi;
  export let status: AudioStatus;
  export let stage: AudioStageRow;
  /** The bar of stage 1-5 that runs again for this run (shown while the run waits for it). */
  export let stageBars: ProgressBar[] = [];
  /** What to show (see the top of this file). */
  export let pieces: string[] = ['pause', 'stands', 'switch', 'plan', 'report'];
  $: has = (piece: string) => pieces.includes(piece);
  export let onStatus: (s: AudioStatus) => void;
  /** WP22b: the audiobook library shown (its folder names in the words). */
  export let library = 'japanese';
  $: L = (s: string | null | undefined) => libraryText(s, library);

  let error = '';
  let busy = false;

  $: s7 = status.stage7?.available ? status.stage7 : null;
  $: run = s7?.run ?? null;
  $: now = status ? Date.now() : 0;
  $: bar = stage7Bar(s7?.running ? run : null, now, s7?.absWaitMinutes ?? 30);
  $: showStageBars =
    s7?.running &&
    run &&
    (run.phase === 'stage1' || run.phase === 'stage1b' || run.phase === 'stages');

  $: numbers = [
    L(stage7Summary(s7, now)),
    ...reportLines(s7).map(L),
    ...designLines(s7),
    L(STAGE7_HINTS[stage.mode === 'on' ? 'on' : stage.mode])
  ].filter(Boolean);
  $: bars = [
    ...(bar ? [{ ...bar, label: L(bar.label) }] : []),
    ...(showStageBars ? stageBars : [])
  ];
  const WHAT: Record<string, string> = {
    off: 'Nothing runs.',
    analyse:
      'Once a day the new audio is checked and planned. Nothing is added to the library or Audiobookshelf.',
    on: 'Once a day the new books are added to the library, and Audiobookshelf picks them up.'
  };
  const WORD: Record<string, string> = { off: 'Off', analyse: 'Preview', on: 'On' };
  const asMode = (v: string) => v as AudioStageMode | 'on';

  async function setMode(mode: AudioStageMode | 'on') {
    if (stage.mode === mode) return;
    const ok =
      mode === 'on'
        ? await confirmDestructive(
            libraryCopy(arrivalsOnCopy(s7 ? stage7Summary(s7, Date.now()) : null), library)
          )
        : await confirmDestructive({
            title: `Switch to ${WORD[mode]}?`,
            message: [`The daily run: ${WHAT[mode]}`],
            confirmLabel: `Switch to ${WORD[mode]}`,
            irreversible: false,
            danger: false
          });
    if (!ok) return;
    error = '';
    busy = true;
    try {
      onStatus(await api.setAudioStageMode(7, mode));
    } catch (err) {
      error = (err as Error).message;
    } finally {
      busy = false;
    }
  }

  async function resume() {
    const ok = await confirmDestructive({
      title: 'Resume the run?',
      message: ['The run goes on from the step it stopped at.'],
      confirmLabel: 'Resume the run',
      irreversible: false,
      danger: false
    });
    if (!ok) return;
    error = '';
    try {
      onStatus(await api.audioArrivalsResume());
    } catch (err) {
      error = (err as Error).message;
    }
  }

  async function downloadPlan() {
    error = '';
    try {
      const blob = await api.audioArrivalsPlanFile();
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = 'audiobooks-new-arrivals-plan.csv';
      document.body.appendChild(a);
      a.click();
      a.remove();
      setTimeout(() => URL.revokeObjectURL(url), 10_000);
    } catch (err) {
      error = (err as Error).message;
    }
  }
</script>

<div class="aa" data-testid="audio-stage-7">
  {#if error}<p class="c-notice" role="alert">{error}</p>{/if}
  {#if has('pause') && stage.pauseReason}
    <StepNote
      text={plainWords(L(stage.pauseDetail ?? stage.pauseReason ?? ''))}
      testid="audio-arrivals-paused"
    >
      <button
        class="c-btn c-btn-secondary c-btn-sm"
        on:click={resume}
        data-testid="audio-arrivals-resume">Resume the run</button
      >
    </StepNote>
  {/if}

  {#if has('stands') && stage.mode !== 'off' && s7?.running}
    <StepWork
      {bars}
      text={run?.waiting && !stage.pauseReason ? plainWords(L(run.waiting)) : ''}
      testid="audio-progress-7"
    />
  {/if}

  {#if has('switch')}
    <StepBlock>
      <StepSwitch
        label="The daily run"
        value={stage.mode}
        {busy}
        testid="audio-stage-7"
        options={[
          { value: 'off', label: 'Off', what: WHAT.off },
          { value: 'analyse', label: 'Preview', what: WHAT.analyse },
          { value: 'on', label: 'On', what: WHAT.on }
        ]}
        on:pick={(e) => setMode(asMode(e.detail))}
      />
      <StepHint>
        The time of day, and the folder it looks in, are in
        <a class="c-link" href="{pagePath}/cleanup?tab=settings#cleanup-set-arrivals">Settings</a>.
      </StepHint>
    </StepBlock>
  {/if}

  {#if has('plan') && run}
    <StepBlock title="Downloads">
      <StepTool
        title="Download the plan (CSV)"
        what="One row per planned book: folder, title, kind, where it comes from."
      >
        <button
          class="c-btn c-btn-secondary c-btn-sm"
          on:click={downloadPlan}
          data-testid="audio-arrivals-csv">Download</button
        >
      </StepTool>
    </StepBlock>
  {/if}

  {#if has('report')}
    <StepTech
      lines={numbers.map(plainWords)}
      label="Every number of the last run"
      testid="audio-details-7"
    />
  {/if}
</div>

<style>
  .aa {
    display: contents;
  }
</style>
