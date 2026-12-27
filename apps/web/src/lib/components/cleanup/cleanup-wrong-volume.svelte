<script lang="ts">
  /**
   * @license BSD-3-Clause
   * Copyright (c) 2026, ッツ Reader Authors
   * All rights reserved.
   */

  /**
   * "Ids of another volume" as the prototype's `stepPage` draws a step: where it stands while it
   * works over every book, its totals, its lists (the books losing an id as change rows with
   * their covers, the ISBNs that can't be told, the daily runs' own rows, the user's check with
   * Right / Wrong), whether it can be trusted, its switch (On only after the check passed; every
   * choice asks first), "Run it again" and every number of the step.
   */
  import { newestOnly } from '$lib/cleanup/list-find';
  import { onDestroy, onMount } from 'svelte';
  import type { CleanupApi } from '$lib/cleanup/cleanup-api';
  import { dailyIdsLines } from '$lib/cleanup/daily-ids-text';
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
    WV_FACTS,
    WV_LISTS,
    WV_PHASES,
    wvBar,
    wvChange,
    wvLines,
    wvSpotLine,
    wvSpotRow,
    wvUnknownBook,
    type WvMode,
    type WvRemoval,
    type WvSpotItem,
    type WvStatus
  } from '$lib/cleanup/wrong-volume-text';
  import { confirmDestructive } from '$lib/confirm/confirm';
  import { wrongVolumeOnCopy } from '$lib/confirm/confirm-copy';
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
  const NAME = STEP.wv.n;
  const DAILY_CHIPS = [WV_LISTS.map((l) => ({ id: l.id, label: l.chip }))];
  const isWrong = (id: string) => id === 'wrong';

  let status: WvStatus | null = null;
  let error = '';
  let busy = false;
  let timer: ReturnType<typeof setTimeout> | undefined;
  let destroyed = false;
  let spot: WvSpotItem[] | null = null;
  let spotError = '';
  let pages: Record<string, ListPage<WvRemoval>> = {};
  let daily: ListPage<WvRemoval> = emptyPage();
  let dailyPart = [WV_LISTS[0].id];
  /** Rows of the daily runs (null: not counted yet, or the server can't list them). */
  let dailyCount: number | null = null;
  let dailyOld = false;
  let dailyAsked = false;

  $: phase = status?.progress.phase ?? 'done';
  $: bar = wvBar(status);
  $: working = !!status && isWorking(status.mode, phase, status.progress.write.waiting);
  $: v = status?.progress.verdicts ?? {};
  $: counts = { wrong: v.wrong ?? 0, unknown: v.unknown ?? 0 } as Record<string, number>;
  $: onReady = !!status && (status.spot.passed || !!status.emptyLook);
  $: check = status ? yourCheck(status.spot, onReady, wvSpotLine(status)) : null;
  $: dailyLines = status ? dailyIdsLines(status.mode, status.rules, status.daily) : [];
  $: tech = status
    ? [
        ...WV_FACTS,
        ...wvLines(status),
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
      status = await api.wrongVolume();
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

  async function setMode(mode: WvMode) {
    if (!status || status.mode === mode || busy) return;
    const ok =
      mode === 'on'
        ? await confirmDestructive(
            wrongVolumeOnCopy((status.proposals.proposed ?? 0) + (status.proposals.queued ?? 0))
          )
        : await askSwitch('wv', mode);
    if (!ok) return;
    error = '';
    busy = true;
    try {
      status = await api.setWrongVolumeMode(mode);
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
      if (!(await confirmRunAgain(api, 'wrong-volume'))) return;
      status = await api.wrongVolumeAgain();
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
      spot = (await api.wrongVolumeSpot()).items;
    } catch (err) {
      spotError = (err as Error).message;
    }
  }

  async function mark(m: WvSpotItem, verdict: 'right' | 'wrong') {
    const next = m.verdict === verdict ? null : verdict;
    error = '';
    try {
      const r = await api.setWrongVolumeVerdict(m.book.uuid, m.key, next);
      // A new list (the app compiles Svelte immutable: never change an item in place).
      spot = (spot ?? []).map((x) =>
        x.book.uuid === m.book.uuid && x.key === m.key ? { ...x, verdict: next } : x
      );
      if (status) status = { ...status, spot: { ...r.counts, passed: r.passed } };
    } catch (err) {
      error = (err as Error).message;
    }
  }

  async function load(id: string, offset = 0) {
    const fresh = newest(id);
    try {
      const r = await api.finding(finding).wrongVolumeList(isWrong(id), offset, PAGE);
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
        WV_LISTS.map((l) => l.id),
        (part) => api.wrongVolumeList(isWrong(part), 0, 1, true)
      );
      dailyOld = dailyCount === null;
    } catch {
      dailyCount = null;
    }
  }

  async function loadDaily(part = dailyPart[0], offset = 0) {
    const fresh = newest('daily');
    try {
      const r = await api.finding(finding).wrongVolumeList(isWrong(part), offset, PAGE, true);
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

<div data-testid="wv-card">
  {#if error}<p class="c-notice" role="alert">{error}</p>{/if}
  {#if status}
    {#if working}
      <StepWork
        bars={bar ? [bar] : []}
        text={[bar ? '' : WV_PHASES[phase], phase === 'write' ? status.progress.write.waiting : '']
          .filter(Boolean)
          .join(' · ')}
        testid="wv-progress"
      />
    {/if}

    <StepBlock title="All your books so far">
      <StepStats
        items={[
          { n: n(counts.wrong), label: 'books had another book’s id' },
          { n: n(v.right ?? 0), label: 'have their own ids' },
          { n: n(counts.unknown), label: 'cannot be told' }
        ]}
      />
    </StepBlock>

    <StepBlock title="Its lists">
      {#each WV_LISTS as l (l.id)}
        <StepList
          name={l.label}
          count={counts[l.id]}
          step={NAME}
          testid="wv-list-{l.id}"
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
            {#each pages[l.id]?.items ?? [] as b (b.uuid)}
              {#if l.wrong}
                <LinkChange row={wvChange(b, library)} testid="wv-row" />
              {:else}
                <StepBook card {...wvUnknownBook(b, library)} testid="wv-row" />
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
          testid="wv-list-daily"
          on:open={() => void openDaily()}
        >
          {#if dailyOld}
            <p class="c-notice" data-testid="wv-list-daily-unknown">{DAILY_OLD_SERVER}</p>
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
                {#if isWrong(dailyPart[0])}
                  <LinkChange row={wvChange(b, library)} testid="wv-row" />
                {:else}
                  <StepBook card {...wvUnknownBook(b, library)} testid="wv-row" />
                {/if}
              {/each}
            </StepListView>
          {/if}
        </StepList>
      {/if}
      {#if status.spot.size > 0}
        <StepList
          name={checkListName(status.spot.size, 'id', 'ids')}
          count={status.spot.size}
          step={NAME}
          testid="wv-spot"
          on:open={() => !spot && void loadSpot()}
        >
          <StepListView
            total={spot ? spot.length : null}
            pageSize={Math.max(PAGE, spot?.length ?? 0)}
            error={spotError}
          >
            {#each spot ?? [] as m (m.book.uuid + m.key)}
              <LinkChange row={wvSpotRow(m, library)} decided testid="wv-spot-item">
                <LinkMarks
                  verdict={m.verdict}
                  closed={marksClosed(phase)}
                  testid="wv"
                  on:mark={(e) => mark(m, e.detail)}
                />
              </LinkChange>
            {/each}
          </StepListView>
        </StepList>
      {/if}
    </StepBlock>

    {#if check}
      <StepBlock title="Can it be trusted?" testid="wv-spot-line">
        <StepCheck ok={check.ok} text={check.text} />
      </StepBlock>
    {/if}

    <LinkSwitch
      step="wv"
      mode={status.mode}
      {onReady}
      {busy}
      {working}
      canAgain={canRunAgain(status.mode, phase)}
      hints={[dailyLines[0] ?? '', ON_HINT]}
      testid="wv"
      on:pick={(e) => setMode(e.detail)}
      on:again={runAgain}
    />

    <StepTech lines={tech} testid="wv-tech" />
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
