<script lang="ts">
  /**
   * @license BSD-3-Clause
   * Copyright (c) 2026, ッツ Reader Authors
   * All rights reserved.
   */

  /**
   * One removed (or to-be-removed) copy beside the copy that stays (the prototype's
   * `ROWS.copies`): both books with their covers, then why this copy goes and what happens to
   * it. A row that is not a removal (a held move, a held book without an EPUB) is the book with
   * what it proposes. Buttons (Apply / Keep as is) go in the slot.
   */
  import type { CopyEvidence, Proposal } from '$lib/cleanup/cleanup-api';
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
  import StepBook from './step/step-book.svelte';
  import StepPair from './step/step-pair.svelte';

  export let item: Proposal;
  /** A batch item's own state (else the proposal's). */
  export let state: string | null = null;
  /** The row's step when the item doesn't carry it (a batch's items). */
  export let stage: number | undefined = undefined;
  /** The reader library the books are of (their covers). */
  export let library: string | null = null;
  /** Days a removed copy is kept in the safety folder (the server's setting); null: not known. */
  export let keepDays: number | null = null;
  /** The row was answered here: it no longer waits. */
  export let answered = false;
  export let testid = 'cleanup-copy';

  $: ev = copyEvidence(item);
  $: kind = rowKind(item, stage ?? item.stage);
  $: held = kind === 'move' || kind === 'format' ? heldRowLines(item, kind) : [];
  $: shown = state ?? item.state;
  $: waits = !answered && shown === 'proposed' && item.class === 'review';

  const side = (c: CopyEvidence, title: string, label: string) => ({
    side: label,
    title,
    lines: [
      `Tags: ${tagsText(c.tags)}`,
      [c.formats.join(', '), c.addedAt ? `added ${formatWhen(c.addedAt)}` : '']
        .filter(Boolean)
        .join(' · ')
    ],
    library,
    calibreId: c.calibreId
  });
  $: sides = ev
    ? [
        side(ev.removed, ev.removed.title, 'Removed copy'),
        side(ev.kept, ev.kept.title || ev.removed.title, 'Stays')
      ]
    : [];

  /** A reason the server sends as a clause ("the older record stays"), as a sentence. */
  const sentence = (text: string) =>
    text.charAt(0).toUpperCase() + text.slice(1) + (/[.!?。]$/.test(text) ? '' : '.');

  /**
   * Why a copy was skipped. Calibre's own program answers a failure with its whole error text
   * (file names and lines of its code): the row says it in plain words and keeps the last line,
   * which names the cause.
   */
  function skipText(reason: string): string {
    const failed = /^calibredb (\w+) failed/.exec(reason);
    if (!failed) return `Skipped: ${reason}.`;
    const last =
      reason
        .split(/\r?\n| {2,}/)
        .pop()
        ?.trim() ?? '';
    const cause = last.length > 160 ? `…${last.slice(-160)}` : last;
    return `Skipped: Calibre could not ${failed[1] === 'remove' ? 'remove this copy' : 'do this'}. Calibre’s answer: ${cause}`;
  }

  function whyOf(p: Proposal): string {
    const e = copyEvidence(p);
    if (!e) return '';
    const out: string[] = [];
    const many = e.setSize > 2 ? ` ${e.setSize} copies in all.` : '';
    if (e.rule === 'stage3' && e.stage3) {
      const s = e.stage3;
      out.push(
        `${classText(s.class, s.basis ?? null)}: ${pct(s.removedInKept)} of the removed copy’s ${s.basis === 'pictures' ? 'pages are' : 'text is'} in the copy that stays, ${pct(s.keptInRemoved)} the other way.`
      );
      const who = s.byUser
        ? 'You chose this copy to go.'
        : s.decidedBy === 'claude'
          ? `Decided in the review: ${s.decisionNote ?? ''}`
          : (s.best?.reason ?? '');
      if (who.trim()) out.push(sentence(who.trim()));
      if (many) out.push(many.trim());
    } else {
      out.push(
        `Identical files, byte for byte. ${ruleText(p) === 'kept: more of your tags' ? 'The copy with more of your tags stays.' : 'The older record stays.'}${many}`
      );
    }
    if (e.removed.extraFormats?.length)
      out.push(`Also has ${e.removed.extraFormats.join(', ')}, kept in the safety folder.`);
    if (tagsMoving(p).length)
      out.push(
        `Your tags ${tagsMoving(p).join(', ')} ${p.state === 'undone' ? 'were taken off the copy that stays again' : 'go to the copy that stays'}.`
      );
    const handoff = handoffText(p);
    if (handoff) out.push(handoff);
    const restore = restoreText(p.restore_method);
    if (restore) out.push(restore);
    if (shown !== 'undone' && shown !== 'skipped' && shown !== 'kept')
      out.push(
        keepDays
          ? `The removed copy is kept in the safety folder for ${keepDays} days.`
          : 'The removed copy is kept in the safety folder for a while.'
      );
    return out.join(' ');
  }
  $: why = whyOf(item);
  $: note = item.detail
    ? item.detail
    : item.state === 'skipped' && item.review_reason
      ? skipText(item.review_reason)
      : '';
  /** A state the list's name does not already say (a batch's items, Review). */
  $: lead = shown && !['proposed', 'applied'].includes(shown) ? `${itemStateText(shown)}.` : '';
</script>

{#if ev}
  {#if $$slots.default}
    <StepPair {sides} {lead} {testid}>
      <svelte:fragment slot="why"
        >{why}{#if note}{' '}<b data-testid="cleanup-skip-reason">{note}</b>{/if}</svelte:fragment
      >
      <slot />
    </StepPair>
  {:else}
    <StepPair {sides} {lead} {testid}>
      <svelte:fragment slot="why"
        >{why}{#if note}{' '}<b data-testid="cleanup-skip-reason">{note}</b>{/if}</svelte:fragment
      >
    </StepPair>
  {/if}
{:else}
  <StepBook
    card
    title={rowTitle(item)}
    lines={[
      waits ? 'Waiting for your answer' : shown && shown !== 'proposed' ? itemStateText(shown) : '',
      ...held,
      item.detail ?? item.review_reason ?? '',
      kind === 'bare' ? 'The server sent nothing else about this row.' : ''
    ]}
    {library}
    calibreId={item.calibre_id}
    {testid}
  >
    <slot />
  </StepBook>
{/if}
