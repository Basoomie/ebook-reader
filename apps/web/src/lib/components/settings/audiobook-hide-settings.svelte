<script lang="ts">
  /**
   * @license BSD-3-Clause
   * Copyright (c) 2026, ッツ Reader Authors
   * All rights reserved.
   */

  /**
   * Settings › Library › Book page: "Hide the Audiobook section for books in these libraries
   * or with these tags" (2026-12-04; the user's answers: Library › Book page, a checkbox per
   * Calibre library, tags as chips). Tags are picked from the library's own tags (2026-12-04,
   * the user: adding a tag that doesn't exist makes no sense), never typed in free. One global
   * (synced) value; empty by default. The libraries and suggestions come from the library
   * server; without it, what is stored still shows and can be removed.
   */
  import { onDestroy, onMount } from 'svelte';
  import Fa from 'svelte-fa';
  import { faXmark } from '@fortawesome/free-solid-svg-icons';
  import { audiobookHideFor$, normalizeHideFor } from '$lib/audio/audiobook-hide';
  import { LibraryApi } from '$lib/library/api';
  import { getLibraryStore } from '$lib/library/library-db';
  import { libraryRequestTimeoutSeconds$ } from '$lib/library/settings';
  import type { NameCount } from '$lib/library/query/suggest';

  export let labelledby = '';

  /** How many of the library's tags the picker lists at once (the server's most). */
  const PICKER_TAGS = 50;

  let api: LibraryApi | null = null;
  let libraries: { id: string; name: string }[] | null = null;
  let librariesError = '';
  let tagText = '';
  let suggestions: NameCount[] = [];
  let suggestFor: string | null = null;
  let tagsError = '';
  let suggestTimer: ReturnType<typeof setTimeout> | undefined;
  let destroyed = false;

  $: hideFor = normalizeHideFor($audiobookHideFor$);
  /** Stored library ids the server doesn't list (removed, or not reachable). */
  $: unknownLibraries = libraries
    ? hideFor.libraries.filter((id) => !libraries?.some((l) => l.id === id))
    : hideFor.libraries;
  $: shownSuggestions = suggestions.filter((s) => !hideFor.tags.includes(s.name));

  onMount(async () => {
    const c = await getLibraryStore()
      .getConnection()
      .catch(() => null);
    if (!c) {
      librariesError = 'Connect this device to the library server to choose libraries.';
      return;
    }
    const t = Math.max(0, Number(libraryRequestTimeoutSeconds$.getValue()) || 0);
    api = new LibraryApi(c.serverUrl, c.token, t);
    void suggest('');
    try {
      const all = (await api.libraries()).libraries;
      if (!destroyed) libraries = all.map((l) => ({ id: l.id, name: l.name }));
    } catch {
      if (!destroyed) librariesError = 'The library server can’t be reached right now.';
    }
  });

  onDestroy(() => {
    destroyed = true;
    clearTimeout(suggestTimer);
  });

  function save(next: { libraries: string[]; tags: string[] }) {
    audiobookHideFor$.next(normalizeHideFor(next));
  }

  function setLibrary(id: string, on: boolean) {
    const rest = hideFor.libraries.filter((l) => l !== id);
    save({ ...hideFor, libraries: on ? [...rest, id] : rest });
  }

  function addTag(tag: string) {
    const name = tag.trim();
    if (!name) return;
    save({ ...hideFor, tags: [...hideFor.tags.filter((t) => t !== name), name] });
    // Back to the whole list for the next pick.
    clearTimeout(suggestTimer);
    tagText = '';
    void suggest('');
  }

  function removeTag(tag: string) {
    save({ ...hideFor, tags: hideFor.tags.filter((t) => t !== tag) });
  }

  function onTagInput() {
    clearTimeout(suggestTimer);
    if (!api) return;
    const text = tagText.trim();
    suggestTimer = setTimeout(() => void suggest(text), 200);
  }

  async function suggest(text: string) {
    if (!api) return;
    suggestFor = text;
    try {
      const found = await api.names({ field: 'tag', text, limit: PICKER_TAGS });
      if (!destroyed && suggestFor === text) {
        suggestions = found;
        tagsError = '';
      }
    } catch {
      if (!destroyed && suggestFor === text) {
        suggestions = [];
        tagsError = 'The library server can’t be reached right now.';
      }
    }
  }

  async function onTagKey(e: KeyboardEvent) {
    if (e.key !== 'Enter') return;
    e.preventDefault();
    // Enter picks the best match of the library's tags for exactly what is typed (looked up
    // now, never the list of an earlier text); text that matches none adds nothing.
    const text = tagText.trim();
    if (!text || !api) return;
    clearTimeout(suggestTimer);
    await suggest(text);
    if (destroyed || tagText.trim() !== text || suggestFor !== text) return;
    const first = suggestions.find((s) => !hideFor.tags.includes(s.name));
    if (first) addTag(first.name);
  }
