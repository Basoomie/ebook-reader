import express, { Router } from 'express';
import { DEFAULT_AI_SETTINGS } from '../ai/settings';
import { getAuth } from '../api/auth';
import { DEFAULT_BOOKMETER_SETTINGS } from '../bookmeter/settings';
import { DEFAULT_SETTINGS as DEFAULT_CLEANUP_SETTINGS } from '../cleanup/settings';
import { DEFAULT_DISCORD_STATUS_SETTINGS } from '../discord-status/settings';
import { DEFAULT_HARDCOVER_SETTINGS } from '../hardcover/settings';
import { DEFAULT_NATIVELY_SETTINGS } from '../natively/settings';
import { defaultSettings as defaultNotificationSettings } from '../notifications/settings';
import { DEFAULT_OCR_SETTINGS } from '../ocr/ocr-settings';
import { DEFAULT_RATING_SETTINGS } from '../ratings/settings';
import { DEFAULT_REVIEW_SETTINGS } from '../reviews/settings';
import { DEFAULT_SUMMARY_SETTINGS } from '../summaries/settings';
import { readiness, type ReadinessDeps } from './features';
import {
  ALL_SETTINGS,
  CREDENTIALS,
  ISSUED_TOKENS,
  type SettingEntry,
  type StoreId,
} from './registry';

/** Each store's defaults: what a fresh install starts with (the registry's "starts as"). */
export function storeDefaults(): Record<StoreId, unknown> {
  return {
    cleanup: DEFAULT_CLEANUP_SETTINGS,
    ai: DEFAULT_AI_SETTINGS,
    hardcover: DEFAULT_HARDCOVER_SETTINGS,
    natively: DEFAULT_NATIVELY_SETTINGS,
    ratings: DEFAULT_RATING_SETTINGS,
    reviews: DEFAULT_REVIEW_SETTINGS,
    bookmeter: DEFAULT_BOOKMETER_SETTINGS,
    ocr: DEFAULT_OCR_SETTINGS,
    summaries: DEFAULT_SUMMARY_SETTINGS,
    notifications: defaultNotificationSettings(),
    discordStatus: DEFAULT_DISCORD_STATUS_SETTINGS,
  };
}

/** The value at `<store>.<path>` in the defaults (undefined: no such setting). */
export function defaultAt(defaults: Record<string, unknown>, key: string): unknown {
  let v: unknown = defaults;
  for (const part of key.split('.')) {
    if (v === null || typeof v !== 'object' || !(part in (v as object))) return undefined;
    v = (v as Record<string, unknown>)[part];
  }
  return v;
}

/** A default value in plain words, for entries that start with a working value. */
export function plainValue(v: unknown): string {
  if (v === true) return 'On';
  if (v === false) return 'Off';
  if (v === null || v === undefined || v === '') return 'Not set';
  if (typeof v === 'number' || typeof v === 'string') return String(v);
  if (Array.isArray(v)) {
    if (v.length === 0) return 'None';
    return v.every((x) => typeof x === 'string' || typeof x === 'number')
      ? v.join(', ')
      : `${v.length} set`;
  }
  return Object.keys(v as object).length ? 'The values shown on its page' : 'None';
}

/** A stored key as Setup shows it: whether it is saved, and its last read-only Check. */
export interface KeyStatus {
  name: string;
  /** null: the part of the server that keeps it is off here. */
  set: boolean | null;
  unreadable: boolean;
  updatedAt: number | null;
  /** The Check of the key as saved now (null: never checked since it was saved). */
  check: { passed: boolean; message: string; checkedAt: number } | null;
}

interface SecretInfoLike {
  set: boolean;
  updatedAt: number | null;
  unreadable?: boolean;
}

function status(
  name: string,
  info: SecretInfoLike | undefined,
  check: { passed: boolean; message: string; checkedAt: number } | null,
): KeyStatus {
  if (!info) return { name, set: null, unreadable: false, updatedAt: null, check: null };
  return {
    name,
    set: info.set,
    unreadable: info.unreadable === true,
    updatedAt: info.updatedAt,
    check: info.set ? check : null,
  };
}

/** Each stored key's state and last Check, read from the part of the server that keeps it. */
export function keyStatuses(deps: Omit<ReadinessDeps, 'userId' | 'now'>): KeyStatus[] {
  const out: KeyStatus[] = [];
  const aiKeys = deps.ai?.secrets.info();
  const aiChecks = deps.ai?.modelChecks() ?? {};
  for (const [name, provider] of [
    ['anthropicApiKey', 'anthropic'],
    ['openaiApiKey', 'openai'],
  ] as const) {
    const info = aiKeys?.[name];
    const c = aiChecks[provider];
    // The model list read with this key is its Check (Settings › AI › Check models).
    const fresh =
      c && info?.updatedAt !== null && info?.updatedAt !== undefined
        ? c.checkedAt >= info.updatedAt
        : false;
    out.push(
      status(
        name,
        info,
        c && fresh
          ? {
              passed: !c.error,
              message: c.error ?? `${c.models?.length ?? 0} models offered to this key.`,
              checkedAt: c.checkedAt,
            }
          : null,
      ),
    );
  }
  const n = deps.notifications?.view();
  for (const name of ['discordWebhookUrl', 'gmailAppPassword'] as const)
    out.push(status(name, n?.secrets[name], n?.checks[name] ?? null));
  const cleanup = deps.cleanup.service;
  const cs = cleanup?.secrets.info();
  const cc = cleanup?.secretChecks();
  for (const name of ['calibrePassword', 'absApiKey'] as const)
    out.push(status(name, cs?.[name], cc?.[name] ?? null));
  const h = deps.hardcover?.status();
  out.push(status('hardcoverToken', h?.token, h?.tokenCheck ?? null));
  return out;
}

export interface SetupSetting {
  key: string;
  label: string;
  role: SettingEntry['role'];
  startsAs: string;
  why: string;
  href: string | null;
  features: string[];
}

/** Settings › Setup: every feature's readiness, how settings start, and the stored keys. */
export function createReadinessRouter(deps: Omit<ReadinessDeps, 'userId' | 'now'>): Router {
  const router = express.Router();
  router.get('/readiness', (_req, res) => {
    const { user } = getAuth(res);
    const features = readiness({ ...deps, userId: user.id });
    const defaults = storeDefaults() as Record<string, unknown>;
    const settings: SetupSetting[] = ALL_SETTINGS.filter((e) => e.role !== 'internal').map((e) => ({
      key: e.key,
      label: e.label,
      role: e.role,
      startsAs: e.startsAs ?? plainValue(defaultAt(defaults, e.key)),
      why: e.why,
      href: e.href ?? null,
      features: e.features ?? [],
    }));
    res.json({
      features,
      notReady: features.filter((f) => !f.ready).length,
      settings,
      keys: CREDENTIALS,
      keyStatus: keyStatuses(deps),
      issued: ISSUED_TOKENS,
    });
  });
  return router;
}
