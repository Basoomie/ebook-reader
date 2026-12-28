import type Database from 'better-sqlite3';
import type { AiCore } from '../ai/core';
import { providerOf } from '../ai/providers';
import type { Provider } from '../ai/types';
import type { CatalogOptions } from '../api/catalog-routes';
import { audienceKnown } from '../audience/store';
import { MEASURED_MODELS, type LookupMode } from '../audience-lookup/service';
import type { AudioOptions } from '../audio/routes';
import { readBookmeterSettings } from '../bookmeter/settings';
import type { CleanupOptions } from '../cleanup/routes';
import { getSettings } from '../cleanup/settings';
import { BOOKLIVE_VERSION, versionAtLeast } from '../cleanup/stage4/queue';
import { discordHelperEverSeen, readDiscordStatusSettings } from '../discord-status/settings';
import type { HardcoverSync } from '../hardcover/service';
import type { NotificationService } from '../notifications/service';
import { readRatingSettings } from '../ratings/settings';
import type { BookReviews } from '../reviews/service';
import type { SummaryService } from '../summaries/service';
import { modelsInUse } from '../summaries/settings';
import { globalBoolean } from '../sync/global-setting';

/*
 * Settings › Setup (the user, 2026-12-11: "A feature that isn't set up must refuse to run and
 * say exactly what's missing, with links to the settings. Never run half set up."). One answer
 * per feature that needs something set before it works:
 *
 *   needed    the feature can't do its work (it refuses, or waits) until these are done
 *   optional  it works without them; they are off by choice and say what they add
 *
 * A feature you haven't switched on is never "not ready": its switch is an optional item. A new
 * feature that needs a setting, key, folder or helper adds itself here, and its settings go in
 * registry.ts; tests/readiness.test.ts fails until they do.
 */

export interface Missing {
  /** Stable id (tests and the page use it). */
  id: string;
  /** What to do, in plain words. */
  text: string;
  /** Where to do it in the app. */
  href?: string;
  /** For what only the server's command line can do today: the command, run in ttsu-storage. */
  command?: string;
}

export interface FeatureReadiness {
  id: FeatureId;
  /** The feature's name as the user knows it. */
  name: string;
  /** What it does, in one line. */
  what: string;
  /** Where the feature itself lives. */
  href: string;
  /** False when something it needs is missing. */
  ready: boolean;
  /** Switched on, or on by default (a feature not in use never counts as not ready). */
  inUse: boolean;
  needed: Missing[];
  optional: Missing[];
}

export const FEATURE_IDS = [
  'libraries',
  'ai',
  'summaries',
  'reviews',
  'ratings',
  'audience',
  'fetch',
  'bookmeter',
  'hardcover',
  'notifications',
  'discord-status',
  'audiobooks',
  'pc',
  'voices',
  'cleanup',
  'audiobook-cleanup',
  'pictures',
] as const;
export type FeatureId = (typeof FEATURE_IDS)[number];

export interface ReadinessDeps {
  db: Database.Database;
  userId: string;
  catalog: CatalogOptions;
  audio: AudioOptions;
  cleanup: CleanupOptions;
  notifications: NotificationService | null;
  ai: AiCore | null;
  hardcover: HardcoverSync | null;
  /** Summaries and reviews keep their settings in their own databases: read through them. */
  summaries?: SummaryService | null;
  reviews?: BookReviews | null;
  now?: number;
}

const AI_KEYS = '/settings?tab=ai#s-ai-keys';
const AI_LIMIT = '/settings?tab=ai#setting-ai-limit';
const AI_CHECK = '/settings?tab=ai#setting-ai-check';
const CLEANUP_SET = (part: string) => `/cleanup?tab=settings#cleanup-set-${part}`;
const PROVIDER_NAME = { anthropic: 'Anthropic', openai: 'OpenAI' } as const;
const KEY_NAME = { anthropic: 'anthropicApiKey', openai: 'openaiApiKey' } as const;

function feature(f: Omit<FeatureReadiness, 'ready'> & { ready?: boolean }): FeatureReadiness {
  return { ...f, ready: f.ready ?? (!f.inUse || f.needed.length === 0) };
}

// ------------------------------------------------------------------------------------- pieces

interface LibraryRow {
  id: string;
  name: string;
  language: string | null;
  enabled: number;
  available: number;
  audio_dir: string | null;
}

