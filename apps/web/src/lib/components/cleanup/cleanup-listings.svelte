<script lang="ts">
  /**
   * @license BSD-3-Clause
   * Copyright (c) 2026, ッツ Reader Authors
   * All rights reserved.
   */

  /**
   * Bookmeter links, as a step panel: what it is doing, its totals, its lists (links to change,
   * saved links to a comic or an adaptation, books that could not be searched, saved listings the
   * searches did not show, and the user's check with Right / Wrong), whether it can be trusted,
   * its switch (On only after the check passed, and it asks first) and "Look again from the start".
   */
  import { onDestroy, onMount } from 'svelte';
  import type { CleanupApi } from '$lib/cleanup/cleanup-api';
  import {
    LISTINGS_PHASES,
    LISTING_LISTS,
    listingsBar,
    listingsLines,
    listingsSpotLine,
    bookmeterWaitLine,
    type ListingItem,
    type ListingState,
    type ListingsMode,
    type ListingsStatus
  } from '$lib/cleanup/listings-text';
  import { n } from '$lib/cleanup/cleanup-text';
  import { formatWhen } from '$lib/notes/notes-format';
  import { dailyIdsLines, LABELED_BOOKS, WAITS_FOR_STORES } from '$lib/cleanup/daily-ids-text';
  import { STEP } from '$lib/cleanup/run-steps';
  import { confirmStartOver } from '$lib/cleanup/start-over';
  import { confirmDestructive } from '$lib/confirm/confirm';
  import { listingsOnCopy } from '$lib/confirm/confirm-copy';
  import CleanupListingItem from './cleanup-listing-item.svelte';
  import StepBlock from './step/step-block.svelte';
  import StepCheck from './step/step-check.svelte';
  import StepDailyList from './step/step-daily-list.svelte';
  import StepList from './step/step-list.svelte';
  import StepStats from './step/step-stats.svelte';
  import StepSwitch from './step/step-switch.svelte';
  import StepTool from './step/step-tool.svelte';

  export let api: CleanupApi;

  const asMode = (v: string) => v as ListingsMode;
  const POLL_MS = 5000;
  const PAGE = 20;

  let status: ListingsStatus | null = null;
  let error = '';
  /** A list that could not be read says so itself: `error` is cleared by the next status. */
  let listError = '';
  let busy = false;
  let timer: ReturnType<typeof setTimeout> | undefined;
  let destroyed = false;
  let spot: ListingItem[] | null = null;
  let lists: Partial<
    Record<ListingState, { total: number; items: ListingItem[]; offset: number }>
  > = {};

  $: bar = listingsBar(status);
  $: lines = listingsLines(status);
  // The lists with their counts and loaded pages (no {@const}: prettier-plugin-svelte 4).
  /** "From the daily run": the same lists, read from the rows the daily runs' own look keeps. */
  const DAILY_PARTS = LISTING_LISTS.map((l) => ({ id: l.state as string, label: l.label }));
  const loadDaily = (part: string, offset: number, limit: number) =>
    api.bookmeterLinksList(part as ListingState, offset, limit, true);
  const dailyKey = (m: ListingItem) => m.uuid;

  $: shown = LISTING_LISTS.map((l) => ({
    ...l,
    count: status?.books[l.state] ?? 0,
    cur: lists[l.state] ?? null
  }));
  /** The marks are final once the changes are being written or were written: the server takes no more. */
  $: spotClosed = !!status && ['write', 'done'].includes(status.progress.phase);
  $: canLookAgain =
    !!status && status.mode !== 'off' && ['spot', 'done'].includes(status.progress.phase);
  $: toWrite = status ? (status.proposals.proposed ?? 0) + (status.proposals.queued ?? 0) : 0;
  $: waitsStores = !!status && !status.stage4Done && status.mode !== 'off';
  $: siteWaits = !!status && !!status.siteWait && status.progress.phase === 'search';
  $: siteWaitLine = status?.siteWait ? bookmeterWaitLine(status.siteWait) : '';
  $: dailyLines = status ? dailyIdsLines(status.mode, status.rules, status.daily) : [];
  $: check = checkOf(status);
  $: labeled = status?.progress.labeled ?? null;
  // The lines the blocks above do not already say.
  $: restLines = lines.filter(
    (l) => l !== WAITS_FOR_STORES && !l.startsWith(LABELED_BOOKS) && l !== siteWaitLine
  );

  /** The user's check in one sentence, and whether it lets On be chosen. */
  function checkOf(s: ListingsStatus | null): { ok: boolean; text: string } | null {
    if (!s) return null;
    const c = s.spot;
    if (c.size === 0) {
      if (s.emptyLook)
        return {
          ok: true,
          text: 'The last look left nothing to write, so there is nothing to check.'
        };
      // A look that listed nothing to write, but found changes waiting behind another change.
      return listingsSpotLine(s)
        ? {
            ok: false,
            text: 'On needs a look that lists the links that wait: use “Look again from the start” once what they wait for is written, then mark your check.'
          }
        : null;
    }
    if (c.wrong > 0)
      return {
        ok: false,
        text: `Your check: ${n(c.wrong)} of ${n(c.size)} marked wrong. On stays closed until none is wrong.`
      };
    if (c.open > 0)
      return {
        ok: false,
        text: `Your check: ${n(c.size - c.open)} of ${n(c.size)} marked so far. On opens when every one is marked and none is wrong.`
      };
    return { ok: true, text: `Your check: ${n(c.right)} of ${n(c.size)} marked right.` };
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
    if (
      mode === 'on' &&
      !(await confirmDestructive(
        listingsOnCopy((status.proposals.proposed ?? 0) + (status.proposals.queued ?? 0))
      ))
    )
      return;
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

  async function lookAgain() {
    if (busy) return;
    error = '';
    busy = true;
    try {
      if (!(await confirmStartOver(api, 'bookmeter-links', 'Look again from the start'))) return;
      status = await api.bookmeterLinksAgain();
      spot = null;
      lists = {};
    } catch (err) {
      error = (err as Error).message;
    } finally {
      busy = false;
    }
  }

  async function loadSpot() {
    listError = '';
    try {
      spot = (await api.bookmeterLinksSpot()).items;
    } catch (err) {
      error = listError = (err as Error).message;
    }
  }

  function spotOpened() {
    if (!spot) void loadSpot();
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

  async function load(state: ListingState, offset = 0) {
    listError = '';
    try {
      const r = await api.bookmeterLinksList(state, offset, PAGE);
      lists = { ...lists, [state]: { ...r, offset } };
    } catch (err) {
      error = listError = (err as Error).message;
    }
  }

  function listOpened(state: ListingState) {
    if (!lists[state]) void load(state);
  }
</script>

<div class="flex flex-col gap-4" data-testid="listings-card">
  {#if error}<p class="c-notice text-sm" role="alert">{error}</p>{/if}
  {#if status}
    {#if status.mode !== 'off' || (status.progress.write.waiting && status.progress.phase === 'write')}
      <StepBlock title="Where it stands">
        {#if bar}
          <div class="flex flex-col gap-1" data-testid="listings-progress">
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
          <p class="font-bold" data-testid="listings-phase">
            {status.progress.phase === 'spot'
              ? status.spot.size > 0
                ? `Your check of ${n(status.spot.size)} ${status.spot.size === 1 ? 'book' : 'books'} waits for you`
                : 'Your check waits for you'
              : LISTINGS_PHASES[status.progress.phase]}
          </p>
        {/if}
        {#if status.progress.phase === 'done' && status.progress.finishedAt}<p
            class="text-sm text-c-muted"
            data-testid="listings-finished"
          >
            This look over every book finished {formatWhen(status.progress.finishedAt)}.
          </p>{/if}
        {#if waitsStores}
          <p class="text-sm text-c-muted">Waits for “{STEP.s4.n}” to finish.</p>
        {/if}
        {#if siteWaits}
          <p class="text-sm text-c-muted">{siteWaitLine}</p>
        {/if}
        {#if status.progress.write.waiting && status.progress.phase === 'write'}
          <p class="text-sm text-c-muted">{status.progress.write.waiting}</p>
        {/if}
      </StepBlock>
    {/if}

    <StepBlock title="All your books so far">
      <StepStats
        items={[
          { n: n(status.proposals.applied ?? 0), label: 'links changed' },
          { n: n(toWrite), label: 'links to change' },
          { n: n(status.books.keep ?? 0), label: 'already the right listing' }
        ]}
      />
    </StepBlock>

    <StepBlock title="Its lists">
      {#each shown as l (l.state)}
        <StepList
          name={l.label}
          count={l.count}
          sub={l.note}
          testid="listings-list-{l.state}"
          on:open={() => listOpened(l.state)}
        >
          {#if l.cur}
            <div class="flex flex-col">
              {#each l.cur.items as m (m.uuid)}
                <div class="c-row border-b border-c-line py-2"><CleanupListingItem {m} /></div>
              {:else}
                <p class="text-sm text-c-muted">Nothing here.</p>
              {/each}
            </div>
            {#if l.cur.total > PAGE}
              <div class="flex items-center gap-2 text-sm">
                <button
                  class="c-btn c-btn-ghost c-btn-sm"
                  disabled={l.cur.offset === 0}
                  on:click={() => load(l.state, Math.max(0, (l.cur?.offset ?? 0) - PAGE))}
                  >Previous</button
                >
                <span
                  >{n(l.cur.offset + 1)}-{n(Math.min(l.cur.total, l.cur.offset + PAGE))} of {n(
                    l.cur.total
                  )}</span
                >
                <button
                  class="c-btn c-btn-ghost c-btn-sm"
                  disabled={l.cur.offset + PAGE >= l.cur.total}
                  on:click={() => load(l.state, (l.cur?.offset ?? 0) + PAGE)}>Next</button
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
      {/each}

      {#if status.daily}
        <StepDailyList
          parts={DAILY_PARTS}
          load={loadDaily}
          keyOf={dailyKey}
          testid="listings-list-daily"
          let:item
        >
          <div class="c-row border-b border-c-line py-2"><CleanupListingItem m={item} /></div>
        </StepDailyList>
      {/if}
      {#if status.spot.size > 0}
        <StepList
          name="Your check of {n(status.spot.size)} {status.spot.size === 1 ? 'book' : 'books'}"
          count={status.spot.size}
          sub="Open both listings and mark each book Right or Wrong. On opens when every one is marked and none is wrong."
          testid="listings-spot"
          on:open={spotOpened}
        >
          {#if spot}
            <div class="flex flex-col">
              {#each spot as m, i (m.uuid)}
                <div
                  class="c-row flex flex-col gap-1 border-b border-c-line py-2"
                  data-testid="listings-spot-item"
                >
                  <span class="text-xs text-c-muted">{i + 1}</span>
                  <CleanupListingItem {m} />
                  {#if spotClosed}<span class="text-sm text-c-muted" data-testid="listings-marked"
                      >{m.verdict === 'right'
                        ? 'You marked it right.'
                        : m.verdict === 'wrong'
                          ? 'You marked it wrong.'
                          : 'Not marked.'}</span
                    >{:else}<div class="flex flex-wrap gap-2">
                      <button
                        class="c-btn c-btn-secondary c-btn-sm"
                        aria-pressed={m.verdict === 'right'}
                        on:click={() => mark(m, 'right')}
                        data-testid="listings-right">Right</button
                      >
                      <button
                        class="c-btn c-btn-secondary c-btn-sm"
                        aria-pressed={m.verdict === 'wrong'}
                        on:click={() => mark(m, 'wrong')}
                        data-testid="listings-wrong">Wrong</button
                      >
                    </div>{/if}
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

    <StepBlock title="Its switch">
      <StepSwitch
        label="Bookmeter links"
        value={status.mode}
        {busy}
        testid="listings-mode"
        options={[
          { value: 'off', label: 'Off', what: 'Nothing is looked at.' },
          {
            value: 'analyse',
            label: 'Preview',
            what: 'Reads the authors’ listings and proposes the better listing. Writes nothing.'
          },
          {
            value: 'on',
            label: 'On',
            what: 'Writes the changed links. Only the 読書メーター id changes.',
            disabled: !status.spotPassed && !status.emptyLook,
            why: 'On can be chosen once your check of its sample has passed (every book marked, none wrong), or when there is nothing to write.'
          }
        ]}
        on:pick={(e) => setMode(asMode(e.detail))}
      />
      {#if dailyLines.length}
        <p class="text-sm text-c-muted" data-testid="listings-daily">{dailyLines[0]}</p>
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
            data-testid="listings-again">Look again from the start</button
          >
        </StepTool>
      </StepBlock>
    {/if}

    {#if restLines.length + Math.max(0, dailyLines.length - 1) > 0}
      <details class="text-sm">
        <summary class="cursor-pointer"
          >Every number of this step ({n(
            restLines.length + Math.max(0, dailyLines.length - 1)
          )})</summary
        >
        {#each restLines as line}<p class="mt-1" data-testid="listings-line">{line}</p>{/each}
        {#each dailyLines.slice(1) as line}
          <p class="mt-1" data-testid="listings-daily">{line}</p>
        {/each}
      </details>
    {/if}
  {:else if !error}
    <p class="text-sm text-c-muted">Loading…</p>
  {/if}
</div>
