<script lang="ts">
  /**
   * @license BSD-3-Clause
   * Copyright (c) 2026, ッツ Reader Authors
   * All rights reserved.
   */

  /**
   * The batches of changes written to Calibre (the prototype's `SAFE.changes`), newest first:
   * each with what it did, its state, "Show them" (its entries, in a panel of their own that
   * names where the batch's safety copy is) and Undo (asks first; a batch that is waiting or
   * being written has none yet). Undo makes an undo batch the helper works through.
   * The list is a page of all batches (`total`, from `offset`); the parent loads the page asked
   * for with `page`. An opened batch shows 200 of its entries at a time.
   */
  import { FIND_OVER, newestOnly } from '$lib/cleanup/list-find';
  import { createEventDispatcher } from 'svelte';
  import type { CleanupApi, CleanupBatch, Proposal } from '$lib/cleanup/cleanup-api';
  import {
    batchByLine,
    bookByLine,
    canUndo,
    copyEvidence,
    handoffText,
    restoreText,
    rowTitle,
    ruleText,
    tagsMoving,
    tagsText,
    writesFields
  } from '$lib/cleanup/cleanup-text';
  import {
    batchDid,
    batchDone,
    batchEntryState,
    batchItemKind,
    batchItemsSubtitle,
    batchName,
    batchState,
    batchWorking,
    type MoveNames
  } from '$lib/cleanup/safety-text';
  import { fieldLabel, sourceText, valueText } from '$lib/cleanup/stage2-text';
  import { classText, pct } from '$lib/cleanup/stage3-text';
  import { FIELD_NAMES, sourceName } from '$lib/cleanup/stage4-text';
  import { dayTime } from '$lib/cleanup/run-view';
  import { confirmDestructive } from '$lib/confirm/confirm';
  import {
    undoCleanupBatchCopy,
    undoFileMetadataBatchCopy,
    undoOnlineSourcesBatchCopy,
    undoGenresTagsBatchCopy,
    undoMoveBatchCopy,
    undoFormatsBatchCopy
  } from '$lib/confirm/confirm-copy';
  import { formatDate } from '$lib/notes/notes-format';
  import StepBook from './step/step-book.svelte';
  import StepChange from './step/step-change.svelte';
  import StepEmpty from './step/step-empty.svelte';
  import StepListView from './step/step-list-view.svelte';
  import StepPager from './step/step-pager.svelte';
  import StepPair from './step/step-pair.svelte';
  import StepPanel from './step/step-panel.svelte';
  import StepPill from './step/step-pill.svelte';
  import StepTool from './step/step-tool.svelte';

  export let api: CleanupApi;
  export let batches: CleanupBatch[] = [];
  /** How many batches there are in all, and where the shown page starts. */
  export let total: number | null = null;
  export let offset = 0;
  /** The newest batches when another page is shown: an unfinished batch there holds every Undo. */
  export let newest: CleanupBatch[] | null = null;
  /** How many batches the parent loads per page. */
  export let pageSize = 100;
  /** The search these batches were found by: a batch opened from it shows what it found. */
  export let searched = '';
  /** The names of the libraries books are moved to, for a move's batch. */
  export let names: MoveNames = {};

  const ITEMS_PAGE = 200;

  const dispatch = createEventDispatcher<{ changed: void; page: number }>();

  type Entry = Proposal & { state: string };

  $: all = total ?? batches.length;
  $: busyList = newest ? [...newest, ...batches] : batches;

  let open: CleanupBatch | null = null;
  let items: Entry[] = [];
  let itemsOffset = 0;
  let itemsLoading = false;
  let itemsError = '';
  /** The opened batch's own search, and how many entries it found (null: not searched). */
  let itemsFinding = '';
  let itemsFound: number | null = null;
  const newestItems = newestOnly();
  let undoError = '';

  async function loadItems(batch: CleanupBatch, from: number) {
    const fresh = newestItems();
    itemsLoading = true;
    itemsError = '';
    try {
      const got = await api.finding(itemsFinding).batch(batch.id, from);
      if (!fresh()) return;
      items = got.items as Entry[];
      itemsFound = itemsFinding ? (got.found ?? 0) : null;
      itemsOffset = from;
    } catch (err) {
      if (fresh()) itemsError = (err as Error).message;
    } finally {
      if (fresh()) itemsLoading = false;
    }
  }

  function show(batch: CleanupBatch) {
    open = batch;
    items = [];
    itemsOffset = 0;
    itemsFound = null;
    // A batch of one page has no box to clear it with: it shows all it holds.
    itemsFinding = batch.itemCount > FIND_OVER ? searched : '';
    void loadItems(batch, 0);
  }

  async function undo(batch: CleanupBatch) {
    undoError = '';
    const count =
      (batch.stage === 12
        ? (batch.counts?.written ?? 0) + (batch.counts?.removed ?? 0)
        : writesFields(batch)
          ? batch.counts?.written
          : batch.counts?.removed) ?? batch.itemCount;
    const copy =
      batch.stage === 5 || batch.look
        ? undoGenresTagsBatchCopy(count)
        : batch.stage === 11
          ? undoMoveBatchCopy(count)
          : batch.stage === 12
            ? undoFormatsBatchCopy(count)
            : batch.stage === 4
              ? undoOnlineSourcesBatchCopy(count)
              : batch.stage === 2
                ? undoFileMetadataBatchCopy(count)
                : undoCleanupBatchCopy(count);
    // The question as agreed ("Undo this batch?", a red button, one sentence), then what this
    // kind of batch's Undo does and leaves, which the one sentence can't say.
    if (
      !(await confirmDestructive({
        ...copy,
        title: 'Undo this batch?',
        message: [
          `${batchName(batch, names)}, ${when(batch)}: every book of this batch is put back as it was before.`,
          ...copy.message
        ],
        danger: true,
        testid: 'cleanup-undo-confirm'
      }))
    ) {
      return;
    }
    try {
      await api.undo(batch.id);
      dispatch('changed');
    } catch (err) {
      undoError = (err as Error).message;
    }
  }

  const when = (b: CleanupBatch) => dayTime(b.createdAt);
  /**
   * A change's field in words. Only "Details from the book's own file" (stage 2) writes the
   * Amazon id alone; every later step writes store links of any store there.
   */
  const changeField = (field: string, stage: number | undefined) =>
    field === 'identifiers' && stage !== 2 ? FIELD_NAMES.identifiers : fieldLabel(field);
  const line = (b: CleanupBatch) =>
    [when(b), batchDid(b), b.error ?? ''].filter(Boolean).join(' · ');
  /** A finished batch of changes that changed nothing: there is nothing to undo. */
  const nothing = (b: CleanupBatch) =>
    b.kind === 'apply' && !batchWorking(b) && b.state !== 'undone' && batchDone(b) === 0;

  // ---- an opened batch's entries ----

  const MOVE_STATES: Record<string, string> = {
    pending: 'Waiting',
    verified: 'Checked',
    exported: 'Saved to the safety folder',
    tagged: 'Added to the other library and checked',
    removed: 'Moved',
    restored: 'Moved back',
    skipped: 'Skipped',
    failed: 'Failed'
  };
  // Books without an EPUB: an EPUB added to its book, or a copy folded into its twin.
  const FORMAT_STATES: Record<string, string> = {
    pending: 'Waiting',
    verified: 'Checked',
    exported: 'Copy saved to the safety folder',
    tagged: 'Its file and tags given to the EPUB book',
    written: 'EPUB added',
    removed: 'Copy folded into its EPUB book',
    restored: 'Taken back',
    skipped: 'Skipped',
    failed: 'Failed'
  };
  const bookState = (stage: number, s: string) =>
    (stage === 12 ? FORMAT_STATES[s] : MOVE_STATES[s]) ?? s;

  function copyLines(c: { formats: string[]; addedAt: number | null; tags: string[] }): string[] {
    return [
      [
        c.formats.join(', '),
        c.addedAt ? `added ${formatDate(c.addedAt)}` : '',
        c.tags.length ? `tags: ${tagsText(c.tags)}` : 'no tags'
      ]
        .filter(Boolean)
        .join(' · ')
    ];
  }

  /** Why the copy went and the other stays, with what happened to its tags and reading data. */
  function copyWhy(item: Entry): string {
    const ev = copyEvidence(item);
    if (!ev) return '';
    const s3 = ev.rule === 'stage3' ? ev.stage3 : undefined;
    const more = ev.setSize > 2 ? `${ev.setSize} copies in all` : '';
    const parts: string[] = [];
    if (s3) {
      parts.push(
        `${classText(s3.class, s3.basis ?? null)}: ${pct(s3.removedInKept)} of the removed copy’s ${s3.basis === 'pictures' ? 'pages are' : 'text is'} in the copy that stays, ${pct(s3.keptInRemoved)} the other way.`
      );
      const why = s3.byUser
        ? 'You chose this copy to go.'
        : s3.decidedBy === 'claude'
          ? `Decided in the review: ${s3.decisionNote ?? ''}`
          : (s3.best?.reason ?? '');
      if (why) parts.push(why);
      if (more) parts.push(`${more}.`);
    } else parts.push(`Identical files (${[ruleText(item), more].filter(Boolean).join('; ')}).`);
    if (ev.removed.extraFormats?.length)
      parts.push(`Also has ${ev.removed.extraFormats.join(', ')}, kept in the safety folder.`);
    const tags = tagsMoving(item);
    if (tags.length)
      parts.push(
        `Your tags ${tags.join(', ')} ${item.state === 'restored' ? 'were taken off the copy that stays again' : 'go to the copy that stays'}.`
      );
    const handoff = handoffText(item);
    if (handoff) parts.push(handoff);
    const restore = restoreText(item.restore_method);
    if (restore) parts.push(restore);
    const state = batchEntryState(item.state);
    if (item.detail) parts.push(item.detail);
    else if (item.state === 'skipped' && item.review_reason)
      parts.push(`Skipped: ${item.review_reason}.`);
    else if (state) parts.push(`This one: ${state}.`);
    return parts.join(' ');
  }

  function changeSource(item: Entry): string {
    const from = item.source
      ? sourceText(item.source) === item.source
        ? sourceName(item.source)
        : sourceText(item.source)
      : '';
    return [from, batchEntryState(item.state), item.detail ?? item.review_reason ?? '']
      .filter(Boolean)
      .join(' · ');
  }
