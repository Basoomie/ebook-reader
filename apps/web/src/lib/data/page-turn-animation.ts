/**
 * @license BSD-3-Clause
 * Copyright (c) 2026, ッツ Reader Authors
 * All rights reserved.
 */

export type PageTurnAnimation = 'off' | 'curl';

/** The choices as Settings and the reader's Appearance panel show them. */
export const PAGE_TURN_OPTIONS: { id: PageTurnAnimation; text: string }[] = [
  { id: 'off', text: 'Off' },
  { id: 'curl', text: 'Page curl' }
];

/** How long the page curl may take (ms). */
export const PAGE_CURL_DURATION = { min: 150, max: 1500, default: 450 };

export function clampPageCurlDuration(value: unknown) {
  if (typeof value !== 'number' || !Number.isFinite(value)) return PAGE_CURL_DURATION.default;
  return Math.max(PAGE_CURL_DURATION.min, Math.min(PAGE_CURL_DURATION.max, value));
}

/** Why the page curl can't play on this device, in the words Settings shows; '' when it can. */
export function pageCurlBlock(device: {
  supported: boolean;
  eink: boolean;
  reducedMotion: boolean;
}) {
  if (!device.supported) {
    return 'This browser can’t show it, so pages turn at once. An up-to-date Chrome, Edge, Brave or Safari can.';
  }
  if (device.eink) return 'E-ink mode is on, so pages turn at once.';
  if (device.reducedMotion) {
    return 'This device is set to remove animations, so pages turn at once.';
  }
  return '';
}
