<script lang="ts">
  /**
   * @license BSD-3-Clause
   * Copyright (c) 2026, ッツ Reader Authors
   * All rights reserved.
   */

  /**
   * "Same recording twice?": copies of one recording side by side, as a panel shows them. With
   * `ask` it is the question of "Needs you" (the prototype's `DEC.adup`): keep only one copy, or
   * all of them; a choice is only recorded and can be changed. With `only` it is one of the
   * step's lists (proven copies as "Stays" / "Not needed", different recordings, files left out,
   * the check on the labeled pairs). Every copy can play a few seconds from its start and its
   * end; while the book cleanup uses the disk the clip waits and tries again. A copy
   * that is a book of the library shows its Audiobookshelf cover; one that is only in the
   * downloads shows "No cover yet".
   */
  import { newestOnly } from '$lib/cleanup/list-find';
  import { onDestroy } from 'svelte';
  import type {
    AudioDupCopy,
    AudioDupDifferent,
    AudioDupGroup,
    AudioGateResult,
    CleanupApi
  } from '$lib/cleanup/cleanup-api';
  import {
    ASK_CARRIED,
    ASK_HINT,
    copyLines,
    copyTitle,
    dupChoices,
    dupChosen,
    dupSide,
    ordinal
  } from '$lib/cleanup/audio-ask-text';
  import { TEST_LABELS, decisionText, pairCopies, scoresLine } from '$lib/cleanup/audio-dup-text';
  import { plainWords, wherePlain } from '$lib/cleanup/audio-text';
  import { n } from '$lib/cleanup/cleanup-text';
  import GateTable from './cleanup-gate-table.svelte';
  import StepFile from './step/step-file.svelte';
  import StepHint from './step/step-hint.svelte';
  import StepListView from './step/step-list-view.svelte';
  import StepPair from './step/step-pair.svelte';
  import StepQuestion from './step/step-question.svelte';

  export let api: CleanupApi;
  /** Changes when the step finishes or starts again: the list is read again. */
  export let analysis = '';
  /** One of the step's lists. */
  export let only: string | null = null;
  /** The question of "Needs you". */
  export let ask = false;
  /** The step's check on the labeled pairs, for the list `gate`. */
  export let gate: AudioGateResult | null = null;
  /** The audiobook library the copies are of (their covers are asked for there). */
  export let library = 'japanese';

  const PAGE = 20;
  /** What the open list's search box asks for ('' = the whole list). */
  let finding = '';
  const newest = newestOnly();
  const RETRY_MS = 15_000;

  $: list = ask ? 'review' : (only ?? 'auto');
  let total: number | null = null;
  let offset = 0;
  let groups: AudioDupGroup[] = [];
  let different: AudioDupDifferent[] = [];
  let excluded: AudioDupCopy[] = [];
  let gateRows: AudioGateResult['misses'] = [];
  let error = '';
  let busy = false;
  let loadedFor: string | null = null;

  /** The clip playing or waiting: copy id + end. */
  let clipKey = '';
  let clipUrl = '';
  let clipWaiting = false;
  let clipError = '';
  let retry: ReturnType<typeof setTimeout> | undefined;

  $: if (analysis !== loadedFor) {
    loadedFor = analysis;
    void load(0);
  }

  onDestroy(() => {
    clearTimeout(retry);
    if (clipUrl) URL.revokeObjectURL(clipUrl);
  });

  async function load(at: number) {
    const fresh = newest();
    error = '';
    if (list === 'gate') {
      // The check's panel is its table (the prototype); a pair is listed only when it came out wrong.
      gateRows = (gate?.misses ?? []).filter((m) => !m.ok);
      total = gateRows.length;
      offset = 0;
      return;
    }
    try {
      const r = await api.finding(finding).audioDups(list, at, PAGE);
      if (!fresh()) return;
      offset = at;
      groups = [];
      different = [];
      excluded = [];
      gateRows = [];
      if (list === 'different') different = r.items as unknown as AudioDupDifferent[];
      else if (list === 'excluded') excluded = r.items as unknown as AudioDupCopy[];
      else groups = r.items as unknown as AudioDupGroup[];
      total = r.total;
    } catch (err) {
      if (!fresh()) return;
      error = (err as Error).message;
    }
  }

  async function decide(g: AudioDupGroup, decision: string) {
    busy = true;
    error = '';
    try {
      await api.decideAudioDup(g.id, decision);
      await load(offset);
    } catch (err) {
      error = (err as Error).message;
    } finally {
      busy = false;
    }
  }

  async function play(copy: AudioDupCopy, at: 'start' | 'end') {
    clearTimeout(retry);
    const key = `${copy.id}:${at}`;
    clipKey = key;
    clipError = '';
    clipWaiting = false;
    try {
      const blob = await api.audioClip(copy.id, at);
      if (clipKey !== key) return;
      if (!blob) {
        clipWaiting = true;
        retry = setTimeout(() => void play(copy, at), RETRY_MS);
        return;
      }
      if (clipUrl) URL.revokeObjectURL(clipUrl);
      clipUrl = URL.createObjectURL(blob);
    } catch (err) {
      if (clipKey === key) clipError = (err as Error).message;
    }
  }

  function stopClip() {
    clearTimeout(retry);
    clipKey = '';
    clipWaiting = false;
    clipError = '';
    if (clipUrl) URL.revokeObjectURL(clipUrl);
    clipUrl = '';
  }

  const coverOf = (c: AudioDupCopy) => (c.absFolder ? { library, folder: c.absFolder } : null);
  const sidesOf = (g: AudioDupGroup) =>
    g.copies.map((c, i) => ({
      side: dupSide(g, c, i),
      title: copyTitle(c),
      lines: copyLines(c),
      audio: coverOf(c)
    }));
  /** Why the group is here: the reason, what was heard, and the choice or the rule that decided. */
  const whyOf = (g: AudioDupGroup, withDecision: boolean) =>
    [
      g.reviewReason ?? '',
      ...g.pairs
        .filter((p) => p.scores)
        .map((p) => `${pairCopies(g, p)}${scoresLine(p)}${p.detail ? ` · ${p.detail}` : ''}`),
      withDecision ? (decisionText(g) ?? '') : ''
    ]
      .filter(Boolean)
      .map(plainWords)
      .join(' ');
  const differentWhy = (d: AudioDupDifferent) =>
    scoresLine({
      a_id: 0,
      b_id: 0,
      test: d.test,
      verdict: d.verdict,
      fp_verdict: null,
      length_diff: d.lengthDiff,
      detail: d.detail,
      scores: d.scores
    });

  $: gateTable = gate
    ? [
        {
          label: 'Same recording, or not',
          right: `${n(gate.sameCorrect)} of ${n(gate.sameChecked)}`,
          bar: 'every pair',
          ok: gate.sameCorrect === gate.sameChecked
        },
        {
          label: 'Which copy is the best',
          right: `${n(gate.bestCorrect)} of ${n(gate.bestChecked)}`,
          bar: 'every pair',
          ok: gate.bestCorrect === gate.bestChecked
        }
      ]
    : [];
