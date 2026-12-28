<script lang="ts">
  /**
   * @license BSD-3-Clause
   * Copyright (c) 2026, ッツ Reader Authors
   * All rights reserved.
   */

  /**
   * "More Bookmeter matches" as the prototype's `stepPage` draws a step: a stop said at the top,
   * where it stands while it works (its bar, and what it waits for: the AI batch, 読書メーター, a
   * write), its totals, its lists (the new matches and the new books' matches as change rows with
   * covers, filtered by how each was found; the user's check with Right / Wrong), whether it can
   * be trusted, its switch (On only after the check passed; every choice asks first), "Run it
   * again" and every number of the step.
   */
  import { newestOnly } from '$lib/cleanup/list-find';
  import { onDestroy, onMount } from 'svelte';
  import type { CleanupApi } from '$lib/cleanup/cleanup-api';
  import {
    BOOKMETER_FACTS,
    BOOKMETER_PHASES,
    MATCH_CHIPS,
    aiBatchLines,
    bookmeterBar,
    bookmeterDailyLines,
    bookmeterLines,
    dailyListed,
    dailyMatchChips,
    spotMaxText,
    type BookmeterMatch,
    type BookmeterMode,
    type BookmeterSource,
    type BookmeterStatus
  } from '$lib/cleanup/bookmeter-text';
  import { n } from '$lib/cleanup/cleanup-text';
  import { LABELED_BOOKS, WAITS_FOR_STORES } from '$lib/cleanup/daily-ids-text';
  import {
    askSwitch,
    canRunAgain,
    checkListName,
    confirmRunAgain,
    emptyPage,
    finishedLine,
    isWorking,
    yourCheck,
    type ListPage
  } from '$lib/cleanup/link-steps';
  import { bookmeterWaitLine } from '$lib/cleanup/listings-text';
  import { STEP } from '$lib/cleanup/run-steps';
  import { confirmDestructive } from '$lib/confirm/confirm';
  import { bookmeterOnCopy } from '$lib/confirm/confirm-copy';
  import CleanupBookmeterMatch from './cleanup-bookmeter-match.svelte';
  import LinkMarks from './cleanup-link-marks.svelte';
  import LinkSwitch from './cleanup-link-switch.svelte';
  import StepWork from './cleanup-step-work.svelte';
  import StepBlock from './step/step-block.svelte';
  import StepCheck from './step/step-check.svelte';
  import StepList from './step/step-list.svelte';
  import StepListView from './step/step-list-view.svelte';
  import StepNote from './step/step-note.svelte';
  import StepStats from './step/step-stats.svelte';
  import StepTech from './step/step-tech.svelte';

  export let api: CleanupApi;

  const POLL_MS = 5000;
  const PAGE = 20;
  /** What the open list's search box asks for ('' = the whole list). */
  let finding = '';
  const newest = newestOnly();
  const library = api.libraryId;
  const NAME = STEP.bm.n;
  const sourceOf = (id: string) => (id === 'all' ? null : (id as BookmeterSource));

  let status: BookmeterStatus | null = null;
  let error = '';
  let busy = false;
  let timer: ReturnType<typeof setTimeout> | undefined;
  let destroyed = false;
  let spot: BookmeterMatch[] | null = null;
  let spotError = '';
  let matches: ListPage<BookmeterMatch> = emptyPage();
  let source = ['all'];
  let daily: ListPage<BookmeterMatch> = emptyPage();
  let dailySource = ['all'];

  $: phase = status?.progress.phase ?? 'done';
  $: bar = bookmeterBar(status);
  $: batchLines = aiBatchLines(status);
  $: dailyLines = bookmeterDailyLines(status);
  $: onReady = !!status && (status.spotPassed || !!status.emptyLook);
  $: waitsForStores = !!status && !status.stage4Done && status.mode !== 'off';
  $: readyCount = status
    ? (status.books['ready:rules'] ?? 0) +
      (status.books['ready:ai'] ?? 0) +
      (status.books['ready:second'] ?? 0)
    : 0;
  // What the step waits for right now, under its bar.
  $: waits = status
    ? [
        status.siteWait && status.mode !== 'off' ? bookmeterWaitLine(status.siteWait) : '',
        ...batchLines,
        status.progress.ai.wait && phase === 'ai' && !status.pausedReason
          ? status.progress.ai.wait
          : '',
        status.progress.write.waiting && phase === 'write' ? status.progress.write.waiting : ''
      ].filter((l): l is string => !!l)
    : [];
  $: working =
    !!status &&
    !waitsForStores &&
    (isWorking(status.mode, phase, status.progress.write.waiting) ||
      batchLines.length > 0 ||
      (!!status.progress.ai.wait && phase === 'ai'));
  $: stats = status
    ? [
        { n: n(status.proposals.applied ?? 0), label: 'links written' },
        ...((status.proposals.proposed ?? 0) > 0
          ? [{ n: n(status.proposals.proposed ?? 0), label: 'books to write' }]
          : []),
        ...(status.progress.propose.listed === undefined
          ? []
          : [{ n: n(status.progress.propose.listed), label: 'matches listed, not written' }]),
        { n: n(status.progress.counts.none), label: 'books with no match' }
      ]
    : [];
  $: check = status
    ? yourCheck(
        status.spot,
        onReady,
        status.emptyLook
          ? 'The last look listed nothing to write, so there is nothing to check.'
          : '',
        spotMaxText(status)
      )
    : null;
  $: labeled = status?.progress.labeled ?? null;
  $: tech = status
    ? [
        ...BOOKMETER_FACTS,
        // The lines the blocks above do not already say.
        ...bookmeterLines(status).filter(
          (l) => l !== WAITS_FOR_STORES && !l.startsWith(LABELED_BOOKS)
        ),
        ...dailyLines.slice(1),
        finishedLine(phase, status.progress.finishedAt)
      ].filter(Boolean)
    : [];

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
    const ok =
      mode === 'on'
        ? await confirmDestructive(
            bookmeterOnCopy((status.proposals.proposed ?? 0) + (status.proposals.queued ?? 0))
          )
        : await askSwitch('bm', mode);
    if (!ok) return;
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

  async function runAgain() {
    if (busy) return;
    error = '';
    busy = true;
    try {
      if (!(await confirmRunAgain(api, 'bookmeter'))) return;
      status = await api.bookmeterAgain();
      spot = null;
      matches = emptyPage();
      daily = emptyPage();
    } catch (err) {
      error = (err as Error).message;
    } finally {
      busy = false;
    }
  }

  async function loadSpot() {
    spotError = '';
    try {
      spot = (await api.bookmeterSpot()).items;
    } catch (err) {
      spotError = (err as Error).message;
    }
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
    const fresh = newest();
    try {
      const r = await api.finding(finding).bookmeterMatches(sourceOf(source[0]), offset, PAGE);
      if (!fresh()) return;
      matches = { total: r.total, items: r.items, offset, error: '' };
    } catch (err) {
      if (!fresh()) return;
      matches = { ...matches, error: (err as Error).message };
    }
  }

  async function loadDaily(offset = 0) {
    const fresh = newest('daily');
    try {
      const r = await api.finding(finding).bookmeterDaily(sourceOf(dailySource[0]), offset, PAGE);
      if (!fresh()) return;
      daily = { total: r.total, items: r.items, offset, error: '' };
    } catch (err) {
      if (!fresh()) return;
      daily = { ...daily, error: (err as Error).message };
    }
  }
