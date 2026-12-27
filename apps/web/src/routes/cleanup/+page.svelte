<script lang="ts">
  /**
   * @license BSD-3-Clause
   * Copyright (c) 2026, ッツ Reader Authors
   * All rights reserved.
   */

  /**
   * The Calibre library cleanup (Phase 6, WP20a). Not linked from reading or catalogue views;
   * reached from Settings > Data. Three tabs: the Calibre cleanup, the audiobook cleanup (WP21a)
   * and the settings of both.
   *
   * Manga part B (2026-11-25): the cleanup works on each of its Calibre libraries (japanese-library
   * and manga-library), each with its own stages, Preview/On and Undo. The Books tab has a button
   * per library and shows the cleanup of the one picked (kept in the address as ?library=).
   *
   * The frame follows the approved prototype (docs/design/prototype, 2026-12-27): underlined
   * tabs Books / Audiobooks / Settings, a red flag on Books while a book library has something
   * stopped, and under a tab the library buttons with each library's state in one small line.
   */
  import { onDestroy, onMount } from 'svelte';
  import { beforeNavigate, goto } from '$app/navigation';
  import { page } from '$app/stores';
  import AppBottomBar from '$lib/components/app-nav/app-bottom-bar.svelte';
  import AppHeader from '$lib/components/app-nav/app-header.svelte';
  import CleanupAudioPage from '$lib/components/cleanup/cleanup-audio-page.svelte';
  import { audioLibraryLine } from '$lib/cleanup/audio-run';
  import CleanupBooks from '$lib/components/cleanup/cleanup-books.svelte';
  import { needsOf } from '$lib/cleanup/needs';
  import { stopsOf } from '$lib/cleanup/page-notes';
  import CleanupSettings from '$lib/components/cleanup/cleanup-settings.svelte';
  import {
    CleanupApi,
    type CleanupLibrarySummary,
    type CleanupStatus
  } from '$lib/cleanup/cleanup-api';
  import { n } from '$lib/cleanup/cleanup-text';
  import { confirmDestructive } from '$lib/confirm/confirm';
  import { LEAVE_UNSAVED_COPY } from '$lib/confirm/confirm-copy';
  import { pagePath } from '$lib/data/env';
  import { formatPageTitle } from '$lib/functions/format-page-title';
  import { LibraryApiError } from '$lib/library/api';
  import { getLibraryStore, type LibraryConnection } from '$lib/library/library-db';
  import { libraryRequestTimeoutSeconds$ } from '$lib/library/settings';
  import { settingsTabHref } from '$lib/settings/settings-tab';

  /** How often the libraries' lines are asked for (the cards ask for their own status). */
  const LIBRARIES_POLL_MS = 10_000;

  type Tab = 'cleanup' | 'audiobooks' | 'settings';
  const TABS: { id: Tab; label: string }[] = [
    { id: 'cleanup', label: 'Books' },
    { id: 'audiobooks', label: 'Audiobooks' },
    { id: 'settings', label: 'Settings' }
  ];
  let tab: Tab = 'cleanup';

  function tabFrom(value: string | null): Tab {
    return value === 'settings' || value === 'audiobooks' ? value : 'cleanup';
  }

  let connection: LibraryConnection | null | undefined;
  let api: CleanupApi | null = null;
  let libraries: CleanupLibrarySummary[] | null = null;
  /** The library picked; null = the primary one. */
  let chosen: string | null = null;
  let loadError = '';
  let unavailable = '';
  let destroyed = false;
  let timer: ReturnType<typeof setTimeout> | undefined;
  /** The primary library's status, for the Settings tab (its library lists). */
  let settingsStatus: CleanupStatus | null = null;
  /** WP22a: the audiobook library shown on the Audiobooks tab, and the ones the server has. */
  let audioLib = 'japanese';
  let audioLibraries: string[] = ['japanese'];
  const AUDIO_LIBRARY_LABELS: Record<string, string> = {
    japanese: 'Japanese',
    english: 'English'
  };
  $: audioApi = api && audioLib !== 'japanese' ? api.withAudioLibrary(audioLib) : api;

  async function loadAudioLibraries() {
    if (!api) return;
    try {
      const s = await api.audioStatus();
      audioLibraries = s.libraries?.length ? s.libraries : ['japanese'];
      if (!audioLibraries.includes(audioLib)) audioLib = 'japanese';
    } catch {
      // The tab's own card says what is wrong.
    }
  }

  /** Each audiobook library's line under its name on its button. */
  let audioLines: Record<string, string> = {};
  let audioLinesFor = '';
  $: if (api && tab === 'audiobooks' && audioLibraries.length) {
    const key = audioLibraries.join(',');
    if (key !== audioLinesFor) {
      audioLinesFor = key;
      void loadAudioLines(api, audioLibraries);
    }
  }
  async function loadAudioLines(from: CleanupApi, keys: string[]) {
    for (const key of keys) {
      try {
        const s = await (key === 'japanese' ? from : from.withAudioLibrary(key)).audioStatus();
        audioLines = { ...audioLines, [key]: audioLibraryLine(s) };
      } catch {
        // The button shows the name alone.
      }
    }
  }

  function pickAudio(key: string) {
    audioLib = key;
    const q = new URLSearchParams($page.url.searchParams);
    q.set('tab', 'audiobooks');
    if (key === 'japanese') q.delete('audio');
    else q.set('audio', key);
    void goto(`${pagePath}/cleanup?${q.toString()}`, {
      replaceState: true,
      keepFocus: true,
      noScroll: true
    });
  }

  /** Each library's client, made once (the picked library keeps its own). */
  const clients = new Map<string, CleanupApi>();
  function apiOf(libraryId: string): CleanupApi {
    let c = clients.get(libraryId);
    if (!c && api) {
      c = api.withLibrary(libraryId);
      clients.set(libraryId, c);
    }
    return c!;
  }

  $: shown =
    libraries === null
      ? null
      : (libraries.find((l) => l.id === chosen) ??
        libraries.find((l) => l.primary) ??
        libraries[0] ??
        null);
  $: primaryId = (libraries?.find((l) => l.primary) ?? libraries?.[0])?.id ?? '';

  function href(next: Tab, library: string | null): string {
    const q = new URLSearchParams();
    if (next !== 'cleanup') q.set('tab', next);
    if (library) q.set('library', library);
    const s = q.toString();
    return `${pagePath}/cleanup${s ? `?${s}` : ''}`;
  }

  /** The Settings tab holds changes that are not saved. */
  let settingsDirty = false;

  /** With unsaved settings: asks first. True when the page may leave them. */
  async function mayLeave(): Promise<boolean> {
    if (tab !== 'settings' || !settingsDirty) return true;
    if (!(await confirmDestructive(LEAVE_UNSAVED_COPY))) return false;
    settingsDirty = false;
    return true;
  }

  // A link out of the page (← Settings, the menu, Back) with unsaved settings asks the same.
  beforeNavigate((nav) => {
    if (tab !== 'settings' || !settingsDirty) return;
    // A place on this same tab (a link to one of its settings) leaves nothing.
    if (
      nav.to &&
      nav.to.url.pathname === $page.url.pathname &&
      nav.to.url.search === $page.url.search
    )
      return;
    nav.cancel();
    // Closing or reloading the tab: the browser's own question is all there can be.
    if (nav.willUnload || !nav.to) return;
    const to = nav.to.url;
    void mayLeave().then((ok) => {
      if (ok) void goto(to);
    });
  });

  async function go(next: Tab, library: string | null) {
    if (next !== tab && !(await mayLeave())) return;
    tab = next;
    chosen = library;
    const to = href(next, library);
    if (`${location.pathname}${location.search}` !== to) {
      void goto(to, { replaceState: true, keepFocus: true, noScroll: true });
    }
    if (next === 'settings') void loadSettingsStatus();
  }

  function pick(library: CleanupLibrarySummary) {
    void go(tab, library.primary ? null : library.id);
  }

  onMount(async () => {
    tab = tabFrom($page.url.searchParams.get('tab'));
    chosen = $page.url.searchParams.get('library');
    audioLib = $page.url.searchParams.get('audio') ?? 'japanese';
    connection = (await getLibraryStore().getConnection()) ?? null;
    if (!connection) return;
    const timeout = Math.max(0, Number($libraryRequestTimeoutSeconds$) || 0);
    api = new CleanupApi(connection.serverUrl, connection.token, timeout);
    await loadLibraries();
    await loadAudioLibraries();
    if (tab === 'settings') await loadSettingsStatus();
  });

  onDestroy(() => {
    destroyed = true;
    clearTimeout(timer);
    clearTimeout(linesTimer);
  });

  function describe(err: unknown): string {
    if (err instanceof LibraryApiError && (err.kind === 'unreachable' || err.kind === 'timeout')) {
      return 'The library server cannot be reached (offline, or the server is down).';
    }
    return (err as Error).message;
  }

  async function loadLibraries() {
    if (!api || destroyed) return;
    clearTimeout(timer);
    try {
      libraries = (await api.libraries()).libraries;
      loadError = '';
    } catch (err) {
      // A server before manga part B, or the cleanup off: the status says which.
      try {
        const s = await api.status();
        if (!s.available)
          unavailable = `The library cleanup is off on the server: ${s.error ?? ''}`;
        else libraries = [];
      } catch {
        loadError = describe(err);
      }
    }
    if (!destroyed)
      timer = setTimeout(
        () => void loadLibraries(),
        document.visibilityState !== 'hidden' ? LIBRARIES_POLL_MS : LIBRARIES_POLL_MS * 6
      );
  }

  async function loadSettingsStatus() {
    if (!api) return;
    try {
      settingsStatus = await api.status();
    } catch (err) {
      loadError = describe(err);
    }
  }

  /** Per library: whether its run works now, what is stopped and how many questions wait. */
  let lines: Record<string, { running: boolean; stopped: number; questions: number }> = {};
  let linesTimer: ReturnType<typeof setTimeout> | undefined;
  const LINES_POLL_MS = 60_000;

  async function loadLines() {
    clearTimeout(linesTimer);
    const list = libraries ?? [];
    if (api && list.length) {
      const first = apiOf(primaryId);
      const next: typeof lines = {};
      for (const l of list) {
        if (!l.rules.arrivals) continue;
        try {
          const a = apiOf(l.id);
          const [s, arr] = await Promise.all([a.status(), a.arrivals()]);
          const needs = await needsOf(a, l, first, arr.reviews ?? 0);
          next[l.id] = {
            running: !!arr.run,
            stopped: stopsOf(s, arr).length,
            questions: needs.length
          };
        } catch {
          // The line stays as it was: the page of that library says what is wrong.
          if (lines[l.id]) next[l.id] = lines[l.id];
        }
      }
      if (destroyed) return;
      lines = next;
    }
    if (!destroyed)
      linesTimer = setTimeout(
        () => void loadLines(),
        document.visibilityState !== 'hidden' ? LINES_POLL_MS : LINES_POLL_MS * 6
      );
  }
  // Asked once the libraries are known, then once a minute.
  let linesStarted = false;
  $: if (libraries && libraries.length && api && !linesStarted) {
    linesStarted = true;
    void loadLines();
  }

  /** The red flag on the Books tab: a book library has something stopped. */
  $: anyStopped = Object.values(lines).some((l) => l.stopped > 0);

  type LinePart = { text: string; tone: '' | 'run' | 'bad' | 'warn' };

  /** A book library's line under its name: its books, then what is going on, each in its colour. */
  function bookParts(books: number, state: (typeof lines)[string] | undefined): LinePart[] {
    const parts: LinePart[] = [{ text: `${n(books)} ${books === 1 ? 'book' : 'books'}`, tone: '' }];
    if (state?.running) parts.push({ text: 'running now', tone: 'run' });
    if (state?.stopped) parts.push({ text: `${n(state.stopped)} stopped`, tone: 'bad' });
    if (state?.questions)
      parts.push({
        text: `${n(state.questions)} ${state.questions === 1 ? 'question' : 'questions'}`,
        tone: 'warn'
      });
    return parts;
  }

  /** The same for an audiobook library, from its line as audioLibraryLine words it. */
  function audioParts(line: string | undefined): LinePart[] {
    return (line ?? '')
      .split(' · ')
      .filter(Boolean)
      .map((text) => ({
        text,
        tone:
          text === 'running now'
            ? 'run'
            : / stopped$/.test(text)
              ? 'bad'
              : / questions?$/.test(text)
                ? 'warn'
                : ''
      }));
  }