function libraryRows(db: Database.Database): LibraryRow[] {
  return db
    .prepare('SELECT id, name, language, enabled, available, audio_dir FROM libraries ORDER BY id')
    .all() as LibraryRow[];
}

/** What the AI needs before `models` can be asked: a monthly limit and a working key each. */
function aiMissing(ai: AiCore | null, models: string[]): Missing[] {
  return aiProvidersMissing(ai, [...new Set(models.map(providerOf))]);
}

function aiProvidersMissing(ai: AiCore | null, providers: Provider[]): Missing[] {
  if (!ai) return [{ id: 'ai-off', text: 'The AI settings are unavailable on this server.' }];
  const out: Missing[] = [];
  if (ai.settings().spendLimitUsd === null)
    out.push({ id: 'ai-limit', text: 'Set a monthly AI spending limit.', href: AI_LIMIT });
  const keys = ai.secrets.info();
  const checks = ai.modelChecks();
  for (const p of providers) {
    const key = keys[KEY_NAME[p]];
    if (!key.set || key.unreadable) {
      out.push({
        id: `ai-key-${p}`,
        text: `${key.unreadable ? 'Paste the' : 'Add an'} ${PROVIDER_NAME[p]} API key${
          key.unreadable ? ' again (the saved one can’t be read)' : ''
        }.`,
        href: `/settings?tab=ai#setting-ai-key-${p}`,
      });
      continue;
    }
    const c = checks[p];
    if (!c || c.checkedAt === null || (key.updatedAt !== null && c.checkedAt < key.updatedAt)) {
      out.push({
        id: `ai-check-${p}`,
        text: `Check the ${PROVIDER_NAME[p]} key (Check models).`,
        href: AI_CHECK,
      });
    } else if (c.error) {
      out.push({
        id: `ai-check-${p}`,
        text: `The ${PROVIDER_NAME[p]} key didn’t pass its check: ${c.error.slice(0, 160)}`,
        href: AI_KEYS,
      });
    }
  }
  return out;
}

/** The fetch container (behind the VPN): online, or why not. */
function fetchMissing(cleanup: CleanupOptions): Missing[] {
  const s = cleanup.service;
  if (!s)
    return [
      {
        id: 'fetch-off',
        text: `The online lookups are off: the library cleanup isn’t running on this server (${cleanup.error ?? 'not configured'}).`,
      },
    ];
  const f = s.fetcher();
  if (f.online) return [];
  return [
    {
      id: 'fetch-offline',
      text: f.lastSeenAt
        ? 'The fetch container (ttsu-cleanup-fetch, behind the VPN) hasn’t been in touch lately: start it, or look at its log.'
        : 'Start the fetch container (ttsu-cleanup-fetch, behind the VPN) with its token.',
      href: '/settings?tab=diagnostics#s-diag-helper',
      command: f.lastSeenAt ? undefined : 'node dist/cli.js token fetch "fetch"',
    },
  ];
}

// ------------------------------------------------------------------------------------ features

function libraries(d: ReadinessDeps): FeatureReadiness {
  const needed: Missing[] = [];
  if (!d.catalog.indexer.enabled) {
    needed.push({
      id: 'calibre-dir',
      text: `Books from Calibre are off: ${d.catalog.indexer.error ?? 'the Calibre folder isn’t set'} (CALIBRE_DIR in the server’s container settings).`,
    });
  } else {
    const rows = libraryRows(d.db);
    if (!rows.some((r) => r.enabled === 1)) {
      needed.push({
        id: 'library-enable',
        text: rows.length
          ? 'Switch on a library and give it its language (only the server’s command line can today).'
          : 'No Calibre library was found in the Calibre folder.',
        command: rows.length
          ? 'node dist/cli.js library set <id> --language ja --enable'
          : undefined,
      });
    }
  }
  return feature({
    id: 'libraries',
    name: 'Books from Calibre',
    what: 'The Library, search and every book page read your Calibre libraries.',
    href: '/library',
    inUse: true,
    needed,
    optional: [],
  });
}

function ai(d: ReadinessDeps): FeatureReadiness {
  const keys = d.ai?.secrets.info();
  const providers = (['anthropic', 'openai'] as const).filter((p) => keys?.[KEY_NAME[p]].set);
  const needed = aiProvidersMissing(d.ai, providers);
  if (d.ai && providers.length === 0)
    needed.push({ id: 'ai-key', text: 'Add an AI provider’s API key.', href: AI_KEYS });
  return feature({
    id: 'ai',
    name: 'AI models',
    what: 'Summaries, What readers say, translations and the cleanup’s checks ask them.',
    href: '/settings?tab=ai',
    inUse: true,
    needed,
    optional: [],
  });
}

