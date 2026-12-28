<script lang="ts">
  /**
   * @license BSD-3-Clause
   * Copyright (c) 2026, ッツ Reader Authors
   * All rights reserved.
   */

  /**
   * One list of a step's panel whose rows are that step's own records (the prototype's lists of
   * kind `copies` and `changes` of “Identical files”, “Same text in other files” and “Details
   * from the book’s own file”): the copies or changes in one state, 20 to a page, with the
   * filters the server takes (the field, and written automatically / for review). With `spot`
   * it is “A random 30 …, to check by eye”: 30 drawn by the server, and a link for 30 others.
   */
  import { onMount } from 'svelte';
  import type { CleanupApi, Proposal } from '$lib/cleanup/cleanup-api';
  import { FIELDS, fieldLabel } from '$lib/cleanup/stage2-text';
  import CopyRow from './cleanup-copy-row.svelte';
  import FieldRow from './cleanup-field-row.svelte';
  import StepHint from './step/step-hint.svelte';
  import StepList from './step/step-list.svelte';
  import StepListView from './step/step-list-view.svelte';

  export let api: CleanupApi;
  /** The step's number on the server: 1, 2 or 3. */
  export let stage: 1 | 2 | 3;
  /** The records' state: applied, proposed, undone, skipped. */
  export let state = 'applied';
  export let name: string;
  /** The step's name, for the opened list's subtitle. */
  export let step = '';
  /** 30 drawn at random from what the step did. */
  export let spot = false;
  /** Days a removed copy is kept in the safety folder; null: not known. */
  export let keepDays: number | null = null;
  export let testid = '';

  const PAGE = 20;
  /** What the open list's search box asks for ('' = the whole list). */
  let finding = '';
  const CHIPS =
    stage === 2 && !spot
      ? [
          [
            { id: '', label: 'All fields' },
            ...FIELDS.map((f) => ({ id: f, label: fieldLabel(f) }))
          ],
          [
            { id: '', label: 'Both kinds' },
            { id: 'auto', label: 'Written automatically' },
            { id: 'review', label: 'For review' }
          ]
        ]
      : [];

  let picked: string[] = CHIPS.map((r) => r[0].id);
  /** The list's own count (every field, both kinds): the number its row shows. */
  let count: number | null = null;
  let total: number | null = null;
  let offset = 0;
  let items: Proposal[] = [];
  let error = '';
  let asked = 0;

  $: library = api.libraryId;

  async function load(at = 0) {
    const mine = ++asked;
    error = '';
    try {
      if (spot) {
        const r = await api.spotCheck(stage);
        if (mine !== asked) return;
        items = r.items;
        total = r.items.length;
        count = r.items.length;
        offset = 0;
        return;
      }
      const filtered = picked.some(Boolean);
      const r = await api.finding(finding).proposals(stage, state, at, PAGE, {
        field: picked[0] ?? '',
        class: picked[1] ?? ''
      });
      if (mine !== asked) return;
      items = r.items;
      total = r.total;
      offset = at;
      if (!filtered && !finding) count = r.total;
    } catch (err) {
      if (mine === asked) error = (err as Error).message;
    }
  }

  onMount(() => void load());
</script>

<StepList
  {name}
  count={error && count === null ? null : count}
  {step}
  {testid}
  on:open={() => void load(offset)}
>
  {#if spot}
    <StepHint>
      {stage === 2
        ? '30 of the changes this step wrote, drawn at random.'
        : '30 of the copies this step removed, drawn at random.'}
      <button type="button" class="c-link" on:click={() => void load()}>Show 30 others</button>
    </StepHint>
  {/if}
  <StepListView
    chips={CHIPS}
    bind:picked
    {total}
    {offset}
    pageSize={spot ? 30 : PAGE}
    {error}
    emptyText={spot
      ? stage === 2
        ? 'Nothing written yet.'
        : 'Nothing removed yet.'
      : 'This list is empty right now.'}
    search={spot
      ? null
      : (q) => {
          finding = q;
          return load(0);
        }}
    on:pick={() => {
      total = null;
      void load(0);
    }}
    on:page={(e) => void load(e.detail)}
  >
    {#each items as item (item.id)}
      {#if stage === 2}
        <FieldRow {item} {library} plain />
      {:else}
        <CopyRow {item} {library} {keepDays} />
      {/if}
    {/each}
  </StepListView>
</StepList>
