<script lang="ts">
  /**
   * @license BSD-3-Clause
   * Copyright (c) 2026, ッツ Reader Authors
   * All rights reserved.
   */

  /**
   * The lists of "Genres, tags and series from your ebooks", as a panel shows them. With `ask`
   * it is the question of "Needs you" (the prototype's `DEC.aebook`): which ebook an audiobook
   * is (one of the candidates, or "No ebook"), and whether it takes Calibre's series ("Use
   * Calibre's series" / "No series"); a choice is used by the next run. With `only` it is one of
   * the step's lists: the pairs, the genres and tags each book gets, the series from Calibre,
   * and what would change in the library. Each audiobook shows its Audiobookshelf cover.
   */
  import { newestOnly } from '$lib/cleanup/list-find';
  import { fieldLabel } from '$lib/cleanup/audio-arrivals-text';
  import { ASK_CARRIED, ASK_HINT, absLink, folderBook } from '$lib/cleanup/audio-ask-text';
  import { SOURCE_LABELS } from '$lib/cleanup/audio-ebooks-text';
  import type { CleanupApi } from '$lib/cleanup/cleanup-api';
  import StepBook from './step/step-book.svelte';
  import StepHint from './step/step-hint.svelte';
  import StepListView from './step/step-list-view.svelte';
  import StepQuestion from './step/step-question.svelte';

  export let api: CleanupApi;
  /** The pass and its phase: the list is read again when it changes. */
  export let pass = '';
  /** One of the step's lists. */
  export let only: string | null = null;
  /** The question of "Needs you". */
  export let ask = false;
  /** The audiobook library the rows are of (their covers are asked for there). */
  export let library = 'japanese';

  const PAGE = 20;
  /** What the open list's search box asks for ('' = the whole list). */
  let finding = '';
  const newest = newestOnly();
  type Row = Record<string, unknown>;
  const ASK_CHIPS = [
    { id: 'review', label: 'Pairs to review' },
    { id: 'series-review', label: 'Series to review' }
  ];

  let picked: string[] = [];
  $: list = ask ? (picked[0] ?? only ?? 'review') : (only ?? 'auto');
  $: chips = ask ? [ASK_CHIPS] : [];
  // Opened from the step's own row "Calibre's series, or none?": that chip is the pressed one.
  $: if (ask && only && !picked.length) picked = [only];

  let total: number | null = null;
  let items: Row[] = [];
  let offset = 0;
  let error = '';
  let busy = false;
  let loadedFor: string | null = null;

  $: if (pass !== loadedFor) {
    loadedFor = pass;
    void load(offset);
  }

  async function load(at: number, which = list) {
    const fresh = newest();
    error = '';
    try {
      const r = await api.finding(finding).audioEbooks(which, at, PAGE);
      if (!fresh()) return;
      items = r.items;
      total = r.total;
      offset = at;
    } catch (err) {
      if (!fresh()) return;
      error = (err as Error).message;
    }
  }

  /** Questions whose buttons are shown again ("Change my choice"): a choice is replaced, never taken back. */
  let reopened: Record<string, boolean> = {};
  async function choose(
    unit: string,
    field: 'pair' | 'series',
    value: number | null | 'calibre' | 'none'
  ) {
    busy = true;
    error = '';
    try {
      await api.audioEbookChoice(unit, field, value);
      reopened = { ...reopened, [unit]: false };
      await load(offset);
    } catch (err) {
      error = (err as Error).message;
    } finally {
      busy = false;
    }
  }

  const s = (v: unknown) =>
    typeof v === 'string' ? v : v === null || v === undefined ? '' : String(v);
  const arr = (v: unknown): string[] => (Array.isArray(v) ? v.map(s) : []);
  type Candidate = { id: number; title: string; outcome: string; why: string };
  const cands = (v: unknown): Candidate[] =>
    Array.isArray(v) ? (v as Candidate[]).filter((c) => c.outcome !== 'fail') : [];
  type Ebook = { title: string; series: string | null; index: number | null };
  const ebook = (v: unknown): Ebook | null => (v && typeof v === 'object' ? (v as Ebook) : null);
  const ebookLine = (v: unknown) => {
    const e = ebook(v);
    return e ? `Its ebook: ${e.title}${e.series ? ` (${e.series} #${e.index})` : ''}` : '';
  };
  function seriesText(series: unknown): string {
    if (!Array.isArray(series) || !series.length) return 'none';
    return (series as { name: string; position: number | null }[])
      .map((x) => (x.position === null ? x.name : `${x.name} #${x.position}`))
      .join(', ');
  }
  function fieldText(f: { field: string; to: unknown }): string {
    const v = Array.isArray(f.to) ? f.to.map(s).join(', ') || '(none)' : s(f.to) || '(none)';
    return `${fieldLabel(f.field)}: ${v}`;
  }
  const coverOf = (it: Row) => ({ library, unitKey: s(it.unitKey) || null });
  const bookOf = (it: Row) => ({
    side: 'The audiobook',
    title: s(it.title),
    lines: [arr(it.authors).join(', ')],
    audio: coverOf(it),
    ...absLink(it)
  });

  const pairChoices = (it: Row) => [
    ...cands(it.candidates).map((c) => ({ id: String(c.id), label: `This ebook: ${c.title}` })),
    { id: 'none', label: 'No ebook' }
  ];
  /** The choice made, in its button's words (null: none, or its buttons are shown again). */
  function pairChosen(it: Row, again: Record<string, boolean>): string | null {
    if (it.choice === undefined || again[s(it.unitKey)]) return null;
    if (it.choice === null) return 'No ebook';
    const c = cands(it.candidates).find((x) => x.id === it.choice);
    return c ? `This ebook: ${c.title}` : 'This ebook';
  }
  /**
   * Why the pair waits. The server's reason is "Nearly: " plus the first candidate's own sentence,
   * so that sentence is said once, with the ebook it is about: "Nearly “title”: why."
   */
  function pairWhy(it: Row): string {
    const reason = s(it.reason);
    const lines = cands(it.candidates).map((c) => `“${c.title}”: ${c.why}.`);
    const nearly = cands(it.candidates).some((c) => reason === `Nearly: ${c.why}`);
    if (nearly && lines.length) return `Nearly ${lines.join(' ')}`;
    return [reason, ...lines].filter(Boolean).join(' ');
  }
  const SERIES_CHOICES = [
    { id: 'calibre', label: 'Use Calibre’s series' },
    { id: 'none', label: 'No series' }
  ];
  function seriesChosen(it: Row, again: Record<string, boolean>): string | null {
    if (again[s(it.unitKey)]) return null;
    return SERIES_CHOICES.find((c) => c.id === it.choice)?.label ?? null;
  }
  const seriesLine = (it: Row) =>
    `Calibre has it in ${s(it.calibreSeries)}${
      it.calibreIndex !== null && it.calibreIndex !== undefined ? ` #${s(it.calibreIndex)}` : ''
    }${it.name && it.name !== it.calibreSeries ? ` (written as ${s(it.name)})` : ''}; the audiobook’s series now: ${seriesText(it.current)}.`;
</script>

{#if ask}
  <StepHint>
    {list === 'series-review'
      ? 'Calibre has the ebook in a series the audiobook’s own details do not name.'
      : ASK_HINT.a8}
    {ASK_CARRIED}
  </StepHint>
{/if}
<StepListView
  {chips}
  bind:picked
  {total}
  {offset}
  pageSize={PAGE}
  {error}
  emptyText={ask ? 'Nothing waits for you here.' : 'This list is empty right now.'}
  testid="audio-ebooks-items"
  search={(q) => {
    finding = q;
    return load(0);
  }}
  on:pick={(e) => {
    total = null;
    void load(0, e.detail.id);
  }}
  on:page={(e) => void load(e.detail)}
>
  {#each items as it, i (i)}
    {#if list === 'review'}
      <StepQuestion
        sides={[bookOf(it)]}
        why={pairWhy(it)}
        choices={pairChoices(it)}
        chosen={pairChosen(it, reopened)}
        {busy}
        testid="audio-ebooks-review"
        on:choose={(e) =>
          choose(s(it.unitKey), 'pair', e.detail === 'none' ? null : Number(e.detail))}
        on:change={() => (reopened = { ...reopened, [s(it.unitKey)]: true })}
      />
    {:else if list === 'series-review'}
      <StepQuestion
        sides={[bookOf(it)]}
        why="{seriesLine(it)} {s(it.reason)}"
        choices={SERIES_CHOICES}
        chosen={seriesChosen(it, reopened)}
        {busy}
        testid="audio-ebooks-series"
        on:choose={(e) =>
          choose(s(it.unitKey), 'series', e.detail === 'calibre' ? 'calibre' : 'none')}
        on:change={() => (reopened = { ...reopened, [s(it.unitKey)]: true })}
      />
    {:else if list === 'auto' || list === 'none' || list === 'excluded'}
      <StepBook
        card
        title={s(it.title)}
        lines={[
          arr(it.authors).join(', '),
          [SOURCE_LABELS[s(it.source)] ?? s(it.source), s(it.reason)].filter(Boolean).join(' · '),
          ebookLine(it.ebook)
        ]}
        audio={coverOf(it)}
        {...absLink(it)}
      />
    {:else if list === 'terms'}
      <StepBook
        card
        title={s(it.title)}
        lines={[
          `Its ebook: ${s(it.ebookTitle)}`,
          `Genres: ${arr(it.genres).join(', ') || 'none'}`,
          `Tags: ${arr(it.tags).join(', ') || 'none'}`
        ]}
        audio={coverOf(it)}
        {...absLink(it)}
      />
    {:else if list.startsWith('series-')}
      <StepBook
        card
        title={s(it.title)}
        lines={[seriesLine(it), s(it.reason)]}
        audio={coverOf(it)}
        {...absLink(it)}
      />
    {:else if list === 'preview'}
      <StepBook
        card
        title={folderBook(s(it.folderFrom)).title}
        lines={[
          folderBook(s(it.folderFrom)).where,
          it.folderTo ? `Moves to ${s(it.folderTo)}` : '',
          ...(Array.isArray(it.fields) ? it.fields.map(fieldText) : []),
          ...(Array.isArray(it.reviews) ? it.reviews.map((r) => s(r.text)) : [])
        ]}
        audio={{ library, folder: s(it.folderFrom) || null, absItemId: s(it.absItemId) || null }}
        {...absLink(it)}
      />
    {/if}
  {/each}
</StepListView>
