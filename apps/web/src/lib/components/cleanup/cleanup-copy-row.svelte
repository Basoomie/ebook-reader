<script lang="ts">
  /**
   * @license BSD-3-Clause
   * Copyright (c) 2026, ッツ Reader Authors
   * All rights reserved.
   */

  /**
   * One removed (or to-be-removed) copy beside the copy that stays (WP20a). A row that is not
   * a removal (a held move, a held book without an EPUB) says what it proposes instead.
   */
  import type { Proposal } from '$lib/cleanup/cleanup-api';
  import {
    copyEvidence,
    handoffText,
    heldRowLines,
    itemStateText,
    restoreText,
    rowKind,
    rowTitle,
    ruleText,
    tagsMoving,
    tagsText
  } from '$lib/cleanup/cleanup-text';
  import { formatWhen } from '$lib/notes/notes-format';
  import { classText, pct } from '$lib/cleanup/stage3-text';

  export let item: Proposal;
  /** A batch item's own state (else the proposal's). */
  export let state: string | null = null;
  /** The row's step when the item doesn't carry it (a batch's items). */
  export let stage: number | undefined = undefined;

  $: ev = copyEvidence(item);
  $: kind = rowKind(item, stage ?? item.stage);
  $: held = kind === 'move' || kind === 'format' ? heldRowLines(item, kind) : [];
  $: shown = state ?? item.state;
  $: waits = shown === 'proposed' && item.class === 'review';
</script>

<li class="c-tile flex flex-col gap-2 rounded p-3 text-sm" data-testid="cleanup-copy">
  {#if ev}
    <div class="flex flex-wrap items-baseline justify-between gap-2">
      <span class="font-bold">{ev.removed.title}</span>
      <span class="c-count">{itemStateText(state ?? item.state)}</span>
    </div>
    <div class="grid gap-2 sm:grid-cols-2">
      <div>
        <div class="font-medium">Removed copy · Calibre #{ev.removed.calibreId}</div>
        <div class="text-c-muted">
          Tags: {tagsText(ev.removed.tags)} · {ev.removed.formats.join(', ')}
          {#if ev.removed.addedAt}· added {formatWhen(ev.removed.addedAt)}{/if}
        </div>
      </div>
      <div>
        <div class="font-medium">Stays · Calibre #{ev.kept.calibreId}</div>
        <div class="text-c-muted">
          Tags: {tagsText(ev.kept.tags)} · {ev.kept.formats.join(', ')}
          {#if ev.kept.addedAt}· added {formatWhen(ev.kept.addedAt)}{/if}
        </div>
      </div>
    </div>
    <div class="text-c-muted">
      {#if ev.rule === 'stage3' && ev.stage3}
        {classText(ev.stage3.class, ev.stage3.basis ?? null)}: {pct(ev.stage3.removedInKept)} of the
        removed copy’s {ev.stage3.basis === 'pictures' ? 'pages are' : 'text is'} in the copy that stays,
        {pct(ev.stage3.keptInRemoved)} the other way.
        {ev.stage3.byUser
          ? 'You chose this copy to go.'
          : ev.stage3.decidedBy === 'claude'
            ? `Decided in the review: ${ev.stage3.decisionNote ?? ''}`
            : (ev.stage3.best?.reason ?? '')}{ev.setSize > 2 ? ` ${ev.setSize} copies in all.` : ''}
      {:else}
        Identical files ({ruleText(item)}{ev.setSize > 2 ? `; ${ev.setSize} copies in all` : ''}).
      {/if}
      {#if ev.removed.extraFormats?.length}
        Also has {ev.removed.extraFormats.join(', ')}, kept in the quarantine.
      {/if}
      {#if tagsMoving(item).length}
        Your tags {tagsMoving(item).join(', ')}
        {item.state === 'undone'
          ? 'were taken off the copy that stays again'
          : 'go to the copy that stays'}.
      {/if}
      {#if handoffText(item)}{handoffText(item)}{/if}
      {#if restoreText(item.restore_method)}{restoreText(item.restore_method)}{/if}
      {#if item.detail}<span class="font-bold">{item.detail}</span>
      {:else if item.state === 'skipped' && item.review_reason}
        <span class="font-bold" data-testid="cleanup-skip-reason"
          >Skipped: {item.review_reason}.</span
        >
      {/if}
    </div>
  {:else}
    <div class="flex flex-wrap items-baseline justify-between gap-2">
      <span class="break-all font-bold">{rowTitle(item)}</span>
      {#if waits}
        <span class="c-count">Waiting for your answer</span>
      {:else if shown && shown !== 'proposed'}
        <span class="c-count">{itemStateText(shown)}</span>
      {/if}
    </div>
    <div class="text-c-muted">Calibre #{item.calibre_id}</div>
    {#each held as line}<div>{line}</div>{/each}
    {#if item.detail}<div class="font-bold">{item.detail}</div>
    {:else if item.review_reason}<div class="text-c-muted">{item.review_reason}</div>{/if}
    {#if kind === 'bare'}
      <div class="text-c-muted" data-testid="cleanup-row-bare">
        The server sent nothing else about this row.
      </div>
    {/if}
  {/if}
</li>
