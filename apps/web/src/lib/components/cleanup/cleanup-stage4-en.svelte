<script lang="ts">
  /**
   * @license BSD-3-Clause
   * Copyright (c) 2026, ッツ Reader Authors
   * All rights reserved.
   */

  /**
   * "Details from the stores" of an English library in its step's panel (English books parts
   * D-E; the redesign of 2026-12-27), drawn as the prototype's `stepPage`: "Where it stands"
   * only while it works, "All your books so far", "Its lists" (what it changed per field, the
   * stores one by one, your check of the new store ids, the labeled books), "Can it be
   * trusted?", its switch (On only once every id of the check is marked right), "Run it again"
   * and every other figure in the fold. Every acting button asks first.
   */
  import { createEventDispatcher } from 'svelte';
  import type { CleanupApi, CleanupStage, StageMode } from '$lib/cleanup/cleanup-api';
  import { n } from '$lib/cleanup/cleanup-text';
  import {
    AGAIN_NEW_BOOKS,
    NEW_BOOKS_EITHER_WAY,
    STEP,
    STEP_AGAIN,
    STEP_SWITCH
  } from '$lib/cleanup/run-steps';
  import {
    en4AiLine,
    en4Bar,
    en4ChangeRows,
    en4GateRows,
    en4PauseLine,
    en4SiteLine,
    en4TrustLine,
    en4WriteLines,
    EN4_SITE_NAMES,
    EN4_SPOT_KIND_NAMES,
    type En4Ai,
    type En4SpotItem,
    type En4Status
  } from '$lib/cleanup/stage4-en-text';
  import { askTool } from '$lib/cleanup/step-ask';
  import GateTable from './cleanup-gate-table.svelte';
  import StepWork from './cleanup-step-work.svelte';
  import StepBlock from './step/step-block.svelte';
  import StepChange from './step/step-change.svelte';
  import StepCheck from './step/step-check.svelte';
  import StepHint from './step/step-hint.svelte';
  import StepList from './step/step-list.svelte';
  import StepListView from './step/step-list-view.svelte';
  import StepNote from './step/step-note.svelte';
  import StepStats from './step/step-stats.svelte';
  import StepSwitch from './step/step-switch.svelte';
  import StepTech from './step/step-tech.svelte';
  import StepTool from './step/step-tool.svelte';

  export let api: CleanupApi;
  export let stage: CleanupStage;
  export let status: En4Status | null;
  export let setMode: (stage: CleanupStage, mode: StageMode) => void;
  export let analyseAgain: (stage: number) => void;
  /** Puts the safety checks' names in a waiting sentence into the page's plain words. */
  export let plain: (text: string) => string = (text) => text;

  const PAGE = 20;
  const stepName = STEP.s4.n;

  $: bar = status ? en4Bar(status) : null;
  $: progress = status?.progress ?? null;
  $: changes = en4ChangeRows(progress);
  $: gate = en4GateRows(status?.gate ?? null);
  $: write = status?.write ?? null;
  $: writeLines = en4WriteLines(write);
  $: canTurnOn = !!write?.spotPassed;

  const dispatch = createEventDispatcher<{ changed: void }>();
  let spot: En4SpotItem[] | null = null;
  let spotOffset = 0;
  let error = '';
  /** A list that could not be read says so itself: `error` is cleared by the next status. */
  let listError = '';

  const siteName = (site: string) => EN4_SITE_NAMES[site] ?? site;
  let busySite = '';
  async function resumeSite(site: string) {
    if (
      !(await askTool('Resume', `${siteName(site)}: the cleanup starts asking this store again.`))
    )
      return;
    busySite = site;
    error = '';
    try {
      await api.resumeSite(site);
      dispatch('changed');
    } catch (err) {
      error = (err as Error).message;
    } finally {
      busySite = '';
    }
  }

  async function loadSpot() {
    listError = '';
    try {
      spot = (await api.en4Spot()).items;
      spotOffset = 0;
    } catch (err) {
      listError = (err as Error).message;
    }
  }

  async function mark(m: En4SpotItem, verdict: 'right' | 'wrong') {
    const next = m.verdict === verdict ? null : verdict;
    error = '';
    try {
      await api.setEn4Verdict(m.uuid, m.kind, next);
      // A new list (the app compiles Svelte immutable: never change an item in place).
      spot = (spot ?? []).map((x) =>
        x.uuid === m.uuid && x.kind === m.kind ? { ...x, verdict: next } : x
      );
      dispatch('changed');
    } catch (err) {
      error = (err as Error).message;
    }
  }

  // What the panel's blocks show, all made from the same status.
  const asMode = (v: string) => v as StageMode;
  const sum = (r: Record<string, number>) => Object.values(r).reduce((a, b) => a + b, 0);

  $: off = stage.mode === 'off';
  $: sites = status?.sites ?? [];
  $: stoppedSites = off ? [] : sites.filter((s) => s.paused);
  $: refusedSites = off ? [] : sites.filter((s) => !s.paused && (s.waitingUntil ?? 0) > Date.now());
  // The AI models' check runs after the lookups: where it is, what it waits for, what it cost.
  $: ai = (stage.progress as { en4ai?: En4Ai }).en4ai ?? null;
  $: aiText = en4AiLine(ai);
  $: aiWorking = !!ai && ai.phase !== 'done';
  $: working = !off && !!status && (!!bar || aiWorking);
  /** What it does and waits for meanwhile, in the block "Where it stands". */
  $: waitingText =
    off || !status
      ? ''
      : [
          // A failed run says so in its own notice: not a second time as what the step waits for.
          progress?.error ? '' : plain(status.waiting ?? ''),
          aiWorking ? (aiText ?? '') : '',
          ai?.wait ?? '',
          ...refusedSites.map((s) => en4SiteLine(s))
        ]
          .filter(Boolean)
          .join(' · ');
  $: heldBack = gate.filter((r) => !r.ok).map((r) => r.name);
  /** Whether any field was compared with books whose answers are known. */
  $: checked = gate.some((r) => r.applied !== '—');
  $: trust = off ? null : en4TrustLine(write, gate.length ? heldBack : null, checked);
  $: gateTable = gate.map((r) => ({
    label: r.name,
    right: r.applied === '—' ? r.percent : `${r.percent} (${r.applied})`,
    bar: `${r.bar} %`,
    ok: r.ok
  }));
  $: gateWhy = gate.filter((r) => r.why);
  $: spotPage = (spot ?? []).slice(spotOffset, spotOffset + PAGE);
  $: totals = write
    ? [
        { n: n(write.written), label: 'changes written' },
        ...(write.remaining > 0 ? [{ n: n(write.remaining), label: 'changes left to write' }] : []),
        ...(write.progress
          ? [
              {
                n: n(sum(write.progress.review)),
                label: 'wait in “Best guesses you can check”'
              }
            ]
          : [])
      ]
    : [];
  $: tech = [
    'The books are looked up on Amazon US, Goodreads, Open Library and Google Books (light novels also on RanobeDB and J-Novel Club).',
    ...(!off && progress?.phase === 'done'
      ? [
          `${n(progress.decided)} books decided${
            progress.errors ? `, ${n(progress.errors)} could not be read` : ''
          }.`
        ]
      : []),
    ...(!off && aiText && !aiWorking ? [`${aiText}.`] : []),
    ...(off ? [] : writeLines)
  ];
