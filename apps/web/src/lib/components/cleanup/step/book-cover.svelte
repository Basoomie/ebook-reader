<script lang="ts">
  /**
   * @license BSD-3-Clause
   * Copyright (c) 2026, ッツ Reader Authors
   * All rights reserved.
   */

  /**
   * A book's cover on the cleanup pages (the prototype's `.cover`, 52×74): the real picture when
   * the book has one, else the plain box "No cover yet" (`.cover.none`), which is also what shows
   * while the picture is looked up and whenever it can't be had.
   *
   *   <BookCover library={readerLibraryId} calibreId={n} />   a Calibre book
   *   <BookCover audio={{ library, unitKey?, absItemId?, folder? }} />   an audiobook
   *   <BookCover none />   a thing with no cover
   *
   * `title` is the picture's alt text; without it the picture is decoration (the row names the
   * book beside it). The look-ups are batched and kept by book-cover-client.ts; a row only uses
   * this.
   */
  import { onDestroy, onMount } from 'svelte';
  import { acquireAudioCover, calibreCover, releaseAudioCover } from './book-cover-client';
  import { audioCoverKey, type AudioCoverKey } from './book-cover-loader';

  export let library: string | null = null;
  export let calibreId: number | null = null;
  export let audio: AudioCoverKey | null = null;
  export let none = false;
  export let title = '';

  let box: HTMLElement;
  let mounted = false;
  /** Near the screen (audiobook pictures are fetched only then). */
  let near = false;
  let observer: IntersectionObserver | null = null;

  let src: string | null = null;
  /** What `src` is of, so an answer for a book the row no longer shows is dropped. */
  let shownKey = '';
  let heldAudio: AudioCoverKey | null = null;

  $: wanted = none
    ? ''
    : audio
      ? `a:${audioCoverKey(audio) ?? ''}`
      : library && calibreId
        ? `c:${library}\u0000${calibreId}`
        : '';
  $: if (mounted) void show(wanted, near);

  function dropAudio() {
    if (heldAudio) releaseAudioCover(heldAudio);
    heldAudio = null;
  }

  async function show(key: string, isNear: boolean) {
    if (key === shownKey) return;
    // An audiobook's picture waits until its row is near the screen.
    if (key.startsWith('a:') && !isNear) {
      if (shownKey) {
        dropAudio();
        shownKey = '';
        src = null;
      }
      return;
    }
    dropAudio();
    shownKey = key;
    src = null;
    if (!key || key === 'a:') return;
    let url: string | null = null;
    try {
      if (key.startsWith('a:') && audio) {
        const ref = { ...audio };
        heldAudio = ref;
        url = await acquireAudioCover(ref);
      } else if (library && calibreId) {
        url = await calibreCover(library, calibreId);
      }
    } catch {
      url = null;
    }
    if (shownKey === key) src = url;
  }

  onMount(() => {
    mounted = true;
    if (typeof IntersectionObserver === 'undefined') {
      near = true;
      return;
    }
    observer = new IntersectionObserver(
      (entries) => {
        if (entries.some((e) => e.isIntersecting)) {
          near = true;
          observer?.disconnect();
          observer = null;
        }
      },
      { rootMargin: '300px' }
    );
    observer.observe(box);
  });

  onDestroy(() => {
    observer?.disconnect();
    shownKey = '\u0000gone';
    dropAudio();
  });
</script>

<span
  class="cover"
  class:none={!src}
  role={src ? undefined : 'img'}
  aria-label={src ? undefined : 'No cover yet'}
  bind:this={box}
>
  {#if src}
    <img
      {src}
      alt={title}
      loading="lazy"
      decoding="async"
      draggable="false"
      on:error={() => (src = null)}
    />
  {:else}
    <span>No cover yet</span>
  {/if}
</span>

<style>
  .cover {
    display: grid;
    flex: none;
    width: 52px;
    height: 74px;
    overflow: hidden;
    border-radius: 4px;
    box-shadow: var(--c-cover-shadow);
  }
  img {
    width: 100%;
    height: 100%;
    object-fit: cover;
  }
  .none {
    place-items: center;
    padding: 2px;
    border: var(--c-border-width) dashed var(--c-line-strong);
    background: var(--c-track);
    box-shadow: none;
    color: var(--c-muted);
    font-size: 9px;
    font-weight: 500;
    line-height: 1.1;
    text-align: center;
  }
  :global(html.eink) .cover {
    box-shadow: none;
  }
  :global(html.eink) .cover:not(.none) {
    border: var(--c-border-width) solid var(--c-line);
  }
</style>
