<script lang="ts">
  /**
   * @license BSD-3-Clause
   * Copyright (c) 2026, ッツ Reader Authors
   * All rights reserved.
   */

  /**
   * Stage 4 on /cleanup (WP20d; On and the AI check from WP20e): the online sources. The fetch container's queues
   * (per site: answered, left, challenge pages, measured pace, time left, back-off or pause), the
   * books looked up, the author readings and Natively, the check on the labeled books per field
   * beside the measured numbers, and what it would change, field by field, with each value's
   * source; the AI check (both models, setup E) and its gate; On once the AI check is done.
   */
  import { createEventDispatcher } from 'svelte';
  import type {
    AuthorReading,
    CleanupApi,
    CleanupStage,
    Stage4Gate,
    Stage4GuessOther,
    Stage4GuessSeries,
    Stage4Proposal,
    Stage4Status,
    StageMode
  } from '$lib/cleanup/cleanup-api';
  import { n, pauseTitle } from '$lib/cleanup/cleanup-text';
  import {
    FIELD_NAMES,
    SITE_NAMES,
    readingLine,
    timeLeftLine,
    STAGE4_MODE_HINTS,
    aiBooksLine,
    aiGateRows,
    aiMangaGateRows,
    aiBar,
    writeBar,
    writtenLine,
    aiLine,
    booksLine,
    lookupBar,
    rereadBar,
    fieldCounts,
    gateRows,
    mangaGateRows,
    nativelyLine,
    readingsLine,
    siteLine,
    sourceName,
    valueText,
    GUESS_FIELDS,
    seriesNumberText,
    seriesOrderLine
  } from '$lib/cleanup/stage4-text';
  import ListPager from '$lib/components/list-pager.svelte';
  import { formatWhen } from '$lib/notes/notes-format';
  import CleanupDetails from './cleanup-details.svelte';
  import { stage4GateSummary, stage4SitesNeedingYou } from '$lib/cleanup/cleanup-card-text';

  export let api: CleanupApi;
  export let stage: CleanupStage;
  export let status: Stage4Status | null;
  export let setMode: (stage: CleanupStage, mode: StageMode) => void;
  export let analyseAgain: (stage: number) => void;

  const dispatch = createEventDispatcher<{ changed: void }>();

  // On waits for the AI check (WP20e): the confirmed values and best guesses come from it.
  $: aiDone = status?.ai?.phase === 'done' && !status.ai.error;
  $: aiProgress = aiBar(status?.ai);
  $: writeProgress = writeBar(status?.write, stage.mode);
  $: lookupProgress = status ? lookupBar(status) : null;
  $: rereadProgress = status ? rereadBar(status) : null;
  $: written = writtenLine(status?.write, stage.mode);
  $: unconfirmedTotal = (status?.unconfirmed ?? []).reduce((a, u) => a + u.n, 0);

  $: gate = ((stage.precision as { gate?: Stage4Gate }).gate ?? null) as Stage4Gate | null;
  $: progress = stage.progress as {
    phase?: string;
    readDone?: number;
    readTotal?: number;
    error?: string | null;
  };

  let busySite = '';
  let message = '';
  // Stage 4's own pause (its batches' planner, e.g. Calibre changed under the next books).
  let resuming = false;
  async function resumeStage() {
    resuming = true;
    try {
      await api.resumeStage(4);
      dispatch('changed');
    } catch (err) {
      message = (err as Error).message;
    } finally {
      resuming = false;
    }
  }
  async function resumeSite(site: string) {
    busySite = site;
    try {
      await api.resumeSite(site);
      dispatch('changed');
    } finally {
      busySite = '';
    }
  }
  async function retrySite(site: string) {
    busySite = site;
    try {
      const r = await api.retrySite(site);
      message = `${SITE_NAMES[site] ?? site}: ${n(r.retried.requests)} requests asked again, ${n(r.retried.books)} books looked up again.`;
      dispatch('changed');
    } finally {
      busySite = '';
    }
  }

  // The books whose changes were all undone (the test batches before the run): written too (WP20f).
  let reproposing = false;
  async function reproposeUndone() {
    reproposing = true;
    try {
      const r = await api.reproposeStage4Undone();
      message = `${n(r.books)} books proposed again; they are written with the next batch while stage 4 is On.`;
      dispatch('changed');
    } finally {
      reproposing = false;
    }
  }

  let askingAgain = false;
  async function askAiAgain() {
    askingAgain = true;
    try {
      const r = await api.askAiAgain();
      message = `AI check: ${n(r.questions)} given-up questions asked again; every book is then decided again.`;
      dispatch('changed');
    } finally {
      askingAgain = false;
    }
  }

  // What it would change: one field and class at a time, 50 per page.
  let field = 'title';
  let cls = '';
  let offset = 0;
  let items: Stage4Proposal[] = [];
  let total = 0;
  let loading = false;
  let listError = '';
  async function load() {
    loading = true;
    listError = '';
    try {
      const r = await api.stage4Proposals({ field, cls: cls || undefined, offset });
      items = r.items;
      total = r.total;
    } catch (err) {
      listError = (err as Error).message;
    } finally {
      loading = false;
    }
  }

  // Best guesses (series-order follow-up): every value written as a best guess, so none goes
  // unnoticed: series whole and in order, then books outside a series.
  const GUESS_PAGE = 20;
  let guessKind: 'series' | 'other' = 'series';
  let guessPage = 1;
  let guessTotal = 0;
  let guessSeries: Stage4GuessSeries[] = [];
  let guessOther: Stage4GuessOther[] = [];
  let guessLoading = false;
  let guessError = '';
  $: guessPages = Math.max(1, Math.ceil(guessTotal / GUESS_PAGE));
  $: seriesLine = seriesOrderLine(status?.ai?.seriesOrder);
  async function loadGuesses() {
    guessLoading = true;
    guessError = '';
    try {
      const offset = (guessPage - 1) * GUESS_PAGE;
      if (guessKind === 'series') {
        const r = await api.stage4GuessSeries(offset, GUESS_PAGE);
        guessSeries = r.series;
        guessTotal = r.total;
      } else {
        const r = await api.stage4GuessOther(offset, GUESS_PAGE);
        guessOther = r.books;
        guessTotal = r.total;
      }
    } catch (err) {
      guessError = (err as Error).message;
    } finally {
      guessLoading = false;
    }
  }

  let readingState = 'generated';
  let readings: AuthorReading[] = [];
  let readingsTotal = 0;
  async function loadReadings() {
    try {
      const r = await api.stage4Readings(readingState);
      readings = r.items;
      readingsTotal = r.total;
    } catch (err) {
      listError = (err as Error).message;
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
          disabled={mode === 'on' && stage.mode !== 'on' && !aiDone}
          title={mode === 'on' && !aiDone ? 'Waits for the AI check' : undefined}
          on:click={() => setMode(stage, mode === 'off' ? 'off' : mode === 'on' ? 'on' : 'analyse')}
          data-testid="cleanup-stage-4-{mode}"
        >
          {mode === 'off' ? 'Off' : mode === 'on' ? 'On' : 'Preview'}
        </button>
      {/each}
    </div>
  </div>
  {#if stage.mode !== 'off'}
    {#if status && timeLeftLine(status)}
      <p class="text-sm font-medium" data-testid="cleanup-stage-4-time-left">
        {timeLeftLine(status)}
      </p>
    {/if}
    {#if progress.phase === 'read' && status && readingLine(status)}
      <p class="text-sm" data-testid="cleanup-stage-4-reading">{readingLine(status)}</p>
    {/if}
    {#if progress.error}
      <p class="c-notice text-sm" role="alert">The analysis failed: {progress.error}</p>
    {/if}
    {#if stage.pauseReason}
      <div
        class="c-notice flex flex-wrap items-center justify-between gap-2"
        role="alert"
        data-testid="cleanup-paused-4"
      >
        <span>
          <b>Paused: {pauseTitle(stage.pauseReason)}.</b>
          {stage.pauseDetail ?? ''}
        </span>
        <span class="flex flex-wrap gap-2">
          <button class="c-btn c-btn-secondary" disabled={resuming} on:click={resumeStage}>
            Resume
          </button>
          {#if stage.pauseReason === 'library_changed'}
            <button class="c-btn c-btn-secondary" on:click={() => analyseAgain(4)}>
              Run the analysis again
            </button>
          {/if}
        </span>
      </div>
    {/if}
    {#if status}
      {#if status.waiting}
        <p class="text-sm text-c-muted" data-testid="cleanup-waiting-4">{status.waiting}</p>
      {/if}
      {#if written}
        <p class="text-sm" data-testid="cleanup-stage-4-written">{written}</p>
      {/if}
      {#if writeProgress}
        <div class="flex flex-col gap-1" data-testid="cleanup-stage-4-write-progress">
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
      {/if}
      {#if rereadProgress}
        <div class="flex flex-col gap-1" data-testid="cleanup-stage-4-reread-progress">
          <div class="flex flex-wrap justify-between gap-x-4 text-sm">
            <span>{rereadProgress.label}</span>
            <span
              >{Math.floor(rereadProgress.fraction * 100)} %{rereadProgress.eta
                ? ` · ${rereadProgress.eta}`
                : ''}</span
            >
          </div>
          <div
            class="c-progress h-2 overflow-hidden rounded-full bg-c-track"
            role="progressbar"
            aria-label={rereadProgress.label}
            aria-valuemin={0}
            aria-valuemax={100}
            aria-valuenow={Math.floor(rereadProgress.fraction * 100)}
          >
            <div class="h-full bg-c-fill" style="width: {rereadProgress.fraction * 100}%" />
          </div>
        </div>
      {/if}
      {#if !status.fetcher.online}
        <p class="c-notice text-sm" role="alert" data-testid="cleanup-fetcher-offline">
          The fetch container is not running: nothing is looked up until it is back.
        </p>
      {/if}
      {#if lookupProgress}
        <div class="flex flex-col gap-1" data-testid="cleanup-stage-4-lookup-progress">
          <div class="flex flex-wrap justify-between gap-x-4 text-sm">
            <span>{lookupProgress.label}</span>
            <span
              >{Math.floor(lookupProgress.fraction * 100)} %{lookupProgress.eta
                ? ` · ${lookupProgress.eta}`
                : ''}</span
            >
          </div>
          <div
            class="c-progress h-2 overflow-hidden rounded-full bg-c-track"
            role="progressbar"
            aria-label={lookupProgress.label}
            aria-valuemin={0}
            aria-valuemax={100}
            aria-valuenow={Math.floor(lookupProgress.fraction * 100)}
          >
            <div class="h-full bg-c-fill" style="width: {lookupProgress.fraction * 100}%" />
          </div>
        </div>
      {:else if booksLine(status)}
        <p class="text-sm" data-testid="cleanup-stage-4-books">{booksLine(status)}</p>
      {/if}
      <!-- A site that needs you (paused, or requests given up) shows outside the fold. -->
      {#each stage4SitesNeedingYou(status) as s (s.site)}
        <p class="text-sm" data-testid="cleanup-site-problem-{s.site}">
          <b>{SITE_NAMES[s.site] ?? s.site}:</b>
          {siteLine(s)}
          {#if s.pausedReason}
            <button
              class="c-btn c-btn-ghost"
              disabled={busySite === s.site}
              on:click={() => resumeSite(s.site)}>Resume</button
            >
          {/if}
          {#if s.failed > 0}
            <button
              class="c-btn c-btn-ghost"
              disabled={busySite === s.site}
              on:click={() => retrySite(s.site)}>Ask the given-up requests again</button
            >
          {/if}
        </p>
      {/each}
      {#if (status.undoneBooks ?? 0) > 0}
        <p class="text-sm" data-testid="cleanup-stage-4-undone">
          {n(status.undoneBooks ?? 0)} books were left out: their changes were written in a test batch
          and undone.
          <button
            class="c-btn c-btn-ghost"
            data-testid="cleanup-stage-4-repropose"
            disabled={reproposing}
            on:click={reproposeUndone}>Write them too</button
          >
        </p>
      {/if}
      {#if message}<p class="text-sm">{message}</p>{/if}
    {/if}
    {#if stage4GateSummary(gate)}
      <p class="text-sm" data-testid="cleanup-gate-summary-4">{stage4GateSummary(gate)}</p>
    {/if}
    {#if status?.ai}
      <p class="text-sm" data-testid="cleanup-stage-4-ai">
        {aiLine(status.ai)}
        {#if (status.ai.answers?.failed ?? 0) > 0}
          <button
            class="c-btn c-btn-ghost"
            data-testid="cleanup-stage-4-ai-ask-again"
            disabled={askingAgain}
            on:click={askAiAgain}>Ask the given-up questions again</button
          >
        {/if}
      </p>
      {#if aiProgress}
        <div class="flex flex-col gap-1" data-testid="cleanup-stage-4-ai-progress">
          <div class="flex flex-wrap justify-between gap-x-4 text-sm">
            <span>{aiProgress.label}</span>
            <span
              >{Math.floor(aiProgress.fraction * 100)} %{aiProgress.eta
                ? ` · ${aiProgress.eta}`
                : ''}</span
            >
          </div>
          <div
            class="c-progress h-2 overflow-hidden rounded-full bg-c-track"
            role="progressbar"
            aria-label={aiProgress.label}
            aria-valuemin={0}
            aria-valuemax={100}
            aria-valuenow={Math.floor(aiProgress.fraction * 100)}
          >
            <div class="h-full bg-c-fill" style="width: {aiProgress.fraction * 100}%" />
          </div>
        </div>
      {/if}
      {#if status.ai.wait}
        <p class="c-notice text-sm" role="alert" data-testid="cleanup-stage-4-ai-wait">
          {status.ai.wait}
        </p>
      {/if}
      {#if status.ai.error}
        <p class="c-notice text-sm" role="alert">The AI check failed: {status.ai.error}</p>
      {/if}
      {#if status.ai.gate}
        <p class="text-sm" data-testid="cleanup-stage-4-ai-gate">
          {status.ai.gate.passed
            ? 'The AI check passes on the labeled books'
            : `Paused after the AI check: ${status.ai.gate.below.join(', ') || 'no labeled books'}`}
          {#if unconfirmedTotal}· {n(unconfirmedTotal)} values are best guesses, marked unconfirmed{/if}
        </p>
      {/if}
    {/if}
    <CleanupDetails id="stage-4" testid="cleanup-details-4">
      <p class="text-c-muted">{STAGE4_MODE_HINTS[stage.mode]}</p>
      <div>
        <button
          class="c-btn c-btn-ghost"
          data-testid="cleanup-analyse-again-4"
          on:click={() => analyseAgain(4)}>Run the analysis again</button
        >
      </div>
      {#if status}
        <p class="text-c-muted" data-testid="cleanup-fetcher">
          Fetch container: {status.fetcher.online ? 'running' : 'not running'}
          {#if status.fetcher.lastSeenAt}· last seen {formatWhen(status.fetcher.lastSeenAt)}{/if}
          {#if status.fetcher.version}· {status.fetcher.version}{/if}
          {#if status.fetcher.sudachi}· {status.fetcher.sudachi}{/if}
          {#if status.fetcher.problem}· {status.fetcher.problem}{/if}
          · Amazon pace: {status.amazonPace}
        </p>
        <ul class="flex flex-col gap-2" data-testid="cleanup-sites">
          {#each status.sites as s (s.site)}
            <li class="flex flex-col gap-1 border-b py-2" style="border-color: var(--c-line)">
              <span class="font-medium">{SITE_NAMES[s.site] ?? s.site}</span>
              <span class="text-c-muted">{siteLine(s)}</span>
            </li>
          {/each}
        </ul>
        {#if readingsLine(status)}<p>{readingsLine(status)}</p>{/if}
        {#if nativelyLine(status)}<p>{nativelyLine(status)}</p>{/if}
        {#if status.fields.length}
          <p data-testid="cleanup-stage-4-fields">
            Would change:
            {#each fieldCounts(status) as f, i (f.field)}
              {i ? ' · ' : ''}{f.label} {n(f.auto)} automatically, {n(f.review)} for review
            {/each}
          </p>
        {/if}
      {/if}
      {#if status?.ai?.gate}
        <div class="flex flex-col gap-1" data-testid="cleanup-ai-gate-4">
          <p class="font-medium">
            After the AI check, on {n(status.ai.gate.books)} labeled books
          </p>
          <ul class="flex flex-col gap-1">
            {#each aiGateRows(status.ai) as row (row.field)}
              <li class={row.below ? 'font-bold' : ''}>
                {row.field}: {row.confirmed} · {row.all} · {row.checkD}{row.below
                  ? ' · paused'
                  : ''}
              </li>
            {/each}
            {#if aiBooksLine(status.ai)}<li>{aiBooksLine(status.ai)}</li>{/if}
            {#if aiMangaGateRows(status.ai).length}
              <li class="font-medium">
                Manga and image-only books ({n(status.ai.gate.manga?.books ?? 0)} labeled)
              </li>
              {#each aiMangaGateRows(status.ai) as row (row.field)}
                <li class={row.below ? 'font-bold' : ''}>
                  {row.field}: {row.confirmed} · {row.all}{row.below ? ' · paused for manga' : ''}
                </li>
              {/each}
            {/if}
            <li>
              Answers not in the evidence (dropped): {n(status.ai.invented)}
              {#if status.ai.flaggedAgainstRules}
                · both models against the rules:
                {Object.entries(status.ai.flaggedAgainstRules)
                  .map(([k, v]) => `${k} ${n(v)}`)
                  .join(', ') || 'none'}
              {/if}
            </li>
          </ul>
        </div>
      {/if}
      {#if gate}
        <div class="flex flex-col gap-1" data-testid="cleanup-gate-4">
          <p class="font-medium">
            Checked on {n(gate.books)} labeled books ({formatWhen(gate.at)})
          </p>
          <ul class="flex flex-col gap-1">
            {#each gateRows(gate) as row (row.field)}
              <li class={row.below ? 'font-bold' : ''}>
                {row.field}: {row.percent} · {row.auto} · {row.the600} · {row.checkD}{row.below
                  ? ' · paused'
                  : ''}
              </li>
            {/each}
            {#if mangaGateRows(gate).length}
              <li class="font-medium">
                Manga and image-only books ({n(gate.mangaBooks ?? 0)} labeled)
              </li>
              {#each mangaGateRows(gate) as row (row.field)}
                <li class={row.below ? 'font-bold' : ''}>
                  {row.field}: {row.percent} · {row.auto}{row.below ? ' · paused for manga' : ''}
                </li>
              {/each}
            {/if}
            <li>
              Edition: {gate.kind.percent === null ? '–' : `${gate.kind.percent.toFixed(1)} %`} right
              ({n(gate.kind.right)} of {n(gate.kind.all)})
            </li>
          </ul>
        </div>
      {/if}
    </CleanupDetails>
    {#if seriesLine}
      <p class="text-sm" data-testid="cleanup-stage-4-series-order">{seriesLine}</p>
    {/if}
    <details
      class="flex flex-col gap-2"
      data-testid="cleanup-stage-4-guesses"
      on:toggle={(e) => e.currentTarget.open && loadGuesses()}
    >
      <summary class="cursor-pointer text-sm font-medium">Best guesses</summary>
      <p class="mt-2 text-sm text-c-muted">
        Values no source confirms. Best guesses are no longer written: they wait in Review (those an
        earlier run wrote stay marked). Series are shown whole, in their order, with each guessed
        number marked.
      </p>
      <label class="flex flex-col text-sm"
        >Show
        <select
          class="c-input"
          bind:value={guessKind}
          on:change={() => ((guessPage = 1), loadGuesses())}
          data-testid="cleanup-stage-4-guesses-kind"
        >
          <option value="series">Series</option>
          <option value="other">Books outside a series</option>
        </select>
      </label>
      {#if guessError}<p class="text-sm" role="alert">{guessError}</p>{/if}
      <p class="text-sm text-c-muted">
        {guessLoading
          ? 'Loading…'
          : guessKind === 'series'
            ? `${n(guessTotal)} series`
            : `${n(guessTotal)} books`}
      </p>
      {#if guessKind === 'series'}
        <ul class="flex flex-col gap-3 text-sm" data-testid="cleanup-stage-4-guesses-series">
          {#each guessSeries as s (s.series)}
            <li class="flex flex-col gap-1 border-b pb-2" style="border-color: var(--c-line)">
              <span class="font-medium">{s.series}</span>
              <ol class="flex flex-col gap-0.5">
                {#each s.books as b (b.calibreId)}
                  <li class={b.guess || b.review ? '' : 'text-c-muted'}>
                    <span class="tabular-nums">{seriesNumberText(b.index)}</span> · {b.title ||
                      `Calibre ${b.calibreId}`}
                    {#if b.review}<span class="font-medium">
                        · For review: {b.review}</span
                      >{:else if b.guess}<span class="font-medium">
                        · Best guess{b.reason ? `: ${b.reason}` : ''}</span
                      >{/if}
                    {#each b.fields as f (f.field)}
                      <span>{` · ${GUESS_FIELDS[f.field] ?? f.field} is a best guess`}</span>
                    {/each}
                  </li>
                {/each}
              </ol>
            </li>
          {/each}
        </ul>
      {:else}
        <ul class="flex flex-col gap-2 text-sm" data-testid="cleanup-stage-4-guesses-other">
          {#each guessOther as b (b.calibreId)}
            <li class="flex flex-col gap-0.5 border-b py-2" style="border-color: var(--c-line)">
              <span class="font-medium">{b.title || `Calibre ${b.calibreId}`}</span>
              {#each b.fields as f (f.field)}
                <span
                  >{GUESS_FIELDS[f.field] ?? f.field}: {valueText(f.value)}{f.reason
                    ? ` · ${f.reason}`
                    : ''}</span
                >
              {/each}
            </li>
          {/each}
        </ul>
      {/if}
      {#if guessPages > 1}
        <ListPager
          page={guessPage}
          pages={guessPages}
          label="Best guesses"
          testid="cleanup-stage-4-guesses"
          on:go={(e) => ((guessPage = e.detail), loadGuesses())}
        />
      {/if}
    </details>
    <details
      class="flex flex-col gap-2"
      data-testid="cleanup-stage-4-list"
      on:toggle={(e) => e.currentTarget.open && load()}
    >
      <summary class="cursor-pointer text-sm font-medium">What it would change</summary>
      <div class="mt-2 flex flex-wrap gap-2">
        <label class="flex flex-col text-sm"
          >Field
          <select class="c-input" bind:value={field} on:change={() => ((offset = 0), load())}>
            {#each Object.entries(FIELD_NAMES) as [id, label] (id)}<option value={id}
                >{label}</option
              >{/each}
          </select>
        </label>
        <label class="flex flex-col text-sm"
          >Which
          <select class="c-input" bind:value={cls} on:change={() => ((offset = 0), load())}>
            <option value="">All</option>
            <option value="auto">Automatic</option>
            <option value="review">For review</option>
          </select>
        </label>
      </div>
      {#if listError}<p class="text-sm" role="alert">{listError}</p>{/if}
      <p class="text-sm text-c-muted">{loading ? 'Loading…' : `${n(total)} books`}</p>
      <ul class="flex flex-col gap-2 text-sm">
        {#each items as p (p.id)}
          <li class="flex flex-col gap-0.5 border-b py-2" style="border-color: var(--c-line)">
            <span class="font-medium">{p.title ?? `Calibre ${p.calibreId}`}</span>
            <span>{valueText(p.old)} → <b>{valueText(p.new)}</b></span>
            <span class="text-c-muted"
              >{p.class === 'auto'
                ? p.evidence?.unconfirmed
                  ? 'Unconfirmed (written as the best guess)'
                  : 'Automatic'
                : 'For review'} · from {sourceName(p.source)}{p.reason
                ? ` · ${p.reason}`
                : ''}</span
            >
          </li>
        {/each}
      </ul>
      {#if total > 50}
        <div class="flex gap-2">
          <button
            class="c-btn c-btn-secondary"
            disabled={offset === 0}
            on:click={() => ((offset = Math.max(0, offset - 50)), load())}>Previous</button
          >
          <button
            class="c-btn c-btn-secondary"
            disabled={offset + 50 >= total}
            on:click={() => ((offset += 50), load())}>Next</button
          >
        </div>
      {/if}
    </details>
    <details
      class="flex flex-col gap-2"
      data-testid="cleanup-stage-4-readings"
      on:toggle={(e) => e.currentTarget.open && loadReadings()}
    >
      <summary class="cursor-pointer text-sm font-medium">Author readings</summary>
      <label class="mt-2 flex flex-col text-sm"
        >Show
        <select class="c-input" bind:value={readingState} on:change={loadReadings}>
          <option value="generated">Generated (spot check)</option>
          <option value="found">From Web NDL Authorities</option>
          <option value="none">Without a reading</option>
        </select>
      </label>
      <p class="text-sm text-c-muted">
        {n(readingsTotal)} names · readings from Web NDL Authorities (National Diet Library)
      </p>
      <ul class="flex flex-col gap-1 text-sm">
        {#each readings as r (r.name)}
          <li>
            {r.name}{r.reading ? ` · ${r.reading}` : ''}{r.ambiguous
              ? ' · several authorities'
              : ''}
          </li>
        {/each}
      </ul>
    </details>
  {/if}
</div>
