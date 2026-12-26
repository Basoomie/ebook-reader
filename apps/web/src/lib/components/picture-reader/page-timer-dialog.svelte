<script lang="ts">
  /**
   * The reading timer's numbers for the book open in the picture reader (a long press on the
   * timer's button): reading time, pages and pages an hour, today and in all. Read from the
   * same session records as the Stats page, every device's reading included. ✕, Esc or a
   * click outside close it.
   */
  import Modal from '$lib/components/modal/modal.svelte';
  import { logger } from '$lib/data/logger';
  import { formatDuration, formatNumber } from '$lib/stats/stats-format';
  import { buildStatsView, type StatsSummary } from '$lib/stats/stats-view';
  import { createEventDispatcher, onMount } from 'svelte';

  export let bookId: string;
  export let title = '';
  /** Today's day key, under the day boundary in the settings. */
  export let today: string;
  export let resolver: (arg0: void) => void;

  const dispatch = createEventDispatcher<{ close: void }>();

  let rows: { label: string; summary: StatsSummary }[] | null = null;
  /** Characters an hour: only for a book read on pages whose text is known. */
  $: withChars = !!rows?.some((r) => r.summary.pageCharSpeed !== undefined);
  let failed = false;

  onMount(async () => {
    try {
      const { statsApi } = await import('$lib/sync/sync-service');
      const { entries, readThroughs } = await statsApi().bookStats(bookId);
      const input = {
        entries,
        readThroughs: new Map([[bookId, readThroughs]]),
        books: new Map(),
        filter: { device: null, library: null, book: bookId }
      };
      rows = [
        {
          label: 'Today',
          summary: buildStatsView({ ...input, period: { kind: 'day', from: today, to: today } })
            .summary
        },
        {
          label: 'This book in all',
          summary: buildStatsView({ ...input, period: { kind: 'all', from: null, to: null } })
            .summary
        }
      ];
    } catch (error) {
      logger.warn(`Stats: ${(error as Error)?.message ?? error}`);
      failed = true;
    }
  });

  function close() {
    resolver();
    dispatch('close');
  }
</script>

<Modal title="Reading time" subtitle={title} size="sm" testid="page-timer-dialog" on:close={close}>
  {#if failed}
    <p class="c-modal-error" role="alert">
      <span aria-hidden="true">⚠</span>The reading time could not be read.
    </p>
  {:else if !rows}
    <p class="pt-3 text-c-muted">Loading…</p>
  {:else}
    <table class="mt-3 w-full text-left text-sm" data-testid="page-timer-numbers">
      <thead>
        <tr class="text-xs uppercase tracking-wider text-c-muted">
          <th class="py-1 font-semibold" scope="col"><span class="sr-only">When</span></th>
          <th class="py-1 pl-3 text-right font-semibold" scope="col">Time</th>
          <th class="py-1 pl-3 text-right font-semibold" scope="col">Pages</th>
          <th class="py-1 pl-3 text-right font-semibold" scope="col">Pages an hour</th>
          {#if withChars}
            <th class="py-1 pl-3 text-right font-semibold" scope="col">Characters an hour</th>
          {/if}
        </tr>
      </thead>
      <tbody>
        {#each rows as row (row.label)}
          <tr>
            <th class="py-1.5 font-normal" scope="row">{row.label}</th>
            <td class="py-1.5 pl-3 text-right tabular-nums"
              >{formatDuration(row.summary.seconds)}</td
            >
            <td class="py-1.5 pl-3 text-right tabular-nums"
              >{formatNumber(row.summary.pages ?? 0)}</td
            >
            <td class="py-1.5 pl-3 text-right tabular-nums">
              {row.summary.pageSpeed ? formatNumber(row.summary.pageSpeed) : '–'}
            </td>
            {#if withChars}
              <td class="py-1.5 pl-3 text-right tabular-nums" data-testid="page-timer-char-speed">
                {row.summary.pageCharSpeed ? formatNumber(row.summary.pageCharSpeed) : '–'}
              </td>
            {/if}
          </tr>
        {/each}
      </tbody>
    </table>
    <p class="pt-3 text-sm text-c-muted">
      The timer rests while this is open. Every session, and corrections, are on the Stats page.
    </p>
  {/if}
</Modal>
