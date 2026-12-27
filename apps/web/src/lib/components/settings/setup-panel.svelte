<script lang="ts">
  /**
   * @license BSD-3-Clause
   * Copyright (c) 2026, ッツ Reader Authors
   * All rights reserved.
   */

  /**
   * Settings › Setup, as agreed from the mock (2026-12-12, the user: "the mock looks good";
   * "It should be COMPREHENSIVE / COMPLETE, while still being UI/UX friendly and easy to
   * navigate for all users"). A status line, then three views:
   * - To do: only what stops a feature you use, one card per thing to set up (the user,
   *   2026-12-13: "It should be one card, similar to the Calibre cleanup under 'Features'"),
   *   with its checklist, what it unlocks and one action (open the setting, or the steps on the
   *   server, in the mock's words);
   * - Features: all of them, filtered, each with its own checklist;
   * - Keys and passwords: every stored key with its read-only Check, and the helpers' codes.
   * No "Every setting" view (removed with the user's yes, 2026-12-13: it repeated the Settings
   * pages); a setting set only on the Cleanup page or the NAS is in its feature's checklist.
   * Read from the library server (GET /readiness) each time Setup opens. The view's names are
   * also the settings catalog's sections (setup-todo, …): Search settings focuses a view's tab,
   * which opens it.
   */
  import { onMount, tick } from 'svelte';
  import { pagePath } from '$lib/data/env';
  import { copyText } from '$lib/functions/copy-text';
  import { describeError } from '$lib/notifications/notifications-text';
  import { sectionDomId } from '$lib/settings/settings-catalog';
  import { revealHash } from '$lib/setup/reveal-hash';
  import {
    keyStateText,
    type Readiness,
    type SetupApi,
    type SetupMissing
  } from '$lib/setup/setup-api';
  import { noteReadiness, setupApi } from '$lib/setup/setup-store';
  import {
    featureCounts,
    featureState,
    keyChip,
    nasCommand,
    setupCards,
    setupViewOf,
    type FeatureState,
    type SetupCard,
    type SetupView
  } from '$lib/setup/setup-view';

  const VIEWS: { id: SetupView; label: string }[] = [
    { id: 'todo', label: 'To do' },
    { id: 'features', label: 'Features' },
    { id: 'keys', label: 'Keys and passwords' }
  ];

  let api: SetupApi | null = null;
  let data: Readiness | null = null;
  let connected: boolean | null = null;
  let loadError = '';
  let loading = false;
  let checkedAt = 0;
  let view: SetupView = 'todo';
  /** The view a link to another view was opened from: the browser's Back returns to it. */
  let cameFrom: SetupView | null = null;
  let checking: Record<string, boolean> = {};
  let checkError: Record<string, string> = {};
  /** Steps, helpers and features whose details are open. */
  let open: Record<string, boolean> = {};
  let copied = '';
  let featureFilter: FeatureState | 'all' = 'all';

  const link = (href: string) => `${pagePath}${href}`;
  const tabId = (v: SetupView) => sectionDomId(`setup-${v}`);

  $: cards = (data ? setupCards(data) : []).map((card) => ({
    card,
    main: mainAction(card),
    commands: card.items.filter((m) => m.command)
  }));
  $: counts = data ? featureCounts(data) : { needs: 0, ready: 0, off: 0 };
  $: readyInUse = data?.features.filter((f) => featureState(f) === 'ready') ?? [];
  // Each row's state is worked out here: a template {@const} with a call can't be formatted by
  // prettier-plugin-svelte in this repo.
  $: features = (data?.features ?? [])
    .map((f) => ({ f, state: featureState(f) }))
    .filter(({ state }) => featureFilter === 'all' || state === featureFilter);
  $: featureName = new Map((data?.features ?? []).map((f) => [f.id, f.name]));
  $: statusOf = new Map((data?.keyStatus ?? []).map((k) => [k.name, k]));
  $: keyRows = (data?.keys ?? []).map((k) => ({
    k,
    s: statusOf.get(k.name),
    chip: keyChip(statusOf.get(k.name)),
    usedBy: k.features.map((id) => featureName.get(id) ?? id).join(', ')
  }));
  $: featureFilters = [
    { id: 'all', label: `All ${data?.features.length ?? 0}` },
    { id: 'needs', label: `Needs you ${counts.needs}` },
    { id: 'ready', label: `Ready ${counts.ready}` },
    { id: 'off', label: `Not turned on ${counts.off}` }
  ] as { id: FeatureState | 'all'; label: string }[];
  $: viewCount = {
    todo: cards.length,
    features: data?.features.length ?? 0,
    keys: data?.keys.length ?? 0
  } as Record<SetupView, number>;
  $: heading = !data
    ? ''
    : cards.length
      ? `${cards.length} ${cards.length === 1 ? 'step' : 'steps'} before everything you use works`
      : counts.ready
        ? 'Everything you use is ready'
        : 'Nothing is turned on yet';

  async function load() {
    loading = true;
    try {
      api = await setupApi();
      connected = !!api;
      if (!api) return;
      data = await api.get();
      loadError = '';
      checkedAt = Date.now();
      noteReadiness(data);
    } catch (err) {
      loadError = describeError(err);
      noteReadiness(null);
    } finally {
      loading = false;
    }
  }

  onMount(async () => {
    view = setupViewOf(location.hash) ?? view;
    await load();
    // A link to #keys (or a row of this tab) is shown once the lists are on the page.
    await tick();
    revealHash();
  });

  /**
   * Shows one of Setup's own views and the place in it. The keyboard and screen readers go on
   * from that place, because the link that was clicked is gone from the page.
   */
  async function showView(next: SetupView, hash: string) {
    if (view !== next) cameFrom = view;
    view = next;
    await tick();
    revealHash(document, hash);
    document.getElementById(hash.slice(1))?.focus({ preventScroll: true });
  }

  /**
   * A link to another view of Setup ("Check the … key": #keys) stays on this page, so nothing
   * loads again to read the address, and a second click on it changes no address at all: the
   * click itself opens the view. Other links, and a click for a new browser tab, are left alone.
   */
  function onLink(e: MouseEvent, href: string) {
    if (e.button || e.ctrlKey || e.metaKey || e.shiftKey || e.altKey) return;
    const next = setupViewOf(href);
    if (next) void showView(next, href.slice(href.indexOf('#')));
  }

  /** The browser's Back and Forward between Setup's views. */
  function onHashChange() {
    const next = setupViewOf(location.hash);
    if (next) {
      if (next !== view) void showView(next, location.hash);
    } else if (!location.hash && cameFrom) {
      view = cameFrom;
    }
  }

  async function check(name: string) {
    if (!api) return;
    checking = { ...checking, [name]: true };
    checkError = { ...checkError, [name]: '' };
    try {
      data = await api.check(name);
      checkedAt = Date.now();
      noteReadiness(data);
    } catch (err) {
      checkError = { ...checkError, [name]: describeError(err) };
    } finally {
      checking = { ...checking, [name]: false };
    }
  }

  async function copy(id: string, text: string) {
    copied = (await copyText(text)) ? id : '';
    if (copied) setTimeout(() => (copied = copied === id ? '' : copied), 2000);
  }

  const toggle = (id: string) => (open = { ...open, [id]: !open[id] });

  /** The tab list's arrow keys (the ARIA tabs pattern: a tab opens when it gets focus). */
  function onTabKey(e: KeyboardEvent, i: number) {
    const step = e.key === 'ArrowRight' ? 1 : e.key === 'ArrowLeft' ? -1 : 0;
    if (!step) return;
    e.preventDefault();
    const next = VIEWS[(i + step + VIEWS.length) % VIEWS.length];
    document.getElementById(tabId(next.id))?.focus();
  }

  function showOffFeatures() {
    featureFilter = 'off';
    view = 'features';
  }

  /** A step with no page to open and no command: set in the server's container settings. */
  const onServer = (m: SetupMissing) => !m.href && !m.command;

  /**
   * A card's one button: open the (first) setting, or show the steps on the NAS. A card with
   * several items also lists each with its own link.
   */
  function mainAction(card: SetupCard): { href: string; label: string } | { how: true } | null {
    const first = card.items.find((m) => m.href);
    if (card.how || (card.items.length === 1 && card.items[0].command)) return { how: true };
    if (!first?.href) return card.items.some((m) => m.command) ? { how: true } : null;
    return {
      href: first.href,
      label: card.items.length > 1 ? 'Open the settings' : 'Open the setting'
    };
  }