</script>

{#if undoError}<p class="c-notice font-bold" role="alert">{undoError}</p>{/if}
{#if batches.length === 0}
  <StepEmpty
    title="None"
    text={all > 0 ? 'No batches on this page.' : 'No batch has been written yet.'}
    testid="cleanup-batches-empty"
  />
  {#if offset > 0}
    <StepPager total={all} {offset} {pageSize} on:page={(e) => dispatch('page', e.detail)} />
  {/if}
{:else}
  <div data-testid="cleanup-batches">
    {#each batches as batch (batch.id)}
      <div data-testid="cleanup-batch">
        <StepTool title={batchName(batch, names)} what={line(batch)}>
          <StepPill tone={batchState(batch).tone}>{batchState(batch).text}</StepPill>
          <button
            class="c-btn c-btn-secondary c-btn-sm"
            on:click={() => show(batch)}
            data-testid="cleanup-batch-show">Show them</button
          >
          {#if batchWorking(batch)}
            <!-- Nothing to undo yet. -->
          {:else if canUndo(batch, busyList)}
            <button
              class="c-btn c-btn-secondary c-btn-sm"
              on:click={() => undo(batch)}
              data-testid="cleanup-undo">Undo</button
            >
          {:else if nothing(batch)}
            <span class="bt-sub">nothing was changed</span>
          {/if}
        </StepTool>
      </div>
    {/each}
  </div>
  {#if !searched || all > pageSize}
    <StepPager
      total={all}
      {offset}
      {pageSize}
      testid="cleanup-batches-pager"
      on:page={(e) => dispatch('page', e.detail)}
    />
  {/if}
{/if}

{#if open}
  <StepPanel
    title="{batchName(open, names)} · {when(open)}"
    subtitle={batchItemsSubtitle(open)}
    testid="cleanup-batch-panel"
    on:close={() => (open = null)}
  >
    <StepListView
      total={itemsLoading && items.length === 0 ? null : (itemsFound ?? open.itemCount)}
      all={open.itemCount}
      offset={itemsOffset}
      pageSize={ITEMS_PAGE}
      error={itemsError}
      emptyText="This batch has nothing in it."
      disabled={itemsLoading}
      pagerTestid="cleanup-batch-pager"
      searched={itemsFinding}
      search={(q) => {
        itemsFinding = q;
        return open ? loadItems(open, 0) : Promise.resolve();
      }}
      on:page={(e) => open && void loadItems(open, e.detail)}
    >
      {#if items.length === 0}
        <p class="bt-sub">{itemsLoading ? 'Loading…' : 'Nothing on this page.'}</p>
      {/if}
      {#each items as item (item.id)}
        {#if batchItemKind(open) === 'changes' && item.field}
          <StepChange
            book={{
              title: rowTitle(item),
              lines: [batchByLine(item)],
              library: item.book?.now?.library_id ?? item.library_id ?? open.libraryId,
              calibreId: item.book === null ? null : (item.book?.now?.calibre_id ?? item.calibre_id)
            }}
            field={changeField(item.field, open.stage)}
            old={valueText(item.field, item.old)}
            now={valueText(item.field, item.new)}
            source={changeSource(item)}
            testid="cleanup-field-change"
          />
        {:else if copyEvidence(item)}
          <StepPair
            sides={[
              {
                side: 'Removed copy',
                title: copyEvidence(item)?.removed.title ?? '',
                lines: [
                  bookByLine(item.book),
                  ...copyLines(
                    copyEvidence(item)?.removed ?? { formats: [], addedAt: null, tags: [] }
                  )
                ],
                library: open.libraryId,
                calibreId: copyEvidence(item)?.removed.calibreId ?? null
              },
              {
                side: 'Stays',
                title: copyEvidence(item)?.kept.title ?? '',
                lines: [
                  bookByLine(item.kept_book),
                  ...copyLines(copyEvidence(item)?.kept ?? { formats: [], addedAt: null, tags: [] })
                ],
                library: open.libraryId,
                calibreId: copyEvidence(item)?.kept.calibreId ?? null
              }
            ]}
            why={copyWhy(item)}
            testid="cleanup-copy"
          />
        {:else}
          <StepBook
            card
            title={rowTitle(item)}
            lines={[
              batchByLine(item),
              batchItemKind(open) === 'books'
                ? bookState(open.stage, item.state)
                : batchEntryState(item.state),
              item.detail ?? item.review_reason ?? ''
            ]}
            library={item.book?.now?.library_id ?? item.library_id ?? open.libraryId}
            calibreId={item.book === null ? null : (item.book?.now?.calibre_id ?? item.calibre_id)}
            testid="cleanup-batch-book"
          />
        {/if}
      {/each}
    </StepListView>
  </StepPanel>
{/if}

<style>
  .bt-sub {
    color: var(--c-muted);
    font-size: 13px;
  }
</style>
