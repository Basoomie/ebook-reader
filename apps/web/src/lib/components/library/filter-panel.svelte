<script context="module" lang="ts">
  import type { PanelKind } from '$lib/library/query/filter-panel';

  /** Open sections and full lists stay as you left them while the app is open. */
  const openSections = new Set<PanelKind>(['format', 'audience', 'genre']);
  const fullLists = new Set<PanelKind>();
</script>

<script lang="ts">
  /**
   * @license BSD-3-Clause
   * Copyright (c) 2026, ッツ Reader Authors
   * All rights reserved.
   */

  /**
   * The Library's Filters panel (2026-12-27; approved prototype, .claude/rules/
   * library-features.md): the tags the cleanup gives books, to tick instead of type. The
   * search text is the only state (query/filter-panel.ts); a tick sends the new text with
   * on:change. This is the list; the page puts it beside the books or in a sheet on a phone.
   *
   * Nothing moves while ticking: the rows keep the order of the whole library, a tag without
   * books is dimmed in place, the Any/All switch has its room reserved.
   */
  import { createEventDispatcher } from 'svelte';
  import type { FacetAnswer } from '$lib/library/facets';
  import { AUDIENCE_GENRES } from '$lib/library/audience';
  import {
    PANEL_TERMS,
    panelPicks,
    setPanelMode,
    togglePanelTag,
    type PanelPicks,
    type PanelTerm
  } from '$lib/library/query/filter-panel';
  import { parseQuery } from '$lib/library/query/parse';
  import type { TermLang } from '$lib/library/tag-terms';

  /** The search text. */
  export let query: string;
  /** The numbers; null until they arrive. */
  export let answer: FacetAnswer | null;
  /** The numbers can't be had (an older server): the tags without numbers. */
  export let failed = false;
  /** Why the last tick couldn't be added. */
  export let problem = '';
  /** What the numbers count: "books", "series", "authors". */
  export let noun = 'books';

  const dispatch = createEventDispatcher<{ change: string }>();

  /** `one`: a book has one answer, so there is no Any/All switch. */
  const SECTIONS: { kind: PanelKind; label: string; first: number; one?: boolean }[] = [
    { kind: 'format', label: 'Format', first: Infinity, one: true },
    { kind: 'audience', label: 'Audience', first: Infinity, one: true },
    { kind: 'genre', label: 'Genre', first: 8 },
    { kind: 'subject', label: 'Nonfiction subject', first: Infinity },
    { kind: 'story', label: 'Story', first: 10 },
    { kind: 'adaptation', label: 'Adapted into', first: Infinity }
  ];

  interface Row {
    term: PanelTerm;
    /** Part of the row above (BL and TL are for female readers). */
    sub: boolean;
    label: string;
    other: string;
    state: 'off' | 'in' | 'out';
    count: number | null;
    disabled: boolean;
    hidden: boolean;
  }

  interface Section {
    kind: PanelKind;
    label: string;
    one: boolean;
    open: boolean;
    picked: number;
    modes: boolean;
    all: boolean;
    rows: Row[];
    /** "Show all 22" / "Show fewer"; '' = every row always shows. */
    more: string;
  }

  let folds = 0;

  $: parsed = parseQuery(query);
  $: picks = parsed.ok ? panelPicks(parsed.query) : new Map();
  $: lang = answer?.lang ?? 'ja';
  $: sections = build(picks, answer, lang, parsed.ok, folds);

  function build(
    now: PanelPicks,
    numbers: FacetAnswer | null,
    labels: TermLang,
    usable: boolean,
    _folds: number
  ): Section[] {
    // An older server, or one that hasn't worked the audiences out yet, has no numbers for them.
    const shown = SECTIONS.filter(
      (s) => s.kind !== 'audience' || numbers?.counts['audience-male'] !== undefined
    );
    return shown.map(({ kind, label, first, one }) => {
      const pick = now.get(kind);
      const open = openSections.has(kind);
      const full = fullLists.has(kind);
      const terms = PANEL_TERMS.filter((t) => t.kind === kind);
      // The Audience rows keep their own order.
      if (numbers && kind !== 'audience') {
        terms.sort((a, b) => (numbers.totals[b.id] ?? 0) - (numbers.totals[a.id] ?? 0));
      }
      return {
        kind,
        label,
        one: !!one,
        open,
        picked: (pick?.include.length ?? 0) + (pick?.exclude.length ?? 0),
        // A book has one format: "all of them" would find nothing.
        modes: !one && open && (pick?.include.length ?? 0) > 1,
        all: pick?.all ?? false,
        more: terms.length <= first ? '' : full ? 'Show fewer' : `Show all ${terms.length}`,
        rows: terms.map((term, i) => {
          const state = pick?.include.some((v) => v.term === term)
            ? 'in'
            : pick?.exclude.some((v) => v.term === term)
              ? 'out'
              : 'off';
          const count = numbers?.counts[term.id] ?? null;
          return {
            term,
            sub: term.kind === 'audience' && !!AUDIENCE_GENRES[term.word],
            label: term[labels],
            other: term[labels === 'ja' ? 'en' : 'ja'],
            state,
            count,
            disabled: !usable || (state === 'off' && count === 0),
            hidden: i >= first && !full && state === 'off'
          };
        })
      };
    });
  }

  function flip(set: Set<PanelKind>, kind: PanelKind) {
    if (!set.delete(kind)) set.add(kind);
    folds += 1;
  }

  function send(next: string | null) {
    if (next !== null) dispatch('change', next);
  }

  const STATE_WORDS = { off: 'not picked', in: 'included', out: 'left out' };

  function spoken(row: Row, unit: string): string {
    const n = row.count === null ? '' : `, ${row.count.toLocaleString('en')} ${unit}`;
    return `${row.label}, ${STATE_WORDS[row.state]}${n}`;
  }
