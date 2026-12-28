<script lang="ts">
  /**
   * @license BSD-3-Clause
   * Copyright (c) 2026, ッツ Reader Authors
   * All rights reserved.
   */

  /**
   * “Shortened titles” (the prototype's `SAFE.titles`): every title the cleanup shortened or cut
   * because Calibre's folder names take at most 255 bytes, one row each: the book with its
   * cover, how it was shortened, the title as it was, and which step wrote it. To correct one,
   * edit it in Calibre: a later step never replaces a title changed by hand.
   */
  import { newestOnly } from '$lib/cleanup/list-find';
  import { onMount } from 'svelte';
  import type { CleanupApi, TitleFit } from '$lib/cleanup/cleanup-api';
  import { n } from '$lib/cleanup/cleanup-text';
  import { titleFitBy, titleFitHow } from '$lib/cleanup/safety-text';
  import StepChange from './step/step-change.svelte';
  import StepHint from './step/step-hint.svelte';
  import StepListView from './step/step-list-view.svelte';

  export let api: CleanupApi;
  /** The line under the panel's title (read by the panel). */
  export let subtitle = '';

  const PAGE = 20;
  /** What the open list's search box asks for ('' = the whole list). */
  let finding = '';
  const newest = newestOnly();
  let offset = 0;
  let total: number | null = null;
  let items: TitleFit[] = [];
  let error = '';

  /** Which step shortened it, where that change stands, and Calibre's title when it differs now. */
  const source = (t: TitleFit) =>
    [
      titleFitBy(t),
      t.now && t.now !== t.written && t.state === 'applied' ? `now in Calibre: ${t.now}` : ''
    ]
      .filter(Boolean)
      .join(' · ');

  async function load(at = 0) {
    const fresh = newest();
    error = '';
    try {
      const r = await api.finding(finding).titleFits(at, PAGE);
      if (!fresh()) return;
      items = r.items;
      total = r.total;
      offset = at;
    } catch (err) {
      if (!fresh()) return;
      error = (err as Error).message;
    }
  }
  onMount(() => void load());

  $: subtitle = total === null ? '' : `${n(total)} ${total === 1 ? 'title' : 'titles'}`;
</script>

<StepHint>
  Calibre names a book’s folder after its title, and a folder name may be 255 bytes at most. A
  longer title had its subtitle or label dropped, or was cut with “…”. The full title is kept here.
</StepHint>
<StepListView
  {total}
  {offset}
  pageSize={PAGE}
  {error}
  emptyTitle="None"
  emptyText="No title of this library had to be shortened."
  testid="cleanup-title-fits-list"
  search={(q) => {
    finding = q;
    return load();
  }}
  on:page={(e) => void load(e.detail)}
>
  {#each items as t (t.id)}
    <StepChange
      book={{ title: t.written, library: api.libraryId, calibreId: t.calibreId }}
      field={titleFitHow(t)}
      lead="Was: "
      now={t.original}
      source={source(t)}
    />
  {/each}
</StepListView>
