<script lang="ts">
  /**
   * @license BSD-3-Clause
   * Copyright (c) 2026, ッツ Reader Authors
   * All rights reserved.
   */

  /**
   * "Replaced books keep their details" on /cleanup (the redesign of 2026-12-27), drawn as the
   * prototype's `stepPage`: the library books a new arrival replaced, and the values each new
   * copy takes over from the book it replaced. The write's progress while it works, the totals,
   * the list of values (paged), Off / Preview / On (each asks first) and every other number.
   */
  import { newestOnly } from '$lib/cleanup/list-find';
  import { onDestroy, onMount } from 'svelte';
  import type { CleanupApi } from '$lib/cleanup/cleanup-api';
  import {
    inheritBar,
    inheritChange,
    inheritLines,
    inheritStats,
    type InheritMode,
    type InheritStatus
  } from '$lib/cleanup/inherit-text';
  import { n } from '$lib/cleanup/cleanup-text';
  import { STEP, STEP_SWITCH } from '$lib/cleanup/run-steps';
  import { askSwitch } from '$lib/cleanup/step-ask';
  import { confirmDestructive } from '$lib/confirm/confirm';
  import { inheritOnCopy } from '$lib/confirm/confirm-copy';
  import StepWork from './cleanup-step-work.svelte';
  import StepBlock from './step/step-block.svelte';
  import StepChange from './step/step-change.svelte';
  import StepList from './step/step-list.svelte';
  import StepListView from './step/step-list-view.svelte';
  import StepStats from './step/step-stats.svelte';
  import StepSwitch from './step/step-switch.svelte';
  import StepTech from './step/step-tech.svelte';

  export let api: CleanupApi;

  const asMode = (v: string) => v as InheritMode;
  const POLL_MS = 5000;
  const PAGE = 20;
  /** What the open list's search box asks for ('' = the whole list). */
  let finding = '';
  /** Every value of the list, whatever is searched for. */
  let listed: number | null = null;
  const newest = newestOnly();
  const WORDS = STEP_SWITCH.inherit;
  /** What the step does that its switch does not say. */
  const FACTS = [
    'The values taken over: series, store ids, publisher, languages, illustrators, tags, published date and rating.',
    'While On, each daily run gives the books it replaced theirs before its later steps read them.'
  ];

  let status: InheritStatus | null = null;
  let error = '';
  let busy = false;
  let offset = 0;
  /** The page of the list the server last answered for. */
  let shownOffset = 0;
  let timer: ReturnType<typeof setTimeout> | undefined;
  let destroyed = false;

  $: bar = inheritBar(status);
  $: toWrite = status ? (status.counts.proposed ?? 0) + (status.counts.queued ?? 0) : 0;
  $: tech = [
    ...FACTS,
    ...(toWrite > 0 ? [`${n(toWrite)} values listed, not written.`] : []),
    ...inheritLines(status)
  ];
  // The server answers with up to 50 values from the offset asked: the page shows 20 of them.
  $: rows = (status?.items ?? []).slice(0, PAGE);

  async function refresh() {
    clearTimeout(timer);
    const at = offset;
    const fresh = newest();
    try {
      const got = await api.finding(finding).inherit(at);
      if (at === offset && fresh()) {
        status = got;
        shownOffset = at;
        if (!finding) listed = got.total;
      }
      error = '';
    } catch (err) {
      if (fresh()) error = (err as Error).message;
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

  async function setMode(mode: InheritMode) {
    if (!status || status.mode === mode || busy) return;
    const ok =
      mode === 'on'
        ? await confirmDestructive(inheritOnCopy(toWrite, status.books.proposed ?? 0))
        : await askSwitch('inherit', mode);
    if (!ok) return;
    error = '';
    busy = true;
    try {
      status = await api.setInheritMode(mode);
      shownOffset = 0;
      offset = 0;
    } catch (err) {
      error = (err as Error).message;
    } finally {
      busy = false;
    }
  }

  function page(to: number) {
    offset = Math.max(0, to);
    return refresh();
  }
</script>

<div data-testid="inherit-card">
  {#if error}<p class="c-notice" role="alert">{error}</p>{/if}
  {#if status}
    <StepWork
      bars={bar ? [bar] : []}
      text={status.waiting && status.mode === 'on' ? `Waiting: ${status.waiting}` : ''}
      testid="inherit-progress"
    />

    <StepBlock title="All your books so far">
      <StepStats items={inheritStats(status)} />
    </StepBlock>

    <StepBlock title="Its lists">
      <StepList
        name="The values"
        count={listed ?? status.total}
        step={STEP.inherit.n}
        testid="inherit-list"
        on:open={() => void page(0)}
      >
        <StepListView
          total={status.total}
          offset={shownOffset}
          pageSize={PAGE}
          search={(q) => {
            finding = q;
            return page(0);
          }}
          on:page={(e) => void page(e.detail)}
        >
          {#each rows as item (item.id)}
            <StepChange
              book={{ title: item.title, library: api.libraryId, calibreId: item.calibreId }}
              {...inheritChange(item)}
            />
          {/each}
        </StepListView>
      </StepList>
    </StepBlock>

    <StepBlock title="Its switch">
      <StepSwitch
        label={STEP.inherit.n}
        value={status.mode}
        {busy}
        testid="inherit-mode"
        options={[
          { value: 'off', label: 'Off', what: WORDS[0] },
          { value: 'analyse', label: 'Preview', what: WORDS[1] ?? '' },
          { value: 'on', label: 'On', what: WORDS[2] ?? '' }
        ]}
        on:pick={(e) => setMode(asMode(e.detail))}
      />
    </StepBlock>

    <StepTech lines={tech} testid="inherit-lines" />
  {:else if !error}
    <p class="ih-wait">Loading…</p>
  {/if}
</div>

<style>
  .ih-wait {
    color: var(--c-muted);
    font-size: 14px;
  }
</style>
