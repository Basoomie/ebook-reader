<script lang="ts">
  /**
   * @license BSD-3-Clause
   * Copyright (c) 2026, ッツ Reader Authors
   * All rights reserved.
   */

  /**
   * "More direct links" as the prototype's `stepPage` draws a step: where it stands while it
   * works over every book, its totals, its lists (the new links as change rows with covers,
   * filtered by site; the saved links that differ from their series' list; the user's check with
   * Right / Wrong), whether it can be trusted, its switch (On only after the check passed; every
   * choice asks first), "Run it again" and every number of the step.
   */
  import { newestOnly } from '$lib/cleanup/list-find';
  import { onDestroy, onMount } from 'svelte';
  import type { CleanupApi } from '$lib/cleanup/cleanup-api';
  import { n } from '$lib/cleanup/cleanup-text';
  import { dailyIdsLines, LABELED_BOOKS, WAITS_FOR_STORES } from '$lib/cleanup/daily-ids-text';
  import {
    AGAIN_TITLE,
    ON_HINT,
    askSwitch,
    canRunAgain,
    checkListName,
    confirmRunAgain,
    emptyPage,
    finishedLine,
    isWorking,
    marksClosed,
    yourCheck,
    type ListPage
  } from '$lib/cleanup/link-steps';
  import {
    LINKS_PHASES,
    LINK_SITE_CHIPS,
    linksBar,
    linksLines,
    linksSpotLine,
    picksOf,
    type LinkItem,
    type LinkSite,
    type LinksMode,
    type LinksStatus
  } from '$lib/cleanup/links-text';
  import { STEP } from '$lib/cleanup/run-steps';
  import { confirmDestructive } from '$lib/confirm/confirm';
  import { linksOnCopy } from '$lib/confirm/confirm-copy';
  import CleanupLinkItem from './cleanup-link-item.svelte';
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
  const NAME = STEP.links.n;
  const siteOf = (id: string) => (id === 'all' ? null : (id as LinkSite));

  let status: LinksStatus | null = null;
  let error = '';
  let busy = false;
  let timer: ReturnType<typeof setTimeout> | undefined;
  let destroyed = false;
  let spot: LinkItem[] | null = null;
  let spotError = '';
  let list: ListPage<LinkItem> = emptyPage();
  let site = ['all'];
  let saved: ListPage<LinkItem> = emptyPage();

  $: phase = status?.progress.phase ?? 'done';
  $: bar = linksBar(status);
  $: found = status ? picksOf(status, 'ok') : null;
  $: toWrite = status ? (status.proposals.proposed ?? 0) + (status.proposals.queued ?? 0) : 0;
  $: setAside = status
    ? status.progress.series.differ + status.progress.settle.clash + status.progress.record.taken
    : 0;
  $: waitsForStores = !!status && !status.stage4Done && status.mode !== 'off';
  $: working =
    !!status && !waitsForStores && isWorking(status.mode, phase, status.progress.write.waiting);
  $: onReady = !!status && (status.spotPassed || !!status.emptyLook);
  $: check = checkOf(status);
  $: labeled = status?.progress.labeled ?? null;
  $: dailyLines = status ? dailyIdsLines(status.mode, status.rules, status.daily) : [];
  $: tech = status
    ? [
        // The lines the blocks above do not already say.
        ...linksLines(status).filter((l) => l !== WAITS_FOR_STORES && !l.startsWith(LABELED_BOOKS)),
        ...dailyLines.slice(1),
        finishedLine(phase, status.progress.finishedAt)
      ].filter(Boolean)
    : [];

  /** The user's check in one sentence, and whether it lets On be chosen. */
  function checkOf(s: LinksStatus | null): { ok: boolean; text: string } | null {
    if (!s) return null;
    const none = s.emptyLook
      ? 'The last look listed no link, so there is nothing to check.'
      : // A look that listed nothing to write, but found links waiting behind another change.
        linksSpotLine(s)
        ? `On needs a look that lists the links that wait: use “${AGAIN_TITLE}” once what they wait for is written, then mark your check.`
        : '';
    return yourCheck(s.spot, !!s.emptyLook || s.spotPassed, none);
  }

  async function refresh() {
    clearTimeout(timer);
    try {
      status = await api.links();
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

  async function setMode(mode: LinksMode) {
    if (!status || status.mode === mode || busy) return;
    const ok =
      mode === 'on'
        ? await confirmDestructive(
            linksOnCopy((status.proposals.proposed ?? 0) + (status.proposals.queued ?? 0))
          )
        : await askSwitch('links', mode);
    if (!ok) return;
    error = '';
    busy = true;
    try {
      status = await api.setLinksMode(mode);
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
      if (!(await confirmRunAgain(api, 'links'))) return;
      status = await api.linksAgain();
      spot = null;
      list = emptyPage();
      saved = emptyPage();
    } catch (err) {
      error = (err as Error).message;
    } finally {
      busy = false;
    }
  }

  async function loadSpot() {
    spotError = '';
    try {
      spot = (await api.linksSpot()).items;
    } catch (err) {
      spotError = (err as Error).message;
    }
  }

  async function mark(m: LinkItem, verdict: 'right' | 'wrong') {
    const next = m.verdict === verdict ? null : verdict;
    error = '';
    try {
      const r = await api.setLinksVerdict(m.uuid, m.site, next);
      // A new list (the app compiles Svelte immutable: never change an item in place).
      spot = (spot ?? []).map((x) =>
        x.uuid === m.uuid && x.site === m.site ? { ...x, verdict: next } : x
      );
      if (status) status = { ...status, spot: r.counts, spotPassed: r.passed };
    } catch (err) {
      error = (err as Error).message;
    }
  }

  async function loadNew(offset = 0) {
    const fresh = newest();
    try {
      const r = await api.finding(finding).linksList('ok', siteOf(site[0]), offset, PAGE);
      if (!fresh()) return;
      list = { total: r.total, items: r.items, offset, error: '' };
    } catch (err) {
      if (!fresh()) return;
      list = { ...list, error: (err as Error).message };
    }
  }

  async function loadSaved(offset = 0) {
    const fresh = newest('saved');
    try {
      const r = await api.finding(finding).linksList('saved', null, offset, PAGE);
      if (!fresh()) return;
      saved = { total: r.total, items: r.items, offset, error: '' };
    } catch (err) {
      if (!fresh()) return;
      saved = { ...saved, error: (err as Error).message };
    }
  }
</script>

<div data-testid="links-card">
  {#if error}<p class="c-notice" role="alert">{error}</p>{/if}
  {#if status}
    {#if waitsForStores}
      <StepNote kind="held" text="Waits for “{STEP.s4.n}” to finish." />
    {/if}

    {#if working}
      <StepWork
        bars={bar ? [bar] : []}
        text={[
          bar ? '' : LINKS_PHASES[phase],
          phase === 'write' ? status.progress.write.waiting : ''
        ]
          .filter(Boolean)
          .join(' · ')}
        testid="links-progress"
      />
    {/if}

    <StepBlock title="All your books so far">
      <StepStats
        items={[
          { n: n(status.proposals.applied ?? 0), label: 'links added' },
          ...(toWrite > 0 ? [{ n: n(toWrite), label: 'books to write' }] : []),
          { n: n(status.progress.propose.held), label: 'wait for another change' },
          { n: n(setAside), label: 'set aside, no link' }
        ]}
      />
    </StepBlock>

    <StepBlock title="Its lists">
      <StepList
        name="New links"
        count={found?.all ?? 0}
        step={NAME}
        testid="links-list"
        on:open={() => void loadNew()}
      >
        <StepListView
          chips={[LINK_SITE_CHIPS]}
          bind:picked={site}
          total={list.total}
          offset={list.offset}
          pageSize={PAGE}
          error={list.error}
          search={(q) => {
            finding = q;
            return loadNew();
          }}
          on:pick={() => {
            list = emptyPage();
            void loadNew();
          }}
          on:page={(e) => void loadNew(e.detail)}
        >
          {#each list.items as m (m.uuid + m.site)}
            <CleanupLinkItem {m} {library} />
          {/each}
        </StepListView>
      </StepList>
      <StepList
        name="Saved links that differ from their series’ list, never changed"
        count={status.progress.series.saved}
        step={NAME}
        testid="links-saved"
        on:open={() => void loadSaved()}
      >
        <StepListView
          total={saved.total}
          offset={saved.offset}
          pageSize={PAGE}
          error={saved.error}
          search={(q) => {
            finding = q;
            return loadSaved();
          }}
          on:page={(e) => void loadSaved(e.detail)}
        >
          {#each saved.items as m (m.uuid + m.site)}
            <CleanupLinkItem {m} {library} />
          {/each}
        </StepListView>
      </StepList>
      {#if status.spot.size > 0}
        <StepList
          name={checkListName(status.spot.size, 'link', 'links')}
          count={status.spot.size}
          step={NAME}
          testid="links-spot"
          on:open={() => !spot && void loadSpot()}
        >
          <StepListView
            total={spot ? spot.length : null}
            pageSize={Math.max(PAGE, spot?.length ?? 0)}
            error={spotError}
          >
            {#each spot ?? [] as m (m.uuid + m.site)}
              <CleanupLinkItem {m} {library} decided testid="links-spot-item">
                <LinkMarks
                  verdict={m.verdict}
                  closed={marksClosed(phase)}
                  testid="links"
                  on:mark={(e) => mark(m, e.detail)}
                />
              </CleanupLinkItem>
            {/each}
          </StepListView>
        </StepList>
      {/if}
    </StepBlock>

    {#if check || labeled}
      <StepBlock title="Can it be trusted?">
        {#if check}
          <div data-testid="links-spot-line"><StepCheck ok={check.ok} text={check.text} /></div>
        {/if}
        {#if labeled}
          <StepCheck
            ok={labeled.flagged.length === 0}
            text="On the labeled books: {n(labeled.links)} new {labeled.links === 1
              ? 'link'
              : 'links'}, {labeled.flagged.length
              ? `${n(labeled.flagged.length)} flagged for a look`
              : 'none flagged'}."
          />
        {/if}
      </StepBlock>
    {/if}

    <LinkSwitch
      step="links"
      mode={status.mode}
      {onReady}
      {busy}
      {working}
      canAgain={canRunAgain(status.mode, phase)}
      hints={[dailyLines[0] ?? '', ON_HINT]}
      testid="links"
      on:pick={(e) => setMode(e.detail)}
      on:again={runAgain}
    />

    <StepTech lines={tech} testid="links-tech" />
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
