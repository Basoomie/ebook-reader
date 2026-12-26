<script lang="ts">
  /**
   * @license BSD-3-Clause
   * Copyright (c) 2026, ッツ Reader Authors
   * All rights reserved.
   */

  /**
   * The Settings tab of /cleanup (WP20a): nine groups, one shown at a time, chosen from a list
   * (beside the settings on a computer, above them on a phone), and a search over all of them.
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
  import { createEventDispatcher, onMount, setContext, tick } from 'svelte';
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
  import { removeCleanupSecretCopy } from '$lib/confirm/confirm-copy';
  import { formatWhen } from '$lib/notes/notes-format';
  import { SITE_NAMES } from '$lib/cleanup/stage4-text';
  import { DUP_FIELDS } from '$lib/cleanup/audio-dup-text';
  import { ONLINE_FIELDS, SITE_LABELS, foldersFromText } from '$lib/cleanup/audio-online-text';
  import type { AiStatus } from '$lib/cleanup/cleanup-api';
  import SettingGroup from './settings/setting-group.svelte';
  import Row from './settings/setting-row.svelte';
  import FineTuning from './settings/fine-tuning.svelte';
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
      await showHash();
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
      sites: siteIds.filter((s) => !ENGLISH_SITES.has(s) && !isAudioSite(s))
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
          class="c-btn c-btn-ghost c-btn-sm cs-navbtn"
          aria-pressed={!$query && group === g.key}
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
      data-testid="cleanup-settings"
    >
      <!-- ================= Connections ================= -->
      <SettingGroup {...G.connections} shown={!!$query || group === 'connections'}>
        <div class="cs-sub" id="cleanup-set-content-server">
          <div class="cs-card">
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
              <span class="cs-state" data-testid="cleanup-secret-state-calibrePassword">
                {secretState(secrets.calibrePassword)}
                {#if secrets.calibrePassword.set}
                  <button
                    type="button"
                    class="c-btn c-btn-ghost c-btn-sm"
                    on:click={() => removeSecret('calibrePassword', 'Calibre password')}
                    >Remove</button
                  >
                {/if}
              </span>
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
                  Found automatically once the helper that writes to Calibre has reached the content
                  server.
                </span>
              {/if}
            </Row>
          </div>
        </div>

        {#if settings.audiobooks}
          <div class="cs-sub" id="cleanup-set-audiobooks" data-testid="cleanup-audiobooks-settings">
            <div class="cs-card">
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
                <span class="cs-state" data-testid="cleanup-secret-state-absApiKey">
                  {secretState(secrets.absApiKey)}
                  {#if secrets.absApiKey?.set}
                    <button
                      type="button"
                      class="c-btn c-btn-ghost c-btn-sm"
                      on:click={() => removeSecret('absApiKey', 'Audiobookshelf API key')}
                      >Remove</button
                    >
                  {/if}
                </span>
                {#if absKeyError}
                  <span class="font-bold" role="alert" data-testid="cleanup-abs-key-error"
                    >{absKeyError}</span
                  >
                {/if}
              </Row>
            </div>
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
          </div>
        {/if}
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
            </div>
            <div class="cs-part" id="cleanup-set-tags">
              <Row
                label="Your own Calibre tags (one per line, * at the end matches any ending)"
                help={help('customTags')}
                wide
              >
                <textarea
                  class="c-input cs-area"
                  rows="6"
                  bind:value={customTagsText}
                  data-testid="cleanup-tags"
                ></textarea>
              </Row>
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
                One row per download folder, written as it is under the server’s download folders
                (for example books/japanese). A folder’s first run is always a Preview; changing a
                folder makes it a new one, so its next run is a Preview again.
                {#if settings.convert}
                  With “Turn picture books into EPUBs” on, picture folders, picture archives, mokuro
                  volumes and Kindle files become EPUBs before they are compared and added.
                {/if}
              </p>
              <div class="cs-card">
                {#if settings.arrivals.pairs.length}
                  <div
                    class="cs-folder cs-head"
                    class:cs-noconvert={!settings.convert}
                    aria-hidden="true"
                  >
                    <span>Download folder</span>
                    <span>Its books go into</span>
                    {#if settings.convert}<span>Turn picture books into EPUBs</span>{/if}
                    <span></span>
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
                      <label class="cs-cell">
                        <span class="cs-cap">Turn picture books into EPUBs</span>
                        <span class="cs-onoff">
                          <input
                            type="checkbox"
                            class="cs-check"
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
                          On
                        </span>
                      </label>
                    {/if}
                    <button
                      type="button"
                      class="c-btn c-btn-ghost c-btn-sm cs-remove"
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
              </div>
              <div class="mt-2">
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
            <p class="cs-hint" data-testid="cleanup-audio-arrivals-settings">
              Audiobooks are added by the same daily run as the books. Its time, time zone and
              no-run window are set once for both, under
              <a
                class="underline"
                href="#cleanup-set-arrivals"
                on:click|preventDefault={() => reveal('cleanup-set-arrivals')}>Daily run: books</a
              >.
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
              >
                <span class="cs-onoff">
                  <input
                    type="checkbox"
                    class="cs-check"
                    bind:checked={settings.audiobooks.arrivalsAbsNudge}
                    data-testid="cleanup-audio-arrivalsAbsNudge"
                  />
                  On
                </span>
              </Row>
              <Row
                label="Changes to books already in the library"
                help={help('audiobooks.libraryChanges')}
              >
                <select
                  class="c-input"
                  bind:value={settings.audiobooks.libraryChanges}
                  data-testid="cleanup-audio-libraryChanges"
                >
                  <option value="off">Off</option>
                  <option value="analyse">Preview</option>
                  <option value="on">On</option>
                </select>
              </Row>
              <Row
                label="Changes to books already in the English library"
                help={help('audiobooks.libraryChangesEn')}
              >
                <select
                  class="c-input"
                  bind:value={settings.audiobooks.libraryChangesEn}
                  data-testid="cleanup-audio-libraryChangesEn"
                >
                  <option value="off">Off</option>
                  <option value="analyse">Preview</option>
                  <option value="on">On</option>
                </select>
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
                  <div class="cs-card">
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
                        <label class="cs-cell">
                          <span class="cs-cap">Ask it</span>
                          <span class="cs-onoff">
                            <input
                              type="checkbox"
                              class="cs-check"
                              aria-label="{siteName(site)} on"
                              bind:checked={settings.fetch.sites[site].enabled}
                            />
                          </span>
                        </label>
                        <div class="cs-cell">
                          <span class="cs-cap">Seconds between requests</span>
                          {#if site === 'sudachi'}
                            <span class="cs-value text-c-muted">runs on your server</span>
                          {:else}
                            <input
                              class="c-input"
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
                            class="c-input"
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
                >
                  <span class="cs-onoff">
                    <input
                      type="checkbox"
                      class="cs-check"
                      bind:checked={settings.fetch.bookmeterReaskHold}
                    />
                    On
                  </span>
                </Row>
              </div>
              <FineTuning>
                <Row label="Amazon product pages and searches" help={help('fetch.amazonPace')}>
                  <select class="c-input" bind:value={settings.fetch.amazonPace}>
                    <option value="trial">Measure both</option>
                    <option value="shared">One queue for both</option>
                    <option value="separate">Each its own</option>
                  </select>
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
          <div class="cs-sub">
            <h4>Audiobooks</h4>
            <p class="cs-hint" data-testid="cleanup-audio-online-settings">
              A store record matches a recording only when the title, the author (when the names or
              tags give one), the printed volume and the length all agree. A change here decides
              again from the answers already fetched: nothing is asked twice.
            </p>
            <div class="cs-card">
              <Row
                label="Folders with no store record (radio clips; one per line, under the torrents)"
                help={help('audiobooks.noStoreRecordFolders')}
                wide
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
      <SettingGroup {...G.ai} shown={!!$query || group === 'ai'}>
        {#if settings.ai}
          <div class="cs-sub" id="cleanup-set-ai" data-testid="cleanup-ai">
            <p class="cs-hint">
              The AI keys, the models’ prices, batches or one call each, Test batch and the one
              monthly spending limit for every AI feature are in
              <a class="underline" href="/settings?tab=ai" data-testid="cleanup-ai-settings-link"
                >Settings › AI</a
              >. When the limit is reached, a step pauses and says so; it goes on by itself with a
              higher limit or in the next month.
            </p>
            <p class="cs-hint cs-ink" data-testid="cleanup-ai-spent">{monthLine(ai)}</p>
            <div class="cs-card">
              <Row label="Ask only about the labeled books" help={help('ai.labeledOnly')}>
                <span class="cs-onoff">
                  <input
                    type="checkbox"
                    class="cs-check"
                    bind:checked={settings.ai.labeledOnly}
                    data-testid="cleanup-ai-labeled-only"
                  />
                  On
                </span>
              </Row>
              {#if settings.ai.booksArrivalsDesign !== undefined}
                <Row label="New books (Calibre): AI setup" help={help('ai.booksArrivalsDesign')}>
                  <select
                    class="c-input"
                    bind:value={settings.ai.booksArrivalsDesign}
                    data-testid="cleanup-ai-books-arrivals-design"
                  >
                    <option value="E">E</option>
                    <option value="F">F</option>
                    <option value="J">J</option>
                  </select>
                </Row>
              {/if}
              {#if settings.ai.arrivalsDesign !== undefined}
                <Row label="New audiobooks: AI setup" help={help('ai.arrivalsDesign')}>
                  <select
                    class="c-input"
                    bind:value={settings.ai.arrivalsDesign}
                    data-testid="cleanup-ai-arrivals-design"
                  >
                    <option value="E">E</option>
                    <option value="F">F</option>
                    <option value="J">J</option>
                  </select>
                </Row>
              {/if}
            </div>
            <FineTuning>
              {#if settings.ai.arrivalsDesign !== undefined}
                <Row
                  label="A later upgrade also looks again at values already decided by that setup"
                  help={help('ai.upgradeIncludeDecided')}
                >
                  <span class="cs-onoff">
                    <input
                      type="checkbox"
                      class="cs-check"
                      bind:checked={settings.ai.upgradeIncludeDecided}
                      data-testid="cleanup-ai-upgrade-include"
                    />
                    On
                  </span>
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
                        <span class="cs-state" data-testid="cleanup-ai-model-state-{m.task}"
                          >{modelLine(ai, m.model)}</span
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
              wide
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
                wide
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
          <div class="cs-sub">
            <h4>Audiobooks</h4>
            {#if hasDup}
              <p class="cs-hint">
                <span data-testid="cleanup-audio-dup-settings"
                  >The lines for “the same recording” were set from the labeled pairs; a change
                  compares again from what was already heard (nothing is read twice).</span
                >
                {#if hasMeta}
                  <span data-testid="cleanup-audio-meta-settings"
                    >A change to the narrator count or the metadata bar decides again from the
                    answers already given (the models are not asked again).</span
                  >
                {/if}
              </p>
            {/if}
            {#if hasMeta && settings.gate.audiobookMetaPercent !== undefined}
              <div class="cs-card">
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
                {#each [...dupFullBook, ...dupQuality] as d (d.key)}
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
                  wide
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

      <div class="cs-save">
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
        <span class="text-sm text-c-muted"
          >Save keeps the changes in every group, not only this one.</span
        >
      </div>
    </form>
  </div>
{:else}
  <p class="c-rule-text text-sm text-c-muted">Loading…</p>
{/if}

<style>
  .cs {
    display: grid;
    grid-template-columns: 14rem minmax(0, 1fr);
    gap: 1.5rem;
    align-items: start;
  }
  .cs-nav {
    position: sticky;
    top: 5rem;
    display: grid;
    gap: 0.15rem;
  }
  .cs-nav input {
    width: 100%;
    min-width: 0;
    margin-bottom: 0.5rem;
  }
  .cs-navbtn {
    justify-content: flex-start;
    text-align: left;
  }
  .cs-body {
    display: flex;
    min-width: 0;
    flex-direction: column;
    gap: 1.5rem;
  }
  .cs-save {
    display: flex;
    flex-wrap: wrap;
    align-items: center;
    gap: 0.5rem 1rem;
  }

  /* The groups and their settings are drawn by the components in settings/. */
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
  .cs :global(.cs-intro) {
    margin: 0.15rem 0 0;
    color: var(--c-muted);
    font-size: 0.875rem;
  }
  .cs :global(.cs-sub) {
    margin-top: 1rem;
    min-width: 0;
  }
  .cs :global(.cs-sub > h4) {
    margin-bottom: 0.4rem;
    font-size: 0.95rem;
    font-weight: 700;
  }
  .cs :global(.cs-hint) {
    margin: 0 0 0.5rem;
    color: var(--c-muted);
    font-size: 0.8125rem;
  }
  .cs :global(.cs-hint.cs-ink) {
    color: var(--c-ink);
    font-size: 0.875rem;
  }
  .cs :global(.cs-card) {
    min-width: 0;
    border: var(--c-border-width) solid var(--c-line);
    border-radius: 0.625rem;
    background: var(--c-raised);
  }
  .cs :global(.cs-part) {
    min-width: 0;
  }
  .cs :global(.cs-row) {
    display: grid;
    grid-template-columns: minmax(0, 1fr) 15rem;
    gap: 0.4rem 1.1rem;
    align-items: center;
    min-width: 0;
    padding: 0.75rem 1rem;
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
    font-size: 0.875rem;
    font-weight: 600;
    overflow-wrap: anywhere;
  }
  .cs :global(.cs-text small) {
    display: block;
    margin-top: 0.15rem;
    color: var(--c-muted);
    font-size: 0.8125rem;
    font-weight: 400;
  }
  .cs :global(.cs-ctl) {
    display: flex;
    min-width: 0;
    flex-direction: column;
    gap: 0.3rem;
    font-size: 0.875rem;
  }
  .cs :global(.cs-ctl .c-input),
  .cs :global(.cs-cell .c-input) {
    width: 100%;
    min-width: 0;
  }
  .cs :global(.cs-area) {
    padding-top: 0.5rem;
    padding-bottom: 0.5rem;
  }
  .cs :global(.cs-state) {
    display: flex;
    flex-wrap: wrap;
    align-items: center;
    gap: 0.25rem 0.5rem;
    color: var(--c-muted);
    font-size: 0.8125rem;
    overflow-wrap: anywhere;
  }
  .cs :global(.cs-value) {
    display: flex;
    min-height: var(--c-btn-h);
    align-items: center;
    font-size: 0.875rem;
    overflow-wrap: anywhere;
  }
  .cs :global(.cs-onoff) {
    display: inline-flex;
    min-height: var(--c-btn-h);
    align-items: center;
    gap: 0.5rem;
    font-size: 0.875rem;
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
    margin-top: 0.5rem;
  }
  .cs :global(.cs-adv > summary) {
    cursor: pointer;
    padding: 0.6rem 0;
    color: var(--c-link);
    font-size: 0.875rem;
    font-weight: 600;
  }

  /* The sites: a table on a wide screen, one block per site on a phone. */
  .cs :global(.cs-row.cs-site),
  .cs-site.cs-head {
    grid-template-columns: minmax(0, 1fr) 4rem 7rem 5rem;
  }
  /* The download folders: the same, each folder's boxes one under the other on a phone. */
  .cs :global(.cs-row.cs-folder),
  .cs-folder.cs-head {
    grid-template-columns: minmax(0, 1.2fr) minmax(0, 1fr) 9rem 6rem;
  }
  .cs :global(.cs-row.cs-folder.cs-noconvert),
  .cs-folder.cs-head.cs-noconvert {
    grid-template-columns: minmax(0, 1.2fr) minmax(0, 1fr) 6rem;
  }
  .cs-head {
    display: grid;
    gap: 0.4rem 1.1rem;
    padding: 0.5rem 1rem;
    color: var(--c-muted);
    font-size: 0.75rem;
  }
  .cs-cell {
    display: flex;
    min-width: 0;
    flex-direction: column;
    gap: 0.15rem;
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
  .cs-remove {
    justify-self: start;
  }

  @media (max-width: 760px) {
    .cs {
      grid-template-columns: minmax(0, 1fr);
      gap: 1rem;
    }
    .cs-nav {
      position: static;
      display: flex;
      flex-wrap: wrap;
      gap: 0.3rem;
    }
    .cs-nav input {
      flex: 1 0 100%;
      margin-bottom: 0.25rem;
    }
    .cs-navbtn {
      border: var(--c-border-width) solid var(--c-line);
    }
  }
  @media (max-width: 640px) {
    .cs :global(.cs-row) {
      grid-template-columns: minmax(0, 1fr);
    }
    .cs-head {
      display: none;
    }
    .cs-cap {
      position: static;
      width: auto;
      height: auto;
      overflow: visible;
      clip: auto;
      white-space: normal;
      color: var(--c-muted);
      font-size: 0.75rem;
    }
    .cs :global(.cs-row.cs-site) {
      grid-template-columns: auto minmax(0, 7rem) minmax(0, 5rem);
      justify-content: start;
      align-items: end;
    }
    .cs :global(.cs-row.cs-site > .cs-text) {
      grid-column: 1 / -1;
    }
    .cs :global(.cs-row.cs-folder),
    .cs :global(.cs-row.cs-folder.cs-noconvert) {
      grid-template-columns: minmax(0, 1fr);
    }
  }
</style>
