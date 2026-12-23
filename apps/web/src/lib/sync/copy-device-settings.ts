/**
 * @license BSD-3-Clause
 * Copyright (c) 2026, ッツ Reader Authors
 * All rights reserved.
 */

import { keysWithScope } from '$lib/sync/settings-registry';
import type { LocalRecord } from '$lib/sync/sync-db';

/** Every per-device setting: what "Copy settings from another device" can copy (by group: copy-groups.ts). */
export function allDeviceSettingKeys(): string[] {
  return keysWithScope('device');
}

export interface DeviceSettings<K extends string = string> {
  deviceId: string;
  name: string | undefined;
  /** Newest update of any of its listed settings (that device's clock, server-clamped). */
  updatedAt: number;
  /** Raw stored strings; null = never set on that device (its default). */
  values: Partial<Record<K, string | null>>;
}

/**
 * The other devices' settings among `keys` from the local mirror's `setting` records
 * (`device:<deviceId>:<key>`), newest first. Deleted records and this device are left out.
 */
export function otherDevicesSettings<K extends string>(
  records: LocalRecord[],
  ownDeviceId: string,
  deviceNames: Record<string, string | undefined>,
  keys: readonly K[]
): DeviceSettings<K>[] {
  const wanted = new Set<string>(keys);
  const byDevice = new Map<string, DeviceSettings<K>>();

  for (const record of records) {
    if (record.kind !== 'setting' || record.deletedAt !== null) continue;

    const match = /^device:([^:]+):(.+)$/.exec(record.id);

    if (!match) continue;

    const [, deviceId, key] = match;

    if (deviceId === ownDeviceId || !wanted.has(key)) continue;

    const raw = record.data?.value;
    const value = typeof raw === 'string' ? raw : null;
    let entry = byDevice.get(deviceId);

    if (!entry) {
      entry = { deviceId, name: deviceNames[deviceId], updatedAt: 0, values: {} };
      byDevice.set(deviceId, entry);
    }

    entry.values[key as K] = value;
    entry.updatedAt = Math.max(entry.updatedAt, record.updatedAt);
  }

  return [...byDevice.values()].sort((a, b) => b.updatedAt - a.updatedAt);
}
