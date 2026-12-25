/**
 * @license BSD-3-Clause
 * Copyright (c) 2026, ッツ Reader Authors
 * All rights reserved.
 */

import { errorFrom, send } from '$lib/library/api';

/** The server's /api/v1/discord-status and /now-reading routes. */

export type DiscordTitleMode = 'always' | 'unblurred' | 'never';

export interface DiscordStatusSettings {
  enabled: boolean;
  applicationId: string;
  title: DiscordTitleMode;
  showCover: boolean;
  showSpeed: boolean;
  speedAfterMinutes: number;
  hideAfterPauseMinutes: number;
  updateSeconds: number;
  expireSeconds: number;
}

export interface DiscordStatusView {
  settings: DiscordStatusSettings;
  helper: {
    /** The PC worker is in touch (and new enough for this). */
    online: boolean;
    everSeen: boolean;
    state: 'idle' | 'shown' | 'discord_closed' | 'bad_id' | 'refused' | null;
  };
}

export interface NowReading {
  visit: string;
  ended?: boolean;
  bookId?: string | null;
  seconds?: number;
  chars?: number;
  pages?: number | null;
  wordRatio?: number | null;
  paused?: boolean;
  hidden?: boolean;
}

/** A Check asks the PC, which asks Discord: the server gives it 25 s. */
const CHECK_SECONDS = 40;

export class DiscordStatusApi {
  constructor(
    readonly serverUrl: string,
    private readonly token: string,
    readonly timeoutSeconds = 0,
    private readonly fetchImpl: typeof fetch = (...args) => fetch(...args)
  ) {}

  private async request<T>(
    method: 'GET' | 'POST' | 'PUT',
    path: string,
    body?: unknown,
    { timeoutSeconds = this.timeoutSeconds, keepalive = false } = {}
  ): Promise<T> {
    const headers: Record<string, string> = { Authorization: `Bearer ${this.token}` };
    if (body !== undefined) headers['Content-Type'] = 'application/json';
    const response = await send(
      this.fetchImpl,
      `${this.serverUrl}/api/v1${path}`,
      {
        method,
        headers,
        body: body === undefined ? undefined : JSON.stringify(body),
        ...(keepalive ? { keepalive } : {})
      },
      { timeoutSeconds }
    );
    if (!response.ok) throw await errorFrom(response);
    return response.json() as Promise<T>;
  }

  get(): Promise<DiscordStatusView> {
    return this.request('GET', '/discord-status');
  }

  update(patch: Partial<DiscordStatusSettings>): Promise<DiscordStatusView> {
    return this.request('PUT', '/discord-status', patch);
  }

  /** Tries the application ID with Discord on the PC; shows nothing there. */
  check(): Promise<{ ok: boolean; message: string }> {
    return this.request('POST', '/discord-status/check', {}, { timeoutSeconds: CHECK_SECONDS });
  }

  /** `keepalive`: the page is closing, so the request must outlive it. */
  nowReading(report: NowReading): Promise<{ on: boolean; updateSeconds: number }> {
    return this.request('POST', '/now-reading', report, { keepalive: report.ended === true });
  }
}
