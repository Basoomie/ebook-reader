<script lang="ts">
  /**
   * @license BSD-3-Clause
   * Copyright (c) 2026, ッツ Reader Authors
   * All rights reserved.
   */

  /**
   * "Look for tags in my books" (Library cleanup › Settings › Libraries and your tags; drawing 4,
   * 2026-12-29): which of your tags, in which libraries, and what the AI is asked about, each
   * with its count and price as they are now. One button finds and writes.
   */
  import { createEventDispatcher, onDestroy } from 'svelte';
  import Modal from '$lib/components/modal/modal.svelte';
  import ModalSection from '$lib/components/modal/modal-section.svelte';
  import type {
    CleanupApi,
    TagLookPrice,
    TagLookScope,
    TagLookStatus
  } from '$lib/cleanup/cleanup-api';
  import { aboutMoney, startText } from '$lib/cleanup/tag-look-text';
  import { n } from '$lib/cleanup/cleanup-text';

  export let api: CleanupApi;
  export let status: TagLookStatus;
  /** Set by dialogManager.open: the look that started, or undefined when closed. */
  export let resolver: (value: TagLookStatus | undefined) => void = () => {};

  const dispatch = createEventDispatcher<{ close: void }>();

  let tags = status.tags.map((t) => t.id);
  let libraries = status.libraries.map((l) => l.id);
  let scope: TagLookScope = status.ai ? 'free' : 'word';
  let price: TagLookPrice | null = null;
  let error = '';
  let busy = false;

  const toggled = (list: string[], id: string) =>
    list.includes(id) ? list.filter((x) => x !== id) : [...list, id];

  // The counts and prices follow the choices; only the newest question's answer counts.
  let asked = 0;
  let timer: ReturnType<typeof setTimeout> | undefined;
  async function ask() {
    const mine = ++asked;
    price = null;
    error = '';
    if (!tags.length || !libraries.length) return;
    try {
      const got = await api.tagLookPrice(tags, libraries);
      if (mine === asked) price = got;
    } catch (err) {
      if (mine === asked) error = (err as Error).message;
    }
  }
  function choose() {
    asked += 1;
    price = null;
    clearTimeout(timer);
    timer = setTimeout(ask, 250);
  }
  void ask();
  onDestroy(() => {
    asked += 1;
    clearTimeout(timer);
  });

  $: none = !tags.length ? 'Choose a tag.' : !libraries.length ? 'Choose a library.' : '';
  $: cost = scope === 'free' ? 0 : (price?.[scope].price ?? null);
  $: figures = (what: 'word' | 'all', p: TagLookPrice | null, missing: string) =>
    missing
      ? ''
      : p
        ? `${n(p[what].books)} ${p[what].books === 1 ? 'book' : 'books'}, ${aboutMoney(p[what].price)}`
        : 'Counting…';
  $: scopes = [
    {
      id: 'word' as const,
      name: 'Books that use the word in their title or blurb',
      line: figures('word', price, none)
    },
    { id: 'all' as const, name: 'Every book', line: figures('all', price, none) },
    { id: 'free' as const, name: 'No books, free sources only', line: '' }
  ];

  function close(value?: TagLookStatus) {
    resolver(value);
    dispatch('close');
  }

  async function start() {
    if (busy || cost === null || none) return;
    busy = true;
    error = '';
    try {
      close(await api.startTagLook({ tags, libraries, scope, price: cost }));
    } catch (err) {
      const why = (err as Error).message;
      await ask();
      error = why;
    } finally {
      busy = false;
    }
  }
</script>

<Modal title="Look for tags in my books" testid="tag-look" on:close={() => close()}>
  <ModalSection title="Tags">
    <div class="flex flex-wrap gap-2" role="group" aria-label="Tags">
      {#each status.tags as t (t.id)}
        <button
          type="button"
          class="c-chip"
          aria-pressed={tags.includes(t.id)}
          data-testid="tag-look-tag"
          on:click={() => {
            tags = toggled(tags, t.id);
            choose();
          }}>{t.name}</button
        >
      {/each}
    </div>
  </ModalSection>
  <ModalSection title="Libraries">
    <div class="flex flex-wrap gap-2" role="group" aria-label="Libraries">
      {#each status.libraries as l (l.id)}
        <button
          type="button"
          class="c-chip"
          aria-pressed={libraries.includes(l.id)}
          data-testid="tag-look-library"
          on:click={() => {
            libraries = toggled(libraries, l.id);
            choose();
          }}>{l.name}</button
        >
      {/each}
    </div>
  </ModalSection>
  <ModalSection title="Free, always included">
    <p class="text-sm">
      Tags stated by RanobeDB, by AniList and MangaUpdates, or by the story’s author on Kakuyomu.
    </p>
  </ModalSection>
  <ModalSection title="Also ask the AI about">
    {#if status.ai}
      <p class="mb-2 text-sm" data-testid="tag-look-no-ai">
        The AI can’t be asked now: {status.ai}
        <a class="underline" href="/settings?tab=ai" on:click={() => close()}>Settings › AI</a>
      </p>
    {/if}
    <div role="radiogroup" aria-label="Also ask the AI about">
      {#each scopes as s (s.id)}
        <label class="flex min-h-[2.75rem] items-center gap-3 py-1">
          <input
            type="radio"
            class="h-5 w-5 shrink-0"
            name="tag-look-scope"
            value={s.id}
            bind:group={scope}
            disabled={!!status.ai && s.id !== 'free'}
            data-testid="tag-look-{s.id}"
          />
          <span class="min-w-0">
            <span class="block text-sm font-semibold">{s.name}</span>
            {#if s.line}<span class="block text-sm text-c-muted">{s.line}</span>{/if}
          </span>
        </label>
      {/each}
    </div>
  </ModalSection>
  <svelte:fragment slot="status">
    {#if error}<span class="text-c-seal" role="alert" data-testid="tag-look-error">{error}</span>
    {:else if none}<span>{none}</span>{/if}
  </svelte:fragment>
  <svelte:fragment slot="footer">
    <button
      type="button"
      class="c-btn c-btn-primary"
      disabled={busy || cost === null || !!none}
      data-testid="tag-look-start"
      on:click={start}>{cost === null ? 'Find and write the tags' : startText(cost)}</button
    >
  </svelte:fragment>
</Modal>