</script>

<div data-testid="bookmeter-card">
  {#if error}<p class="c-notice" role="alert">{error}</p>{/if}
  {#if status}
    {#if status.pausedReason}
      <StepNote text={status.pausedDetail ?? status.pausedReason} testid="bookmeter-paused" />
    {/if}
    {#if waitsForStores}
      <StepNote kind="held" text="Waits for “{STEP.s4.n}” to finish." />
    {/if}

    {#if working}
      <StepWork
        bars={bar ? [bar] : []}
        text={[bar ? '' : BOOKMETER_PHASES[phase], ...waits].filter(Boolean).join(' · ')}
        testid="bookmeter-progress"
      />
    {/if}

    <StepBlock title="All your books so far">
      <StepStats items={stats} />
    </StepBlock>

    <StepBlock title="Its lists">
      <StepList
        name="New matches"
        count={readyCount}
        step={NAME}
        testid="bookmeter-matches"
        on:open={() => void loadMatches()}
      >
        <StepListView
          chips={[MATCH_CHIPS]}
          bind:picked={source}
          total={matches.total}
          offset={matches.offset}
          pageSize={PAGE}
          error={matches.error}
          search={(q) => {
            finding = q;
            return loadMatches();
          }}
          on:pick={() => {
            matches = emptyPage();
            void loadMatches();
          }}
          on:page={(e) => void loadMatches(e.detail)}
        >
          {#each matches.items as m (m.uuid)}
            <CleanupBookmeterMatch {m} {library} />
          {/each}
        </StepListView>
      </StepList>
      <StepList
        name="New books’ matches"
        count={dailyListed(status)}
        step={NAME}
        testid="bookmeter-daily-list"
        on:open={() => void loadDaily()}
      >
        <StepListView
          chips={[dailyMatchChips(status.daily)]}
          bind:picked={dailySource}
          total={daily.total}
          offset={daily.offset}
          pageSize={PAGE}
          error={daily.error}
          search={(q) => {
            finding = q;
            return loadDaily();
          }}
          on:pick={() => {
            daily = emptyPage();
            void loadDaily();
          }}
          on:page={(e) => void loadDaily(e.detail)}
        >
          {#each daily.items as m (m.uuid)}
            <CleanupBookmeterMatch {m} {library} />
          {/each}
        </StepListView>
      </StepList>
      {#if status.spot.size > 0}
        <StepList
          name={checkListName(status.spot.size, 'book', 'books')}
          count={status.spot.size}
          step={NAME}
          testid="bookmeter-spot"
          on:open={() => !spot && void loadSpot()}
        >
          <StepListView
            total={spot ? spot.length : null}
            pageSize={Math.max(PAGE, spot?.length ?? 0)}
            error={spotError}
          >
            {#each spot ?? [] as m (m.uuid)}
              <CleanupBookmeterMatch {m} {library} decided testid="bookmeter-spot-item">
                <LinkMarks
                  verdict={m.verdict}
                  testid="bookmeter"
                  on:mark={(e) => mark(m, e.detail)}
                />
              </CleanupBookmeterMatch>
            {/each}
          </StepListView>
        </StepList>
      {/if}
    </StepBlock>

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

    <LinkSwitch
      step="bm"
      mode={status.mode}
      {onReady}
      {busy}
      {working}
      canAgain={canRunAgain(status.mode, phase)}
      hints={[
        dailyLines[0] ?? '',
        `On can be chosen once your check of its sample (in the lists above) has passed (every book marked, ${spotMaxText(status)} wrong), or when there is nothing to write.`
      ]}
      testid="bookmeter"
      on:pick={(e) => setMode(e.detail)}
      on:again={runAgain}
    />

    <StepTech lines={tech} testid="bookmeter-tech" />
  {:else if !error}
    <p class="ls-wait">Loading…</p>
  {/if}
</div>

<style>
  .ls-wait {
    color: var(--c-muted);
    font-size: 14px;
  }
</style>
