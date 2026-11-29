<script lang="ts">
  /**
   * @license BSD-3-Clause
   * Copyright (c) 2026, ッツ Reader Authors
   * All rights reserved.
   */

  /**
   * Tier lists (2026-11-28): the list as one image. A preview at reduced size, two options
   * (empty ranks, titles under covers), Save (JPEG) and Copy (PNG: the only picture type
   * browsers put on the clipboard). Copy needs a secure page (HTTPS or localhost), so on
   * plain http it isn't shown and appears by itself once the app is on HTTPS.
   */
  import { createEventDispatcher, onDestroy, onMount } from 'svelte';
  import { faCopy, faDownload } from '@fortawesome/free-solid-svg-icons';
  import Fa from 'svelte-fa';
  import Modal from '$lib/components/modal/modal.svelte';
  import { downloadBlob } from '$lib/functions/download-blob';
  import { canvasToPng, loadCover, loadImageFonts, type CoverImage } from '$lib/image/canvas-text';
  import {
    canvasToJpeg,
    drawTierImage,
    layoutTierImage,
    themeColors,
    tierImageFileName,
    type ImageContent,
    type ImageOptions
  } from '$lib/tier-lists/tier-image';

  export let content: ImageContent;
  export let resolver: (value: undefined) => void = () => {};

  const dispatch = createEventDispatcher<{ close: void }>();

  let options: ImageOptions = { keepEmpty: false, showTitles: false };
  let canvas: HTMLCanvasElement | undefined;
  let covers: CoverImage[][] = [];
  let ready = false;
  let loaded = 0;
  let busy = false;
  let status = '';
  let canCopy = false;
  let destroyed = false;
  let timer: ReturnType<typeof setTimeout> | undefined;

  $: total = content.ranks.reduce((n, r) => n + r.items.length, 0);
  $: if (ready) schedule(options);

  onMount(async () => {
    try {
      canCopy =
        window.isSecureContext &&
        typeof ClipboardItem !== 'undefined' &&
        typeof navigator.clipboard?.write === 'function';
    } catch {
      canCopy = false;
    }
    await loadImageFonts().catch(() => {});
    covers = await loadAll();
    if (destroyed) return;
    ready = true;
  });

  onDestroy(() => {
    destroyed = true;
    clearTimeout(timer);
  });

  /** Every cover, 8 at a time (a list holds up to 500). */
  async function loadAll(): Promise<CoverImage[][]> {
    const out: CoverImage[][] = content.ranks.map((r) => r.items.map(() => null));
    const jobs = content.ranks.flatMap((r, ri) => r.items.map((item, ii) => ({ ri, ii, item })));
    let next = 0;
    const worker = async () => {
      while (next < jobs.length && !destroyed) {
        const job = jobs[next++];
        out[job.ri][job.ii] = await loadCover(job.item.coverUrl);
        loaded++;
      }
    };
    await Promise.all(Array.from({ length: 8 }, worker));
    return out;
  }

  function close() {
    resolver(undefined);
    dispatch('close');
  }

  function schedule(o: ImageOptions) {
    clearTimeout(timer);
    timer = setTimeout(() => draw(o), 30);
  }

  function draw(o: ImageOptions) {
    if (!canvas) return;
    const layout = layoutTierImage(content, o);
    canvas.width = Math.round(layout.width * layout.scale);
    canvas.height = Math.round(layout.height * layout.scale);
    const ctx = canvas.getContext('2d');
    if (!ctx) return;
    try {
      drawTierImage(ctx, content, o, covers, themeColors(), layout);
    } catch (error) {
      status = `The image could not be drawn: ${(error as Error).message}`;
    }
  }

  async function run(work: () => Promise<string>) {
    if (busy || !canvas) return;
    busy = true;
    status = 'Making the image…';
    try {
      draw(options);
      status = await work();
    } catch (error) {
      status = `Something went wrong: ${(error as Error)?.message ?? error}`;
    } finally {
      busy = false;
    }
  }

  function save() {
    run(async () => {
      downloadBlob(await canvasToJpeg(canvas!), tierImageFileName(new Date(), content.name));
      return 'Image saved.';
    });
  }

  function copy() {
    run(async () => {
      const blob = await canvasToPng(canvas!);
      await navigator.clipboard.write([new ClipboardItem({ 'image/png': blob })]);
      return 'Image copied.';
    });
  }
</script>

<Modal
  title="Tier list image"
  subtitle={content.name}
  size="lg"
  testid="tier-image"
  on:close={close}
>
  <div class="flex flex-col gap-4">
    {#if !ready}
      <p class="text-c-muted" role="status" data-testid="tier-image-loading">
        Loading covers… {loaded.toLocaleString('en')} of {total.toLocaleString('en')}
      </p>
    {/if}
    <div class="c-tier-image-frame" class:invisible={!ready}>
      <canvas bind:this={canvas} class="c-tier-image-canvas" data-testid="tier-image-canvas" />
    </div>
    <div class="flex flex-wrap gap-x-6 gap-y-1">
      <label class="flex min-h-[2.75rem] items-center gap-3">
        <input
          type="checkbox"
          class="h-5 w-5"
          checked={options.keepEmpty}
          data-testid="tier-image-empty"
          on:change={(ev) => (options = { ...options, keepEmpty: ev.currentTarget.checked })}
        />
        Show empty ranks
      </label>
      <label class="flex min-h-[2.75rem] items-center gap-3">
        <input
          type="checkbox"
          class="h-5 w-5"
          checked={options.showTitles}
          data-testid="tier-image-titles"
          on:change={(ev) => (options = { ...options, showTitles: ev.currentTarget.checked })}
        />
        Titles under covers
      </label>
    </div>
  </div>

  <svelte:fragment slot="status">
    <span role="status" data-testid="tier-image-status">{status}</span>
  </svelte:fragment>
  <svelte:fragment slot="footer">
    {#if canCopy}
      <button
        type="button"
        class="c-btn c-btn-secondary"
        disabled={busy || !ready}
        data-testid="tier-image-copy"
        on:click={copy}
      >
        <Fa icon={faCopy} /> Copy
      </button>
    {/if}
    <button
      type="button"
      class="c-btn c-btn-primary"
      disabled={busy || !ready}
      data-testid="tier-image-save"
      on:click={save}
    >
      <Fa icon={faDownload} /> Save JPEG
    </button>
  </svelte:fragment>
</Modal>

<style>
  .c-tier-image-frame {
    max-height: 60vh;
    overflow: auto;
    outline: 1px solid var(--c-line);
  }

  .c-tier-image-canvas {
    display: block;
    width: 100%;
    height: auto;
  }
</style>
