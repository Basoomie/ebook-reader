<script lang="ts">
  /**
   * @license BSD-3-Clause
   * Copyright (c) 2026, ッツ Reader Authors
   * All rights reserved.
   */

  /**
   * What "See them ›" on one of the daily run's four tiles opens (the prototype's `tilePanel`):
   * that run's own books, never the lists of every run. The rows are asked for with the run's
   * id; a copy is the new file beside the library book it equals.
   */
  import { onMount } from 'svelte';
  import { TILE_PANELS, pageAcross } from '$lib/cleanup/arrivals-text';
  import type { CleanupApi, CopyReason } from '$lib/cleanup/cleanup-api';
  import ReasonChips from './cleanup-reason-chips.svelte';
  import Rows from './cleanup-arrivals-rows.svelte';
  import StepHint from './step/step-hint.svelte';
  import StepListView from './step/step-list-view.svelte';

  export let api: CleanupApi;
  /** The library the page is of (its books’ covers are asked for there). */
  export let libraryId: string | null = api.libraryId;
  /** added, copies, look or failed. */
  export let tile: string;
  /** The run the tile counts. */
  export let runId: number;
  /** The library's copies are told by their pictures. */
  export let pictures = false;

  const PAGE = 20;
  /** What the open list's search box asks for ('' = the whole list). */
  let finding = '';
  $: def = TILE_PANELS[tile];

  let total: number | null = null;
  let offset = 0;
  let items: Record<string, unknown>[] = [];
  let error = '';
  /** The server is older than this page: it answers every run's rows, which are not this run's. */
  let unknown = false;
  let asked = 0;
  /** Copies only: the reasons with their counts, and the one shown ('' = all). */
  let reasons: CopyReason[] = [];
  let reason = '';

  async function load(at = 0) {
    const mine = ++asked;
    error = '';
    try {
      // The copies are one list, so a chip can filter and count them all.
      const copies =
        tile === 'copies'
          ? await api.finding(finding).arrivalsList('copies', at, PAGE, { run: runId, reason })
          : null;
      const r =
        copies ??
        (await pageAcross(def.lists, at, PAGE, (list, o, l) =>
          api.finding(finding).arrivalsList(list, o, l, { run: runId })
        ));
      if (mine !== asked) return;
      reasons = copies?.reasons ?? [];
      if (r.items.some((it) => it.run_id !== undefined && Number(it.run_id) !== runId)) {
        unknown = true;
        return;
      }
      items = r.items;
      total = r.total;
      offset = at;
    } catch (err) {
      if (mine === asked) error = (err as Error).message;
    }
  }

  onMount(() => void load());
</script>

<StepHint>{def.what}</StepHint>
{#if unknown}
  <p class="c-notice" data-testid="arrivals-tile-unknown">
    The library server is older than this page and can’t list one run’s own books yet.
  </p>
{:else}
  <ReasonChips
    {reasons}
    chosen={reason}
    on:choose={(e) => {
      reason = e.detail;
      void load();
    }}
  />
  <StepListView
    {total}
    {offset}
    pageSize={PAGE}
    {error}
    emptyText={def.empty}
    testid="arrivals-tile-{tile}"
    search={(q) => {
      finding = q;
      return load();
    }}
    on:page={(e) => void load(e.detail)}
  >
    <Rows id={def.lists[0]} {items} {libraryId} {pictures} tile />
  </StepListView>
  {#if tile === 'look' && total}
    <StepHint>Decide them under <b>Needs you</b>, in “New books to look at”.</StepHint>
  {/if}
{/if}
