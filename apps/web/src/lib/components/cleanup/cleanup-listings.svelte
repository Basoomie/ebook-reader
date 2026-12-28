<script lang="ts">
  /**
   * @license BSD-3-Clause
   * Copyright (c) 2026, ッツ Reader Authors
   * All rights reserved.
   */

  /**
   * "Bookmeter links" as the prototype's `stepPage` draws a step: where it stands while it works
   * over every book, its totals, its lists (the links that change as change rows with covers, the
   * saved links only listed, the daily runs' own rows, the user's check with Right / Wrong, and
   * under "More lists" the books 読書メーター could not search), whether it can be trusted, its
   * switch (On only after the check passed; every choice asks first), "Run it again" and every
   * number of the step.
   */
  import { newestOnly } from '$lib/cleanup/list-find';
  import { onDestroy, onMount } from 'svelte';
  import type { CleanupApi } from '$lib/cleanup/cleanup-api';
  import { n } from '$lib/cleanup/cleanup-text';
  import { dailyIdsLines, LABELED_BOOKS, WAITS_FOR_STORES } from '$lib/cleanup/daily-ids-text';
  import {
    AGAIN_TITLE,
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
  import {
    LISTINGS_PHASES,
    LISTING_LISTS,
    bookmeterWaitLine,
    listingsBar,
    listingsLines,
    listingsSpotLine,
    type ListingItem,
    type ListingState,
    type ListingsMode,
    type ListingsStatus
  } from '$lib/cleanup/listings-text';
  import { STEP } from '$lib/cleanup/run-steps';
  import { confirmDestructive } from '$lib/confirm/confirm';
  import { listingsOnCopy } from '$lib/confirm/confirm-copy';
  import LinkMarks from './cleanup-link-marks.svelte';
  import LinkSwitch from './cleanup-link-switch.svelte';
  import CleanupListingItem from './cleanup-listing-item.svelte';
  import StepWork from './cleanup-step-work.svelte';
  import StepBlock from './step/step-block.svelte';
  import StepCheck from './step/step-check.svelte';
  import StepList from './step/step-list.svelte';
  import StepListView from './step/step-list-view.svelte';
  import StepMore from './step/step-more.svelte';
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
  const NAME = STEP.bl.n;
  const MAIN = LISTING_LISTS.filter((l) => !l.more);
  const MORE = LISTING_LISTS.filter((l) => l.more);
  const DAILY_CHIPS = [LISTING_LISTS.map((l) => ({ id: l.state as string, label: l.chip }))];
  const asState = (v: string) => v as ListingState;

  let status: ListingsStatus | null = null;
  let error = '';
  let busy = false;
  let timer: ReturnType<typeof setTimeout> | undefined;
  let destroyed = false;
  let spot: ListingItem[] | null = null;
  let spotError = '';
  let pages: Record<string, ListPage<ListingItem>> = {};
  let daily: ListPage<ListingItem> = emptyPage();
  let dailyPart = [LISTING_LISTS[0].state as string];
  let dailyCount: number | null = null;
  let dailyOld = false;
  let dailyAsked = false;

  $: phase = status?.progress.phase ?? 'done';
  $: bar = listingsBar(status);
  $: toWrite = status ? (status.proposals.proposed ?? 0) + (status.proposals.queued ?? 0) : 0;
  $: waitsForStores = !!status && !status.stage4Done && status.mode !== 'off';
  $: siteWaitLine =
    status?.siteWait && phase === 'search' ? bookmeterWaitLine(status.siteWait) : '';
  $: working =
    !!status && !waitsForStores && isWorking(status.mode, phase, status.progress.write.waiting);
  $: onReady = !!status && (status.spotPassed || !!status.emptyLook);
  $: check = checkOf(status);
  $: labeled = status?.progress.labeled ?? null;
  $: dailyLines = status ? dailyIdsLines(status.mode, status.rules, status.daily) : [];
  $: tech = status
    ? [
        // The lines the blocks above do not already say.
        ...listingsLines(status).filter(
          (l) => l !== WAITS_FOR_STORES && !l.startsWith(LABELED_BOOKS) && l !== siteWaitLine
        ),
        ...dailyLines.slice(1),
        finishedLine(phase, status.progress.finishedAt)
      ].filter(Boolean)
    : [];
  $: if (status?.daily && !dailyAsked) {
    dailyAsked = true;
    void countDaily();
  }

  /** The user's check in one sentence, and whether it lets On be chosen. */
  function checkOf(s: ListingsStatus | null): { ok: boolean; text: string } | null {
    if (!s) return null;
    const none = s.emptyLook
      ? 'The last look left nothing to write, so there is nothing to check.'
      : // A look that listed nothing to write, but found changes waiting behind another change.
        listingsSpotLine(s)
        ? `On needs a look that lists the links that wait: use “${AGAIN_TITLE}” once what they wait for is written, then mark your check.`
        : '';
    return yourCheck(s.spot, !!s.emptyLook || s.spotPassed, none);
  }

  async function refresh() {
    clearTimeout(timer);
    try {
      status = await api.bookmeterLinks();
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

  async function setMode(mode: ListingsMode) {
    if (!status || status.mode === mode || busy) return;
    const ok =
      mode === 'on'
        ? await confirmDestructive(
            listingsOnCopy((status.proposals.proposed ?? 0) + (status.proposals.queued ?? 0))
          )
        : await askSwitch('bl', mode);
    if (!ok) return;
    error = '';
    busy = true;
    try {
      status = await api.setBookmeterLinksMode(mode);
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
      if (!(await confirmRunAgain(api, 'bookmeter-links'))) return;
      status = await api.bookmeterLinksAgain();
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
      spot = (await api.bookmeterLinksSpot()).items;
    } catch (err) {
      spotError = (err as Error).message;
    }
  }

  async function mark(m: ListingItem, verdict: 'right' | 'wrong') {
    const next = m.verdict === verdict ? null : verdict;
    error = '';
    try {
      const r = await api.setBookmeterLinksVerdict(m.uuid, next);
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
      const r = await api.finding(finding).bookmeterLinksList(asState(id), offset, PAGE);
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
        LISTING_LISTS.map((l) => l.state),
        (part) => api.bookmeterLinksList(asState(part), 0, 1, true)
      );
      dailyOld = dailyCount === null;
    } catch {
      dailyCount = null;
    }
  }

  async function loadDaily(part = dailyPart[0], offset = 0) {
    const fresh = newest('daily');
    try {
      const r = await api.finding(finding).bookmeterLinksList(asState(part), offset, PAGE, true);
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

<div data-testid="listings-card">
  {#if error}<p class="c-notice" role="alert">{error}</p>{/if}
  {#if status}
    {#if waitsForStores}
      <StepNote kind="held" text="Waits for “{STEP.s4.n}” to finish." />
    {/if}

    {#if working}
      <StepWork
        bars={bar ? [bar] : []}
        text={[
          bar ? '' : LISTINGS_PHASES[phase],
          siteWaitLine,
          phase === 'write' ? status.progress.write.waiting : ''
        ]
          .filter(Boolean)
          .join(' · ')}
        testid="listings-progress"
      />
    {/if}

    <StepBlock title="All your books so far">
      <StepStats
        items={[
          { n: n(status.proposals.applied ?? 0), label: 'links changed' },
          ...(toWrite > 0 ? [{ n: n(toWrite), label: 'links to change' }] : []),
          { n: n(status.books.keep ?? 0), label: 'already the right listing' }
        ]}
      />
    </StepBlock>

    <StepBlock title="Its lists">
      {#each MAIN as l (l.state)}
        <StepList
          name={l.label}
          count={status.books[l.state] ?? 0}
          step={NAME}
          testid="listings-list-{l.state}"
          on:open={() => void load(l.state)}
        >
          <StepListView
            total={pages[l.state]?.total ?? null}
            offset={pages[l.state]?.offset ?? 0}
            pageSize={PAGE}
            error={pages[l.state]?.error ?? ''}
            search={(q) => {
              finding = q;
              return load(l.state);
            }}
            on:page={(e) => void load(l.state, e.detail)}
          >
            {#each pages[l.state]?.items ?? [] as m (m.uuid)}
              <CleanupListingItem {m} {library} />
            {/each}
          </StepListView>
        </StepList>
      {/each}
      {#if status.daily}
        <StepList
          name={DAILY_LIST}
          count={dailyCount}
          step={NAME}
          testid="listings-list-daily"
          on:open={() => void openDaily()}
        >
          {#if dailyOld}
            <p class="c-notice" data-testid="listings-list-daily-unknown">{DAILY_OLD_SERVER}</p>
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
              {#each daily.items as m (m.uuid)}
                <CleanupListingItem {m} {library} />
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
          testid="listings-spot"
          on:open={() => !spot && void loadSpot()}
        >
          <StepListView
            total={spot ? spot.length : null}
            pageSize={Math.max(PAGE, spot?.length ?? 0)}
            error={spotError}
          >
            {#each spot ?? [] as m (m.uuid)}
              <CleanupListingItem {m} {library} decided testid="listings-spot-item">
                <LinkMarks
                  verdict={m.verdict}
                  closed={marksClosed(phase)}
                  testid="listings"
                  on:mark={(e) => mark(m, e.detail)}
                />
              </CleanupListingItem>
            {/each}
          </StepListView>
        </StepList>
      {/if}
      <StepMore count={MORE.length}>
        {#each MORE as l (l.state)}
          <StepList
            name={l.label}
            count={status.books[l.state] ?? 0}
            step={NAME}
            testid="listings-list-{l.state}"
            on:open={() => void load(l.state)}
          >
            <StepListView
              total={pages[l.state]?.total ?? null}
              offset={pages[l.state]?.offset ?? 0}
              pageSize={PAGE}
              error={pages[l.state]?.error ?? ''}
              search={(q) => {
                finding = q;
                return load(l.state);
              }}
              on:page={(e) => void load(l.state, e.detail)}
            >
              {#each pages[l.state]?.items ?? [] as m (m.uuid)}
                <CleanupListingItem {m} {library} />
              {/each}
            </StepListView>
          </StepList>
        {/each}
      </StepMore>
    </StepBlock>

    {#if check || labeled}
      <StepBlock title="Can it be trusted?">
        {#if check}
          <div data-testid="listings-spot-line">
            <StepCheck ok={check.ok} text={check.text} />
          </div>
        {/if}
        {#if labeled}
          <StepCheck
            ok={labeled.flagged.length === 0}
            text="On the labeled books: {n(labeled.changes)} {labeled.changes === 1
              ? 'link changes'
              : 'links change'}, {labeled.flagged.length
              ? `${n(labeled.flagged.length)} flagged for a look`
              : 'none flagged'}."
          />
        {/if}
      </StepBlock>
    {/if}

    <LinkSwitch
      step="bl"
      mode={status.mode}
      {onReady}
      {busy}
      {working}
      canAgain={canRunAgain(status.mode, phase)}
      hints={[dailyLines[0] ?? '', ON_HINT]}
      testid="listings"
      on:pick={(e) => setMode(e.detail)}
      on:again={runAgain}
    />

    <StepTech lines={tech} testid="listings-tech" />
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