</script>

<div data-testid="cleanup-stage-4">
  {#if error}<p class="c-notice" role="alert">{error}</p>{/if}
  {#if !off && status}
    {#if !status.fetcherOnline}
      <StepNote
        title="Nothing is being looked up"
        text="The program that asks the stores is not running: nothing is looked up until it is back."
        testid="cleanup-fetcher-offline"
      />
    {/if}
    {#each stoppedSites as s (s.site)}
      <StepNote
        text="{siteName(s.site)} is not being asked: {s.paused}. {s.open === 1
          ? '1 lookup waits'
          : `${n(s.open)} lookups wait`}."
        testid="cleanup-site-problem-{s.site}"
      >
        <button
          class="c-btn c-btn-primary c-btn-sm"
          disabled={busySite !== ''}
          on:click={() => resumeSite(s.site)}>Resume {siteName(s.site)}</button
        >
      </StepNote>
    {/each}
    {#each status.pauses as p (p.field)}
      <StepNote kind="held" text={en4PauseLine(p)} testid="cleanup-stage-4-pause-{p.field}" />
    {/each}
    {#if progress?.error}
      <p class="c-notice" role="alert">This step failed: {progress.error}</p>
    {/if}
    {#if ai?.error}
      <p class="c-notice" role="alert">The AI models’ check failed: {ai.error}</p>
    {/if}
  {/if}

  <StepWork bars={bar && !off ? [bar] : []} text={waitingText} testid="cleanup-stage-4-progress" />

  {#if write && !off}
    <StepBlock title="All your books so far">
      <StepStats items={totals} />
    </StepBlock>
  {/if}

  {#if status}
    <StepBlock title="Its lists">
      {#if changes.length}
        <StepList name="What it changed" step={stepName} testid="cleanup-stage-4-list">
          <StepHint>
            How many values of each kind this step {stage.mode === 'on' ? 'wrote' : 'would write'},
            and how many of them wait in “Best guesses you can check”.
          </StepHint>
          <div class="e4-w">
            <table class="e4-t">
              <tr
                ><th>Field</th><th>{stage.mode === 'on' ? 'Written' : 'Books'}</th><th
                  >For review</th
                ></tr
              >
              {#each changes as r (r.field)}
                <tr><td>{r.name}</td><td>{n(r.changes)}</td><td>{n(r.review)}</td></tr>
              {/each}
            </table>
          </div>
        </StepList>
      {/if}

      <StepList name="The stores, one by one" step={stepName} testid="cleanup-sites">
        <StepHint>
          Each store the cleanup asks, how many answers it holds, and whether it is working. An
          answer is stored for good and never asked or paid for twice.
        </StepHint>
        {#if error}<p class="c-notice" role="alert">{error}</p>{/if}
        {#each sites as s (s.site)}
          <StepTool title={siteName(s.site)} what={en4SiteLine(s, Date.now(), true)}>
            <p slot="more" class="e4-state" class:is-bad={!!s.paused}>
              {s.paused ? `stopped: ${s.paused}` : 'working'}
            </p>
            {#if s.paused}
              <button
                class="c-btn c-btn-secondary c-btn-sm"
                disabled={busySite !== ''}
                on:click={() => resumeSite(s.site)}>Resume</button
              >
            {/if}
          </StepTool>
        {/each}
      </StepList>

      {#if write && write.spot.size > 0}
        <StepList
          name="Your check of {n(write.spot.size)} store {write.spot.size === 1 ? 'id' : 'ids'}"
          count={write.spot.size}
          step={stepName}
          testid="cleanup-en4-spot"
          on:open={() => {
            spot = null;
            void loadSpot();
          }}
        >
          <StepHint>
            Open each id’s page and mark it: Right when it is this book’s, Wrong when it is another
            book’s.
          </StepHint>
          {#if error}<p class="c-notice" role="alert">{error}</p>{/if}
          <StepListView
            total={spot ? spot.length : null}
            offset={spotOffset}
            pageSize={PAGE}
            error={listError}
            on:page={(e) => (spotOffset = e.detail)}
          >
            {#each spotPage as m (m.uuid + m.kind)}
              <StepChange
                book={{
                  title: m.title ?? '(no title)',
                  lines: [m.authors?.length ? m.authors.join(' & ') : ''],
                  library: api.libraryId,
                  calibreId: m.calibreId
                }}
                field="What the step decided"
                text="{EN4_SPOT_KIND_NAMES[m.kind] ?? m.kind} {m.value} is this book’s"
                source={m.from ? `from ${m.from}` : ''}
                testid="cleanup-en4-spot-item"
              >
                {#if m.url}
                  <a class="c-link" href={m.url} target="_blank" rel="noreferrer"
                    >Open this id’s page</a
                  >
                {/if}
                <button
                  class="c-btn c-btn-secondary c-btn-sm"
                  aria-pressed={m.verdict === 'right'}
                  on:click={() => mark(m, 'right')}
                  data-testid="cleanup-en4-right">Right</button
                >
                <button
                  class="c-btn c-btn-secondary c-btn-sm"
                  aria-pressed={m.verdict === 'wrong'}
                  on:click={() => mark(m, 'wrong')}
                  data-testid="cleanup-en4-wrong">Wrong</button
                >
              </StepChange>
            {/each}
          </StepListView>
        </StepList>
      {/if}

      {#if checked}
        <StepList name="Checked on the labeled books" step={stepName} testid="cleanup-gate-4-list">
          {#if status.gate?.error}<p class="c-notice" role="alert">{status.gate.error}</p>{/if}
          <GateTable rows={gateTable} testid="cleanup-gate-4" />
          {#each gateWhy as r (r.field)}
            <StepHint><b>{r.name}:</b> {r.why}</StepHint>
          {/each}
        </StepList>
      {/if}
    </StepBlock>
  {/if}

  {#if trust}
    <StepBlock title="Can it be trusted?" testid="cleanup-en4-spot-line">
      <StepCheck ok={trust.ok} text={trust.text} />
    </StepBlock>
  {/if}

  <StepBlock title="Its switch">
    <StepSwitch
      label={stepName}
      value={stage.mode}
      testid="cleanup-stage-4"
      options={[
        { value: 'off', label: 'Off', what: STEP_SWITCH.s4[0] },
        { value: 'analyse', label: 'Preview', what: STEP_SWITCH.s4[1] ?? '' },
        {
          value: 'on',
          label: 'On',
          what: STEP_SWITCH.s4[2] ?? '',
          disabled: !canTurnOn,
          why: 'On opens when your check of the store ids is done: every one marked right.'
        }
      ]}
      on:pick={(e) => setMode(stage, asMode(e.detail))}
    />
    <StepHint>{NEW_BOOKS_EITHER_WAY}</StepHint>
  </StepBlock>

  <StepBlock title="Run it again">
    <StepTool title={STEP_AGAIN.s4[0]} what="{STEP_AGAIN.s4[1]} {AGAIN_NEW_BOOKS}">
      <button
        class="c-btn c-btn-secondary c-btn-sm"
        data-testid="cleanup-analyse-again-4"
        disabled={working}
        on:click={() => analyseAgain(4)}>{working ? 'Working…' : STEP_AGAIN.s4[0]}</button
      >
    </StepTool>
  </StepBlock>

  <StepTech lines={tech} testid="cleanup-details-4" />
</div>

<style>
  .e4-state {
    margin: 2px 0 0;
    color: var(--c-ok);
    font-size: 13px;
  }
  .e4-state.is-bad {
    color: var(--c-danger);
  }
  .e4-w {
    overflow-x: auto;
  }
  .e4-t {
    border-collapse: collapse;
    width: 100%;
    font-size: 14px;
  }
  .e4-t td,
  .e4-t th {
    border-bottom: var(--c-border-width) solid var(--c-line);
    padding: 8px 6px;
    text-align: left;
    vertical-align: top;
  }
  .e4-t th {
    color: var(--c-muted);
    font-size: 13px;
    font-weight: 500;
  }
</style>
