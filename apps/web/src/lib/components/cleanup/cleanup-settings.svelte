<script lang="ts">
  /**
   * @license BSD-3-Clause
   * Copyright (c) 2026, ッツ Reader Authors
   * All rights reserved.
   */

  /**
   * The Settings tab of /cleanup (WP20a): nine groups, one shown at a time, chosen from a list
   * (beside the settings on a computer, above them on a phone), and a search over all of them.
   * The look follows the approved prototype (docs/design/prototype, 2026-12-27): each setting is
   * its words on the left and its control on the right, a fixed choice is a segmented control
   * (settings/seg.svelte), and a bar "Unsaved changes · Discard · Save" floats at the bottom
   * only while something differs from what is saved.
   * The groups, their order and the words are in settings/settings-text.ts; a group's less
   * used settings are folded under "Fine-tuning". Settings with no control here (the fetch
   * leases, the audiobook switch's batch sizes, models of steps not listed) keep their saved
   * values: save() sends them back unchanged or leaves them out, and the server keeps what a
   * save leaves out. Everything is kept on the server: the Calibre
   * content server with its user and password, the library to clean (the content server's
   * id for it is found automatically from the server's own list; asked only when it can't
   * be told), your own tags, the pace and checks shared by every stage, covers, and which AI
   * model does what (the keys, prices, batch modes and the monthly limit are Settings > AI,
   * shared by every AI feature). One Save saves all of it. The passwords are write-only: the
   * page never gets them back, only whether one is saved (and the last 4 characters of an
   * API key).
   *
   * The app compiles with `immutable: true`, so values the template shows are always
   * replaced, never changed in place.
   */
  import { createEventDispatcher, onDestroy, onMount, setContext, tick } from 'svelte';
  import { writable } from 'svelte/store';
  import { revealHash } from '$lib/setup/reveal-hash';
  import type {
    CleanupApi,
    CleanupSettings,
    CleanupStatus,
    SecretInfo,
    SecretName
  } from '$lib/cleanup/cleanup-api';
  import { confirmDestructive } from '$lib/confirm/confirm';
  import { formatWhen } from '$lib/notes/notes-format';
  import { SITE_NAMES } from '$lib/cleanup/stage4-text';
  import { DUP_FIELDS } from '$lib/cleanup/audio-dup-text';
  import { ONLINE_FIELDS, SITE_LABELS, foldersFromText } from '$lib/cleanup/audio-online-text';
  import type { AiStatus } from '$lib/cleanup/cleanup-api';
  import SettingGroup from './settings/setting-group.svelte';
  import Row from './settings/setting-row.svelte';
  import FineTuning from './settings/fine-tuning.svelte';
  import Seg from './settings/seg.svelte';
  import CleanupTagLooks from './cleanup-tag-looks.svelte';
  import {
    ENGLISH_SITES,
    GROUPS,
    MORE_SITE_NAMES,
    help,
    isAudioSite,
    stepLabel,
    type GroupKey
  } from './settings/settings-text';

  /** A site's name on the page. */
  const siteName = (site: string) =>
    SITE_NAMES[site] ?? SITE_LABELS[site] ?? MORE_SITE_NAMES[site] ?? site;

  export let api: CleanupApi;
  export let libraries: CleanupStatus['libraries'] = [];
  /** The content server's libraries and the one in use (from the status). */
  export let calibre: CleanupStatus['calibre'] | null = null;

  const dispatch = createEventDispatcher<{ saved: void; dirty: boolean }>();

  /** The cleanup's AI choices with this month's spending (WP21d); null on an older server. */
  let ai: AiStatus | null = null;

  async function loadAi() {
    try {
      ai = await api.aiStatus();
    } catch {
      ai = null;
    }
  }

  /** The steps that ask models today (from the server), with the model tasks each uses. */
  $: aiSteps = (ai?.steps ?? []).map((step) => ({
    ...step,
    models: step.models.map((m) => ({ ...m, model: settings?.models[m.task] ?? '' }))
  }));
  const providerName = (model: string) => (/^claude/i.test(model) ? 'Anthropic' : 'OpenAI');

  /** The models one can choose: those with a price (a model without one is never asked). */
  function modelChoices(current: string): string[] {
    const list = Object.keys(ai?.prices ?? {});
    return current && !list.includes(current) ? [current, ...list] : list;
  }

  function setTaskModel(task: string, model: string) {
    if (!settings) return;
    settings = { ...settings, models: { ...settings.models, [task]: model } };
  }

  /** A chosen model's price and whether its provider offers it. */
  function modelLine(status: AiStatus | null, model: string): string {
    const p = status?.prices?.[model];
    const price = p
      ? `List price $${p.inputPerMTok} in / $${p.outputPerMTok} out per million tokens`
      : 'No price: never asked';
    const where = providerName(model);
    const t = status?.tasks.find((x) => x.model === model);
    const offered =
      !t || t.checked === null
        ? `${where}: not checked yet`
        : t.checked
          ? `offered by ${where} ✓`
          : `NOT offered by ${where}: check the model id`;
    const mode =
      t?.mode === 'direct'
        ? 'one call each'
        : t?.mode === 'flex'
          ? 'flex calls (batch price)'
          : 'batches';
    return `${price} · ${offered} · ${mode}`;
  }

  /** This month's AI spending, for every AI feature together. */
  function monthLine(status: AiStatus | null): string {
    if (!status) return '';
    const { spentUsd, limitUsd } = status.spend;
    if (limitUsd === null)
      return 'No monthly AI spending limit set yet: nothing is sent to a model.';
    return `This month: $${spentUsd.toFixed(2)} of the $${limitUsd.toFixed(2)} monthly limit (every AI feature together).`;
  }

  let settings: CleanupSettings | null = null;
  let secrets: Record<SecretName, SecretInfo> | null = null;
  let loadError = '';
  let saveError = '';
  /** Why Audiobookshelf's key was not saved (the server asks Audiobookshelf first). */
  let absKeyError = '';
  let saved = false;
  let saving = false;
  let secretValues: Record<SecretName, string> = {
    calibrePassword: '',
    absApiKey: ''
  };
  let customTagsText = '';
  let takeOffText = '';
  /** The library manga move to ('' = none). */
  let mangaTarget = '';
  /** Audiobook stage 4: folders with no store record, one per line. */
  let noRecordText = '';
  /** The titles' own bar ('' = the bar for every field). */
  let titleBar: number | '' = '';
  /** The content server library chosen by hand ('' = found automatically). */
  let serverLibrary = '';
  /**
   * English books part A: the Calibre libraries the cleanup works on, in order (the first is the
   * default). Kept apart from settings (the app compiles Svelte immutable).
   */
  let libraryList: string[] = [];

  /** Every reader library: the cleanup's own in their order, then the others. */
  $: libraryRows = [
    ...libraryList
      .map((id) => libraries.find((l) => l.id === id))
      .filter((l): l is CleanupStatus['libraries'][number] => !!l),
    ...libraries.filter((l) => !libraryList.includes(l.id))
  ];

  /** Why a library can't be added to the list (it must be on in the reader, with its language). */
  function cannotAdd(l: CleanupStatus['libraries'][number], list: string[]): string | null {
    if (list.includes(l.id)) return null;
    if (!l.enabled || !l.language) return 'Switch it on in the reader, with its language, first';
    if (!l.available) return 'Its folder is not there';
    return null;
  }

  function languageName(tag: string | null): string {
    if (!tag) return 'no language';
    try {
      return new Intl.DisplayNames(['en'], { type: 'language' }).of(tag) ?? tag;
    } catch {
      return tag;
    }
  }

  function setInList(id: string, on: boolean) {
    libraryList = on
      ? libraryList.includes(id)
        ? libraryList
        : [...libraryList, id]
      : libraryList.filter((x) => x !== id);
  }

  function moveInList(id: string, by: -1 | 1) {
    const at = libraryList.indexOf(id);
    const to = at + by;
    if (at < 0 || to < 0 || to >= libraryList.length) return;
    const next = [...libraryList];
    [next[at], next[to]] = [next[to], next[at]];
    libraryList = next;
  }
  /** Stage 3's limits for extra text inside the chapters, in % ('' = not set yet). */
  let spreadKeepBoth: number | '' = '';
  let spreadIgnore: number | '' = '';

  const percentOf = (v: number | null | undefined): number | '' =>
    typeof v === 'number' ? Math.round(v * 10000) / 100 : '';
  const shareOf = (v: number | '' | null): number | null =>
    v === '' || v === null || v === undefined ? null : Number(v) / 100;

  $: needsServerLibrary =
    !!calibre && calibre.libraries.length > 1 && (calibre.id === null || !calibre.auto);

  onMount(load);
  onDestroy(() => clearTimeout(savedTimer));

  /** Shows what the server has saved: every box and choice starts from it. */
  function show(answer: { settings: CleanupSettings; secrets: Record<SecretName, SecretInfo> }) {
    settings = answer.settings;
    secrets = answer.secrets;
    customTagsText = settings.customTags.join('\n');
    takeOffText = (settings.takeOffTags ?? []).join('\n');
    mangaTarget = settings.move?.targetLibraryId ?? '';
    noRecordText = (settings.audiobooks?.noStoreRecordFolders ?? []).join('\n');
    titleBar = settings.gate.fieldPercent.title ?? '';
    serverLibrary = settings.calibreLibraryId;
    libraryList =
      settings.libraries ?? (settings.targetLibraryId ? [settings.targetLibraryId] : []);
    spreadKeepBoth = percentOf(settings.duplicates?.spreadKeepBoth);
    spreadIgnore = percentOf(settings.duplicates?.spreadIgnore);
    markSaved();
  }

  async function load() {
    try {
      show(await api.settings());
      void loadAi();
      loadError = '';
      // A link from Settings › Setup names the part to show (#cleanup-set-<part>).
      await tick();
      await showHash();
    } catch (err) {
      loadError = (err as Error).message;
    }
  }

  /* ---- "Unsaved changes": shown only while something differs from what is saved ---- */

  const NO_SECRETS: Record<SecretName, string> = { calibrePassword: '', absApiKey: '' };
  /** Everything Save sends, as text: the saved state and the state on screen are compared. */
  function stateText(typed: Record<SecretName, string>): string {
    return JSON.stringify([
      settings,
      serverLibrary,
      libraryList,
      customTagsText,
      takeOffText,
      mangaTarget,
      noRecordText,
      titleBar,
      spreadKeepBoth,
      spreadIgnore,
      typed
    ]);
  }
  /** The state as saved on the server ('' = nothing loaded yet). */
  let savedState = '';
  let dirty = false;
  /**
   * The page asks before it leaves this tab with changes that are not saved. Told from here and
   * not from a reactive line: touch() also runs inside the reactive block below, and a value
   * changed there doesn't run an earlier reactive line again (a choice changed with a
   * segmented control or a list showed the save bar but never reached the page).
   */
  function setDirty(next: boolean) {
    if (next === dirty) return;
    dirty = next;
    dispatch('dirty', next);
  }
  function markSaved() {
    savedState = stateText(NO_SECRETS);
    setDirty(false);
  }
  /**
   * Looks again whether anything differs. Typing into a box changes the settings in place
   * (the app compiles `immutable`), so the form calls this on every input and change.
   */
  function touch() {
    if (!savedState) return;
    setDirty(stateText(secretValues) !== savedState);
    if (dirty) saved = false;
  }
  // The choices that replace a value (a segmented control, the libraries' list, a model).
  $: {
    void settings;
    void libraryList;
    void serverLibrary;
    void secretValues;
    touch();
  }

  /** "Saved." stays for a few seconds. */
  let savedTimer: ReturnType<typeof setTimeout> | undefined;
  function showSaved() {
    saved = true;
    clearTimeout(savedTimer);
    savedTimer = setTimeout(() => (saved = false), 4000);
  }

  /** Discard: back to what the server has saved. */
  async function discard() {
    saveError = '';
    absKeyError = '';
    try {
      const answer = await api.settings();
      secretValues = { ...NO_SECRETS };
      show(answer);
    } catch (err) {
      saveError = (err as Error).message;
    }
  }

  function setSecretValue(name: SecretName, value: string) {
    secretValues = { ...secretValues, [name]: value };
    if (name === 'absApiKey') absKeyError = '';
  }

  /** A fixed choice (a segmented control) of one part of the settings. */
  function setIn(
    part: 'audiobooks' | 'fetch' | 'ai' | 'arrivals',
    key: string,
    value: string | boolean
  ) {
    const now = settings?.[part];
    if (!settings || !now) return;
    settings = { ...settings, [part]: { ...now, [key]: value } } as CleanupSettings;
  }

  /** Whether a store or site is asked at all. */
  function setSiteOn(site: string, on: boolean) {
    if (!settings?.fetch) return;
    settings = {
      ...settings,
      fetch: {
        ...settings.fetch,
        sites: { ...settings.fetch.sites, [site]: { ...settings.fetch.sites[site], enabled: on } }
      }
    };
  }

  /** Whether a download folder's picture books become EPUBs. */
  function setPairConvert(index: number, on: boolean) {
    if (!settings?.arrivals) return;
    settings = {
      ...settings,
      arrivals: {
        ...settings.arrivals,
        pairs: settings.arrivals.pairs.map((x, j) => (j === index ? { ...x, convert: on } : x))
      }
    };
  }

  /** Takes a download folder off the list (on Save), after asking. */
  async function removePair(index: number) {
    const pair = settings?.arrivals?.pairs[index];
    if (!pair) return;
    const name = pair.source.trim();
    if (
      name &&
      !(await confirmDestructive({
        title: 'Remove this folder?',
        message: [
          `${name}: the daily run stops looking in this folder. Books it already added stay.`
        ],
        confirmLabel: 'Remove this folder',
        danger: false
      }))
    )
      return;
    if (!settings?.arrivals) return;
    settings = {
      ...settings,
      arrivals: {
        ...settings.arrivals,
        pairs: settings.arrivals.pairs.filter((x) => x.id !== pair.id)
      }
    };
  }

  const OFF_PREVIEW_ON = [
    { value: 'off', label: 'Off' },
    { value: 'analyse', label: 'Preview' },
    { value: 'on', label: 'On' }
  ];
  const TAG_LOOKS = [
    { value: 'hand', label: 'By hand' },
    { value: 'auto', label: 'Automatically' }
  ];
  /** By itself = it pays by itself: asked before the choice changes (the user, 2026-12-29). */
  async function setTagLooks(value: string | boolean) {
    if (
      value === 'auto' &&
      !(await confirmDestructive({
        title: 'Check and pay without asking?',
        message: [
          'Every time you add a tag, your books are checked, the AI is paid and the tags are written, without asking you first.'
        ],
        confirmLabel: 'Switch to automatic',
        irreversible: false,
        danger: false
      }))
    )
      return;
    if (settings) settings = { ...settings, tagLooks: value === 'auto' ? 'auto' : 'hand' };
  }
  const AMAZON_PACE = [
    { value: 'trial', label: 'Measure both' },
    { value: 'shared', label: 'One queue for both' },
    { value: 'separate', label: 'Each its own' }
  ];
  const AI_SETUPS = ['E', 'F', 'J'].map((value) => ({ value, label: value }));

  /** The per-field bars: the shown title bar (empty = the shared bar), the others kept. */
  function fieldBars(): Record<string, number> {
    const { title: _title, ...rest } = settings?.gate.fieldPercent ?? {};
    return titleBar === '' || titleBar === null ? rest : { ...rest, title: Number(titleBar) };
  }

  /** Saves the settings and every password or key that was typed. */
  async function save() {
    if (!settings) return;
    saving = true;
    saveError = '';
    absKeyError = '';
    saved = false;
    try {
      const answer = await api.saveSettings({
        contentServerUrl: settings.contentServerUrl,
        calibreLibraryId: serverLibrary,
        calibreUsername: settings.calibreUsername,
        // English books part A: the list; the first is also kept as the library to clean (as an
        // older build reads it).
        libraries: libraryList,
        targetLibraryId: libraryList[0] ?? (settings.targetLibraryId || null),
        models: settings.models,
        pacing: {
          readMbPerSecond: Number(settings.pacing.readMbPerSecond),
          itemDelaySeconds: Number(settings.pacing.itemDelaySeconds),
          batchSize: Number(settings.pacing.batchSize),
          maxBatchPercent: Number(settings.pacing.maxBatchPercent),
          lookupChunk: Number(settings.pacing.lookupChunk),
          checkFilesAtOnce: Number(settings.pacing.checkFilesAtOnce),
          pauseAtLagMs: Number(settings.pacing.pauseAtLagMs)
        },
        customTags: customTagsText
          .split(/\r?\n/)
          .map((t) => t.trim())
          .filter(Boolean),
        ...(settings.takeOffTags
          ? {
              takeOffTags: takeOffText
                .split(/\r?\n/)
                .map((t) => t.trim())
                .filter(Boolean)
            }
          : {}),
        ...(settings.move
          ? { move: { ...settings.move, targetLibraryId: mangaTarget || null } }
          : {}),
        ...(settings.tagLooks ? { tagLooks: settings.tagLooks } : {}),
        gate: {
          defaultPercent: Number(settings.gate.defaultPercent),
          fieldPercent: fieldBars(),
          marginPoints: Number(settings.gate.marginPoints),
          minBooks: Number(settings.gate.minBooks),
          labeledBooksFile: settings.gate.labeledBooksFile,
          duplicatePairsFile: settings.gate.duplicatePairsFile ?? '',
          ...(settings.gate.audiobookPairsFile !== undefined
            ? { audiobookPairsFile: settings.gate.audiobookPairsFile }
            : {}),
          ...(settings.gate.audiobookMetaPercent !== undefined
            ? { audiobookMetaPercent: Number(settings.gate.audiobookMetaPercent) }
            : {})
        },
        reviewAlarmPercent: Number(settings.reviewAlarmPercent),
        libraryChangedPausePercent: Number(settings.libraryChangedPausePercent),
        failedPausePercent: Number(settings.failedPausePercent),
        covers: {
          maxMb: Number(settings.covers.maxMb),
          maxSide: Number(settings.covers.maxSide),
          sameDistance: Number(settings.covers.sameDistance),
          largerPercent: Number(settings.covers.largerPercent),
          blankEntropy: Number(settings.covers.blankEntropy)
        },
        ...(settings.duplicates
          ? {
              duplicates: {
                bothWays: Number(settings.duplicates.bothWays),
                ...(settings.duplicates.bothWaysWords === undefined
                  ? {}
                  : { bothWaysWords: Number(settings.duplicates.bothWaysWords) }),
                superset: Number(settings.duplicates.superset),
                reviewFloor: Number(settings.duplicates.reviewFloor),
                spreadKeepBoth: shareOf(spreadKeepBoth),
                spreadIgnore: shareOf(spreadIgnore),
                imageOnlyMaxChars: Number(settings.duplicates.imageOnlyMaxChars),
                ...(settings.duplicates.imageOnlyMaxWords === undefined
                  ? {}
                  : { imageOnlyMaxWords: Number(settings.duplicates.imageOnlyMaxWords) }),
                imageMatchDistance: Number(settings.duplicates.imageMatchDistance),
                commonWindowBooks: Number(settings.duplicates.commonWindowBooks),
                textTimeoutSeconds: Number(settings.duplicates.textTimeoutSeconds),
                textWorkers: Number(settings.duplicates.textWorkers)
              }
            }
          : {}),
        ...(settings.audiobooks
          ? {
              audiobooks: {
                absUrl: settings.audiobooks.absUrl,
                readMbPerSecond: Number(settings.audiobooks.readMbPerSecond),
                healthWorkers: Number(settings.audiobooks.healthWorkers),
                decodeSeconds: Number(settings.audiobooks.decodeSeconds),
                toolTimeoutSeconds: Number(settings.audiobooks.toolTimeoutSeconds),
                copyHintMinMinutes: Number(settings.audiobooks.copyHintMinMinutes),
                copyHintPercent: Number(settings.audiobooks.copyHintPercent),
                absTimeoutSeconds: Number(settings.audiobooks.absTimeoutSeconds),
                // Stage 3 (WP21b): only when the server knows them.
                ...(settings.audiobooks.dupSameScore !== undefined
                  ? Object.fromEntries(
                      DUP_FIELDS.map((d) => [d.key, Number(settings?.audiobooks?.[d.key])])
                    )
                  : {}),
                // Stage 4 (WP21c): only when the server knows them.
                ...(settings.audiobooks.onlineRuntimeMinutes !== undefined
                  ? {
                      ...Object.fromEntries(
                        ONLINE_FIELDS.map((d) => [d.key, Number(settings?.audiobooks?.[d.key])])
                      ),
                      noStoreRecordFolders: foldersFromText(noRecordText)
                    }
                  : {}),
                // Stage 5 (WP21d): only when the server knows it.
                ...(settings.audiobooks.multiNarratorMin !== undefined
                  ? { multiNarratorMin: Number(settings.audiobooks.multiNarratorMin) }
                  : {}),
                // Stage 7 (WP21f-1): only when the server knows them.
                ...(settings.audiobooks.arrivalsSettleMinutes !== undefined
                  ? {
                      arrivalsSettleMinutes: Number(settings.audiobooks.arrivalsSettleMinutes),
                      arrivalsAbsWaitMinutes: Number(settings.audiobooks.arrivalsAbsWaitMinutes),
                      librarySeenSlackSeconds: Number(
                        settings.audiobooks.librarySeenSlackSeconds ?? 600
                      ),
                      arrivalsAbsNudge: settings.audiobooks.arrivalsAbsNudge === true,
                      libraryChanges: settings.audiobooks.libraryChanges ?? 'analyse',
                      libraryChangesEn: settings.audiobooks.libraryChangesEn ?? 'analyse',
                      extractLeaseSeconds: Number(settings.audiobooks.extractLeaseSeconds)
                    }
                  : {})
              }
            }
          : {}),
        ...(settings.fetch
          ? {
              fetch: {
                ...settings.fetch,
                sites: Object.fromEntries(
                  Object.entries(settings.fetch.sites).map(([k, v]) => [
                    k,
                    {
                      enabled: v.enabled,
                      intervalSeconds: Number(v.intervalSeconds),
                      inFlight: Number(v.inFlight ?? 1)
                    }
                  ])
                ),
                challengeBackoffSeconds: Number(settings.fetch.challengeBackoffSeconds),
                challengeBackoffMaxSeconds: Number(settings.fetch.challengeBackoffMaxSeconds),
                challengePauseAfter: Number(settings.fetch.challengePauseAfter),
                slowDownPercent: Number(settings.fetch.slowDownPercent),
                slowDownWindow: Number(settings.fetch.slowDownWindow),
                retrySeconds: Number(settings.fetch.retrySeconds),
                maxAttempts: Number(settings.fetch.maxAttempts),
                leaseSeconds: Number(settings.fetch.leaseSeconds),
                requestTimeoutSeconds: Number(settings.fetch.requestTimeoutSeconds),
                maxPageMb: Number(settings.fetch.maxPageMb),
                ndlNamesPerQuery: Number(settings.fetch.ndlNamesPerQuery),
                ndlOutageMinutes: Number(settings.fetch.ndlOutageMinutes),
                nativelyRereadDays: Number(settings.fetch.nativelyRereadDays),
                smallCoverPx: Number(settings.fetch.smallCoverPx),
                bookmeterAuthorPages: Number(settings.fetch.bookmeterAuthorPages ?? 8),
                bookmeterReaskDays: Number(settings.fetch.bookmeterReaskDays ?? 60),
                bookmeterReaskHold: settings.fetch.bookmeterReaskHold ?? true,
                bookmeterReaskAnswersMinutes: Number(
                  settings.fetch.bookmeterReaskAnswersMinutes ?? 10
                ),
                offlineSeconds: Number(settings.fetch.offlineSeconds)
              }
            }
          : {}),
        ...(settings.ai ? { ai: { ...settings.ai } } : {}),
        // WP20g: only when the server knows them.
        ...(settings.arrivals
          ? {
              arrivals: {
                pairs: settings.arrivals.pairs
                  .map((p) => ({
                    id: p.id,
                    source: p.source.trim(),
                    libraryId: p.libraryId,
                    ...(p.convert ? { convert: true } : {})
                  }))
                  .filter((p) => p.source !== ''),
                time: settings.arrivals.time,
                quietStart: settings.arrivals.quietStart,
                quietEnd: settings.arrivals.quietEnd,
                timeZone: settings.arrivals.timeZone ?? '',
                settleMinutes: Number(settings.arrivals.settleMinutes),
                handCheckMinutes: Number(settings.arrivals.handCheckMinutes),
                ...(settings.arrivals.catalogWaitMinutes !== undefined
                  ? { catalogWaitMinutes: Number(settings.arrivals.catalogWaitMinutes) }
                  : {}),
                ...(settings.arrivals.audienceLookup !== undefined
                  ? {
                      audienceLookup: settings.arrivals.audienceLookup,
                      audienceAgainDays: Number(settings.arrivals.audienceAgainDays)
                    }
                  : {}),
                addBatchSize: Number(settings.arrivals.addBatchSize),
                addLeaseSeconds: Number(settings.arrivals.addLeaseSeconds),
                // Only when the server knows it (the cleanup pages redesign, 2026-12-27).
                ...(settings.arrivals.openWorkingStage !== undefined
                  ? { openWorkingStage: settings.arrivals.openWorkingStage !== false }
                  : {})
              }
            }
          : {}),
        // Manga part C: only when the server knows them.
        ...(settings.convert
          ? {
              convert: {
                minPages: Number(settings.convert.minPages),
                cacheMaxGB: Number(settings.convert.cacheMaxGB)
              }
            }
          : {}),
        // Deleting on disk1 (disk1-paced-deletes.md): only when the server knows them.
        ...(settings.disk
          ? {
              disk: {
                pool: settings.disk.pool,
                deleteBatchGb: Number(settings.disk.deleteBatchGb),
                slowSyncSeconds: Number(settings.disk.slowSyncSeconds),
                commitGroups: Number(settings.disk.commitGroups),
                trashKeepDays: Number(settings.disk.trashKeepDays),
                trashListHours: Number(settings.disk.trashListHours),
                // Only when the server knows it (quarantine-trim.md).
                ...(settings.disk.quarantineKeepDays !== undefined
                  ? { quarantineKeepDays: Number(settings.disk.quarantineKeepDays) }
                  : {})
              }
            }
          : {}),
        // Converted EPUBs follow Calibre: only when the server knows them.
        ...(settings.epubFollow
          ? {
              epubFollow: {
                quietMinutes: Number(settings.epubFollow.quietMinutes),
                leaseMinutes: Number(settings.epubFollow.leaseMinutes)
              }
            }
          : {})
      });
      show(answer);
      void loadAi();
      for (const name of Object.keys(secretValues) as SecretName[]) {
        const value = secretValues[name];
        if (!value.trim()) continue;
        try {
          secrets = (await api.saveSecret(name, value)).secrets;
        } catch (err) {
          if (name === 'absApiKey') absKeyError = (err as Error).message;
          throw err;
        }
        secretValues = { ...secretValues, [name]: '' };
      }
      showSaved();
      dispatch('saved');
    } catch (err) {
      saveError = (err as Error).message;
    } finally {
      saving = false;
      touch();
    }
  }

  async function removeSecret(name: SecretName, label: string) {
    if (
      !(await confirmDestructive({
        title: 'Remove?',
        message: [
          `${label}: the saved value is removed. The cleanup can’t use it until you save a new one.`
        ],
        confirmLabel: 'Remove'
      }))
    )
      return;
    try {
      secrets = (await api.removeSecret(name)).secrets;
      dispatch('saved');
    } catch (err) {
      saveError = (err as Error).message;
    }
  }

  function secretState(info: SecretInfo | undefined): string {
    if (!info?.set) return 'Not saved yet';
    const when = info.updatedAt ? ` ${formatWhen(info.updatedAt)}` : '';
    return info.hint ? `Saved${when} · ends in ${info.hint}` : `Saved${when}`;
  }

  /* ---- The page: one group shown at a time, and a search over all of them ---- */

  const G = Object.fromEntries(GROUPS.map((g) => [g.key, g])) as Record<
    GroupKey,
    (typeof GROUPS)[number]
  >;
  /** The group shown. */
  let group: GroupKey = 'connections';
  let search = '';
  /** What is searched for, in lower case ('' = nothing: only the chosen group is shown). */
  const query = writable('');
  setContext('cleanup-settings-query', query);
  $: query.set(search.trim().toLowerCase());
  /** Whether a row drawn here (a site, a download folder) matches the search. */
  $: hit = (text: string) => !$query || text.toLowerCase().includes($query);

  let formEl: HTMLFormElement | undefined;
  let noHits = false;

  async function countHits(q: string) {
    await tick();
    noHits = !!q && !!formEl && !formEl.querySelector('.cs-row:not([hidden])');
  }
  $: void countHits($query);

  /** The audiobook settings the server knows (an older server sends fewer). */
  $: au = settings?.audiobooks;
  $: hasDup = au?.dupSameScore !== undefined;
  $: hasOnline = hasDup && au?.onlineRuntimeMinutes !== undefined;
  $: hasMeta = hasDup && au?.multiNarratorMin !== undefined;
  $: hasAudioArrivals = hasDup && au?.arrivalsSettleMinutes !== undefined;
  $: hasPairsFile = hasDup && settings?.gate.audiobookPairsFile !== undefined;

  /** A group with no setting on this server is left out of the list. */
  $: present = {
    connections: true,
    libraries: true,
    'daily-books': !!(settings?.arrivals || settings?.epubFollow),
    'daily-audio': hasAudioArrivals,
    sites: !!settings?.fetch || hasOnline,
    ai: !!settings?.ai,
    quality: true,
    speed: true,
    storage: !!settings?.disk
  } as Record<GroupKey, boolean>;

  const SPEED_DUP = new Set<string>(['dupFingerprintWorkers', 'dupDecodeWorkers']);
  /** "Same recording" settings that are lines (Quality checks) and those that are pace (Speed). */
  const dupQuality = DUP_FIELDS.filter((d) => !SPEED_DUP.has(d.key) && d.key !== 'fullBookMinutes');
  const dupSpeed = DUP_FIELDS.filter((d) => SPEED_DUP.has(d.key));
  const dupFullBook = DUP_FIELDS.filter((d) => d.key === 'fullBookMinutes');

  /** The sites in three tables: Japanese books, English books, audiobooks. */
  $: siteIds = Object.keys(settings?.fetch?.sites ?? {});
  $: siteTables = [
    {
      id: 'books',
      name: 'Stores and sites for Japanese books',
      // AniList last, as in the agreed order of the table.
      sites: [
        ...siteIds.filter((s) => !ENGLISH_SITES.has(s) && !isAudioSite(s) && s !== 'anilist'),
        ...siteIds.filter((s) => s === 'anilist')
      ]
    },
    {
      id: 'english',
      name: 'Stores and sites for English books',
      sites: siteIds.filter((s) => ENGLISH_SITES.has(s))
    },
    {
      id: 'audiobooks',
      name: 'Stores for audiobooks',
      sites: siteIds.filter((s) => isAudioSite(s))
    }
  ];

  const FOLDER_WORDS =
    'The folders it looks in Download folder Its books go into Turn picture books into EPUBs Daily run: books';

  /** Shows the group a control is in, and opens the folded part around it. */
  async function openFor(el: Element) {
    const key = el.closest<HTMLElement>('[data-group]')?.dataset.group as GroupKey | undefined;
    // The search first: ending it folds the parts it had opened.
    search = '';
    if (key) group = key;
    await tick();
    for (let d = el.closest('details'); d; d = d.parentElement?.closest('details') ?? null) {
      d.open = true;
    }
    await tick();
  }

  /**
   * Brings a place on this tab into view and marks it: its group is shown first (only one is on
   * screen), with the folded part around it opened.
   */
  async function reveal(id: string) {
    const el = id ? document.getElementById(id) : null;
    if (!el || !formEl?.contains(el)) return;
    await openFor(el);
    revealHash(document, `#${encodeURIComponent(id)}`);
  }

  /** A link names a place on this tab (#cleanup-set-<part>, from Settings › Setup). */
  async function showHash() {
    let id = '';
    try {
      id = decodeURIComponent(window.location.hash.replace(/^#/, ''));
    } catch {
      return;
    }
    await reveal(id);
  }

  function pickGroup(key: GroupKey) {
    group = key;
    search = '';
  }

  /**
   * Save, after the browser's own check of every value. Only one group is on screen, so a value
   * out of range in another group is shown first: the browser can't point at a hidden control.
   */
  async function trySave() {
    const bad = formEl?.querySelector<HTMLElement>(
      'input:invalid, select:invalid, textarea:invalid'
    );
    if (bad) {
      await openFor(bad);
      formEl?.reportValidity();
      return;
    }
    await save();
  }
</script>

<svelte:window on:hashchange={showHash} />

{#if loadError}
  <p class="c-notice" role="alert">{loadError}</p>
{:else if settings && secrets}
  <div class="cs">
    <nav class="cs-nav" aria-label="Settings groups">
      <input
        class="c-input"
        type="search"
        placeholder="Search settings"
        aria-label="Search settings"
        bind:value={search}
        data-testid="cleanup-settings-search"
      />
      {#each GROUPS.filter((g) => present[g.key]) as g (g.key)}
        <button
          type="button"
          class="cs-navbtn"
          aria-current={!$query && group === g.key}
          on:click={() => pickGroup(g.key)}
          data-testid="cleanup-settings-nav-{g.key}">{g.name}</button
        >
      {/each}
    </nav>

    <form
      class="cs-body"
      novalidate
      bind:this={formEl}
      on:submit|preventDefault={trySave}
      on:input={touch}
      on:change={touch}
      data-testid="cleanup-settings"
    >
      {#if saveError}
        <p class="c-notice" role="alert" data-testid="cleanup-save-error">{saveError}</p>
      {/if}
      <!-- ================= Connections ================= -->
      <SettingGroup {...G.connections} shown={!!$query || group === 'connections'}>
        <div class="cs-sub">
          <div class="cs-card">
            <div class="cs-part" id="cleanup-set-content-server">
              <Row label="Calibre: Address" help={help('contentServerUrl')}>
                <input
                  class="c-input"
                  type="url"
                  placeholder="http://192.168.1.5:8083"
                  bind:value={settings.contentServerUrl}
                  data-testid="cleanup-content-server"
                />
              </Row>
              <Row label="Calibre: User" help={help('calibreUsername')}>
                <input
                  class="c-input"
                  autocomplete="off"
                  bind:value={settings.calibreUsername}
                  data-testid="cleanup-username"
                />
              </Row>
              <Row label="Calibre: Password" help={help('secret:calibrePassword')} several>
                <input
                  class="c-input"
                  type="password"
                  autocomplete="new-password"
                  aria-label="Calibre: Password"
                  placeholder={secrets.calibrePassword.set
                    ? 'Saved; type a new one to change it'
                    : ''}
                  value={secretValues.calibrePassword}
                  on:input={(e) => setSecretValue('calibrePassword', e.currentTarget.value)}
                  data-testid="cleanup-secret-calibrePassword"
                />
                <small class="cs-state" data-testid="cleanup-secret-state-calibrePassword"
                  >{secretState(
                    secrets.calibrePassword
                  )}{#if secrets.calibrePassword.set}{' · '}<button
                      type="button"
                      class="cs-linkbtn"
                      on:click={() => removeSecret('calibrePassword', 'Calibre: Password')}
                      >Remove</button
                    >{/if}</small
                >
              </Row>
              <Row
                label="Calibre: the library’s name on the content server"
                help={help('calibreLibraryId')}
                several
                testid="cleanup-server-library"
              >
                {#if needsServerLibrary && calibre}
                  <select
                    class="c-input"
                    aria-label="Calibre: the library’s name on the content server"
                    bind:value={serverLibrary}
                    data-testid="cleanup-library-id"
                  >
                    <option value="">Choose…</option>
                    {#each calibre.libraries as id (id)}
                      <option value={id}>{id}</option>
                    {/each}
                  </select>
                {:else if calibre?.id}
                  <span class="cs-value">
                    {calibre.id}{calibre.auto ? ' (found automatically)' : ''}
                  </span>
                {:else}
                  <span class="cs-value text-c-muted">
                    Found automatically once the helper that writes to Calibre has reached the
                    content server.
                  </span>
                {/if}
              </Row>
            </div>
            {#if settings.audiobooks}
              <div
                class="cs-part"
                id="cleanup-set-audiobooks"
                data-testid="cleanup-audiobooks-settings"
              >
                <Row label="Audiobookshelf address" help={help('audiobooks.absUrl')}>
                  <input
                    class="c-input"
                    type="url"
                    placeholder="http://192.168.1.5:13378"
                    bind:value={settings.audiobooks.absUrl}
                    data-testid="cleanup-abs-url"
                  />
                </Row>
                <Row label="Audiobookshelf API key" help={help('secret:absApiKey')} several>
                  <input
                    class="c-input"
                    type="password"
                    autocomplete="off"
                    aria-label="Audiobookshelf API key"
                    placeholder={secrets.absApiKey?.set ? 'Saved; type a new one to change it' : ''}
                    value={secretValues.absApiKey}
                    on:input={(e) => setSecretValue('absApiKey', e.currentTarget.value)}
                    data-testid="cleanup-secret-absApiKey"
                  />
                  <small class="cs-state" data-testid="cleanup-secret-state-absApiKey"
                    >{secretState(secrets.absApiKey)}{#if secrets.absApiKey?.set}{' · '}<button
                        type="button"
                        class="cs-linkbtn"
                        on:click={() => removeSecret('absApiKey', 'Audiobookshelf API key')}
                        >Remove</button
                      >{/if}</small
                  >
                  {#if absKeyError}
                    <span class="font-bold" role="alert" data-testid="cleanup-abs-key-error"
                      >{absKeyError}</span
                    >
                  {/if}
                </Row>
              </div>
            {/if}
          </div>
          {#if settings.audiobooks}
            <FineTuning>
              <Row
                label="Audiobookshelf time limit (s)"
                help={help('audiobooks.absTimeoutSeconds')}
              >
                <input
                  class="c-input"
                  type="number"
                  min="1"
                  step="1"
                  bind:value={settings.audiobooks.absTimeoutSeconds}
                />
              </Row>
            </FineTuning>
          {/if}
        </div>
      </SettingGroup>

      <!-- ================= Libraries and your tags ================= -->
      <SettingGroup {...G.libraries} shown={!!$query || group === 'libraries'}>
        <div class="cs-sub">
          <div class="cs-card">
            <div class="cs-part" id="cleanup-set-library">
              <Row
                label="Libraries the cleanup works on (the first is the default)"
                help={help('libraries')}
                wide
                several
                testid="cleanup-libraries"
              >
                <ul class="flex flex-col gap-1">
                  {#each libraryRows as lib, i (lib.id)}
                    <li
                      class="flex flex-wrap items-center gap-2"
                      data-testid="cleanup-library-{lib.folder}"
                    >
                      <label
                        class="cs-lib flex min-w-0 flex-1 items-center gap-2"
                        title={cannotAdd(lib, libraryList) ?? ''}
                      >
                        <input
                          type="checkbox"
                          class="cs-check"
                          checked={libraryList.includes(lib.id)}
                          disabled={!!cannotAdd(lib, libraryList)}
                          on:change={(e) => setInList(lib.id, e.currentTarget.checked)}
                        />
                        <span class="min-w-0">
                          <span class="font-bold">{lib.name}</span>
                          <span class="text-c-muted"
                            >({lib.folder || 'root'}) · {languageName(lib.language)}</span
                          >
                          {#if libraryList.includes(lib.id) && i === 0}<span
                              class="c-chip c-chip-sm">default</span
                            >{/if}
                          {#if cannotAdd(lib, libraryList)}<span class="block text-xs text-c-muted"
                              >{cannotAdd(lib, libraryList)}</span
                            >
                          {:else if lib.rules.note && lib.rules.stages.length > 1}<span
                              class="block text-xs text-c-muted"
                              >Only part of the cleanup works here{lib.rules.arrivals
                                ? ' (new books are added)'
                                : ''}: there are no rules for the rest for {languageName(
                                lib.language
                              )} books yet</span
                            >
                          {:else if lib.rules.note}<span class="block text-xs text-c-muted"
                              >Only identical files are found here, with the safety checks: there
                              are no rules for {languageName(lib.language)} books yet</span
                            >{/if}
                        </span>
                      </label>
                      {#if libraryList.includes(lib.id)}
                        <button
                          type="button"
                          class="c-btn c-btn-ghost c-btn-icon"
                          aria-label="Move {lib.name} up"
                          disabled={i === 0}
                          on:click={() => moveInList(lib.id, -1)}>↑</button
                        >
                        <button
                          type="button"
                          class="c-btn c-btn-ghost c-btn-icon"
                          aria-label="Move {lib.name} down"
                          disabled={i === libraryList.length - 1}
                          on:click={() => moveInList(lib.id, 1)}>↓</button
                        >
                      {/if}
                    </li>
                  {/each}
                </ul>
              </Row>
              {#if settings.move}
                <Row label="Library manga move to" help={help('mangaTarget')}>
                  <select
                    class="c-input"
                    bind:value={mangaTarget}
                    data-testid="cleanup-manga-target"
                  >
                    <option value="">None</option>
                    {#each libraries.filter((l) => libraryList.includes(l.id)) as lib (lib.id)}
                      <option value={lib.id}>{lib.name}</option>
                    {/each}
                    {#if mangaTarget && !libraries.some((l) => l.id === mangaTarget && libraryList.includes(l.id))}
                      <option value={mangaTarget}>A library that is not in the list above</option>
                    {/if}
                  </select>
                </Row>
              {/if}
            </div>
            <div class="cs-part" id="cleanup-set-tags">
              <Row
                label="Your own Calibre tags (one per line, * at the end matches any ending)"
                help={help('customTags')}
              >
                <textarea
                  class="c-input cs-area"
                  rows="4"
                  bind:value={customTagsText}
                  data-testid="cleanup-tags"
                ></textarea>
              </Row>
              {#if settings.takeOffTags}
                <Row label="Tags to take off your books (one per line)" help={help('takeOffTags')}>
                  <textarea
                    class="c-input cs-area"
                    rows="4"
                    bind:value={takeOffText}
                    data-testid="cleanup-take-off-tags"
                  ></textarea>
                </Row>
              {/if}
              {#if settings.tagLooks}
                <Row
                  label="When I add a tag, check the books I already have"
                  help={help('tagLooks')}
                  several
                >
                  <Seg
                    label="When I add a tag, check the books I already have"
                    options={TAG_LOOKS}
                    value={settings.tagLooks}
                    testid="cleanup-tag-looks"
                    on:change={(e) => setTagLooks(e.detail)}
                  />
                </Row>
                <CleanupTagLooks {api} />
              {/if}
            </div>
          </div>
        </div>
      </SettingGroup>

      <!-- ================= Daily run: books ================= -->
      <SettingGroup {...G['daily-books']} shown={!!$query || group === 'daily-books'}>
        {#if settings.arrivals}
          <div id="cleanup-set-arrivals" data-testid="cleanup-arrivals-settings">
            <div class="cs-sub cs-keep" hidden={!hit(FOLDER_WORDS)}>
              <h4>The folders it looks in</h4>
              <p class="cs-hint">
                One row per download folder. A folder’s first run is always a Preview.
              </p>
              <div class="cs-card cs-table">
                {#if settings.arrivals.pairs.length}
                  <div
                    class="cs-folder cs-head"
                    class:cs-noconvert={!settings.convert}
                    aria-hidden="true"
                  >
                    <span>Download folder</span>
                    <span>Its books go into</span>
                    {#if settings.convert}<span>Turn picture books into EPUBs</span>{/if}
                    <span aria-hidden="true"></span>
                  </div>
                {/if}
                {#each settings.arrivals.pairs as pair, i (pair.id)}
                  <div
                    class="cs-row cs-folder"
                    class:cs-noconvert={!settings.convert}
                    hidden={!hit(FOLDER_WORDS)}
                    role="group"
                    aria-label="Download folder {i + 1}"
                    data-testid="cleanup-arrivals-pair"
                  >
                    <label class="cs-cell">
                      <span class="cs-cap">Download folder</span>
                      <input
                        class="c-input"
                        type="text"
                        placeholder="books/japanese"
                        bind:value={pair.source}
                        data-testid="cleanup-arrivals-source"
                      />
                    </label>
                    <label class="cs-cell">
                      <span class="cs-cap">Its books go into</span>
                      <select class="c-input" bind:value={pair.libraryId}>
                        {#each libraries.filter((l) => l.rules.arrivals || l.id === pair.libraryId) as lib (lib.id)}
                          <option value={lib.id}>{lib.name} ({lib.folder || 'root'})</option>
                        {/each}
                      </select>
                    </label>
                    {#if settings.convert}
                      <div class="cs-cell">
                        <span class="cs-cap">Turn picture books into EPUBs</span>
                        <Seg
                          value={pair.convert === true}
                          label="Turn picture books into EPUBs: {pair.source}"
                          testid="cleanup-arrivals-convert"
                          on:change={(e) => setPairConvert(i, e.detail === true)}
                        />
                      </div>
                    {/if}
                    <div class="cs-cell">
                      <button
                        type="button"
                        class="c-btn c-btn-ghost c-btn-sm cs-remove"
                        data-testid="cleanup-arrivals-remove-pair"
                        on:click={() => removePair(i)}>Remove</button
                      >
                    </div>
                  </div>
                {/each}
              </div>
              <div class="cs-add">
                <button
                  type="button"
                  class="c-btn c-btn-secondary c-btn-sm"
                  data-testid="cleanup-arrivals-add-pair"
                  on:click={() => {
                    if (!settings?.arrivals) return;
                    const lib =
                      libraryList.find(
                        (id) => libraries.find((l) => l.id === id)?.rules.arrivals
                      ) ?? '';
                    settings = {
                      ...settings,
                      arrivals: {
                        ...settings.arrivals,
                        pairs: [
                          ...settings.arrivals.pairs,
                          {
                            id: `p${Date.now().toString(36)}`,
                            source: settings.arrivals.pairs.length ? '' : 'books/japanese',
                            libraryId: lib
                          }
                        ]
                      }
                    };
                  }}>Add a download folder</button
                >
              </div>
            </div>

            <div class="cs-sub">
              <h4>When it runs, and what it waits for</h4>
              <div class="cs-card">
                {#if settings.arrivals.openWorkingStage !== undefined}
                  <Row
                    id="cleanup-set-open-working-stage"
                    label="Open the working stage by itself"
                    help={help('arrivals.openWorkingStage')}
                    several
                  >
                    <Seg
                      value={settings.arrivals.openWorkingStage !== false}
                      label="Open the working stage by itself"
                      testid="cleanup-arrivals-openWorkingStage"
                      on:change={(e) => setIn('arrivals', 'openWorkingStage', e.detail === true)}
                    />
                  </Row>
                {/if}
                <Row label="Time of the daily run" help={help('arrivals.time')}>
                  <input
                    class="c-input"
                    type="time"
                    bind:value={settings.arrivals.time}
                    data-testid="cleanup-arrivals-time"
                  />
                </Row>
                <Row
                  label="Time zone of these times (blank: the server’s)"
                  help={help('arrivals.timeZone')}
                >
                  <input
                    class="c-input"
                    type="text"
                    placeholder="America/Los_Angeles"
                    bind:value={settings.arrivals.timeZone}
                    data-testid="cleanup-arrivals-timeZone"
                  />
                </Row>
                <Row label="No run from (backup window)" help={help('arrivals.quietStart')}>
                  <input class="c-input" type="time" bind:value={settings.arrivals.quietStart} />
                </Row>
                <Row label="No run until" help={help('arrivals.quietEnd')}>
                  <input class="c-input" type="time" bind:value={settings.arrivals.quietEnd} />
                </Row>
                <Row
                  label="A file counts once unchanged for (minutes)"
                  help={help('arrivals.settleMinutes')}
                >
                  <input
                    class="c-input"
                    type="number"
                    min="0"
                    max="10080"
                    step="1"
                    bind:value={settings.arrivals.settleMinutes}
                    data-testid="cleanup-arrivals-settle"
                  />
                </Row>
                <Row
                  label="A book added in Calibre waits until unchanged for (minutes)"
                  help={help('arrivals.handCheckMinutes')}
                >
                  <input
                    class="c-input"
                    type="number"
                    min="0"
                    max="10080"
                    step="1"
                    bind:value={settings.arrivals.handCheckMinutes}
                  />
                </Row>
                {#if settings.arrivals.catalogWaitMinutes !== undefined}
                  <Row
                    label="A run waits for its new manga’s genres at most (minutes)"
                    help={help('arrivals.catalogWaitMinutes')}
                  >
                    <input
                      class="c-input"
                      type="number"
                      min="0"
                      max="1440"
                      step="1"
                      bind:value={settings.arrivals.catalogWaitMinutes}
                    />
                  </Row>
                {/if}
                {#if settings.arrivals.audienceLookup !== undefined}
                  <Row
                    id="cleanup-set-audience-lookup"
                    label="Look up whom new light novels are for"
                    help={help('arrivals.audienceLookup')}
                    several
                  >
                    <Seg
                      value={settings.arrivals.audienceLookup}
                      options={[
                        { value: 'off', label: 'Off' },
                        { value: 'preview', label: 'Preview' },
                        { value: 'on', label: 'On' }
                      ]}
                      label="Look up whom new light novels are for"
                      testid="cleanup-arrivals-audienceLookup"
                      on:change={(e) => setIn('arrivals', 'audienceLookup', e.detail)}
                    />
                  </Row>
                  <Row
                    label="A book BookLive didn’t have is asked for again after (days)"
                    help={help('arrivals.audienceAgainDays')}
                  >
                    <input
                      class="c-input"
                      type="number"
                      min="1"
                      max="3650"
                      step="1"
                      bind:value={settings.arrivals.audienceAgainDays}
                    />
                  </Row>
                {/if}
                {#if settings.convert}
                  <Row
                    label="Converted books waiting, at most (GB)"
                    help={help('convert.cacheMaxGB')}
                  >
                    <input
                      class="c-input"
                      type="number"
                      min="1"
                      max="100000"
                      step="1"
                      bind:value={settings.convert.cacheMaxGB}
                    />
                  </Row>
                {/if}
              </div>
            </div>
          </div>
        {/if}
        <div class="cs-sub">
          <FineTuning>
            {#if settings.arrivals}
              <Row label="Books added per batch" help={help('arrivals.addBatchSize')}>
                <input
                  class="c-input"
                  type="number"
                  min="1"
                  max="500"
                  step="1"
                  bind:value={settings.arrivals.addBatchSize}
                />
              </Row>
              <Row label="Seconds per add batch" help={help('arrivals.addLeaseSeconds')}>
                <input
                  class="c-input"
                  type="number"
                  min="30"
                  max="3600"
                  step="1"
                  bind:value={settings.arrivals.addLeaseSeconds}
                />
              </Row>
              {#if settings.convert}
                <Row label="A picture book has at least (pictures)" help={help('convert.minPages')}>
                  <input
                    class="c-input"
                    type="number"
                    min="1"
                    max="10000"
                    step="1"
                    bind:value={settings.convert.minPages}
                    data-testid="cleanup-convert-min-pages"
                  />
                </Row>
              {/if}
            {/if}
            {#if settings.epubFollow}
              <div class="cs-part" id="cleanup-set-epub-follow" data-testid="cleanup-epub-follow">
                <Row
                  label="Converted EPUBs follow Calibre: Write after the last change (minutes)"
                  help={help('epubFollow.quietMinutes')}
                >
                  <input
                    class="c-input"
                    type="number"
                    min="0"
                    max="1440"
                    step="1"
                    bind:value={settings.epubFollow.quietMinutes}
                  />
                </Row>
                <Row
                  label="Converted EPUBs follow Calibre: Hand a book out again when not answered for (minutes)"
                  help={help('epubFollow.leaseMinutes')}
                >
                  <input
                    class="c-input"
                    type="number"
                    min="5"
                    max="240"
                    step="1"
                    bind:value={settings.epubFollow.leaseMinutes}
                  />
                </Row>
              </div>
            {/if}
          </FineTuning>
        </div>
      </SettingGroup>

      <!-- ================= Daily run: audiobooks ================= -->
      <SettingGroup {...G['daily-audio']} shown={!!$query || group === 'daily-audio'}>
        {#if settings.audiobooks && hasAudioArrivals}
          <div class="cs-sub">
            <h4>When it runs, and what it waits for</h4>
            <p class="cs-hint" data-testid="cleanup-audio-arrivals-settings">
              The audiobook run starts at the book run’s time. The time of day, the hours with no
              run and the time zone are set once, under
              {#if present['daily-books']}<a
                  href="#cleanup-set-arrivals"
                  data-testid="cleanup-audio-to-daily-books"
                  on:click|preventDefault={() => pickGroup('daily-books')}>Daily run: books</a
                >{:else}Daily run: books{/if}.
            </p>
            <div class="cs-card">
              <Row
                label="A file counts once unchanged for (minutes)"
                help={help('audiobooks.arrivalsSettleMinutes')}
              >
                <input
                  class="c-input"
                  type="number"
                  min="0"
                  max="10080"
                  step="1"
                  bind:value={settings.audiobooks.arrivalsSettleMinutes}
                  data-testid="cleanup-audio-arrivalsSettleMinutes"
                />
              </Row>
              <Row
                id="cleanup-set-audio-nudge"
                label="Tell Audiobookshelf about a new book it doesn’t show yet"
                help={help('audiobooks.arrivalsAbsNudge')}
                several
              >
                <Seg
                  value={settings.audiobooks.arrivalsAbsNudge}
                  label="Tell Audiobookshelf about a new book it doesn’t show yet"
                  testid="cleanup-audio-arrivalsAbsNudge"
                  on:change={(e) => setIn('audiobooks', 'arrivalsAbsNudge', e.detail === true)}
                />
              </Row>
              <Row
                label="Changes to books already in the library"
                help={help('audiobooks.libraryChanges')}
                several
              >
                <Seg
                  value={settings.audiobooks.libraryChanges}
                  options={OFF_PREVIEW_ON}
                  label="Changes to books already in the library"
                  testid="cleanup-audio-libraryChanges"
                  on:change={(e) => setIn('audiobooks', 'libraryChanges', e.detail)}
                />
              </Row>
              <Row
                label="Changes to books already in the English library"
                help={help('audiobooks.libraryChangesEn')}
                several
              >
                <Seg
                  value={settings.audiobooks.libraryChangesEn}
                  options={OFF_PREVIEW_ON}
                  label="Changes to books already in the English library"
                  testid="cleanup-audio-libraryChangesEn"
                  on:change={(e) => setIn('audiobooks', 'libraryChangesEn', e.detail)}
                />
              </Row>
            </div>
            <FineTuning>
              <Row
                label="Wait for Audiobookshelf to show a new book (minutes)"
                help={help('audiobooks.arrivalsAbsWaitMinutes')}
              >
                <input
                  class="c-input"
                  type="number"
                  min="0"
                  max="1440"
                  step="1"
                  bind:value={settings.audiobooks.arrivalsAbsWaitMinutes}
                  data-testid="cleanup-audio-arrivalsAbsWaitMinutes"
                />
              </Row>
              <Row
                label="Seconds after Audiobookshelf’s scan that its rewrite of metadata.json may come"
                help={help('audiobooks.librarySeenSlackSeconds')}
              >
                <input
                  class="c-input"
                  type="number"
                  min="1"
                  max="3600"
                  step="1"
                  bind:value={settings.audiobooks.librarySeenSlackSeconds}
                  data-testid="cleanup-audio-librarySeenSlackSeconds"
                />
              </Row>
              <Row
                label="Seconds to unpack one archive entry"
                help={help('audiobooks.extractLeaseSeconds')}
              >
                <input
                  class="c-input"
                  type="number"
                  min="60"
                  max="86400"
                  step="1"
                  bind:value={settings.audiobooks.extractLeaseSeconds}
                  data-testid="cleanup-audio-extractLeaseSeconds"
                />
              </Row>
            </FineTuning>
          </div>
        {/if}
      </SettingGroup>

      <!-- ================= Stores and sites ================= -->
      <SettingGroup {...G.sites} shown={!!$query || group === 'sites'}>
        {#if settings.fetch}
          <div id="cleanup-set-fetch" data-testid="cleanup-fetch-settings">
            {#each siteTables as t, ti (t.id)}
              {#if t.sites.length}
                <div class="cs-sub" data-testid="cleanup-fetch-table-{t.id}">
                  <h4>{t.name}</h4>
                  {#if ti === 0}
                    <p class="cs-hint">
                      Each row: whether the site is asked at all, how long the cleanup waits between
                      two requests (higher is gentler and slower), and how many requests may run at
                      once.
                    </p>
                  {/if}
                  <div class="cs-card cs-table">
                    <div class="cs-site cs-head" aria-hidden="true">
                      <span>Store or site</span>
                      <span>Ask it</span>
                      <span>Seconds between requests</span>
                      <span>At once</span>
                    </div>
                    {#each t.sites as site (site)}
                      <div
                        class="cs-row cs-site"
                        hidden={!hit(
                          `${siteName(site)} ${help(`fetch.sites.${site}`)} Stores and sites`
                        )}
                        role="group"
                        aria-label={siteName(site)}
                        data-testid="cleanup-fetch-site-{site}"
                      >
                        <span class="cs-text">
                          <span class="cs-label">{siteName(site)}</span>
                          {#if help(`fetch.sites.${site}`)}<small
                              >{help(`fetch.sites.${site}`)}</small
                            >{/if}
                        </span>
                        <div class="cs-cell">
                          <span class="cs-cap">Ask it</span>
                          <Seg
                            value={settings.fetch.sites[site].enabled}
                            label={siteName(site)}
                            testid="cleanup-fetch-enabled-{site}"
                            on:change={(e) => setSiteOn(site, e.detail === true)}
                          />
                        </div>
                        <div class="cs-cell">
                          <span class="cs-cap">Seconds between requests</span>
                          {#if site === 'sudachi'}
                            <span class="cs-value cs-muted">runs on your server</span>
                          {:else}
                            <input
                              class="c-input cs-num"
                              type="number"
                              min="0.25"
                              step="any"
                              aria-label="{siteName(site)}: seconds between requests"
                              bind:value={settings.fetch.sites[site].intervalSeconds}
                              data-testid="cleanup-fetch-interval-{site}"
                            />
                          {/if}
                        </div>
                        <label class="cs-cell">
                          <span class="cs-cap">At once</span>
                          <input
                            class="c-input cs-num"
                            type="number"
                            min="1"
                            max="4"
                            step="1"
                            aria-label="{siteName(site)}: requests at once"
                            bind:value={settings.fetch.sites[site].inFlight}
                            data-testid="cleanup-fetch-inflight-{site}"
                          />
                        </label>
                      </div>
                    {/each}
                  </div>
                </div>
              {/if}
            {/each}

            <div class="cs-sub">
              <h4>How the sites are asked</h4>
              <div class="cs-card">
                <Row
                  label="Ask 読書メーター again for books without a link after (days; 0 = never)"
                  help={help('fetch.bookmeterReaskDays')}
                >
                  <input
                    class="c-input"
                    type="number"
                    min="0"
                    max="3650"
                    step="1"
                    bind:value={settings.fetch.bookmeterReaskDays}
                  />
                </Row>
                <Row
                  label="Hold the links the first look again finds"
                  help={help('fetch.bookmeterReaskHold')}
                  several
                >
                  <Seg
                    value={settings.fetch.bookmeterReaskHold}
                    label="Hold the links the first look again finds"
                    testid="cleanup-fetch-bookmeterReaskHold"
                    on:change={(e) => setIn('fetch', 'bookmeterReaskHold', e.detail === true)}
                  />
                </Row>
              </div>
              <FineTuning>
                <Row
                  label="Amazon product pages and searches"
                  help={help('fetch.amazonPace')}
                  several
                  wide
                >
                  <Seg
                    value={settings.fetch.amazonPace}
                    options={AMAZON_PACE}
                    label="Amazon product pages and searches"
                    testid="cleanup-fetch-amazonPace"
                    on:change={(e) => setIn('fetch', 'amazonPace', e.detail)}
                  />
                </Row>
                <Row
                  label="First wait after Amazon refuses (s)"
                  help={help('fetch.challengeBackoffSeconds')}
                >
                  <input
                    class="c-input"
                    type="number"
                    min="10"
                    step="1"
                    bind:value={settings.fetch.challengeBackoffSeconds}
                  />
                </Row>
                <Row label="Longest wait (s)" help={help('fetch.challengeBackoffMaxSeconds')}>
                  <input
                    class="c-input"
                    type="number"
                    min="10"
                    step="1"
                    bind:value={settings.fetch.challengeBackoffMaxSeconds}
                  />
                </Row>
                <Row label="Pause after refusals in a row" help={help('fetch.challengePauseAfter')}>
                  <input
                    class="c-input"
                    type="number"
                    min="1"
                    step="1"
                    bind:value={settings.fetch.challengePauseAfter}
                  />
                </Row>
                <Row
                  label="Slow Amazon down above this share of refusals (%)"
                  help={help('fetch.slowDownPercent')}
                >
                  <input
                    class="c-input"
                    type="number"
                    min="0"
                    step="1"
                    bind:value={settings.fetch.slowDownPercent}
                  />
                </Row>
                <Row label="… over the last (requests)" help={help('fetch.slowDownWindow')}>
                  <input
                    class="c-input"
                    type="number"
                    min="10"
                    step="1"
                    bind:value={settings.fetch.slowDownWindow}
                  />
                </Row>
                <Row
                  label="Ask a failed request again after (s, doubling)"
                  help={help('fetch.retrySeconds')}
                >
                  <input
                    class="c-input"
                    type="number"
                    min="1"
                    step="1"
                    bind:value={settings.fetch.retrySeconds}
                  />
                </Row>
                <Row label="Give a request up after (attempts)" help={help('fetch.maxAttempts')}>
                  <input
                    class="c-input"
                    type="number"
                    min="1"
                    step="1"
                    bind:value={settings.fetch.maxAttempts}
                  />
                </Row>
                <Row
                  label="Time limit for one request (s)"
                  help={help('fetch.requestTimeoutSeconds')}
                >
                  <input
                    class="c-input"
                    type="number"
                    min="5"
                    step="1"
                    bind:value={settings.fetch.requestTimeoutSeconds}
                  />
                </Row>
                <Row label="Names per NDL query" help={help('fetch.ndlNamesPerQuery')}>
                  <input
                    class="c-input"
                    type="number"
                    min="1"
                    step="1"
                    bind:value={settings.fetch.ndlNamesPerQuery}
                  />
                </Row>
                <Row
                  label="NDL’s daily outage starts (Japan time, HH:MM)"
                  help={help('fetch.ndlOutageStartJst')}
                >
                  <input
                    class="c-input"
                    type="text"
                    bind:value={settings.fetch.ndlOutageStartJst}
                  />
                </Row>
                <Row label="… and lasts (minutes)" help={help('fetch.ndlOutageMinutes')}>
                  <input
                    class="c-input"
                    type="number"
                    min="0"
                    step="1"
                    bind:value={settings.fetch.ndlOutageMinutes}
                  />
                </Row>
                <Row
                  label="Read Natively’s list again after (days)"
                  help={help('fetch.nativelyRereadDays')}
                >
                  <input
                    class="c-input"
                    type="number"
                    min="1"
                    step="1"
                    bind:value={settings.fetch.nativelyRereadDays}
                  />
                </Row>
                <Row label="A file cover is small below (px)" help={help('fetch.smallCoverPx')}>
                  <input
                    class="c-input"
                    type="number"
                    min="100"
                    step="1"
                    bind:value={settings.fetch.smallCoverPx}
                  />
                </Row>
                <Row
                  label="Pages of an author’s 読書メーター listings read (20 a page)"
                  help={help('fetch.bookmeterAuthorPages')}
                >
                  <input
                    class="c-input"
                    type="number"
                    min="1"
                    max="50"
                    step="1"
                    bind:value={settings.fetch.bookmeterAuthorPages}
                  />
                </Row>
                <Row
                  label="Take in their answers every (minutes; 0 = as they come)"
                  help={help('fetch.bookmeterReaskAnswersMinutes')}
                >
                  <input
                    class="c-input"
                    type="number"
                    min="0"
                    max="1440"
                    step="1"
                    bind:value={settings.fetch.bookmeterReaskAnswersMinutes}
                  />
                </Row>
              </FineTuning>
            </div>
          </div>
        {/if}

        {#if settings.audiobooks && hasOnline}
          <div
            class="cs-sub"
            id="cleanup-set-audio-online"
            data-testid="cleanup-audio-online-settings"
          >
            <h4>Audiobooks</h4>
            <div class="cs-card">
              <Row
                label="Folders with no store record (radio clips; one per line, under the torrents)"
                help={help('audiobooks.noStoreRecordFolders')}
              >
                <textarea
                  class="c-input cs-area"
                  rows="2"
                  bind:value={noRecordText}
                  data-testid="cleanup-audio-no-record-folders"
                />
              </Row>
            </div>
            <FineTuning>
              {#each ONLINE_FIELDS as d (d.key)}
                <Row label={d.label} help={help(`audiobooks.${d.key}`)}>
                  <input
                    class="c-input"
                    type="number"
                    min={d.min}
                    max={d.max}
                    step={d.step}
                    bind:value={settings.audiobooks[d.key]}
                    data-testid="cleanup-audio-{d.key}"
                  />
                </Row>
              {/each}
            </FineTuning>
          </div>
        {/if}
      </SettingGroup>

      <!-- ================= AI ================= -->
      <SettingGroup
        {...G.ai}
        shown={!!$query || group === 'ai'}
        link={{
          text: 'Settings › AI',
          href: '/settings?tab=ai',
          testid: 'cleanup-ai-settings-link'
        }}
      >
        {#if settings.ai}
          <div class="cs-sub" id="cleanup-set-ai" data-testid="cleanup-ai">
            {#if monthLine(ai)}
              <p class="cs-hint" data-testid="cleanup-ai-spent">{monthLine(ai)}</p>
            {/if}
            <div class="cs-card">
              <Row label="Ask only about the labeled books" help={help('ai.labeledOnly')} several>
                <Seg
                  value={settings.ai.labeledOnly}
                  label="Ask only about the labeled books"
                  testid="cleanup-ai-labeled-only"
                  on:change={(e) => setIn('ai', 'labeledOnly', e.detail === true)}
                />
              </Row>
              {#if settings.ai.booksArrivalsDesign !== undefined}
                <Row
                  label="New books (Calibre): AI setup"
                  help={help('ai.booksArrivalsDesign')}
                  several
                >
                  <Seg
                    value={settings.ai.booksArrivalsDesign}
                    options={AI_SETUPS}
                    label="New books (Calibre): AI setup"
                    testid="cleanup-ai-books-arrivals-design"
                    on:change={(e) => setIn('ai', 'booksArrivalsDesign', e.detail)}
                  />
                </Row>
              {/if}
              {#if settings.ai.arrivalsDesign !== undefined}
                <Row label="New audiobooks: AI setup" help={help('ai.arrivalsDesign')} several>
                  <Seg
                    value={settings.ai.arrivalsDesign}
                    options={AI_SETUPS}
                    label="New audiobooks: AI setup"
                    testid="cleanup-ai-arrivals-design"
                    on:change={(e) => setIn('ai', 'arrivalsDesign', e.detail)}
                  />
                </Row>
              {/if}
            </div>
            <FineTuning>
              {#if settings.ai.arrivalsDesign !== undefined}
                <Row
                  label="A later upgrade also looks again at values already decided by that setup"
                  help={help('ai.upgradeIncludeDecided')}
                  several
                >
                  <Seg
                    value={settings.ai.upgradeIncludeDecided}
                    label="A later upgrade also looks again at values already decided by that setup"
                    testid="cleanup-ai-upgrade-include"
                    on:change={(e) => setIn('ai', 'upgradeIncludeDecided', e.detail === true)}
                  />
                </Row>
              {/if}
              <div class="cs-part" id="cleanup-set-models" data-testid="cleanup-ai-models">
                {#each aiSteps as step (step.id)}
                  <div class="cs-part" data-testid="cleanup-ai-step-{step.id}">
                    {#each step.models as m (m.task)}
                      <Row
                        label="{stepLabel(step.name)}: {m.role}"
                        help={help(`models.${m.task}`) || step.about}
                        several
                        testid="cleanup-ai-task-{m.task}"
                      >
                        <select
                          class="c-input"
                          aria-label="{stepLabel(step.name)}: {m.role}"
                          value={m.model}
                          on:change={(e) => setTaskModel(m.task, e.currentTarget.value)}
                          data-testid="cleanup-ai-model-{m.task}"
                        >
                          {#each modelChoices(m.model) as choice (choice)}
                            <option value={choice}>{choice}</option>
                          {/each}
                        </select>
                        <small class="cs-state" data-testid="cleanup-ai-model-state-{m.task}"
                          >{modelLine(ai, m.model)}</small
                        >
                      </Row>
                    {/each}
                  </div>
                {/each}
              </div>
            </FineTuning>
          </div>
        {/if}
      </SettingGroup>

      <!-- ================= Quality checks ================= -->
      <SettingGroup {...G.quality} shown={!!$query || group === 'quality'}>
        <div class="cs-sub" id="cleanup-set-checks" data-testid="cleanup-checks">
          <h4>Books</h4>
          <div class="cs-card">
            <Row
              label="A field must be right on the labeled books at least (%)"
              help={help('gate.defaultPercent')}
            >
              <input
                class="c-input"
                type="number"
                min="50"
                max="100"
                step="0.5"
                bind:value={settings.gate.defaultPercent}
              />
            </Row>
            {#if settings.duplicates}
              <div class="cs-part" id="cleanup-set-duplicates" data-testid="cleanup-duplicates">
                <Row
                  label="Both copies stay from this much extra text inside the chapters (%; empty = not set yet)"
                  help={help('duplicates.spreadKeepBoth')}
                >
                  <input
                    class="c-input"
                    type="number"
                    min="0"
                    max="100"
                    step="0.1"
                    data-testid="cleanup-spread-keep-both"
                    bind:value={spreadKeepBoth}
                  />
                </Row>
                <Row
                  label="Extra text inside the chapters ignored below (%; empty = not set yet)"
                  help={help('duplicates.spreadIgnore')}
                >
                  <input
                    class="c-input"
                    type="number"
                    min="0"
                    max="100"
                    step="0.1"
                    data-testid="cleanup-spread-ignore"
                    bind:value={spreadIgnore}
                  />
                </Row>
              </div>
            {/if}
          </div>
          <FineTuning>
            <Row
              label="Titles: at least (%, empty = as above)"
              help={help('gate.fieldPercent.title')}
            >
              <input
                class="c-input"
                type="number"
                min="50"
                max="100"
                step="0.5"
                bind:value={titleBar}
                data-testid="cleanup-title-bar"
              />
            </Row>
            <Row
              label="Titles: better than Calibre’s by at least (points)"
              help={help('gate.marginPoints')}
            >
              <input
                class="c-input"
                type="number"
                min="0"
                max="100"
                step="1"
                bind:value={settings.gate.marginPoints}
              />
            </Row>
            <Row
              label="Check a group only from this many labeled books"
              help={help('gate.minBooks')}
            >
              <input
                class="c-input"
                type="number"
                min="1"
                max="800"
                step="1"
                bind:value={settings.gate.minBooks}
              />
            </Row>
            <Row
              label="Pause a field when its share for review is higher by (points)"
              help={help('reviewAlarmPercent')}
            >
              <input
                class="c-input"
                type="number"
                min="0"
                max="100"
                step="1"
                bind:value={settings.reviewAlarmPercent}
              />
            </Row>
            <Row
              label="Pause when this share of a batch changed in Calibre (%)"
              help={help('libraryChangedPausePercent')}
            >
              <input
                class="c-input"
                type="number"
                min="0"
                max="100"
                step="1"
                data-testid="cleanup-changed-pause"
                bind:value={settings.libraryChangedPausePercent}
              />
            </Row>
            <Row
              label="Pause only when more than this share of a batch failed (%, 0 = any failure)"
              help={help('failedPausePercent')}
            >
              <input
                class="c-input"
                type="number"
                min="0"
                max="100"
                step="0.5"
                data-testid="cleanup-failed-pause"
                bind:value={settings.failedPausePercent}
              />
            </Row>
            <Row
              label="Labeled books file (empty = the one in the reader’s database folder)"
              help={help('gate.labeledBooksFile')}
            >
              <input
                class="c-input"
                placeholder="/db/cleanup/reference-sample/gold800.json"
                bind:value={settings.gate.labeledBooksFile}
              />
            </Row>
            <div class="cs-part" id="cleanup-set-covers" data-testid="cleanup-covers">
              <Row label="Covers passed on unchanged up to (MB)" help={help('covers.maxMb')}>
                <input
                  class="c-input"
                  type="number"
                  min="1"
                  max="32"
                  step="1"
                  bind:value={settings.covers.maxMb}
                />
              </Row>
              <Row
                label="Longest cover side, larger ones are scaled down (px)"
                help={help('covers.maxSide')}
              >
                <input
                  class="c-input"
                  type="number"
                  min="500"
                  max="20000"
                  step="1"
                  bind:value={settings.covers.maxSide}
                />
              </Row>
              <Row
                label="Same cover picture up to this difference (0-32)"
                help={help('covers.sameDistance')}
              >
                <input
                  class="c-input"
                  type="number"
                  min="0"
                  max="32"
                  step="1"
                  bind:value={settings.covers.sameDistance}
                />
              </Row>
              <Row
                label="The file’s cover counts as larger by (%)"
                help={help('covers.largerPercent')}
              >
                <input
                  class="c-input"
                  type="number"
                  min="0"
                  max="500"
                  step="1"
                  bind:value={settings.covers.largerPercent}
                />
              </Row>
              <Row
                label="A picture is a blank page below this entropy (0-8)"
                help={help('covers.blankEntropy')}
              >
                <input
                  class="c-input"
                  type="number"
                  min="0"
                  max="8"
                  step="0.1"
                  bind:value={settings.covers.blankEntropy}
                />
              </Row>
            </div>
            {#if settings.duplicates}
              <Row
                label="Same text when both copies share at least (0-1)"
                help={help('duplicates.bothWays')}
              >
                <input
                  class="c-input"
                  type="number"
                  min="0"
                  max="1"
                  step="0.01"
                  bind:value={settings.duplicates.bothWays}
                />
              </Row>
              {#if settings.duplicates.bothWaysWords !== undefined}
                <Row
                  label="Same text both ways in English libraries from (0-1)"
                  help={help('duplicates.bothWaysWords')}
                >
                  <input
                    class="c-input"
                    type="number"
                    min="0"
                    max="1"
                    step="0.01"
                    bind:value={settings.duplicates.bothWaysWords}
                  />
                </Row>
              {/if}
              <Row label="One copy holds the other from (0-1)" help={help('duplicates.superset')}>
                <input
                  class="c-input"
                  type="number"
                  min="0"
                  max="1"
                  step="0.01"
                  bind:value={settings.duplicates.superset}
                />
              </Row>
              <Row label="Different books below (0-1)" help={help('duplicates.reviewFloor')}>
                <input
                  class="c-input"
                  type="number"
                  min="0"
                  max="1"
                  step="0.01"
                  bind:value={settings.duplicates.reviewFloor}
                />
              </Row>
              <Row
                label="Picture books: fewer characters than"
                help={help('duplicates.imageOnlyMaxChars')}
              >
                <input
                  class="c-input"
                  type="number"
                  min="0"
                  max="100000"
                  step="1"
                  bind:value={settings.duplicates.imageOnlyMaxChars}
                />
              </Row>
              {#if settings.duplicates.imageOnlyMaxWords !== undefined}
                <Row
                  label="Picture books in English libraries: fewer words than"
                  help={help('duplicates.imageOnlyMaxWords')}
                >
                  <input
                    class="c-input"
                    type="number"
                    min="0"
                    max="100000"
                    step="1"
                    bind:value={settings.duplicates.imageOnlyMaxWords}
                  />
                </Row>
              {/if}
              <Row
                label="Same picture up to this difference (0-32)"
                help={help('duplicates.imageMatchDistance')}
              >
                <input
                  class="c-input"
                  type="number"
                  min="0"
                  max="32"
                  step="1"
                  bind:value={settings.duplicates.imageMatchDistance}
                />
              </Row>
              <Row
                label="Text found in more books than this is ignored (notices)"
                help={help('duplicates.commonWindowBooks')}
              >
                <input
                  class="c-input"
                  type="number"
                  min="2"
                  max="10000"
                  step="1"
                  bind:value={settings.duplicates.commonWindowBooks}
                />
              </Row>
              <Row
                label="Measured duplicate pairs file (empty = stage3-pairs.json beside the labeled books)"
                help={help('gate.duplicatePairsFile')}
              >
                <input
                  class="c-input"
                  placeholder="/db/cleanup/reference-sample/stage3-pairs.json"
                  bind:value={settings.gate.duplicatePairsFile}
                />
              </Row>
            {/if}
          </FineTuning>
        </div>

        {#if settings.audiobooks}
          <div class="cs-sub" data-testid={hasDup ? 'cleanup-audio-dup-settings' : undefined}>
            <h4>Audiobooks</h4>
            {#if hasMeta && settings.gate.audiobookMetaPercent !== undefined}
              <div class="cs-card" data-testid="cleanup-audio-meta-settings">
                <Row
                  label="Metadata: bar per field on the labeled books (%)"
                  help={help('gate.audiobookMetaPercent')}
                >
                  <input
                    class="c-input"
                    type="number"
                    min="50"
                    max="100"
                    step="0.5"
                    bind:value={settings.gate.audiobookMetaPercent}
                    data-testid="cleanup-audio-meta-percent"
                  />
                </Row>
              </div>
            {/if}
            <FineTuning>
              <Row
                label="Seconds played at the start and the end of each file"
                help={help('audiobooks.decodeSeconds')}
              >
                <input
                  class="c-input"
                  type="number"
                  min="1"
                  step="1"
                  bind:value={settings.audiobooks.decodeSeconds}
                />
              </Row>
              <Row
                label="Copies in one folder: each file at least (minutes)"
                help={help('audiobooks.copyHintMinMinutes')}
              >
                <input
                  class="c-input"
                  type="number"
                  min="0"
                  step="1"
                  bind:value={settings.audiobooks.copyHintMinMinutes}
                />
              </Row>
              {#if hasDup}
                {#each dupFullBook as d (d.key)}
                  <Row label={d.label} help={help(`audiobooks.${d.key}`)}>
                    <input
                      class="c-input"
                      type="number"
                      min={d.min}
                      max={d.max}
                      step={d.step}
                      bind:value={settings.audiobooks[d.key]}
                      data-testid="cleanup-audio-{d.key}"
                    />
                  </Row>
                {/each}
              {/if}
              <Row
                label="Copies in one folder: lengths within (%)"
                help={help('audiobooks.copyHintPercent')}
              >
                <input
                  class="c-input"
                  type="number"
                  min="0"
                  step="0.5"
                  bind:value={settings.audiobooks.copyHintPercent}
                />
              </Row>
              {#if hasDup}
                {#each dupQuality as d (d.key)}
                  <Row label={d.label} help={help(`audiobooks.${d.key}`)}>
                    <input
                      class="c-input"
                      type="number"
                      min={d.min}
                      max={d.max}
                      step={d.step}
                      bind:value={settings.audiobooks[d.key]}
                      data-testid="cleanup-audio-{d.key}"
                    />
                  </Row>
                {/each}
              {/if}
              {#if hasMeta}
                <Row
                  label="複数ナレーター from (narrators)"
                  help={help('audiobooks.multiNarratorMin')}
                >
                  <input
                    class="c-input"
                    type="number"
                    min="2"
                    max="20"
                    step="1"
                    bind:value={settings.audiobooks.multiNarratorMin}
                    data-testid="cleanup-audio-multiNarratorMin"
                  />
                </Row>
              {/if}
              {#if hasPairsFile}
                <Row
                  label="Labeled audiobook pairs file (empty = reference-sample/audio/labels.json)"
                  help={help('gate.audiobookPairsFile')}
                >
                  <input
                    class="c-input"
                    placeholder="/db/cleanup/reference-sample/audio/labels.json"
                    bind:value={settings.gate.audiobookPairsFile}
                    data-testid="cleanup-audio-pairs-file"
                  />
                </Row>
              {/if}
            </FineTuning>
          </div>
        {/if}
      </SettingGroup>

      <!-- ================= Speed ================= -->
      <SettingGroup {...G.speed} shown={!!$query || group === 'speed'}>
        <div class="cs-sub" id="cleanup-set-pacing" data-testid="cleanup-pacing">
          <h4>Books</h4>
          <div class="cs-card">
            <Row
              label="Reading speed for book files (MB/s, 0 = no limit)"
              help={help('pacing.readMbPerSecond')}
            >
              <input
                class="c-input"
                type="number"
                min="0"
                step="1"
                bind:value={settings.pacing.readMbPerSecond}
              />
            </Row>
          </div>
          <FineTuning>
            <Row
              label="Pause between two changes in Calibre (seconds)"
              help={help('pacing.itemDelaySeconds')}
            >
              <input
                class="c-input"
                type="number"
                min="0"
                step="0.1"
                bind:value={settings.pacing.itemDelaySeconds}
                data-testid="cleanup-item-delay"
              />
            </Row>
            <Row
              label="Changes per batch (copies or books, at most 500)"
              help={help('pacing.batchSize')}
            >
              <input
                class="c-input"
                type="number"
                min="1"
                max="500"
                step="1"
                bind:value={settings.pacing.batchSize}
                data-testid="cleanup-batch-size"
              />
            </Row>
            <Row label="Largest batch (% of the library)" help={help('pacing.maxBatchPercent')}>
              <input
                class="c-input"
                type="number"
                min="0.1"
                max="10"
                step="0.1"
                bind:value={settings.pacing.maxBatchPercent}
              />
            </Row>
            <Row label="Books looked up in Calibre at once" help={help('pacing.lookupChunk')}>
              <input
                class="c-input"
                type="number"
                min="1"
                max="100"
                step="1"
                bind:value={settings.pacing.lookupChunk}
              />
            </Row>
            <Row label="Book files checked at once" help={help('pacing.checkFilesAtOnce')}>
              <input
                class="c-input"
                type="number"
                min="1"
                max="64"
                step="1"
                bind:value={settings.pacing.checkFilesAtOnce}
              />
            </Row>
            <Row
              label="New arrivals wait while the server is slow to answer by more than (ms, 0 = never)"
              help={help('pacing.pauseAtLagMs')}
            >
              <input
                class="c-input"
                type="number"
                min="0"
                max="60000"
                step="50"
                bind:value={settings.pacing.pauseAtLagMs}
              />
            </Row>
            {#if settings.duplicates}
              <Row
                label="Same text in other files: Books read at the same time"
                help={help('duplicates.textWorkers')}
              >
                <input
                  class="c-input"
                  type="number"
                  min="1"
                  max="8"
                  step="1"
                  bind:value={settings.duplicates.textWorkers}
                />
              </Row>
              <Row
                label="Same text in other files: Time limit to read one book (s)"
                help={help('duplicates.textTimeoutSeconds')}
              >
                <input
                  class="c-input"
                  type="number"
                  min="10"
                  max="3600"
                  step="1"
                  bind:value={settings.duplicates.textTimeoutSeconds}
                />
              </Row>
            {/if}
          </FineTuning>
        </div>

        {#if settings.audiobooks}
          <div class="cs-sub">
            <h4>Audiobooks</h4>
            <div class="cs-card">
              <Row
                id="cleanup-set-audio-pace"
                label="Reading speed for comparing files (MB/s, 0 = no limit)"
                help={help('audiobooks.readMbPerSecond')}
              >
                <input
                  class="c-input"
                  type="number"
                  min="0"
                  step="1"
                  bind:value={settings.audiobooks.readMbPerSecond}
                  data-testid="cleanup-audio-read-mbps"
                />
              </Row>
            </div>
            <FineTuning>
              <Row label="Files checked at the same time" help={help('audiobooks.healthWorkers')}>
                <input
                  class="c-input"
                  type="number"
                  min="1"
                  max="16"
                  step="1"
                  bind:value={settings.audiobooks.healthWorkers}
                  data-testid="cleanup-audio-workers"
                />
              </Row>
              <Row
                label="Time limit for checking one file (s)"
                help={help('audiobooks.toolTimeoutSeconds')}
              >
                <input
                  class="c-input"
                  type="number"
                  min="5"
                  step="1"
                  bind:value={settings.audiobooks.toolTimeoutSeconds}
                />
              </Row>
              {#if hasDup}
                {#each dupSpeed as d (d.key)}
                  <Row label={d.label} help={help(`audiobooks.${d.key}`)}>
                    <input
                      class="c-input"
                      type="number"
                      min={d.min}
                      max={d.max}
                      step={d.step}
                      bind:value={settings.audiobooks[d.key]}
                      data-testid="cleanup-audio-{d.key}"
                    />
                  </Row>
                {/each}
              {/if}
            </FineTuning>
          </div>
        {/if}
      </SettingGroup>

      <!-- ================= Storage and deleting ================= -->
      <SettingGroup {...G.storage} shown={!!$query || group === 'storage'}>
        {#if settings.disk}
          <div class="cs-sub" id="cleanup-set-disk" data-testid="cleanup-disk">
            <div class="cs-card">
              <Row
                label="Calibre’s trash: delete removed books after (days)"
                help={help('disk.trashKeepDays')}
              >
                <input
                  class="c-input"
                  type="number"
                  min="7"
                  max="365"
                  step="1"
                  bind:value={settings.disk.trashKeepDays}
                />
              </Row>
              {#if settings.disk.quarantineKeepDays !== undefined}
                <Row
                  label="Safety copies: delete a batch’s folder after (days)"
                  help={help('disk.quarantineKeepDays')}
                >
                  <input
                    class="c-input"
                    type="number"
                    min="7"
                    max="3650"
                    step="1"
                    bind:value={settings.disk.quarantineKeepDays}
                  />
                </Row>
              {/if}
              <Row label="Storage drive the deleted folders are on" help={help('disk.pool')}>
                <input class="c-input" type="text" bind:value={settings.disk.pool} />
              </Row>
            </div>
            <FineTuning>
              <Row
                label="Calibre’s trash: list it again after (hours)"
                help={help('disk.trashListHours')}
              >
                <input
                  class="c-input"
                  type="number"
                  min="1"
                  max="168"
                  step="1"
                  bind:value={settings.disk.trashListHours}
                />
              </Row>
              <Row label="Freed per batch, at most (GB)" help={help('disk.deleteBatchGb')}>
                <input
                  class="c-input"
                  type="number"
                  min="0.1"
                  max="20"
                  step="0.1"
                  bind:value={settings.disk.deleteBatchGb}
                  data-testid="cleanup-disk-batch-gb"
                />
              </Row>
              <Row
                label="A write counts as slow after (seconds)"
                help={help('disk.slowSyncSeconds')}
              >
                <input
                  class="c-input"
                  type="number"
                  min="1"
                  max="120"
                  step="1"
                  bind:value={settings.disk.slowSyncSeconds}
                />
              </Row>
              <Row
                label="Save rounds the drive finishes after each batch"
                help={help('disk.commitGroups')}
              >
                <input
                  class="c-input"
                  type="number"
                  min="1"
                  max="10"
                  step="1"
                  bind:value={settings.disk.commitGroups}
                />
              </Row>
            </FineTuning>
          </div>
        {/if}
      </SettingGroup>

      {#if noHits}
        <p class="text-sm text-c-muted" role="status" data-testid="cleanup-settings-no-match">
          No setting matches.
        </p>
      {/if}

      {#if dirty || saving}
        <div class="cs-savebar" role="status" data-testid="cleanup-savebar">
          <span>Unsaved changes</span>
          <button
            type="button"
            class="c-btn c-btn-ghost c-btn-sm"
            disabled={saving}
            on:click={discard}
            data-testid="cleanup-discard">Discard</button
          >
          <button class="c-btn c-btn-sm" type="submit" disabled={saving} data-testid="cleanup-save"
            >Save</button
          >
        </div>
      {:else if saved}
        <div class="cs-savebar cs-saved" role="status" data-testid="cleanup-saved">Saved.</div>
      {/if}
    </form>
  </div>
{:else}
  <p class="c-rule-text text-sm text-c-muted">Loading…</p>
{/if}

<style>
  /* The look is the prototype's (docs/design/prototype/src/v4-style.css "settings", extra.css),
     in the app's theme tokens. */
  .cs {
    display: grid;
    grid-template-columns: 230px minmax(0, 1fr);
    gap: 24px;
    align-items: start;
    margin-top: 20px;
  }
  .cs-nav {
    position: sticky;
    top: 5rem;
    display: grid;
    gap: 2px;
  }
  .cs-nav input {
    width: 100%;
    min-width: 0;
    margin-bottom: 8px;
  }
  .cs-navbtn {
    min-height: var(--c-btn-h);
    padding: 9px 12px;
    border: 0;
    border-radius: 10px;
    background: none;
    color: var(--c-muted);
    font-size: 15px;
    font-weight: 600;
    text-align: left;
  }
  .cs-navbtn[aria-current='true'] {
    background: var(--c-soft-bg);
    color: var(--c-ink);
  }
  /* E-ink: the soft fill is white there, so the chosen group is filled like a chosen switch. */
  :global(html.eink) .cs-navbtn[aria-current='true'] {
    background: var(--c-btn-bg);
    color: var(--c-btn-ink);
  }
  .cs-navbtn:focus-visible,
  .cs :global(.cs-linkbtn:focus-visible),
  .cs :global(.cs-adv > summary:focus-visible) {
    outline: 2px solid var(--c-label);
    outline-offset: 2px;
  }
  .cs-body {
    min-width: 0;
  }

  /* The groups and their settings are drawn by the components in settings/. */
  .cs :global(.cs-group) {
    margin-bottom: 22px;
  }
  .cs :global(.cs-group[hidden]),
  .cs :global(.cs-row[hidden]),
  .cs :global(.cs-sub[hidden]) {
    display: none;
  }
  /* While searching: a group, a part or a folded block with no matching setting is left out. */
  .cs :global(.cs-group:not(:has(.cs-row:not([hidden])))),
  .cs :global(.cs-sub:not(.cs-keep):not(:has(.cs-row:not([hidden])))),
  .cs :global(.cs-card:not(:has(.cs-row:not([hidden])))),
  .cs :global(.cs-adv:not(:has(.cs-row:not([hidden])))) {
    display: none;
  }
  .cs :global(.cs-title) {
    margin: 0 0 4px;
    font-family: 'Shippori Mincho', serif;
    font-size: 17px;
    font-weight: 700;
    line-height: 1.15;
  }
  .cs :global(.cs-intro) {
    margin: 0 0 10px;
    color: var(--c-muted);
    font-size: 14px;
  }
  .cs :global(.cs-intro a),
  .cs :global(.cs-hint a) {
    color: var(--c-link);
    text-decoration: underline;
  }
  .cs :global(.cs-sub) {
    min-width: 0;
  }
  .cs :global(.cs-sub > h4) {
    margin: 16px 0 6px;
    font-size: 15px;
    font-weight: 700;
  }
  .cs :global(.cs-hint) {
    margin: 8px 0;
    color: var(--c-muted);
    font-size: 13px;
  }
  .cs :global(.cs-card) {
    min-width: 0;
    border: var(--c-border-width) solid var(--c-line);
    border-radius: 10px;
    background: var(--c-raised);
  }
  .cs :global(.cs-part) {
    min-width: 0;
  }
  /* One setting: its words on the left, its control on the right. */
  .cs :global(.cs-row) {
    display: grid;
    grid-template-columns: minmax(0, 1fr) 240px;
    gap: 6px 18px;
    align-items: center;
    min-width: 0;
    padding: 12px 16px;
    border-top: var(--c-border-width) solid var(--c-line);
  }
  .cs :global(.cs-card > .cs-row:first-child),
  .cs :global(.cs-card > .cs-part:first-child > .cs-row:first-child),
  .cs :global(.cs-card > .cs-part:first-child > .cs-part:first-child > .cs-row:first-child) {
    border-top: 0;
  }
  .cs :global(.cs-row.cs-wide) {
    grid-template-columns: minmax(0, 1fr);
  }
  .cs :global(.cs-text) {
    min-width: 0;
  }
  .cs :global(.cs-label) {
    display: block;
    font-size: 14px;
    font-weight: 600;
    overflow-wrap: anywhere;
  }
  .cs :global(.cs-text small) {
    display: block;
    margin-top: 2px;
    color: var(--c-muted);
    font-size: 13px;
    font-weight: 400;
  }
  .cs :global(.cs-ctl) {
    display: grid;
    min-width: 0;
    justify-items: stretch;
    font-size: 14px;
  }
  .cs :global(.cs-ctl .c-input),
  .cs :global(.cs-cell .c-input) {
    width: 100%;
    min-width: 0;
    font-size: 16px;
  }
  .cs :global(.cs-area) {
    padding-top: 8px;
    padding-bottom: 8px;
  }
  /* Under a control: "Saved · Remove", a model's price. */
  .cs :global(.cs-state) {
    display: block;
    margin-top: 4px;
    color: var(--c-muted);
    font-size: 13px;
    overflow-wrap: anywhere;
  }
  .cs :global(.cs-linkbtn) {
    padding: 0;
    border: 0;
    background: none;
    color: var(--c-link);
    font: inherit;
    text-decoration: underline;
  }
  .cs :global(.cs-value) {
    display: flex;
    min-height: var(--c-btn-h-sm);
    align-items: center;
    font-size: 14px;
    overflow-wrap: anywhere;
  }
  .cs :global(.cs-muted) {
    color: var(--c-muted);
  }
  .cs :global(.cs-check) {
    width: 1.25rem;
    height: 1.25rem;
    flex: none;
  }
  .cs :global(.cs-lib) {
    min-height: var(--c-btn-h);
  }
  .cs :global(.cs-adv) {
    margin-top: 8px;
  }
  .cs :global(.cs-adv > summary) {
    cursor: pointer;
    padding: 10px 0;
    color: var(--c-link);
    font-size: 14px;
    font-weight: 600;
  }

  /* The stores and the download folders: a table on a wide screen, its heading row centred on
     the line (a heading that wraps doesn't leave the others at the top); one block per row on
     a phone, each box under its own caption. */
  .cs-table {
    overflow-x: auto;
    font-size: 14px;
  }
  .cs-head {
    display: grid;
  }
  .cs-head,
  .cs :global(.cs-row.cs-site),
  .cs :global(.cs-row.cs-folder) {
    gap: 0;
    align-items: center;
    padding: 0;
    border-top: 0;
    border-bottom: var(--c-border-width) solid var(--c-line);
  }
  .cs-table > :global(:last-child) {
    border-bottom: 0;
  }
  .cs-head.cs-site,
  .cs :global(.cs-row.cs-site) {
    grid-template-columns: minmax(0, 1fr) 6.75rem 10rem 5.25rem;
  }
  .cs-head.cs-folder,
  .cs :global(.cs-row.cs-folder) {
    grid-template-columns: minmax(150px, 1.2fr) minmax(150px, 1fr) minmax(9rem, 13rem) 6rem;
  }
  .cs-head.cs-folder.cs-noconvert,
  .cs :global(.cs-row.cs-folder.cs-noconvert) {
    grid-template-columns: minmax(150px, 1.2fr) minmax(150px, 1fr) 6rem;
  }
  .cs-head {
    color: var(--c-muted);
    font-size: 13px;
    font-weight: 500;
  }
  .cs-head > span,
  .cs-site > :global(.cs-text),
  .cs-cell {
    min-width: 0;
    padding: 8px 6px;
  }
  .cs-site :global(.cs-label) {
    font-weight: 700;
  }
  .cs-site :global(.cs-text small) {
    max-width: 52ch;
    margin-top: 0;
    font-size: 12px;
  }
  .cs-cell {
    display: flex;
    flex-direction: column;
    align-items: flex-start;
  }
  .cs .cs-cell :global(.c-input.cs-num) {
    width: 72px;
    padding-left: 8px;
    padding-right: 8px;
  }
  /* A box's name: read out always, seen only where the table's heading row is gone. */
  .cs-cap {
    position: absolute;
    width: 1px;
    height: 1px;
    overflow: hidden;
    clip: rect(0 0 0 0);
    white-space: nowrap;
  }
  .cs-add {
    margin-top: 8px;
  }
  /* "Remove" at the end of a folder's row is a link-coloured word (prototype .btn.g). */
  .cs .cs-remove {
    color: var(--c-link);
  }

  /* "Unsaved changes · Discard · Save": floats at the bottom while something changed. */
  .cs-savebar {
    position: fixed;
    left: 50%;
    bottom: 16px;
    z-index: 30;
    display: flex;
    width: max-content;
    max-width: calc(100% - 32px);
    align-items: center;
    gap: 12px;
    padding: 8px 8px 8px 16px;
    transform: translateX(-50%);
    border-radius: 12px;
    background: var(--c-btn-bg);
    box-shadow: var(--c-pop-shadow);
    color: var(--c-btn-ink);
    font-size: 15px;
  }
  .cs-savebar .c-btn {
    border-color: transparent;
    background: var(--c-bg);
    color: var(--c-ink);
  }
  .cs-savebar .c-btn.c-btn-ghost {
    background: none;
    color: var(--c-btn-ink);
  }
  .cs-savebar.cs-saved {
    padding: 10px 16px;
    font-size: 14px;
    font-weight: 600;
  }

  @media (max-width: 760px) {
    .cs {
      grid-template-columns: minmax(0, 1fr);
    }
    .cs-nav {
      position: static;
      display: flex;
      flex-wrap: wrap;
      gap: 4px;
    }
    .cs-nav input {
      flex: 1 0 100%;
      margin-bottom: 6px;
    }
    .cs-navbtn {
      min-height: var(--c-btn-h-sm);
      padding: 4px 12px;
      border: var(--c-border-width) solid var(--c-line);
    }
  }
  @media (max-width: 640px) {
    .cs-head {
      display: none;
    }
    .cs-cap {
      position: static;
      display: block;
      width: auto;
      height: auto;
      margin-bottom: 2px;
      overflow: visible;
      clip: auto;
      white-space: normal;
      color: var(--c-muted);
      font-size: 12px;
    }
    .cs :global(.cs-row.cs-site) {
      grid-template-columns: repeat(3, auto) minmax(0, 1fr);
      gap: 8px 12px;
      align-items: end;
      padding: 12px;
    }
    .cs :global(.cs-row.cs-site > .cs-text) {
      grid-column: 1 / -1;
    }
    .cs :global(.cs-row.cs-folder),
    .cs :global(.cs-row.cs-folder.cs-noconvert) {
      grid-template-columns: minmax(0, 1fr);
      gap: 8px 12px;
      padding: 12px;
    }
    .cs-site > :global(.cs-text),
    .cs-cell {
      padding: 0;
    }
    /* Above the app's bar at the bottom of a phone. */
    .cs-savebar {
      bottom: calc(4rem + 16px);
    }
  }
  @media (max-width: 560px) {
    .cs :global(.cs-row) {
      grid-template-columns: minmax(0, 1fr);
    }
  }
</style>
