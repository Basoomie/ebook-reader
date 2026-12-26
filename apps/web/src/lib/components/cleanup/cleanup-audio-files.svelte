<script lang="ts">
  /**
   * @license BSD-3-Clause
   * Copyright (c) 2026, ッツ Reader Authors
   * All rights reserved.
   */

  /**
   * One list of audio files, or of the books they group into, as a step's panel opens it: the
   * rows with a pager. Read only. Asked for when it is shown, and again when `analysis` changes.
   */
  import type { AudioBookRow, AudioFileRow, CleanupApi } from '$lib/cleanup/cleanup-api';
  import { durationText } from '$lib/cleanup/audio-text';
  import { bytesText, n } from '$lib/cleanup/cleanup-text';

  export let api: CleanupApi;
  /** Files (stage 1 and 2's file lists) or books (the folders grouped into books). */
  export let kind: 'files' | 'books';
  export let list: string;
  /** The step's pass: the list is read again when it changes. */
  export let analysis = '';

  const PAGE = 50;
  let files: { total: number; items: AudioFileRow[] } | null = null;
  let books: { total: number; items: AudioBookRow[] } | null = null;
  let offset = 0;
  let error = '';
  let loadedFor: string | null = null;

  $: if (analysis !== loadedFor) {
    loadedFor = analysis;
    void load(offset);
  }

  async function load(at: number) {
    error = '';
    try {
      if (kind === 'files') files = await api.audioFiles(list, at, PAGE);
      else books = await api.audioBooks(list, at, PAGE);
      offset = at;
    } catch (err) {
      files = null;
      books = null;
      error = (err as Error).message;
    }
  }

  function rootLabel(root: string): string {
    return root === 'torrents' ? 'Downloads' : 'Library';
  }

  $: total = (kind === 'files' ? files?.total : books?.total) ?? null;
</script>

<div class="flex flex-col gap-3" data-testid={kind === 'files' ? 'audio-files' : 'audio-books'}>
  {#if error}<p class="c-notice text-sm" role="alert">{error}</p>{/if}
  {#if total === null && !error}
    <p class="text-sm text-c-muted">Loading…</p>
  {:else if total !== null}
    <p
      class="text-sm text-c-muted"
      data-testid={kind === 'files' ? 'audio-file-total' : 'audio-book-total'}
    >
      {n(total)}
      {kind === 'files' ? 'files' : 'books'}
    </p>
    <ul class="flex flex-col text-sm">
      {#each files?.items ?? [] as f (f.id)}
        <li class="flex flex-col gap-0.5 border-b py-2" style="border-color: var(--c-line)">
          <span class="break-all">{rootLabel(f.root)} / {f.rel_path}</span>
          {#if f.decoded_path}<span class="break-all text-c-muted">Read as: {f.decoded_path}</span
            >{/if}
          <span class="text-c-muted">
            {bytesText(f.size)}{f.format
              ? ` · ${f.format}${f.codec ? `/${f.codec}` : ''}`
              : ''}{f.duration ? ` · ${durationText(f.duration)}` : ''}{f.raw_name
              ? ' · name is not UTF-8'
              : ''}
          </span>
          {#if f.originals?.length}
            {#each f.originals as o}
              <span class="break-all text-c-muted"
                >Original: {rootLabel(o.root)} / {o.rel_path}</span
              >
            {/each}
          {/if}
          {#if f.error || f.decode_error || f.detail}
            <span class="text-c-muted">{f.error ?? f.decode_error ?? f.detail}</span>
          {/if}
        </li>
      {/each}
      {#each books?.items ?? [] as b (b.id)}
        <li class="flex flex-col gap-0.5 border-b py-2" style="border-color: var(--c-line)">
          <span class="break-all font-medium">{rootLabel(b.root)} / {b.unit_rel_path}</span>
          {#if b.name_decoded}<span class="break-all text-c-muted">Read as: {b.name_decoded}</span
            >{/if}
          <span class="text-c-muted">
            {n(b.file_count)} files · {durationText(b.total_seconds)}{b.class_reason
              ? ` · ${b.class_reason}`
              : ''}
          </span>
          {#each b.files as f}
            <span class="break-all text-c-muted">
              {f.rel_path.split('/').pop()} · {bytesText(f.size)} · {durationText(
                f.duration
              )}{f.chapter_count ? ` · ${f.chapter_count} chapters` : ''}
            </span>
          {/each}
        </li>
      {/each}
    </ul>
    {#if total > PAGE}
      <div class="flex flex-wrap items-center gap-2 text-sm">
        <button
          class="c-btn c-btn-ghost c-btn-sm"
          disabled={offset === 0}
          on:click={() => load(Math.max(0, offset - PAGE))}>Previous</button
        >
        <span>{n(offset + 1)}–{n(Math.min(total, offset + PAGE))} of {n(total)}</span>
        <button
          class="c-btn c-btn-ghost c-btn-sm"
          disabled={offset + PAGE >= total}
          on:click={() => load(offset + PAGE)}>Next</button
        >
      </div>
    {/if}
  {/if}
</div>