function summaries(d: ReadinessDeps): FeatureReadiness {
  const models = d.summaries ? modelsInUse(d.summaries.settings()) : [];
  const auto = globalBoolean(d.db, d.userId, 'summaryAutoOnFirstCompletion', true);
  return feature({
    id: 'summaries',
    name: 'Book summaries',
    what: auto
      ? 'A summary is made when you first complete a book (and when you ask for one).'
      : 'A summary is made when you ask for one.',
    href: '/settings?tab=library#s-library-summaries',
    inUse: !!d.summaries,
    needed: d.summaries ? aiMissing(d.ai, models) : [],
    optional: auto
      ? []
      : [
          {
            id: 'summary-auto',
            text: 'Make a summary when a book is first completed is off.',
            href: '/settings?tab=library#setting-summary-auto',
          },
        ],
  });
}

function reviews(d: ReadinessDeps): FeatureReadiness {
  if (!d.reviews)
    return feature({
      id: 'reviews',
      name: 'Reviews and What readers say',
      what: 'The best reviews from 読書メーター, Amazon and Natively, and an AI card of what they say.',
      href: '/settings?tab=library#s-library-reviews',
      inUse: false,
      needed: [],
      optional: [{ id: 'reviews-off', text: 'Reviews are off on this server.' }],
    });
  const s = d.reviews.settings();
  const needed = [
    ...fetchMissing(d.cleanup).map((m) => ({
      ...m,
      text: `読書メーター’s reviews: ${m.text}`,
    })),
    ...(s.readersSay ? aiMissing(d.ai, [s.readersSayModel]) : []),
  ];
  return feature({
    id: 'reviews',
    name: 'Reviews and What readers say',
    what: 'The best reviews from 読書メーター, Amazon and Natively, and an AI card of what they say.',
    href: '/settings?tab=library#s-library-reviews',
    inUse: true,
    needed,
    optional: [
      ...(readRatingSettings(d.db).refreshEnglish
        ? []
        : [
            {
              id: 'reviews-goodreads-off',
              text: 'Goodreads isn’t asked for English books’ reviews: only the ones already saved show, until “Also fetch Goodreads and Amazon US” is on.',
              href: '/settings?tab=library#setting-store-ratings',
            },
          ]),
      ...(s.readAheadEnglish
        ? []
        : [
            {
              id: 'reviews-ahead-english',
              text: 'English books’ reviews are read only when you open a book.',
              href: '/settings?tab=library#setting-reviews-server',
            },
          ]),
    ],
  });
}

function ratings(d: ReadinessDeps): FeatureReadiness {
  const s = readRatingSettings(d.db);
  const on = s.refresh || s.refreshEnglish;
  const optional: Missing[] = [];
  if (!s.refresh)
    optional.push({
      id: 'ratings-refresh',
      text: 'Store ratings aren’t kept up to date: books show the ratings the cleanup read.',
      href: '/settings?tab=library#setting-store-ratings',
    });
  if (!s.refreshEnglish)
    optional.push({
      id: 'ratings-refresh-english',
      text: 'English books’ ratings aren’t kept up to date.',
      href: '/settings?tab=library#setting-store-ratings',
    });
  return feature({
    id: 'ratings',
    name: 'Store ratings',
    what: 'Other readers’ ratings from the stores, kept up to date through the fetch container.',
    href: '/settings?tab=library#setting-store-ratings',
    inUse: on,
    needed: on ? fetchMissing(d.cleanup) : [],
    optional,
  });
}

/** Whom each book is for: read from the store pages the library cleanup saved. */
function audience(d: ReadinessDeps): FeatureReadiness {
  const books = d.db.prepare('SELECT 1 FROM book_audience WHERE auto IS NOT NULL LIMIT 1').get();
  const mode = d.cleanup.service ? getSettings(d.cleanup.service.db).arrivals.audienceLookup : null;
  const needed: Missing[] = [];
  if (books && !audienceKnown(d.db))
    needed.push({
      id: 'audience-pages',
      text: 'No store page has been read yet: whom the books are for comes from the library cleanup’s online lookups. Until then the Library shows no Audience filter.',
      href: '/cleanup',
    });
  return feature({
    id: 'audience',
    name: 'Audience',
    what: 'Whom each light novel and manga is for, to filter the Library by.',
    href: '/library',
    inUse: !!books,
    needed: [...needed, ...(mode && mode !== 'off' ? audienceLookupMissing(d) : [])],
    optional: audienceOptional(d, mode),
  });
}

