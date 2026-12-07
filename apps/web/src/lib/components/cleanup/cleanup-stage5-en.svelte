<script lang="ts">
  /**
   * @license BSD-3-Clause
   * Copyright (c) 2026, ッツ Reader Authors
   * All rights reserved.
   */

  /**
   * English books part F: an English library's stage 5 on /cleanup (genres and tags). The run's
   * bar, what it would change, the check on the labeled books (held-out half), the paused fields
   * and the writing's progress. On waits for the Preview to finish.
   */
  import type { CleanupStage, StageMode } from '$lib/cleanup/cleanup-api';
  import { n } from '$lib/cleanup/cleanup-text';
  import { writeBar, writtenLine } from '$lib/cleanup/stage4-text';
  import {
    en5Bar,
    en5CountLines,
    en5GateRows,
    en5PauseLine,
    type En5Status
  } from '$lib/cleanup/stage5-en-text';
  import CleanupDetails from './cleanup-details.svelte';

  export let stage: CleanupStage;
  export let status: En5Status | null;
  export let setMode: (stage: CleanupStage, mode: StageMode) => void;
  export let analyseAgain: (stage: number) => void;

  $: p = status?.progress ?? null;
  $: done = p?.phase === 'done' && !p.error;
  $: bar = en5Bar(p);
  $: lines = done ? en5CountLines(p?.counts ?? null) : [];
  $: gate = en5GateRows(p?.gate ?? null);
  $: writeProgress = writeBar(status?.write, stage.mode);
  $: written = writtenLine(status?.write, stage.mode);
</script>

<div class="c-tile flex flex-col gap-2 rounded p-3" data-testid="cleanup-stage-5">
  <div class="flex flex-wrap items-center justify-between gap-2">
    <h3 class="font-mincho font-bold">5 · {stage.name}</h3>
    <div class="flex flex-wrap gap-2" role="radiogroup" aria-label="Stage 5">
      {#each ['off', 'analyse', 'on'] as mode (mode)}
        <button
          class="c-btn {stage.mode === mode ? 'c-btn-primary' : 'c-btn-secondary'}"
          role="radio"
          aria-checked={stage.mode === mode}
          disabled={mode === 'on' && stage.mode !== 'on' && !done}
          title={mode === 'on' && stage.mode !== 'on' && !done
            ? 'Waits for the Preview to finish'
            : undefined}
          on:click={() => setMode(stage, mode === 'off' ? 'off' : mode === 'on' ? 'on' : 'analyse')}
          data-testid="cleanup-stage-5-{mode}"
        >
          {mode === 'off' ? 'Off' : mode === 'on' ? 'On' : 'Preview'}
        </button>
      {/each}
    </div>
  </div>
  <p class="text-sm text-c-muted">
    Two models read each book's store pages and its own subjects; a genre, subject or story tag is
    kept only when both give it. Preview changes nothing in Calibre; On adds the English labels to
    the books' tags in batches.
  </p>
  {#if stage.mode !== 'off' && status}
    {#if p?.error}
      <p class="c-notice text-sm" role="alert">The analysis failed: {p.error}</p>
    {/if}
    {#if status.waiting}
      <p class="text-sm text-c-muted" data-testid="cleanup-waiting-5">{status.waiting}</p>
    {/if}
    {#if p?.wait}
      <p class="text-sm text-c-muted">{p.wait}</p>
    {/if}
    {#if bar}
      <div class="flex flex-col gap-1" data-testid="cleanup-stage-5-progress">
        <div class="flex flex-wrap justify-between gap-x-4 text-sm">
          <span>{bar.label}</span>
          <span>{Math.floor(bar.fraction * 100)} %</span>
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
    {#each lines as line}
      <p class="text-sm" data-testid="cleanup-stage-5-count-line">{line}</p>
    {/each}
    {#if typeof p?.costUsd === 'number'}
      <p class="text-sm text-c-muted">AI cost: ${p.costUsd.toFixed(2)}</p>
    {/if}
    {#each status.fieldPauses as pause (pause.field)}
      <p class="text-sm" data-testid="cleanup-stage-5-pause-{pause.field}">
        {en5PauseLine(pause)}
      </p>
    {/each}
    {#if gate.length}
      <CleanupDetails id="cleanup-en5-gate" label="Check on the labeled books">
        <table class="text-sm">
          <thead
            ><tr
              ><th class="pr-4 text-left">Field</th><th class="pr-4">Right</th><th class="pr-4"
                >Found</th
              ><th>Books</th></tr
            ></thead
          >
          <tbody>
            {#each gate as r (r.field)}
              <tr>
                <td class="pr-4">{r.name}{r.paused ? ' · paused' : ''}</td>
                <td class="pr-4 text-right">{r.right}</td>
                <td class="pr-4 text-right">{r.found}</td>
                <td class="text-right">{n(r.books)}</td>
              </tr>
            {/each}
          </tbody>
        </table>
        <p class="text-xs text-c-muted">The held-out half of the labeled books.</p>
        {#each p?.gate?.below ?? [] as line}
          <p class="text-sm">{line}</p>
        {/each}
      </CleanupDetails>
    {/if}
    {#if writeProgress}
      <div class="flex flex-col gap-1" data-testid="cleanup-stage-5-write">
        <div class="flex flex-wrap justify-between gap-x-4 text-sm">
          <span>{writeProgress.label}</span>
          <span
            >{Math.floor(writeProgress.fraction * 100)} %{writeProgress.eta
              ? ` · ${writeProgress.eta}`
              : ''}</span
          >
        </div>
        <div
          class="c-progress h-2 overflow-hidden rounded-full bg-c-track"
          role="progressbar"
          aria-label={writeProgress.label}
          aria-valuemin={0}
          aria-valuemax={100}
          aria-valuenow={Math.floor(writeProgress.fraction * 100)}
        >
          <div class="h-full bg-c-fill" style="width: {writeProgress.fraction * 100}%" />
        </div>
      </div>
    {:else if written}
      <p class="text-sm" data-testid="cleanup-stage-5-written">{written}</p>
    {/if}
    {#if done}
      <button class="c-btn c-btn-secondary c-btn-sm self-start" on:click={() => analyseAgain(5)}>
        Decide again
      </button>
    {/if}
  {/if}
</div>
