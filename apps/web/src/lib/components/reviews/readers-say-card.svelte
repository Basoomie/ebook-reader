<script lang="ts">
  /**
   * @license BSD-3-Clause
   * Copyright (c) 2026, ッツ Reader Authors
   * All rights reserved.
   */

  /**
   * "What readers say" (2026-12-06, docs/design/what-readers-say.md): the AI card at the top of
   * the reviews panel. Short points, one view each, in the book's language, each with how many
   * reviews say it; its count opens those reviews in their tab. Never a spoiler (the server
   * checks every point). The same language buttons as the summaries and descriptions.
   *
   * While the panel is open the card is asked for (`ask`): a book with enough reviews gets one
   * written (about 20 s), shown on one line until then. A book without enough reviews shows
   * nothing. Never breaks the panel: a failure is one line.
   */
  import { createEventDispatcher, onDestroy } from 'svelte';
  import type {
    LibraryApi,
    ReadersSayPoint,
    ReadersSayTranslation,
    ReadersSayView,
    ReviewSite
  } from '$lib/library/api';
  import LanguagePicker from '$lib/components/summaries/language-picker.svelte';
  import { languageChoices } from '$lib/summaries/summary-page';
  import { summaryLanguages$ } from '$lib/summaries/settings';
  import {
    cardShows,
    countText,
    fromLine,
    pointTarget,
    shouldPoll,
    shownTexts
  } from '$lib/reviews/readers-say';

  export let api: LibraryApi;
  export let bookId: string;
  /** The panel's tabs (a point opens reviews only in a shown tab). */
  export let sites: ReviewSite[] = [];

  const dispatch = createEventDispatcher<{ cite: { site: ReviewSite; ids: string[] } }>();

  let view: ReadersSayView | null = null;
  let translation: ReadersSayTranslation | null = null;
  let lang = '';
  let off = false;
  let tries = 0;
  let timer: ReturnType<typeof setTimeout> | null = null;
  let busy = false;
  let destroyed = false;
  let loadedFor = '';

  $: shows = cardShows(view);
  $: choices = view && !off ? languageChoices(view.lang, $summaryLanguages$) : [];
  $: if (view && (!lang || !choices.some((c) => c.lang === lang))) lang = view.lang;
  $: texts = view ? shownTexts(view, lang === view?.lang ? null : translation) : null;

  async function load(ask = true): Promise<void> {
    if (timer) clearTimeout(timer);
    timer = null;
    const forBook = bookId;
    try {
      const v = await api.readersSay(forBook, ask, { timeoutSeconds: 20 });
      if (destroyed || forBook !== bookId) return;
      view = v;
      if (shouldPoll(v) && tries < 80) {
        tries += 1;
        timer = setTimeout(() => void load(true), tries < 20 ? 3000 : 15000);
      }
    } catch (err) {
      // An older server, or one without the AI layer: no card, nothing said.
      if ((err as { status?: number })?.status === 503) off = true;
    }
  }

  async function loadTranslation(want: string, translate: boolean): Promise<void> {
    if (!view || want === view.lang) return;
    try {
      const t = await api.readersSayTranslation(bookId, want, translate, { timeoutSeconds: 20 });
      if (destroyed || want !== lang) return;
      translation = t;
      if (t.state === 'none' && !translate) return loadTranslation(want, true);
      if (t.state === 'queued') timer = setTimeout(() => void loadTranslation(want, false), 2000);
    } catch (err) {
      translation = {
        lang: want,
        state: 'failed',
        points: null,
        learners: null,
        error: (err as Error).message
      };
    }
  }

  function choose(l: string) {
    // A failed translation chosen again is asked again.
    const again = translation?.lang === l && translation.state === 'failed';
    lang = l;
    translation = null;
    void loadTranslation(l, again);
  }

  function cite(p: ReadersSayPoint) {
    const t = pointTarget(p, sites);
    if (t) dispatch('cite', t);
  }

  async function regenerate() {
    busy = true;
    try {
      view = await api.regenerateReadersSay(bookId, { timeoutSeconds: 20 });
      translation = null;
      lang = view.lang;
      tries = 0;
      void load(false);
    } catch (err) {
      view = view && { ...view, error: (err as Error).message };
    } finally {
      busy = false;
    }
  }

  $: if (bookId !== loadedFor) {
    loadedFor = bookId;
    view = null;
    translation = null;
    lang = '';
    tries = 0;
    void load(true);
  }

  onDestroy(() => {
    destroyed = true;
    if (timer) clearTimeout(timer);
  });
