/**
 * @license BSD-3-Clause
 * Copyright (c) 2026, ッツ Reader Authors
 * All rights reserved.
 */

import { errorFrom, send } from '$lib/library/api';

/**
 * Settings › Setup (2026-12-12): the server's GET /readiness (what each feature still needs,
 * how every server setting starts, the stored keys) and each stored key's read-only Check.
 */

export interface SetupMissing {
  id: string;
  text: string;
  href?: string;
  /** A command run on the server (a setting the server has no page for yet). */
  command?: string;
}

export interface SetupFeature {
  id: string;
  name: string;
  what: string;
  href: string;
  ready: boolean;
  /** Switched on, or set up enough that it runs: only then can it be "not ready". */
  inUse: boolean;
  needed: SetupMissing[];
  optional: SetupMissing[];
}

export interface SetupSetting {
  key: string;
  label: string;
  role: 'needed' | 'optional' | 'works';
  startsAs: string;
  why: string;
  href: string | null;
  features: string[];
}

export interface SetupKey {
  name: string;
  label: string;
  href: string;
  check: string;
  features: string[];
}

export interface SetupKeyStatus {
  name: string;
  /** null: the part of the server that keeps it is off on this server. */
  set: boolean | null;
  unreadable: boolean;
  updatedAt: number | null;
  check: { passed: boolean; message: string; checkedAt: number } | null;
}

export interface SetupIssued {
  scope: string;
  label: string;
  command: string;
  seenBy: string;
}

export interface Readiness {
  features: SetupFeature[];
  notReady: number;
  settings: SetupSetting[];
  keys: SetupKey[];
  keyStatus: SetupKeyStatus[];
  issued: SetupIssued[];
}

/** Each stored key's read-only Check route (it sends, saves and changes nothing). */
export const KEY_CHECK_ROUTES: Record<string, string> = {
  anthropicApiKey: '/ai/models/check',
  openaiApiKey: '/ai/models/check',
  discordWebhookUrl: '/notifications/secrets/discordWebhookUrl/check',
  gmailAppPassword: '/notifications/secrets/gmailAppPassword/check',
  calibrePassword: '/cleanup/secrets/calibrePassword/check',
  absApiKey: '/cleanup/secrets/absApiKey/check',
  hardcoverToken: '/hardcover/token/check'
};

export class SetupApi {
  constructor(
    readonly serverUrl: string,
    private readonly token: string,
    readonly timeoutSeconds = 0,
    private readonly fetchImpl: typeof fetch = (...args) => fetch(...args)
  ) {}

  private async request(method: 'GET' | 'POST', path: string, timeoutSeconds: number) {
    const response = await send(
      this.fetchImpl,
      `${this.serverUrl}/api/v1${path}`,
      { method, headers: { Authorization: `Bearer ${this.token}` } },
      { timeoutSeconds }
    );
    if (!response.ok) throw await errorFrom(response);
    return response.json() as Promise<unknown>;
  }

  get(): Promise<Readiness> {
    return this.request('GET', '/readiness', this.timeoutSeconds) as Promise<Readiness>;
  }

  /** Runs one key's Check (no time limit of ours: each Check has the server's own), then reads Setup again. */
  async check(name: string): Promise<Readiness> {
    const route = KEY_CHECK_ROUTES[name];
    if (!route) throw new Error(`No Check for ${name}`);
    await this.request('POST', route, 0);
    return this.get();
  }
}

/** The state of one key in words. */
export function keyStateText(s: SetupKeyStatus | undefined, now = Date.now()): string {
  if (!s || s.set === null) return 'Not available on this server';
  if (s.unreadable) return 'Saved, but the server can’t read it: paste it again';
  if (!s.set) return 'Not saved';
  if (!s.check) return 'Saved, not checked yet';
  const when = agoText(now - s.check.checkedAt);
  return s.check.passed
    ? `Works (checked ${when})`
    : `Refused (checked ${when}): ${s.check.message}`;
}

function agoText(ms: number): string {
  const min = Math.round(ms / 60_000);
  if (min < 1) return 'just now';
  if (min < 60) return `${min} min ago`;
  const h = Math.round(min / 60);
  if (h < 48) return `${h} h ago`;
  return `${Math.round(h / 24)} days ago`;
}
