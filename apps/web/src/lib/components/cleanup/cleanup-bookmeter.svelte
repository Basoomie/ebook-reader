<script lang="ts">
  /**
   * @license BSD-3-Clause
   * Copyright (c) 2026, ッツ Reader Authors
   * All rights reserved.
   */

  /**
   * More Bookmeter matches (More Bookmeter coverage, step 2), as a step panel: what it is doing,
   * its totals, its lists (the new matches and the new books' matches, by source, and the user's
   * check with Right / Wrong and the evidence for each), whether it can be trusted, its switch
   * (On only after the check passed, and it asks first) and "Look again from the start".
   */
  import { onDestroy, onMount } from 'svelte';
  import type { CleanupApi } from '$lib/cleanup/cleanup-api';
  import {
    BOOKMETER_PHASES,
    SOURCE_LABELS,
    aiBatchLines,
    bookmeterBar,
    bookmeterDailyLines,
    bookmeterLines,
    dailyListed,
    spotMaxText,
    type BookmeterMatch,
    type BookmeterMode,
    type BookmeterSource,
    type BookmeterStatus
  } from '$lib/cleanup/bookmeter-text';
  import { n } from '$lib/cleanup/cleanup-text';
  import { LABELED_BOOKS, WAITS_FOR_STORES } from '$lib/cleanup/daily-ids-text';
  import { bookmeterWaitLine } from '$lib/cleanup/listings-text';
  import { formatWhen } from '$lib/notes/notes-format';
  import { STEP } from '$lib/cleanup/run-steps';
  import { confirmStartOver } from '$lib/cleanup/start-over';
  import { confirmDestructive } from '$lib/confirm/confirm';
  import { bookmeterOnCopy } from '$lib/confirm/confirm-copy';
  import CleanupBookmeterMatch from './cleanup-bookmeter-match.svelte';
  import StepBlock from './step/step-block.svelte';
  import StepCheck from './step/step-check.svelte';
  import StepList from './step/step-list.svelte';
  import StepNote from './step/step-note.svelte';
  import StepStats from './step/step-stats.svelte';
  import StepSwitch from './step/step-switch.svelte';
  import StepTool from './step/step-tool.svelte';

  export let api: CleanupApi;

  const asMode = (v: string) => v as BookmeterMode;
  /** What the step reads and does that its switch does not say. */
  const FACTS = [
    'For each new match the store list of its 読書メーター listing is read too: the new store links come from it.'
  ];
  const POLL_MS = 5000;
  const PAGE = 20;
  const SOURCES: BookmeterSource[] = ['rules', 'ai', 'second'];
  const DAILY_SOURCES: BookmeterSource[] = ['proof', 'plain', 'rules', 'ai', 'second'];

  let status: BookmeterStatus | null = null;
  let error = '';
  /** A list that could not be read says so itself: `error` is cleared by the next status. */
  let listError = '';
  let busy = false;
  let timer: ReturnType<typeof setTimeout> | undefined;
  let destroyed = false;
  let spot: BookmeterMatch[] | null = null;
  let spotOpen = false;
  let matches: { total: number; items: BookmeterMatch[]; offset: number } | null = null;
  let source: BookmeterSource | null = null;
  let daily: { total: number; items: BookmeterMatch[]; offset: number } | null = null;
  let dailySource: BookmeterSource | null = null;

  $: bar = bookmeterBar(status);
  $: lines = bookmeterLines(status);
  $: batchLines = aiBatchLines(status);
  $: dailyLines = bookmeterDailyLines(status);
  $: dailyCount = dailyListed(status);
  $: canLookAgain =
    !!status && status.mode !== 'off' && ['spot', 'done'].includes(status.progress.phase);
  $: onReady = !!status && (status.spotPassed || !!status.emptyLook);
  $: waitsStores = !!status && !status.stage4Done && status.mode !== 'off';
  $: readyCount = status
    ? (status.books['ready:rules'] ?? 0) +
      (status.books['ready:ai'] ?? 0) +
      (status.books['ready:second'] ?? 0)
    : 0;
  $: showDaily = !!status && dailyCount > 0 && status.mode !== 'off';
  $: stats = status
    ? [
        { n: n(status.proposals.applied ?? 0), label: 'links written' },
        { n: n(status.proposals.proposed ?? 0), label: 'books to write' },
        ...(status.progress.propose.listed === undefined
          ? []
          : [{ n: n(status.progress.propose.listed), label: 'matches listed, not written' }]),
        { n: n(status.progress.counts.none), label: 'books with no match' }
      ]
    : [];
  $: check = checkOf(status);
  $: labeled = status?.progress.labeled ?? null;
  // What the step waits for right now, beside its bar.
  $: waitingNow =
    !!status &&
    (batchLines.length > 0 ||
      (!!status.progress.ai.wait && status.progress.phase === 'ai') ||
      (!!status.progress.write.waiting && status.progress.phase === 'write'));
  // The lines the blocks above do not already say.
  $: restLines = lines.filter((l) => l !== WAITS_FOR_STORES && !l.startsWith(LABELED_BOOKS));

  /** The user's check in one sentence, and whether it lets On be chosen. */
  function checkOf(s: BookmeterStatus | null): { ok: boolean; text: string } | null {
    if (!s) return null;
    const c = s.spot;
    if (c.size === 0)
      return s.emptyLook
        ? { ok: true, text: 'The last look listed nothing to write, so there is nothing to check.' }
        : null;
    if (c.open > 0)
      return {
        ok: false,
        text: `Your check: ${n(c.size - c.open)} of ${n(c.size)} marked so far. On opens when every one is marked and ${spotMaxText(s)} wrong.`
      };
    if (!s.spotPassed)
      return {
        ok: false,
        text: `Your check: ${n(c.wrong)} of ${n(c.size)} marked wrong. On stays closed: ${spotMaxText(s)} may be wrong.`
      };
    return {
      ok: true,
      text:
        c.wrong > 0
          ? `Your check: ${n(c.right)} of ${n(c.size)} marked right, ${n(c.wrong)} wrong (${spotMaxText(s)} may be wrong).`
          : `Your check: ${n(c.right)} of ${n(c.size)} marked right.`
    };
  }

  async function refresh() {
    clearTimeout(timer);
    try {
      status = await api.bookmeter();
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

  async function setMode(mode: BookmeterMode) {
    if (!status || status.mode === mode || busy) return;
    if (
      mode === 'on' &&
      !(await confirmDestructive(
        bookmeterOnCopy((status.proposals.proposed ?? 0) + (status.proposals.queued ?? 0))
      ))
    )
      return;
    error = '';
    busy = true;
    try {
      status = await api.setBookmeterMode(mode);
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
      if (!(await confirmStartOver(api, 'bookmeter', 'Look again from the start'))) return;
      status = await api.bookmeterAgain();
      spot = null;
      matches = null;
      daily = null;
    } catch (err) {
      error = (err as Error).message;
    } finally {
      busy = false;
    }
  }

  async function loadSpot() {
    listError = '';
    try {
      spot = (await api.bookmeterSpot()).items;
    } catch (err) {
      error = listError = (err as Error).message;
    }
  }

  function spotOpened() {
    spotOpen = true;
    if (!spot) void loadSpot();
  }

  async function mark(m: BookmeterMatch, verdict: 'right' | 'wrong') {
    const next = m.verdict === verdict ? null : verdict;
    error = '';
    try {
      const r = await api.setBookmeterVerdict(m.uuid, next);
      // A new list (the app compiles Svelte immutable: never change an item in place).
      spot = (spot ?? []).map((x) => (x.uuid === m.uuid ? { ...x, verdict: next } : x));
      if (status) status = { ...status, spot: r.counts, spotPassed: r.passed };
    } catch (err) {
      error = (err as Error).message;
    }
  }

  async function loadMatches(offset = 0) {
    listError = '';
    try {
      const r = await api.bookmeterMatches(source, offset, PAGE);
      matches = { ...r, offset };
    } catch (err) {
      error = listError = (err as Error).message;
    }
  }

  function matchesOpened() {
    if (!matches) void loadMatches();
  }

  function pickSource(s: BookmeterSource | null) {
    source = s;
    void loadMatches(0);
  }

  async function loadDaily(offset = 0) {
    listError = '';
    try {
      const r = await api.bookmeterDaily(dailySource, offset, PAGE);
      daily = { ...r, offset };
    } catch (err) {
      error = listError = (err as Error).message;
    }
  }

  function dailyOpened() {
    if (!daily) void loadDaily();
  }

  function pickDailySource(s: BookmeterSource | null) {
    dailySource = s;
    void loadDaily(0);
  }
</script>

<div class="flex flex-col gap-4" data-testid="bookmeter-card">
  {#if error}<p class="c-notice text-sm" role="alert">{error}</p>{/if}
  {#if status}
    {#if status.pausedReason}
      <StepNote text={status.pausedDetail ?? status.pausedReason} testid="bookmeter-paused" />
    {/if}

    {#if status.mode !== 'off' || waitingNow}
      <StepBlock title="Where it stands">
        {#if bar}
          <div class="flex flex-col gap-1" data-testid="bookmeter-progress">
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
          <p class="font-bold" data-testid="bookmeter-phase">
            {status.progress.phase === 'spot'
              ? status.spot.size > 0
                ? `Your check of ${n(status.spot.size)} ${status.spot.size === 1 ? 'book' : 'books'} waits for you`
                : 'Your check waits for you'
              : BOOKMETER_PHASES[status.progress.phase]}
          </p>
        {/if}
        {#if status.progress.phase === 'done' && status.progress.finishedAt}<p
            class="text-sm text-c-muted"
            data-testid="bookmeter-finished"
          >
            This look over every book finished {formatWhen(status.progress.finishedAt)}.
          </p>{/if}
        {#if waitsStores}
          <p class="text-sm text-c-muted">Waits for “{STEP.s4.n}” to finish.</p>
        {/if}
        {#if status.siteWait && status.mode !== 'off'}
          <p class="text-sm text-c-muted" data-testid="bookmeter-site-wait">
            {bookmeterWaitLine(status.siteWait)}
          </p>
        {/if}
        {#each batchLines as line}
          <p class="text-sm text-c-muted" data-testid="bookmeter-ai-batch">{line}</p>
        {/each}
        {#if status.progress.ai.wait && status.progress.phase === 'ai' && !status.pausedReason}
          <p class="text-sm text-c-muted">{status.progress.ai.wait}</p>
        {/if}
        {#if status.progress.write.waiting && status.progress.phase === 'write'}
          <p class="text-sm text-c-muted">{status.progress.write.waiting}</p>
        {/if}
      </StepBlock>
    {/if}

    <StepBlock title="All your books so far">
      <StepStats items={stats} />
    </StepBlock>

    {#if readyCount > 0 || showDaily || status.spot.size > 0}
      <StepBlock title="Its lists">
        {#if readyCount > 0}
          <StepList
            name="New matches"
            count={matches ? matches.total : null}
            testid="bookmeter-matches"
            on:open={matchesOpened}
          >
            <div class="flex flex-wrap gap-2" role="group" aria-label="Found by">
              <button
                class="c-chip c-chip-sm"
                aria-pressed={source === null}
                on:click={() => pickSource(null)}>All</button
              >
              {#each SOURCES as s (s)}
                <button
                  class="c-chip c-chip-sm"
                  aria-pressed={source === s}
                  on:click={() => pickSource(s)}>{SOURCE_LABELS[s]}</button
                >
              {/each}
            </div>
            {#if matches}
              <div class="flex flex-col">
                {#each matches.items as m (m.uuid)}
                  <div class="c-row border-b border-c-line py-2"><CleanupBookmeterMatch {m} /></div>
                {:else}
                  <p class="text-sm text-c-muted">Nothing here.</p>
                {/each}
              </div>
              {#if matches.total > PAGE}
                <div class="flex items-center gap-2 text-sm">
                  <button
                    class="c-btn c-btn-ghost c-btn-sm"
                    disabled={matches.offset === 0}
                    on:click={() => loadMatches(Math.max(0, (matches?.offset ?? 0) - PAGE))}
                    >Previous</button
                  >
                  <span
                    >{n(matches.offset + 1)}-{n(Math.min(matches.total, matches.offset + PAGE))} of {n(
                      matches.total
                    )}</span
                  >
                  <button
                    class="c-btn c-btn-ghost c-btn-sm"
                    disabled={matches.offset + PAGE >= matches.total}
                    on:click={() => loadMatches((matches?.offset ?? 0) + PAGE)}>Next</button
                  >
                </div>
              {/if}
            {:else}
              {#if listError}
                <p class="c-notice text-sm" role="alert">{listError}</p>
              {:else}
                <p class="text-sm text-c-muted">Loading…</p>
              {/if}
            {/if}
          </StepList>
        {/if}

        {#if showDaily}
          <StepList
            name="New books’ matches"
            count={daily ? daily.total : dailyCount}
            testid="bookmeter-daily-matches"
            on:open={dailyOpened}
          >
            <div class="flex flex-wrap gap-2" role="group" aria-label="New books’ matches found by">
              <button
                class="c-chip c-chip-sm"
                aria-pressed={dailySource === null}
                on:click={() => pickDailySource(null)}>All</button
              >
              {#each DAILY_SOURCES.filter((x) => (x !== 'proof' && x !== 'plain') || status?.daily?.listed[x] !== undefined) as s (s)}
                <button
                  class="c-chip c-chip-sm"
                  aria-pressed={dailySource === s}
                  on:click={() => pickDailySource(s)}>{SOURCE_LABELS[s]}</button
                >
              {/each}
            </div>
            {#if daily}
              <div class="flex flex-col">
                {#each daily.items as m (m.uuid)}
                  <div class="c-row border-b border-c-line py-2"><CleanupBookmeterMatch {m} /></div>
                {:else}
                  <p class="text-sm text-c-muted">Nothing here.</p>
                {/each}
              </div>
              {#if daily.total > PAGE}
                <div class="flex items-center gap-2 text-sm">
                  <button
                    class="c-btn c-btn-ghost c-btn-sm"
                    disabled={daily.offset === 0}
                    on:click={() => loadDaily(Math.max(0, (daily?.offset ?? 0) - PAGE))}
                    >Previous</button
                  >
                  <span
                    >{n(daily.offset + 1)}-{n(Math.min(daily.total, daily.offset + PAGE))} of {n(
                      daily.total
                    )}</span
                  >
                  <button
                    class="c-btn c-btn-ghost c-btn-sm"
                    disabled={daily.offset + PAGE >= daily.total}
                    on:click={() => loadDaily((daily?.offset ?? 0) + PAGE)}>Next</button
                  >
                </div>
              {/if}
            {:else}
              {#if listError}
                <p class="c-notice text-sm" role="alert">{listError}</p>
              {:else}
                <p class="text-sm text-c-muted">Loading…</p>
              {/if}
            {/if}
          </StepList>
        {/if}

        {#if status.spot.size > 0}
          <StepList
            name="Your check of {n(status.spot.size)} {status.spot.size === 1 ? 'book' : 'books'}"
            count={status.spot.size}
            sub="Open each listing and mark the book Right or Wrong. On opens when every one is marked and {spotMaxText(
              status
            )} wrong."
            testid="bookmeter-spot"
            on:open={spotOpened}
            on:close={() => (spotOpen = false)}
          >
            {#if spot}
              <div class="flex flex-col">
                {#each spot as m, i (m.uuid)}
                  <div
                    class="c-row flex flex-col gap-1 border-b border-c-line py-2"
                    data-testid="bookmeter-spot-item"
                  >
                    <span class="text-xs text-c-muted"
                      >{i + 1} · {SOURCE_LABELS[m.source ?? 'rules']}</span
                    >
                    <CleanupBookmeterMatch {m} />
                    <div class="flex flex-wrap gap-2">
                      <button
                        class="c-btn c-btn-secondary c-btn-sm"
                        aria-pressed={m.verdict === 'right'}
                        on:click={() => mark(m, 'right')}
                        data-testid="bookmeter-right">Right</button
                      >
                      <button
                        class="c-btn c-btn-secondary c-btn-sm"
                        aria-pressed={m.verdict === 'wrong'}
                        on:click={() => mark(m, 'wrong')}
                        data-testid="bookmeter-wrong">Wrong</button
                      >
                    </div>
                  </div>
                {/each}
              </div>
            {:else}
              {#if listError}
                <p class="c-notice text-sm" role="alert">{listError}</p>
              {:else}
                <p class="text-sm text-c-muted">Loading…</p>
              {/if}
            {/if}
          </StepList>
        {/if}
      </StepBlock>
    {/if}

    {#if check || labeled}
      <StepBlock title="Can it be trusted?">
        {#if check}
          <div data-testid="bookmeter-spot-line">
            <StepCheck ok={check.ok} text={check.text} />
          </div>
        {/if}
        {#if labeled}
          <StepCheck
            ok={labeled.flagged.length === 0}
            text="On the labeled books: {n(labeled.matches)} new {labeled.matches === 1
              ? 'match'
              : 'matches'}, {labeled.flagged.length
              ? `${n(labeled.flagged.length)} flagged for a look`
              : 'none flagged'}."
          />
        {/if}
      </StepBlock>
    {/if}

    <StepBlock title="Its switch">
      <StepSwitch
        label="More Bookmeter matches"
        value={status.mode}
        {busy}
        testid="bookmeter-mode"
        options={[
          { value: 'off', label: 'Off', what: 'Nothing runs.' },
          {
            value: 'analyse',
            label: 'Preview',
            what: 'Finds new matches and asks the AI check. Changes nothing in Calibre.'
          },
          {
            value: 'on',
            label: 'On',
            what: 'Writes the new store links. Each batch can be undone.',
            disabled: !onReady,
            why: `On can be chosen once your check of its sample has passed (every book marked, ${spotMaxText(status)} wrong), or when there is nothing to write.`
          }
        ]}
        on:pick={(e) => setMode(asMode(e.detail))}
      />
      {#if dailyLines.length}
        <p class="text-sm text-c-muted" data-testid="bookmeter-daily">{dailyLines[0]}</p>
      {/if}
    </StepBlock>

    {#if canLookAgain}
      <StepBlock title="Run it again">
        <StepTool
          title="Look again from the start"
          what="Checks every book again from the start. Asks first: it clears the check marks you made. New books never need this: the daily run does it for them."
        >
          <button
            class="c-btn c-btn-secondary c-btn-sm"
            disabled={busy}
            on:click={lookAgain}
            data-testid="bookmeter-again">Look again from the start</button
          >
        </StepTool>
      </StepBlock>
    {/if}

    <details class="text-sm">
      <summary class="cursor-pointer"
        >Every number of this step{#if restLines.length + Math.max(0, dailyLines.length - 1) > 0}{' '}({n(
            restLines.length + Math.max(0, dailyLines.length - 1)
          )}){/if}</summary
      >
      {#each FACTS as fact}<p class="mt-1">{fact}</p>{/each}
      {#each restLines as line}<p class="mt-1" data-testid="bookmeter-line">{line}</p>{/each}
      {#each dailyLines.slice(1) as line}
        <p class="mt-1" data-testid="bookmeter-daily">{line}</p>
      {/each}
    </details>
  {:else if !error}
    <p class="text-sm text-c-muted">Loading…</p>
  {/if}
</div>
