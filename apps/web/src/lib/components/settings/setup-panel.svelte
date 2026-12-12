<script lang="ts">
  /**
   * @license BSD-3-Clause
   * Copyright (c) 2026, ッツ Reader Authors
   * All rights reserved.
   */

  /**
   * Settings › Setup (2026-12-12): what each feature still needs before it can run, with a link
   * to the exact setting (or the server command, for the few the server has no page for); every
   * key the server keeps with its read-only Check; and how every setting starts on a new server
   * and why. Read from the library server (GET /readiness) each time the tab opens. The user's
   * rules: "A feature that isn't set up must refuse to run and say exactly what's missing, with
   * links to the settings", "Every stored key gets a read-only Test/Check", "Tell me every
   * setting I must set before I need it".
   */
  import { onMount, tick } from 'svelte';
  import SettingsGroup from '$lib/components/settings/settings-group.svelte';
  import { pagePath } from '$lib/data/env';
  import { describeError } from '$lib/notifications/notifications-text';
  import { GLOBAL_SETUP } from '$lib/setup/global-settings';
  import { revealHash } from '$lib/setup/reveal-hash';
  import { keyStateText, type Readiness, type SetupApi } from '$lib/setup/setup-api';
  import { noteReadiness, setupApi } from '$lib/setup/setup-store';

  let api: SetupApi | null = null;
  let data: Readiness | null = null;
  let connected: boolean | null = null;
  let loadError = '';
  let checking: Record<string, boolean> = {};
  let checkError: Record<string, string> = {};
  let showAll = false;

  const link = (href: string) => `${pagePath}${href}`;

  $: inUse = data?.features.filter((f) => f.inUse) ?? [];
  $: notInUse = data?.features.filter((f) => !f.inUse) ?? [];
  $: mustSet = data?.settings.filter((s) => s.role === 'needed' || s.role === 'optional') ?? [];
  $: others = data?.settings.filter((s) => s.role === 'works') ?? [];
  $: statusOf = new Map((data?.keyStatus ?? []).map((k) => [k.name, k]));
  // Each stored key with its state (a template {@const} with a call can't be formatted by prettier-plugin-svelte here).
  $: keyRows = (data?.keys ?? []).map((k) => ({ k, s: statusOf.get(k.name) }));

  onMount(async () => {
    try {
      api = await setupApi();
      connected = !!api;
      if (!api) return;
      data = await api.get();
      noteReadiness(data);
    } catch (err) {
      loadError = describeError(err);
      noteReadiness(null);
    }
    // A link to #keys (or a row of this tab) is shown once the lists are on the page.
    await tick();
    revealHash();
  });

  async function check(name: string) {
    if (!api) return;
    checking = { ...checking, [name]: true };
    checkError = { ...checkError, [name]: '' };
    try {
      data = await api.check(name);
      noteReadiness(data);
    } catch (err) {
      checkError = { ...checkError, [name]: describeError(err) };
    } finally {
      checking = { ...checking, [name]: false };
    }
  }
</script>

