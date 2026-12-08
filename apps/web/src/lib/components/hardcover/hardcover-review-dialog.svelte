<script lang="ts">
  /**
   * @license BSD-3-Clause
   * Copyright (c) 2026, ッツ Reader Authors
   * All rights reserved.
   */

  /**
   * Hardcover shelf sync's Review (2026-12-08, design goodreads-hardcover.md part C): the status
   * changes your Hardcover shelves would make, each with a box (all ticked). Apply makes the ticked
   * ones; Skip these marks the ticked ones as never to ask again. Either way the unticked
   * ones stay waiting here and are never applied without asking. ✕, Esc or a click outside
   * leave everything waiting.
   */
  import { createEventDispatcher } from 'svelte';
  import Modal from '$lib/components/modal/modal.svelte';
  import ModalSection from '$lib/components/modal/modal-section.svelte';
  import { datesOf, type PlannedChange } from '$lib/hardcover/plan';
  import { hardcoverDate } from '$lib/hardcover/hardcover-words';
  import { hardcoverApi } from '$lib/sync/sync-service';

  export let changes: PlannedChange[];
  export let resolver: (done: boolean | undefined) => void;

  const dispatch = createEventDispatcher<{ close: void }>();
  const STATUS: Record<string, string> = {
    unread: 'Unread',
    reading: 'Reading',
    completed: 'Completed',
    dropped: 'Dropped'
  };
  const PAGE = 100;

  let ticked = new Set(changes.map((c) => c.bookId));
  let shown = PAGE;
  let busy = false;
  let error = '';

  $: chosen = changes.filter((c) => ticked.has(c.bookId));
  $: unticked = changes.filter((c) => !ticked.has(c.bookId));
  $: completes = changes.filter((c) => c.kind === 'complete').length;
  $: readings = changes.filter((c) => c.kind === 'reading').length;
  $: drops = changes.filter((c) => c.kind === 'dropped').length;

  function toggle(id: string, on: boolean) {
    const next = new Set(ticked);
    if (on) next.add(id);
    else next.delete(id);
    ticked = next;
  }

  function all(on: boolean) {
    ticked = on ? new Set(changes.map((c) => c.bookId)) : new Set();
  }

  function close(done: boolean | undefined) {
    resolver(done);
    dispatch('close');
  }

  async function apply() {
    busy = true;
    error = '';
    await hardcoverApi().hold(unticked);
    const failed = await hardcoverApi().apply(chosen);
    busy = false;
    if (failed.length) {
      error = `${failed.length} could not be saved; they are still waiting.`;
      return;
    }
    close(true);
  }

  async function skip() {
    busy = true;
    await hardcoverApi().hold(unticked);
    await hardcoverApi().skip(chosen);
    busy = false;
    close(true);
  }

  const slash = hardcoverDate;

  function line(c: PlannedChange): string {
    if (c.kind === 'complete') {
      const dates = datesOf(c.reads);
      if (!dates.length) return `${STATUS[c.from]} → Completed`;
      const to = c.from === 'completed' ? 'read again' : `${STATUS[c.from]} → Completed`;
      return dates.length === 1
        ? `${to}, finished ${slash(dates[0])}`
        : `${to}, ${dates.length} reads finished ${dates.map(slash).join(', ')}`;
    }
    if (c.kind === 'dropped') return `${STATUS[c.from]} → Dropped`;
    return `${STATUS[c.from]} → Reading`;
  }
</script>

<Modal
  title="Changes from Hardcover"
  subtitle={[
    completes ? `${completes} to Completed` : '',
    readings ? `${readings} to Reading` : '',
    drops ? `${drops} to Dropped` : ''
  ]
    .filter(Boolean)
    .join(', ')}
  size="lg"
  testid="hardcover-review"
  on:close={() => close(undefined)}
>
  <ModalSection>
    <div class="min-w-0">
      <p class="text-sm text-c-muted">
        Completed books are finished on the days of your reads on Hardcover (a book you read twice
        there is read twice here). They count as finished books in Stats, with no reading time or
        characters, and never make a summary by themselves. Did Not Finish becomes Dropped. Nothing
        is changed on Hardcover.
      </p>
      <div class="mt-3 flex gap-2">
        <button type="button" class="c-btn c-btn-ghost c-btn-sm" on:click={() => all(true)}>
          Tick all
        </button>
        <button type="button" class="c-btn c-btn-ghost c-btn-sm" on:click={() => all(false)}>
          Untick all
        </button>
      </div>
      <ul class="mt-2 flex flex-col divide-y divide-c-line" data-testid="hardcover-review-list">
        {#each changes.slice(0, shown) as c (c.bookId)}
          <li class="flex items-start gap-3 py-2" data-testid="hardcover-review-item">
            <input
              type="checkbox"
              class="mt-1"
              checked={ticked.has(c.bookId)}
              aria-label={c.entry.title}
              on:change={(e) => toggle(c.bookId, e.currentTarget.checked)}
            />
            <div class="min-w-0">
              <a
                class="block truncate font-medium hover:underline"
                href="/library/book?id={encodeURIComponent(c.bookId)}"
                target="_blank"
                rel="noopener">{c.entry.title}</a
              >
              <span class="text-sm text-c-muted">{line(c)}</span>
            </div>
          </li>
        {/each}
      </ul>
      {#if changes.length > shown}
        <button
          type="button"
          class="c-btn c-btn-ghost c-btn-sm mt-2"
          on:click={() => (shown += PAGE)}
        >
          Show {Math.min(PAGE, changes.length - shown)} more
        </button>
      {/if}
    </div>
  </ModalSection>
  <svelte:fragment slot="status">
    {#if error}<span class="text-red-500" role="alert">{error}</span>{/if}
  </svelte:fragment>
  <svelte:fragment slot="footer">
    <button
      type="button"
      class="c-btn c-btn-secondary"
      disabled={busy || chosen.length === 0}
      data-testid="hardcover-review-skip"
      on:click={skip}
    >
      Skip these
    </button>
    <button
      type="button"
      class="c-btn c-btn-primary"
      disabled={busy || chosen.length === 0}
      data-testid="hardcover-review-apply"
      on:click={apply}
    >
      Apply {chosen.length.toLocaleString()}
    </button>
  </svelte:fragment>
</Modal>
