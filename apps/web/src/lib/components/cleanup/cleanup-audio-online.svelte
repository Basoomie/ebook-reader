<script lang="ts">
  /**
   * @license BSD-3-Clause
   * Copyright (c) 2026, ッツ Reader Authors
   * All rights reserved.
   */

  /**
   * One list of "Look it up in the stores", as the step's panel opens it (the prototype's
   * `listPanel`): each recording with the store record found for it, and, folded, every store
   * record looked at with its five checks (title, author, volume, length, narrator). `filters`
   * are the list's chips; the list `gate` is the check on the labeled books, as a table and its
   * rows. Read only. A recording that is a book of the library shows its Audiobookshelf cover.
   */
  import { newestOnly } from '$lib/cleanup/list-find';
  import type {
    AudioOnlineGateBook,
    AudioOnlineItem,
    AudioOnlineRecordBrief,
    CleanupApi
  } from '$lib/cleanup/cleanup-api';
  import {
    REASON_LABELS,
    checkLine,
    clock,
    recordName,
    storeName
  } from '$lib/cleanup/audio-online-text';
  import { absLink } from '$lib/cleanup/audio-ask-text';
  import { foundBy } from '$lib/cleanup/audio-online-text';
  import type { AudioOnlineGate } from '$lib/cleanup/cleanup-api';
  import { plainWords, wherePlain } from '$lib/cleanup/audio-text';
  import { n } from '$lib/cleanup/cleanup-text';
  import GateTable from './cleanup-gate-table.svelte';
  import StepBook from './step/step-book.svelte';
  import StepFile from './step/step-file.svelte';
  import StepListView from './step/step-list-view.svelte';

  export let api: CleanupApi;
  /** Changes when stage 4 finishes or starts again: the list is loaded again. */
  export let analysis = '';

  const PAGE = 20;
  /** What the open list's search box asks for ('' = the whole list). */
  let finding = '';
  const newest = newestOnly();
  const CHECKS = ['title', 'author', 'volume', 'runtime', 'narrator'];

  /** The list shown. */
  export let only = 'auto';
  /** Narrower lists of the same kind, offered as chips after "All". */
  export let filters: { id: string; label: string }[] = [];
  /** The audiobook library the rows are of (their covers are asked for there). */
  export let library = 'japanese';
  /** The step's check on the labeled books, for the list `gate`. */
  export let gate: AudioOnlineGate | null = null;

  $: chips = filters.length ? [[{ id: only, label: 'All' }, ...filters]] : [];
  let picked: string[] = [];
  $: list = picked[0] ?? only;
  let total: number | null = null;
  let offset = 0;
  let items: AudioOnlineItem[] = [];
  let gateRows: AudioOnlineGateBook[] = [];
  let error = '';
  let loadedFor: string | null = null;

  $: if (analysis !== loadedFor) {
    loadedFor = analysis;
    void load(0);
  }

  async function load(at: number, which = list) {
    const fresh = newest();
    error = '';
    if (which === 'gate') {
      // The check's panel is its table (the prototype); a book is listed only when it came out wrong.
      items = [];
      gateRows = (gate?.misses ?? []).filter((g) => !g.ok);
      total = gateRows.length;
      offset = 0;
      return;
    }
    try {
      const r = await api.finding(finding).audioOnline(which, at, PAGE);
      if (!fresh()) return;
      offset = at;
      items = r.items as AudioOnlineItem[];
      gateRows = [];
      total = r.total;
    } catch (err) {
      if (!fresh()) return;
      error = (err as Error).message;
    }
  }

  function headline(it: AudioOnlineItem): string {
    if (it.class === 'auto') return `Matched: ${recordName(it.source, it.storeId)}`;
    if (it.class === 'review')
      return `Matched with a difference (${REASON_LABELS[it.reason ?? ''] ?? it.reason ?? '?'})${it.source ? `: ${recordName(it.source, it.storeId)}` : ''}`;
    if (it.class === 'unknown')
      return `Not found${it.reason && it.reason !== 'not found' ? ` (${it.reason})` : ''}`;
    if (it.class === 'none_expected')
      return `No store record expected${it.reason ? ` (${it.reason})` : ''}`;
    if (it.state === 'error') return `The lookup failed: ${it.error ?? ''}`;
    return 'Still being looked up';
  }

  function fileLine(it: AudioOnlineItem): string {
    const f = it.file;
    return [
      f.authors.length ? `by ${f.authors.join(', ')}` : null,
      f.narrators.length ? `read by ${f.narrators.join(', ')} (tags)` : null,
      f.volume ? `volume ${f.volume}` : null,
      f.drama ? `drama CD${f.drama.number ? ` ${f.drama.number}` : ''}` : null,
      `${clock(f.seconds)}${f.files > 1 ? ` in ${n(f.files)} files` : ''}`,
      it.copies > 1 ? `${n(it.copies)} copies of one recording` : null
    ]
      .filter(Boolean)
      .join(' · ');
  }

  function recordLine(r: AudioOnlineRecordBrief | null): string {
    if (!r) return '';
    const series = r.series
      .map(
        (s) =>
          `${s.name}${s.sequence ? ` ${s.sequence}` : ''}${s.sort ? ` (position ${s.sort})` : ''}`
      )
      .join('; ');
    return [
      r.authors.length ? `by ${r.authors.join(', ')}` : null,
      r.narrators.length ? `read by ${r.narrators.join(', ')}` : null,
      clock(r.seconds),
      r.publisher,
      r.releaseDate,
      series ? `series ${series}` : null
    ]
      .filter(Boolean)
      .join(' · ');
  }

  function viaText(via: string): string {
    if (via === 'asin_name') return 'the ASIN in the file name';
    if (via === 'abs_asin') return 'the ASIN in Audiobookshelf';
    if (via === 'name_id') return 'the id in the folder name';
    if (via.startsWith('search:')) return `Audible search “${via.slice(7)}”`;
    if (via.startsWith('keywords:')) return `Audible keyword search “${via.slice(9)}”`;
    if (via === 'kikubon_search') return 'kikubon search';
    if (via === 'abjp_search') return 'audiobook.jp search';
    return via;
  }

  function checkLines(c: AudioOnlineItem['candidates'][number]): string[] {
    return CHECKS.filter((k) => c.checks[k]).map((k) => checkLine(k, c.checks[k]));
  }

  /** The recording's key, when the server sends it: its book's cover is found by it. */
  const unitOf = (it: AudioOnlineItem) => {
    const row = it as unknown as { unitKey?: string | null; unit_key?: string | null };
    return row.unitKey ?? row.unit_key ?? null;
  };
