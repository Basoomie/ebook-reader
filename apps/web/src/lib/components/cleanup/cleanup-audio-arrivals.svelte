<script lang="ts">
  /**
   * @license BSD-3-Clause
   * Copyright (c) 2026, ッツ Reader Authors
   * All rights reserved.
   */

  /**
   * The Audiobooks tab's stage 7 card (WP21f-1): the daily new arrivals. Off / Preview / On (asks
   * first), Run now (asks first), the run's step with its bar and time left (while stages 1-5 run
   * again, their bar), the summary line, and in Details the last report, the AI setups (E/F/J)
   * with what an upgrade would re-check, and the plan's CSV.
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
  import type { ProgressBar } from '$lib/cleanup/cleanup-text';
  import { confirmDestructive } from '$lib/confirm/confirm';
  import { arrivalsOnCopy, arrivalsRunNowCopy } from '$lib/confirm/confirm-copy';
  import StepBlock from './step/step-block.svelte';
  import StepNote from './step/step-note.svelte';
  import StepSwitch from './step/step-switch.svelte';
  import StepTool from './step/step-tool.svelte';

  export let api: CleanupApi;
  export let status: AudioStatus;
  export let stage: AudioStageRow;
  /** The bar of stage 1-5 that runs again for this run (shown while the run waits for it). */
  export let stageBars: ProgressBar[] = [];
  /**
   * What to show: `run` (the Run now button alone, for the page's Daily run block), `pause`,
   * `stands` (the running step's bar), `switch`, `plan` (the plan's file) and `report` (every
   * number of the last run).
   */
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

  $: numbers = [...reportLines(s7).map(L), ...designLines(s7)];
  const asMode = (v: string) => v as AudioStageMode | 'on';

  async function setMode(mode: AudioStageMode | 'on') {
    if (stage.mode === mode) return;
    if (
      mode === 'on' &&
      !(await confirmDestructive(
        libraryCopy(arrivalsOnCopy(s7 ? stage7Summary(s7, Date.now()) : null), library)
      ))
    )
      return;
    error = '';
    try {
      onStatus(await api.setAudioStageMode(7, mode));
    } catch (err) {
      error = (err as Error).message;
    }
  }

  async function runNow() {
    if (
      !(await confirmDestructive(
        libraryCopy(
          arrivalsRunNowCopy(stage.mode === 'on' ? 'on' : 'analyse', s7?.libraryChanges ?? 'off'),
          library
        )
      ))
    )
      return;
    error = '';
    busy = true;
    try {
      onStatus(await api.audioAnalyseAgain(7));
    } catch (err) {
      error = (err as Error).message;
    } finally {
      busy = false;
    }
  }

  async function resume() {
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

{#if has('run') && stage.mode !== 'off'}
  <button
    class="c-btn c-btn-primary"
    disabled={busy || !!s7?.running || !s7?.switched}
    on:click={runNow}
    data-testid="audio-arrivals-run-now">{s7?.running ? 'Running…' : 'Run now'}</button
  >
  {#if error}<p class="c-notice basis-full text-sm" role="alert">{error}</p>{/if}
{/if}

{#if pieces.some((p) => p !== 'run')}
  <div class="flex flex-col gap-4" data-testid="audio-stage-7">
    {#if error}<p class="c-notice text-sm" role="alert">{error}</p>{/if}
    {#if has('pause') && stage.pauseReason}
      <StepNote
        text={L(stage.pauseDetail ?? stage.pauseReason ?? '')}
        testid="audio-arrivals-paused"
      >
        <button
          class="c-btn c-btn-primary c-btn-sm"
          on:click={resume}
          data-testid="audio-arrivals-resume">Resume the run</button
        >
      </StepNote>
    {/if}

    {#if has('stands') && stage.mode !== 'off' && s7?.running && (bar || (showStageBars && stageBars.length) || (run?.waiting && !stage.pauseReason))}
      <StepBlock title="Where it stands">
        {#if bar}
          <div class="flex flex-col gap-1" data-testid="audio-progress-7">
            <div class="flex flex-wrap justify-between gap-x-4 text-sm">
              <span>{L(bar.label)}</span>
              <span>{Math.floor(bar.fraction * 100)} %{bar.eta ? ` · ${bar.eta}` : ''}</span>
            </div>
            <div
              class="c-progress h-2 overflow-hidden rounded-full bg-c-track"
              role="progressbar"
              aria-label={bar.label}
              aria-valuemin={0}
              aria-valuemax={100}
              aria-valuenow={Math.floor(bar.fraction * 100)}
            >
              <div class="h-full bg-c-fill" style="width: {bar.fraction * 100}%" />
            </div>
          </div>
        {/if}
        {#if showStageBars}
          {#each stageBars as b (b.label)}
            <div class="flex flex-col gap-1" data-testid="audio-progress-7-stage">
              <div class="flex flex-wrap justify-between gap-x-4 text-sm">
                <span>{b.label}</span>
                <span>{Math.floor(b.fraction * 100)} %{b.eta ? ` · ${b.eta}` : ''}</span>
              </div>
              <div class="c-progress h-2 overflow-hidden rounded-full bg-c-track">
                <div class="h-full bg-c-fill" style="width: {b.fraction * 100}%" />
              </div>
            </div>
          {/each}
        {/if}
        {#if run?.waiting && !stage.pauseReason}
          <p class="text-sm text-c-muted" data-testid="audio-waiting-7">{L(run.waiting)}</p>
        {/if}
      </StepBlock>
    {/if}

    {#if has('switch')}
      <StepBlock title="Its switch">
        <StepSwitch
          label="Adding new audiobooks"
          value={stage.mode}
          testid="audio-stage-7"
          options={[
            { value: 'off', label: 'Off', what: 'Nothing runs.' },
            {
              value: 'analyse',
              label: 'Preview',
              what: 'Once a day the new audio in your downloads is checked and the new books are planned. Nothing is added to the library or to Audiobookshelf.'
            },
            {
              value: 'on',
              label: 'On',
              what: 'Once a day the new books are added to the library as links to your download files, with their details beside them. Audiobookshelf picks them up.'
            }
          ]}
          on:pick={(e) => setMode(asMode(e.detail))}
        />
      </StepBlock>
    {/if}

    {#if has('plan') && run}
      <StepBlock title="Downloads">
        <StepTool
          title="The plan (CSV)"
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
      <details class="text-sm" data-testid="audio-details-7">
        <summary class="cursor-pointer">Every number of the last run ({numbers.length + 2})</summary
        >
        <p class="mt-1" data-testid="audio-summary-7">{L(stage7Summary(s7, now))}</p>
        {#each reportLines(s7) as line}
          <p class="mt-1" data-testid="audio-arrivals-report">{L(line)}</p>
        {/each}
        {#each designLines(s7) as line}
          <p class="mt-1" data-testid="audio-arrivals-designs">{line}</p>
        {/each}
        <p class="mt-1 text-c-muted">{L(STAGE7_HINTS[stage.mode === 'on' ? 'on' : stage.mode])}</p>
      </details>
    {/if}
  </div>
{/if}