</script>

<svelte:head>
  <title>{formatPageTitle('Library cleanup')}</title>
</svelte:head>

<AppHeader title="Library cleanup" />

<div class="cl-page" data-testid="cleanup-page">
  <a class="cl-back" href={settingsTabHref(pagePath, 'Data')}>← Settings</a>
  <div class="cl-jp" aria-hidden="true">蔵書整理</div>
  <h1 class="cl-title">Library cleanup</h1>

  {#if connection === null}
    <p class="c-notice">Connect this device to the library server first (Settings &gt; Data).</p>
  {:else if unavailable}
    <p class="c-notice" role="alert">{unavailable}</p>
  {:else if loadError && libraries === null}
    <p class="c-notice" role="alert">{loadError}</p>
  {:else if libraries === null || !api}
    <p class="c-rule-text text-sm text-c-muted">Loading…</p>
  {:else}
    {#if loadError}<p class="c-notice" role="alert">{loadError}</p>{/if}

    <div class="cl-tabs" role="tablist" aria-label="Library cleanup">
      {#each TABS as t (t.id)}
        <button
          type="button"
          role="tab"
          aria-selected={tab === t.id}
          on:click={() => go(t.id, chosen)}
          data-testid="cleanup-tab-{t.id}"
        >
          {t.label}{#if t.id === 'cleanup' && anyStopped}<span
              class="cl-flag"
              data-testid="cleanup-tab-stopped"><span class="cl-wide">something </span>stopped</span
            >{/if}
        </button>
      {/each}
    </div>

    {#if tab === 'cleanup'}
      {#if libraries.length === 0}
        <p class="mt-6 max-w-prose text-sm">No library chosen yet (the Settings tab).</p>
      {:else}
        <div class="cl-libs" role="group" aria-label="Library" data-testid="cleanup-library-picker">
          {#each libraries as l (l.id)}
            <button
              type="button"
              class="cl-lib"
              aria-pressed={shown?.id === l.id}
              on:click={() => pick(l)}
              data-testid="cleanup-pick-{l.folder}"
            >
              <span>{l.name}</span>
              <small>
                {#each bookParts(l.present, lines[l.id]) as part, i (part.text)}{#if i}{' · '}{/if}<span
                    class={part.tone ? `cl-${part.tone}` : undefined}>{part.text}</span
                  >{/each}
              </small>
            </button>
          {/each}
        </div>
        {#if shown}
          {#key shown.id}
            <CleanupBooks
              api={apiOf(shown.id)}
              library={shown}
              primaryApi={apiOf(primaryId)}
              {libraries}
            />
          {/key}
        {/if}
      {/if}
    {:else if tab === 'audiobooks'}
      <div class="cl-libs" role="group" aria-label="Library" data-testid="audio-library-picker">
        {#each audioLibraries as key (key)}
          <button
            type="button"
            class="cl-lib"
            aria-pressed={audioLib === key}
            data-testid="audio-library-{key}"
            on:click={() => pickAudio(key)}
          >
            <span>{AUDIO_LIBRARY_LABELS[key] ?? key}</span>
            {#if audioLines[key]}
              <small>
                {#each audioParts(audioLines[key]) as part, i (part.text)}{#if i}{' · '}{/if}<span
                    class={part.tone ? `cl-${part.tone}` : undefined}>{part.text}</span
                  >{/each}
              </small>
            {/if}
          </button>
        {/each}
      </div>
      {#if audioApi}
        {#key audioLib}
          <CleanupAudioPage
            api={audioApi}
            library={audioLib}
            name={AUDIO_LIBRARY_LABELS[audioLib] ?? audioLib}
            onRun={() => api && void loadAudioLines(api, [audioLib])}
          />
        {/key}
      {/if}
    {:else}
      <section data-testid="cleanup-settings-tab">
        {#if settingsStatus}
          <CleanupSettings
            {api}
            libraries={settingsStatus.libraries}
            calibre={settingsStatus.calibre}
            on:dirty={(e) => (settingsDirty = e.detail)}
            on:saved={() => {
              void loadSettingsStatus();
              void loadLibraries();
            }}
          />
        {:else}
          <p class="c-rule-text mt-5 text-sm text-c-muted">Loading…</p>
        {/if}
      </section>
    {/if}
  {/if}
</div>

<AppBottomBar />

<style>
  /* The frame (prototype main, .back, .jp, h1): the back link, the small Japanese label and the
     heading each on a line of their own, in a column at most 1180 px wide. The top padding
     clears the app's fixed bar, which the prototype doesn't have. */
  .cl-page {
    max-width: 1180px;
    margin: 0 auto;
    padding: calc(3.5rem + 22px) max(4vw, 16px) 6rem;
  }
  .cl-back {
    color: var(--c-link);
    font-size: 14px;
    text-decoration: none;
  }
  .cl-back:hover {
    text-decoration: underline;
  }
  .cl-jp {
    color: var(--c-label);
    font-family: 'Shippori Mincho', serif;
    font-size: 14px;
    letter-spacing: 0.1em;
  }
  .cl-title {
    margin: 0;
    font-family: 'Shippori Mincho', serif;
    font-size: clamp(30px, 4vw, 40px);
    font-weight: 700;
    line-height: 1.15;
  }
  /* The tabs: underlined words, the chosen one with a 3 px line (prototype .tabs). */
  .cl-tabs {
    display: flex;
    gap: 4px;
    margin: 18px 0 0;
    overflow-x: auto;
    border-bottom: var(--c-border-width) solid var(--c-line);
  }
  .cl-tabs button {
    flex: none;
    min-height: 44px;
    padding: 12px 16px;
    border: 0;
    border-bottom: 3px solid transparent;
    background: none;
    color: var(--c-muted);
    font-size: 15px;
    font-weight: 600;
    white-space: nowrap;
  }
  .cl-tabs button[aria-selected='true'] {
    border-bottom-color: var(--c-fill);
    color: var(--c-ink);
  }
  .cl-tabs button:focus-visible,
  .cl-lib:focus-visible {
    outline: 2px solid var(--c-label);
    outline-offset: 2px;
  }
  .cl-flag {
    display: inline-block;
    margin-left: 6px;
    padding: 0 8px;
    border-radius: 99px;
    background: color-mix(in srgb, var(--c-danger) 20%, var(--c-raised));
    color: var(--c-danger);
    font-size: 12px;
  }
  /* Phones: all three tabs fit without scrolling the row. */
  @media (max-width: 760px) {
    .cl-tabs button {
      padding: 12px 10px;
    }
    .cl-wide {
      display: none;
    }
  }

  /* The library buttons: the name, then its state in one small line (prototype .lib). */
  .cl-libs {
    display: flex;
    flex-wrap: wrap;
    gap: 8px;
    margin: 16px 0 6px;
  }
  .cl-lib {
    min-height: 44px;
    padding: 8px 14px;
    border: var(--c-border-width) solid var(--c-line);
    border-radius: 10px;
    background: var(--c-raised);
    font-size: 15px;
    text-align: left;
  }
  .cl-lib[aria-pressed='true'] {
    border-color: var(--c-fill);
    background: var(--c-on-bg);
    color: var(--c-on-ink);
  }
  .cl-lib small {
    display: block;
    color: var(--c-muted);
    font-size: 12px;
  }
  .cl-lib[aria-pressed='true'] small {
    color: inherit;
    opacity: 0.8;
  }
  .cl-run {
    color: var(--c-link);
  }
  .cl-bad {
    color: var(--c-danger);
  }
  .cl-warn {
    color: var(--c-warn);
  }
  /* E-ink has no colours: the words carry the state. On the chosen library's black button the
     state words take the button's white, or "7 questions" would be black on black. */
  :global(html.eink) .cl-lib[aria-pressed='true'] small span {
    color: inherit;
  }
  :global(html.eink) .cl-flag {
    border: var(--c-border-width) solid var(--c-ink);
    background: none;
    color: var(--c-ink);
  }
</style>