/** What the lookup of new light novels' readers needs before it asks anything. */
export function audienceLookupMissing(d: Pick<ReadinessDeps, 'cleanup' | 'ai'>): Missing[] {
  const s = d.cleanup.service;
  const fetcher = fetchMissing(d.cleanup);
  if (!s || fetcher.length) return fetcher;
  const settings = getSettings(s.db);
  const out: Missing[] = [];
  const { version } = s.fetcher();
  if (!versionAtLeast(version, BOOKLIVE_VERSION))
    out.push({
      id: 'audience-fetcher-old',
      text: `Update the fetch container (ttsu-cleanup-fetch): version ${version ?? 'unknown'} can’t ask BookLive, ${BOOKLIVE_VERSION} can.`,
      href: '/settings?tab=diagnostics#s-diag-helper',
    });
  if (!settings.fetch.sites.booklive.enabled)
    out.push({
      id: 'audience-booklive-off',
      text: 'Switch BookLive on among the cleanup’s online sources.',
      href: CLEANUP_SET('fetch'),
    });
  const models = [settings.models['audience.primary'], settings.models['audience.secondary']];
  return [...out, ...aiMissing(d.ai, models)];
}

function audienceOptional(d: ReadinessDeps, mode: LookupMode | null): Missing[] {
  if (mode === null) return [];
  if (mode === 'off')
    return [
      {
        id: 'audience-lookup',
        text: 'New light novels with no store record of whom they are for stay “not known”: looking them up is off.',
        href: CLEANUP_SET('audience-lookup'),
      },
    ];
  const { models } = getSettings(d.cleanup.service!.db);
  const now = [models['audience.primary'], models['audience.secondary']].sort().join();
  return now === [...MEASURED_MODELS].sort().join()
    ? []
    : [
        {
          id: 'audience-models',
          text: `The lookup of new light novels’ readers was tested with ${MEASURED_MODELS.join(' and ')} only: how often other models are right was never measured.`,
          href: CLEANUP_SET('models'),
        },
      ];
}

function fetchFeature(d: ReadinessDeps): FeatureReadiness {
  return feature({
    id: 'fetch',
    name: 'Online lookups (fetch container)',
    what: 'Stores, 読書メーター and the cleanup’s sources are asked through the VPN container.',
    href: '/settings?tab=diagnostics#s-diag-helper',
    inUse: !!d.cleanup.service,
    needed: d.cleanup.service ? fetchMissing(d.cleanup) : [],
    optional: d.cleanup.service ? [] : fetchMissing(d.cleanup),
  });
}

function bookmeter(d: ReadinessDeps): FeatureReadiness {
  const s = readBookmeterSettings(d.db);
  const on = s.enabled && s.accounts.length > 0;
  return feature({
    id: 'bookmeter',
    name: '読書メーター sync',
    what: 'Your public 読書メーター shelves in the reader (read only).',
    href: '/settings?tab=library#setting-bookmeter-sync',
    inUse: on,
    needed: on ? fetchMissing(d.cleanup) : [],
    optional: s.accounts.length
      ? []
      : [
          {
            id: 'bookmeter-account',
            text: 'Add your 読書メーター account to see your shelves here.',
            href: '/settings?tab=library#setting-bookmeter-sync',
          },
        ],
  });
}

function hardcover(d: ReadinessDeps): FeatureReadiness {
  const href = '/settings?tab=library#setting-hardcover-sync';
  if (!d.hardcover)
    return feature({
      id: 'hardcover',
      name: 'Hardcover shelf sync',
      what: 'Your Hardcover shelves in the reader (read only).',
      href,
      inUse: false,
      needed: [],
      optional: [{ id: 'hardcover-off', text: 'Hardcover sync is unavailable on this server.' }],
    });
  const st = d.hardcover.status();
  const needed: Missing[] = [];
  if (!st.token.set || st.token.unreadable)
    needed.push({ id: 'hardcover-token', text: 'Paste your Hardcover token.', href });
  else if (st.refused || st.tokenCheck?.passed === false)
    needed.push({
      id: 'hardcover-token',
      text: `Hardcover refused the token: paste a new one. ${st.tokenCheck?.message ?? ''}`.trim(),
      href,
    });
  else if (!st.tokenCheck)
    needed.push({
      id: 'hardcover-check',
      text: 'Check the Hardcover token.',
      href: '/settings?tab=setup#keys',
    });
  // No library chosen means every English one (the sync's own rule), so only having none is missing.
  if (st.libraries.length === 0)
    needed.push({
      id: 'hardcover-libraries',
      text: 'Set up an English library: Hardcover’s shelves are matched only with English books.',
      command: 'node dist/cli.js library set <id> --language en --enable',
    });
  return feature({
    id: 'hardcover',
    name: 'Hardcover shelf sync',
    what: 'Your Hardcover shelves in the reader (read only).',
    href,
    inUse: st.settings.enabled,
    needed: st.settings.enabled ? needed : [],
    optional: st.settings.enabled
      ? []
      : [{ id: 'hardcover-enabled', text: 'Hardcover shelf sync is off.', href }],
  });
}