<div class="flex flex-col gap-10" data-testid="settings-section-setup">
  {#if connected === false}
    <p class="c-notice" data-testid="setup-not-connected">
      This device isn’t connected to the library server, so Setup can’t read it. Connect it on the
      <a class="c-link underline" href={link('/library')}>Library</a> page with the pairing code or token
      from the server.
    </p>
  {:else if loadError}
    <p class="c-notice" role="alert" data-testid="setup-error">{loadError}</p>
  {:else if !data}
    <p class="text-sm text-c-muted">Reading the server…</p>
  {:else}
    <SettingsGroup id="setup-features" testid="setup-features" card={false}>
      <p class="mb-3 text-sm" data-testid="setup-summary">
        {#if data.notReady === 0}
          Everything you switched on has what it needs.
        {:else}
          {data.notReady === 1 ? '1 feature' : `${data.notReady} features`} you switched on
          {data.notReady === 1 ? 'is' : 'are'} not ready: each lists what is missing.
        {/if}
      </p>
      <ul class="flex flex-col gap-3">
        {#each inUse as f (f.id)}
          <li class="c-setup-card p-4" data-testid="setup-feature-{f.id}">
            <div class="flex flex-wrap items-baseline justify-between gap-2">
              <a class="font-semibold underline-offset-2 hover:underline" href={link(f.href)}
                >{f.name}</a
              >
              <span
                class="text-sm font-semibold {f.ready ? 'text-c-muted' : 'text-c-seal'}"
                data-testid="setup-feature-{f.id}-state">{f.ready ? 'Ready' : 'Not ready'}</span
              >
            </div>
            <p class="mt-1 text-sm text-c-muted">{f.what}</p>
            {#if f.needed.length}
              <p class="mt-2 text-sm font-medium">Missing:</p>
              <ul class="ml-5 list-disc text-sm">
                {#each f.needed as m (m.id)}
                  <li data-testid="setup-missing-{m.id}">
                    {#if m.href}
                      <a class="c-link underline" href={link(m.href)}>{m.text}</a>
                    {:else}
                      {m.text}
                    {/if}
                    {#if m.command}
                      <code class="mt-1 block break-all text-xs">{m.command}</code>
                    {/if}
                  </li>
                {/each}
              </ul>
            {/if}
            {#if f.optional.length}
              <p class="mt-2 text-sm font-medium">Off by choice:</p>
              <ul class="ml-5 list-disc text-sm text-c-muted">
                {#each f.optional as m (m.id)}
                  <li>
                    {#if m.href}
                      <a class="c-link underline" href={link(m.href)}>{m.text}</a>
                    {:else}
                      {m.text}
                    {/if}
                    {#if m.command}
                      <code class="mt-1 block break-all text-xs">{m.command}</code>
                    {/if}
                  </li>
                {/each}
              </ul>
            {/if}
          </li>
        {/each}
      </ul>
      {#if notInUse.length}
        <p class="mb-2 mt-6 text-sm font-medium">Not switched on (never counted as not ready):</p>
        <ul class="flex flex-col gap-3">
          {#each notInUse as f (f.id)}
            <li class="c-setup-card p-4" data-testid="setup-feature-{f.id}">
              <div class="flex flex-wrap items-baseline justify-between gap-2">
                <a class="font-semibold underline-offset-2 hover:underline" href={link(f.href)}
                  >{f.name}</a
                >
                <span class="text-sm text-c-muted" data-testid="setup-feature-{f.id}-state"
                  >Off</span
                >
              </div>
              <p class="mt-1 text-sm text-c-muted">{f.what}</p>
              {#if f.needed.length}
                <p class="mt-2 text-sm">To switch it on, it needs:</p>
                <ul class="ml-5 list-disc text-sm text-c-muted">
                  {#each f.needed as m (m.id)}
                    <li>
                      {#if m.href}
                        <a class="c-link underline" href={link(m.href)}>{m.text}</a>
                      {:else}
                        {m.text}
                      {/if}
                      {#if m.command}
                        <code class="mt-1 block break-all text-xs">{m.command}</code>
                      {/if}
                    </li>
                  {/each}
                </ul>
              {/if}
            </li>
          {/each}
        </ul>
      {/if}
    </SettingsGroup>

    <SettingsGroup id="setup-keys" testid="setup-keys" card={false}>
      <ul id="keys" class="flex flex-col gap-3">
        {#each keyRows as { k, s } (k.name)}
          <li class="c-setup-card p-4" data-testid="setup-key-{k.name}">
            <div class="flex flex-wrap items-baseline justify-between gap-2">
              <a class="font-semibold underline-offset-2 hover:underline" href={link(k.href)}
                >{k.label}</a
              >
              <button
                type="button"
                class="c-btn c-btn-secondary c-btn-sm"
                disabled={!s?.set || s.unreadable || checking[k.name]}
                on:click={() => check(k.name)}
                data-testid="setup-key-{k.name}-check"
                >{checking[k.name] ? 'Checking…' : 'Check'}</button
              >
            </div>
            <p
              class="mt-1 text-sm {s?.check && !s.check.passed ? 'font-semibold' : 'text-c-muted'}"
              role="status"
              data-testid="setup-key-{k.name}-state"
            >
              {keyStateText(s)}
            </p>
            {#if checkError[k.name]}
              <p class="mt-1 text-sm font-semibold" role="alert">{checkError[k.name]}</p>
            {/if}
          </li>
        {/each}
      </ul>
      <p class="mb-2 mt-6 text-sm font-medium">Keys the server makes for its helpers</p>
      <p class="mb-3 text-sm text-c-muted">
        The server keeps only a fingerprint of these, so it can’t check them itself: the helper’s
        last contact shows whether its key works. Make one on the server with the command shown.
      </p>
      <ul class="flex flex-col gap-3">
        {#each data.issued as t (t.scope)}
          <li class="c-setup-card p-4 text-sm" data-testid="setup-issued-{t.scope}">
            <p class="font-semibold">{t.label}</p>
            <code class="mt-1 block break-all text-xs">{t.command}</code>
            <p class="mt-1 text-c-muted">Checked by: {t.seenBy}</p>
          </li>
        {/each}
      </ul>
    </SettingsGroup>

    <SettingsGroup id="setup-defaults" testid="setup-defaults" card={false}>
      <p class="mb-2 text-sm font-medium">On the server</p>
      <ul class="flex flex-col gap-2">
        {#each mustSet as s (s.key)}
          <li class="c-setup-card p-3 text-sm" data-testid="setup-setting-{s.key}">
            <div class="flex flex-wrap items-baseline justify-between gap-2">
              {#if s.href}
                <a class="font-semibold underline-offset-2 hover:underline" href={link(s.href)}
                  >{s.label}</a
                >
              {:else}
                <span class="font-semibold">{s.label}</span>
              {/if}
              <span class="text-c-muted"
                >{s.role === 'needed' ? 'Needed' : 'Optional'} · starts: {s.startsAs}</span
              >
            </div>
            <p class="mt-1 text-c-muted">{s.why}</p>
          </li>
        {/each}
      </ul>
      <p class="mb-2 mt-6 text-sm font-medium">Shared by every device</p>
      <ul class="flex flex-col gap-2">
        {#each GLOBAL_SETUP as s (s.key)}
          <li class="c-setup-card p-3 text-sm" data-testid="setup-global-{s.key}">
            <div class="flex flex-wrap items-baseline justify-between gap-2">
              {#if s.href}
                <a class="font-semibold underline-offset-2 hover:underline" href={link(s.href)}
                  >{s.label}</a
                >
              {:else}
                <span class="font-semibold">{s.label}</span>
              {/if}
              <span class="text-c-muted">starts: {s.startsAs}</span>
            </div>
            <p class="mt-1 text-c-muted">{s.why}</p>
          </li>
        {/each}
      </ul>
      <button
        type="button"
        class="c-btn c-btn-ghost c-btn-sm mt-4 self-start"
        aria-expanded={showAll}
        on:click={() => (showAll = !showAll)}
        data-testid="setup-show-all"
        >{showAll ? 'Hide' : 'Show'} the {others.length} server settings that start with a working value</button
      >
      {#if showAll}
        <ul class="mt-2 flex flex-col gap-1 text-sm">
          {#each others as s (s.key)}
            <li>
              {#if s.href}
                <a class="c-link underline" href={link(s.href)}>{s.label}</a>
              {:else}
                {s.label}
              {/if}
              <span class="text-c-muted">: {s.startsAs}. {s.why}</span>
            </li>
          {/each}
        </ul>
      {/if}
    </SettingsGroup>
  {/if}
</div>
