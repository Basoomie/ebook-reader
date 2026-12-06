<script lang="ts">
  /**
   * @license BSD-3-Clause
   * Copyright (c) 2026, ッツ Reader Authors
   * All rights reserved.
   */

  /**
   * English books part D: an English library's stage 4 on /cleanup, Preview only (On comes with
   * the AI check, part E). The lookups' bar and time left, each site's line (a refused site waits
   * with its back-off), the changes per field and the check on the labeled books.
   */
  import type { CleanupStage, StageMode } from '$lib/cleanup/cleanup-api';
  import { n, pauseTitle } from '$lib/cleanup/cleanup-text';
  import {
    en4Bar,
    en4ChangeRows,
    en4GateRows,
    en4SiteLine,
    type En4Status
  } from '$lib/cleanup/stage4-en-text';
  import CleanupDetails from './cleanup-details.svelte';

  export let stage: CleanupStage;
  export let status: En4Status | null;
  export let setMode: (stage: CleanupStage, mode: StageMode) => void;
  export let analyseAgain: (stage: number) => void;

  $: bar = status ? en4Bar(status) : null;
  $: progress = status?.progress ?? null;
  $: changes = en4ChangeRows(progress);
  $: gate = en4GateRows(status?.gate ?? null);
</script>

<div class="c-tile flex flex-col gap-2 rounded p-3" data-testid="cleanup-stage-4">
  <div class="flex flex-wrap items-center justify-between gap-2">
    <h3 class="font-mincho font-bold">4 · {stage.name}</h3>
    <div class="flex flex-wrap gap-2" role="radiogroup" aria-label="Stage 4">
      {#each ['off', 'analyse', 'on'] as mode (mode)}
        <button
          class="c-btn {stage.mode === mode ? 'c-btn-primary' : 'c-btn-secondary'}"
          role="radio"
          aria-checked={stage.mode === mode}
          disabled={mode === 'on' && stage.mode !== 'on'}
          title={mode === 'on' ? 'Preview only for now: On comes with the AI check' : undefined}
          on:click={() => setMode(stage, mode === 'off' ? 'off' : mode === 'on' ? 'on' : 'analyse')}
          data-testid="cleanup-stage-4-{mode}"
        >
          {mode === 'off' ? 'Off' : mode === 'on' ? 'On' : 'Preview'}
        </button>
      {/each}
    </div>
  </div>
  <p class="text-sm text-c-muted">
    The books are looked up on Amazon US, Goodreads, Open Library and Google Books (light novels
    also on RanobeDB and J-Novel Club). Preview only: nothing is changed in Calibre.
  </p>
  {#if stage.mode !== 'off' && status}
    {#if progress?.error}
      <p class="c-notice text-sm" role="alert">The analysis failed: {progress.error}</p>
    {/if}
    {#if !status.fetcherOnline}
      <p class="c-notice text-sm" role="alert" data-testid="cleanup-fetcher-offline">
        The fetch container is not running: nothing is looked up until it is back.
      </p>
    {/if}
    {#if status.waiting}
      <p class="text-sm text-c-muted" data-testid="cleanup-waiting-4">{status.waiting}</p>
    {/if}
    {#if bar}
      <div class="flex flex-col gap-1" data-testid="cleanup-stage-4-lookup-progress">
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
    {:else if progress?.phase === 'done'}
      <p class="text-sm" data-testid="cleanup-stage-4-books">
        {n(progress.decided)} books decided{progress.errors
          ? `, ${n(progress.errors)} could not be read`
          : ''}.
      </p>
    {/if}
    {#each status.sites.filter((s) => s.paused || (s.waitingUntil ?? 0) > Date.now()) as s (s.site)}
      <p class="text-sm" data-testid="cleanup-site-problem-{s.site}">{en4SiteLine(s)}</p>
    {/each}
    {#each status.pauses as p (p.field)}
      <p class="text-sm" data-testid="cleanup-stage-4-pause-{p.field}">
        {p.field}: {pauseTitle(p.reason)}{p.detail ? ` (${p.detail})` : ''}
      </p>
    {/each}
    <CleanupDetails id="cleanup-en4-sites" label="Sites">
      {#each status.sites as s (s.site)}
        <p class="text-sm">{en4SiteLine(s)}</p>
      {/each}
    </CleanupDetails>
    {#if changes.length}
      <CleanupDetails id="cleanup-en4-changes" label="What it would change">
        <table class="text-sm">
          <thead
            ><tr><th class="pr-4 text-left">Field</th><th class="pr-4">Books</th><th>Review</th></tr
            ></thead
          >
          <tbody>
            {#each changes as r (r.field)}
              <tr
                ><td class="pr-4">{r.name}</td><td class="pr-4 text-right">{n(r.changes)}</td><td
                  class="text-right">{n(r.review)}</td
                ></tr
              >
            {/each}
          </tbody>
        </table>
      </CleanupDetails>
    {/if}
    {#if gate.length}
      <CleanupDetails id="cleanup-en4-gate" label="Check on the labeled books">
        {#if status.gate?.error}<p class="text-sm">{status.gate.error}</p>{/if}
        <table class="text-sm">
          <thead
            ><tr
              ><th class="pr-4 text-left">Field</th><th class="pr-4">Right</th><th class="pr-4"
                >Books</th
              ><th>Bar</th></tr
            ></thead
          >
          <tbody>
            {#each gate as r (r.field)}
              <tr title={r.why ?? undefined}>
                <td class="pr-4">{r.name}</td>
                <td class="pr-4 text-right">{r.percent}</td>
                <td class="pr-4 text-right">{r.applied}</td>
                <td class="text-right">{r.bar} %{r.ok ? '' : ' · paused'}</td>
              </tr>
            {/each}
          </tbody>
        </table>
      </CleanupDetails>
    {/if}
    {#if progress?.phase === 'done'}
      <button class="c-btn c-btn-secondary c-btn-sm self-start" on:click={() => analyseAgain(4)}>
        Decide again
      </button>
    {/if}
  {/if}
</div>
