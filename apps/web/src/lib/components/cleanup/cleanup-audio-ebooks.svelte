<script lang="ts">
  /**
   * @license BSD-3-Clause
   * Copyright (c) 2026, ッツ Reader Authors
   * All rights reserved.
   */

  /**
   * The step "Genres, tags and series from your ebooks" in its panel (the prototype's
   * `stepPage`): what stops it, where it stands while it works, the last run's line, the whole
   * library's numbers, what waits on you, its lists (the ones for checking the cleanup's work
   * folded), its check, its switch Off / Preview / On (On asks first; the server refuses it until
   * the check passes), Run now (the daily run), the pairs' file, and every number folded.
   */
  import type {
    AudioStageMode,
    AudioStageRow,
    AudioStatus,
    CleanupApi
  } from '$lib/cleanup/cleanup-api';
  import {
    STAGE8_HINTS,
    gateLines,
    previewLines,
    stage8Bar,
    stage8Summary,
    valueLines
  } from '$lib/cleanup/audio-ebooks-text';
  import { confirmDestructive } from '$lib/confirm/confirm';
  import { ebooksOnCopy } from '$lib/confirm/confirm-copy';
  import { AUDIO_NEEDS, AUDIO_STEP } from '$lib/cleanup/audio-run';
  import { n } from '$lib/cleanup/cleanup-text';
  import CleanupAudioEbooksLists from './cleanup-audio-ebooks-lists.svelte';
  import StepWork from './cleanup-step-work.svelte';
  import StepBlock from './step/step-block.svelte';
  import StepCheck from './step/step-check.svelte';
  import StepList from './step/step-list.svelte';
  import StepNote from './step/step-note.svelte';
  import StepStats from './step/step-stats.svelte';
  import StepMore from './step/step-more.svelte';
  import StepSwitch from './step/step-switch.svelte';
  import StepTech from './step/step-tech.svelte';
  import StepTool from './step/step-tool.svelte';

  export let api: CleanupApi;
  export let status: AudioStatus;
  export let stage: AudioStageRow;
  /** The pass and its phase: the lists are read again when it changes. */
  export let pass = '';
  export let onStatus: (s: AudioStatus) => void;
  /** The audiobook library shown (the rows' covers are asked for there). */
  export let library = 'japanese';
  /** The step's line of the run ("In this run" / "In the last run"), and the run's bar while it is on this step. */
  export let runTitle = 'In the last run';
  export let runLine = '';
  export let runFraction: number | null = null;
  /** Why a check holds the step ('' when none does). */
  export let heldWhy = '';

  const asMode = (v: string) => v as AudioStageMode | 'on';
  const M = AUDIO_STEP.a8.m ?? ['', '', ''];
  /** How many books the list "Genres and tags each book gets" holds (the list's own total). */
  let terms: number | null = null;
  let termsFor: string | null = null;
  $: if (pass !== termsFor) {
    termsFor = pass;
    api
      .audioEbooks('terms', 0, 1)
      .then((r) => (terms = r.total))
      .catch(() => (terms = null));
  }
  let error = '';
  let busy = false;

  $: s8 = status.stage8?.available ? status.stage8 : null;
  $: p = s8?.progress ?? null;
  $: running7 = status.stage7?.available ? !!status.stage7.running : false;
  $: now = status ? Date.now() : 0;
  $: bar = running7 ? stage8Bar(p, now) : null;
  $: numbers = [
    ...(p ? [stage8Summary(p), ...previewLines(p), ...valueLines(p), ...gateLines(p.gate)] : []),
    STAGE8_HINTS[stage.mode === 'on' ? 'on' : stage.mode],
    'The ebooks’ author readings, descriptions and covers are kept in the cleanup’s database only; Audiobookshelf keeps showing the audiobook’s own.'
  ].filter(Boolean);
  const step = AUDIO_STEP.a8.n;

  async function setMode(mode: AudioStageMode | 'on') {
    if (stage.mode === mode) return;
    if (
      mode === 'on' &&
      !(await confirmDestructive(ebooksOnCopy(previewLines(p)[0] ?? stage8Summary(p))))
    )
      return;
    error = '';
    try {
      onStatus(await api.setAudioStageMode(8, mode));
    } catch (err) {
      error = (err as Error).message;
    }
  }

  async function runNow() {
    const ok = await confirmDestructive({
      title: 'Run now?',
      message: [
        'Starts the daily run now: this step is one of its steps, so every step before it runs too.'
      ],
      confirmLabel: 'Run now',
      irreversible: false
    });
    if (!ok) return;
    error = '';
    busy = true;
    try {
      onStatus(await api.audioAnalyseAgain(8));
    } catch (err) {
      error = (err as Error).message;
    } finally {
      busy = false;
    }
  }

  async function downloadPairs() {
    error = '';
    try {
      const blob = await api.audioEbooksFile();
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = 'audiobooks-ebook-pairs.csv';
      document.body.appendChild(a);
      a.click();
      a.remove();
      setTimeout(() => URL.revokeObjectURL(url), 10_000);
    } catch (err) {
      error = (err as Error).message;
    }
  }