</script>

{#if list === 'gate' && gate && !gate.error}
  <GateTable
    rows={[
      {
        label: 'The store record of each labeled book',
        right: `${n(gate.checked - gate.misses.filter((m) => !m.ok).length)} of ${n(gate.checked)}`,
        bar: 'every book',
        ok: gate.passed
      }
    ]}
    testid="audio-online-gate-table"
  />
{/if}
{#if list !== 'gate' || gateRows.length}
  <StepListView
    {chips}
    bind:picked
    {total}
    {offset}
    pageSize={PAGE}
    {error}
    testid="audio-online"
    search={list === 'gate'
      ? null
      : (q) => {
          finding = q;
          return load(0);
        }}
    on:pick={(e) => {
      total = null;
      void load(0, e.detail.id);
    }}
    on:page={(e) => void load(e.detail)}
  >
    {#each gateRows as g (g.id)}
      <StepFile
        name="✗ {g.title ?? g.id}"
        lines={[`Labeled ${g.expected} · found ${g.got}`, plainWords(g.note)]}
      />
    {/each}
    {#each items as it (it.id)}
      <StepBook
        card
        title="{it.name}{it.labeled ? ' · labeled' : ''}"
        lines={[
          headline(it),
          fileLine(it),
          ...it.file.paths.slice(0, 2).map(wherePlain),
          it.record ? `${it.record.title} · ${recordLine(it.record)}` : '',
          plainWords(foundBy(it.detail))
        ]}
        audio={unitOf(it) ? { library, unitKey: unitOf(it) } : null}
        {...absLink(it)}
        testid="audio-online-item"
      >
        <svelte:fragment slot="lines">
          {#if it.candidates.length}
            <details class="ao">
              <summary
                >{n(it.candidates.length)}
                {it.candidates.length === 1 ? 'store record' : 'store records'} looked at</summary
              >
              {#each it.candidates as c (`${c.source}:${c.storeId}`)}
                <p data-testid="audio-online-candidate">
                  <b
                    >{storeName(c.source)}
                    {c.storeId} · {c.verdict === 'pass' ? 'every check agrees' : 'not a match'} · from
                    {viaText(c.via)}{c.sampleScore !== null
                      ? ` · sample audio ${c.sampleScore}`
                      : ''}</b
                  >
                  {#if c.record}<span>{c.record.title}</span>{/if}
                  {#each checkLines(c) as line}<span>{line}</span>{/each}
                </p>
              {/each}
            </details>
          {/if}
        </svelte:fragment>
      </StepBook>
    {/each}
  </StepListView>
{/if}

<style>
  .ao {
    margin-top: 4px;
    color: var(--c-muted);
    font-size: 12px;
  }
  .ao summary {
    cursor: pointer;
  }
  .ao p {
    margin-top: 6px;
  }
  .ao b,
  .ao span {
    display: block;
    overflow-wrap: anywhere;
  }
</style>
