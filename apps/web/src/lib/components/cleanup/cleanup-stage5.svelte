<script lang="ts">
  /**
   * @license BSD-3-Clause
   * Copyright (c) 2026, ッツ Reader Authors
   * All rights reserved.
   */

  /**
   * Stage 5 on /cleanup (WP20f): genres and tags, as the body of its step panel. What holds it,
   * the run's and the writing's progress, the totals, its lists (each book's change by state with
   * where each tag came from, how often each term is used, the labeled books' check), the check
   * in one sentence, the given-up AI questions, its switch, Run again and every other number.
   */
  import { createEventDispatcher, onMount } from 'svelte';
  import type {
    CleanupApi,
    CleanupStage,
    Stage5Proposal,
    Stage5Status,
    StageMode
  } from '$lib/cleanup/cleanup-api';
  import { n, pauseTitle } from '$lib/cleanup/cleanup-text';
  import { writeBar, writtenLine } from '$lib/cleanup/stage4-text';
  import {
    formatCounts,
    removalCounts,
    sourceText,
    stage5Bar,
    stage5CountsLine,
    stage5GateLines,
    stage5GateSummary,
    stage5Line,
    termCounts
  } from '$lib/cleanup/stage5-text';
  import StepBlock from './step/step-block.svelte';
  import StepCheck from './step/step-check.svelte';
  import StepList from './step/step-list.svelte';
  import StepNote from './step/step-note.svelte';
  import StepStats from './step/step-stats.svelte';
  import StepSwitch from './step/step-switch.svelte';
  import StepTool from './step/step-tool.svelte';

  export let api: CleanupApi;
  export let stage: CleanupStage;
  export let status: Stage5Status | null;
  export let setMode: (stage: CleanupStage, mode: StageMode) => void;
  export let analyseAgain: (stage: number) => void;

  const dispatch = createEventDispatcher<{ changed: void }>();

  $: p = status?.progress ?? null;
  $: done = p?.phase === 'done' && !p.error;
  $: bar = stage5Bar(p);
  $: writeProgress = writeBar(status?.write, stage.mode);
  // Once nothing is being written: what was written, in one line (as stage 4's card).
  $: written = writtenLine(status?.write, stage.mode);
  $: labelOf = new Map((status?.terms ?? []).map((t) => [t.ja, t]));

  /** What the step does that its switch does not say. */
  const FACTS = [
    'RanobeDB and the stores’ categories add their genres too. Each book gets its own.',
    'On also adds the book’s format to its tags, and takes off the Google Books categories and the old workflow tags.'
  ];

  // The step's own pause (a batch that needs a look, Calibre changed under the next books).
  let resuming = false;
  let resumeError = '';
  async function resumeStage() {
    if (!api) return;
    resuming = true;
    resumeError = '';
    try {
      await api.resumeStage(5);
      dispatch('changed');
    } catch (err) {
      resumeError = (err as Error).message;
    } finally {
      resuming = false;
    }
  }

  let message = '';
  let askingAgain = false;
  async function askAgain() {
    askingAgain = true;
    try {
      const r = await api.askStage5AiAgain();
      message = `${n(r.questions)} given-up questions asked again; every book is then decided again.`;
      dispatch('changed');
    } finally {
      askingAgain = false;
    }
  }

  // The list: one book's change per row, 50 per page.
  let which = '';
  let state = 'proposed';
  let offset = 0;
  let rows: Stage5Proposal[] = [];
  let total = 0;
  let loading = false;
  let listError = '';
  async function load() {
    loading = true;
    listError = '';
    try {
      const r = await api.stage5Proposals({
        state,
        outside: which === '' ? undefined : which === 'outside',
        offset
      });
      rows = r.rows;
      total = r.total;
      if (which === '') listCounts[state] = r.total;
    } catch (err) {
      listError = (err as Error).message;
    } finally {
      loading = false;
    }
  }
  const from = (row: Stage5Proposal, label: string) => {
    const t = labelOf.get(label);
    const s = t ? row.sources[t.id] : undefined;
    return s ? sourceText(s) : 'its format, from the stores';
  };

  const asMode = (v: string) => v as StageMode;
  const PAGE = 50;
  const KINDS = [
    ['genre', 'Genres'],
    ['subject', 'Nonfiction subjects'],
    ['tag', 'Tags'],
    ['adaptation', 'Adaptations']
  ];
  const STATES = ['applied', 'proposed', 'skipped', 'undone'];

  // How many books each list holds (asked once; a list that could not be counted still opens).
  let listCounts: Record<string, number | null> = {};
  onMount(async () => {
    if (stage.mode === 'off') return;
    for (const s of STATES) {
      try {
        listCounts[s] = (await api.stage5Proposals({ state: s, limit: 1 })).total;
      } catch {
        listCounts[s] = null;
      }
    }
  });

  function openList(s: string) {
    state = s;
    which = '';
    offset = 0;
    rows = [];
    total = 0;
    void load();
  }
  function pick(w: string) {
    which = w;
    offset = 0;
    void load();
  }
  function page(to: number) {
    offset = Math.max(0, to);
    void load();
  }

  $: listNames = {
    applied: 'What it changed',
    proposed:
      stage.mode === 'on'
        ? 'Listed, still to write'
        : 'Listed, not written (the step is on Preview)',
    skipped: 'Not written',
    undone: 'Undone'
  } as Record<string, string>;
  $: w = status?.write ?? null;
  $: stats = [
    ...(w
      ? [
          {
            n: n(w.changes.done),
            label:
              w.changes.total > w.changes.done
                ? `of ${n(w.changes.total)} changes written`
                : 'changes written'
          },
          { n: n(w.books.done), label: 'books changed' }
        ]
      : []),
    ...(done && p?.counts
      ? [
          {
            n: n(p.counts.books),
            label: stage.mode === 'on' ? 'books still to change' : 'books listed, not written'
          },
          { n: n(p.counts.noGenre), label: 'books with no genre' }
        ]
      : [])
  ];
  $: gate = p?.gate ?? null;
  $: noLabels = !!gate && gate.books.genres === 0 && gate.books.tags === 0;
  $: below = gate ? [...gate.below, ...(gate.manga?.below ?? []).map((b) => `manga ${b}`)] : [];
  $: gateText = noLabels
    ? 'No labeled books to check against: nothing is written.'
    : stage5GateSummary(gate);
  $: gaveUp = p?.answers?.failed ?? 0;
  // A failed run says so in its own notice: not a second time as what the step waits for.
  $: showWaiting = !!status?.waiting && !p?.error;
  // Every status line that is not in a block above.
  $: tech = (
    p
      ? [
          done ? { text: stage5Line(p), testid: 'cleanup-stage-5-line' } : null,
          written ? { text: written, testid: 'cleanup-stage-5-written' } : null,
          p.counts && done
            ? { text: stage5CountsLine(p.counts), testid: 'cleanup-stage-5-counts' }
            : null,
          {
            text: `${n(p.items)} books read by the models (${n(p.labeledItems)} in the labeled books’ series) · ${n(p.asked)} answered by both · ${n(p.oneModel)} terms only one model gave (left out) · ${n(p.droppedTerms)} answers not on the lists (dropped)${
              p.marks !== null ? ` · old workflow tags recorded for ${n(p.marks)} book tags` : ''
            }`,
            testid: ''
          }
        ]
      : []
  ).filter((l): l is { text: string; testid: string } => l !== null);