</script>

<p class="fp-hint">Tick once to include, again to leave out.</p>
{#if problem}
  <p class="fp-problem" role="alert" data-testid="filter-problem">{problem}</p>
{/if}
{#if !answer && !failed}
  <p class="fp-hint" role="status" data-testid="filter-loading">Loading…</p>
{:else}
  {#each sections as s (s.kind)}
    <section class="fp-section" data-testid="filter-{s.kind}">
      <div class="fp-head">
        <h3>
          <button
            type="button"
            class="fp-fold c-focus"
            aria-expanded={s.open}
            aria-controls="filter-list-{s.kind}"
            data-testid="filter-fold-{s.kind}"
            on:click={() => flip(openSections, s.kind)}
          >
            <svg viewBox="0 0 10 10" width="10" height="10" aria-hidden="true">
              <path d="m3 1 4 4-4 4" fill="none" stroke="currentColor" stroke-width="2" />
            </svg>
            {s.label}
            {#if s.picked && !s.open}<span class="fp-picked">{s.picked} picked</span>{/if}
          </button>
        </h3>
        {#if !s.one}
          <div class="fp-mode" class:fp-away={!s.modes} role="group" aria-label="{s.label}: match">
            <button
              type="button"
              class="c-focus"
              aria-pressed={!s.all}
              title="With any of the ticked tags"
              data-testid="filter-any-{s.kind}"
              on:click={() => send(setPanelMode(query, s.kind, false))}>Any</button
            >
            <button
              type="button"
              class="c-focus"
              aria-pressed={s.all}
              title="Only with every ticked tag"
              data-testid="filter-all-{s.kind}"
              on:click={() => send(setPanelMode(query, s.kind, true))}>All</button
            >
          </div>
        {/if}
      </div>
      <div id="filter-list-{s.kind}" class="fp-list" hidden={!s.open}>
        {#each s.rows as row (row.term.id)}
          <button
            type="button"
            class="fp-row fp-{row.state} c-focus"
            class:fp-sub={row.sub}
            hidden={row.hidden}
            disabled={row.disabled}
            title={row.other}
            aria-label={spoken(row, noun)}
            data-testid="filter-tag-{row.term.id}"
            data-state={row.state}
            on:click={() => send(togglePanelTag(query, row.term, lang))}
          >
            <span class="fp-box" aria-hidden="true">
              {#if row.state !== 'off'}
                <svg viewBox="0 0 12 12" width="12" height="12">
                  <path
                    d={row.state === 'in' ? 'm2 6.5 2.7 2.7L10 3.3' : 'M2 6h8'}
                    fill="none"
                    stroke="currentColor"
                    stroke-width="2.2"
                  />
                </svg>
              {/if}
            </span>
            <span class="fp-name">{row.label}</span>
            {#if row.count !== null}
              <span class="fp-count" data-testid="filter-count-{row.term.id}"
                >{row.state === 'out' && row.count ? '−' : ''}{row.count.toLocaleString('en')}</span
              >
            {/if}
          </button>
        {/each}
        {#if s.more}
          <button
            type="button"
            class="fp-more c-link"
            data-testid="filter-more-{s.kind}"
            on:click={() => flip(fullLists, s.kind)}>{s.more}</button
          >
        {/if}
      </div>
    </section>
  {/each}
{/if}

<style>
  .fp-hint {
    margin: 0;
    padding: 0.625rem 1rem 0.125rem;
    font-size: 0.8125rem;
    color: var(--c-muted);
  }
  .fp-problem {
    margin: 0;
    padding: 0.5rem 1rem;
    font-size: 0.875rem;
    font-weight: 500;
    color: var(--c-seal);
  }
  .fp-section + .fp-section {
    border-top: 1px solid var(--c-line);
  }
  .fp-head {
    display: flex;
    align-items: center;
    padding-right: 0.5rem;
  }
  h3 {
    flex: 1;
    min-width: 0;
    margin: 0;
  }
  .fp-fold {
    display: flex;
    align-items: center;
    gap: 0.5rem;
    width: 100%;
    min-height: 2.75rem;
    padding: 0 0.5rem 0 1rem;
    text-align: left;
    font-size: 0.875rem;
    font-weight: 700;
  }
  .fp-fold svg {
    flex: none;
    color: var(--c-muted);
    transition: transform 0.15s;
  }
  .fp-fold[aria-expanded='true'] svg {
    transform: rotate(90deg);
  }
  .fp-picked {
    font-weight: 400;
    font-size: 0.8125rem;
    color: var(--c-muted);
  }
  .fp-mode {
    display: flex;
    padding: 2px;
    border-radius: 8px;
    background: var(--c-soft-bg);
  }
  .fp-mode.fp-away {
    visibility: hidden;
  }
  .fp-mode button {
    min-height: calc(var(--c-btn-h-sm) - 6px);
    padding: 0 0.5625rem;
    border-radius: 6px;
    font-size: 0.8125rem;
  }
  .fp-mode button[aria-pressed='true'] {
    background: var(--c-raised);
    font-weight: 600;
    box-shadow: 0 1px 2px rgb(0 0 0 / 0.2);
  }
  .fp-list {
    padding-bottom: 0.5rem;
  }
  .fp-row {
    display: flex;
    align-items: center;
    gap: 0.625rem;
    width: 100%;
    min-height: var(--c-btn-h-sm);
    padding: 3px 1rem;
    text-align: left;
    font-size: 0.875rem;
    line-height: 1.35;
  }
  .fp-sub {
    padding-left: 2.5rem;
  }
  [hidden] {
    display: none;
  }
  .fp-row:focus-visible {
    outline-offset: -2px;
  }
  @media (hover: hover) {
    .fp-row:hover:not(:disabled) {
      background: var(--c-tint);
    }
  }
  .fp-row:disabled {
    opacity: 0.45;
    cursor: default;
  }
  .fp-box {
    flex: none;
    display: grid;
    place-items: center;
    width: 18px;
    height: 18px;
    border: 1.5px solid var(--c-muted);
    border-radius: 4px;
  }
  .fp-name {
    flex: 1;
    min-width: 0;
  }
  .fp-count {
    font-size: 0.75rem;
    font-variant-numeric: tabular-nums;
    color: var(--c-muted);
  }
  .fp-in .fp-box {
    background: var(--c-sel-bg);
    border-color: var(--c-sel-bg);
    color: var(--c-sel-ink);
  }
  .fp-in .fp-name {
    font-weight: 600;
  }
  .fp-out .fp-box {
    background: var(--c-seal);
    border-color: var(--c-seal);
    color: #fff;
  }
  .fp-out .fp-name {
    color: var(--c-muted);
    text-decoration: line-through;
  }
  .fp-out .fp-count {
    font-weight: 600;
    color: var(--c-seal);
  }
  :global(html.catalogue-dark:not(.eink)) .fp-out .fp-count {
    color: #f08e76;
  }
  .fp-more {
    min-height: 2.5rem;
    margin-left: 2.75rem;
    font-size: 0.875rem;
  }
  :global(html.eink) .fp-mode {
    border: 1px solid #000;
  }
  :global(html.eink) .fp-mode button[aria-pressed='true'] {
    background: #000;
    color: #fff;
    box-shadow: none;
  }
  :global(html.eink) .fp-fold svg {
    transition: none;
  }
  @media (prefers-reduced-motion: reduce) {
    .fp-fold svg {
      transition: none;
    }
  }
</style>
