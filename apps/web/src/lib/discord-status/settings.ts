/**
 * @license BSD-3-Clause
 * Copyright (c) 2026, ッツ Reader Authors
 * All rights reserved.
 */

import { writableBooleanLocalStorageSubject } from '$lib/data/internal/writable-boolean-local-storage-subject';

/**
 * Whether the Discord status is on (docs/design/discord-status.md). The settings themselves are
 * the server's; this copy lets a reader with it off ask nothing at all. Every sync's answer
 * refreshes it (`noteDiscordStatus`), and Settings › Notifications › Discord status writes it once
 * the server has accepted the switch.
 */
export const discordStatusOn$ = writableBooleanLocalStorageSubject()('discordStatusOn', false);

/** What a sync's answer says of it; nothing from a server older than the feature. */
export function noteDiscordStatus(on: unknown): void {
  if (typeof on === 'boolean' && on !== discordStatusOn$.getValue()) discordStatusOn$.next(on);
}
