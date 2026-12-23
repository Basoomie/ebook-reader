/**
 * @license BSD-3-Clause
 * Copyright (c) 2026, ッツ Reader Authors
 * All rights reserved.
 */

import { describe, expect, it } from 'vitest';
import { allDeviceSettingKeys, otherDevicesSettings } from './copy-device-settings';
import type { LocalRecord } from './sync-db';

function rec(
  id: string,
  value: string | null,
  updatedAt: number,
  deletedAt: number | null = null
): LocalRecord {
  return {
    kind: 'setting',
    id,
    bookId: null,
    deviceId: id.split(':')[1] ?? 'x',
    updatedAt,
    deletedAt,
    rev: 1,
    data: { value }
  };
}

describe('otherDevicesSettings (all of a device own settings)', () => {
  it('takes every per-device key, whispersync included, never local or shared ones', () => {
    const list = otherDevicesSettings(
      [
        rec('device:me:fontSize', '30', 500),
        rec('device:boox:fontSize', '24', 100),
        rec('device:boox:einkMode', '1', 900),
        rec('device:boox:trackerIdleTime', '60', 120),
        rec('device:boox:ttu-whispersync-player-rewind-time', '15', 130),
        rec('device:boox:homeRows', null, 140),
        // Never published by the app; ignored if a record exists anyway.
        rec('device:boox:ankiConnectKey', 'secret', 950),
        rec('device:boox:ttu-whispersync-anki-key', 'secret', 950),
        rec('device:phone:theme', 'dark-theme', 300),
        rec('device:gone:fontSize', '40', 999, 1000),
        rec('global:customThemes', '{}', 999)
      ],
      'me',
      { boox: 'Boox' },
      allDeviceSettingKeys()
    );
    expect(list.map((d) => d.deviceId)).toEqual(['boox', 'phone']);
    expect(list[0]).toEqual({
      deviceId: 'boox',
      name: 'Boox',
      updatedAt: 900,
      values: {
        fontSize: '24',
        einkMode: '1',
        trackerIdleTime: '60',
        'ttu-whispersync-player-rewind-time': '15',
        homeRows: null
      }
    });
  });
});
