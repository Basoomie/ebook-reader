<script lang="ts">
  /**
   * @license BSD-3-Clause
   * Copyright (c) 2026, ッツ Reader Authors
   * All rights reserved.
   */

  /**
   * Settings › Library › Hardcover (Hardcover shelf sync, 2026-12-08, design
   * goodreads-hardcover.md part C). Everything here is kept on the library server, the same for
   * every device: the token (pasted once, kept encrypted there, never shown again: only its last
   * four characters), the switches, the English libraries matched, how often the shelves are
   * read, when changes ask first, and the books that need you: changes waiting and Not matched.
   */
  import { onDestroy, onMount } from 'svelte';
  import { dialogManager } from '$lib/data/dialog-manager';
  import { confirmDestructive } from '$lib/confirm/confirm';
  import { removeHardcoverTokenCopy } from '$lib/confirm/confirm-copy';
  import { getLibraryStore } from '$lib/library/library-db';
  import { libraryRequestTimeoutSeconds$ } from '$lib/library/settings';
  import {
    LibraryApi,
    type HardcoverServerSettings,
    type HardcoverStatusAnswer
  } from '$lib/library/api';
  import { hardcoverApi, libraryViewApi } from '$lib/sync/sync-service';
  import HardcoverReviewDialog from '$lib/components/hardcover/hardcover-review-dialog.svelte';
  import HardcoverUnmatchedDialog from '$lib/components/hardcover/hardcover-unmatched-dialog.svelte';

  const TOKEN_PAGE = 'https://hardcover.app/account/api';
  const view = hardcoverApi().view;

  let api: LibraryApi | null = null;
  let status: HardcoverStatusAnswer | null = null;
  let draft: Pick<HardcoverServerSettings, 'quickMinutes' | 'fullHours' | 'askAbove'> | null = null;
  let loadError = '';
  let saveError = '';
  let tokenError = '';
  let savedNote = '';
  let busy = false;
  let token = '';
  let replacing = false;
  let timer: ReturnType<typeof setInterval> | undefined;
  /** The last finished check seen, so a newly finished one brings its records here at once. */
  let lastCheck = '';

  async function load() {
    if (!api) return;
    try {
      status = await api.hardcoverStatus();
      const seen = `${status.quickAt}:${status.fullAt}`;
      if (lastCheck && seen !== lastCheck) {
        void libraryViewApi()
          .syncSoon()
          .then(() => hardcoverApi().syncNow());
      }
      lastCheck = seen;
      if (!draft) {
        const s = status.settings;
        draft = { quickMinutes: s.quickMinutes, fullHours: s.fullHours, askAbove: s.askAbove };
      }
      loadError = '';
    } catch (err) {
      loadError = `Hardcover sync can't be shown: ${(err as Error).message}. It needs the library server.`;
    }
  }

  onMount(async () => {
    const c = await getLibraryStore().getConnection();
    if (!c) {
      loadError = 'Connect this device to the library server to set up Hardcover sync.';
      return;
    }
    const t = Math.max(0, Number(libraryRequestTimeoutSeconds$.getValue()) || 0);
    api = new LibraryApi(c.serverUrl, c.token, t);
    await load();
    void hardcoverApi().reload();
    timer = setInterval(() => void load(), 5_000);
  });

  onDestroy(() => clearInterval(timer));

  $: settings = status?.settings ?? null;
  $: pending = $view.pending;
  $: dirty =
    !!draft &&
    !!settings &&
    (draft.quickMinutes !== settings.quickMinutes ||
      draft.fullHours !== settings.fullHours ||
      draft.askAbove !== settings.askAbove);
  $: total = status ? Object.values(status.entries).reduce((a, b) => a + b, 0) : 0;

  function ago(ms: number | null): string {
    if (ms === null) return 'never';
    const m = Math.round((Date.now() - ms) / 60_000);
    if (m < 1) return 'just now';
    if (m < 60) return `${m} min ago`;
    const h = Math.round(m / 60);
    if (h < 48) return `${h} h ago`;
    return new Date(ms).toLocaleDateString();
  }

  function num(e: Event, min: number, max: number, fallback: number): number {
    const v = Math.round(Number((e.target as HTMLInputElement).value));
    return Number.isFinite(v) ? Math.min(max, Math.max(min, v)) : fallback;
  }

  async function run(f: () => Promise<unknown>, onError: (m: string) => void) {
    busy = true;
    try {
      await f();
      await load();
    } catch (err) {
      onError((err as Error).message);
    } finally {
      busy = false;
    }
  }

  function setSetting(patch: Parameters<LibraryApi['saveHardcoverSettings']>[0]) {
    saveError = '';
    void run(
      async () => {
        status = await api!.saveHardcoverSettings(patch);
      },
      (m) => (saveError = `Not saved: ${m}`)
    );
  }

  function toggleLibrary(id: string, on: boolean) {
    const list = settings?.libraries ?? [];
    setSetting({ libraries: on ? [...list, id] : list.filter((l) => l !== id) });
  }

  function save() {
    if (!draft) return;
    const d = draft;
    void run(
      async () => {
        status = await api!.saveHardcoverSettings(d);
        draft = null;
        savedNote = 'Saved.';
      },
      (m) => (saveError = `Not saved: ${m}`)
    );
  }

  function saveToken() {
    tokenError = '';
    const value = token.trim();
    if (!value) return;
    void run(
      async () => {
        status = await api!.setHardcoverToken(value);
        token = '';
        replacing = false;
      },
      (m) => (tokenError = `Not saved: ${m}`)
    );
  }

  async function removeToken() {
    if (!(await confirmDestructive(removeHardcoverTokenCopy()))) return;
    void run(
      async () => {
        status = await api!.removeHardcoverToken();
      },
      (m) => (tokenError = `Not removed: ${m}`)
    );
  }

  function checkNow() {
    void run(
      () => api!.hardcoverCheckNow(),
      (m) => (saveError = `Can't check now: ${m}`)
    );
  }

  async function review() {
    await dialogManager.open(HardcoverReviewDialog, { changes: pending });
    await load();
  }

  async function unmatched() {
    if (!api) return;
    const changed = await dialogManager.open<boolean>(HardcoverUnmatchedDialog, { api });
    if (changed)
      void libraryViewApi()
        .syncSoon()
        .then(() => hardcoverApi().syncNow());
    await load();
  }
