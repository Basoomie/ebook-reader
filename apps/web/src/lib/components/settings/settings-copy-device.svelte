<script lang="ts">
  /**
   * Settings › Data, "Copy settings from another device" (Season 2 §2; by group: the user,
   * 2026-12-22): from what that device last synced (the local mirror, so it works offline).
   * Not the AnkiConnect keys, which never leave a device; shared settings are the same
   * everywhere already. Pull only. The reader's Appearance panel offers the look alone.
   */
  import CopyGroups from '$lib/components/settings/copy-groups.svelte';
  import type { DeviceSettings } from '$lib/sync/copy-device-settings';
  import { formatWhen } from '$lib/sync/position-prompt';
  import PagedList from '$lib/components/settings/paged-list.svelte';
  import { compareText, type ListSort } from '$lib/settings/paged-list';

  // Newest settings first (the order the list comes in), or by name.
  const deviceSorts: ListSort<DeviceSettings>[] = [
    { id: 'newest', label: 'Newest', compare: () => 0 },
    { id: 'name', label: 'Name', compare: (a, b) => compareText(deviceLabel(a), deviceLabel(b)) }
  ];

  let devices: DeviceSettings[] | undefined;
  let loading = false;
  let from: DeviceSettings | undefined;

  async function loadDevices() {
    loading = true;
    try {
      const { listOtherDevicesSettings } = await import('$lib/sync/sync-service');
      devices = await listOtherDevicesSettings();
    } catch {
      devices = [];
    } finally {
      loading = false;
    }
  }

  function deviceLabel(device: DeviceSettings) {
    return device.name ?? 'Another device';
  }

  function savedWhen(device: DeviceSettings) {
    return formatWhen(device.updatedAt, Date.now());
  }
</script>

<div class="flex flex-col items-start gap-2" data-testid="copy-device-settings">
  {#if !devices}
    <button
      class="c-btn c-btn-secondary"
      disabled={loading}
      data-testid="copy-device-settings-list"
      on:click={loadDevices}
    >
      {loading ? 'Looking…' : 'Choose a device'}
    </button>
  {:else if !devices.length}
    <p data-testid="copy-device-settings-none">No other device has synced its settings yet.</p>
  {:else}
    <p class="text-sm text-c-muted">
      A device's latest changes are here only after it has synced (its Settings > Data shows 0
      changes waiting).
    </p>
    <div class="s-devices w-full">
      <PagedList
        items={devices}
        pageSize={6}
        text={deviceLabel}
        searchLabel="Search devices"
        sorts={deviceSorts}
        label="Devices"
        let:rows
      >
        <ul>
          {#each rows as device (device.deviceId)}
            <li class="s-item c-hover-row" data-testid="copy-device-settings-device">
              <div class="s-item-main">
                <span class="s-item-title block">{deviceLabel(device)}</span>
                <span class="s-item-meta block">settings saved {savedWhen(device)}</span>
              </div>
              <div class="s-item-actions">
                <button
                  class="c-btn c-btn-secondary c-btn-sm"
                  aria-pressed={from === device}
                  data-testid="copy-device-settings-copy"
                  on:click={() => (from = from === device ? undefined : device)}
                >
                  Choose
                </button>
              </div>
            </li>
          {/each}
        </ul>
      </PagedList>
    </div>
  {/if}
  {#if from}
    {#key from}
      <div class="w-full">
        <h4 class="mb-1 font-medium">From {deviceLabel(from)}</h4>
        <CopyGroups device={from} deviceName={deviceLabel(from)} everything />
      </div>
    {/key}
  {/if}
</div>

<style>
  .s-devices {
    border: var(--c-border-width) solid var(--c-line);
    border-radius: 0.375rem;
    overflow: hidden;
  }
</style>
