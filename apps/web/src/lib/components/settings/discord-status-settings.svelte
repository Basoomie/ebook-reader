<script lang="ts">
  /**
   * @license BSD-3-Clause
   * Copyright (c) 2026, ッツ Reader Authors
   * All rights reserved.
   */

  /**
   * Settings > Notifications > Discord status (docs/design/discord-status.md). Kept on the
   * server; each change is saved at once. The server refuses to switch it on while something is
   * missing and says what; other devices learn of the switch at their next sync.
   */
  import SettingChoice from '$lib/components/settings/setting-choice.svelte';
  import SettingField from '$lib/components/settings/setting-field.svelte';
  import SettingRow from '$lib/components/settings/setting-row.svelte';
  import SettingSwitch from '$lib/components/settings/setting-switch.svelte';
  import SettingsGroup from '$lib/components/settings/settings-group.svelte';
  import {
    DiscordStatusApi,
    type DiscordStatusSettings,
    type DiscordStatusView
  } from '$lib/discord-status/discord-status-api';
  import { noteDiscordStatus } from '$lib/discord-status/settings';
  import {
    STATUS_NUMBERS,
    allowedRange,
    whyNotSaved,
    type StatusNumber,
    type StatusNumberKey
  } from '$lib/discord-status/status-numbers';
  import type { LibraryConnection } from '$lib/library/library-db';
  import { libraryRequestTimeoutSeconds$ } from '$lib/library/settings';
  import { describeError } from '$lib/notifications/notifications-text';
  import { onMount } from 'svelte';

  export let connection: LibraryConnection;

  const api = new DiscordStatusApi(
    connection.serverUrl,
    connection.token,
    Math.max(0, Number($libraryRequestTimeoutSeconds$) || 0)
  );
  const TITLES = [
    { id: 'always', text: 'Always' },
    { id: 'unblurred', text: 'Not if blurred' },
    { id: 'never', text: 'Never' }
  ];

  let view: DiscordStatusView | null = null;
  // What the controls show: the server's values, or what was picked while it is being saved.
  let enabled = false;
  let title: DiscordStatusSettings['title'] = 'unblurred';
  let showCover = false;
  let showSpeed = true;
  let applicationId = '';
  /** Typed numbers that aren't saved (they stay in their box), and why. */
  let unsaved: Partial<Record<StatusNumberKey, { typed: string; why: string }>> = {};
  let savedNumbers: StatusNumberKey[] = [];
  let error = '';
  /** Why covers couldn't be switched on (shown under their switch). */
  let coverWhy = '';
  let saved = false;
  let checking = false;
  let checkResult: { ok: boolean; message: string } | null = null;

  $: numbers = STATUS_NUMBERS.map((n) => ({
    n,
    range: view ? allowedRange(n, view.settings) : n,
    refused: unsaved[n.key]
  }));

  $: helperText = !view
    ? ''
    : !view.helper.online
      ? view.helper.everSeen
        ? 'The PC worker isn’t in touch: the status shows once the PC is on and the worker runs.'
        : 'The PC worker isn’t in touch, or is too old for this: update it on the PC and start it.'
      : !view.settings.enabled
        ? 'The PC worker is in touch.'
        : {
            idle: 'Ready. Nothing is being read now.',
            shown: 'Showing on Discord now.',
            discord_closed: 'Discord isn’t open on the PC.',
            bad_id: 'Discord doesn’t know this application ID.',
            refused: 'Discord refused the status; the PC worker’s log says why.'
          }[view.helper.state ?? 'idle'];

  function adopt(next: DiscordStatusView) {
    view = next;
    ({ enabled, title, showCover, showSpeed, applicationId } = next.settings);
    noteDiscordStatus(next.settings.enabled);
  }

  onMount(async () => {
    try {
      adopt(await api.get());
    } catch (err) {
      error = describeError(err);
    }
  });

  /** Saves; '' or why the server refused. The controls then show what the server has. */
  async function send(patch: Partial<DiscordStatusSettings>): Promise<string> {
    error = '';
    saved = false;
    try {
      adopt(await api.update(patch));
      return '';
    } catch (err) {
      if (view) adopt(view);
      await api.get().then(adopt, () => undefined);
      return describeError(err);
    }
  }

  async function save(patch: Partial<DiscordStatusSettings>) {
    savedNumbers = [];
    error = await send(patch);
    saved = !error;
  }

  async function saveCover(on: boolean) {
    savedNumbers = [];
    coverWhy = await send({ showCover: on });
    saved = !coverWhy;
  }

  async function saveId() {
    const typed = applicationId.trim();
    checkResult = null;
    await save({ applicationId: typed });
    // A refused ID stays, to be corrected.
    if (error) applicationId = typed;
  }

  function onNumber(n: StatusNumber, typed: string) {
    savedNumbers = [];
    void setNumber(n, typed);
  }

  async function setNumber(n: StatusNumber, typed: string) {
    if (!view) return;
    let why = whyNotSaved(n, typed, view.settings);
    if (!why) why = await send({ [n.key]: Number(typed) });
    if (why) {
      unsaved = { ...unsaved, [n.key]: { typed, why } };
      return;
    }
    const { [n.key]: _done, ...rest } = unsaved;
    unsaved = rest;
    savedNumbers = [...savedNumbers, n.key];
    // A number that waited for this one is saved now; one that still can't be says why anew.
    for (const other of STATUS_NUMBERS) {
      const waiting = unsaved[other.key];
      if (waiting && waiting.why !== whyNotSaved(other, waiting.typed, view.settings))
        await setNumber(other, waiting.typed);
    }
  }

  async function check() {
    checking = true;
    checkResult = null;
    try {
      checkResult = await api.check();
    } catch (err) {
      checkResult = { ok: false, message: describeError(err) };
    } finally {
      checking = false;
    }
  }
