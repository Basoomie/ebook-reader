<script lang="ts">
  /**
   * @license BSD-3-Clause
   * Copyright (c) 2026, ッツ Reader Authors
   * All rights reserved.
   */

  /**
   * The Calibre library's new arrivals card on /cleanup (WP20g): books added by hand in Calibre
   * and the daily import from the source folders. Off / Preview / On (asks first), Run now (asks
   * first), Stop, the run's step with its bar and time left from the first step, each source
   * folder's first run with "Add these", the last run's summary and report, and the folded lists
   * (paged, loaded when opened): what would be added, added, copies found, better copies to look
   * at, not imported (with the CSV), waiting, archives, removed by you, books added in Calibre,
   * the add batches (Undo) and the runs.
   */
  import { onDestroy, onMount } from 'svelte';
  import type { CleanupApi } from '$lib/cleanup/cleanup-api';
  import {
    picturesLine,
    arrivalsBar,
    arrivalsReportLines,
    arrivalsSummary,
    nextRunText,
    pairLine,
    type ArrivalsMode,
    type ArrivalsStatus
  } from '$lib/cleanup/arrivals-text';
  import { n } from '$lib/cleanup/cleanup-text';
  import { confirmDestructive } from '$lib/confirm/confirm';
  import {
    booksArrivalsOnCopy,
    booksArrivalsRunNowCopy,
    booksArrivalsUndoCopy
  } from '$lib/confirm/confirm-copy';
  import Rows, { plainLine } from './cleanup-arrivals-rows.svelte';
  import StepBlock from './step/step-block.svelte';
  import StepList from './step/step-list.svelte';
  import StepNote from './step/step-note.svelte';
  import StepSwitch from './step/step-switch.svelte';
  import StepTool from './step/step-tool.svelte';

  export let api: CleanupApi;
  /**
   * The redesigned page (2026-12-26) shows the card in pieces, each beside the step it belongs
   * to: 'switch' (Off / Preview / On with its notes), 'pairs' (the folders' lines), or a list's
   * id. null: the whole card, as before.
   */
  export let only: string[] | null = null;

  const POLL_MS = 5000;
  /** The lists, by the names the page gives them; `sub` is the line under an opened list's title. */
  const LISTS: { id: string; title: string; sub?: string }[] = [
    {
      id: 'reviews',
      title: 'New books to look at',
      sub: 'Each of these is a new file the run could not decide by itself. A choice is carried out by the next run and can be changed until then.'
    },
    {
      id: 'chosen',
      title: 'Your choices, not carried out yet',
      sub: 'The next run carries them out. Until then a choice can be changed: the book goes back to “New books to look at”.'
    },
    { id: 'new', title: 'Would be added' },
    { id: 'added', title: 'Added' },
    { id: 'identical', title: 'Identical to a book you have' },
    { id: 'duplicate', title: 'Same text or pictures as a book you have' },
    { id: 'better', title: 'Better copies' },
    { id: 'pictures', title: 'Picture books, converted when they are added' },
    { id: 'not_imported', title: 'Files that are not books, or could not be read' },
    { id: 'too_long', title: 'Too long for a folder name' },
    { id: 'failed', title: 'Failed' },
    { id: 'waiting', title: 'Still downloading, or changed a short while ago' },
    { id: 'archives', title: 'Archives found' },
    { id: 'removed', title: 'Removed by you or by Undo, never added again' },
    { id: 'hand', title: 'Books added in Calibre, not by the daily run' },
    { id: 'batches', title: 'Batches of added books', sub: 'Each batch can be undone.' },
    { id: 'runs', title: 'Daily runs', sub: 'Every run, newest first.' }
  ];
  const PAGE = 25;

  let status: ArrivalsStatus | null = null;
  let error = '';
  let busy = false;
  let timer: ReturnType<typeof setTimeout> | undefined;
  let destroyed = false;
  let lists: Record<string, { total: number; items: Record<string, unknown>[]; offset: number }> =
    {};

  $: bar = arrivalsBar(status);
  // The picture books' list only where a folder converts them (manga part C).
  $: shownLists = LISTS.filter(
    (l) =>
      (l.id !== 'pictures' || status?.pairs.some((p) => p.convert)) &&
      (!only || only.includes(l.id))
  );
  $: part = (name: string) => !only || only.includes(name);
  // Shown in pieces, a list is asked for at once: its row shows how many it holds.
  const asked = new Set<string>();
  $: if (only && status)
    for (const l of shownLists)
      if (!asked.has(l.id)) {
        asked.add(l.id);
        void load(l.id);
      }
  $: running = !!status?.run;
  // The runs are a plain list in their own panel; every other list is a row that opens.
  $: runsInline = !!only && only.includes('runs');
  $: rowLists = shownLists.filter((l) => l.id !== 'reviews' && !(runsInline && l.id === 'runs'));
  $: reportLines = arrivalsReportLines(status).map(plainLine);
  const asMode = (v: string) => v as ArrivalsMode;
  /** A folder's line, with the switch called what the page calls it. */
  const pairText = (p: ArrivalsStatus['pairs'][number], mode: ArrivalsMode) =>
    pairLine(p, mode).replace('once New arrivals is On', 'once adding new books is On');

  async function refresh() {
    clearTimeout(timer);
    try {
      status = await api.arrivals();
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

  async function act(fn: () => Promise<ArrivalsStatus | unknown>) {
    error = '';
    busy = true;
    try {
      const r = await fn();
      if (r && typeof r === 'object' && 'mode' in (r as object)) status = r as ArrivalsStatus;
      else await refresh();
    } catch (err) {
      error = (err as Error).message;
    } finally {
      busy = false;
    }
  }

  async function setMode(mode: ArrivalsMode) {
    if (!status || status.mode === mode) return;
    if (mode === 'on' && !(await confirmDestructive(booksArrivalsOnCopy(arrivalsSummary(status)))))
      return;
    await act(() => api.setArrivalsMode(mode));
  }

  async function runNow() {
    if (!status) return;
    if (
      !(await confirmDestructive(booksArrivalsRunNowCopy(status.mode === 'on' ? 'on' : 'analyse')))
    )
      return;
    await act(() => api.arrivalsRunNow());
  }

  async function load(id: string, offset = 0) {
    try {
      const r = await api.arrivalsList(id, offset, PAGE);
      lists = { ...lists, [id]: { ...r, offset } };
    } catch (err) {
      error = (err as Error).message;
    }
  }

  async function decide(id: number, decision: string) {
    await act(() => api.arrivalsDecide(id, decision));
    await load('reviews', lists.reviews?.offset ?? 0);
    if (lists.chosen) await load('chosen', lists.chosen.offset ?? 0);
  }

  async function undo(batchId: number, books: number) {
    if (!(await confirmDestructive(booksArrivalsUndoCopy(books)))) return;
    await act(() => api.arrivalsUndo(batchId));
    await load('batches', lists.batches?.offset ?? 0);
  }

  async function downloadCsv() {
    try {
      const blob = await api.arrivalsNotImportedFile();
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = 'not-imported.csv';
      document.body.appendChild(a);
      a.click();
      a.remove();
      setTimeout(() => URL.revokeObjectURL(url), 10_000);
    } catch (err) {
      error = (err as Error).message;
    }
  }

  const str = (v: unknown) => (v === null || v === undefined ? '' : String(v));
  /** The AI setups in words (Settings › AI lists them with the same words). */
  const AI_SETUPS: Record<string, string> = {
    J: 'both models, then two stronger models look again',
    F: 'both models, then stronger models look again only at the unconfirmed values',
    E: 'both models only, as for the library'
  };
  const aiSetup = (design: unknown) => AI_SETUPS[str(design)] ?? str(design);
</script>

<div
  class="{only ? 'gap-4' : 'c-tile gap-3 rounded p-3'} flex flex-col"
  data-testid="arrivals-card"
>
  {#if !only}<h3 class="font-mincho font-bold">New arrivals (books)</h3>{/if}
  {#if error}<p class="c-notice text-sm" role="alert">{error}</p>{/if}
  {#if status}
    {#if status.pause && part('switch')}
      <StepNote text={status.pause.detail ?? status.pause.reason} testid="arrivals-paused">
        <button
          class="c-btn c-btn-primary c-btn-sm"
          on:click={() => act(() => api.arrivalsResume())}
          data-testid="arrivals-resume">Resume</button
        >
      </StepNote>
    {/if}
    {#if status.importProblem && status.mode !== 'off' && part('switch')}
      <p class="c-notice text-sm" data-testid="arrivals-import-problem">
        The import is off: {status.importProblem}. Books added in Calibre are still checked.
      </p>
    {/if}
    {#if bar && !only}
      <div class="flex flex-col gap-1" data-testid="arrivals-progress">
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
      {#if status.run?.waiting}
        <p class="text-sm text-c-muted" data-testid="arrivals-waiting">{status.run.waiting}</p>
      {/if}
      {#if status.run?.jGate}
        <p class="text-sm" data-testid="arrivals-jgate">
          The stronger models’ second look, checked on the labeled books: {status.run.jGate.passed
            ? 'passed'
            : `below its bar on ${status.run.jGate.below.join(', ')} (there the first two models’ answer is used)`}.
        </p>
      {/if}
    {/if}
    {#if !only}
      <p class="text-sm" data-testid="arrivals-summary">{arrivalsSummary(status)}</p>
      {#if nextRunText(status)}<p class="text-sm text-c-muted">{nextRunText(status)}</p>{/if}
      {#if status.reviews > 0}
        <p class="text-sm" data-testid="arrivals-open">
          To look at: {n(status.reviews)} (the list below)
        </p>
      {/if}
      {#if status.mode !== 'off'}
        <div class="flex flex-wrap gap-2">
          <button
            class="c-btn c-btn-secondary"
            disabled={busy || running}
            on:click={runNow}
            data-testid="arrivals-run-now">{running ? 'Running…' : 'Run now'}</button
          >
          {#if running}
            <button
              class="c-btn c-btn-ghost"
              disabled={busy}
              on:click={() => act(() => api.arrivalsStop())}
              data-testid="arrivals-stop">Stop the run</button
            >
          {/if}
        </div>
      {/if}
    {/if}

    {#if part('switch')}
      <StepBlock title="Its switch">
        <StepSwitch
          label="Adding new books"
          value={status.mode}
          {busy}
          testid="arrivals-mode"
          options={[
            { value: 'off', label: 'Off', what: 'New books are not looked at.' },
            {
              value: 'analyse',
              label: 'Preview',
              what: 'Once a day the download folders are checked and every new book is compared with the library; books added in Calibre are checked too. Nothing is added or written.'
            },
            {
              value: 'on',
              label: 'On',
              what: 'Once a day the new books that are not copies are added to Calibre and taken through every stage. A folder’s books are added only after its first run, a Preview, has finished.'
            }
          ]}
          on:pick={(e) => setMode(asMode(e.detail))}
        />
      </StepBlock>
    {/if}

    {#if part('pairs') && (status.pairs.length || status.mode !== 'off')}
      <StepBlock title="Your download folders">
        {#each status.pairs as p (p.key)}
          <div class="flex flex-col gap-1 text-sm">
            <p class="break-words" data-testid="arrivals-pair">
              <b class="break-all">{p.source}</b>: {pairText(p, status.mode)}
            </p>
            {#if picturesLine(p)}
              <p data-testid="arrivals-pictures">{picturesLine(p)}</p>
            {/if}
          </div>
        {:else}
          <p class="text-sm text-c-muted">
            No source folder is set: Settings › New arrivals (books). Books added in Calibre are
            still checked.
          </p>
        {/each}
      </StepBlock>
    {/if}

    {#if shownLists.some((l) => l.id === 'reviews')}
      <StepBlock title="Waiting on you">
        {#each shownLists.filter((l) => l.id === 'reviews') as l (l.id)}
          <StepList
            name={l.title}
            count={lists.reviews?.total ?? status.reviews}
            need="Until you decide, they are not added."
            sub={l.sub ?? ''}
            testid="arrivals-list-reviews"
            on:open={() => void load('reviews')}
          >
            {#if lists.reviews}
              <Rows
                id="reviews"
                list={lists.reviews}
                page={PAGE}
                libraryId={api.libraryId}
                {load}
                {decide}
                {undo}
              />
            {:else}
              <p class="text-sm text-c-muted">Loading…</p>
            {/if}
          </StepList>
        {/each}
      </StepBlock>
    {/if}

    {#if rowLists.length}
      <StepBlock title="Its lists">
        {#each rowLists as l (l.id)}
          <StepList
            name={l.title}
            count={lists[l.id]?.total ?? null}
            sub={l.sub ?? ''}
            testid="arrivals-list-{l.id}"
            on:open={() => void load(l.id)}
          >
            {#if lists[l.id]}
              <Rows
                id={l.id}
                list={lists[l.id]}
                page={PAGE}
                libraryId={api.libraryId}
                {load}
                {decide}
                {undo}
              />
            {:else}
              <p class="text-sm text-c-muted">Loading…</p>
            {/if}
          </StepList>
        {/each}
      </StepBlock>
    {/if}

    {#if shownLists.some((l) => l.id === 'not_imported')}
      <StepBlock title="Downloads">
        <StepTool
          title="The files not imported (CSV)"
          what="One row per file left out, with the reason."
        >
          <button class="c-btn c-btn-secondary c-btn-sm" on:click={downloadCsv}>Download</button>
        </StepTool>
      </StepBlock>
    {/if}

    {#if runsInline}
      <div data-testid="arrivals-list-runs">
        {#if lists.runs}
          <Rows
            id="runs"
            list={lists.runs}
            page={PAGE}
            libraryId={api.libraryId}
            {load}
            {decide}
            {undo}
          />
        {:else}
          <p class="text-sm text-c-muted">Loading…</p>
        {/if}
      </div>
    {/if}

    {#if part('report')}
      {#if runsInline}
        <!-- Each run above carries its own report: only the line no run owns is left. -->
        <p class="text-sm text-c-muted" data-testid="arrivals-details">
          AI setup for new books: {aiSetup(status.design)} (Settings › AI).
        </p>
      {:else}
        <details class="text-sm" open={!!only} data-testid="arrivals-details">
          <summary class="cursor-pointer"
            >Every number of the last run ({n(reportLines.length + 1)})</summary
          >
          <p class="mt-1">AI setup for new books: {aiSetup(status.design)} (Settings › AI).</p>
          {#each reportLines as line}<p class="mt-1" data-testid="arrivals-report">{line}</p>{/each}
        </details>
      {/if}
    {/if}
  {:else if !error}
    <p class="text-sm text-c-muted">Loading…</p>
  {/if}
</div>
