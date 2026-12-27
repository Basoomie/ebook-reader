<script lang="ts">
  /**
   * @license BSD-3-Clause
   * Copyright (c) 2026, ッツ Reader Authors
   * All rights reserved.
   */

  /**
   * The reviews panel (2026-12-02, docs/design/book-reviews.md, mockups C-F): the modal frame's
   * side placement (a sheet on phones). One tab per source with reviews, in the device's order,
   * with the site's count; Amazon's AI summary first on its tab (per device); 読書メーター's best
   * 10 by ナイス with "Show more"; spoilers as the shared setting says until the book is
   * Completed. The footer says when the reviews were read and offers "Read again".
   *
   * "What readers say" (2026-12-06): the AI card at the top (per device); a point's count opens
   * its reviews in their tab, marked.
   *
   * English books (2026-12-08): Goodreads' English reviews as a tab; Amazon US's "Customers say"
   * beside the card (the Amazon summary setting), never mixed into it.
   */
  import { createEventDispatcher, tick } from 'svelte';
  import Modal from '$lib/components/modal/modal.svelte';
  import { pagePath } from '$lib/data/env';
  import ReviewItem from './review-item.svelte';
  import ReadersSayCard from './readers-say-card.svelte';
  import type { BookReviewsAnswer, LibraryApi, ReviewSite } from '$lib/library/api';
  import {
    amazonUsSummary,
    aspectText,
    GOODREADS_SWITCH_HREF,
    goodreadsMissingText,
    listedReviews,
    PAGE,
    readingMoreText,
    readOnText,
    settingText,
    SITE_NAMES,
    spoilerMode,
    spoilerWord,
    tabCount,
    tabLine,
    visibleSources,
    wholeSpoiler
  } from '$lib/reviews/reviews';
  import {
    readersSayPanel$,
    reviewAmazonSummary$,
    reviewOrder,
    reviewSources$,
    reviewSourcesEnglish$,
    reviewSpoilers$
  } from '$lib/reviews/settings';

  export let answer: BookReviewsAnswer;
  export let bookTitle = '';
  export let completed = false;
  /** The tab and review to open at (a strip card). */
  export let site: ReviewSite | null = null;
  export let reviewId: string | null = null;
  export let busy = false;
  export let error = '';
  /** For "What readers say" (none offline: no card). */
  export let api: LibraryApi | null = null;
  export let bookId = '';

  /** The reviews a point of "What readers say" opened (marked in their tab). */
  let cited = new Set<string>();

  const dispatch = createEventDispatcher<{ close: void; readAgain: void }>();

  $: order = reviewOrder($reviewSources$, $reviewSourcesEnglish$);
  $: tabs = visibleSources(answer, order);
  $: goodreadsMissing = goodreadsMissingText(answer, order);
  $: usSummary = $reviewAmazonSummary$ ? amazonUsSummary(answer) : null;
  $: if (!site || !tabs.includes(site)) site = tabs[0] ?? null;
  $: set = site ? answer.sources[site] : undefined;
  $: mode = spoilerMode($reviewSpoilers$, completed);
  $: listed = set ? listedReviews(set, mode) : [];
  $: hiddenCount = set ? set.reviews.length - listed.length : 0;
  $: spoilerCount = set ? set.reviews.filter((r) => wholeSpoiler(r)).length : 0;
  $: more = set ? readingMoreText(set) : null;
  $: progress = set && set.pagesWanted > 0 ? Math.min(1, set.pagesRead / set.pagesWanted) : 1;

  let shown = PAGE;
  let showHidden = false;
  $: rows = (showHidden ? (set?.reviews ?? []) : listed).slice(
    0,
    site === 'bookmeter' ? shown : undefined
  );

  /** "Read 2 Dec 2026 · the newest 40" (the setting only on 読書メーター's tab). */
  function footerText(s: NonNullable<typeof set>): string {
    const when = readOnText(s.checkedAt);
    return s.site === 'bookmeter' && s.setting !== null
      ? `${when} · ${settingText(s.setting)}`
      : when;
  }

  function pick(next: ReviewSite) {
    site = next;
    shown = PAGE;
    showHidden = false;
    reviewId = null;
    cited = new Set();
    // Each tab starts at its top (the summary first on Amazon's).
    void tick().then(() => {
      const body = document.querySelector('[data-testid="reviews-panel"] .c-modal-body');
      if (body) body.scrollTop = 0;
    });
  }

  // Opened at a strip card: its review shown and scrolled to.
  let opened = false;
  $: if (!opened && reviewId && set) {
    opened = true;
    const at = set.reviews.findIndex((r) => r.id === reviewId);
    if (at >= shown) shown = at + 1;
    void tick().then(() =>
      document
        .querySelector(`[data-review-id="${CSS.escape(reviewId ?? '')}"]`)
        ?.scrollIntoView({ block: 'center' })
    );
  }

  /** A point's count: its reviews' tab, each of them marked, the first scrolled to. */
  function openCited(target: { site: ReviewSite; ids: string[] }) {
    pick(target.site);
    cited = new Set(target.ids);
    const list = answer.sources[target.site]?.reviews ?? [];
    const last = Math.max(...target.ids.map((id) => list.findIndex((r) => r.id === id)));
    if (last >= shown) shown = last + 1;
    void tick().then(() =>
      document
        .querySelector(`[data-review-id="${CSS.escape(target.ids[0] ?? '')}"]`)
        ?.scrollIntoView({ block: 'center', behavior: 'smooth' })
    );
  }

  function tabKey(e: KeyboardEvent) {
    if (e.key !== 'ArrowRight' && e.key !== 'ArrowLeft') return;
    const i = site ? tabs.indexOf(site) : -1;
    const next = tabs[(i + (e.key === 'ArrowRight' ? 1 : tabs.length - 1)) % tabs.length];
    if (next) {
      pick(next);
      void tick().then(() =>
        (document.querySelector(`[data-review-tab="${next}"]`) as HTMLElement | null)?.focus()
      );
    }
  }
