<script lang="ts">
  /**
   * @license BSD-3-Clause
   * Copyright (c) 2026, ッツ Reader Authors
   * All rights reserved.
   */

  /**
   * The Audiobooks tab's stage 8 card (WP21g): the second pass from the Calibre ebooks. Off /
   * Preview / On (asks first; refused by the server until the gate passed), Run now (stage 7's
   * run), the pass's step with its bar and time left, the summary, and in Details what the pairs
   * give, the Preview's counts, the gate per kind of recording and the pairs' CSV.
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
  import StepBlock from './step/step-block.svelte';
  import StepCheck from './step/step-check.svelte';
  import StepList from './step/step-list.svelte';
  import StepNote from './step/step-note.svelte';
  import StepStats from './step/step-stats.svelte';
  import StepSwitch from './step/step-switch.svelte';
  import StepTool from './step/step-tool.svelte';

  export let api: CleanupApi;
  export let status: AudioStatus;
  export let stage: AudioStageRow;
  /** The pass and its phase: the lists are read again when it changes. */
  export let pass = '';
  export let onStatus: (s: AudioStatus) => void;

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
  $: numbers = p
    ? [stage8Summary(p), ...previewLines(p), ...valueLines(p), ...gateLines(p.gate)]
    : [];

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

<div class="flex flex-col gap-4" data-testid="audio-stage-8">
  {#if error}<p class="c-notice text-sm" role="alert">{error}</p>{/if}
  {#if s8 && !s8.calibre}
    <p class="c-notice text-sm" role="alert">
      This step has no Calibre library to read: the reader library whose audiobook folder is this
      one, and its copy of Calibre’s list of books, are not set up.
    </p>
  {/if}
  {#if stage.pauseReason}
    <StepNote text={stage.pauseDetail ?? stage.pauseReason} testid="audio-ebooks-paused" />
  {/if}
  {#if p?.error}<p class="c-notice text-sm" role="alert">Stopped: {p.error}</p>{/if}

  {#if stage.mode !== 'off' && bar}
    <StepBlock title="Where it stands">
      <div class="flex flex-col gap-1" data-testid="audio-progress-8">
        <div class="flex flex-wrap justify-between gap-x-4 text-sm">
          <span>{bar.label}</span>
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
            sub="The cleanup found more than one ebook this audiobook could be. Your choice is used by the next run."
            testid="audio-ebooks-review"
          >
            <CleanupAudioEbooksLists {api} {pass} only="review" />
          </StepList>
        {/if}
        {#if p.values.seriesReview > 0}
          <StepList
            name="Calibre’s series, or none?"
            count={p.values.seriesReview}
            need="Until you choose, it does not get Calibre’s series."
            sub="Calibre has the ebook in a series the audiobook’s own details do not name. Your choice is used by the next run."
            testid="audio-ebooks-series-review"
          >
            <CleanupAudioEbooksLists {api} {pass} only="series-review" />
          </StepList>
        {/if}
      </StepBlock>
    {/if}

    <StepBlock title="Its lists">
      <StepList name="Paired" count={p.counts.auto} testid="audio-ebooks-auto">
        <CleanupAudioEbooksLists {api} {pass} only="auto" />
      </StepList>
      <StepList name="Genres and tags each book gets" count={terms} testid="audio-ebooks-terms">
        <CleanupAudioEbooksLists {api} {pass} only="terms" />
      </StepList>
      <StepList
        name="Series taken from Calibre"
        count={p.values.series}
        testid="audio-ebooks-series-fill"
      >
        <CleanupAudioEbooksLists {api} {pass} only="series-fill" />
      </StepList>
      <StepList
        name="Store series that differ from Calibre’s"
        count={p.values.seriesDisagree}
        testid="audio-ebooks-series-disagree"
      >
        <CleanupAudioEbooksLists {api} {pass} only="series-disagree" />
      </StepList>
      {#if p.preview}
        <StepList
          name="What would change in the library"
          count={p.preview.changes}
          testid="audio-ebooks-preview"
        >
          <CleanupAudioEbooksLists {api} {pass} only="preview" />
        </StepList>
      {/if}
      <StepList
        name="Without their volume in Calibre"
        count={p.counts.none}
        testid="audio-ebooks-no"
      >
        <CleanupAudioEbooksLists {api} {pass} only="none" />
      </StepList>
      <StepList
        name="Never paired: AI books, radio clips, drama CDs"
        count={p.counts.excluded}
        testid="audio-ebooks-excluded"
      >
        <CleanupAudioEbooksLists {api} {pass} only="excluded" />
      </StepList>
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
          data-testid="audio-ebooks-run-now">{running7 ? 'Running…' : 'Run now'}</button
        >
      </StepTool>
    </StepBlock>
  {/if}

  <details class="text-sm" data-testid="audio-details-8">
    <summary class="cursor-pointer">Every number of this step ({n(numbers.length + 2)})</summary>
    {#if p}
      <p class="mt-1" data-testid="audio-summary-8">{stage8Summary(p)}</p>
      {#each previewLines(p) as line}<p class="mt-1" data-testid="audio-preview-8">{line}</p>{/each}
      {#each valueLines(p) as line}<p class="mt-1" data-testid="audio-ebooks-values">
          {line}
        </p>{/each}
      {#each gateLines(p.gate) as line}<p class="mt-1" data-testid="audio-ebooks-gate">
          {line}
        </p>{/each}
    {/if}
    <p class="mt-1 text-c-muted">{STAGE8_HINTS[stage.mode === 'on' ? 'on' : stage.mode]}</p>
    <p class="mt-1 text-c-muted">
      The ebooks’ author readings, descriptions and covers are kept in the cleanup’s database only;
      Audiobookshelf keeps showing the audiobook’s own.
    </p>
  </details>
</div>
