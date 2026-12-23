<script lang="ts">
  /**
   * @license BSD-3-Clause
   * Copyright (c) 2026, ッツ Reader Authors
   * All rights reserved.
   */

  /**
   * The Settings tab of /cleanup (WP20a). Everything is kept on the server: the Calibre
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
  import { createEventDispatcher, onMount, tick } from 'svelte';
  import { revealHash } from '$lib/setup/reveal-hash';
  import type {
    CleanupApi,
    CleanupSettings,
    CleanupStatus,
    SecretInfo,
    SecretName
  } from '$lib/cleanup/cleanup-api';
  import { confirmDestructive } from '$lib/confirm/confirm';
  import { removeCleanupSecretCopy } from '$lib/confirm/confirm-copy';
  import { formatWhen } from '$lib/notes/notes-format';
  import { SITE_NAMES } from '$lib/cleanup/stage4-text';
  import { DUP_FIELDS } from '$lib/cleanup/audio-dup-text';
  import { ONLINE_FIELDS, SITE_LABELS, foldersFromText } from '$lib/cleanup/audio-online-text';
  import type { AiStatus } from '$lib/cleanup/cleanup-api';

  /** A site's name on the page. */
  const siteName = (site: string) => SITE_NAMES[site] ?? SITE_LABELS[site] ?? site;
  /** Online sources in two tables: the book cleanup's sites, then the audiobook cleanup's. */
  $: siteGroups = settings?.fetch
    ? [
        {
          name: 'Books',
          sites: Object.keys(settings.fetch.sites).filter((s) => s in SITE_NAMES || s === 'sudachi')
        },
        {
          name: 'Audiobooks',
          sites: Object.keys(settings.fetch.sites).filter(
            (s) => !(s in SITE_NAMES) && s !== 'sudachi'
          )
        }
      ]
    : [];

  export let api: CleanupApi;
  export let libraries: CleanupStatus['libraries'] = [];
  /** The content server's libraries and the one in use (from the status). */
  export let calibre: CleanupStatus['calibre'] | null = null;

  const dispatch = createEventDispatcher<{ saved: void }>();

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
    saved = false;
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
    saved = false;
  }

  function moveInList(id: string, by: -1 | 1) {
    const at = libraryList.indexOf(id);
    const to = at + by;
    if (at < 0 || to < 0 || to >= libraryList.length) return;
    const next = [...libraryList];
    [next[at], next[to]] = [next[to], next[at]];
    libraryList = next;
    saved = false;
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

  async function load() {
    try {
      const answer = await api.settings();
      settings = answer.settings;
      secrets = answer.secrets;
      customTagsText = settings.customTags.join('\n');
      noRecordText = (settings.audiobooks?.noStoreRecordFolders ?? []).join('\n');
      titleBar = settings.gate.fieldPercent.title ?? '';
      serverLibrary = settings.calibreLibraryId;
      libraryList =
        settings.libraries ?? (settings.targetLibraryId ? [settings.targetLibraryId] : []);
      spreadKeepBoth = percentOf(settings.duplicates?.spreadKeepBoth);
      spreadIgnore = percentOf(settings.duplicates?.spreadIgnore);
      void loadAi();
      loadError = '';
      // A link from Settings › Setup names the part to show (#cleanup-set-<part>).
      await tick();
      revealHash();
    } catch (err) {
      loadError = (err as Error).message;
    }
  }

  function setSecretValue(name: SecretName, value: string) {
    secretValues = { ...secretValues, [name]: value };
    if (name === 'absApiKey') absKeyError = '';
    saved = false;
  }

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
                ...(settings.audiobooks.arrivalsTime !== undefined
                  ? {
                      arrivalsTime: settings.audiobooks.arrivalsTime,
                      arrivalsQuietStart: settings.audiobooks.arrivalsQuietStart,
                      arrivalsQuietEnd: settings.audiobooks.arrivalsQuietEnd,
                      arrivalsTimeZone: settings.audiobooks.arrivalsTimeZone ?? '',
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
                addBatchSize: Number(settings.arrivals.addBatchSize),
                addLeaseSeconds: Number(settings.arrivals.addLeaseSeconds)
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
      settings = answer.settings;
      titleBar = settings.gate.fieldPercent.title ?? '';
      spreadKeepBoth = percentOf(settings.duplicates?.spreadKeepBoth);
      spreadIgnore = percentOf(settings.duplicates?.spreadIgnore);
      secrets = answer.secrets;
      customTagsText = settings.customTags.join('\n');
      noRecordText = (settings.audiobooks?.noStoreRecordFolders ?? []).join('\n');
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
      saved = true;
      dispatch('saved');
    } catch (err) {
      saveError = (err as Error).message;
    } finally {
      saving = false;
    }
  }

  async function removeSecret(name: SecretName, label: string) {
    if (!(await confirmDestructive(removeCleanupSecretCopy(label)))) return;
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

  const field = 'flex flex-col gap-1 text-sm';
  const label = 'font-medium';
  const legend = 'mb-2 font-mincho text-lg font-bold';
</script>

{#if loadError}
  <p class="c-notice" role="alert">{loadError}</p>
{:else if settings && secrets}
  <form class="flex flex-col gap-10" on:submit|preventDefault={save} data-testid="cleanup-settings">
    <fieldset id="cleanup-set-content-server" class="grid min-w-0 grid-cols-1 gap-4 sm:grid-cols-2">
      <legend class={legend}>Calibre content server</legend>
      <label class="{field} sm:col-span-2">
        <span class={label}>Address</span>
        <input
          class="c-input"
          type="url"
          placeholder="http://192.168.1.5:8083"
          bind:value={settings.contentServerUrl}
          data-testid="cleanup-content-server"
        />
      </label>
      <label class={field}>
        <span class={label}>User</span>
        <input
          class="c-input"
          autocomplete="off"
          bind:value={settings.calibreUsername}
          data-testid="cleanup-username"
        />
      </label>
      <div class={field}>
        <label class={field}>
          <span class={label}>Password</span>
          <input
            class="c-input"
            type="password"
            autocomplete="new-password"
            placeholder={secrets.calibrePassword.set ? 'Saved; type a new one to change it' : ''}
            value={secretValues.calibrePassword}
            on:input={(e) => setSecretValue('calibrePassword', e.currentTarget.value)}
            data-testid="cleanup-secret-calibrePassword"
          />
        </label>
        <span
          class="flex flex-wrap items-center gap-x-2 text-c-muted"
          data-testid="cleanup-secret-state-calibrePassword"
        >
          {secretState(secrets.calibrePassword)}
          {#if secrets.calibrePassword.set}
            <button
              type="button"
              class="c-btn c-btn-ghost"
              on:click={() => removeSecret('calibrePassword', 'Calibre password')}>Remove</button
            >
          {/if}
        </span>
      </div>
      <p class="text-sm text-c-muted sm:col-span-2">
        The user needs permission to make changes (not read-only) in Calibre’s sharing settings.
      </p>
    </fieldset>

    {#if settings.audiobooks}
      <fieldset
        id="cleanup-set-audiobooks"
        class="grid min-w-0 grid-cols-1 gap-4 sm:grid-cols-2"
        data-testid="cleanup-audiobooks-settings"
      >
        <legend class={legend}>Audiobooks</legend>
        <label class="{field} sm:col-span-2">
          <span class={label}>Audiobookshelf address</span>
          <input
            class="c-input"
            type="url"
            placeholder="http://192.168.1.5:13378"
            bind:value={settings.audiobooks.absUrl}
            data-testid="cleanup-abs-url"
          />
        </label>
        <div class="{field} sm:col-span-2">
          <label class={field}>
            <span class={label}>Audiobookshelf API key</span>
            <input
              class="c-input"
              type="password"
              autocomplete="off"
              placeholder={secrets.absApiKey?.set ? 'Saved; type a new one to change it' : ''}
              value={secretValues.absApiKey}
              on:input={(e) => setSecretValue('absApiKey', e.currentTarget.value)}
              data-testid="cleanup-secret-absApiKey"
            />
          </label>
          <span
            class="flex flex-wrap items-center gap-x-2 text-c-muted"
            data-testid="cleanup-secret-state-absApiKey"
          >
            {secretState(secrets.absApiKey)}
            {#if secrets.absApiKey?.set}
              <button
                type="button"
                class="c-btn c-btn-ghost"
                on:click={() => removeSecret('absApiKey', 'Audiobookshelf API key')}>Remove</button
              >
            {/if}
          </span>
          {#if absKeyError}
            <span class="font-bold" role="alert" data-testid="cleanup-abs-key-error"
              >{absKeyError}</span
            >
          {/if}
          <span class="text-c-muted">
            Make the key in Audiobookshelf (Settings › API Keys) for an admin user, so every user’s
            listening progress can be read. Audiobookshelf is only read, never changed.
          </span>
        </div>
        <label class={field}>
          <span class={label}>Reading speed for comparing files (MB/s, 0 = no limit)</span>
          <input
            class="c-input"
            type="number"
            min="0"
            step="1"
            bind:value={settings.audiobooks.readMbPerSecond}
            data-testid="cleanup-audio-read-mbps"
          />
        </label>
        <label class={field}>
          <span class={label}>Files checked at the same time</span>
          <input
            class="c-input"
            type="number"
            min="1"
            max="16"
            step="1"
            bind:value={settings.audiobooks.healthWorkers}
            data-testid="cleanup-audio-workers"
          />
        </label>
        <label class={field}>
          <span class={label}>Seconds played at the start and the end of each file</span>
          <input
            class="c-input"
            type="number"
            min="1"
            step="1"
            bind:value={settings.audiobooks.decodeSeconds}
          />
        </label>
        <label class={field}>
          <span class={label}>Time limit for checking one file (s)</span>
          <input
            class="c-input"
            type="number"
            min="5"
            step="1"
            bind:value={settings.audiobooks.toolTimeoutSeconds}
          />
        </label>
        <label class={field}>
          <span class={label}>Copies in one folder: each file at least (minutes)</span>
          <input
            class="c-input"
            type="number"
            min="0"
            step="1"
            bind:value={settings.audiobooks.copyHintMinMinutes}
          />
        </label>
        <label class={field}>
          <span class={label}>Copies in one folder: lengths within (%)</span>
          <input
            class="c-input"
            type="number"
            min="0"
            step="0.5"
            bind:value={settings.audiobooks.copyHintPercent}
          />
        </label>
        <label class={field}>
          <span class={label}>Audiobookshelf time limit (s)</span>
          <input
            class="c-input"
            type="number"
            min="1"
            step="1"
            bind:value={settings.audiobooks.absTimeoutSeconds}
          />
        </label>
        {#if settings.audiobooks.dupSameScore !== undefined}
          <p class="text-c-muted sm:col-span-2" data-testid="cleanup-audio-dup-settings">
            Same recording (stage 3). The line and the length limits were set from the labeled
            pairs; a change compares again from what was already heard (nothing is read twice).
          </p>
          {#each DUP_FIELDS as d (d.key)}
            <label class={field}>
              <span class={label}>{d.label}</span>
              <input
                class="c-input"
                type="number"
                min={d.min}
                max={d.max}
                step={d.step}
                bind:value={settings.audiobooks[d.key]}
                data-testid="cleanup-audio-{d.key}"
              />
            </label>
          {/each}
          {#if settings.audiobooks.onlineRuntimeMinutes !== undefined}
            <p class="text-c-muted sm:col-span-2" data-testid="cleanup-audio-online-settings">
              Online sources (stage 4). A store record matches only when the title, the author (when
              the names or tags give one), the printed volume and the length all agree; a change
              decides again from the answers already fetched (nothing is asked twice).
            </p>
            {#each ONLINE_FIELDS as d (d.key)}
              <label class={field}>
                <span class={label}>{d.label}</span>
                <input
                  class="c-input"
                  type="number"
                  min={d.min}
                  max={d.max}
                  step={d.step}
                  bind:value={settings.audiobooks[d.key]}
                  data-testid="cleanup-audio-{d.key}"
                />
              </label>
            {/each}
            <label class="{field} sm:col-span-2">
              <span class={label}
                >Folders with no store record (radio clips; one per line, under the torrents)</span
              >
              <textarea
                class="c-input"
                rows="2"
                bind:value={noRecordText}
                data-testid="cleanup-audio-no-record-folders"
              />
            </label>
          {/if}
          {#if settings.audiobooks.multiNarratorMin !== undefined}
            <p class="text-c-muted sm:col-span-2" data-testid="cleanup-audio-meta-settings">
              Metadata (stage 5). A change decides again from the answers already given (the models
              are not asked again).
            </p>
            <label class={field}>
              <span class={label}>複数ナレーター from (narrators)</span>
              <input
                class="c-input"
                type="number"
                min="2"
                max="20"
                step="1"
                bind:value={settings.audiobooks.multiNarratorMin}
                data-testid="cleanup-audio-multiNarratorMin"
              />
            </label>
            {#if settings.gate.audiobookMetaPercent !== undefined}
              <label class={field}>
                <span class={label}>Metadata: bar per field on the labeled books (%)</span>
                <input
                  class="c-input"
                  type="number"
                  min="50"
                  max="100"
                  step="0.5"
                  bind:value={settings.gate.audiobookMetaPercent}
                  data-testid="cleanup-audio-meta-percent"
                />
              </label>
            {/if}
          {/if}
          {#if settings.audiobooks.arrivalsTime !== undefined}
            <p class="text-c-muted sm:col-span-2" data-testid="cleanup-audio-arrivals-settings">
              New arrivals (stage 7). Once a day at this time, never inside the backup window (the
              nightly appdata backup stops the server at 00:00 NAS time). The times are in the time
              zone below (blank: the server's, which is UTC when its container has no TZ). A file
              counts once it hasn't changed for the minutes below.
            </p>
            <label class={field}>
              <span class={label}>Time of the daily run</span>
              <input
                class="c-input"
                type="time"
                bind:value={settings.audiobooks.arrivalsTime}
                data-testid="cleanup-audio-arrivalsTime"
              />
            </label>
            <label class={field}>
              <span class={label}>A file counts once unchanged for (minutes)</span>
              <input
                class="c-input"
                type="number"
                min="0"
                max="10080"
                step="1"
                bind:value={settings.audiobooks.arrivalsSettleMinutes}
                data-testid="cleanup-audio-arrivalsSettleMinutes"
              />
            </label>
            <label class={field}>
              <span class={label}>No run from (backup window)</span>
              <input
                class="c-input"
                type="time"
                bind:value={settings.audiobooks.arrivalsQuietStart}
                data-testid="cleanup-audio-arrivalsQuietStart"
              />
            </label>
            <label class={field}>
              <span class={label}>No run until</span>
              <input
                class="c-input"
                type="time"
                bind:value={settings.audiobooks.arrivalsQuietEnd}
                data-testid="cleanup-audio-arrivalsQuietEnd"
              />
            </label>
            <label class={field}>
              <span class={label}>Time zone of these times (blank: the server's)</span>
              <input
                class="c-input"
                type="text"
                placeholder="America/Los_Angeles"
                bind:value={settings.audiobooks.arrivalsTimeZone}
                data-testid="cleanup-audio-arrivalsTimeZone"
              />
            </label>
            <label class={field}>
              <span class={label}>Wait for Audiobookshelf to show a new book (minutes)</span>
              <input
                class="c-input"
                type="number"
                min="0"
                max="1440"
                step="1"
                bind:value={settings.audiobooks.arrivalsAbsWaitMinutes}
                data-testid="cleanup-audio-arrivalsAbsWaitMinutes"
              />
            </label>
            <label class={field}>
              <span class={label}>Seconds to unpack one archive entry</span>
              <input
                class="c-input"
                type="number"
                min="60"
                max="86400"
                step="1"
                bind:value={settings.audiobooks.extractLeaseSeconds}
                data-testid="cleanup-audio-extractLeaseSeconds"
              />
            </label>
            <label class="flex items-start gap-2 text-sm sm:col-span-2">
              <input
                type="checkbox"
                class="mt-1"
                bind:checked={settings.audiobooks.arrivalsAbsNudge}
                data-testid="cleanup-audio-arrivalsAbsNudge"
              />
              <span
                >Tell Audiobookshelf about a new book it doesn't show yet
                <span class="block text-c-muted"
                  >After the wait above, the run tells Audiobookshelf "look at this new folder"
                  (like pressing scan for that one folder; no Audiobookshelf setting is changed).
                  Off: the report lists the books it doesn't show, and you press Scan in
                  Audiobookshelf.</span
                ></span
              >
            </label>
            <label class="flex flex-col gap-1">
              <span class="font-medium">Changes to books already in the library</span>
              <select
                class="c-input w-full min-w-0"
                bind:value={settings.audiobooks.libraryChanges}
                data-testid="cleanup-audio-libraryChanges"
              >
                <option value="off">Off</option>
                <option value="analyse">Preview</option>
                <option value="on">On</option>
              </select>
              <span class="text-c-muted"
                >After the new arrivals, each daily run compares every book in the library with its
                decisions now: new values go into its metadata.json (fields you edited in
                Audiobookshelf stay yours), a book moves when its author, series, volume or title
                changes, and files the reader wrote get their original name under the torrents.
                Preview lists every change; On makes them, while stage 7 is On too.</span
              >
            </label>
            <label class="flex flex-col gap-1">
              <span class="font-medium">Changes to books already in the English library</span>
              <select
                class="c-input w-full min-w-0"
                bind:value={settings.audiobooks.libraryChangesEn}
                data-testid="cleanup-audio-libraryChangesEn"
              >
                <option value="off">Off</option>
                <option value="analyse">Preview</option>
                <option value="on">On</option>
              </select>
              <span class="text-c-muted"
                >The same for the English library (media/audiobooks/english), with its own setting:
                Preview until you switch it On.</span
              >
            </label>
            <label class={field}>
              <span class={label}
                >Seconds after Audiobookshelf’s scan that its rewrite of metadata.json may come</span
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
              <span class="text-c-muted"
                >A value in a book’s metadata.json that differs from the cleanup’s counts as
                Audiobookshelf’s own (its form of the value, or an older value it kept) only when
                the file last changed this soon after Audiobookshelf scanned the book; otherwise it
                counts as yours and is never overwritten.</span
              >
            </label>
          {/if}
          {#if settings.gate.audiobookPairsFile !== undefined}
            <label class="{field} sm:col-span-2">
              <span class={label}
                >Labeled audiobook pairs file (empty = reference-sample/audio/labels.json)</span
              >
              <input
                class="c-input"
                placeholder="/db/cleanup/reference-sample/audio/labels.json"
                bind:value={settings.gate.audiobookPairsFile}
                data-testid="cleanup-audio-pairs-file"
              />
            </label>
          {/if}
        {/if}
      </fieldset>
    {/if}

    {#if settings.fetch}
      <fieldset
        id="cleanup-set-fetch"
        class="grid min-w-0 grid-cols-1 gap-4 sm:grid-cols-2"
        data-testid="cleanup-fetch-settings"
      >
        <legend class={legend}>Online sources (stage 4)</legend>
        <p class="text-sm text-c-muted sm:col-span-2">
          The fetch container asks each site at most once per its seconds (from the start of one
          request to the next), with at most its number of requests at once (a site that takes a
          second to answer can't go faster than a request a second with one at a time). When Amazon
          refuses (a bot check page, or HTTP 503 or 429), the request is never pushed through: every
          Amazon request waits, longer each time it refuses again, and is asked again.
        </p>
        <div class="flex flex-col gap-4 sm:col-span-2">
          {#each siteGroups as g (g.name)}
            {#if g.sites.length}
              <table
                class="w-full max-w-xl table-fixed text-sm"
                data-testid="cleanup-fetch-table-{g.name.toLowerCase()}"
              >
                <caption class="pb-1 text-left font-medium">{g.name}</caption>
                <colgroup>
                  <col />
                  <col class="w-10" />
                  <col class="w-24" />
                  <col class="w-20" />
                </colgroup>
                <thead>
                  <tr class="text-left text-xs text-c-muted">
                    <th class="py-1 pr-2 font-normal">Site</th>
                    <th class="py-1 pr-2 font-normal">On</th>
                    <th class="py-1 pr-2 font-normal">Seconds between requests</th>
                    <th class="py-1 font-normal">Requests at once</th>
                  </tr>
                </thead>
                <tbody>
                  {#each g.sites as site (site)}
                    <tr
                      class="border-t"
                      style="border-color: var(--c-line)"
                      data-testid="cleanup-fetch-site-{site}"
                    >
                      <td class="py-1 pr-2">{siteName(site)}</td>
                      <td class="py-1 pr-2">
                        <input
                          type="checkbox"
                          class="h-5 w-5"
                          aria-label="{siteName(site)} on"
                          bind:checked={settings.fetch.sites[site].enabled}
                        />
                      </td>
                      <td class="py-1 pr-2">
                        {#if site === 'sudachi'}
                          <span class="text-c-muted" title="Runs inside the fetch container">–</span
                          >
                        {:else}
                          <input
                            class="c-input w-20"
                            type="number"
                            min="0.25"
                            step="any"
                            aria-label="{siteName(site)}: seconds between requests"
                            bind:value={settings.fetch.sites[site].intervalSeconds}
                            data-testid="cleanup-fetch-interval-{site}"
                          />
                        {/if}
                      </td>
                      <td class="py-1">
                        <input
                          class="c-input w-16"
                          type="number"
                          min="1"
                          max="4"
                          step="1"
                          aria-label="{siteName(site)}: requests at once"
                          bind:value={settings.fetch.sites[site].inFlight}
                          data-testid="cleanup-fetch-inflight-{site}"
                        />
                      </td>
                    </tr>
                  {/each}
                </tbody>
              </table>
            {/if}
          {/each}
        </div>
        <label class="{field} min-w-0">
          <span class={label}>Amazon product pages and searches</span>
          <select class="c-input w-full min-w-0" bind:value={settings.fetch.amazonPace}>
            <option value="trial"
              >Measure both on the labeled books (shared first, then separate)</option
            >
            <option value="shared">One shared slot (the reference run's rate)</option>
            <option value="separate">Each at its own pace</option>
          </select>
        </label>
        <label class={field}>
          <span class={label}>First wait after Amazon refuses (s)</span>
          <input
            class="c-input"
            type="number"
            min="10"
            step="1"
            bind:value={settings.fetch.challengeBackoffSeconds}
          />
        </label>
        <label class={field}>
          <span class={label}>Longest wait (s)</span>
          <input
            class="c-input"
            type="number"
            min="10"
            step="1"
            bind:value={settings.fetch.challengeBackoffMaxSeconds}
          />
        </label>
        <label class={field}>
          <span class={label}>Pause after refusals in a row</span>
          <input
            class="c-input"
            type="number"
            min="1"
            step="1"
            bind:value={settings.fetch.challengePauseAfter}
          />
        </label>
        <label class={field}>
          <span class={label}>Slow Amazon down above this share of refusals (%)</span>
          <input
            class="c-input"
            type="number"
            min="0"
            step="1"
            bind:value={settings.fetch.slowDownPercent}
          />
        </label>
        <label class={field}>
          <span class={label}>… over the last (requests)</span>
          <input
            class="c-input"
            type="number"
            min="10"
            step="1"
            bind:value={settings.fetch.slowDownWindow}
          />
        </label>
        <label class={field}>
          <span class={label}>Ask a failed request again after (s, doubling)</span>
          <input
            class="c-input"
            type="number"
            min="1"
            step="1"
            bind:value={settings.fetch.retrySeconds}
          />
        </label>
        <label class={field}>
          <span class={label}>Give a request up after (attempts)</span>
          <input
            class="c-input"
            type="number"
            min="1"
            step="1"
            bind:value={settings.fetch.maxAttempts}
          />
        </label>
        <label class={field}>
          <span class={label}>Time limit for one request (s)</span>
          <input
            class="c-input"
            type="number"
            min="5"
            step="1"
            bind:value={settings.fetch.requestTimeoutSeconds}
          />
        </label>
        <label class={field}>
          <span class={label}>Names per NDL query</span>
          <input
            class="c-input"
            type="number"
            min="1"
            step="1"
            bind:value={settings.fetch.ndlNamesPerQuery}
          />
        </label>
        <label class={field}>
          <span class={label}>NDL's daily outage starts (Japan time, HH:MM)</span>
          <input class="c-input" type="text" bind:value={settings.fetch.ndlOutageStartJst} />
        </label>
        <label class={field}>
          <span class={label}>… and lasts (minutes)</span>
          <input
            class="c-input"
            type="number"
            min="0"
            step="1"
            bind:value={settings.fetch.ndlOutageMinutes}
          />
        </label>
        <label class={field}>
          <span class={label}>Read Natively’s list again after (days)</span>
          <input
            class="c-input"
            type="number"
            min="1"
            step="1"
            bind:value={settings.fetch.nativelyRereadDays}
          />
        </label>
        <label class={field}>
          <span class={label}>A file cover is small below (px)</span>
          <input
            class="c-input"
            type="number"
            min="100"
            step="1"
            bind:value={settings.fetch.smallCoverPx}
          />
        </label>
        <label class={field}>
          <span class={label}>Pages of an author’s 読書メーター listings read (20 a page)</span>
          <input
            class="c-input"
            type="number"
            min="1"
            max="50"
            step="1"
            bind:value={settings.fetch.bookmeterAuthorPages}
          />
        </label>
        <label class={field}>
          <span class={label}
            >Ask 読書メーター again for books without a link after (days; 0 = never)</span
          >
          <input
            class="c-input"
            type="number"
            min="0"
            max="3650"
            step="1"
            bind:value={settings.fetch.bookmeterReaskDays}
          />
        </label>
        <label class={field}>
          <span class={label}>Take in their answers every (minutes; 0 = as they come)</span>
          <input
            class="c-input"
            type="number"
            min="0"
            max="1440"
            step="1"
            bind:value={settings.fetch.bookmeterReaskAnswersMinutes}
          />
        </label>
        <label class="flex items-start gap-2 text-sm sm:col-span-2">
          <input type="checkbox" class="mt-1" bind:checked={settings.fetch.bookmeterReaskHold} />
          <span
            >Hold the links the first look again finds
            <span class="block text-c-muted"
              >The first look asks again for every book whose stored search found no match; the
              links it finds wait, unwritten, until this is switched off. A link is only ever
              written on its own when it is proven the book's (its store list names the book's own
              BOOK☆WALKER id, ISBN or Amazon id, or it has the book's title and author and adds
              nothing but the 読書メーター link); any other waits for a review, on or off.</span
            ></span
          >
        </label>
      </fieldset>
    {/if}

    {#if settings.arrivals}
      <fieldset
        id="cleanup-set-arrivals"
        class="grid min-w-0 grid-cols-1 gap-4 sm:grid-cols-2"
        data-testid="cleanup-arrivals-settings"
      >
        <legend class={legend}>New arrivals (books)</legend>
        <p class="text-c-muted sm:col-span-2">
          Source folders whose EPUBs are added to Calibre (under the server's source folders mount,
          e.g. books/japanese). Changing a folder makes it a new one: its first run is a Preview
          again. Only Japanese rules exist, so every folder is treated as Japanese; stages 1-5 run
          in the library the cleanup cleans (another library waits for the English follow-up).
        </p>
        {#each settings.arrivals.pairs as pair, i (pair.id)}
          <div
            class="flex min-w-0 flex-wrap items-end gap-2 sm:col-span-2"
            data-testid="cleanup-arrivals-pair"
          >
            <label class="{field} min-w-0 flex-1">
              <span class={label}>Source folder</span>
              <input
                class="c-input"
                type="text"
                placeholder="books/japanese"
                bind:value={pair.source}
                data-testid="cleanup-arrivals-source"
              />
            </label>
            <label class="{field} min-w-0 flex-1">
              <span class={label}>Calibre library</span>
              <select class="c-input w-full min-w-0" bind:value={pair.libraryId}>
                {#each libraries.filter((l) => l.rules.arrivals || l.id === pair.libraryId) as lib (lib.id)}
                  <option value={lib.id}>{lib.name} ({lib.folder || 'root'})</option>
                {/each}
              </select>
            </label>
            {#if settings.convert}
              <!-- Manga part C: picture folders, picture archives, mokuro and Kindle files. -->
              <label
                class="flex items-center gap-2"
                title="Picture folders, picture archives, mokuro volumes and Kindle files become EPUBs before they are compared and added"
              >
                <input
                  type="checkbox"
                  checked={pair.convert === true}
                  data-testid="cleanup-arrivals-convert"
                  on:change={(e) => {
                    if (!settings?.arrivals) return;
                    const on = e.currentTarget.checked;
                    settings = {
                      ...settings,
                      arrivals: {
                        ...settings.arrivals,
                        pairs: settings.arrivals.pairs.map((x, j) =>
                          j === i ? { ...x, convert: on } : x
                        )
                      }
                    };
                  }}
                />
                <span>Convert picture books</span>
              </label>
            {/if}
            <button
              type="button"
              class="c-btn c-btn-ghost"
              on:click={() => {
                if (settings?.arrivals)
                  settings = {
                    ...settings,
                    arrivals: {
                      ...settings.arrivals,
                      pairs: settings.arrivals.pairs.filter((_, j) => j !== i)
                    }
                  };
              }}>Remove</button
            >
          </div>
        {/each}
        <div class="sm:col-span-2">
          <button
            type="button"
            class="c-btn c-btn-secondary c-btn-sm"
            data-testid="cleanup-arrivals-add-pair"
            on:click={() => {
              if (!settings?.arrivals) return;
              const lib =
                libraryList.find((id) => libraries.find((l) => l.id === id)?.rules.arrivals) ?? '';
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
            }}>Add a source folder</button
          >
        </div>
        <label class={field}>
          <span class={label}>Time of the daily run</span>
          <input
            class="c-input"
            type="time"
            bind:value={settings.arrivals.time}
            data-testid="cleanup-arrivals-time"
          />
        </label>
        <label class={field}>
          <span class={label}>Time zone of these times (blank: the server's)</span>
          <input
            class="c-input"
            type="text"
            placeholder="America/Los_Angeles"
            bind:value={settings.arrivals.timeZone}
            data-testid="cleanup-arrivals-timeZone"
          />
        </label>
        <label class={field}>
          <span class={label}>No run from (backup window)</span>
          <input class="c-input" type="time" bind:value={settings.arrivals.quietStart} />
        </label>
        <label class={field}>
          <span class={label}>No run until</span>
          <input class="c-input" type="time" bind:value={settings.arrivals.quietEnd} />
        </label>
        <label class={field}>
          <span class={label}>A file counts once unchanged for (minutes)</span>
          <input
            class="c-input"
            type="number"
            min="0"
            max="10080"
            step="1"
            bind:value={settings.arrivals.settleMinutes}
            data-testid="cleanup-arrivals-settle"
          />
        </label>
        <label class={field}>
          <span class={label}>A book added in Calibre waits until unchanged for (minutes)</span>
          <input
            class="c-input"
            type="number"
            min="0"
            max="10080"
            step="1"
            bind:value={settings.arrivals.handCheckMinutes}
          />
        </label>
        <label class={field}>
          <span class={label}>Books added per batch</span>
          <input
            class="c-input"
            type="number"
            min="1"
            max="500"
            step="1"
            bind:value={settings.arrivals.addBatchSize}
          />
        </label>
        <label class={field}>
          <span class={label}>Seconds per add batch</span>
          <input
            class="c-input"
            type="number"
            min="30"
            max="3600"
            step="1"
            bind:value={settings.arrivals.addLeaseSeconds}
          />
        </label>
        {#if settings.convert}
          <!-- Manga part C: folders that convert picture books (the switch beside each folder). -->
          <label class={field}>
            <span class={label}>A picture book has at least (pictures)</span>
            <input
              class="c-input"
              type="number"
              min="1"
              max="10000"
              step="1"
              bind:value={settings.convert.minPages}
              data-testid="cleanup-convert-min-pages"
            />
          </label>
          <label class={field}>
            <span class={label}>Converted books waiting, at most (GB)</span>
            <input
              class="c-input"
              type="number"
              min="1"
              max="100000"
              step="1"
              bind:value={settings.convert.cacheMaxGB}
            />
          </label>
        {/if}
      </fieldset>
    {/if}

    {#if settings.epubFollow}
      <!-- epub-follow/follow.ts: Calibre's values written into converted books' EPUBs. -->
      <fieldset
        id="cleanup-set-epub-follow"
        class="grid min-w-0 grid-cols-1 gap-4 sm:grid-cols-2"
        data-testid="cleanup-epub-follow"
      >
        <legend class={legend}>Converted EPUBs follow Calibre</legend>
        <p class="text-c-muted sm:col-span-2">
          When a converted book’s title, authors, series, language or cover changes in Calibre, its
          EPUB is written again once the book has had no other change for a while (several changes,
          one write).
        </p>
        <label class={field}>
          <span class={label}>Write after the last change (minutes)</span>
          <input
            class="c-input"
            type="number"
            min="0"
            max="1440"
            step="1"
            bind:value={settings.epubFollow.quietMinutes}
          />
        </label>
        <label class={field}>
          <span class={label}>Hand a book out again when not answered for (minutes)</span>
          <input
            class="c-input"
            type="number"
            min="5"
            max="240"
            step="1"
            bind:value={settings.epubFollow.leaseMinutes}
          />
        </label>
      </fieldset>
    {/if}

    {#if settings.disk}
      <!-- disk1-paced-deletes.md: every bulk delete on disk1 goes at the pool's pace. -->
      <fieldset
        id="cleanup-set-disk"
        class="grid min-w-0 grid-cols-1 gap-4 sm:grid-cols-2"
        data-testid="cleanup-disk"
      >
        <legend class={legend}>Deleting on disk1</legend>
        <p class="text-c-muted sm:col-span-2">
          Large deletions (an old audiobook library, Calibre’s trash) go a few GB at a time. After
          each batch the pool must finish writing it; nothing is deleted while a parity check runs
          or while the pool’s writes are slow.
        </p>
        <label class={field}>
          <span class={label}>ZFS pool of the deleted folders</span>
          <input class="c-input" type="text" bind:value={settings.disk.pool} />
        </label>
        <label class={field}>
          <span class={label}>Freed per batch, at most (GB)</span>
          <input
            class="c-input"
            type="number"
            min="0.1"
            max="20"
            step="0.1"
            bind:value={settings.disk.deleteBatchGb}
            data-testid="cleanup-disk-batch-gb"
          />
        </label>
        <label class={field}>
          <span class={label}>A write counts as slow after (seconds)</span>
          <input
            class="c-input"
            type="number"
            min="1"
            max="120"
            step="1"
            bind:value={settings.disk.slowSyncSeconds}
          />
        </label>
        <label class={field}>
          <span class={label}>Writes the pool finishes after each batch</span>
          <input
            class="c-input"
            type="number"
            min="1"
            max="10"
            step="1"
            bind:value={settings.disk.commitGroups}
          />
        </label>
        <label class={field}>
          <span class={label}>Calibre’s trash: delete removed books after (days)</span>
          <input
            class="c-input"
            type="number"
            min="7"
            max="365"
            step="1"
            bind:value={settings.disk.trashKeepDays}
          />
        </label>
        <label class={field}>
          <span class={label}>Calibre’s trash: list it again after (hours)</span>
          <input
            class="c-input"
            type="number"
            min="1"
            max="168"
            step="1"
            bind:value={settings.disk.trashListHours}
          />
        </label>
        {#if settings.disk.quarantineKeepDays !== undefined}
          <label class={field}>
            <span class={label}>Cleanup quarantine: delete a batch’s folder after (days)</span>
            <input
              class="c-input"
              type="number"
              min="7"
              max="3650"
              step="1"
              bind:value={settings.disk.quarantineKeepDays}
            />
          </label>
        {/if}
      </fieldset>
    {/if}

    <fieldset id="cleanup-set-library" class="grid min-w-0 grid-cols-1 gap-4 sm:grid-cols-2">
      <legend class={legend}>Library</legend>
      <div class="{field} sm:col-span-2" data-testid="cleanup-libraries">
        <span class={label}>Libraries the cleanup works on (the first is the default)</span>
        <ul class="flex flex-col gap-1">
          {#each libraryRows as lib, i (lib.id)}
            <li
              class="flex flex-wrap items-center gap-2"
              data-testid="cleanup-library-{lib.folder}"
            >
              <label
                class="flex min-h-[3rem] min-w-0 flex-1 items-center gap-2"
                title={cannotAdd(lib, libraryList) ?? ''}
              >
                <input
                  type="checkbox"
                  checked={libraryList.includes(lib.id)}
                  disabled={!!cannotAdd(lib, libraryList)}
                  on:change={(e) => setInList(lib.id, e.currentTarget.checked)}
                />
                <span class="min-w-0">
                  <span class="font-bold">{lib.name}</span>
                  <span class="text-c-muted"
                    >({lib.folder || 'root'}) · {languageName(lib.language)}</span
                  >
                  {#if libraryList.includes(lib.id) && i === 0}<span class="c-chip c-chip-sm"
                      >default</span
                    >{/if}
                  {#if cannotAdd(lib, libraryList)}<span class="block text-xs text-c-muted"
                      >{cannotAdd(lib, libraryList)}</span
                    >
                  {:else if lib.rules.note && lib.rules.stages.length > 1}<span
                      class="block text-xs text-c-muted"
                      >Stages {lib.rules.stages.join(', ')}{lib.rules.arrivals
                        ? ' and new arrivals'
                        : ''}: no rules for the other stages of {languageName(lib.language)} books yet</span
                    >
                  {:else if lib.rules.note}<span class="block text-xs text-c-muted"
                      >Only stage 1 (identical files) and the safety checks: no rules for {languageName(
                        lib.language
                      )} books yet</span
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
        <span class="text-xs text-c-muted"
          >A library taken off the list keeps everything the cleanup did and found there.</span
        >
      </div>
      <div class={field} data-testid="cleanup-server-library">
        <span class={label}>On the content server</span>
        {#if needsServerLibrary && calibre}
          <select
            class="c-input w-full min-w-0"
            bind:value={serverLibrary}
            data-testid="cleanup-library-id"
          >
            <option value="">Choose…</option>
            {#each calibre.libraries as id (id)}
              <option value={id}>{id}</option>
            {/each}
          </select>
        {:else if calibre?.id}
          <span class="flex min-h-[3rem] items-center">
            {calibre.id}{calibre.auto ? ' (found automatically)' : ''}
          </span>
        {:else}
          <span class="flex min-h-[3rem] items-center text-c-muted">
            Found automatically once the sidecar has reached the content server.
          </span>
        {/if}
      </div>
    </fieldset>

    <fieldset id="cleanup-set-tags" class="grid min-w-0 grid-cols-1 gap-4 sm:grid-cols-2">
      <legend class={legend}>Your tags</legend>
      <label class="{field} sm:col-span-2">
        <span class={label}
          >Your own Calibre tags (one per line, * at the end matches any ending)</span
        >
        <textarea
          class="c-input min-h-[8rem] py-2"
          bind:value={customTagsText}
          data-testid="cleanup-tags"
        ></textarea>
        <span class="text-c-muted"
          >Of identical copies, the one with more of these tags stays; the removed copy’s tags from
          this list are added to it.</span
        >
      </label>
    </fieldset>

    <fieldset
      id="cleanup-set-pacing"
      class="grid min-w-0 grid-cols-1 gap-4 sm:grid-cols-2"
      data-testid="cleanup-pacing"
    >
      <legend class={legend}>Pace (all stages)</legend>
      <label class={field}>
        <span class={label}>Reading speed for book files (MB/s, 0 = no limit)</span>
        <input
          class="c-input"
          type="number"
          min="0"
          step="1"
          bind:value={settings.pacing.readMbPerSecond}
        />
      </label>
      <label class={field}>
        <span class={label}>Pause between two changes in Calibre (seconds)</span>
        <input
          class="c-input"
          type="number"
          min="0"
          step="0.1"
          bind:value={settings.pacing.itemDelaySeconds}
          data-testid="cleanup-item-delay"
        />
      </label>
      <label class={field}>
        <span class={label}>Changes per batch (copies or books, at most 500)</span>
        <input
          class="c-input"
          type="number"
          min="1"
          max="500"
          step="1"
          bind:value={settings.pacing.batchSize}
          data-testid="cleanup-batch-size"
        />
      </label>
      <label class={field}>
        <span class={label}>Largest batch (% of the library)</span>
        <input
          class="c-input"
          type="number"
          min="0.1"
          max="10"
          step="0.1"
          bind:value={settings.pacing.maxBatchPercent}
        />
      </label>
      <label class={field}>
        <span class={label}>Books looked up in Calibre at once</span>
        <input
          class="c-input"
          type="number"
          min="1"
          max="100"
          step="1"
          bind:value={settings.pacing.lookupChunk}
        />
      </label>
      <label class={field}>
        <span class={label}>Book files checked at once (stage 2)</span>
        <input
          class="c-input"
          type="number"
          min="1"
          max="64"
          step="1"
          bind:value={settings.pacing.checkFilesAtOnce}
        />
      </label>
      <label class={field}>
        <span class={label}
          >New arrivals wait while the server is slow to answer by more than (ms, 0 = never)</span
        >
        <input
          class="c-input"
          type="number"
          min="0"
          max="60000"
          step="50"
          bind:value={settings.pacing.pauseAtLagMs}
        />
      </label>
    </fieldset>

    <fieldset
      id="cleanup-set-checks"
      class="grid min-w-0 grid-cols-1 gap-4 sm:grid-cols-2"
      data-testid="cleanup-checks"
    >
      <legend class={legend}>Checks (all stages)</legend>
      <label class={field}>
        <span class={label}>A field must be right on the labeled books at least (%)</span>
        <input
          class="c-input"
          type="number"
          min="50"
          max="100"
          step="0.5"
          bind:value={settings.gate.defaultPercent}
        />
      </label>
      <label class={field}>
        <span class={label}>Titles: at least (%, empty = as above)</span>
        <input
          class="c-input"
          type="number"
          min="50"
          max="100"
          step="0.5"
          bind:value={titleBar}
          data-testid="cleanup-title-bar"
        />
      </label>
      <label class={field}>
        <span class={label}>Titles: better than Calibre’s by at least (points)</span>
        <input
          class="c-input"
          type="number"
          min="0"
          max="100"
          step="1"
          bind:value={settings.gate.marginPoints}
        />
      </label>
      <label class={field}>
        <span class={label}>Check a group only from this many labeled books</span>
        <input
          class="c-input"
          type="number"
          min="1"
          max="800"
          step="1"
          bind:value={settings.gate.minBooks}
        />
      </label>
      <label class={field}>
        <span class={label}>Pause a field when its share for review is higher by (points)</span>
        <input
          class="c-input"
          type="number"
          min="0"
          max="100"
          step="1"
          bind:value={settings.reviewAlarmPercent}
        />
      </label>
      <label class={field}>
        <span class={label}>Pause when this share of a batch changed in Calibre (%)</span>
        <input
          class="c-input"
          type="number"
          min="0"
          max="100"
          step="1"
          data-testid="cleanup-changed-pause"
          bind:value={settings.libraryChangedPausePercent}
        />
      </label>
      <label class={field}>
        <span class={label}
          >Pause only when more than this share of a batch failed (%, 0 = any failure)</span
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
      </label>
      <label class="{field} sm:col-span-2">
        <span class={label}
          >Labeled books file (empty = the one in the reader’s database folder)</span
        >
        <input
          class="c-input"
          placeholder="/db/cleanup/reference-sample/gold800.json"
          bind:value={settings.gate.labeledBooksFile}
        />
      </label>
    </fieldset>

    <fieldset
      id="cleanup-set-covers"
      class="grid min-w-0 grid-cols-1 gap-4 sm:grid-cols-2"
      data-testid="cleanup-covers"
    >
      <legend class={legend}>Covers</legend>
      <label class={field}>
        <span class={label}>Covers passed on unchanged up to (MB)</span>
        <input
          class="c-input"
          type="number"
          min="1"
          max="32"
          step="1"
          bind:value={settings.covers.maxMb}
        />
      </label>
      <label class={field}>
        <span class={label}>Longest cover side, larger ones are scaled down (px)</span>
        <input
          class="c-input"
          type="number"
          min="500"
          max="20000"
          step="1"
          bind:value={settings.covers.maxSide}
        />
      </label>
      <label class={field}>
        <span class={label}>Same cover picture up to this difference (0-32)</span>
        <input
          class="c-input"
          type="number"
          min="0"
          max="32"
          step="1"
          bind:value={settings.covers.sameDistance}
        />
      </label>
      <label class={field}>
        <span class={label}>The file’s cover counts as larger by (%)</span>
        <input
          class="c-input"
          type="number"
          min="0"
          max="500"
          step="1"
          bind:value={settings.covers.largerPercent}
        />
      </label>
      <label class={field}>
        <span class={label}>A picture is a blank page below this entropy (0-8)</span>
        <input
          class="c-input"
          type="number"
          min="0"
          max="8"
          step="0.1"
          bind:value={settings.covers.blankEntropy}
        />
      </label>
    </fieldset>

    {#if settings.duplicates}
      <fieldset
        id="cleanup-set-duplicates"
        class="grid min-w-0 grid-cols-1 gap-4 sm:grid-cols-2"
        data-testid="cleanup-duplicates"
      >
        <legend class={legend}>Same text in other files (stage 3)</legend>
        <label class={field}>
          <span class={label}>Same text when both copies share at least (0-1)</span>
          <input
            class="c-input"
            type="number"
            min="0"
            max="1"
            step="0.01"
            bind:value={settings.duplicates.bothWays}
          />
        </label>
        {#if settings.duplicates.bothWaysWords !== undefined}
          <label class={field}>
            <span class={label}>Same text both ways in English libraries from (0-1)</span>
            <input
              class="c-input"
              type="number"
              min="0"
              max="1"
              step="0.01"
              bind:value={settings.duplicates.bothWaysWords}
            />
          </label>
        {/if}
        <label class={field}>
          <span class={label}>One copy holds the other from (0-1)</span>
          <input
            class="c-input"
            type="number"
            min="0"
            max="1"
            step="0.01"
            bind:value={settings.duplicates.superset}
          />
        </label>
        <label class={field}>
          <span class={label}>Different books below (0-1)</span>
          <input
            class="c-input"
            type="number"
            min="0"
            max="1"
            step="0.01"
            bind:value={settings.duplicates.reviewFloor}
          />
        </label>
        <label class={field}>
          <span class={label}
            >Both copies stay from this much extra text inside the chapters (%; empty = not set yet)</span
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
        </label>
        <label class={field}>
          <span class={label}
            >Extra text inside the chapters ignored below (%; empty = not set yet)</span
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
        </label>
        <label class={field}>
          <span class={label}>Picture books: fewer characters than</span>
          <input
            class="c-input"
            type="number"
            min="0"
            max="100000"
            step="1"
            bind:value={settings.duplicates.imageOnlyMaxChars}
          />
        </label>
        {#if settings.duplicates.imageOnlyMaxWords !== undefined}
          <label class={field}>
            <span class={label}>Picture books in English libraries: fewer words than</span>
            <input
              class="c-input"
              type="number"
              min="0"
              max="100000"
              step="1"
              bind:value={settings.duplicates.imageOnlyMaxWords}
            />
          </label>
        {/if}
        <label class={field}>
          <span class={label}>Same picture up to this difference (0-32)</span>
          <input
            class="c-input"
            type="number"
            min="0"
            max="32"
            step="1"
            bind:value={settings.duplicates.imageMatchDistance}
          />
        </label>
        <label class={field}>
          <span class={label}>Text found in more books than this is ignored (notices)</span>
          <input
            class="c-input"
            type="number"
            min="2"
            max="10000"
            step="1"
            bind:value={settings.duplicates.commonWindowBooks}
          />
        </label>
        <label class={field}>
          <span class={label}>Books read at the same time</span>
          <input
            class="c-input"
            type="number"
            min="1"
            max="8"
            step="1"
            bind:value={settings.duplicates.textWorkers}
          />
        </label>
        <label class={field}>
          <span class={label}>Time limit to read one book (s)</span>
          <input
            class="c-input"
            type="number"
            min="10"
            max="3600"
            step="1"
            bind:value={settings.duplicates.textTimeoutSeconds}
          />
        </label>
        <label class="{field} sm:col-span-2">
          <span class={label}
            >Measured duplicate pairs file (empty = stage3-pairs.json beside the labeled books)</span
          >
          <input
            class="c-input"
            placeholder="/db/cleanup/reference-sample/stage3-pairs.json"
            bind:value={settings.gate.duplicatePairsFile}
          />
        </label>
      </fieldset>
    {/if}

    {#if settings.ai}
      <fieldset
        id="cleanup-set-ai"
        class="grid min-w-0 grid-cols-1 gap-4 sm:grid-cols-2"
        data-testid="cleanup-ai"
      >
        <legend class={legend}>AI</legend>
        <p class="text-sm text-c-muted sm:col-span-2">
          The AI keys, the models' prices, batches or one call each, Test batch and the one monthly
          spending limit for every AI feature are in
          <a class="underline" href="/settings?tab=ai" data-testid="cleanup-ai-settings-link"
            >Settings &gt; AI</a
          >. When the limit is reached, a step pauses and says so; it goes on by itself with a
          higher limit or in the next month.
        </p>
        <p class="text-sm sm:col-span-2" data-testid="cleanup-ai-spent">{monthLine(ai)}</p>
        <label class="flex items-start gap-2 text-sm sm:col-span-2">
          <input
            type="checkbox"
            class="mt-1"
            bind:checked={settings.ai.labeledOnly}
            data-testid="cleanup-ai-labeled-only"
          />
          <span
            >Ask only about the labeled books
            <span class="block text-c-muted"
              >For a check before the whole library: the models read only the 200 books in the
              reference sample; every other book is decided by the rules alone.</span
            ></span
          >
        </label>
        {#if settings.ai.booksArrivalsDesign !== undefined}
          <label class={field}>
            <span class={label}>New books (Calibre): AI setup</span>
            <select
              class="c-input w-full min-w-0"
              bind:value={settings.ai.booksArrivalsDesign}
              data-testid="cleanup-ai-books-arrivals-design"
            >
              <option value="J">J: both models, then two stronger models look again</option>
              <option value="F">F: stronger models look again only at the unconfirmed values</option
              >
              <option value="E">E: both models only (as the library)</option>
            </select>
          </label>
        {/if}
        {#if settings.ai.arrivalsDesign !== undefined}
          <label class={field}>
            <span class={label}>New audiobooks: AI setup</span>
            <select
              class="c-input w-full min-w-0"
              bind:value={settings.ai.arrivalsDesign}
              data-testid="cleanup-ai-arrivals-design"
            >
              <option value="J">J: both models, then two stronger models look again</option>
              <option value="F">F: stronger models look again only at the unconfirmed values</option
              >
              <option value="E">E: both models only (as the library)</option>
            </select>
          </label>
          <label class="flex items-start gap-2 text-sm">
            <input
              type="checkbox"
              class="mt-1"
              bind:checked={settings.ai.upgradeIncludeDecided}
              data-testid="cleanup-ai-upgrade-include"
            />
            <span
              >A later upgrade also looks again at values already decided by that setup
              <span class="block text-c-muted"
                >Off (recommended): a library-wide J upgrade leaves out the new audiobooks already
                decided with J.</span
              ></span
            >
          </label>
        {/if}
      </fieldset>

      <fieldset
        id="cleanup-set-models"
        class="flex min-w-0 flex-col gap-4"
        data-testid="cleanup-ai-models"
      >
        <legend class={legend}>Models in use</legend>
        <p class="text-sm text-c-muted">
          The steps that ask AI models today, and which model each uses. A model's price, whether it
          is asked in batches or one call each, and Test batch are in Settings &gt; AI.
        </p>
        {#each aiSteps as step (step.id)}
          <div class="flex flex-col gap-3" data-testid="cleanup-ai-step-{step.id}">
            <div>
              <h3 class="font-bold">{step.name}</h3>
              <p class="text-sm text-c-muted">{step.about}</p>
            </div>
            {#each step.models as m (m.task)}
              <div
                class="flex flex-col gap-2 border-l-2 border-c-border pl-3 text-sm"
                data-testid="cleanup-ai-task-{m.task}"
              >
                <label class="flex flex-wrap items-center gap-2">
                  <span class="w-28 font-bold">{m.role}</span>
                  <select
                    class="c-input w-56"
                    value={m.model}
                    on:change={(e) => setTaskModel(m.task, e.currentTarget.value)}
                    data-testid="cleanup-ai-model-{m.task}"
                  >
                    {#each modelChoices(m.model) as choice (choice)}
                      <option value={choice}>{choice}</option>
                    {/each}
                  </select>
                </label>
                <span class="text-c-muted" data-testid="cleanup-ai-model-state-{m.task}"
                  >{modelLine(ai, m.model)}</span
                >
              </div>
            {/each}
          </div>
        {/each}
      </fieldset>
    {/if}

    <div class="flex flex-wrap items-center gap-4">
      <button
        class="c-btn c-btn-primary"
        type="submit"
        disabled={saving}
        data-testid="cleanup-save"
      >
        Save settings
      </button>
      {#if saved}<span class="text-sm" role="status">Saved.</span>{/if}
      {#if saveError}<span class="text-sm font-bold" role="alert">{saveError}</span>{/if}
    </div>
  </form>
{:else}
  <p class="c-rule-text text-sm text-c-muted">Loading…</p>
{/if}
