<script lang="ts">
  /**
   * @license BSD-3-Clause
   * Copyright (c) 2026, ッツ Reader Authors
   * All rights reserved.
   */

  /**
   * English books part F: an English library's stage 5 on /cleanup (genres and tags), as the body
   * of its step panel. The paused fields, the run's and the writing's progress, the totals, the
   * check on the labeled books (held-out half), its switch (On waits for the Preview to finish),
   * Run again and every other number.
   */
  import { createEventDispatcher } from 'svelte';
  import type { CleanupApi, CleanupStage, StageMode } from '$lib/cleanup/cleanup-api';
  import { n, pauseTitle } from '$lib/cleanup/cleanup-text';
  import { writeBar, writtenLine } from '$lib/cleanup/stage4-text';
  import {
    en5Bar,
    en5CountLines,
    en5GateRows,
    en5PauseLine,
    type En5Status
  } from '$lib/cleanup/stage5-en-text';
  import StepBlock from './step/step-block.svelte';
  import StepCheck from './step/step-check.svelte';
  import StepList from './step/step-list.svelte';
  import StepNote from './step/step-note.svelte';
  import StepStats from './step/step-stats.svelte';
  import StepSwitch from './step/step-switch.svelte';
  import StepTool from './step/step-tool.svelte';

  /** For Resume; a page that does not pass it shows the pause without the button. */
  export let api: CleanupApi | null = null;
  export let stage: CleanupStage;
  export let status: En5Status | null;
  export let setMode: (stage: CleanupStage, mode: StageMode) => void;
  export let analyseAgain: (stage: number) => void;

  $: p = status?.progress ?? null;
  $: done = p?.phase === 'done' && !p.error;
  $: bar = en5Bar(p);
  $: lines = done ? en5CountLines(p?.counts ?? null) : [];
  $: gate = en5GateRows(p?.gate ?? null);
  $: writeProgress = writeBar(status?.write, stage.mode);
  $: written = writtenLine(status?.write, stage.mode);

  const dispatch = createEventDispatcher<{ changed: void }>();
  /** What the step does that its switch does not say. */
  const FACTS = [
    'The models read each book’s store pages and its own subjects. What can be kept is a genre, a subject or a story tag, added to the book’s tags under its English name.'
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

  const asMode = (v: string) => v as StageMode;
  // A pause its check lifts by itself; any other pause is a plain line.
  const byCheck = (reason: string) => reason === 'gate' || reason === 'no_labels';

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
          }
        ]
      : [])
  ];
  $: below = p?.gate?.below ?? [];
  $: otherPauses = (status?.fieldPauses ?? []).filter((f) => !byCheck(f.reason));
  // A failed run says so in its own notice: not a second time as what the step waits for.
  $: showWaiting = !!status?.waiting && !p?.error;
  // Every status line that is not in a block above.
  $: tech = [
    ...lines.map((text) => ({ text, testid: 'cleanup-stage-5-count-line' })),
    ...(typeof p?.costUsd === 'number'
      ? [{ text: `AI cost: $${p.costUsd.toFixed(2)}`, testid: '' }]
      : []),
    ...(written && !writeProgress ? [{ text: written, testid: 'cleanup-stage-5-written' }] : [])
  ];
</script>

<div class="flex flex-col gap-4" data-testid="cleanup-stage-5">
  {#if stage.mode !== 'off' && stage.pauseReason}
    <StepNote
      text="{pauseTitle(stage.pauseReason)}. {stage.pauseDetail ?? ''}"
      testid="cleanup-paused-5"
    >
      {#if api}
        <button class="c-btn c-btn-primary c-btn-sm" disabled={resuming} on:click={resumeStage}>
          Resume
        </button>
      {/if}
    </StepNote>
    {#if resumeError}<p class="c-notice text-sm" role="alert">{resumeError}</p>{/if}
  {/if}
  {#if stage.mode !== 'off' && status}
    {#if p?.error}
      <p class="c-notice text-sm" role="alert">Genres and tags failed: {p.error}</p>
    {/if}
    {#each status.fieldPauses.filter((f) => byCheck(f.reason)) as pause (pause.field)}
      <StepNote
        kind="held"
        text={en5PauseLine(pause)}
        testid="cleanup-stage-5-pause-{pause.field}"
      />
    {/each}

    {#if showWaiting || p?.wait || bar || writeProgress || otherPauses.length}
      <StepBlock title="Where it stands">
        {#if showWaiting}
          <p class="text-sm text-c-muted" data-testid="cleanup-waiting-5">{status.waiting}</p>
        {/if}
        {#if p?.wait}
          <p class="text-sm text-c-muted">{p.wait}</p>
        {/if}
        {#each otherPauses as pause (pause.field)}
          <p class="text-sm" data-testid="cleanup-stage-5-pause-{pause.field}">
            {en5PauseLine(pause)}
          </p>
        {/each}
        {#if bar}
          <div class="flex flex-col gap-1" data-testid="cleanup-stage-5-progress">
            <div class="flex flex-wrap justify-between gap-x-4 text-sm">
              <span>{bar.label}</span>
              <span>{Math.floor(bar.fraction * 100)} %</span>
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
          <div class="flex flex-col gap-1" data-testid="cleanup-stage-5-write">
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

    {#if gate.length}
      <StepBlock title="Its lists">
        <StepList
          name="Checked on the labeled books"
          sub="The held-out half of the labeled books."
          testid="cleanup-stage-5-gate-list"
        >
          <table class="text-sm">
            <thead
              ><tr
                ><th class="pr-4 text-left">Field</th><th class="pr-4">Right</th><th class="pr-4"
                  >Found</th
                ><th>Books</th></tr
              ></thead
            >
            <tbody>
              {#each gate as r (r.field)}
                <tr>
                  <td class="pr-4">{r.name}{r.paused ? ' · paused' : ''}</td>
                  <td class="pr-4 text-right">{r.right}</td>
                  <td class="pr-4 text-right">{r.found}</td>
                  <td class="text-right">{n(r.books)}</td>
                </tr>
              {/each}
            </tbody>
          </table>
          {#each below as line}
            <p class="text-sm">{line}</p>
          {/each}
        </StepList>
      </StepBlock>

      <StepBlock title="Can it be trusted?">
        <StepCheck
          ok={below.length === 0}
          text={below.length
            ? `On the labeled books: ${below.join('; ')}`
            : `On the labeled books: ${gate
                .map((r) => `${r.name.toLowerCase()} ${r.right} right`)
                .join(', ')}.`}
        />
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

  {#if stage.mode !== 'off' && status}
    {#if done}
      <StepBlock title="Run it again">
        <StepTool
          title="Run again over every book"
          what="Decides every book again. Only books with no stored answer are sent to the models. New books never need this: the daily run does it for them."
        >
          <button class="c-btn c-btn-secondary c-btn-sm" on:click={() => analyseAgain(5)}>
            Decide again
          </button>
        </StepTool>
      </StepBlock>
    {/if}
  {/if}

  <details class="text-sm">
    <summary class="cursor-pointer"
      >Every number of this step{#if stage.mode !== 'off' && status && tech.length > 0}{' '}({n(
          tech.length
        )}){/if}</summary
    >
    {#each FACTS as fact}<p class="mt-1">{fact}</p>{/each}
    {#if stage.mode !== 'off' && status}
      {#each tech as line (line.text)}
        <p class="mt-1" data-testid={line.testid || undefined}>{line.text}</p>
      {/each}
    {/if}
  </details>
</div>
