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
  import type { LibraryConnection } from '$lib/library/library-db';
  import { libraryRequestTimeoutSeconds$ } from '$lib/library/settings';
  import { describeError } from '$lib/notifications/notifications-text';
  import { onMount } from 'svelte';

  export let connection: LibraryConnection;

  type NumberKey =
    | 'speedAfterMinutes'
    | 'hideAfterPauseMinutes'
    | 'updateSeconds'
    | 'expireSeconds';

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
  let applicationId = '';
  let error = '';
  let saved = false;
  let checking = false;
  let checkResult: { ok: boolean; message: string } | null = null;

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
    applicationId = next.settings.applicationId;
    noteDiscordStatus(next.settings.enabled);
  }

  onMount(async () => {
    try {
      adopt(await api.get());
    } catch (err) {
      error = describeError(err);
    }
  });

  async function save(patch: Partial<DiscordStatusSettings>) {
    error = '';
    saved = false;
    try {
      adopt(await api.update(patch));
      saved = true;
    } catch (err) {
      error = describeError(err);
      try {
        // Show what the server has, not what was picked.
        view = null;
        adopt(await api.get());
      } catch {
        // The first error says enough.
      }
    }
  }

  function saveId() {
    checkResult = null;
    void save({ applicationId: applicationId.trim() });
  }

  async function setNumber(key: NumberKey, input: HTMLInputElement) {
    const n = Number(input.value);
    if (input.value.trim() && Number.isInteger(n)) await save({ [key]: n });
    if (view) input.value = String(view.settings[key]);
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

  const NUMBERS: { id: string; key: NumberKey; unit: string; min: number; max: number }[] = [
    { id: 'speed-after', key: 'speedAfterMinutes', unit: 'minutes', min: 0, max: 60 },
    { id: 'pause', key: 'hideAfterPauseMinutes', unit: 'minutes', min: 1, max: 60 },
    { id: 'update', key: 'updateSeconds', unit: 'seconds', min: 15, max: 600 },
    { id: 'expire', key: 'expireSeconds', unit: 'seconds', min: 30, max: 3600 }
  ];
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
      checked={view?.settings.enabled ?? false}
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
        value={view.settings.title}
        labelledby={labelId}
        testid="discord-status-title"
        on:change={(e) => save({ title: e.detail })}
      />
    </SettingRow>
    <SettingRow id="discord-status-speed" layout="inline" shared let:labelId>
      <SettingSwitch
        checked={view.settings.showSpeed}
        labelledby={labelId}
        testid="discord-status-speed"
        on:change={(e) => save({ showSpeed: e.detail })}
      />
    </SettingRow>
    {#each NUMBERS as n (n.key)}
      <SettingRow id="discord-status-{n.id}" shared let:labelId>
        <SettingField unit={n.unit}>
          <input
            type="number"
            min={n.min}
            max={n.max}
            step="1"
            aria-labelledby={labelId}
            value={view.settings[n.key]}
            on:change={(e) => setNumber(n.key, e.currentTarget)}
            data-testid="discord-status-{n.id}"
          />
        </SettingField>
      </SettingRow>
    {/each}
  {/if}
</SettingsGroup>