</script>

{#if ask}
  <StepHint>{ASK_HINT.a3} {ASK_CARRIED}</StepHint>
{:else if list === 'gate' && gate && !gate.error}
  <GateTable
    rows={gateTable}
    hint="Labeled pairs are pairs of recordings whose right answer was checked by hand. The step must get every one of them right; until it does, the daily run stops at this step."
    testid="audio-gate-table"
  />
{/if}

{#if clipKey}
  <div class="ad-clip" data-testid="audio-clip">
    {#if clipWaiting}
      <span data-testid="audio-clip-waiting"
        >Waiting: the book cleanup is using the disk. The clip plays when it is free.</span
      >
    {:else if clipError}
      <span role="alert">{clipError}</span>
    {:else if clipUrl}
      <!-- svelte-ignore a11y-media-has-caption -->
      <audio src={clipUrl} controls autoplay data-testid="audio-clip-player" />
    {:else}
      <span>Cutting the clip…</span>
    {/if}
    <button class="c-btn c-btn-ghost c-btn-sm" on:click={stopClip}>Close</button>
  </div>
{/if}

{#if list !== 'gate' || gateRows.length}
  <StepListView
    {total}
    {offset}
    pageSize={PAGE}
    {error}
    emptyText={ask ? 'Nothing waits for you here.' : 'This list is empty right now.'}
    testid="audio-dups"
    searchBy={list === 'excluded' ? 'files' : 'books'}
    search={list === 'gate'
      ? null
      : (q) => {
          finding = q;
          return load(0);
        }}
    on:page={(e) => void load(e.detail)}
  >
    {#each groups as g (g.id)}
      {#if g.outcome === 'review'}
        <StepQuestion
          sides={sidesOf(g)}
          why={whyOf(g, false)}
          choices={dupChoices(g)}
          chosen={dupChosen(g)}
          {busy}
          testid="audio-dup-group"
          on:choose={(e) => decide(g, e.detail)}
          on:change={() => decide(g, 'clear')}
        >
          {#each g.copies as c, i (c.id)}
            <button
              class="c-btn c-btn-ghost c-btn-sm"
              on:click={() => play(c, 'start')}
              data-testid="audio-dup-play-start"
              >Play the start{g.copies.length > 1 ? `: ${ordinal(i)}` : ''}</button
            >
            <button
              class="c-btn c-btn-ghost c-btn-sm"
              on:click={() => play(c, 'end')}
              data-testid="audio-dup-play-end"
              >Play the end{g.copies.length > 1 ? `: ${ordinal(i)}` : ''}</button
            >
          {/each}
        </StepQuestion>
      {:else}
        <StepPair sides={sidesOf(g)} why={whyOf(g, true)} testid="audio-dup-group">
          {#each g.copies as c, i (c.id)}
            <button
              class="c-btn c-btn-ghost c-btn-sm"
              on:click={() => play(c, 'start')}
              data-testid="audio-dup-play-start"
              >Play the start{g.copies.length > 1 ? `: ${ordinal(i)}` : ''}</button
            >
            <button
              class="c-btn c-btn-ghost c-btn-sm"
              on:click={() => play(c, 'end')}
              data-testid="audio-dup-play-end"
              >Play the end{g.copies.length > 1 ? `: ${ordinal(i)}` : ''}</button
            >
          {/each}
        </StepPair>
      {/if}
    {/each}
    {#each different as d (d.id)}
      <StepPair
        sides={d.copies.map((c, i) => ({
          side: i === 0 ? 'One recording' : 'Another recording',
          title: copyTitle(c),
          lines: copyLines(c),
          audio: coverOf(c)
        }))}
        lead="Different recordings"
        why="({TEST_LABELS[d.test] ?? d.test}). {differentWhy(d)}"
        testid="audio-dup-different"
      />
    {/each}
    {#each excluded as c (c.id)}
      <StepFile
        path
        name={c.paths[0] ? wherePlain(c.paths[0]) : c.name}
        lines={[...c.paths.slice(1).map(wherePlain), plainWords(c.excluded)]}
      />
    {/each}
    {#each gateRows as r (r.n)}
      <StepFile
        name="✗ Labeled pair {r.n}"
        lines={[`Labeled “${r.expected}”, came out “${r.got}”`, plainWords(r.note)]}
      />
    {/each}
  </StepListView>
{/if}

<style>
  .ad-clip {
    display: flex;
    flex-wrap: wrap;
    align-items: center;
    gap: 8px;
    margin-bottom: 10px;
    border: var(--c-border-width) solid var(--c-line);
    border-radius: 10px;
    padding: 10px 12px;
    background: var(--c-raised);
    font-size: 14px;
  }
</style>
