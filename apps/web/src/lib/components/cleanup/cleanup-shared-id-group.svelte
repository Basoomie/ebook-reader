<script lang="ts">
  /**
   * @license BSD-3-Clause
   * Copyright (c) 2026, ッツ Reader Authors
   * All rights reserved.
   */

  /** One id held by several books: the id (its record's page), the record's titles, each book. */
  import {
    SID_HOW_LABELS,
    keyLabel,
    recordUrl,
    sidSeriesText,
    type SidGroup
  } from '$lib/cleanup/shared-ids-text';

  export let g: SidGroup;
  /** The book the spot check asks about (its row is marked). */
  export let focus: string | null = null;

  $: url = recordUrl(g.key, g.value);
</script>

<div class="flex flex-col gap-1 text-sm" data-testid="sid-group">
  <div>
    <b>{keyLabel(g.key)}</b>
    {#if url}<a class="underline" href={url} target="_blank" rel="noreferrer noopener">{g.value}</a
      >{:else}{g.value}{/if}
    {#if g.how}<span class="text-c-muted"> · from {SID_HOW_LABELS[g.how]}</span>{/if}
  </div>
  {#if g.record}
    <div class="text-c-muted">
      Its record: {g.record.length ? g.record.join(' / ') : 'no such book'}
    </div>
  {/if}
  {#if g.why}<div class="text-c-muted">{g.why}</div>{/if}
  <ul class="flex flex-col gap-0.5">
    {#each g.books as b (b.uuid)}
      <li class={focus === b.uuid ? 'font-bold' : ''}>
        {#if g.outcome === 'settled'}<span>{b.keeps ? 'Keeps it:' : 'Loses it:'}</span>{/if}
        {b.title ?? '(not in the library now)'}
        {#if sidSeriesText(b)}<span class="text-c-muted"> · {sidSeriesText(b)}</span>{/if}
        {#if b.calibreId !== null}<span class="text-c-muted"> · Calibre {b.calibreId}</span>{/if}
        {#if b.proposal}<span class="text-c-muted"> · {b.proposal}</span>{/if}
      </li>
    {/each}
  </ul>
  {#if g.elsewhere.length}
    <div class="text-c-muted">
      The record is: {g.elsewhere
        .map((b) => `${b.title ?? '?'}${b.calibreId !== null ? ` (Calibre ${b.calibreId})` : ''}`)
        .join(', ')}
    </div>
  {/if}
</div>
