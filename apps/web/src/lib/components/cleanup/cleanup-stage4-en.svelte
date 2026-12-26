<script lang="ts">
  /**
   * @license BSD-3-Clause
   * Copyright (c) 2026, ッツ Reader Authors
   * All rights reserved.
   */

  /**
   * English books parts D-E: an English library's stage 4 on /cleanup. The lookups' bar and time
   * left, each site's line (a refused site waits with its back-off), the changes per field, the
   * check on the labeled books, and (part E) what On would write with the spot check of its new
   * store ids: On only once every id of the spot check is marked right.
   */
  import { createEventDispatcher } from 'svelte';
  import type { CleanupApi, CleanupStage, StageMode } from '$lib/cleanup/cleanup-api';
  import { n, pauseTitle } from '$lib/cleanup/cleanup-text';
  import {
    en4AiLine,
    en4Bar,
    en4ChangeRows,
    en4GateRows,
    en4SiteLine,
    en4WriteLines,
    EN4_FIELD_NAMES,
    EN4_SITE_NAMES,
    EN4_SPOT_KIND_NAMES,
    type En4Ai,
    type En4SpotItem,
    type En4Status
  } from '$lib/cleanup/stage4-en-text';
  import StepBlock from './step/step-block.svelte';
  import StepCheck from './step/step-check.svelte';
  import StepList from './step/step-list.svelte';
  import StepNote from './step/step-note.svelte';
  import StepStats from './step/step-stats.svelte';
  import StepSwitch from './step/step-switch.svelte';
  import StepTool from './step/step-tool.svelte';

  export let api: CleanupApi;
  export let stage: CleanupStage;
  export let status: En4Status | null;
  export let setMode: (stage: CleanupStage, mode: StageMode) => void;
  export let analyseAgain: (stage: number) => void;

  $: bar = status ? en4Bar(status) : null;
  $: progress = status?.progress ?? null;
  $: changes = en4ChangeRows(progress);
  $: gate = en4GateRows(status?.gate ?? null);
  $: write = status?.write ?? null;
  $: writeLines = en4WriteLines(write);
  $: canTurnOn = !!write?.spotPassed;

  const dispatch = createEventDispatcher<{ changed: void }>();
  let spot: En4SpotItem[] | null = null;
  let error = '';
  /** A list that could not be read says so itself: `error` is cleared by the next status. */
  let listError = '';

  // The step's own pause (a batch that needs a look, Calibre changed under the next books).
  let resuming = false;
  async function resumeStage() {
    resuming = true;
    error = '';
    try {
      await api.resumeStage(4);
      dispatch('changed');
    } catch (err) {
      error = (err as Error).message;
    } finally {
      resuming = false;
    }
  }
  let busySite = '';
  async function resumeSite(site: string) {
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
    } catch (err) {
      error = listError = (err as Error).message;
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
  const fieldName = (f: string) => (EN4_FIELD_NAMES as Record<string, string>)[f] ?? f;
  const sum = (r: Record<string, number>) => Object.values(r).reduce((a, b) => a + b, 0);

  $: off = stage.mode === 'off';
  $: slowSites = (status?.sites ?? []).filter(
    (s) => s.paused || (s.waitingUntil ?? 0) > Date.now()
  );
  // The AI models' check runs after the lookups: where it is, what it waits for, what it cost.
  $: ai = (stage.progress as { en4ai?: En4Ai }).en4ai ?? null;
  $: aiText = en4AiLine(ai);
  $: aiWorking = !!ai && ai.phase !== 'done';
  // A failed run says so in its own notice: not a second time as what the step waits for.
  $: showWaiting = !!status?.waiting && !progress?.error;
  $: standing =
    !off && !!status && !!(showWaiting || bar || slowSites.length || aiWorking || ai?.wait);
  $: changeCount = changes.reduce((a, r) => a + r.changes, 0);
  $: heldBack = gate.filter((r) => !r.ok).map((r) => r.name);
  $: totals = write
    ? [
        { n: n(write.written), label: 'changes written' },
        { n: n(write.remaining), label: 'changes left to write' },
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
    {
      id: '',
      text: 'The books are looked up on Amazon US, Goodreads, Open Library and Google Books (light novels also on RanobeDB and J-Novel Club).'
    },
    ...(!off && progress?.phase === 'done'
      ? [
          {
            id: 'cleanup-stage-4-books',
            text: `${n(progress.decided)} books decided${
              progress.errors ? `, ${n(progress.errors)} could not be read` : ''
            }.`
          }
        ]
      : []),
    ...(!off && aiText && !aiWorking ? [{ id: 'cleanup-stage-4-ai', text: `${aiText}.` }] : []),
    ...(off ? [] : writeLines.map((text) => ({ id: 'cleanup-en4-write-line', text })))
  ];

  function spotText(s: { size: number; right: number; wrong: number; open: number }): string {
    if (s.wrong > 0)
      return `Your check: ${n(s.wrong)} of ${n(s.size)} store ids marked wrong. On stays closed until the cause is fixed and the changes are listed again.`;
    if (s.open > 0)
      return `Your check: ${n(s.right)} of ${n(s.size)} store ids marked right so far. On opens when every one is marked right.`;
    return `Your check: all ${n(s.size)} store ids marked right.`;
  }
</script>

<div class="flex flex-col gap-4" data-testid="cleanup-stage-4">
  {#if error}<p class="c-notice text-sm" role="alert">{error}</p>{/if}
  {#if !off && stage.pauseReason}
    <StepNote
      text="{pauseTitle(stage.pauseReason)}. {stage.pauseDetail ?? ''}"
      testid="cleanup-paused-4"
    >
      <button class="c-btn c-btn-primary c-btn-sm" disabled={resuming} on:click={resumeStage}>
        Resume
      </button>
    </StepNote>
  {/if}
  {#if !off && status}
    {#if !status.fetcherOnline}
      <StepNote
        text="The program that asks the stores is not running: nothing is looked up until it is back."
        testid="cleanup-fetcher-offline"
      />
    {/if}
    {#each status.pauses as p (p.field)}
      <StepNote
        kind="held"
        text="{fieldName(p.field)}: {pauseTitle(p.reason)}{p.detail ? ` (${p.detail})` : ''}"
        testid="cleanup-stage-4-pause-{p.field}"
      />
    {/each}
    {#if progress?.error}
      <p class="c-notice text-sm" role="alert">This step failed: {progress.error}</p>
    {/if}
    {#if ai?.error}
      <p class="c-notice text-sm" role="alert">The AI models’ check failed: {ai.error}</p>
    {/if}

    {#if standing}
      <StepBlock title="Where it stands">
        {#if showWaiting}
          <p class="text-sm text-c-muted" data-testid="cleanup-waiting-4">{status.waiting}</p>
        {/if}
        {#if aiWorking && aiText}
          <p class="text-sm" data-testid="cleanup-stage-4-ai">{aiText}</p>
        {/if}
        {#if ai?.wait}
          <p class="c-notice text-sm" role="alert" data-testid="cleanup-stage-4-ai-wait">
            {ai.wait}
          </p>
        {/if}
        {#if bar}
          <div class="flex flex-col gap-1" data-testid="cleanup-stage-4-lookup-progress">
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
        {/if}
        {#each slowSites as s (s.site)}
          <div class="flex flex-wrap items-center gap-2">
            <p class="text-sm" data-testid="cleanup-site-problem-{s.site}">{en4SiteLine(s)}</p>
            {#if s.paused}
              <button
                class="c-btn c-btn-secondary c-btn-sm"
                disabled={busySite === s.site}
                on:click={() => resumeSite(s.site)}>Resume</button
              >
            {/if}
          </div>
        {/each}
      </StepBlock>
    {/if}

    {#if write}
      <StepBlock title="All your books so far">
        <StepStats items={totals} />
      </StepBlock>
    {/if}

    <StepBlock title="Its lists">
      {#if changes.length}
        <StepList
          name={stage.mode === 'on' ? 'What it changed' : 'What it would change'}
          count={changeCount}
          sub="How many books each field changes in, and how many of those changes wait for you to check."
        >
          <div class="overflow-x-auto">
            <table class="w-full text-left text-sm">
              <thead>
                <tr>
                  <th class="pr-4">Field</th>
                  <th class="pr-4 text-right">Books</th>
                  <th class="text-right">Review</th>
                </tr>
              </thead>
              <tbody>
                {#each changes as r (r.field)}
                  <tr class="border-t" style="border-color: var(--c-line)">
                    <td class="py-1 pr-4">{r.name}</td>
                    <td class="py-1 pr-4 text-right tabular-nums">{n(r.changes)}</td>
                    <td class="py-1 text-right tabular-nums">{n(r.review)}</td>
                  </tr>
                {/each}
              </tbody>
            </table>
          </div>
        </StepList>
      {/if}

      <StepList
        name="The stores, one by one"
        sub="Each store the cleanup asks, how many answers it holds, and whether it is working. An answer is stored for good and never asked or paid for twice."
      >
        {#each status.sites as s (s.site)}
          <StepTool title={EN4_SITE_NAMES[s.site] ?? s.site} what={en4SiteLine(s)}>
            <p slot="more" class="text-sm font-bold">{s.paused ? 'Stopped' : 'Working'}</p>
            {#if s.paused}
              <button
                class="c-btn c-btn-secondary c-btn-sm"
                disabled={busySite === s.site}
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
          sub="Open each link and mark the id: Right when it is this book's, Wrong when it is another book's."
          testid="cleanup-en4-spot"
          on:open={() => void loadSpot()}
        >
          {#if error}<p class="c-notice text-sm" role="alert">{error}</p>{/if}
          {#if spot}
            <div class="flex flex-col">
              {#each spot as m, i (m.uuid + m.kind)}
                <div
                  class="c-row flex flex-col gap-1 border-b border-c-line py-2"
                  data-testid="cleanup-en4-spot-item"
                >
                  <span class="text-xs text-c-muted"
                    >{i + 1} · {EN4_SPOT_KIND_NAMES[m.kind] ?? m.kind}{m.from
                      ? ` · from ${m.from}`
                      : ''}</span
                  >
                  <span class="text-sm"
                    >{m.title ?? '(no title)'}{m.authors?.length
                      ? ` · ${m.authors.join(' & ')}`
                      : ''}{m.calibreId !== null ? ` · Calibre ${m.calibreId}` : ''}</span
                  >
                  {#if m.url}
                    <a class="text-sm underline" href={m.url} target="_blank" rel="noreferrer"
                      >{m.value}</a
                    >
                  {:else}
                    <span class="text-sm">{m.value}</span>
                  {/if}
                  <div class="flex flex-wrap gap-2">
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
                  </div>
                </div>
              {/each}
            </div>
          {:else if !error}
            {#if listError}
              <p class="c-notice text-sm" role="alert">{listError}</p>
            {:else}
              <p class="text-sm text-c-muted">Loading…</p>
            {/if}
          {/if}
        </StepList>
      {/if}

      {#if gate.length}
        <StepList
          name="Checked on the labeled books"
          sub="Labeled books are books whose right answers were checked by hand. Before this step may write a field, it must get that field right on them at least as often as the bar says."
        >
          {#if status.gate?.error}<p class="text-sm">{status.gate.error}</p>{/if}
          <div class="overflow-x-auto">
            <table class="w-full text-left text-sm">
              <thead>
                <tr>
                  <th class="pr-4">What is checked</th>
                  <th class="pr-4">Right</th>
                  <th class="pr-4">Needs at least</th>
                  <th />
                </tr>
              </thead>
              <tbody>
                {#each gate as r (r.field)}
                  <tr class="border-t align-top" style="border-color: var(--c-line)">
                    <td class="py-1 pr-4">
                      {r.name}
                      {#if r.why}<span class="block text-c-muted">{r.why}</span>{/if}
                    </td>
                    <td class="py-1 pr-4 tabular-nums">
                      {r.percent}
                      <span class="block text-c-muted">{r.applied}</span>
                    </td>
                    <td class="py-1 pr-4 tabular-nums">{r.bar} %</td>
                    <td class="py-1 {r.ok ? '' : 'font-bold'}"
                      >{r.ok ? '✓ passes' : '✗ held back'}</td
                    >
                  </tr>
                {/each}
              </tbody>
            </table>
          </div>
        </StepList>
      {/if}
    </StepBlock>

    {#if (write?.progress && write.spot.size > 0) || gate.length}
      <StepBlock title="Can it be trusted?">
        {#if write?.progress && write.spot.size > 0}
          <div data-testid="cleanup-en4-spot-line">
            <StepCheck ok={write.spotPassed} text={spotText(write.spot)} />
          </div>
        {/if}
        {#if gate.length}
          <StepCheck
            ok={heldBack.length === 0}
            text={heldBack.length
              ? `Held back on the labeled books: ${heldBack.join(', ')}. Every other field passes.`
              : 'On the labeled books every field is at or above its bar.'}
          />
        {/if}
      </StepBlock>
    {/if}
  {/if}

  <StepBlock title="Its switch">
    <StepSwitch
      label="Details from the stores"
      value={stage.mode}
      testid="cleanup-stage-4"
      options={[
        {
          value: 'off',
          label: 'Off',
          what: 'Does nothing, and the daily run waits at this step.'
        },
        {
          value: 'analyse',
          label: 'Preview',
          what: 'Among the books you already had: looks every book up and lists what it would change, with where each value came from. Writes none of it.'
        },
        {
          value: 'on',
          label: 'On',
          what: 'Among the books you already had: writes the confirmed values too. Best guesses wait in “Best guesses you can check”.',
          disabled: !canTurnOn,
          why: 'On opens when your check of the store ids is done: every one marked right.'
        }
      ]}
      on:pick={(e) => setMode(stage, asMode(e.detail))}
    />
    <p class="text-sm text-c-muted">
      New books in the daily run get their changes either way: for them Preview and On are the same.
    </p>
  </StepBlock>

  {#if !off && status && progress?.phase === 'done'}
    <StepBlock title="Run it again">
      <StepTool
        title="Run again over every book"
        what="Decides every book again from the answers already stored. Nothing is asked twice and nothing is paid twice. New books never need this: the daily run does it for them."
      >
        <button class="c-btn c-btn-secondary c-btn-sm" on:click={() => analyseAgain(4)}>
          Run again over every book
        </button>
      </StepTool>
    </StepBlock>
  {/if}

  <details class="text-sm">
    <summary class="cursor-pointer">Every number of this step ({n(tech.length)})</summary>
    {#each tech as line}
      <p class="mt-1" data-testid={line.id || undefined}>{line.text}</p>
    {/each}
  </details>
</div>