function notifications(d: ReadinessDeps): FeatureReadiness {
  const href = '/settings?tab=notifications#s-notify-channels';
  if (!d.notifications)
    return feature({
      id: 'notifications',
      name: 'Notifications',
      what: 'Alerts and the daily digest on Discord or by email.',
      href,
      inUse: false,
      needed: [],
      optional: [{ id: 'notify-off', text: 'Notifications are unavailable on this server.' }],
    });
  const v = d.notifications.view();
  const needed: Missing[] = [];
  const optional: Missing[] = [];
  const keyState = (
    name: 'discordWebhookUrl' | 'gmailAppPassword',
    label: string,
    rowId: string,
  ) => {
    const info = v.secrets[name];
    const check = v.checks[name];
    const at = `/settings?tab=notifications#setting-${rowId}`;
    if (info.unreadable)
      needed.push({
        id: `notify-${name}`,
        text: `Paste the ${label} again (it can’t be read).`,
        href: at,
      });
    else if (!check)
      needed.push({
        id: `notify-check-${name}`,
        text: `Check the ${label}.`,
        href: '/settings?tab=setup#keys',
      });
    else if (!check.passed)
      needed.push({
        id: `notify-check-${name}`,
        text: `The ${label} didn’t pass its check: ${check.message}`,
        href: at,
      });
  };
  if (v.secrets.discordWebhookUrl.set)
    keyState('discordWebhookUrl', 'Discord webhook', 'notify-discord');
  if (v.secrets.gmailAppPassword.set) {
    keyState('gmailAppPassword', 'Gmail app password', 'notify-email');
    if (!v.settings.email.from || !v.settings.email.to)
      needed.push({
        id: 'notify-email-addresses',
        text: 'Fill in the Gmail address and the address to send to.',
        href: '/settings?tab=notifications#setting-notify-email',
      });
  }
  const inUse = v.secrets.discordWebhookUrl.set || v.secrets.gmailAppPassword.set;
  if (!inUse)
    optional.push({
      id: 'notify-channel',
      text: 'No channel is set up: alerts show only in Settings › Diagnostics.',
      href,
    });
  if (!v.settings.sections.stats)
    optional.push({
      id: 'notify-stats',
      text: 'The stats messages are off.',
      href: '/settings?tab=notifications#s-notify-general',
    });
  return feature({
    id: 'notifications',
    name: 'Notifications',
    what: 'Alerts and the daily digest on Discord or by email.',
    href,
    inUse,
    needed,
    optional,
  });
}

function discordStatus(d: ReadinessDeps): FeatureReadiness {
  const s = readDiscordStatusSettings(d.db);
  const missing: Missing[] = [];
  if (!s.applicationId)
    missing.push({
      id: 'discord-status-id',
      text: 'Paste your Discord application ID.',
      href: '/settings?tab=notifications#setting-discord-status-id',
    });
  if (!discordHelperEverSeen(d.db))
    missing.push({
      id: 'discord-status-pc',
      text: 'Update and start the PC worker: it hands the status to Discord on the PC.',
      href: '/settings?tab=notifications#s-discord-status',
    });
  return feature({
    id: 'discord-status',
    name: 'Discord status',
    what: 'Shows the book you are reading as your Discord status, from any device.',
    href: '/settings?tab=notifications#s-discord-status',
    inUse: s.enabled,
    needed: s.enabled ? missing : [],
    optional: s.enabled
      ? []
      : [
          ...missing,
          {
            id: 'discord-status-on',
            text: 'The Discord status is off.',
            href: '/settings?tab=notifications#setting-discord-status-on',
          },
        ],
  });
}

