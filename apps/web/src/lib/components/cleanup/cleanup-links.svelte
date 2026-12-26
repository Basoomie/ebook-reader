<script lang="ts">
  /**
   * @license BSD-3-Clause
   * Copyright (c) 2026, ッツ Reader Authors
   * All rights reserved.
   */

  /**
   * More direct links, as a step panel: what it is doing, its totals, its lists (the new links by
   * site, the saved links a series' list disagrees with, the user's check with Right / Wrong),
   * whether it can be trusted, its switch (On only after the check passed, and it asks first)
   * and "Look again from the start".
   */
  import { dailyIdsLines, LABELED_BOOKS, WAITS_FOR_STORES } from '$lib/cleanup/daily-ids-text';
  import { onDestroy, onMount } from 'svelte';
  import type { CleanupApi } from '$lib/cleanup/cleanup-api';
  import {
    HOW_LABELS,
    LINKS_PHASES,
    SITE_LABELS,
    linksBar,
    linksLines,
    linksSpotLine,
    picksOf,
    type LinkItem,
    type LinkSite,
    type LinkState,
    type LinksMode,
    type LinksStatus
  } from '$lib/cleanup/links-text';
  import { n } from '$lib/cleanup/cleanup-text';
  import { formatWhen } from '$lib/notes/notes-format';
  import { STEP } from '$lib/cleanup/run-steps';
  import { confirmStartOver } from '$lib/cleanup/start-over';
  import { confirmDestructive } from '$lib/confirm/confirm';
  import { linksOnCopy } from '$lib/confirm/confirm-copy';
  import CleanupLinkItem from './cleanup-link-item.svelte';
  import StepBlock from './step/step-block.svelte';
  import StepCheck from './step/step-check.svelte';
  import StepList from './step/step-list.svelte';
  import StepStats from './step/step-stats.svelte';
  import StepSwitch from './step/step-switch.svelte';
  import StepTool from './step/step-tool.svelte';

  export let api: CleanupApi;

  const asMode = (v: string) => v as LinksMode;
  const POLL_MS = 5000;
  const PAGE = 20;
  const SITES: LinkSite[] = ['amazon', 'ranobedb', 'bookwalker'];

  let status: LinksStatus | null = null;
  let error = '';
  /** A list that could not be read says so itself: `error` is cleared by the next status. */
  let listError = '';
  let busy = false;
  let timer: ReturnType<typeof setTimeout> | undefined;
  let destroyed = false;
  let spot: LinkItem[] | null = null;
  let list: { total: number; items: LinkItem[]; offset: number } | null = null;
  let site: LinkSite | null = null;
  let saved: { total: number; items: LinkItem[]; offset: number } | null = null;

  $: bar = linksBar(status);
  $: lines = linksLines(status);
  $: found = status ? picksOf(status, 'ok') : null;
  /** The marks are final once the changes are being written or were written: the server takes no more. */
  $: spotClosed = !!status && ['write', 'done'].includes(status.progress.phase);
  $: canLookAgain =
    !!status && status.mode !== 'off' && ['spot', 'done'].includes(status.progress.phase);
  $: toWrite = status ? (status.proposals.proposed ?? 0) + (status.proposals.queued ?? 0) : 0;
  $: setAside = status
    ? status.progress.series.differ + status.progress.settle.clash + status.progress.record.taken
    : 0;
  $: waitsStores = !!status && !status.stage4Done && status.mode !== 'off';
  $: dailyLines = status ? dailyIdsLines(status.mode, status.rules, status.daily) : [];
  $: check = checkOf(status);
  $: labeled = status?.progress.labeled ?? null;
  // The lines the blocks above do not already say.
  $: restLines = lines.filter((l) => l !== WAITS_FOR_STORES && !l.startsWith(LABELED_BOOKS));

  /** The user's check in one sentence, and whether it lets On be chosen. */
  function checkOf(s: LinksStatus | null): { ok: boolean; text: string } | null {
    if (!s) return null;
    const c = s.spot;
    if (c.size === 0) {
      if (s.emptyLook)
        return { ok: true, text: 'The last look listed no link, so there is nothing to check.' };
      // A look that listed nothing to write, but found links waiting behind another change.
      return linksSpotLine(s)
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
    if (
      mode === 'on' &&
      !(await confirmDestructive(
        linksOnCopy((status.proposals.proposed ?? 0) + (status.proposals.queued ?? 0))
      ))
    )
      return;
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

  async function lookAgain() {
    if (busy) return;
    error = '';
    busy = true;
    try {
      if (!(await confirmStartOver(api, 'links', 'Look again from the start'))) return;
      status = await api.linksAgain();
      spot = null;
      list = null;
      saved = null;
    } catch (err) {
      error = (err as Error).message;
    } finally {
      busy = false;
    }
  }

  async function loadSpot() {
    listError = '';
    try {
      spot = (await api.linksSpot()).items;
    } catch (err) {
      error = listError = (err as Error).message;
    }
  }

  function spotOpened() {
    if (!spot) void loadSpot();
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

  async function load(state: LinkState, offset = 0) {
    listError = '';
    try {
      const r = await api.linksList(state, state === 'ok' ? site : null, offset, PAGE);
      if (state === 'ok') list = { ...r, offset };
      else saved = { ...r, offset };
    } catch (err) {
      error = listError = (err as Error).message;
    }
  }

  function listOpened() {
    if (!list) void load('ok');
  }

  function savedOpened() {
    if (!saved) void load('saved');
  }

  function pickSite(s: LinkSite | null) {
    site = s;
    void load('ok', 0);
  }
</script>

<div class="flex flex-col gap-4" data-testid="links-card">
  {#if error}<p class="c-notice text-sm" role="alert">{error}</p>{/if}
  {#if status}
    {#if status.mode !== 'off' || (status.progress.write.waiting && status.progress.phase === 'write')}
      <StepBlock title="Where it stands">
        {#if bar}
          <div class="flex flex-col gap-1" data-testid="links-progress">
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
          <p class="font-bold" data-testid="links-phase">
            {status.progress.phase === 'spot'
              ? status.spot.size > 0
                ? `Your check of ${n(status.spot.size)} ${status.spot.size === 1 ? 'link' : 'links'} waits for you`
                : 'Your check waits for you'
              : LINKS_PHASES[status.progress.phase]}
          </p>
        {/if}
        {#if status.progress.phase === 'done' && status.progress.finishedAt}<p
            class="text-sm text-c-muted"
            data-testid="links-finished"
          >
            This look over every book finished {formatWhen(status.progress.finishedAt)}.
          </p>{/if}
        {#if waitsStores}
          <p class="text-sm text-c-muted">Waits for “{STEP.s4.n}” to finish.</p>
        {/if}
        {#if status.progress.write.waiting && status.progress.phase === 'write'}
          <p class="text-sm text-c-muted">{status.progress.write.waiting}</p>
        {/if}
      </StepBlock>
    {/if}

    <StepBlock title="All your books so far">
      <StepStats
        items={[
          { n: n(status.proposals.applied ?? 0), label: 'books given links' },
          { n: n(toWrite), label: 'books to write' },
          { n: n(status.progress.propose.held), label: 'wait for another change' },
          { n: n(setAside), label: 'set aside, no link' }
        ]}
      />
    </StepBlock>

    <StepBlock title="Its lists">
      <StepList name="New links" count={found?.all ?? 0} testid="links-list" on:open={listOpened}>
        <div class="flex flex-wrap gap-2" role="group" aria-label="Site">
          <button
            class="c-chip c-chip-sm"
            aria-pressed={site === null}
            on:click={() => pickSite(null)}>All</button
          >
          {#each SITES as s (s)}
            <button class="c-chip c-chip-sm" aria-pressed={site === s} on:click={() => pickSite(s)}
              >{SITE_LABELS[s]} ({n(found?.[s] ?? 0)})</button
            >
          {/each}
        </div>
        {#if list}
          <div class="flex flex-col">
            {#each list.items as m (m.uuid + m.site)}
              <div class="c-row border-b border-c-line py-2"><CleanupLinkItem {m} /></div>
            {:else}
              <p class="text-sm text-c-muted">Nothing here.</p>
            {/each}
          </div>
          {#if list.total > PAGE}
            <div class="flex items-center gap-2 text-sm">
              <button
                class="c-btn c-btn-ghost c-btn-sm"
                disabled={list.offset === 0}
                on:click={() => load('ok', Math.max(0, (list?.offset ?? 0) - PAGE))}
                >Previous</button
              >
              <span
                >{n(list.offset + 1)}-{n(Math.min(list.total, list.offset + PAGE))} of {n(
                  list.total
                )}</span
              >
              <button
                class="c-btn c-btn-ghost c-btn-sm"
                disabled={list.offset + PAGE >= list.total}
                on:click={() => load('ok', (list?.offset ?? 0) + PAGE)}>Next</button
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

      <StepList
        name="Saved links that differ from their series’ list, never changed"
        count={status.progress.series.saved}
        sub="Nothing here is changed. Open both pages; to fix one, edit the book's details."
        testid="links-saved"
        on:open={savedOpened}
      >
        {#if saved}
          <div class="flex flex-col">
            {#each saved.items as m (m.uuid + m.site)}
              <div class="c-row border-b border-c-line py-2"><CleanupLinkItem {m} /></div>
            {/each}
          </div>
          {#if saved.total > PAGE}
            <div class="flex items-center gap-2 text-sm">
              <button
                class="c-btn c-btn-ghost c-btn-sm"
                disabled={saved.offset === 0}
                on:click={() => load('saved', Math.max(0, (saved?.offset ?? 0) - PAGE))}
                >Previous</button
              >
              <span
                >{n(saved.offset + 1)}-{n(Math.min(saved.total, saved.offset + PAGE))} of {n(
                  saved.total
                )}</span
              >
              <button
                class="c-btn c-btn-ghost c-btn-sm"
                disabled={saved.offset + PAGE >= saved.total}
                on:click={() => load('saved', (saved?.offset ?? 0) + PAGE)}>Next</button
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

      {#if status.spot.size > 0}
        <StepList
          name="Your check of {n(status.spot.size)} {status.spot.size === 1 ? 'link' : 'links'}"
          count={status.spot.size}
          sub="Open each link and mark it Right or Wrong. On opens when every one is marked and none is wrong."
          testid="links-spot"
          on:open={spotOpened}
        >
          {#if spot}
            <div class="flex flex-col">
              {#each spot as m, i (m.uuid + m.site)}
                <div
                  class="c-row flex flex-col gap-1 border-b border-c-line py-2"
                  data-testid="links-spot-item"
                >
                  <span class="text-xs text-c-muted"
                    >{i + 1} · {SITE_LABELS[m.site]} · from {HOW_LABELS[m.how]}</span
                  >
                  <CleanupLinkItem {m} />
                  {#if spotClosed}<span class="text-sm text-c-muted" data-testid="links-marked"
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
                        data-testid="links-right">Right</button
                      >
                      <button
                        class="c-btn c-btn-secondary c-btn-sm"
                        aria-pressed={m.verdict === 'wrong'}
                        on:click={() => mark(m, 'wrong')}
                        data-testid="links-wrong">Wrong</button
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

    <StepBlock title="Its switch">
      <StepSwitch
        label="More direct links"
        value={status.mode}
        {busy}
        testid="links-mode"
        options={[
          { value: 'off', label: 'Off', what: 'Nothing is looked at.' },
          {
            value: 'analyse',
            label: 'Preview',
            what: 'Proposes the links. Nothing is fetched and nothing is written.'
          },
          {
            value: 'on',
            label: 'On',
            what: 'Writes the links. An id Calibre already has is never replaced.',
            disabled: !status.spotPassed && !status.emptyLook,
            why: 'On can be chosen once your check of its sample has passed (every link marked, none wrong), or when there is nothing to write.'
          }
        ]}
        on:pick={(e) => setMode(asMode(e.detail))}
      />
      {#if dailyLines.length}
        <p class="text-sm text-c-muted" data-testid="links-daily">{dailyLines[0]}</p>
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
            data-testid="links-again">Look again from the start</button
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
        {#each restLines as line}<p class="mt-1" data-testid="links-line">{line}</p>{/each}
        {#each dailyLines.slice(1) as line}
          <p class="mt-1" data-testid="links-daily">{line}</p>
        {/each}
      </details>
    {/if}
  {:else if !error}
    <p class="text-sm text-c-muted">Loading…</p>
  {/if}
</div>