</script>

<div class="space-y-5" data-testid="hardcover-settings">
  {#if loadError}
    <p class="text-sm text-c-muted" data-testid="hardcover-settings-error">{loadError}</p>
  {:else if !status || !settings}
    <p class="text-sm text-c-muted">Loading…</p>
  {:else}
    {#if status.libraries.length === 0}
      <p class="text-sm text-c-muted">
        Hardcover is matched with English libraries, and none is set up: nothing can be matched yet.
      </p>
    {/if}

    <section class="space-y-2" data-testid="hardcover-token">
      <h4 class="font-medium">Your Hardcover token</h4>
      {#if status.token.set && !status.token.unreadable && !replacing}
        <p class="text-sm">
          A token is saved{#if status.token.hint}, ending in <code>{status.token.hint}</code>{/if}.
          {#if status.username}It reads the shelves of <strong>{status.username}</strong>.{/if}
        </p>
        {#if status.refused}
          <p class="text-sm text-red-500" role="alert" data-testid="hardcover-refused">
            Hardcover refused this token: make a new one and paste it here.
          </p>
        {/if}
        <div class="flex flex-wrap gap-2">
          <button
            type="button"
            class="c-btn c-btn-secondary c-btn-sm"
            disabled={busy}
            on:click={() => (replacing = true)}
          >
            Replace…
          </button>
          <button
            type="button"
            class="c-btn c-btn-ghost c-btn-sm"
            disabled={busy}
            data-testid="hardcover-token-remove"
            on:click={removeToken}
          >
            Remove…
          </button>
        </div>
      {:else}
        <p class="text-sm text-c-muted">
          {#if status.token.unreadable}The saved token can't be read on the server any more: paste
            it again.{/if}
          Copy it from
          <a class="c-link" href={TOKEN_PAGE} target="_blank" rel="noopener noreferrer"
            >Hardcover › Settings › API</a
          >. It is kept encrypted on the library server and never shown again; only the shelves are
          read.
        </p>
        <div class="flex flex-wrap gap-2">
          <input
            type="password"
            autocomplete="off"
            spellcheck="false"
            class="c-input min-w-0 grow"
            placeholder="Paste the token"
            aria-label="Hardcover token"
            data-testid="hardcover-token-input"
            bind:value={token}
            on:keydown={(e) => e.key === 'Enter' && saveToken()}
          />
          <button
            type="button"
            class="c-btn c-btn-primary"
            disabled={busy || !token.trim()}
            data-testid="hardcover-token-save"
            on:click={saveToken}
          >
            Save
          </button>
          {#if replacing}
            <button
              type="button"
              class="c-btn c-btn-ghost"
              on:click={() => ((replacing = false), (token = ''))}
            >
              Cancel
            </button>
          {/if}
        </div>
      {/if}
      {#if tokenError}<p class="text-sm text-red-500" role="alert">{tokenError}</p>{/if}
    </section>

    <label class="flex items-center gap-3">
      <input
        type="checkbox"
        checked={settings.enabled}
        disabled={busy}
        data-testid="hardcover-enabled"
        on:change={(e) => setSetting({ enabled: e.currentTarget.checked })}
      />
      <span>Read my Hardcover shelves</span>
    </label>

    {#if pending.length}
      <div
        class="flex flex-wrap items-center gap-3 rounded bg-c-tint p-3"
        data-testid="hardcover-pending"
      >
        <span class="grow">
          {pending.length.toLocaleString()}
          {pending.length === 1 ? 'change waits' : 'changes wait'} for you to look at them.
        </span>
        <button type="button" class="c-btn c-btn-primary c-btn-sm" on:click={review}>
          Review…
        </button>
      </div>
    {/if}

    {#if total > 0 || status.fullAt !== null}
      <section class="space-y-2" data-testid="hardcover-shelves">
        <p class="text-sm" data-testid="hardcover-counts">
          Read {status.entries.read} · Currently Reading {status.entries.reading} · Want to Read
          {status.entries.wish} · Paused {status.entries.paused} · Did Not Finish {status.entries
            .dnf}
          <span class="text-c-muted">
            · {status.matched.toLocaleString()} matched to your books{#if status.unmatched > 0}, {status.unmatched}
              not matched{/if}</span
          >
        </p>
        <p class="text-sm text-c-muted">
          {#if status.checking}Reading the shelves…{:else}
            Last read {ago(status.quickAt)}{#if status.fullAt !== status.quickAt}; every shelf {ago(
                status.fullAt
              )}{/if}.
            {#if status.result && (status.result.changed || status.result.removed)}
              {status.result.changed} new or changed{#if status.result.removed}, {status.result
                  .removed} gone{/if}.
            {/if}
          {/if}
        </p>
      </section>
    {/if}
    {#if status.error && !status.refused}
      <p class="text-sm text-red-500" role="alert">{status.error} ({ago(status.errorAt)})</p>
    {/if}

    <div class="flex flex-col gap-2">
      <label class="flex items-center gap-3">
        <input
          type="checkbox"
          checked={settings.statuses}
          disabled={busy}
          on:change={(e) => setSetting({ statuses: e.currentTarget.checked })}
        />
        <span>Mark books Reading, Completed and Dropped from my shelves</span>
      </label>
      <label class="flex items-center gap-3">
        <input
          type="checkbox"
          checked={settings.wish}
          disabled={busy}
          on:change={(e) => setSetting({ wish: e.currentTarget.checked })}
        />
        <span>Want to Read as a collection (search hardcover:wish)</span>
      </label>
    </div>

    {#if status.libraries.length > 1}
      <fieldset>
        <legend class="text-sm text-c-muted">
          English libraries ({settings.libraries.length ? 'only these' : 'all of them'})
        </legend>
        <div class="mt-1 flex flex-wrap gap-x-4 gap-y-1">
          {#each status.libraries as l (l.id)}
            <label class="flex items-center gap-2">
              <input
                type="checkbox"
                checked={settings.libraries.includes(l.id)}
                disabled={busy}
                on:change={(e) => toggleLibrary(l.id, e.currentTarget.checked)}
              />
              <span>{l.name}</span>
            </label>
          {/each}
        </div>
      </fieldset>
    {/if}

    <div class="flex flex-wrap gap-2">
      <button
        type="button"
        class="c-btn c-btn-secondary c-btn-sm"
        disabled={busy || status.checking || !settings.enabled || !status.token.set}
        data-testid="hardcover-check-now"
        on:click={checkNow}
      >
        Check now
      </button>
      <button
        type="button"
        class="c-btn c-btn-secondary c-btn-sm"
        data-testid="hardcover-open-unmatched"
        on:click={unmatched}
      >
        Not matched{status.unmatched ? ` (${status.unmatched})` : ''}…
      </button>
    </div>

    {#if draft}
      <section class="space-y-3">
        <h4 class="font-medium">How often</h4>
        <label class="flex flex-wrap items-center gap-2">
          <span class="grow">Read what changed every</span>
          <input
            type="number"
            min="10"
            max="1440"
            class="c-input w-24"
            value={draft.quickMinutes}
            on:change={(e) =>
              draft && (draft = { ...draft, quickMinutes: num(e, 10, 1440, draft.quickMinutes) })}
          />
          <span>minutes</span>
        </label>
        <label class="flex flex-wrap items-center gap-2">
          <span class="grow">Read every shelf (finds removed books) every</span>
          <input
            type="number"
            min="1"
            max="168"
            class="c-input w-24"
            value={draft.fullHours}
            on:change={(e) =>
              draft && (draft = { ...draft, fullHours: num(e, 1, 168, draft.fullHours) })}
          />
          <span>hours</span>
        </label>
        <label class="flex flex-wrap items-center gap-2">
          <span class="grow">Ask before making more than</span>
          <input
            type="number"
            min="0"
            max="10000"
            class="c-input w-24"
            value={draft.askAbove}
            on:change={(e) =>
              draft && (draft = { ...draft, askAbove: num(e, 0, 10000, draft.askAbove) })}
          />
          <span>changes at once</span>
        </label>
        <p class="text-sm text-c-muted">The first changes always ask first.</p>
        <div class="flex items-center gap-3">
          <button
            type="button"
            class="c-btn c-btn-secondary"
            disabled={busy || !dirty}
            on:click={save}
          >
            Save
          </button>
          {#if saveError}<span class="text-sm text-red-500" role="alert">{saveError}</span>{/if}
          {#if savedNote && !dirty}<span class="text-sm text-c-muted">{savedNote}</span>{/if}
        </div>
      </section>
    {/if}
  {/if}
</div>