function audiobooks(d: ReadinessDeps): FeatureReadiness {
  const href = '/settings?tab=audiobooks';
  const needed: Missing[] = [];
  const optional: Missing[] = [];
  if (!d.audio.service) {
    optional.push({
      id: 'audio-dir',
      text: 'Audiobooks from the server are off: the audiobooks folder isn’t mounted (AUDIOBOOKS_DIR in the server’s container settings). Audio on this device still works.',
    });
  } else if (!libraryRows(d.db).some((r) => r.enabled === 1 && r.audio_dir)) {
    needed.push({
      id: 'audio-library-dir',
      text: 'Give a library its audiobook folder (only the server’s command line can today).',
      command: 'node dist/cli.js library set <id> --audio-dir <folder> --subtitle-dir <folder>',
    });
  }
  return feature({
    id: 'audiobooks',
    name: 'Audiobooks from the server',
    what: 'Whispersync plays audiobooks linked from the NAS on any device.',
    href,
    inUse: !!d.audio.service,
    needed,
    optional,
  });
}

function pc(d: ReadinessDeps): FeatureReadiness {
  const href = '/settings?tab=audiobooks#s-audio-pc';
  const jobs = d.audio.jobs;
  if (!jobs)
    return feature({
      id: 'pc',
      name: 'The PC (subtitles, audiobooks, page text)',
      what: 'The PC makes subtitles and audiobooks and reads the text of picture books.',
      // The PC's own section shows only once there is an audiobooks folder: link the folder's.
      href: '/settings?tab=audiobooks#s-audio-folder',
      inUse: false,
      needed: [],
      optional: [
        { id: 'pc-off', text: 'Work on the PC is off on this server (no audiobooks folder).' },
      ],
    });
  const st = jobs.status(d.userId);
  const tokens = (
    d.db
      .prepare(`SELECT COUNT(*) AS n FROM api_tokens WHERE scope = 'worker' AND revoked_at IS NULL`)
      .get() as { n: number }
  ).n;
  const needed: Missing[] = [];
  const optional: Missing[] = [];
  if (tokens === 0)
    optional.push({
      id: 'pc-token',
      text: 'No PC worker token yet: the PC can’t take work until you make one.',
      command: 'node dist/cli.js token worker "PC"',
    });
  if (st.jobs.length > 0 && !st.online)
    needed.push({
      id: 'pc-offline',
      text: `${st.jobs.length} job${st.jobs.length === 1 ? '' : 's'} wait for the PC, which isn’t in touch: start the PC worker.`,
      href,
    });
  if (st.problem) needed.push({ id: 'pc-problem', text: `The PC reports: ${st.problem}`, href });
  return feature({
    id: 'pc',
    name: 'The PC (subtitles, audiobooks, page text)',
    what: 'The PC makes subtitles and audiobooks and reads the text of picture books.',
    href,
    inUse: tokens > 0 || st.jobs.length > 0,
    needed,
    optional,
  });
}

/**
 * The PC's voices (Read aloud, audiobooks made on the PC, Anki's sentence audio), a default voice
 * per language. A language counts once it has a voice or a default voice; others are optional.
 */
function voices(d: ReadinessDeps): FeatureReadiness {
  const { voices: presets, voiceChoices, jobs } = d.audio;
  const needed: Missing[] = [];
  const optional: Missing[] = [];
  const voicesHref = '/settings?tab=audiobooks#s-audio-voices';
  const defaultHref = '/settings?tab=audiobooks#s-audio-default-voices';
  let inUse = false;
  if (!presets || !voiceChoices || !jobs) {
    optional.push({
      id: 'voices-off',
      text: 'Text-to-speech is off on this server (no audiobooks folder).',
    });
  } else {
    const all = presets.list(d.userId);
    for (const l of voiceChoices.globals(d.userId)) {
      const own = all.filter((v) => v.language === l.language);
      if (own.length === 0 && !l.choice) {
        optional.push({
          id: `voices-none-${l.language}`,
          text: `No ${l.name} voice yet: add a recording to have ${l.name} books read aloud.`,
          href: voicesHref,
        });
        continue;
      }
      inUse = true;
      if (!l.choice)
        optional.push({
          id: `voices-default-${l.language}`,
          text: `No default voice for ${l.name}: until you choose one, only books with a voice of their own are read.`,
          href: defaultHref,
        });
      else if (l.choice.problem)
        needed.push({
          id: `voices-choice-${l.language}`,
          text: `The default voice for ${l.name} can’t be used (${l.choice.problem}): choose again.`,
          href: defaultHref,
        });
      // Japanese's program is part of the PC's own state (`pc`).
      const waits = l.language === 'ja' ? null : jobs.voiceWait('audiocpp', l.language);
      if (waits)
        needed.push({
          id: `voices-program-${l.language}`,
          text: `${waits}.`,
          href: '/settings?tab=audiobooks#s-audio-pc',
        });
      for (const v of own.filter((x) => x.wordsError && !x.words))
        needed.push({
          id: `voices-words-${v.id}`,
          text: `The PC couldn’t write down what is said in “${v.name}”: type the words.`,
          href: voicesHref,
        });
    }
  }
  return feature({
    id: 'voices',
    name: 'Text-to-speech',
    what: 'The PC reads books aloud: Read aloud, whole audiobooks, and sentence audio for Anki.',
    href: defaultHref,
    inUse,
    needed,
    optional,
  });
}

