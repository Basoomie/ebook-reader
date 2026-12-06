<script lang="ts">
  /**
   * @license BSD-3-Clause
   * Copyright (c) 2026, ッツ Reader Authors
   * All rights reserved.
   */

  /**
   * English books parts D-E: an English library's stage 4 on /cleanup. The lookups' bar and time
   * left, each site's line (a refused site waits with its back-off), the changes per field, the
   * check on the labeled books, and (part E) what On would write with the spot check of its new
   * store ids: On only once every id of the spot check is marked right.
   */
  import { createEventDispatcher } from 'svelte';
  import type { CleanupApi, CleanupStage, StageMode } from '$lib/cleanup/cleanup-api';
  import { n, pauseTitle } from '$lib/cleanup/cleanup-text';
  import {
    en4Bar,
    en4ChangeRows,
    en4GateRows,
    en4SiteLine,
    en4SpotLine,
    en4WriteLines,
    EN4_SPOT_KIND_NAMES,
    type En4SpotItem,
    type En4Status
  } from '$lib/cleanup/stage4-en-text';
  import CleanupDetails from './cleanup-details.svelte';

  export let api: CleanupApi;
  export let stage: CleanupStage;
  export let status: En4Status | null;
  export let setMode: (stage: CleanupStage, mode: StageMode) => void;
  export let analyseAgain: (stage: number) => void;

  $: bar = status ? en4Bar(status) : null;
  $: progress = status?.progress ?? null;
  $: changes = en4ChangeRows(progress);
  $: gate = en4GateRows(status?.gate ?? null);
  $: write = status?.write ?? null;
  $: writeLines = en4WriteLines(write);
  $: spotLine = en4SpotLine(write);
  $: canTurnOn = !!write?.spotPassed;

  const dispatch = createEventDispatcher<{ changed: void }>();
  let spot: En4SpotItem[] | null = null;
  let error = '';

  async function loadSpot() {
    try {
      spot = (await api.en4Spot()).items;
    } catch (err) {
      error = (err as Error).message;
    }
  }

  function spotToggled(e: Event) {
    if ((e.currentTarget as HTMLDetailsElement).open) void loadSpot();
  }

  async function mark(m: En4SpotItem, verdict: 'right' | 'wrong') {
    const next = m.verdict === verdict ? null : verdict;
    error = '';
    try {
      await api.setEn4Verdict(m.uuid, m.kind, next);
      // A new list (the app compiles Svelte immutable: never change an item in place).
      spot = (spot ?? []).map((x) =>
        x.uuid === m.uuid && x.kind === m.kind ? { ...x, verdict: next } : x
      );
      dispatch('changed');
    } catch (err) {
      error = (err as Error).message;
    }
  }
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
          disabled={mode === 'on' && stage.mode !== 'on' && !canTurnOn}
          title={mode === 'on' && stage.mode !== 'on' && !canTurnOn
            ? 'On needs the spot check: every store id in it marked right'
            : undefined}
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
    also on RanobeDB and J-Novel Club). Preview changes nothing in Calibre; On writes the changes
    the rules are sure of, once the spot check of the new store ids passed.
  </p>
  {#if error}<p class="c-notice text-sm" role="alert">{error}</p>{/if}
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
    {#each writeLines as line}
      <p class="text-sm" data-testid="cleanup-en4-write-line">{line}</p>
    {/each}
    {#if spotLine}
      <p class="text-sm" data-testid="cleanup-en4-spot-line">{spotLine}</p>
    {/if}
    {#if write && write.spot.size > 0}
      <details on:toggle={spotToggled} data-testid="cleanup-en4-spot">
        <summary class="cursor-pointer text-sm"
          >The spot check ({n(write.spot.size)} store ids)</summary
        >
        {#if spot}
          <div class="mt-1 flex flex-col">
            {#each spot as m, i (m.uuid + m.kind)}
              <div
                class="c-row flex flex-col gap-1 border-b border-c-line py-2"
                data-testid="cleanup-en4-spot-item"
              >
                <span class="text-xs text-c-muted"
                  >{i + 1} · {EN4_SPOT_KIND_NAMES[m.kind] ?? m.kind}{m.from
                    ? ` · from ${m.from}`
                    : ''}</span
                >
                <span class="text-sm"
                  >{m.title ?? '(no title)'}{m.authors?.length
                    ? ` · ${m.authors.join(' & ')}`
                    : ''}{m.calibreId !== null ? ` · Calibre ${m.calibreId}` : ''}</span
                >
                {#if m.url}
                  <a class="text-sm underline" href={m.url} target="_blank" rel="noreferrer"
                    >{m.value}</a
                  >
                {:else}
                  <span class="text-sm">{m.value}</span>
                {/if}
                <div class="flex flex-wrap gap-2">
                  <button
                    class="c-btn c-btn-secondary c-btn-sm"
                    aria-pressed={m.verdict === 'right'}
                    on:click={() => mark(m, 'right')}
                    data-testid="cleanup-en4-right">Right</button
                  >
                  <button
                    class="c-btn c-btn-secondary c-btn-sm"
                    aria-pressed={m.verdict === 'wrong'}
                    on:click={() => mark(m, 'wrong')}
                    data-testid="cleanup-en4-wrong">Wrong</button
                  >
                </div>
              </div>
            {/each}
          </div>
        {/if}
      </details>
    {/if}
    {#if progress?.phase === 'done'}
      <button class="c-btn c-btn-secondary c-btn-sm self-start" on:click={() => analyseAgain(4)}>
        Decide again
      </button>
    {/if}
  {/if}
</div>
