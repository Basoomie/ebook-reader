<script lang="ts">
  /**
   * @license BSD-3-Clause
   * Copyright (c) 2026, ッツ Reader Authors
   * All rights reserved.
   */

  /**
   * "Series from RanobeDB" as the prototype's `stepPage` draws a step: where it stands while it
   * works over every book, its totals, its lists (one per kind of change, as change rows with
   * covers: the series now and the one RanobeDB lists; the books only listed; the daily runs' own
   * rows; the user's check with Right / Wrong), whether it can be trusted, its switch (On only
   * after the check passed; every choice asks first), "Run it again" and every number of the step.
   */
  import { newestOnly } from '$lib/cleanup/list-find';
  import { onDestroy, onMount } from 'svelte';
  import type { CleanupApi } from '$lib/cleanup/cleanup-api';
  import { n } from '$lib/cleanup/cleanup-text';
  import { dailyIdsLines } from '$lib/cleanup/daily-ids-text';
  import {
    DAILY_LIST,
    DAILY_OLD_SERVER,
    ON_HINT,
    askSwitch,
    canRunAgain,
    checkListName,
    confirmRunAgain,
    dailyTotal,
    emptyPage,
    finishedLine,
    isWorking,
    marksClosed,
    yourCheck,
    type ListPage
  } from '$lib/cleanup/link-steps';
  import { STEP } from '$lib/cleanup/run-steps';
  import {
    RDB_FACTS,
    RDB_LISTS,
    RDB_PHASES,
    rdbBar,
    rdbBook,
    rdbChange,
    rdbLines,
    rdbPages,
    rdbSpotLine,
    rdbSpotRow,
    type RdbBook,
    type RdbMode,
    type RdbOutcome,
    type RdbSpotItem,
    type RdbStatus
  } from '$lib/cleanup/rdb-series-text';
  import { confirmDestructive } from '$lib/confirm/confirm';
  import { rdbSeriesOnCopy } from '$lib/confirm/confirm-copy';
  import LinkChange from './cleanup-link-change.svelte';
  import LinkMarks from './cleanup-link-marks.svelte';
  import LinkSwitch from './cleanup-link-switch.svelte';
  import StepWork from './cleanup-step-work.svelte';
  import StepBlock from './step/step-block.svelte';
  import StepBook from './step/step-book.svelte';
  import StepCheck from './step/step-check.svelte';
  import StepList from './step/step-list.svelte';
  import StepListView from './step/step-list-view.svelte';
  import StepStats from './step/step-stats.svelte';
  import StepTech from './step/step-tech.svelte';

  export let api: CleanupApi;

  const POLL_MS = 5000;
  const PAGE = 20;
  /** What the open list's search box asks for ('' = the whole list). */
  let finding = '';
  const newest = newestOnly();
  const library = api.libraryId;
  const NAME = STEP.rdb.n;
  const DAILY_CHIPS = [RDB_LISTS.map((l) => ({ id: l.o as string, label: l.chip }))];
  const asOutcome = (v: string) => v as RdbOutcome;
  /** A book only listed (to look at, or left in the user's grouping) changes nothing: no change row. */
  const writes = (o: string | null) => o !== 'review' && o !== 'leave';

  let status: RdbStatus | null = null;
  let error = '';
  let busy = false;
  let timer: ReturnType<typeof setTimeout> | undefined;
  let destroyed = false;
  let spot: RdbSpotItem[] | null = null;
  let spotError = '';
  let pages: Record<string, ListPage<RdbBook>> = {};
  let daily: ListPage<RdbBook> = emptyPage();
  let dailyPart = [RDB_LISTS[0].o as string];
  let dailyCount: number | null = null;
  let dailyOld = false;
  let dailyAsked = false;

  $: phase = status?.progress.phase ?? 'done';
  $: bar = rdbBar(status);
  $: working = !!status && isWorking(status.mode, phase, status.progress.write.waiting);
  $: counts = status?.progress.outcomes ?? {};
  $: toWrite = status ? (status.proposals.proposed ?? 0) + (status.proposals.queued ?? 0) : 0;
  $: onReady = !!status && (status.spotPassed || !!status.emptyLook);
  $: check = status ? yourCheck(status.spot, onReady, rdbSpotLine(status)) : null;
  $: dailyLines = status ? dailyIdsLines(status.mode, status.rules, status.daily) : [];
  $: tech = status
    ? [
        ...RDB_FACTS,
        ...rdbLines(status),
        ...dailyLines.slice(1),
        finishedLine(phase, status.progress.finishedAt)
      ].filter(Boolean)
    : [];
  $: if (status?.daily && !dailyAsked) {
    dailyAsked = true;
    void countDaily();
  }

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
    const ok =
      mode === 'on'
        ? await confirmDestructive(
            rdbSeriesOnCopy((status.proposals.proposed ?? 0) + (status.proposals.queued ?? 0))
          )
        : await askSwitch('rdb', mode);
    if (!ok) return;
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

  async function runAgain() {
    if (busy) return;
    error = '';
    busy = true;
    try {
      if (!(await confirmRunAgain(api, 'rdb-series'))) return;
      status = await api.rdbSeriesAgain();
      spot = null;
      pages = {};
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
      spot = (await api.rdbSeriesSpot()).items;
    } catch (err) {
      spotError = (err as Error).message;
    }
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

  async function load(id: string, offset = 0) {
    const fresh = newest(id);
    try {
      const r = await api.finding(finding).rdbSeriesList(asOutcome(id), offset, PAGE);
      if (!fresh()) return;
      pages = { ...pages, [id]: { total: r.total, items: r.items, offset, error: '' } };
    } catch (err) {
      if (!fresh()) return;
      pages = { ...pages, [id]: { ...(pages[id] ?? emptyPage()), error: (err as Error).message } };
    }
  }

  async function countDaily() {
    try {
      dailyCount = await dailyTotal(
        RDB_LISTS.map((l) => l.o),
        (part) => api.rdbSeriesList(asOutcome(part), 0, 1, true)
      );
      dailyOld = dailyCount === null;
    } catch {
      dailyCount = null;
    }
  }

  async function loadDaily(part = dailyPart[0], offset = 0) {
    const fresh = newest('daily');
    try {
      const r = await api.finding(finding).rdbSeriesList(asOutcome(part), offset, PAGE, true);
      if (!fresh()) return;
      if (r.run !== 'new') {
        dailyOld = true;
        return;
      }
      daily = { total: r.total, items: r.items, offset, error: '' };
    } catch (err) {
      if (!fresh()) return;
      daily = { ...daily, error: (err as Error).message };
    }
  }

  /**
   * Opens the daily runs' list on its first part that holds something: its row counts every
   * part, so a first part with nothing would read "None" under a count.
   */
  async function openDaily() {
    const parts = DAILY_CHIPS[0].map((c) => c.id);
    for (const part of parts) {
      dailyPart = [part];
      daily = emptyPage();
      await loadDaily(part);
      if (dailyOld || daily.error || (daily.total ?? 0) > 0) return;
    }
    dailyPart = [parts[0]];
    daily = emptyPage();
    await loadDaily(parts[0]);
  }
</script>

<div data-testid="rdb-card">
  {#if error}<p class="c-notice" role="alert">{error}</p>{/if}
  {#if status}
    {#if working}
      <StepWork
        bars={bar ? [bar] : []}
        text={[bar ? '' : RDB_PHASES[phase], phase === 'write' ? status.progress.write.waiting : '']
          .filter(Boolean)
          .join(' · ')}
        testid="rdb-progress"
      />
    {/if}

    <StepBlock title="All your books so far">
      <StepStats
        items={[
          { n: n(status.proposals.applied ?? 0), label: 'series written' },
          ...(toWrite > 0 ? [{ n: n(toWrite), label: 'left to write' }] : []),
          { n: n(counts.review ?? 0), label: 'listed, never written' },
          { n: n(counts.leave ?? 0), label: 'left in your own grouping' }
        ]}
      />
    </StepBlock>

    <StepBlock title="Its lists">
      {#each RDB_LISTS as l (l.o)}
        <StepList
          name={l.label}
          count={counts[l.o] ?? 0}
          step={NAME}
          testid="rdb-list-{l.o}"
          on:open={() => void load(l.o)}
        >
          <StepListView
            total={pages[l.o]?.total ?? null}
            offset={pages[l.o]?.offset ?? 0}
            pageSize={PAGE}
            error={pages[l.o]?.error ?? ''}
            search={(q) => {
              finding = q;
              return load(l.o);
            }}
            on:page={(e) => void load(l.o, e.detail)}
          >
            {#each pages[l.o]?.items ?? [] as b (b.uuid)}
              {#if writes(b.outcome)}
                <LinkChange row={rdbChange(b, library)} testid="rdb-book" />
              {:else}
                <StepBook card {...rdbBook(b, library, true)} testid="rdb-book">
                  {#each rdbPages(b) as p (p.url)}
                    <a class="c-link ls-a" href={p.url} target="_blank" rel="noopener noreferrer"
                      >{p.label}</a
                    >
                  {/each}
                </StepBook>
              {/if}
            {/each}
          </StepListView>
        </StepList>
      {/each}
      {#if status.daily}
        <StepList
          name={DAILY_LIST}
          count={dailyCount}
          step={NAME}
          testid="rdb-list-daily"
          on:open={() => void openDaily()}
        >
          {#if dailyOld}
            <p class="c-notice" data-testid="rdb-list-daily-unknown">{DAILY_OLD_SERVER}</p>
          {:else}
            <StepListView
              chips={DAILY_CHIPS}
              bind:picked={dailyPart}
              total={daily.total}
              offset={daily.offset}
              pageSize={PAGE}
              error={daily.error}
              search={(q) => {
                finding = q;
                return loadDaily();
              }}
              on:pick={(e) => {
                daily = emptyPage();
                void loadDaily(e.detail.id);
              }}
              on:page={(e) => void loadDaily(dailyPart[0], e.detail)}
            >
              {#each daily.items as b (b.uuid)}
                {#if writes(b.outcome)}
                  <LinkChange row={rdbChange(b, library)} testid="rdb-book" />
                {:else}
                  <StepBook card {...rdbBook(b, library, true)} testid="rdb-book">
                    {#each rdbPages(b) as p (p.url)}
                      <a class="c-link ls-a" href={p.url} target="_blank" rel="noopener noreferrer"
                        >{p.label}</a
                      >
                    {/each}
                  </StepBook>
                {/if}
              {/each}
            </StepListView>
          {/if}
        </StepList>
      {/if}
      {#if status.spot.size > 0}
        <StepList
          name={checkListName(status.spot.size, 'book', 'books')}
          count={status.spot.size}
          step={NAME}
          testid="rdb-spot"
          on:open={() => !spot && void loadSpot()}
        >
          <StepListView
            total={spot ? spot.length : null}
            pageSize={Math.max(PAGE, spot?.length ?? 0)}
            error={spotError}
          >
            {#each spot ?? [] as m (m.uuid)}
              <LinkChange row={rdbSpotRow(m, library)} decided testid="rdb-spot-item">
                <LinkMarks
                  verdict={m.verdict}
                  closed={marksClosed(phase)}
                  testid="rdb"
                  on:mark={(e) => mark(m, e.detail)}
                />
              </LinkChange>
            {/each}
          </StepListView>
        </StepList>
      {/if}
    </StepBlock>

    {#if check}
      <StepBlock title="Can it be trusted?" testid="rdb-spot-line">
        <StepCheck ok={check.ok} text={check.text} />
      </StepBlock>
    {/if}

    <LinkSwitch
      step="rdb"
      mode={status.mode}
      {onReady}
      {busy}
      {working}
      canAgain={canRunAgain(status.mode, phase)}
      hints={[dailyLines[0] ?? '', ON_HINT]}
      testid="rdb"
      on:pick={(e) => setMode(e.detail)}
      on:again={runAgain}
    />

    <StepTech lines={tech} testid="rdb-tech" />
  {:else if !error}
    <p class="ls-wait">Loading…</p>
  {/if}
</div>

<style>
  .ls-wait {
    color: var(--c-muted);
    font-size: 14px;
  }
  .ls-a {
    font-size: 13px;
    overflow-wrap: anywhere;
  }
</style>