</script>

<Modal
  title="Reviews"
  subtitle={bookTitle}
  size="lg"
  placement="side"
  testid="reviews-panel"
  on:close={() => dispatch('close')}
>
  <svelte:fragment slot="tabs">
    <div class="c-modal-tabs" role="tablist" aria-label="Review sources">
      {#each tabs as t (t)}
        <button
          type="button"
          role="tab"
          class="c-modal-tab"
          aria-selected={t === site}
          tabindex={t === site ? 0 : -1}
          data-review-tab={t}
          data-testid="review-tab-{t}"
          on:click={() => pick(t)}
          on:keydown={tabKey}
        >
          {SITE_NAMES[t]}
          {#if answer.sources[t]}<span class="c-count">{tabCount(answer.sources[t])}</span>{/if}
        </button>
      {/each}
    </div>
  </svelte:fragment>

  {#if api && bookId && $readersSayPanel$}
    <ReadersSayCard {api} {bookId} sites={tabs} on:cite={(e) => openCited(e.detail)} />
  {/if}

  {#if usSummary}
    <section class="c-rai mt-3" data-testid="review-amazon-us-summary">
      <div class="flex justify-between gap-3 text-xs text-c-muted">
        <span
          >Amazon US: “Customers say”{usSummary.total
            ? `, from ${tabCount(usSummary)} ratings`
            : ''}</span
        >
        <span>AI-generated by Amazon</span>
      </div>
      <p class="mt-1 text-sm leading-7">{usSummary.summary}</p>
      {#if usSummary.aspects.length}
        <div class="mt-2 flex flex-wrap gap-1.5">
          {#each usSummary.aspects.slice(0, 6) as a (a)}
            <span class="c-chip c-chip-sm">{aspectText(a)}</span>
          {/each}
        </div>
      {/if}
    </section>
  {/if}

  {#if goodreadsMissing}
    <p class="mt-4 text-sm" data-testid="review-goodreads-off">
      {goodreadsMissing}
      <a class="underline" href="{pagePath}{GOODREADS_SWITCH_HREF}">Open Store ratings</a>
    </p>
  {/if}

  {#if set && site}
    <div role="tabpanel" data-testid="review-tabpanel">
      {#if site === 'amazon_jp' && $reviewAmazonSummary$ && set.summary}
        <section class="c-rai mt-3" data-testid="review-amazon-summary">
          <div class="flex justify-between gap-3 text-xs text-c-muted">
            <span>Amazon’s AI summary of {tabCount(set)} reviews</span>
            <span>AI-generated</span>
          </div>
          <p class="mt-1 text-sm leading-7">{set.summary}</p>
          {#if set.aspects.length}
            <div class="mt-2 flex flex-wrap gap-1.5">
              {#each set.aspects.slice(0, 6) as a (a)}
                <span class="c-chip c-chip-sm">{aspectText(a)}</span>
              {/each}
            </div>
          {/if}
        </section>
      {/if}

      <div class="mt-3 flex items-center justify-between gap-3 text-xs text-c-muted">
        <span data-testid="review-tab-line">{tabLine(set)}</span>
        {#if spoilerCount && mode !== 'show'}<span>{spoilerCount} {spoilerWord(site)}</span>{/if}
      </div>
      {#if more}
        <div class="mt-2 text-sm" data-testid="review-reading-more">
          {more}
          <div
            class="c-progress mt-1 h-1.5 overflow-hidden rounded-full bg-c-track"
            role="progressbar"
            aria-label="Reading more reviews"
            aria-valuemin={0}
            aria-valuemax={100}
            aria-valuenow={Math.floor(progress * 100)}
          >
            <div class="h-full bg-c-fill" style="width: {progress * 100}%" />
          </div>
        </div>
      {/if}

      {#if !listed.length && hiddenCount && !showHidden}
        <p class="mt-4 text-sm">
          All {hiddenCount} reviews here mention the story.
          <button
            type="button"
            class="c-btn c-btn-ghost c-btn-sm"
            on:click={() => (showHidden = true)}>Show them</button
          >
        </p>
      {:else}
        {#each rows as r (r.id)}
          <ReviewItem
            {site}
            siteId={set.siteId}
            review={r}
            mode={showHidden ? 'blur' : mode}
            highlight={r.id === reviewId || cited.has(r.id)}
          />
        {/each}
        {#if site === 'bookmeter' && (showHidden ? set.reviews : listed).length > shown}
          <button
            type="button"
            class="c-btn c-btn-ghost c-btn-sm mt-2"
            data-testid="review-show-more"
            on:click={() => (shown += PAGE)}
          >
            Show {Math.min(PAGE, (showHidden ? set.reviews : listed).length - shown)} more
          </button>
        {/if}
        {#if hiddenCount && !showHidden && mode === 'hide'}
          <p class="mt-3 text-xs text-c-muted">
            {hiddenCount} reviews that mention the story are hidden until you complete the book.
          </p>
        {/if}
      {/if}
    </div>
  {:else if !usSummary && !goodreadsMissing}
    <p class="mt-4 text-sm text-c-muted">No reviews to show.</p>
  {/if}

  <div slot="footer" class="flex w-full flex-wrap items-center justify-between gap-2">
    <span class="text-xs text-c-muted" data-testid="review-read-on">
      {#if error}{error}{:else if set}{footerText(set)}{:else if usSummary}{footerText(
          usSummary
        )}{/if}
    </span>
    <button
      type="button"
      class="c-btn c-btn-ghost c-btn-sm"
      disabled={busy}
      data-testid="review-read-again"
      on:click={() => dispatch('readAgain')}>{busy ? 'Reading…' : 'Read again'}</button
    >
  </div>
</Modal>

<style>
  .c-rai {
    background: var(--c-tint);
    border-radius: 10px;
    padding: 0.75rem 0.875rem;
  }
</style>