</script>

<SettingsGroup id="discord-status" testid="discord-status">
  {#if error}
    <p class="c-notice m-4" role="alert" data-testid="discord-status-error">{error}</p>
  {/if}
  <SettingRow id="discord-status-on" layout="inline" shared let:labelId>
    <svelte:fragment slot="description">
      <p class="mt-1 text-sm font-medium" role="status" data-testid="discord-status-state">
        {helperText}{saved && !error ? ' Saved.' : ''}
      </p>
    </svelte:fragment>
    <SettingSwitch
      bind:checked={enabled}
      disabled={!view}
      labelledby={labelId}
      testid="discord-status-on"
      on:change={(e) => save({ enabled: e.detail })}
    />
  </SettingRow>
  <SettingRow id="discord-status-id" layout="stack" shared let:labelId>
    <svelte:fragment slot="description">
      <p class="mt-1 text-sm text-c-muted">
        On <a
          class="underline"
          href="https://discord.com/developers/applications"
          target="_blank"
          rel="noreferrer">Discord’s developer page</a
        >: New Application, name it as it should show after “Playing”, then copy the Application ID
        from General Information. It isn’t a secret.
      </p>
    </svelte:fragment>
    <div class="flex flex-wrap items-center gap-3">
      <input
        class="c-input block w-full sm:w-80"
        type="text"
        inputmode="numeric"
        autocomplete="off"
        aria-labelledby={labelId}
        disabled={!view}
        bind:value={applicationId}
        on:change={saveId}
        data-testid="discord-status-id"
      />
      <button
        type="button"
        class="c-btn c-btn-secondary"
        disabled={!view?.settings.applicationId || checking}
        on:click={check}
        data-testid="discord-status-check">{checking ? 'Checking…' : 'Check'}</button
      >
      {#if checkResult}
        <span
          class="text-sm"
          class:font-semibold={!checkResult.ok}
          role="status"
          data-testid="discord-status-check-result">{checkResult.message}</span
        >
      {/if}
    </div>
  </SettingRow>
  {#if view}
    <SettingRow id="discord-status-title" shared let:labelId>
      <SettingChoice
        options={TITLES}
        bind:value={title}
        labelledby={labelId}
        testid="discord-status-title"
        on:change={(e) => save({ title: e.detail })}
      />
    </SettingRow>
    <SettingRow id="discord-status-cover" layout="inline" shared let:labelId>
      <SettingSwitch
        bind:checked={showCover}
        labelledby={labelId}
        testid="discord-status-cover"
        on:change={(e) => saveCover(e.detail)}
      />
    </SettingRow>
    {#if coverWhy}
      <p class="s-why" role="alert" data-testid="discord-status-cover-why">{coverWhy}</p>
    {/if}
    <SettingRow id="discord-status-speed" layout="inline" shared let:labelId>
      <SettingSwitch
        bind:checked={showSpeed}
        labelledby={labelId}
        testid="discord-status-speed"
        on:change={(e) => save({ showSpeed: e.detail })}
      />
    </SettingRow>
    {#each numbers as { n, range, refused } (n.key)}
      <SettingRow id="discord-status-{n.id}" shared let:labelId>
        <div class="flex items-center gap-3 sm:flex-row-reverse">
          <SettingField unit={n.unit}>
            <input
              type="number"
              min={range.min}
              max={range.max}
              step="1"
              aria-labelledby={labelId}
              aria-invalid={refused ? 'true' : undefined}
              aria-describedby={refused ? `discord-status-${n.id}-why` : undefined}
              value={refused?.typed ?? view.settings[n.key]}
              on:change={(e) => onNumber(n, e.currentTarget.value)}
              data-testid="discord-status-{n.id}"
            />
          </SettingField>
          <span class="text-sm" role="status" data-testid="discord-status-{n.id}-saved"
            >{savedNumbers.includes(n.key) ? 'Saved' : ''}</span
          >
        </div>
      </SettingRow>
      {#if refused}
        <!-- Under the row, so the box being typed in stays where it is. -->
        <p
          class="s-why"
          role="alert"
          id="discord-status-{n.id}-why"
          data-testid="discord-status-{n.id}-why"
        >
          {refused.why}
        </p>
      {/if}
    {/each}
  {/if}
</SettingsGroup>

<style>
  /* Part of the row above it: no line between them (the card draws one between its children). */
  :global(.s-row) + .s-why.s-why {
    padding: 0 1rem 0.875rem;
    border-top: 0;
    font-size: 0.875rem;
    font-weight: 500;
    line-height: 1.45;
  }

  @media (min-width: 640px) {
    :global(.s-row) + .s-why.s-why {
      padding: 0 1.25rem 0.875rem;
    }
  }
</style>