</script>

<svelte:window on:hashchange={onHashChange} />

<div class="setup flex flex-col gap-6" data-testid="settings-section-setup">
  {#if connected === false}
    <p class="c-notice" data-testid="setup-not-connected">
      This device isn’t connected to the library server, so Setup can’t read it. Connect it on the
      <a class="c-link underline" href={link('/library')}>Library</a> page with the pairing code or token
      from the server.
    </p>
  {:else if loadError && !data}
    <p class="c-notice" role="alert" data-testid="setup-error">{loadError}</p>
  {:else if !data}
    <p class="text-sm text-c-muted">Reading the server…</p>
  {:else}
    <section class="setup-card flex flex-col gap-4 p-5 sm:p-6" aria-labelledby="setup-heading">
      <div class="flex flex-wrap items-baseline justify-between gap-x-6 gap-y-2">
        <h2
          id="setup-heading"
          class="font-mincho text-2xl leading-snug sm:text-3xl"
          data-testid="setup-summary"
        >
          {heading}
        </h2>
        <span class="text-sm text-c-muted">
          {loading ? 'Checking…' : 'Checked just now'} ·
          <button
            type="button"
            class="c-link underline"
            disabled={loading}
            on:click={load}
            data-testid="setup-reload">Check again</button
          >
        </span>
      </div>
      {#if loadError}
        <p class="text-sm font-semibold" role="alert">{loadError}</p>
      {/if}
      <div class="setup-bar" aria-hidden="true">
        {#if counts.needs}<span class="bg-needs" style="flex: {counts.needs}" />{/if}
        {#if counts.ready}<span class="bg-ready" style="flex: {counts.ready}" />{/if}
        {#if counts.off}<span class="bg-off" style="flex: {counts.off}" />{/if}
      </div>
      <p class="flex flex-wrap gap-x-6 gap-y-1 text-sm">
        <span><b class="text-needs">{counts.needs}</b> features you use need something</span>
        <span><b class="text-ready">{counts.ready}</b> ready</span>
        <span><b>{counts.off}</b> not turned on</span>
      </p>
      {#if checkedAt}<span class="hidden" data-testid="setup-checked-at">{checkedAt}</span>{/if}
    </section>

    <div class="setup-tabs" role="tablist" aria-label="Setup">
      {#each VIEWS as v, i (v.id)}
        <button
          type="button"
          role="tab"
          id={tabId(v.id)}
          aria-selected={view === v.id}
          aria-controls="setup-view-{v.id}"
          tabindex={view === v.id ? 0 : -1}
          class:on={view === v.id}
          on:click={() => (view = v.id)}
          on:focus={() => (view = v.id)}
          on:keydown={(e) => onTabKey(e, i)}
          data-testid="setup-tab-{v.id}"
        >
          {v.label}
          <span class="setup-count" class:urgent={v.id === 'todo' && viewCount.todo > 0}
            >{viewCount[v.id]}</span
          >
        </button>
      {/each}
    </div>

    <div
      id="setup-view-{view}"
      role="tabpanel"
      aria-labelledby={tabId(view)}
      class="flex flex-col gap-4"
    >
      {#if view === 'todo'}
        <div class="flex flex-col gap-4" data-testid="setup-todo">
          {#if cards.length}
            <p class="text-c-muted">
              Only what stops a feature you use. Do them in any order; each one is gone from this
              list once it’s done.
            </p>
            <ol class="flex flex-col gap-4">
              {#each cards as { card, main, commands }, i (card.key)}
                <li
                  class="setup-card c-hover-row flex gap-4 p-5"
                  data-testid="setup-step-{card.key}"
                >
                  <span class="setup-num" aria-hidden="true">{i + 1}</span>
                  <div class="flex min-w-0 flex-1 flex-col gap-2">
                    <h3 class="text-lg font-semibold leading-snug">{card.title}</h3>
                    {#if card.why}
                      <p class="text-c-muted">{card.why}</p>
                    {:else if card.items.length === 1 && onServer(card.items[0])}
                      <p class="text-c-muted">
                        This is set on the NAS, in the library server’s container settings
                        (ttsu-storage), not in the app. Restart the container after changing it;
                        this page updates by itself.
                      </p>
                    {/if}
                    {#if card.items.length > 1 || (card.why && !card.how)}
                      <ul class="flex flex-col gap-2" aria-label="What’s left">
                        {#each card.items as m (m.id)}
                          <li class="setup-req" data-testid="setup-missing-{m.id}">
                            <span class="text-needs" aria-hidden="true">○</span>
                            <span class="flex-1">{m.text}</span>
                            {#if m.href}<a
                                class="c-link underline"
                                href={link(m.href)}
                                on:click={(e) => onLink(e, m.href ?? '')}>Open</a
                              >{/if}
                          </li>
                        {/each}
                      </ul>
                    {/if}
                    <p class="flex flex-wrap items-center gap-1.5 text-sm">
                      <span class="text-c-muted">Unlocks</span>
                      {#each card.unlocks as name (name)}<span class="setup-tag">{name}</span
                        >{/each}
                    </p>
                    {#if open[card.key]}
                      <div class="setup-how" data-testid="setup-how-{card.key}">
                        {#if card.how}
                          <p>{card.how}</p>
                          {#if card.copy}
                            <div class="flex flex-wrap items-center gap-2">
                              <code>{card.copy}</code>
                              <button
                                type="button"
                                class="c-btn c-btn-secondary c-btn-sm"
                                on:click={() => copy(card.key, card.copy ?? '')}
                                >{copied === card.key ? 'Copied' : 'Copy'}</button
                              >
                            </div>
                          {/if}
                        {/if}
                        {#each commands as m (m.id)}
                          <p>
                            {card.items.length > 1 ? `${m.text} ` : ''}Run this on the NAS, in the
                            library server’s container (ttsu-storage):
                          </p>
                          <div class="flex flex-wrap items-center gap-2">
                            <code>{nasCommand(m.command ?? '')}</code>
                            <button
                              type="button"
                              class="c-btn c-btn-secondary c-btn-sm"
                              on:click={() => copy(m.id, nasCommand(m.command ?? ''))}
                              >{copied === m.id ? 'Copied' : 'Copy'}</button
                            >
                          </div>
                        {/each}
                      </div>
                    {/if}
                    <div class="mt-1 flex flex-wrap gap-2">
                      {#if main && 'href' in main}
                        <a
                          class="c-btn c-btn-primary c-btn-sm"
                          href={link(main.href)}
                          on:click={(e) => onLink(e, main.href)}>{main.label}</a
                        >
                      {:else if main}
                        <button
                          type="button"
                          class="c-btn c-btn-primary c-btn-sm"
                          aria-expanded={!!open[card.key]}
                          on:click={() => toggle(card.key)}
                          >{open[card.key] ? 'Hide the steps' : 'Show me how'}</button
                        >
                      {/if}
                    </div>
                  </div>
                </li>
              {/each}
            </ol>
          {:else}
            <p class="setup-card p-5">
              {counts.ready
                ? 'Every feature you use has what it needs.'
                : 'No feature is turned on yet, so nothing needs doing.'}
            </p>
          {/if}
          {#if readyInUse.length}
            <details class="setup-card c-hover-row px-5 py-4">
              <summary class="cursor-pointer font-semibold">
                Already working ({readyInUse.length})
              </summary>
              <ul class="mt-2 flex flex-col gap-1">
                {#each readyInUse as f (f.id)}
                  <li><span class="text-ready" aria-hidden="true">✓</span> {f.name}</li>
                {/each}
              </ul>
            </details>
          {/if}
          {#if counts.off}
            <p class="text-c-muted">
              Want more? {counts.off}
              {counts.off === 1 ? 'feature isn’t' : 'features aren’t'} turned on.
              <button type="button" class="c-link underline" on:click={showOffFeatures}
                >See what each one does and needs</button
              >.
            </p>
          {/if}
        </div>
      {:else if view === 'features'}
        <div class="flex flex-wrap gap-2" role="group" aria-label="Show">
          {#each featureFilters as c (c.id)}
            <button
              type="button"
              class="c-chip c-chip-sm"
              aria-pressed={featureFilter === c.id}
              on:click={() => (featureFilter = c.id)}
              data-testid="setup-feature-filter-{c.id}">{c.label}</button
            >
          {/each}
        </div>
        <ul class="setup-card setup-list">
          {#each features as { f, state } (f.id)}
            <li class="c-hover-row" data-testid="setup-feature-{f.id}">
              <button
                type="button"
                class="setup-row"
                aria-expanded={!!open[`f-${f.id}`]}
                on:click={() => toggle(`f-${f.id}`)}
              >
                <span class="setup-dot {state}" aria-hidden="true" />
                <span class="flex min-w-0 flex-1 flex-col">
                  <span class="font-semibold">{f.name}</span>
                  <span class="text-sm text-c-muted">{f.what}</span>
                </span>
                <span
                  class="whitespace-nowrap text-sm font-semibold {state === 'needs'
                    ? 'text-needs'
                    : state === 'ready'
                      ? 'text-ready'
                      : 'text-c-muted'}"
                  data-testid="setup-feature-{f.id}-state"
                  >{state === 'needs'
                    ? 'Needs you'
                    : state === 'ready'
                      ? 'Ready'
                      : 'Not turned on'}</span
                >
                <span class="text-c-muted" aria-hidden="true">{open[`f-${f.id}`] ? '▴' : '▾'}</span>
              </button>
              {#if open[`f-${f.id}`]}
                <div class="setup-detail">
                  {#if f.needed.length}
                    <p class="text-sm font-semibold text-c-muted">
                      {state === 'off' ? 'To turn it on' : 'What it needs'}
                    </p>
                    <ul class="flex flex-col gap-2">
                      {#each f.needed as m (m.id)}
                        <li class="setup-req">
                          <span class="text-needs" aria-hidden="true">○</span>
                          <span class="flex-1">{m.text}</span>
                          {#if m.href}<a
                              class="c-link underline"
                              href={link(m.href)}
                              on:click={(e) => onLink(e, m.href ?? '')}>Open</a
                            >{/if}
                          {#if m.command}<code class="w-full">{nasCommand(m.command)}</code>{/if}
                        </li>
                      {/each}
                    </ul>
                  {:else if state !== 'off'}
                    <p class="text-sm">
                      <span class="text-ready">✓</span> Has everything it needs.
                    </p>
                  {/if}
                  {#if f.optional.length}
                    <p class="text-sm font-semibold text-c-muted">Off or empty by choice</p>
                    <ul class="flex flex-col gap-2">
                      {#each f.optional as m (m.id)}
                        <li class="setup-req">
                          <span class="text-c-muted" aria-hidden="true">–</span>
                          <span class="flex-1">{m.text}</span>
                          {#if m.href}<a
                              class="c-link underline"
                              href={link(m.href)}
                              on:click={(e) => onLink(e, m.href ?? '')}>Open</a
                            >{/if}
                          {#if m.command}<code class="w-full">{nasCommand(m.command)}</code>{/if}
                        </li>
                      {/each}
                    </ul>
                  {/if}
                  <a
                    class="c-link self-start text-sm underline"
                    href={link(f.href)}
                    on:click={(e) => onLink(e, f.href)}>Go to {f.name}</a
                  >
                </div>
              {/if}
            </li>
          {:else}
            <li class="p-5 text-c-muted">No feature is in this list.</li>
          {/each}
        </ul>
      {:else if view === 'keys'}
        <p class="setup-place text-c-muted" id="keys" tabindex="-1">
          An API key or password lets the reader sign in to a service for you. Each is kept
          encrypted on the server and never shown again. <b class="text-c-ink">Check</b> only asks the
          service whether it accepts the key: nothing is sent, saved or changed.
        </p>
        <ul class="setup-card setup-list" data-testid="setup-keys">
          {#each keyRows as { k, s, chip, usedBy } (k.name)}
            <li class="setup-item c-hover-row" data-testid="setup-key-{k.name}">
              <span class="flex min-w-[13rem] flex-1 flex-col">
                <span class="font-semibold">{k.label}</span>
                <span class="text-sm text-c-muted">Used by {usedBy}</span>
                {#if chip.tone === 'bad' || chip.tone === 'good'}
                  <span class="text-sm {chip.tone === 'bad' ? 'font-semibold' : 'text-c-muted'}"
                    >{keyStateText(s)}</span
                  >
                {/if}
                {#if checkError[k.name]}
                  <span class="text-sm font-semibold" role="alert">{checkError[k.name]}</span>
                {/if}
              </span>
              <span
                class="setup-chip {chip.tone}"
                role="status"
                data-testid="setup-key-{k.name}-state">{chip.text}</span
              >
              <span class="flex gap-2">
                <button
                  type="button"
                  class="c-btn c-btn-secondary c-btn-sm"
                  disabled={!s?.set || s.unreadable || checking[k.name]}
                  on:click={() => check(k.name)}
                  data-testid="setup-key-{k.name}-check"
                  >{checking[k.name] ? 'Checking…' : 'Check'}</button
                >
                <a class="c-btn c-btn-ghost c-btn-sm" href={link(k.href)}
                  >{s?.set ? 'Change' : 'Add'}</a
                >
              </span>
            </li>
          {/each}
        </ul>
        <h3 class="mt-2 text-lg font-semibold">Helpers’ sign-in codes</h3>
        <p class="text-c-muted">
          The helper programs on your NAS and PC sign in to the library server with a code it makes.
          The server keeps only a fingerprint of each, so it can’t check one itself: a helper’s last
          visit shows whether its code works.
        </p>
        <ul class="setup-card setup-list">
          {#each data.issued as t (t.scope)}
            <li class="setup-item c-hover-row" data-testid="setup-issued-{t.scope}">
              <span class="flex min-w-[13rem] flex-1 flex-col">
                <span class="font-semibold">{t.label}</span>
                <span class="text-sm text-c-muted">Last visit: {t.seenBy}</span>
              </span>
              <button
                type="button"
                class="c-btn c-btn-secondary c-btn-sm"
                aria-expanded={!!open[`t-${t.scope}`]}
                on:click={() => toggle(`t-${t.scope}`)}
                >{open[`t-${t.scope}`] ? 'Hide' : 'How to make one'}</button
              >
              {#if open[`t-${t.scope}`]}
                <div class="setup-how w-full">
                  <p>Run this on the NAS, then give the code it prints to the helper:</p>
                  <div class="flex flex-wrap items-center gap-2">
                    <code>{t.command}</code>
                    <button
                      type="button"
                      class="c-btn c-btn-secondary c-btn-sm"
                      on:click={() => copy(`t-${t.scope}`, t.command)}
                      >{copied === `t-${t.scope}` ? 'Copied' : 'Copy'}</button
                    >
                  </div>
                </div>
              {/if}
            </li>
          {/each}
        </ul>
      {/if}
    </div>
  {/if}
</div>

<style lang="scss">
  .setup {
    --setup-needs: var(--c-seal);
    --setup-ready: #2f6b3f;
    --setup-off: var(--c-line);
    --setup-tint: color-mix(in srgb, var(--c-line) 45%, var(--c-raised));
  }
  :global(html.catalogue-dark) .setup {
    --setup-ready: #7fc28f;
  }
  :global(html.eink) .setup {
    --setup-needs: #000;
    --setup-ready: #000;
    --setup-tint: #fff;
  }
  /* A link to the keys stops below the fixed header, with Setup's own tabs still in view, so
     it shows which view it opened. Focus is only a place to go on from: it is already marked. */
  .setup-place {
    scroll-margin-top: 13.5rem;
  }
  .setup-place:focus:not([data-setup-target]) {
    outline: none;
  }
  @media (min-width: 1024px) {
    .setup-place {
      scroll-margin-top: 8.5rem;
    }
  }
  .setup-card {
    background-color: var(--c-raised);
    border: var(--c-border-width, 1px) solid var(--c-line);
    border-radius: 10px;
  }
  .text-needs {
    color: var(--setup-needs);
  }
  .text-ready {
    color: var(--setup-ready);
  }
  .bg-needs {
    background: var(--setup-needs);
  }
  .bg-ready {
    background: var(--setup-ready);
  }
  .bg-off {
    background: var(--setup-off);
  }
  .setup-bar {
    display: flex;
    gap: 3px;
    height: 10px;
    border-radius: 999px;
    overflow: hidden;
  }
  .setup-tabs {
    display: flex;
    gap: 0.25rem;
    overflow-x: auto;
    border-bottom: 1px solid var(--c-line);
  }
  .setup-tabs button {
    flex: 0 0 auto;
    min-height: 3rem;
    padding: 0 0.875rem;
    border-bottom: 3px solid transparent;
    white-space: nowrap;
  }
  .setup-tabs button.on {
    border-bottom-color: var(--setup-needs);
    font-weight: 700;
  }
  .setup-count {
    margin-left: 0.25rem;
    padding: 0.05rem 0.5rem;
    border-radius: 999px;
    font-size: 0.8125rem;
    background: var(--setup-tint);
  }
  .setup-count.urgent {
    background: var(--setup-needs);
    color: #fff;
  }
  :global(html.eink) .setup-count.urgent {
    color: #fff;
  }
  .setup-num {
    flex: 0 0 2rem;
    height: 2rem;
    display: flex;
    align-items: center;
    justify-content: center;
    border: 2px solid var(--setup-needs);
    border-radius: 999px;
    color: var(--setup-needs);
    font-weight: 700;
  }
  .setup-tag,
  .setup-chip {
    border-radius: 999px;
    padding: 0.1rem 0.65rem;
    background: var(--setup-tint);
    font-size: 0.875rem;
    white-space: nowrap;
  }
  .setup-chip.bad {
    background: color-mix(in srgb, var(--setup-needs) 16%, var(--c-raised));
    font-weight: 600;
  }
  .setup-chip.good {
    background: color-mix(in srgb, var(--setup-ready) 16%, var(--c-raised));
  }
  :global(html.eink) .setup-chip,
  :global(html.eink) .setup-tag {
    border: 1px solid #000;
  }
  .setup-how {
    display: flex;
    flex-direction: column;
    gap: 0.5rem;
    padding: 0.875rem 1rem;
    border-radius: 10px;
    background: var(--c-bg);
    font-size: 0.9375rem;
  }
  code {
    font-size: 0.8125rem;
    padding: 0.35rem 0.5rem;
    border: 1px solid var(--c-line);
    border-radius: 6px;
    background: var(--c-raised);
    overflow-wrap: anywhere;
  }
  /* The tint under the mouse follows the card's round corners (inside its line). */
  .setup-list > li:first-child {
    border-top-left-radius: 9px;
    border-top-right-radius: 9px;
  }
  .setup-list > li:last-child {
    border-bottom-left-radius: 9px;
    border-bottom-right-radius: 9px;
  }
  .setup-list > li + li {
    border-top: 1px solid var(--c-line);
  }
  .setup-row {
    width: 100%;
    min-height: 3.5rem;
    display: flex;
    align-items: center;
    gap: 0.875rem;
    padding: 0.875rem 1.25rem;
    text-align: left;
  }
  .setup-dot {
    flex: 0 0 0.75rem;
    height: 0.75rem;
    border-radius: 999px;
    border: 2px solid var(--setup-off);
  }
  .setup-dot.needs {
    background: var(--setup-needs);
    border-color: var(--setup-needs);
  }
  .setup-dot.ready {
    background: var(--setup-ready);
    border-color: var(--setup-ready);
  }
  .setup-detail {
    display: flex;
    flex-direction: column;
    gap: 0.625rem;
    padding: 0 1.25rem 1.25rem 2.875rem;
  }
  .setup-req {
    display: flex;
    flex-wrap: wrap;
    align-items: baseline;
    gap: 0.25rem 0.625rem;
  }
  .setup-item {
    display: flex;
    flex-wrap: wrap;
    align-items: center;
    gap: 0.5rem 1rem;
    padding: 0.875rem 1.25rem;
  }
  @media (max-width: 639px) {
    .setup-detail {
      padding-left: 1.25rem;
    }
    /* On a phone all three views stay in sight in one row, never scrolled away. */
    .setup-tabs {
      display: grid;
      grid-template-columns: repeat(3, minmax(0, 1fr));
      overflow: visible;
    }
    /* Each tab is its name over its count, centred, so the three line up even when a name wraps. */
    .setup-tabs button {
      display: flex;
      flex-direction: column;
      align-items: center;
      justify-content: center;
      gap: 0.25rem;
      padding: 0.5rem 0.25rem;
      white-space: normal;
      text-align: center;
      line-height: 1.25;
    }
    .setup-count {
      margin-left: 0;
    }
  }
</style>