function cleanupFeature(d: ReadinessDeps): FeatureReadiness {
  const svc = d.cleanup.service;
  if (!svc)
    return feature({
      id: 'cleanup',
      name: 'Library cleanup',
      what: 'Fixes the Calibre libraries’ metadata, duplicates and files, through Calibre itself.',
      href: '/cleanup',
      inUse: false,
      needed: [],
      optional: [
        {
          id: 'cleanup-off',
          text: `The library cleanup isn’t running on this server: ${d.cleanup.error ?? 'not configured'}.`,
        },
      ],
    });
  const s = getSettings(svc.db);
  const secrets = svc.secrets.info();
  const checks = svc.secretChecks();
  const needed: Missing[] = [];
  if (!s.contentServerUrl)
    needed.push({
      id: 'cleanup-server',
      text: 'Fill in the Calibre content server address.',
      href: CLEANUP_SET('content-server'),
    });
  if (!s.calibreUsername)
    needed.push({
      id: 'cleanup-user',
      text: 'Fill in the Calibre user name.',
      href: CLEANUP_SET('content-server'),
    });
  if (!secrets.calibrePassword.set)
    needed.push({
      id: 'cleanup-password',
      text: 'Save the Calibre password.',
      href: CLEANUP_SET('content-server'),
    });
  else if (!checks.calibrePassword)
    needed.push({
      id: 'cleanup-check',
      text: 'Check the Calibre password.',
      href: '/settings?tab=setup#keys',
    });
  else if (!checks.calibrePassword.passed)
    needed.push({
      id: 'cleanup-check',
      text: `The Calibre password didn’t pass its check: ${checks.calibrePassword.message}`,
      href: CLEANUP_SET('content-server'),
    });
  if (!s.libraries?.length)
    needed.push({
      id: 'cleanup-libraries',
      text: 'Choose the libraries the cleanup works on.',
      href: CLEANUP_SET('library'),
    });
  const sidecar = svc.sidecar();
  if (!sidecar.online)
    needed.push({
      id: 'cleanup-sidecar',
      text: sidecar.lastSeenAt
        ? 'The apply helper (ttsu-cleanup-apply) isn’t in touch: nothing can be written to Calibre until it is.'
        : 'Start the apply helper (ttsu-cleanup-apply) with its token: it is the only writer to Calibre.',
      href: '/settings?tab=diagnostics#s-diag-helper',
      command: sidecar.lastSeenAt ? undefined : 'node dist/cli.js token cleanup "apply helper"',
    });
  else if (sidecar.problem)
    needed.push({
      id: 'cleanup-sidecar',
      text: `The apply helper reports: ${sidecar.problem}`,
      href: '/settings?tab=diagnostics#s-diag-helper',
    });
  const on = (
    svc.db.prepare(`SELECT COUNT(*) AS n FROM stages WHERE mode != 'off'`).get() as { n: number }
  ).n;
  return feature({
    id: 'cleanup',
    name: 'Library cleanup',
    what: 'Fixes the Calibre libraries’ metadata, duplicates and files, through Calibre itself.',
    href: '/cleanup',
    inUse: on > 0,
    needed,
    optional:
      on > 0
        ? []
        : [
            {
              id: 'cleanup-stages',
              text: 'Every cleanup stage is Off: each starts on its card on the cleanup page.',
              href: '/cleanup',
            },
          ],
  });
}

