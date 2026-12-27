<script lang="ts">
  /**
   * @license BSD-3-Clause
   * Copyright (c) 2026, ッツ Reader Authors
   * All rights reserved.
   */

  /**
   * "Ids on several books" as the prototype's `stepPage` draws a step: where it stands while it
   * works over every book, its totals, the question "Two editions sharing an id" under "Waiting on
   * you", its lists (the ids taken off as change rows with covers, the ids no record settles, the
   * daily runs' own rows, the user's check with Right / Wrong), whether it can be trusted, its
   * switch (On only after the check passed; every choice asks first), "Run it again" and every
   * number of the step.
   */
  import { newestOnly } from '$lib/cleanup/list-find';
  import { onDestroy, onMount } from 'svelte';
  import type { CleanupApi } from '$lib/cleanup/cleanup-api';
  import { n } from '$lib/cleanup/cleanup-text';
  import { dailyIdsLines, WAITS_FOR_STORES } from '$lib/cleanup/daily-ids-text';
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
    EDITIONS_TITLE,
    EDITIONS_UNTIL,
    SID_FACTS,
    SID_LISTS,
    SID_PHASES,
    sidBar,
    sidChanges,
    sidLines,
    sidSpotLine,
    sidSpotRow,
    type SidGroup,
    type SidMode,
    type SidOutcome,
    type SidSpotItem,
    type SidStatus
  } from '$lib/cleanup/shared-ids-text';
  import { confirmDestructive } from '$lib/confirm/confirm';
  import { sharedIdsOnCopy } from '$lib/confirm/confirm-copy';
  import LinkChange from './cleanup-link-change.svelte';
  import LinkMarks from './cleanup-link-marks.svelte';
  import LinkSwitch from './cleanup-link-switch.svelte';
  import Editions from './cleanup-shared-id-editions.svelte';
  import GroupItem from './cleanup-shared-id-group.svelte';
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
  const NAME = STEP.sid.n;
  const DAILY_CHIPS = [SID_LISTS.map((l) => ({ id: l.o as string, label: l.chip }))];
  const asOutcome = (v: string) => v as SidOutcome;

  let status: SidStatus | null = null;
  let error = '';
  let busy = false;
  let timer: ReturnType<typeof setTimeout> | undefined;
  let destroyed = false;
  let spot: SidSpotItem[] | null = null;
  let spotError = '';
  let pages: Record<string, ListPage<SidGroup>> = {};
  let daily: ListPage<SidGroup> = emptyPage();
  let dailyPart = [SID_LISTS[0].o as string];
  let dailyCount: number | null = null;
  let dailyOld = false;
  let dailyAsked = false;

  $: phase = status?.progress.phase ?? 'done';
  $: bar = sidBar(status);
  /** The step waits for the stores' step: said at the top, so not again among the numbers. */
  $: waitsForStores = !!status && !status.stage4Done && status.mode !== 'off';
  $: working =
    !!status && !waitsForStores && isWorking(status.mode, phase, status.progress.write.waiting);
  $: o = status?.progress.outcomes ?? {};
  $: counts = {
    settled:
      (o['settled:evidence'] ?? 0) + (o['settled:record'] ?? 0) + (o['settled:elsewhere'] ?? 0),
    review: o.review ?? 0
  } as Record<string, number>;
  $: onReady = !!status && (status.spotPassed || !!status.emptyLook);
  $: check = status ? yourCheck(status.spot, onReady, sidSpotLine(status)) : null;
  $: dailyLines = status ? dailyIdsLines(status.mode, status.rules, status.daily) : [];
  $: tech = status
    ? [
        ...SID_FACTS,
        ...sidLines(status).filter((l) => l !== WAITS_FOR_STORES),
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
      status = await api.sharedIds();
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

  async function setMode(mode: SidMode) {
    if (!status || status.mode === mode || busy) return;
    const ok =
      mode === 'on'
        ? await confirmDestructive(
            sharedIdsOnCopy((status.proposals.proposed ?? 0) + (status.proposals.queued ?? 0))
          )
        : await askSwitch('sid', mode);
    if (!ok) return;
    error = '';
    busy = true;
    try {
      status = await api.setSharedIdsMode(mode);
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
      if (!(await confirmRunAgain(api, 'shared-ids'))) return;
      status = await api.sharedIdsAgain();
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
      spot = (await api.sharedIdsSpot()).items;
    } catch (err) {
      spotError = (err as Error).message;
    }
  }

  async function mark(m: SidSpotItem, verdict: 'right' | 'wrong') {
    const next = m.verdict === verdict ? null : verdict;
    error = '';
    try {
      const r = await api.setSharedIdsVerdict(m.uuid, m.key, next);
      // A new list (the app compiles Svelte immutable: never change an item in place).
      spot = (spot ?? []).map((x) =>
        x.uuid === m.uuid && x.key === m.key ? { ...x, verdict: next } : x
      );
      if (status) status = { ...status, spot: r.counts, spotPassed: r.passed };
    } catch (err) {
      error = (err as Error).message;
    }
  }

  async function load(id: string, offset = 0) {
    const fresh = newest(id);
    try {
      const r = await api.finding(finding).sharedIdsList(asOutcome(id), offset, PAGE);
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
        SID_LISTS.map((l) => l.o),
        (part) => api.sharedIdsList(asOutcome(part), 0, 1, true)
      );
      dailyOld = dailyCount === null;
    } catch {
      dailyCount = null;
    }
  }

  async function loadDaily(part = dailyPart[0], offset = 0) {
    const fresh = newest('daily');
    try {
      const r = await api.finding(finding).sharedIdsList(asOutcome(part), offset, PAGE, true);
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

<div data-testid="sid-card">
  {#if error}<p class="c-notice" role="alert">{error}</p>{/if}
  {#if status}
    {#if waitsForStores}
      <StepNote kind="held" text="Waits for “{STEP.s4.n}” to finish." />
    {/if}

    {#if working}
      <StepWork
        bars={bar ? [bar] : []}
        text={[bar ? '' : SID_PHASES[phase], phase === 'write' ? status.progress.write.waiting : '']
          .filter(Boolean)
          .join(' · ')}
        testid="sid-progress"
      />
    {/if}

    <StepBlock title="All your books so far">
      <StepStats
        items={[
          { n: n(counts.settled), label: 'ids taken off' },
          { n: n(o.same ?? 0), label: 'shared by editions of one book, left alone' },
          { n: n(counts.review), label: 'nobody can settle, only listed' }
        ]}
      />
    </StepBlock>

    {#if (status.choices?.count.sets ?? 0) > 0}
      <StepBlock title="Waiting on you">
        <StepList
          name={EDITIONS_TITLE}
          count={status.choices?.count.sets ?? 0}
          need={EDITIONS_UNTIL}
          sub="{n(
            status.choices?.count.sets ?? 0
          )} to decide · {EDITIONS_UNTIL} · from the step “{NAME}”"
          testid="sid-editions"
        >
          <Editions {api} {status} onStatus={(s) => (status = s)} />
        </StepList>
      </StepBlock>
    {/if}

    <StepBlock title="Its lists">
      {#each SID_LISTS as l (l.o)}
        <StepList
          name={l.label}
          count={counts[l.o]}
          step={NAME}
          testid="sid-list-{l.o}"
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
            {#each pages[l.o]?.items ?? [] as g (g.key + g.value)}
              {#if l.o === 'settled'}
                {#each sidChanges(g, library) as row}
                  <LinkChange {row} testid="sid-group" />
                {/each}
              {:else}
                <GroupItem {g} {library} />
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
          testid="sid-list-daily"
          on:open={() => void openDaily()}
        >
          {#if dailyOld}
            <p class="c-notice" data-testid="sid-list-daily-unknown">{DAILY_OLD_SERVER}</p>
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
              {#each daily.items as g (g.key + g.value)}
                {#if g.outcome === 'settled'}
                  {#each sidChanges(g, library) as row}
                    <LinkChange {row} testid="sid-group" />
                  {/each}
                {:else}
                  <GroupItem {g} {library} />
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
          testid="sid-spot"
          on:open={() => !spot && void loadSpot()}
        >
          <StepListView
            total={spot ? spot.length : null}
            pageSize={Math.max(PAGE, spot?.length ?? 0)}
            error={spotError}
          >
            {#each spot ?? [] as m (m.uuid + m.key)}
              <LinkChange row={sidSpotRow(m, library)} decided testid="sid-spot-item">
                <LinkMarks
                  verdict={m.verdict}
                  closed={marksClosed(phase)}
                  testid="sid"
                  on:mark={(e) => mark(m, e.detail)}
                />
              </LinkChange>
            {/each}
          </StepListView>
        </StepList>
      {/if}
    </StepBlock>

    {#if check}
      <StepBlock title="Can it be trusted?" testid="sid-spot-line">
        <StepCheck ok={check.ok} text={check.text} />
      </StepBlock>
    {/if}

    <LinkSwitch
      step="sid"
      mode={status.mode}
      {onReady}
      {busy}
      {working}
      canAgain={canRunAgain(status.mode, phase)}
      hints={[dailyLines[0] ?? '', ON_HINT]}
      testid="sid"
      on:pick={(e) => setMode(e.detail)}
      on:again={runAgain}
    />

    <StepTech lines={tech} testid="sid-tech" />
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
