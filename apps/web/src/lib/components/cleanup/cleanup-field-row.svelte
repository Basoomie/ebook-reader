<script lang="ts">
  /**
   * @license BSD-3-Clause
   * Copyright (c) 2026, ッツ Reader Authors
   * All rights reserved.
   */

  /**
   * One proposed (or written) change of one field of one book (the prototype's `ROWS.changes`):
   * the book with its cover; the field, the old value struck through → the new one, and where
   * the new value came from. Buttons (Apply / Keep as is) go in the slot.
   */
  import type { Proposal } from '$lib/cleanup/cleanup-api';
  import {
    fieldEvidence,
    fieldLabel,
    fieldStateText,
    proposalTitle,
    sourceText,
    valueText
  } from '$lib/cleanup/stage2-text';
  import { sourceName } from '$lib/cleanup/stage4-text';
  import StepChange from './step/step-change.svelte';

  export let item: Proposal;
  /** A batch item's own state (else the proposal's). */
  export let state: string | null = null;
  /** A batch item's note (why it was skipped or failed). */
  export let detail: string | null = null;
  /** The reader library the book is of (its cover). */
  export let library: string | null = null;
  /** Leave the state out of the small line (the list's name says it). */
  export let plain = false;
  export let testid = 'cleanup-field-change';

  $: ev = fieldEvidence(item);
  $: note = detail ?? item.review_reason ?? ev?.reason ?? null;
  // The stores' names (a later step's source) where stage 2 has no words for the source.
  $: from = item.source
    ? sourceText(item.source) === item.source
      ? sourceName(item.source)
      : sourceText(item.source)
    : '';
  $: shown = state ?? item.state ?? 'proposed';
  $: book = {
    title: proposalTitle(item) || `Calibre #${item.calibre_id}`,
    lines: [(ev?.authors ?? []).join(' & ')],
    library,
    calibreId: item.calibre_id
  };
  $: source = [
    from ? from.charAt(0).toLowerCase() + from.slice(1) : '',
    plain ? '' : fieldStateText(shown, item.class).toLowerCase(),
    note ?? ''
  ]
    .filter(Boolean)
    .join(' · ');
</script>

{#if $$slots.default}
  <StepChange
    {book}
    field={fieldLabel(item.field)}
    old={valueText(item.field, item.old)}
    now={valueText(item.field, item.new)}
    {source}
    {testid}><slot /></StepChange
  >
{:else}
  <StepChange
    {book}
    field={fieldLabel(item.field)}
    old={valueText(item.field, item.old)}
    now={valueText(item.field, item.new)}
    {source}
    {testid}
  />
{/if}
