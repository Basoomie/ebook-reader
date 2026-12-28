<script lang="ts">
  /**
   * @license BSD-3-Clause
   * Copyright (c) 2026, ッツ Reader Authors
   * All rights reserved.
   */

  /**
   * "Store links in a series" as the prototype's `stepPage` draws a step: where it stands while
   * it works over every book, its totals, its lists (the new links as change rows with covers,
   * the books no link was found for, the daily runs' own rows, the user's check with Right /
   * Wrong), whether it can be trusted, its switch (On only after the check passed; every choice
   * asks first), "Run it again" and every number of the step.
   */
  import { newestOnly } from '$lib/cleanup/list-find';
  import { onDestroy, onMount } from 'svelte';
  import type { CleanupApi } from '$lib/cleanup/cleanup-api';
  import { dailyIdsLines, WAITS_FOR_STORES } from '$lib/cleanup/daily-ids-text';
  import { n } from '$lib/cleanup/cleanup-text';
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
    SL_FACTS,
    SL_LISTS,
    SL_PHASES,
    slBar,
    slChange,
    slLines,
    slNoneBook,
    slSpotLine,
    slSpotRow,
    type SlLink,
    type SlMode,
    type SlSpotItem,
    type SlStatus
  } from '$lib/cleanup/series-links-text';
  import { confirmDestructive } from '$lib/confirm/confirm';
  import { seriesLinksOnCopy } from '$lib/confirm/confirm-copy';
  import LinkChange from './cleanup-link-change.svelte';
  import LinkMarks from './cleanup-link-marks.svelte';
  import LinkSwitch from './cleanup-link-switch.svelte';
  import StepWork from './cleanup-step-work.svelte';
  import StepBlock from './step/step-block.svelte';
  import StepBook from './step/step-book.svelte';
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
  const NAME = STEP.sl.n;
  const DAILY_CHIPS = [SL_LISTS.map((l) => ({ id: l.id, label: l.chip }))];
  const isFound = (id: string) => id === 'found';
  // Every part (store lists, Amazon, Natively): the lists take them all.
  const partSum = (outcomes: Record<string, number>, state: string) =>
    Object.entries(outcomes).reduce((sum, [k, x]) => (k.endsWith(`:${state}`) ? sum + x : sum), 0);

  let status: SlStatus | null = null;
  let error = '';
  let busy = false;
  let timer: ReturnType<typeof setTimeout> | undefined;
  let destroyed = false;
  let spot: SlSpotItem[] | null = null;
  let spotError = '';
  let pages: Record<string, ListPage<SlLink>> = {};
  let daily: ListPage<SlLink> = emptyPage();
  let dailyPart = [SL_LISTS[0].id];
  /** Rows of the daily runs (null: not counted yet, or the server can't list them). */
  let dailyCount: number | null = null;
  let dailyOld = false;
  let dailyAsked = false;

  $: phase = status?.progress.phase ?? 'done';
  $: bar = slBar(status);
  /** The step waits for the stores' step: said at the top, so not again among the numbers. */
  $: waitsForStores = status?.stage4Done === false && status.mode !== 'off';
  $: working =
    !!status && !waitsForStores && isWorking(status.mode, phase, status.progress.write.waiting);
  $: o = status?.progress.outcomes ?? {};
  $: counts = { found: partSum(o, 'found'), none: partSum(o, 'none') } as Record<string, number>;
  $: toWrite = status ? (status.proposals.proposed ?? 0) + (status.proposals.queued ?? 0) : 0;
  $: onReady = !!status && (status.spot.passed || !!status.emptyLook);
  $: check = status ? yourCheck(status.spot, onReady, slSpotLine(status)) : null;
  $: dailyLines = status ? dailyIdsLines(status.mode, status.rules, status.daily) : [];
  $: tech = status
    ? [
        ...SL_FACTS,
        ...slLines(status).filter((l) => l !== WAITS_FOR_STORES),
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
      status = await api.seriesLinks();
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

  async function setMode(mode: SlMode) {
    if (!status || status.mode === mode || busy) return;
    const ok =
      mode === 'on'
        ? await confirmDestructive(
            seriesLinksOnCopy((status.proposals.proposed ?? 0) + (status.proposals.queued ?? 0))
          )
        : await askSwitch('sl', mode);
    if (!ok) return;
    error = '';
    busy = true;
    try {
      status = await api.setSeriesLinksMode(mode);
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
      if (!(await confirmRunAgain(api, 'series-links'))) return;
      status = await api.seriesLinksAgain();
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
      spot = (await api.seriesLinksSpot()).items;
    } catch (err) {
      spotError = (err as Error).message;
    }
  }

  async function mark(m: SlSpotItem, verdict: 'right' | 'wrong') {
    const next = m.verdict === verdict ? null : verdict;
    error = '';
    try {
      const r = await api.setSeriesLinksVerdict(m.uuid, m.part, next);
      // A new list (the app compiles Svelte immutable: never change an item in place).
      spot = (spot ?? []).map((x) =>
        x.uuid === m.uuid && x.part === m.part ? { ...x, verdict: next } : x
      );
      if (status) status = { ...status, spot: { ...r.counts, passed: r.passed } };
    } catch (err) {
      error = (err as Error).message;
    }
  }

  async function load(id: string, offset = 0) {
    const fresh = newest(id);
    try {
      const r = await api.finding(finding).seriesLinksList(null, isFound(id), offset, PAGE);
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
        SL_LISTS.map((l) => l.id),
        (part) => api.seriesLinksList(null, isFound(part), 0, 1, true)
      );
      dailyOld = dailyCount === null;
    } catch {
      dailyCount = null;
    }
  }

  async function loadDaily(part = dailyPart[0], offset = 0) {
    const fresh = newest('daily');
    try {
      const r = await api.finding(finding).seriesLinksList(null, isFound(part), offset, PAGE, true);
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

<div data-testid="sl-card">
  {#if error}<p class="c-notice" role="alert">{error}</p>{/if}
  {#if status}
    {#if waitsForStores}
      <StepNote kind="held" text="Waits for “{STEP.s4.n}” to finish." />
    {/if}

    {#if working}
      <StepWork
        bars={bar ? [bar] : []}
        text={[bar ? '' : SL_PHASES[phase], phase === 'write' ? status.progress.write.waiting : '']
          .filter(Boolean)
          .join(' · ')}
        testid="sl-progress"
      />
    {/if}

    <StepBlock title="All your books so far">
      <StepStats
        items={[
          { n: n(status.proposals.applied ?? 0), label: 'books given links' },
          ...(toWrite > 0 ? [{ n: n(toWrite), label: 'books left to write' }] : []),
          { n: n(counts.none), label: 'no link found, left as they are' }
        ]}
      />
    </StepBlock>

    <StepBlock title="Its lists">
      {#each SL_LISTS as l (l.id)}
        <StepList
          name={l.label}
          count={counts[l.id]}
          step={NAME}
          testid="sl-list-{l.id}"
          on:open={() => void load(l.id)}
        >
          <StepListView
            total={pages[l.id]?.total ?? null}
            offset={pages[l.id]?.offset ?? 0}
            pageSize={PAGE}
            error={pages[l.id]?.error ?? ''}
            search={(q) => {
              finding = q;
              return load(l.id);
            }}
            on:page={(e) => void load(l.id, e.detail)}
          >
            {#each pages[l.id]?.items ?? [] as b (b.uuid + b.part)}
              {#if l.found}
                <LinkChange row={slChange(b, library)} testid="sl-row" />
              {:else}
                <StepBook card {...slNoneBook(b, library)} testid="sl-row" />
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
          testid="sl-list-daily"
          on:open={() => void openDaily()}
        >
          {#if dailyOld}
            <p class="c-notice" data-testid="sl-list-daily-unknown">{DAILY_OLD_SERVER}</p>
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
              {#each daily.items as b (b.uuid + b.part)}
                {#if isFound(dailyPart[0])}
                  <LinkChange row={slChange(b, library)} testid="sl-row" />
                {:else}
                  <StepBook card {...slNoneBook(b, library)} testid="sl-row" />
                {/if}
              {/each}
            </StepListView>
          {/if}
        </StepList>
      {/if}
      {#if status.spot.size > 0}
        <StepList
          name={checkListName(status.spot.size, 'link', 'links')}
          count={status.spot.size}
          step={NAME}
          testid="sl-spot"
          on:open={() => !spot && void loadSpot()}
        >
          <StepListView
            total={spot ? spot.length : null}
            pageSize={Math.max(PAGE, spot?.length ?? 0)}
            error={spotError}
          >
            {#each spot ?? [] as m (m.uuid + m.part)}
              <LinkChange row={slSpotRow(m, library)} decided testid="sl-spot-item">
                <LinkMarks
                  verdict={m.verdict}
                  closed={marksClosed(phase)}
                  testid="sl"
                  on:mark={(e) => mark(m, e.detail)}
                />
              </LinkChange>
            {/each}
          </StepListView>
        </StepList>
      {/if}
    </StepBlock>

    {#if check}
      <StepBlock title="Can it be trusted?" testid="sl-spot-line">
        <StepCheck ok={check.ok} text={check.text} />
      </StepBlock>
    {/if}

    <LinkSwitch
      step="sl"
      mode={status.mode}
      {onReady}
      {busy}
      {working}
      canAgain={canRunAgain(status.mode, phase)}
      hints={[dailyLines[0] ?? '', ON_HINT]}
      testid="sl"
      on:pick={(e) => setMode(e.detail)}
      on:again={runAgain}
    />

    <StepTech lines={tech} testid="sl-tech" />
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
