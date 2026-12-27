<script lang="ts">
  /**
   * @license BSD-3-Clause
   * Copyright (c) 2026, ッツ Reader Authors
   * All rights reserved.
   */

  /**
   * One audiobook library's cleanup page (the redesign approved 2026-12-25), drawn as the
   * prototype's `pageHTML` by cleanup-page-shell.svelte, the very page a Calibre library's tab
   * draws (one markup, one set of styles), so the two tabs cannot differ. This file only works
   * out what the page shows. What is stopped until you act, the daily run with its stages as a strip
   * and each stage's steps under it, what needs you, and the safety records. Everything opens in
   * the side panel (step/step-panel.svelte): a step, a record and the run's switch are pieces of
   * cleanup-audiobooks.svelte; a tile's books and a question are the lists' own components.
   */
  import { onDestroy, onMount } from 'svelte';
  import CleanupAudioArrivalsLists from '$lib/components/cleanup/cleanup-audio-arrivals-lists.svelte';
  import CleanupAudioDups from '$lib/components/cleanup/cleanup-audio-dups.svelte';
  import CleanupAudioEbooksLists from '$lib/components/cleanup/cleanup-audio-ebooks-lists.svelte';
  import CleanupAudiobooks from '$lib/components/cleanup/cleanup-audiobooks.svelte';
  import Shell, {
    type ShellRow,
    type ShellStep
  } from '$lib/components/cleanup/cleanup-page-shell.svelte';
  import StepPanel from '$lib/components/cleanup/step/step-panel.svelte';
  import { pageAcross, tileSub } from '$lib/cleanup/arrivals-text';
  import { SITE_LABELS } from '$lib/cleanup/audio-online-text';
  import {
    AUDIO_NEEDS,
    AUDIO_STEP,
    AUDIO_TILE_PANELS,
    audioHeldWhy,
    audioNeeds,
    audioRowResult,
    audioRowTime,
    audioRunView,
    audioRunningLines,
    audioStageResult,
    audioStageTime,
    audioStagesOf,
    audioStops,
    audioTimes,
    countsOpenDups,
    undecidedDups,
    type AudioRunBefore,
    type AudioStop
  } from '$lib/cleanup/audio-run';
  import type { AudioStatus, CleanupApi } from '$lib/cleanup/cleanup-api';
  import { plainWords } from '$lib/cleanup/audio-text';
  import { n } from '$lib/cleanup/cleanup-text';
  import type { Need } from '$lib/cleanup/needs';
  import type { RunStage } from '$lib/cleanup/run-steps';
  import {
    NO_STAGE,
    dayWord,
    followStage,
    leadNumber,
    pickStage,
    type StageOpen
  } from '$lib/cleanup/run-view';
  import { confirmDestructive } from '$lib/confirm/confirm';
  import { stopAudioRunCopy } from '$lib/confirm/confirm-copy';
  import { LibraryApiError } from '$lib/library/api';

  /** The server's requests, bound to this audiobook library. */
  export let api: CleanupApi;
  /** The library's key ('japanese' or 'english') and the name the page shows for it. */
  export let library = 'japanese';
  export let name = '';
  /** A run started or ended while the page was open (the library's button says "running now"). */
  export let onRun: () => void = () => undefined;

  const POLL_MS = 5000;
  const SLOW_MS = 60_000;
  const DETAIL_MS = 30_000;

  let status: AudioStatus | null = null;
  let loadError = '';
  let actionError = '';
  let busy = false;
  let destroyed = false;
  let timer: ReturnType<typeof setTimeout> | undefined;
  let slowTimer: ReturnType<typeof setTimeout> | undefined;
  let now = Date.now();

  /** Pairs of "Same recording twice?" with no choice yet, and library changes that wait. */
  let dups: number | null = null;
  let changes: number | null = null;
  /** The run before the one that is working (the list of runs gives it). */
  let before: AudioRunBefore | null = null;
  let beforeFor: number | null = null;

  /** The stage whose steps are open under the strip, and whether it opened by itself. */
  let stageOpen: StageOpen = NO_STAGE;
  /** The setting "Open the working stage by itself"; null until the server said. */
  let autoOpen: boolean | null = null;
  /** The panel that is open: a step, a question, a safety record, the run's switch or a tile's books. */
  let panel: { kind: 'step' | 'question' | 'safety' | 'switch' | 'tile'; key: string } | null =
    null;

  $: english = library === 'english';
  $: stages = audioStagesOf(!!status?.stage8?.available);
  $: stage7 = status?.stages.find((s) => s.stage === 7) ?? null;
  $: s7 = status?.stage7?.available ? status.stage7 : null;
  let wasRunning: boolean | null = null;
  $: if (s7 && wasRunning !== !!s7.running) {
    if (wasRunning !== null) onRun();
    wasRunning = !!s7.running;
  }
  $: mode = stage7?.mode ?? 'off';
  $: view = status ? audioRunView(status, stages, now, undefined, before) : null;
  $: lines = view?.running && view.at ? audioRunningLines(stages, view.at) : null;
  // The working stage opens by itself and follows the run, unless the user chose during the run.
  $: if (view && autoOpen !== null)
    stageOpen = followStage(stageOpen, view.running && view.at ? view.at.stage : null, autoOpen);
  $: openStage = stageOpen.open !== null && stages[stageOpen.open] ? stageOpen.open : null;
  $: times = status ? audioTimes(status) : null;
  $: stops = status ? audioStops(status, (site) => SITE_LABELS[site] ?? site) : [];
  $: held = status ? audioHeldWhy(status) : {};
  $: needs = status ? audioNeeds(status, dups, changes) : [];
  $: rootsBad = !!status?.available && !status.roots.ok;

  function describe(err: unknown): string {
    if (err instanceof LibraryApiError && (err.kind === 'unreachable' || err.kind === 'timeout')) {
      return 'The library server cannot be reached (offline, or the server is down).';
    }
    return (err as Error).message;
  }

  async function refresh() {
    if (destroyed) return;
    clearTimeout(timer);
    try {
      const s = await api.audioStatus();
      if (destroyed) return;
      status = s;
      now = Date.now();
      loadError = s.available ? '' : `The audiobook cleanup is off on the server: ${s.error ?? ''}`;
      void loadRun();
    } catch (err) {
      if (!destroyed) loadError = describe(err);
    }
    if (!destroyed)
      timer = setTimeout(
        () => void refresh(),
        document.visibilityState !== 'hidden' ? POLL_MS : POLL_MS * 6
      );
  }

  /** Per tile, the total of its panel's lists for one run (the tile's panel pages through the same). */
  let tileTotals: { run: number; n: Record<string, number> } | null = null;
  let tilesAt = 0;
  /** The run's own lists: once per finished run, and slowly while a run works. */
  async function loadRun() {
    const s = status?.stage7?.available ? status.stage7 : null;
    const run = s?.run?.runId ?? null;
    if (run === null) return;
    if (s?.running && beforeFor !== run) {
      beforeFor = run;
      try {
        const rows = (await api.audioArrivals('runs', 0, 3)).items;
        const prev = rows.find((r) => Number(r.id) !== run && Number(r.id) < run);
        before = prev
          ? {
              id: Number(prev.id),
              startedAt: Number(prev.started_at),
              finishedAt: prev.finished_at ? Number(prev.finished_at) : null
            }
          : null;
      } catch {
        before = null;
      }
    }
    const fresh = tileTotals?.run === run && (!s?.running || Date.now() - tilesAt < DETAIL_MS);
    if (fresh) return;
    tilesAt = Date.now();
    try {
      const found: Record<string, number> = {};
      for (const [key, def] of Object.entries(AUDIO_TILE_PANELS))
        found[key] = (
          await pageAcross(def.lists, 0, 1, (list, o, l) => api.audioArrivals(list, o, l, { run }))
        ).total;
      if (!destroyed) tileTotals = { run, n: found };
    } catch {
      // The tiles keep the run's own counts.
    }
  }

  /** The two counts the status does not carry, read from their lists once a minute. */
  async function loadSlow() {
    if (destroyed) return;
    clearTimeout(slowTimer);
    // An older server does not count the groups with no choice: read them from the list.
    const open = countsOpenDups(status) ? null : await undecidedDups(api);
    if (destroyed) return;
    dups = open;
    try {
      changes = (await api.audioArrivals('library_review', 0, 1)).total;
    } catch {
      changes = null;
    }
    await loadSettings();
    if (destroyed) return;
    slowTimer = setTimeout(
      () => void loadSlow(),
      document.visibilityState !== 'hidden' ? SLOW_MS : SLOW_MS * 6
    );
  }

  async function loadSettings() {
    try {
      const s = (await api.settings()).settings as unknown as {
        arrivals?: { openWorkingStage?: boolean };
      };
      // An older server has no such setting: it starts on.
      autoOpen = s.arrivals?.openWorkingStage ?? true;
    } catch {
      // The stage opens as the setting starts.
      autoOpen ??= true;
    }
  }

  onMount(async () => {
    await Promise.all([refresh(), loadSettings()]);
    void loadSlow();
  });
  onDestroy(() => {
    destroyed = true;
    clearTimeout(timer);
    clearTimeout(slowTimer);
  });

  async function act(fn: () => Promise<unknown>) {
    actionError = '';
    busy = true;
    try {
      await fn();
      await refresh();
    } catch (err) {
      actionError = describe(err);
    } finally {
      busy = false;
    }
  }

  /** Run now was accepted and the run has not started yet: the status has no word for that. */
  let asked = false;
  $: if (view?.running) asked = false;
  async function runNow() {
    const ok = await confirmDestructive({
      title: 'Run now?',
      message: [
        'Starts the daily run now instead of waiting for its scheduled time. It does exactly what the scheduled run does.',
        ...(mode === 'analyse'
          ? [
              'Adding new audiobooks is in Preview: the run lists what it would add and adds nothing.'
            ]
          : [])
      ],
      confirmLabel: 'Run now',
      irreversible: false,
      danger: false
    });
    if (!ok) return;
    await act(() => api.audioAnalyseAgain(7));
    asked = !actionError;
  }

  async function stopRun() {
    if (await confirmDestructive(stopAudioRunCopy())) await act(() => api.audioArrivalsStop());
  }

  async function resume(stop: AudioStop) {
    const r = stop.resume;
    if (!r) return;
    const ok = await confirmDestructive({
      title: `${stop.resumeLabel}?`,
      message: [`${stop.title}.${stop.detail ? ` ${stop.detail}` : ''}`],
      confirmLabel: stop.resumeLabel,
      irreversible: false,
      danger: false
    });
    if (!ok) return;
    await act(() =>
      r.kind === 'run'
        ? api.audioArrivalsResume()
        : Promise.all(r.sites.map((site) => api.resumeSite(site)))
    );
  }

  const MODE_WORD: Record<string, string> = { off: 'Off', analyse: 'Preview', on: 'On' };

  /** Where a stage stands while a run works: done, the one it is on, or not reached yet. */
  // These are reactive on purpose: the template calls them with only a stage or a row, so as
  // plain functions their lines would not follow the run when its state arrives.
  $: stageState = (i: number): 'done' | 'cur' | 'todo' => {
    // After a stopped run: what it did not get to is not ticked.
    if (view?.cut) return i < view.cut.stage ? 'done' : 'todo';
    if (!view?.running || !view.at) return 'done';
    return i < view.at.stage ? 'done' : i === view.at.stage ? 'cur' : 'todo';
  };
  $: rowState = (i: number, j: number): 'done' | 'cur' | 'todo' => {
    const s = stageState(i);
    if (view?.cut && i === view.cut.stage) return j < view.cut.row ? 'done' : 'todo';
    if (s !== 'cur' || !view?.at) return s;
    return j < view.at.row ? 'done' : j === view.at.row ? 'cur' : 'todo';
  };

  /** "not yet" while a run works; after a stopped run, where it stopped and what it never reached. */
  $: todoLine = (stage: number, row: number | null): string =>
    !view?.cut
      ? 'not yet'
      : view.cut.here && stage === view.cut.stage && (row === null || row === view.cut.row)
        ? 'stopped here'
        : 'not reached';

  $: stageLine = (g: RunStage, i: number): string => {
    if (!status) return '';
    const s = stageState(i);
    if (s === 'todo') return todoLine(i, null);
    if (s === 'cur' && view?.at)
      return `step ${view.at.row + 1} of ${g.steps.length}${view.progress ? ` · ${view.progress}` : ''}`;
    if (view?.running) return audioStageTime(g, times) || 'done';
    return audioStageResult(g, status);
  };

  $: rowLine = (id: string, i: number, j: number): string => {
    if (!status) return '';
    const s = rowState(i, j);
    if (s === 'todo') return todoLine(i, j);
    if (s === 'cur')
      return [view?.at?.part || 'working', view?.progress ?? ''].filter(Boolean).join(' · ');
    // A step's own time is said on the first step only, as the prototype's rows do; every
    // stage says its time in its head ("Took 10 s").
    const line = [audioRowResult(id, status), id === 'a1' ? audioRowTime(id, times) : '']
      .filter(Boolean)
      .join(' · ');
    return line || (view?.running ? 'done' : '');
  };

  $: stageNote = (g: RunStage): string => {
    const stopped = stops.filter((x) => g.steps.includes(x.step)).length;
    if (stopped) return `${n(stopped)} stopped, needs you`;
    const h = g.steps.filter((id) => held[id]).length;
    return h ? `${n(h)} held by a check` : '';
  };

  /** A step of the run that has nothing to open: its row is a line, not a button. */
  const flat = (id: string) => id === 'a_abs';
  /** A step whose switch is not On: what that means. */
  $: modeTag = (id: string): string => {
    const k = Object.entries({ a1: 1, a2: 2, a3: 3, a4: 4, a5: 5, a8: 8 }).find(
      ([key]) => key === id
    )?.[1];
    const m =
      id === 'a_chg'
        ? (s7?.libraryChanges ?? null)
        : k
          ? (status?.stages.find((x) => x.stage === k)?.mode ?? null)
          : null;
    if (m === 'off') return 'off';
    return m === 'analyse' && (id === 'a8' || id === 'a_chg') ? 'Preview' : '';
  };
  $: needOf = (id: string) => needs.find((x) => x.step === id);
  const first = (text: string) => `${text.split('. ')[0].replace(/\.$/, '')}.`;
  const stepName = (id: string) => AUDIO_STEP[id]?.n ?? id;
  const stepWhat = (id: string) => AUDIO_STEP[id]?.w ?? '';

  $: stageLines = stages.map((g, i) => leadNumber(stageLine(g, i)));
  $: strip = stages.map((g, i) => ({
    n: g.n,
    state: stageState(i),
    lead: stageLines[i].lead,
    rest: stageLines[i].rest,
    note: stageNote(g)
  }));
  $: tookOpen =
    openStage !== null && stageState(openStage) === 'done'
      ? audioStageTime(stages[openStage], times)
      : '';
  $: stageText =
    openStage === null ? '' : `${stages[openStage].d}${tookOpen ? ` Took ${tookOpen}.` : ''}`;
  /** The open stage's steps as its rows draw them. */
  $: openRows =
    openStage === null
      ? []
      : stages[openStage].steps.map((id, j): ShellStep => {
          const val = leadNumber(rowLine(id, openStage ?? 0, j));
          const need = needOf(id);
          const tags: ShellStep['tags'] = [];
          if (stops.some((x) => x.step === id))
            tags.push({ tone: 'bad', text: 'stopped, needs you' });
          else if (held[id]) tags.push({ tone: 'warn', text: 'held by a check' });
          if (modeTag(id)) tags.push({ tone: 'pre', text: modeTag(id) });
          if (need) tags.push({ tone: 'warn', text: `${n(need.count)} wait for you` });
          return {
            id,
            state: rowState(openStage ?? 0, j),
            name: stepName(id),
            what: flat(id) ? stepWhat(id) : first(stepWhat(id)),
            flat: flat(id),
            lead: val.lead,
            rest: val.rest,
            tags
          };
        });

  function openNeed(need: Need) {
    panel = { kind: 'question', key: need.step };
  }
  function closePanel() {
    panel = null;
    void refresh();
    void loadSlow();
  }

  /** When the library was switched to (the switch's own record), or null. */
  $: switchedAt =
    [...(status?.switch?.progress?.history ?? [])]
      .reverse()
      .find((h) => h.action === 'switch' && h.result === 'done')?.finishedAt ?? null;
  $: switchState = status?.switch?.state ?? 'none';
  $: builtDone = switchState === 'switched' || switchState === 'deleted';
  $: builtBooks = status?.stage6?.available
    ? (status.stage6.progress?.counts?.books ?? null)
    : null;

  $: SAFETY = [
    {
      key: 'a_safe',
      title: 'Your downloads are never changed',
      what: 'The library is made of links to your download files. A run only adds folders and links; while it changes folders, the reader’s audiobooks are on hold.'
    },
    {
      key: 'snapshot',
      title: 'Audiobookshelf snapshot',
      what: `A read-only safety copy of Audiobookshelf’s libraries and everyone’s listening progress. Take a new one any time.${english ? ' One snapshot covers both audiobook libraries.' : ''}`
    },
    {
      key: 'aruns',
      title: 'Daily runs',
      what: 'Every run, with what it added, skipped and left for you.'
    },
    {
      key: 'built',
      title: 'How the library was built',
      what: builtDone
        ? `Built and switched to${switchedAt ? ` on ${dayWord(switchedAt, now)}` : ''}. A finished one-time job, kept as a record.`
        : 'The one-time build of the library from your downloads, and the switch to it.'
    }
  ] as { key: string; title: string; what: string }[];
  $: safetyFigure = (key: string): string => {
    if (!status) return '';
    if (key === 'a_safe') return rootsBad ? 'A folder can’t be read' : 'Links only';
    if (key === 'snapshot') {
      const at = status.stage0.latest?.summary.takenAt;
      return at ? `Taken ${dayWord(at, now)}` : 'None yet';
    }
    if (key === 'aruns') {
      const run = s7?.run;
      if (!run) return 'None yet';
      return `Run ${run.runId} · ${s7?.running ? 'running' : dayWord(run.startedAt, now)}`;
    }
    if (key === 'built') {
      if (builtBooks) return `${n(builtBooks.main)} ${builtBooks.main === 1 ? 'book' : 'books'}`;
      return builtDone ? '' : 'Not switched yet';
    }
    return '';
  };

  // A tile's number is the total of the very lists its panel pages through, asked of the server
  // for the same run, so the two can't differ; until that answer is in it is the run's own count.
  $: tiles = (view?.tiles ?? []).map((t) => ({
    ...t,
    count:
      // A run stopped before it added anything may have listed new recordings: none was added.
      view?.cut?.here && t.key === 'new'
        ? 0
        : tileTotals && tileTotals.run === view?.runId
          ? (tileTotals.n[t.key] ?? t.count)
          : t.count
  }));
  $: tileCount = (key: string) => tiles.find((t) => t.key === key)?.count ?? 0;
  $: tileKey = (panel?.kind === 'tile' ? panel.key : 'new') as keyof typeof AUDIO_TILE_PANELS;
  $: panelNeed = panel?.kind === 'question' ? needOf(panel.key) : undefined;
  $: panelTitle = !panel
    ? ''
    : panel.kind === 'step'
      ? stepName(panel.key)
      : panel.kind === 'question'
        ? (AUDIO_NEEDS[panel.key]?.title ?? '')
        : panel.kind === 'switch'
          ? 'The daily run’s switch'
          : panel.kind === 'tile'
            ? AUDIO_TILE_PANELS[tileKey].title
            : (SAFETY.find((r) => r.key === panel?.key)?.title ?? '');
  $: snapshotAt = status?.stage0.latest?.summary.takenAt ?? null;
  $: panelSub = !panel
    ? ''
    : panel.kind === 'step'
      ? stepWhat(panel.key)
      : panel.kind === 'question'
        ? `${n(panelNeed?.count ?? 0)} to decide · ${AUDIO_NEEDS[panel.key]?.until ?? ''} · from the step “${stepName(panel.key)}”`
        : panel.kind === 'switch'
          ? 'Whether the run adds new audiobooks at all'
          : panel.kind === 'tile'
            ? tileSub(tileCount(panel.key), !!view?.running)
            : panel.key === 'a_safe'
              ? 'What protects the audiobook library'
              : panel.key === 'snapshot'
                ? snapshotAt
                  ? `Taken ${new Date(snapshotAt).toLocaleString(undefined, {
                      month: 'short',
                      day: 'numeric',
                      year: 'numeric',
                      hour: 'numeric',
                      minute: '2-digit'
                    })} · read only`
                  : 'None taken yet · read only'
                : panel.key === 'aruns'
                  ? `Every run of ${name || library}, newest first`
                  : switchState === 'deleted'
                    ? `A finished one-time job · built and switched to${switchedAt ? ` on ${dayWord(switchedAt, now)}` : ''} · the old library is deleted, so the switch can’t be undone`
                    : switchState === 'switched'
                      ? `A finished one-time job · built and switched to${switchedAt ? ` on ${dayWord(switchedAt, now)}` : ''}`
                      : 'A one-time job: the build of the library, and the switch to it';
  /** The open step's place in the run. */
  $: panelAt = ((): { i: number; j: number } | null => {
    if (panel?.kind !== 'step') return null;
    for (let i = 0; i < stages.length; i++) {
      const j = stages[i].steps.indexOf(panel.key);
      if (j >= 0) return { i, j };
    }
    return null;
  })();
  $: panelHere = !!panelAt && rowState(panelAt.i, panelAt.j) === 'cur';
  $: panelLast = panelAt ? rowLine(panel?.key ?? '', panelAt.i, panelAt.j) : '';

  // The page as its shell draws it.
  $: shellAlert =
    status && rootsBad
      ? {
          title: 'An audiobook folder can’t be read.',
          text: `${plainWords(status.roots.problem)} Nothing runs until it is fixed. Listening is not affected.`,
          button: 'See more',
          testid: 'audio-not-reading'
        }
      : null;
  $: shellStops = stops.map((x) => ({
    key: x.key,
    title: x.title,
    detail: x.detail,
    resumeLabel: x.resume ? x.resumeLabel : null,
    openLabel:
      x.panel === 'run' ? null : x.panel === 'safety' ? 'Open the record ›' : 'Open the step ›'
  }));
  $: working = !!view?.running && !!lines;
  $: shellRun =
    view && stage7 && s7
      ? {
          noun: 'audiobooks',
          modeWord: MODE_WORD[mode] ?? mode,
          running: view.running,
          bad: view.bad,
          canStop: !s7.pause,
          stopping: s7.pause ? '' : view.stopping,
          canRunNow: mode !== 'off' && !view.blocked,
          head: working && lines ? `${view.head} · ${lines.stage}` : view.head,
          sub: working && lines ? `${lines.step}${view.sub ? ` · ${view.sub}` : ''}` : view.sub,
          fraction: view.fraction,
          before: view.before ?? '',
          lines: [
            ...(view.cut
              ? [{ text: view.cut.text, testid: 'audio-run-stopped', status: true }]
              : []),
            ...(asked
              ? [
                  {
                    text: 'You asked for a run now. It starts as soon as the cleanup is free.',
                    testid: 'audio-run-asked',
                    status: true
                  }
                ]
              : [])
          ],
          tilesLabel: view.tilesLabel,
          runNowTestid: 'audio-arrivals-run-now'
        }
      : null;
  $: shellHeld =
    shellRun && view?.blocked
      ? {
          title: 'The daily run can’t work yet',
          text: view.blocked,
          link: 'How the library was built ›',
          testid: 'audio-run-blocked'
        }
      : null;
  $: safetyRows = SAFETY.map(
    (r): ShellRow => ({
      key: r.key,
      title: r.title,
      what: r.what,
      figure: safetyFigure(r.key),
      ...(r.key === 'a_safe' ? { tone: rootsBad ? 'bad' : 'ok' } : {})
    })
  );
  const SAFETY_WHY = {
    lead: 'How this page differs from Books, and why.',
    text: 'There is no “Jobs outside the daily run” section: every audiobook job is a step of the daily run. There is no “Changes made” with Undo: audiobook changes are renames and links, and the app has no Undo for them. There is no “Removed books”: nothing is ever deleted. Audiobookshelf’s own data is protected by the snapshot instead.'
  };
