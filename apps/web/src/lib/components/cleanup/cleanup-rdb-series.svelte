<script lang="ts">
  /**
   * @license BSD-3-Clause
   * Copyright (c) 2026, ッツ Reader Authors
   * All rights reserved.
   */

  /**
   * Books follow RanobeDB's series on /cleanup: Off / Preview / On (On only after the spot check
   * passed, and it asks first), the step with its bar and time left, what was found, the spot
   * check (each change with the RanobeDB entry its title matched, marked Right or Wrong), and the
   * folded lists of the changes and of the books to look at or left alone.
   */
  import { onDestroy, onMount } from 'svelte';
  import type { CleanupApi } from '$lib/cleanup/cleanup-api';
  import {
    RDB_HINTS,
    RDB_MODE_LABELS,
    RDB_OUTCOME_LABELS,
    RDB_PHASES,
    ranobedbBookUrl,
    ranobedbSeriesUrl,
    rdbBar,
    rdbLines,
    rdbSeriesText,
    rdbSpotLine,
    type RdbBook,
    type RdbMode,
    type RdbOutcome,
    type RdbSpotItem,
    type RdbStatus
  } from '$lib/cleanup/rdb-series-text';
  import { n } from '$lib/cleanup/cleanup-text';
  import { dailyIdsLines } from '$lib/cleanup/daily-ids-text';
  import { confirmDestructive } from '$lib/confirm/confirm';
  import { rdbSeriesOnCopy } from '$lib/confirm/confirm-copy';

  export let api: CleanupApi;

  const MODES: RdbMode[] = ['off', 'analyse', 'on'];
  const OUTCOMES: RdbOutcome[] = ['join', 'move', 'onename', 'edition', 'review', 'leave'];
  const POLL_MS = 5000;
  const PAGE = 20;

  let status: RdbStatus | null = null;
  let error = '';
  let busy = false;
  let timer: ReturnType<typeof setTimeout> | undefined;
  let destroyed = false;
  let spot: RdbSpotItem[] | null = null;
  let shown: Partial<Record<RdbOutcome, { total: number; items: RdbBook[]; offset: number }>> = {};

  $: bar = rdbBar(status);
  $: lines = rdbLines(status);
  $: spotText = rdbSpotLine(status);
  $: sections = OUTCOMES.map((o) => ({
    o,
    label: RDB_OUTCOME_LABELS[o],
    count: status?.progress.outcomes[o] ?? 0,
    list: shown[o] ?? null
  }));
  $: canLookAgain =
    !!status && status.mode !== 'off' && ['spot', 'done'].includes(status.progress.phase);

  async function refresh() {
    clearTimeout(timer);
    try {
      status = await api.rdbSeries();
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

  async function setMode(mode: RdbMode) {
    if (!status || status.mode === mode || busy) return;
    if (
      mode === 'on' &&
      !(await confirmDestructive(
        rdbSeriesOnCopy((status.proposals.proposed ?? 0) + (status.proposals.queued ?? 0))
      ))
    )
      return;
    error = '';
    busy = true;
    try {
      status = await api.setRdbSeriesMode(mode);
    } catch (err) {
      error = (err as Error).message;
    } finally {
      busy = false;
    }
  }

  async function lookAgain() {
    if (busy) return;
    error = '';
    busy = true;
    try {
      status = await api.rdbSeriesAgain();
      spot = null;
      shown = {};
    } catch (err) {
      error = (err as Error).message;
    } finally {
      busy = false;
    }
  }

  async function loadSpot() {
    try {
      spot = (await api.rdbSeriesSpot()).items;
    } catch (err) {
      error = (err as Error).message;
    }
  }

  function spotToggled(e: Event) {
    if ((e.currentTarget as HTMLDetailsElement).open && !spot) void loadSpot();
  }

  async function mark(m: RdbSpotItem, verdict: 'right' | 'wrong') {
    const next = m.verdict === verdict ? null : verdict;
    error = '';
    try {
      const r = await api.setRdbSeriesVerdict(m.uuid, next);
      // A new list (the app compiles Svelte immutable: never change an item in place).
      spot = (spot ?? []).map((x) => (x.uuid === m.uuid ? { ...x, verdict: next } : x));
      if (status) status = { ...status, spot: r.counts, spotPassed: r.passed };
    } catch (err) {
      error = (err as Error).message;
    }
  }

  async function load(outcome: RdbOutcome, offset = 0) {
    try {
      const r = await api.rdbSeriesList(outcome, offset, PAGE);
      shown = { ...shown, [outcome]: { ...r, offset } };
    } catch (err) {
      error = (err as Error).message;
    }
  }

  function toggled(outcome: RdbOutcome) {
    return (e: Event) => {
      if ((e.currentTarget as HTMLDetailsElement).open && !shown[outcome]) void load(outcome);
    };
  }
</script>

<div class="c-tile flex flex-col gap-2 rounded p-3" data-testid="rdb-card">
  <div class="flex flex-wrap items-center justify-between gap-2">
    <h3 class="font-mincho font-bold">Series from RanobeDB</h3>
    {#if status}
      <div class="flex flex-wrap gap-2" role="radiogroup" aria-label="Series from RanobeDB">
        {#each MODES as mode (mode)}
          <button
            class="c-btn {status.mode === mode ? 'c-btn-primary' : 'c-btn-secondary'}"
            role="radio"
            aria-checked={status.mode === mode}
            disabled={busy || (mode === 'on' && status.mode !== 'on' && !status.spotPassed)}
            title={mode === 'on' && !status.spotPassed
              ? 'On needs the spot check first (every one marked, none wrong)'
              : undefined}
            on:click={() => setMode(mode)}
            data-testid="rdb-mode-{mode}">{RDB_MODE_LABELS[mode]}</button
          >
        {/each}
      </div>
    {/if}
  </div>
  {#if error}<p class="c-notice text-sm" role="alert">{error}</p>{/if}
  {#if status}
    <p class="text-sm text-c-muted">{RDB_HINTS[status.mode]}</p>
    {#if status.pausedReason}
      <p class="c-notice text-sm" role="alert">
        <b>Paused:</b>
        {status.pausedDetail ?? status.pausedReason}
      </p>
    {/if}
    {#if bar}
      <div class="flex flex-col gap-1" data-testid="rdb-progress">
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
    {:else if status.mode !== 'off'}
      <p class="text-sm" data-testid="rdb-phase">{RDB_PHASES[status.progress.phase]}</p>
    {/if}
    {#if status.progress.write.waiting && status.progress.phase === 'write'}
      <p class="text-sm text-c-muted">{status.progress.write.waiting}</p>
    {/if}
    {#each lines as line}<p class="text-sm" data-testid="rdb-line">{line}</p>{/each}
    {#each dailyIdsLines(status.mode, status.rules, status.daily) as line}
      <p class="text-sm text-c-muted" data-testid="rdb-daily">{line}</p>
    {/each}
    {#if spotText}<p class="text-sm" data-testid="rdb-spot-line">{spotText}</p>{/if}
    {#if status.spot.size > 0}
      <details on:toggle={spotToggled} data-testid="rdb-spot">
        <summary class="cursor-pointer text-sm"
          >The spot check ({n(status.spot.size)} books)</summary
        >
        <p class="mt-1 text-sm text-c-muted">
          Right: the book is the RanobeDB book shown, and the new series and number are where it
          belongs. Wrong: it isn't, or you can't tell.
        </p>
        {#if spot}
          <div class="mt-1 flex flex-col">
            {#each spot as m, i (m.uuid)}
              <div
                class="c-row flex flex-col gap-1 border-b border-c-line py-2"
                data-testid="rdb-spot-item"
              >
                <span class="text-xs text-c-muted">{i + 1}</span>
                {#if m.book}
                  <span class="text-sm font-bold">{m.book.title}</span>
                  <span class="text-sm"
                    >{rdbSeriesText(m.book.series, m.book.index)} → {rdbSeriesText(
                      m.book.name,
                      m.book.number
                    )}</span
                  >
                  {#if m.book.proposal === 'noepub'}
                    <span class="text-xs text-c-muted" data-testid="rdb-spot-waits"
                      >No EPUB yet: checked here, not written now.</span
                    >
                  {/if}
                  {#if m.book.entry}
                    <span class="text-xs text-c-muted"
                      >RanobeDB: <a
                        class="underline"
                        href={ranobedbBookUrl(m.book.entry.bid)}
                        target="_blank"
                        rel="noreferrer">{m.book.entry.title}</a
                      >
                      in
                      <a
                        class="underline"
                        href={ranobedbSeriesUrl(m.book.entry.sid)}
                        target="_blank"
                        rel="noreferrer">{m.book.entry.list}</a
                      ></span
                    >
                  {/if}
                {/if}
                <div class="flex flex-wrap gap-2">
                  <button
                    class="c-btn c-btn-secondary c-btn-sm"
                    aria-pressed={m.verdict === 'right'}
                    on:click={() => mark(m, 'right')}
                    data-testid="rdb-right">Right</button
                  >
                  <button
                    class="c-btn c-btn-secondary c-btn-sm"
                    aria-pressed={m.verdict === 'wrong'}
                    on:click={() => mark(m, 'wrong')}
                    data-testid="rdb-wrong">Wrong</button
                  >
                </div>
              </div>
            {/each}
          </div>
        {/if}
      </details>
    {/if}
    {#each sections as sec (sec.o)}
      {#if sec.count > 0}
        <details on:toggle={toggled(sec.o)} data-testid="rdb-list-{sec.o}">
          <summary class="cursor-pointer text-sm">{sec.label} ({n(sec.count)})</summary>
          {#if sec.list}
            <div class="mt-1 flex flex-col">
              {#each sec.list.items as b (b.uuid)}
                <div class="c-row flex flex-col border-b border-c-line py-2 text-sm">
                  <span class="font-bold">{b.title}</span>
                  <span
                    >{rdbSeriesText(b.series, b.index)}{b.name
                      ? ` → ${rdbSeriesText(b.name, b.number)}`
                      : ''}</span
                  >
                  {#if b.why}<span class="text-xs text-c-muted">{b.why}</span>{/if}
                  {#if b.entry}
                    <a
                      class="text-xs text-c-muted underline"
                      href={ranobedbBookUrl(b.entry.bid)}
                      target="_blank"
                      rel="noreferrer">RanobeDB: {b.entry.title}</a
                    >
                  {/if}
                </div>
              {/each}
              {#if sec.list.total > PAGE}
                <div class="flex items-center gap-2 text-sm">
                  <button
                    class="c-btn c-btn-ghost c-btn-sm"
                    disabled={sec.list.offset === 0}
                    on:click={() => load(sec.o, Math.max(0, (sec.list?.offset ?? 0) - PAGE))}
                    >Previous</button
                  >
                  <span
                    >{n(sec.list.offset + 1)}-{n(Math.min(sec.list.total, sec.list.offset + PAGE))} of
                    {n(sec.list.total)}</span
                  >
                  <button
                    class="c-btn c-btn-ghost c-btn-sm"
                    disabled={sec.list.offset + PAGE >= sec.list.total}
                    on:click={() => load(sec.o, (sec.list?.offset ?? 0) + PAGE)}>Next</button
                  >
                </div>
              {/if}
            </div>
          {/if}
        </details>
      {/if}
    {/each}
    {#if canLookAgain}
      <div>
        <button
          class="c-btn c-btn-ghost c-btn-sm"
          disabled={busy}
          on:click={lookAgain}
          data-testid="rdb-again">Look again from the start</button
        >
      </div>
    {/if}
  {/if}
</div>