</script>

<div data-testid="audio-stage-8">
  {#if error}<p class="c-notice" role="alert">{error}</p>{/if}
  {#if s8 && !s8.calibre}
    <p class="c-notice" role="alert">
      This step has no Calibre library to read: the reader library whose audiobook folder is this
      one, and its copy of Calibre’s list of books, are not set up.
    </p>
  {/if}
  {#if stage.pauseReason}
    <StepNote text={stage.pauseDetail ?? stage.pauseReason} testid="audio-ebooks-paused" />
  {/if}
  {#if p?.error}<StepNote text="Stopped: {p.error}" />{/if}
  {#if heldWhy}<StepNote kind="held" text={heldWhy} />{/if}

  {#if stage.mode !== 'off' && bar}
    <StepWork bars={[bar]} testid="audio-progress-8" />
  {/if}

  {#if runLine}
    <StepBlock title={runTitle}>
      <p class="ae-big">{runLine}</p>
      {#if runFraction !== null}
        <div class="ae-bar"><i style="width: {runFraction * 100}%" /></div>
      {/if}
    </StepBlock>
  {/if}

  {#if p}
    <StepBlock title="The whole library">
      <StepStats
        items={[
          { n: n(p.counts.auto), label: 'paired with their ebook' },
          { n: n(p.counts.none), label: 'volume not in Calibre' },
          { n: n(p.counts.excluded), label: 'never paired: AI books, radio clips, drama CDs' }
        ]}
      />
    </StepBlock>

    {#if p.counts.review > 0 || p.values.seriesReview > 0}
      <StepBlock title="Waiting on you">
        {#if p.counts.review > 0}
          <StepList
            name={AUDIO_NEEDS.a8.title}
            count={p.counts.review}
            need={AUDIO_NEEDS.a8.until}
            sub="{n(p.counts.review)} to decide · {AUDIO_NEEDS.a8.until} · from the step “{step}”"
            testid="audio-ebooks-review"
          >
            <CleanupAudioEbooksLists {api} {pass} {library} ask only="review" />
          </StepList>
        {/if}
        {#if p.values.seriesReview > 0}
          <StepList
            name="Calibre’s series, or none?"
            count={p.values.seriesReview}
            need="Until you choose, it does not get Calibre’s series."
            sub="{n(
              p.values.seriesReview
            )} to decide · Until you choose, it does not get Calibre’s series. · from the step “{step}”"
            testid="audio-ebooks-series-review"
          >
            <CleanupAudioEbooksLists {api} {pass} {library} ask only="series-review" />
          </StepList>
        {/if}
      </StepBlock>
    {/if}

    <StepBlock title="Its lists">
      <StepList name="Paired" count={p.counts.auto} {step} testid="audio-ebooks-auto">
        <CleanupAudioEbooksLists {api} {pass} {library} only="auto" />
      </StepList>
      <StepList
        name="Genres and tags each book gets"
        count={terms}
        {step}
        testid="audio-ebooks-terms"
      >
        <CleanupAudioEbooksLists {api} {pass} {library} only="terms" />
      </StepList>
      <StepList
        name="Series taken from Calibre"
        count={p.values.series}
        {step}
        testid="audio-ebooks-series-fill"
      >
        <CleanupAudioEbooksLists {api} {pass} {library} only="series-fill" />
      </StepList>
      <StepList
        name="Without their volume in Calibre"
        count={p.counts.none}
        {step}
        testid="audio-ebooks-no"
      >
        <CleanupAudioEbooksLists {api} {pass} {library} only="none" />
      </StepList>
      {#if p.preview}
        <StepList
          name="What would change in the library"
          count={p.preview.changes}
          {step}
          testid="audio-ebooks-preview"
        >
          <CleanupAudioEbooksLists {api} {pass} {library} only="preview" />
        </StepList>
      {/if}
      <StepMore count={2}>
        <StepList
          name="Store series that differ from Calibre’s"
          count={p.values.seriesDisagree}
          {step}
          testid="audio-ebooks-series-disagree"
        >
          <CleanupAudioEbooksLists {api} {pass} {library} only="series-disagree" />
        </StepList>
        <StepList
          name="Never paired: AI books, radio clips, drama CDs"
          count={p.counts.excluded}
          {step}
          testid="audio-ebooks-excluded"
        >
          <CleanupAudioEbooksLists {api} {pass} {library} only="excluded" />
        </StepList>
      </StepMore>
    </StepBlock>

    {#if p.gate}
      <StepBlock title="Can it be trusted?">
        <div data-testid="audio-gate-8">
          <StepCheck
            ok={p.gate.passed}
            text={p.gate.error
              ? `The labeled recordings can’t be checked: ${p.gate.error}`
              : p.gate.passed
                ? `No wrong pair on ${n(p.gate.labels)} labeled recordings.`
                : `${n(p.gate.wrong.length)} wrong ${p.gate.wrong.length === 1 ? 'pair' : 'pairs'} on ${n(p.gate.labels)} labeled recordings. On can be chosen once none is wrong.`}
          />
        </div>
      </StepBlock>
    {/if}
  {/if}

  <StepBlock title="Its switch">
    <StepSwitch
      label={AUDIO_STEP.a8.n}
      value={stage.mode}
      testid="audio-stage-8"
      options={[
        { value: 'off', label: 'Off', what: M[0] },
        { value: 'analyse', label: 'Preview', what: M[1] },
        { value: 'on', label: 'On', what: M[2] ?? '' }
      ]}
      on:pick={(e) => setMode(asMode(e.detail))}
    />
  </StepBlock>

  {#if stage.mode !== 'off'}
    <StepBlock title="Run it again">
      <StepTool
        title="Run now"
        what="Starts the daily run now: this step is one of its steps, so every step before it runs too."
      >
        <button
          class="c-btn c-btn-secondary c-btn-sm"
          disabled={busy || running7}
          on:click={runNow}
          data-testid="audio-ebooks-run-now">{running7 ? 'Working…' : 'Run now'}</button
        >
      </StepTool>
    </StepBlock>
  {/if}

  {#if p}
    <StepBlock title="Downloads">
      <StepTool
        title="The pairs (CSV)"
        what="One row per audiobook: its ebook, series, genres and tags."
      >
        <button
          class="c-btn c-btn-secondary c-btn-sm"
          on:click={downloadPairs}
          data-testid="audio-ebooks-csv">Download</button
        >
      </StepTool>
    </StepBlock>
  {/if}

  <StepTech lines={numbers} testid="audio-details-8" />
</div>

<style>
  .ae-big {
    margin: 0;
    font-size: 17px;
  }
  .ae-bar {
    margin-top: 10px;
    border-radius: 99px;
    height: 8px;
    overflow: hidden;
    background: var(--c-track);
  }
  .ae-bar i {
    display: block;
    border-radius: 99px;
    height: 100%;
    background: var(--c-fill);
  }
</style>