</script>

{#if shows.kind === 'line'}
  <p
    class="mt-3 text-sm"
    class:text-c-muted={!shows.alert}
    role={shows.alert ? 'alert' : 'status'}
    data-testid="readers-say-line"
  >
    {shows.text}
  </p>
{:else if shows.kind === 'card' && view && texts}
  <section class="c-rsay mt-3" aria-labelledby="readers-say-title" data-testid="readers-say">
    <div class="flex flex-wrap items-baseline justify-between gap-x-3 gap-y-1">
      <h3 id="readers-say-title" class="flex items-baseline gap-2">
        <span class="font-mincho font-bold text-c-label">読者の声</span>
        <span class="text-sm text-c-muted">What readers say</span>
      </h3>
      {#if choices.length > 1}
        <LanguagePicker
          {choices}
          {lang}
          label="Summary language"
          testid="readers-say-lang"
          on:choose={(e) => choose(e.detail)}
        />
      {/if}
    </div>
    <div class="mt-1 flex justify-between gap-3 text-xs text-c-muted">
      <span data-testid="readers-say-from">{fromLine(view)}</span>
      <span>AI-generated</span>
    </div>
    <ul
      class="mt-2 space-y-2"
      lang={texts.translated ? lang : view.lang}
      data-testid="readers-say-points"
    >
      {#each view.points as p, i (i)}
        <li class="flex items-start justify-between gap-3">
          <span class="text-sm leading-7">{texts.points[i]}</span>
          <button
            type="button"
            class="c-btn c-btn-ghost c-btn-sm shrink-0 select-none"
            disabled={!pointTarget(p, sites)}
            data-testid="readers-say-count"
            on:click={() => cite(p)}
          >
            <!-- Drawn by CSS, so Yomitan never scans it and cancels the tap. -->
            <span class="rs-count" aria-hidden="true" data-text={countText(p, view.lang)} />
            <span class="sr-only">Show the {p.cites.length} reviews that say this</span>
          </button>
        </li>
      {/each}
    </ul>
    {#if view.learners && texts.learners}
      <div
        class="mt-3 flex items-start justify-between gap-3 border-t border-c-line pt-2"
        data-testid="readers-say-learners"
      >
        <p class="text-sm leading-7" lang={texts.translated ? lang : view.lang}>
          <span class="text-xs text-c-muted">Learners · </span>{texts.learners}
        </p>
        <button
          type="button"
          class="c-btn c-btn-ghost c-btn-sm shrink-0 select-none"
          disabled={!pointTarget(view.learners, sites)}
          data-testid="readers-say-learners-count"
          on:click={() => view?.learners && cite(view.learners)}
        >
          <span
            class="rs-count"
            aria-hidden="true"
            data-text={countText(view.learners, view.lang)}
          />
          <span class="sr-only">Show the {view.learners.cites.length} reviews that say this</span>
        </button>
      </div>
    {/if}
    {#if translation && lang !== view.lang && translation.state === 'queued'}
      <p class="mt-2 text-xs text-c-muted" role="status">Translating… shown in the original.</p>
    {:else if translation && lang !== view.lang && translation.state === 'failed'}
      <p class="mt-2 text-xs" role="alert">
        Not translated: {translation.error ?? 'unknown error'}. Choose the language again to try
        again.
      </p>
    {/if}
    <div class="mt-2 flex flex-wrap items-center justify-between gap-2">
      <span class="text-xs text-c-muted" role="status" data-testid="readers-say-state">
        {#if view.state === 'queued' || view.state === 'writing'}
          Writing it again with the new reviews…{view.wait ? ` waiting: ${view.wait}` : ''}
        {:else if view.error}{view.error}{/if}
      </span>
      <button
        type="button"
        class="c-btn c-btn-ghost c-btn-sm"
        disabled={busy || view.state === 'queued' || view.state === 'writing'}
        data-testid="readers-say-regenerate"
        on:click={() => void regenerate()}>Write again</button
      >
    </div>
  </section>
{/if}

<style>
  .c-rsay {
    background: var(--c-tint);
    border-radius: 10px;
    padding: 0.75rem 0.875rem;
  }
  .rs-count::before {
    content: attr(data-text);
  }
</style>