</script>

<div class="flex flex-col gap-4" role="group" aria-labelledby={labelledby}>
  <div>
    <h4 class="text-sm font-bold">Libraries</h4>
    {#if libraries}
      <ul class="mt-2 flex flex-col gap-1" data-testid="audiobook-hide-libraries">
        {#each libraries as library (library.id)}
          <li>
            <label class="flex min-h-[2.75rem] items-center gap-3">
              <input
                type="checkbox"
                checked={hideFor.libraries.includes(library.id)}
                data-testid="audiobook-hide-library"
                data-library={library.name}
                on:change={(e) => setLibrary(library.id, e.currentTarget.checked)}
              />
              <span>{library.name}</span>
            </label>
          </li>
        {/each}
      </ul>
    {:else if librariesError}
      <p class="mt-2 text-sm text-c-muted" data-testid="audiobook-hide-libraries-error">
        {librariesError}
      </p>
    {:else}
      <p class="mt-2 text-sm text-c-muted">Loading the libraries…</p>
    {/if}
    {#each unknownLibraries as id (id)}
      <label class="flex min-h-[2.75rem] items-center gap-3">
        <input type="checkbox" checked on:change={() => setLibrary(id, false)} />
        <span class="text-c-muted">A library the server doesn’t list now ({id})</span>
      </label>
    {/each}
  </div>

  <div>
    <h4 class="text-sm font-bold">Tags</h4>
    {#if hideFor.tags.length}
      <ul class="mt-2 flex flex-wrap gap-2" data-testid="audiobook-hide-tags">
        {#each hideFor.tags as tag (tag)}
          <li class="c-chip c-chip-sm gap-2" data-testid="audiobook-hide-tag">
            <span>{tag}</span>
            <button
              type="button"
              class="c-btn c-btn-ghost c-btn-icon c-btn-sm"
              aria-label="Remove {tag}"
              data-testid="audiobook-hide-tag-remove"
              on:click={() => removeTag(tag)}
            >
              <Fa icon={faXmark} />
            </button>
          </li>
        {/each}
      </ul>
    {/if}
    <input
      class="c-input mt-2 block w-full sm:w-72"
      type="text"
      placeholder="Find a tag in the library"
      aria-label="Find a tag to add"
      data-testid="audiobook-hide-tag-input"
      disabled={!api}
      bind:value={tagText}
      on:input={onTagInput}
      on:keydown={onTagKey}
    />
    {#if !api}
      <p class="mt-2 text-sm text-c-muted" data-testid="audiobook-hide-tags-error">
        {librariesError || 'Loading the library’s tags…'}
      </p>
    {:else if tagsError}
      <p class="mt-2 text-sm text-c-muted" data-testid="audiobook-hide-tags-error">{tagsError}</p>
    {:else if suggestFor !== null && !shownSuggestions.length}
      <p class="mt-2 text-sm text-c-muted" data-testid="audiobook-hide-tags-none">
        {!tagText.trim()
          ? 'No more tags to pick.'
          : suggestions.length
            ? 'Already added.'
            : 'No tag in the library matches that.'}
      </p>
    {:else}
      <ul
        class="mt-2 flex max-h-48 flex-wrap gap-2 overflow-y-auto"
        data-testid="audiobook-hide-tag-suggestions"
        aria-label="Tags in the library"
      >
        {#each shownSuggestions as s (s.name)}
          <li>
            <button
              type="button"
              class="c-chip c-chip-sm"
              data-testid="audiobook-hide-tag-suggestion"
              on:click={() => addTag(s.name)}
            >
              {s.name}
              <span class="text-c-muted">{s.count.toLocaleString()}</span>
            </button>
          </li>
        {/each}
      </ul>
      {#if suggestions.length >= PICKER_TAGS}
        <p class="mt-1 text-xs text-c-muted">The most used tags; type to narrow the list.</p>
      {/if}
    {/if}
  </div>
</div>