</script>

<div class="flex flex-col gap-4" data-testid="cleanup-stage-5">
  {#if stage.mode !== 'off'}
    {#if stage.pauseReason}
      <StepNote
        text="{pauseTitle(stage.pauseReason)}. {stage.pauseDetail ?? ''}"
        testid="cleanup-paused-5"
      >
        <button class="c-btn c-btn-primary c-btn-sm" disabled={resuming} on:click={resumeStage}>
          Resume
        </button>
        {#if stage.pauseReason === 'library_changed'}
          <button class="c-btn c-btn-secondary c-btn-sm" on:click={() => analyseAgain(5)}>
            Run again over every book
          </button>
        {/if}
      </StepNote>
    {/if}
    {#if resumeError}<p class="c-notice text-sm" role="alert">{resumeError}</p>{/if}
    {#if p?.error}
      <p class="c-notice text-sm" role="alert">Genres and tags failed: {p.error}</p>
    {/if}
    {#if p?.wait}
      <p class="c-notice text-sm" role="alert" data-testid="cleanup-stage-5-wait">{p.wait}</p>
    {/if}
    {#if below.length}
      <StepNote
        kind="held"
        text="{below.join(
          '; '
        )}. Nothing to press: a change this holds is written when the check passes."
      />
    {/if}

    {#if showWaiting || (p && !done) || writeProgress}
      <StepBlock title="Where it stands">
        {#if showWaiting}
          <p class="text-sm text-c-muted" data-testid="cleanup-waiting-5">{status?.waiting}</p>
        {/if}
        {#if p && !done}
          <p class="text-sm" data-testid="cleanup-stage-5-line">{stage5Line(p)}</p>
        {/if}
        {#if bar}
          <div class="flex flex-col gap-1" data-testid="cleanup-stage-5-progress">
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
        {#if writeProgress}
          <div class="flex flex-col gap-1" data-testid="cleanup-stage-5-write-progress">
            <div class="flex flex-wrap justify-between gap-x-4 text-sm">
              <span>{writeProgress.label}</span>
              <span
                >{Math.floor(writeProgress.fraction * 100)} %{writeProgress.eta
                  ? ` · ${writeProgress.eta}`
                  : ''}</span
              >
            </div>
            <div
              class="c-progress h-2 overflow-hidden rounded-full bg-c-track"
              role="progressbar"
              aria-label={writeProgress.label}
              aria-valuemin={0}
              aria-valuemax={100}
              aria-valuenow={Math.floor(writeProgress.fraction * 100)}
            >
              <div class="h-full bg-c-fill" style="width: {writeProgress.fraction * 100}%" />
            </div>
          </div>
        {/if}
      </StepBlock>
    {/if}

    {#if stats.length}
      <StepBlock title="All your books so far">
        <StepStats items={stats} />
      </StepBlock>
    {/if}

    <StepBlock title="Its lists">
      {#each STATES as s (s)}
        <StepList
          name={listNames[s]}
          count={listCounts[s] ?? null}
          sub="One book per row: the tags it gets, with where each came from, and the tags taken off."
          testid={s === 'proposed' ? 'cleanup-stage-5-list' : `cleanup-stage-5-list-${s}`}
          on:open={() => openList(s)}
        >
          <div class="flex flex-wrap gap-2" role="group" aria-label="Books">
            <button class="c-chip c-chip-sm" aria-pressed={which === ''} on:click={() => pick('')}
              >All</button
            >
            <button
              class="c-chip c-chip-sm"
              aria-pressed={which === 'read'}
              on:click={() => pick('read')}>Read from the stores</button
            >
            <button
              class="c-chip c-chip-sm"
              aria-pressed={which === 'outside'}
              on:click={() => pick('outside')}>Never read from the stores (old tags only)</button
            >
          </div>
          {#if listError}<p class="c-notice text-sm" role="alert">{listError}</p>{/if}
          <p class="text-sm text-c-muted">{loading ? 'Loading…' : `${n(total)} books`}</p>
          <ul class="flex flex-col gap-2 text-sm">
            {#each rows as row (row.id)}
              <li class="c-tile flex flex-col gap-0.5 rounded p-2">
                <span class="font-bold"
                  >{row.title || `Calibre ${row.calibreId}`}{row.series
                    ? ` · ${row.series}`
                    : ''}</span
                >
                {#if row.change.add.length}
                  <span
                    >Adds:
                    {#each row.change.add as label, i (label)}{i ? ', ' : ''}<b>{label}</b>
                      <span class="text-c-muted">({from(row, label)})</span>{/each}</span
                  >
                {/if}
                {#if row.change.remove.length}
                  <span>Takes off: {row.change.remove.join(', ')}</span>
                {/if}
                {#if row.reason}<span class="text-c-muted">{row.reason}</span>{/if}
              </li>
            {/each}
          </ul>
          {#if total > PAGE}
            <div class="flex items-center gap-2 text-sm">
              <button
                class="c-btn c-btn-ghost c-btn-sm"
                disabled={offset === 0}
                on:click={() => page(offset - PAGE)}>Previous</button
              >
              <span>{n(offset + 1)}-{n(Math.min(total, offset + PAGE))} of {n(total)}</span>
              <button
                class="c-btn c-btn-ghost c-btn-sm"
                disabled={offset + PAGE >= total}
                on:click={() => page(offset + PAGE)}>Next</button
              >
            </div>
          {/if}
        </StepList>
      {/each}
      {#if status && p?.counts}
        <StepList
          name="How often each genre and tag is used"
          sub="How many books get each one, most first."
          testid="cleanup-stage-5-terms"
        >
          {#each KINDS as [kind, title] (kind)}
            <div class="text-sm" data-testid="cleanup-stage-5-counts-{kind}">
              <p class="font-bold">{title}</p>
              <p>
                {termCounts(status, p.counts, kind)
                  .map((t) => `${t.label} ${n(t.n)}`)
                  .join(' · ')}
              </p>
            </div>
          {/each}
          <div class="text-sm" data-testid="cleanup-stage-5-counts-format">
            <p class="font-bold">Format tags</p>
            <p>
              {formatCounts(status, p.counts)
                .map((t) => `${t.label} ${n(t.n)}`)
                .join(' · ')}
            </p>
          </div>
          <div class="text-sm" data-testid="cleanup-stage-5-removals">
            <p class="font-bold">Tags taken off</p>
            <p>
              {removalCounts(p.counts)
                .map((t) => `${t.tag} ${n(t.n)}`)
                .join(' · ') || 'none'}
            </p>
          </div>
        </StepList>
      {/if}
      {#if gate}
        <StepList
          name="Checked on the labeled books"
          sub="The genres and tags the step gives the labeled books, against their labels."
          testid="cleanup-stage-5-gate-list"
        >
          <div class="flex flex-col gap-1 text-sm" data-testid="cleanup-stage-5-gate-details">
            {#each stage5GateLines(gate) as v (v.title)}
              <p class="font-bold">{v.title}</p>
              <ul class="flex flex-col gap-0.5">
                {#each v.lines as line}<li>{line}</li>{/each}
              </ul>
            {/each}
            {#if gate.notAsked}<p>{n(gate.notAsked)} labeled books were not asked.</p>{/if}
            {#if gate.final.genres.wrong.length || gate.final.tags.wrong.length}
              <p>
                Outside the labels:
                {[...gate.final.genres.wrong, ...gate.final.tags.wrong]
                  .map((x) => `${x.gid} ${x.id}`)
                  .join(', ')}
              </p>
            {/if}
          </div>
        </StepList>
      {/if}
    </StepBlock>

    {#if gateText}
      <StepBlock title="Can it be trusted?">
        <div data-testid="cleanup-stage-5-gate">
          <StepCheck ok={!noLabels && below.length === 0} text={gateText} />
        </div>
      </StepBlock>
    {/if}

    {#if gaveUp > 0 || message}
      <StepBlock title="AI questions it gave up on">
        {#if gaveUp > 0}
          <StepTool
            title="Ask the given-up questions again"
            what="A question is given up after the model failed to answer several times. This asks those once more; answered questions are never asked or paid for again."
          >
            <button
              class="c-btn c-btn-secondary c-btn-sm"
              data-testid="cleanup-stage-5-ask-again"
              disabled={askingAgain}
              on:click={askAgain}>Ask again</button
            >
          </StepTool>
        {/if}
        {#if message}<p class="text-sm">{message}</p>{/if}
      </StepBlock>
    {/if}
  {/if}

  <StepBlock title="Its switch">
    <StepSwitch
      label="Genres and tags"
      value={stage.mode}
      testid="cleanup-stage-5"
      options={[
        {
          value: 'off',
          label: 'Off',
          what: 'Does nothing, and the daily run waits at this step.'
        },
        {
          value: 'analyse',
          label: 'Preview',
          what: 'Among the books you already had: lists the genres and tags it would add or take off. Writes none of it.'
        },
        {
          value: 'on',
          label: 'On',
          what: 'Among the books you already had: writes them too, a batch at a time. Each batch can be undone.',
          disabled: !done,
          why: 'Waits for the Preview to finish.'
        }
      ]}
      on:pick={(e) => setMode(stage, asMode(e.detail))}
    />
    <p class="text-sm text-c-muted">
      New books in the daily run get their changes either way: for them Preview and On are the same.
    </p>
  </StepBlock>

  {#if stage.mode !== 'off'}
    <StepBlock title="Run it again">
      <StepTool
        title="Run again over every book"
        what="Decides every book again. Only books with no stored answer are sent to the models. New books never need this: the daily run does it for them."
      >
        <button
          class="c-btn c-btn-secondary c-btn-sm"
          data-testid="cleanup-analyse-again-5"
          on:click={() => analyseAgain(5)}>Run again</button
        >
      </StepTool>
    </StepBlock>
  {/if}

  <details class="text-sm" data-testid="cleanup-details-5">
    <summary class="cursor-pointer"
      >Every number of this step{#if stage.mode !== 'off' && tech.length > 0}{' '}({n(
          tech.length
        )}){/if}</summary
    >
    {#each FACTS as fact}<p class="mt-1">{fact}</p>{/each}
    {#if stage.mode !== 'off'}
      {#each tech as line (line.text)}
        <p class="mt-1" data-testid={line.testid || undefined}>{line.text}</p>
      {/each}
    {/if}
  </details>
</div>
