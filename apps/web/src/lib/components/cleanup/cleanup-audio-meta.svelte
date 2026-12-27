<script lang="ts">
  /**
   * @license BSD-3-Clause
   * Copyright (c) 2026, ッツ Reader Authors
   * All rights reserved.
   */

  /**
   * One list of "Title, authors, narrators, series", as the step's panel opens it (the
   * prototype's `listPanel`): each recording with every field as decided, where the value came
   * from, and the mark "not confirmed". `filters` are the list's chips. Read only: nothing here
   * waits for you (a field that is not confirmed already has its best guess). A recording that
   * is a book of the library shows its Audiobookshelf cover.
   */
  import { newestOnly } from '$lib/cleanup/list-find';
  import { absLink } from '$lib/cleanup/audio-ask-text';
  import type { AudioMetaField, AudioMetaItem, CleanupApi } from '$lib/cleanup/cleanup-api';
  import { FIELD_LABELS, SOURCE_LABELS, valueText } from '$lib/cleanup/audio-meta-text';
  import { n } from '$lib/cleanup/cleanup-text';
  import StepBook from './step/step-book.svelte';
  import StepListView from './step/step-list-view.svelte';

  export let api: CleanupApi;
  /** Changes when stage 5 finishes or starts again: the list is loaded again. */
  export let analysis = '';

  const PAGE = 20;
  /** What the open list's search box asks for ('' = the whole list). */
  let finding = '';
  const newest = newestOnly();
  /** Fields shown in this order (the record's other fields follow). */
  const MAIN = ['title', 'authors', 'narrators', 'series', 'drama', 'multi_narr', 'record'];

  /** The list shown. */
  export let only = 'flagged';
  /** Narrower lists of the same kind, offered as chips after "All". */
  export let filters: { id: string; label: string }[] = [];
  /** The audiobook library the rows are of (their covers are asked for there). */
  export let library = 'japanese';

  $: chips = filters.length ? [[{ id: only, label: 'All' }, ...filters]] : [];
  let picked: string[] = [];
  $: list = picked[0] ?? only;
  let total: number | null = null;
  let offset = 0;
  let items: AudioMetaItem[] = [];
  let error = '';
  let loadedFor: string | null = null;

  $: if (analysis !== loadedFor) {
    loadedFor = analysis;
    void load(0);
  }

  async function load(at: number, which = list) {
    const fresh = newest();
    error = '';
    try {
      const r = await api.finding(finding).audioMeta(which, at, PAGE);
      if (!fresh()) return;
      offset = at;
      items = r.items;
      total = r.total;
    } catch (err) {
      if (!fresh()) return;
      error = (err as Error).message;
    }
  }

  function main(it: AudioMetaItem): AudioMetaField[] {
    return MAIN.map((f) => it.fields.find((x) => x.field === f)).filter(
      (x): x is AudioMetaField => !!x
    );
  }

  function rest(it: AudioMetaItem): AudioMetaField[] {
    return it.fields.filter((x) => !MAIN.includes(x.field));
  }

  function kindText(it: AudioMetaItem): string {
    if (it.kind === 'ai') return 'AI audiobook';
    if (it.kind === 'radio') return 'radio clip';
    if (it.kind === 'no_record') return 'no store record';
    return it.stage4Class === 'auto'
      ? 'store record matched'
      : 'store record matched with a difference';
  }

  function answers(f: AudioMetaField): string {
    const parts = [
      f.rules !== null && f.rules !== undefined ? `rules: ${valueText(f.field, f.rules)}` : null,
      f.primary !== null && f.primary !== undefined
        ? `Haiku: ${valueText(f.field, f.primary)}`
        : null,
      f.secondary !== null && f.secondary !== undefined
        ? `Luna: ${valueText(f.field, f.secondary)}`
        : null
    ].filter(Boolean);
    return parts.join(' · ');
  }
</script>

<StepListView
  {chips}
  bind:picked
  {total}
  {offset}
  pageSize={PAGE}
  {error}
  testid="audio-meta"
  search={list === 'labeled'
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
  {#each items as it (it.unitKey)}
    <StepBook
      card
      title="{it.name}{it.labeled ? ' · labeled' : ''}"
      lines={[
        `${kindText(it)}${it.flagged ? ` · ${n(it.flagged)} not confirmed` : ''}`,
        ...it.gateMisses.map(
          (m) =>
            `Label ${m.id}: ${FIELD_LABELS[m.field] ?? m.field} should be ${valueText(m.field, m.expected)}`
        )
      ]}
      audio={{ library, unitKey: it.unitKey }}
      {...absLink(it)}
      testid="audio-meta-item"
    >
      <svelte:fragment slot="lines">
        {#each main(it) as f (f.field)}
          <small data-testid="audio-meta-field-{f.field}"
            >{FIELD_LABELS[f.field] ?? f.field}: <b>{valueText(f.field, f.value)}</b> · {SOURCE_LABELS[
              f.source
            ] ?? f.source}{f.flagged ? ', not confirmed' : ''}{f.flagged && answers(f)
              ? ` (${answers(f)})`
              : ''}</small
          >
        {/each}
        <details class="am">
          <summary>Publisher, year, description, cover…</summary>
          {#each rest(it) as f (f.field)}
            <small
              >{FIELD_LABELS[f.field] ?? f.field}: {valueText(f.field, f.value)} · {SOURCE_LABELS[
                f.source
              ] ?? f.source}{f.flagged ? ', not confirmed' : ''}</small
            >
          {/each}
        </details>
      </svelte:fragment>
    </StepBook>
  {/each}
</StepListView>

<style>
  small {
    display: block;
    color: var(--c-muted);
    font-size: 12px;
    overflow-wrap: anywhere;
  }
  .am {
    margin-top: 4px;
    color: var(--c-muted);
    font-size: 12px;
  }
  .am summary {
    cursor: pointer;
  }
</style>