</script>

{#if loadError && !status}
  <p class="c-notice mt-6" role="alert">{loadError}</p>
{:else if !status}
  <Shell t="audio" rootTestid="audio-page" loading />
{:else}
  <Shell
    t="audio"
    rootTestid="audio-page"
    {loadError}
    {actionError}
    {busy}
    alert={shellAlert}
    stops={shellStops}
    run={shellRun}
    noRun={shellRun ? '' : (view?.blocked ?? '')}
    held={shellHeld}
    tiles={tiles.map((x) => ({ ...x, act: x.key === 'better' }))}
    stages={strip}
    {openStage}
    {stageText}
    steps={openRows}
    {needs}
    safety={safetyRows}
    safetyWhy={SAFETY_WHY}
    on:alert={() => (panel = { kind: 'safety', key: 'a_safe' })}
    on:resume={(e) => {
      const stop = stops.find((x) => x.key === e.detail);
      if (stop) void resume(stop);
    }}
    on:openStop={(e) => {
      const stop = stops.find((x) => x.key === e.detail);
      if (stop) panel = { kind: stop.panel === 'safety' ? 'safety' : 'step', key: stop.step };
    }}
    on:switch={() => (panel = { kind: 'switch', key: 'switch' })}
    on:runNow={runNow}
    on:stop={stopRun}
    on:held={() => (panel = { kind: 'safety', key: 'built' })}
    on:tile={(e) => (panel = { kind: 'tile', key: e.detail })}
    on:stage={(e) => (stageOpen = pickStage(stageOpen, e.detail))}
    on:step={(e) => (panel = { kind: 'step', key: e.detail })}
    on:need={(e) => openNeed(e.detail)}
    on:safety={(e) => (panel = { kind: 'safety', key: e.detail })}
  />

  {#if panel}
    <StepPanel title={panelTitle} subtitle={panelSub} testid="audio-panel" on:close={closePanel}>
      {#if panel.kind === 'step'}
        <CleanupAudiobooks
          {api}
          {library}
          only={panel.key}
          runTitle={view?.running ? 'In this run' : 'In the last run'}
          runLine={panelLast}
          runFraction={panelHere ? (view?.fraction ?? null) : null}
        />
      {:else if panel.kind === 'question'}
        {#if panel.key === 'a3'}
          <CleanupAudioDups {api} {library} ask />
        {:else if panel.key === 'a8'}
          <CleanupAudioEbooksLists {api} {library} ask />
        {:else}
          <CleanupAudioArrivalsLists
            {api}
            {library}
            ask={panel.key === 'a_chg' ? 'changes' : 'arrivals'}
          />
        {/if}
      {:else if panel.kind === 'tile'}
        {#if view?.runId}
          <CleanupAudioArrivalsLists {api} {library} tile={tileKey} runId={view.runId} />
        {/if}
      {:else}
        <CleanupAudiobooks {api} {library} only={panel.kind === 'switch' ? 'switch' : panel.key} />
      {/if}
    </StepPanel>
  {/if}
{/if}
