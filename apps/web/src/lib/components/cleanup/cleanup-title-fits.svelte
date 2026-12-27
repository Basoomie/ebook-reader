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
  import { onMount } from 'svelte';
  import type { CleanupApi, TitleFit } from '$lib/cleanup/cleanup-api';
  import { n } from '$lib/cleanup/cleanup-text';
  import StepChange from './step/step-change.svelte';
  import StepHint from './step/step-hint.svelte';
  import StepListView from './step/step-list-view.svelte';

  export let api: CleanupApi;
  /** The line under the panel's title (read by the panel). */
  export let subtitle = '';

  const PAGE = 20;
  let offset = 0;
  let total: number | null = null;
  let items: TitleFit[] = [];
  let error = '';

  /** How the title was shortened, from the rules the server names (else the plain word). */
  function how(t: TitleFit): string {
    if (t.step === 'cut') return 'Cut with …';
    const rules = (t.rules ?? []).join(' ').toLowerCase();
    if (rules.includes('subtitle')) return 'Shortened: subtitle dropped';
    if (rules.includes('label') || rules.includes('bracket')) return 'Shortened: label dropped';
    return 'Shortened';
  }
  const STAGE: Record<number, string> = {
    0: 'when the book was added',
    2: 'by details from the book’s own file',
    4: 'by details from the stores',
    5: 'with the genres and tags'
  };
  const STATE: Record<string, string> = {
    proposed: 'not written yet',
    queued: 'being written',
    applied: '',
    undone: 'undone',
    skipped: 'not written',
    kept: 'kept as is',
    new: 'not added yet',
    pending: 'not added yet',
    waiting: 'not added yet',
    added: ''
  };
  const source = (t: TitleFit) =>
    [
      STAGE[t.stage] ?? '',
      STATE[t.state] ?? t.state,
      t.now && t.now !== t.written && t.state === 'applied' ? `now in Calibre: ${t.now}` : ''
    ]
      .filter(Boolean)
      .join(' · ');

  async function load(at = 0) {
    error = '';
    try {
      const r = await api.titleFits(at, PAGE);
      items = r.items;
      total = r.total;
      offset = at;
    } catch (err) {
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
  on:page={(e) => void load(e.detail)}
>
  {#each items as t (t.id)}
    <StepChange
      book={{ title: t.written, library: api.libraryId, calibreId: t.calibreId }}
      field={how(t)}
      text="Was: {t.original}"
      source={source(t)}
    />
  {/each}
</StepListView>
