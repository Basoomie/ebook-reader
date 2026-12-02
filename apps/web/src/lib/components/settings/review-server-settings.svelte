<script lang="ts">
  /**
   * @license BSD-3-Clause
   * Copyright (c) 2026, ッツ Reader Authors
   * All rights reserved.
   */

  /**
   * Settings › Library › Reviews › Reading reviews (2026-12-02, docs/design/book-reviews.md): the
   * library server's settings. How many of 読書メーター's newest reviews a book's read takes (up
   * to: a book with fewer reads them all; used the next time its reviews are read), reading ahead
   * for the books you're reading, next in your series or in a collection (with its bar), and how
   * many books have reviews kept.
   */
  import { onDestroy, onMount } from 'svelte';
  import { getLibraryStore } from '$lib/library/library-db';
  import { libraryRequestTimeoutSeconds$ } from '$lib/library/settings';
  import { LibraryApi, type ReviewsProgressAnswer, type ReviewSettings } from '$lib/library/api';
  import { SITE_NAMES } from '$lib/reviews/reviews';
  import SettingChoice from './setting-choice.svelte';
  import SettingSwitch from './setting-switch.svelte';

  const PAGE_CHOICES = [
    { id: '1', text: '40' },
    { id: '3', text: '120' },
    { id: '5', text: '200' },
    { id: '10', text: '400' },
    { id: '0', text: 'All' }
  ];

  let api: LibraryApi | null = null;
  let progress: ReviewsProgressAnswer | null = null;
  let loadError = '';
  let saveError = '';
  let timer: ReturnType<typeof setInterval> | undefined;
  let pages = '1';
  let ahead = true;

  async function load(first = false) {
    if (!api) return;
    try {
      progress = await api.reviewsProgress();
      if (first) {
        pages = String(progress.settings.bookmeterPages);
        ahead = progress.settings.readAhead;
      }
      loadError = '';
    } catch (err) {
      loadError = `Reviews can't be shown: ${(err as Error).message}. They need the library server.`;
    }
  }

  onMount(async () => {
    const c = await getLibraryStore().getConnection();
    if (!c) {
      loadError = 'Connect this device to the library server to see the reviews’ settings.';
      return;
    }
    const t = Math.max(0, Number(libraryRequestTimeoutSeconds$.getValue()) || 0);
    api = new LibraryApi(c.serverUrl, c.token, t);
    await load(true);
    timer = setInterval(() => void load(), 10_000);
  });
  onDestroy(() => clearInterval(timer));

  async function save(patch: Partial<ReviewSettings>) {
    if (!api) return;
    saveError = '';
    try {
      await api.saveReviewSettings(patch);
      await load();
    } catch (err) {
      saveError = `Not saved: ${(err as Error).message}`;
    }
  }

  $: fraction = progress && progress.listed ? Math.min(1, progress.fresh / progress.listed) : 1;
  const fmt = (n: number) => n.toLocaleString('en-US');
  const siteName = (site: string) => (SITE_NAMES as Record<string, string>)[site] ?? site;
</script>

<div class="space-y-4" data-testid="reviews-server-settings">
  {#if loadError}
    <p class="text-sm text-c-muted">{loadError}</p>
  {:else if !progress}
    <p class="text-sm text-c-muted">Loading…</p>
  {:else}
    <p class="text-sm" data-testid="reviews-kept">
      {Object.entries(progress.sets)
        .map(([site, n]) => `${siteName(site)} ${fmt(n)}`)
        .join(' · ') || 'No reviews kept yet.'}
    </p>
    <div class="space-y-1.5">
      <span class="text-sm" id="reviews-pages-label">Reviews read from 読書メーター</span>
      <SettingChoice
        options={PAGE_CHOICES}
        bind:value={pages}
        labelledby="reviews-pages-label"
        testid="reviews-pages"
        on:change={(e) => void save({ bookmeterPages: Number(e.detail) })}
      />
      <p class="text-xs text-c-muted">
        Up to this many of the newest; a book with fewer reads all of them. The panel shows the 10
        with the most ナイス. 40 covers the whole list for about 75 % of the library’s books, 200
        about 90 %, All every review (the biggest lists take minutes, behind the cleanup). Used the
        next time a book’s reviews are read.
      </p>
    </div>
    <div class="space-y-1.5">
      <div class="flex items-center justify-between gap-3">
        <span class="text-sm" id="reviews-ahead-label">Read ahead</span>
        <SettingSwitch
          bind:checked={ahead}
          labelledby="reviews-ahead-label"
          testid="reviews-ahead"
          on:change={(e) => void save({ readAhead: e.detail })}
        />
      </div>
      <p class="text-xs text-c-muted">
        読書メーター reviews of the books you’re reading, next in your series or in a collection,
        read before you open them (behind the cleanup).
      </p>
      {#if progress.aheadOn && progress.listed}
        <div
          class="flex flex-wrap justify-between gap-2 text-sm"
          data-testid="reviews-ahead-progress"
        >
          <span>{fmt(progress.fresh)} of {fmt(progress.listed)} books read</span>
          {#if progress.waiting}<span class="text-c-muted">{fmt(progress.waiting)} waiting</span
            >{/if}
        </div>
        <div
          class="c-progress h-2 overflow-hidden rounded-full bg-c-track"
          role="progressbar"
          aria-label="Reading reviews ahead"
          aria-valuemin={0}
          aria-valuemax={100}
          aria-valuenow={Math.floor(fraction * 100)}
        >
          <div class="h-full bg-c-fill" style="width: {fraction * 100}%" />
        </div>
      {/if}
    </div>
    {#if saveError}<p class="text-sm text-c-seal">{saveError}</p>{/if}
    {#if progress.lastError}<p class="text-xs text-c-muted">
        Last problem: {progress.lastError}
      </p>{/if}
  {/if}
</div>
