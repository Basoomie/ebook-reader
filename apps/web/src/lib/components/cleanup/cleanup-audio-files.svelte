<script lang="ts">
  /**
   * @license BSD-3-Clause
   * Copyright (c) 2026, ッツ Reader Authors
   * All rights reserved.
   */

  /**
   * One list of audio files, or of the books they group into, as a step's panel opens it (the
   * prototype's `listPanel`): the rows, twenty a page. Read only. A single file has no cover; a
   * book of the library shows its Audiobookshelf cover, a book in the downloads "No cover yet".
   * Asked for when it is shown, and again when `analysis` changes.
   */
  import { newestOnly } from '$lib/cleanup/list-find';
  import type { AudioBookRow, AudioFileRow, CleanupApi } from '$lib/cleanup/cleanup-api';
  import { durationText, plainWords } from '$lib/cleanup/audio-text';
  import { bytesText, n } from '$lib/cleanup/cleanup-text';
  import StepBook from './step/step-book.svelte';
  import StepFile from './step/step-file.svelte';
  import StepListView from './step/step-list-view.svelte';

  export let api: CleanupApi;
  /** Files (the file lists) or books (the folders grouped into books). */
  export let kind: 'files' | 'books';
  export let list: string;
  /** The step's pass: the list is read again when it changes. */
  export let analysis = '';
  /** The audiobook library the rows are of (a library book's cover is asked for there). */
  export let library = 'japanese';

  const PAGE = 20;
  /** What the open list's search box asks for ('' = the whole list). */
  let finding = '';
  const newest = newestOnly();
  let files: AudioFileRow[] = [];
  let books: AudioBookRow[] = [];
  let total: number | null = null;
  let offset = 0;
  let error = '';
  let loadedFor: string | null = null;

  $: if (analysis !== loadedFor) {
    loadedFor = analysis;
    void load(offset);
  }

  async function load(at: number) {
    const fresh = newest();
    error = '';
    try {
      if (kind === 'files') {
        const r = await api.finding(finding).audioFiles(list, at, PAGE);
        if (!fresh()) return;
        files = r.items;
        total = r.total;
      } else {
        const r = await api.finding(finding).audioBooks(list, at, PAGE);
        if (!fresh()) return;
        books = r.items;
        total = r.total;
      }
      offset = at;
    } catch (err) {
      if (!fresh()) return;
      error = (err as Error).message;
    }
  }

  /**
   * What is wrong with a file, in the page's words first; the player's own message follows as
   * what it said (it is the only evidence there is, so it stays, marked as a quote).
   */
  function fileProblem(f: AudioFileRow): string {
    const said = (m: string) => `The cleanup’s player said: “${plainWords(m).trim()}”`;
    if (f.error) return `This file can’t be read. ${said(f.error)}`;
    if (f.decode_error)
      return `The start or the end of this file won’t play. ${said(f.decode_error)}`;
    return plainWords(f.detail);
  }
  const rootLabel = (root: string) => (root === 'torrents' ? 'Downloads' : 'Library');
  const last = (path: string) => path.split('/').filter(Boolean).pop() ?? path;
  /** A library book's folder as the covers know it: under the library's own name. */
  const folderOf = (b: AudioBookRow) =>
    b.unit_rel_path.startsWith(`${library}/`) ? b.unit_rel_path : `${library}/${b.unit_rel_path}`;
</script>

<StepListView
  {total}
  {offset}
  pageSize={PAGE}
  {error}
  testid={kind === 'files' ? 'audio-files' : 'audio-books'}
  searchBy={kind}
  search={(q) => {
    finding = q;
    return load(0);
  }}
  on:page={(e) => void load(e.detail)}
>
  {#each files as f (f.id)}
    <StepFile
      path
      name="{rootLabel(f.root)} / {f.rel_path}"
      lines={[
        f.decoded_path ? `Read as: ${f.decoded_path}` : '',
        `${bytesText(f.size)}${f.format ? ` · ${f.format}${f.codec ? `/${f.codec}` : ''}` : ''}${
          f.duration ? ` · ${durationText(f.duration)}` : ''
        }${f.raw_name ? ' · the name is not UTF-8' : ''}`,
        ...(f.originals ?? []).map((o) => `Original: ${rootLabel(o.root)} / ${o.rel_path}`),
        fileProblem(f)
      ]}
    />
  {/each}
  {#each books as b (b.id)}
    <StepBook
      card
      title={b.name_decoded ? last(b.name_decoded) : last(b.unit_rel_path)}
      lines={[
        `${rootLabel(b.root)} / ${b.unit_rel_path}`,
        `${n(b.file_count)} ${b.file_count === 1 ? 'file' : 'files'} · ${durationText(b.total_seconds)}${
          b.class_reason ? ` · ${b.class_reason}` : ''
        }`,
        ...b.files.map(
          (f) =>
            `${last(f.rel_path)} · ${bytesText(f.size)} · ${durationText(f.duration)}${
              f.chapter_count ? ` · ${n(f.chapter_count)} chapters` : ''
            }`
        )
      ]}
      audio={b.root === 'library' ? { library, folder: folderOf(b) } : null}
    />
  {/each}
</StepListView>