function audiobookCleanup(d: ReadinessDeps): FeatureReadiness {
  const svc = d.cleanup.service;
  const audio = d.cleanup.audio;
  const base = {
    id: 'audiobook-cleanup' as const,
    name: 'Audiobook cleanup',
    what: 'Builds a clean audiobook library for Audiobookshelf from the downloads, with hard links.',
    href: '/cleanup?tab=audiobooks',
  };
  if (!svc || !audio)
    return feature({
      ...base,
      inUse: false,
      needed: [],
      optional: [
        {
          id: 'audio-cleanup-off',
          text: 'The audiobook cleanup isn’t running on this server (its folders aren’t mounted).',
        },
      ],
    });
  const s = getSettings(svc.db);
  const secrets = svc.secrets.info();
  const checks = svc.secretChecks();
  const needed: Missing[] = [];
  if (!s.audiobooks.absUrl)
    needed.push({
      id: 'abs-url',
      text: 'Fill in the Audiobookshelf address.',
      href: CLEANUP_SET('audiobooks'),
    });
  if (!secrets.absApiKey.set)
    needed.push({
      id: 'abs-key',
      text: 'Save an Audiobookshelf API key (an admin’s).',
      href: CLEANUP_SET('audiobooks'),
    });
  else if (!checks.absApiKey)
    needed.push({
      id: 'abs-check',
      text: 'Check the Audiobookshelf API key.',
      href: '/settings?tab=setup#keys',
    });
  else if (!checks.absApiKey.passed)
    needed.push({
      id: 'abs-check',
      text: `The Audiobookshelf key didn’t pass its check: ${checks.absApiKey.message}`,
      href: CLEANUP_SET('audiobooks'),
    });
  const on = (
    svc.db.prepare(`SELECT COUNT(*) AS n FROM audio_stages WHERE mode != 'off'`).get() as {
      n: number;
    }
  ).n;
  return feature({
    ...base,
    inUse: on > 0,
    needed,
    optional:
      on > 0
        ? []
        : [
            {
              id: 'audio-cleanup-stages',
              text: 'Every audiobook stage is Off.',
              href: '/cleanup?tab=audiobooks',
            },
          ],
  });
}

/**
 * Picture books opening in the picture reader by themselves (picture reader stop 3; the user's
 * option C, 2026-12-24). The switch is a synced setting. "Automatic" goes by the cleanup's
 * labels, so it works without the server's pages pass; the pass only adds the new picture books
 * the cleanup has not labelled, and says so when it is off.
 */
function pictures(d: ReadinessDeps): FeatureReadiness {
  const on = globalBoolean(d.db, d.userId, 'pictureBooksAutomatic', false);
  const passOn = d.catalog.pages?.backgroundOn === true;
  return feature({
    id: 'pictures',
    name: 'Picture books in the picture reader',
    what: 'A book left on "Automatic" opens in the picture reader when the cleanup labelled it as manga, or the server found that its pages are pictures.',
    href: '/settings?tab=reader#s-reader-pictures',
    inUse: on,
    needed: [],
    optional: on
      ? passOn
        ? []
        : [
            {
              id: 'pictures-pass',
              text:
                'The server is not looking at new books’ pages (PAGES_BACKGROUND=false in its ' +
                'container settings). A new picture book the cleanup has not labelled stays in ' +
                'the text reader until you set it yourself.',
            },
          ]
      : [
          {
            id: 'pictures-automatic',
            text: 'Open picture books in the picture reader is off.',
            href: '/settings?tab=reader#setting-picture-automatic',
          },
        ],
  });
}

/** Every feature's readiness, in the order Setup shows them. */
export function readiness(d: ReadinessDeps): FeatureReadiness[] {
  const all: Record<FeatureId, (d: ReadinessDeps) => FeatureReadiness> = {
    libraries,
    ai,
    summaries,
    reviews,
    ratings,
    audience,
    fetch: fetchFeature,
    bookmeter,
    hardcover,
    notifications,
    'discord-status': discordStatus,
    audiobooks,
    pc,
    voices,
    cleanup: cleanupFeature,
    'audiobook-cleanup': audiobookCleanup,
    pictures,
  };
  return FEATURE_IDS.map((id) => {
    try {
      return all[id](d);
    } catch (err) {
      // One feature that can't be read never hides the others.
      return feature({
        id,
        name: id,
        what: '',
        href: '/settings?tab=setup',
        inUse: true,
        needed: [{ id: `${id}-error`, text: `Its state can’t be read: ${(err as Error).message}` }],
        optional: [],
      });
    }
  });
}
