<script lang="ts">
  /**
   * @license BSD-3-Clause
   * Copyright (c) 2026, ッツ Reader Authors
   * All rights reserved.
   */

  /**
   * One Calibre library's cleanup page (the redesign approved 2026-12-25): the daily run first,
   * with its stages as a strip and each stage's steps under it; then what needs the user, the
   * jobs outside the run, and the safety records, drawn as the prototype's `pageHTML`
   * (docs/design/prototype) by cleanup-page-shell.svelte, the page the Audiobooks tab draws too.
   * Everything opens in the side panel (step/step-panel.svelte): the daily run's own steps,
   * tiles, question, switch and record are cleanup-arrivals*.svelte; every other step's switch,
   * lists and actions are the card's own (cleanup-library.svelte); a question opens alone.
   */
  import { onDestroy, onMount } from 'svelte';
  import ArrivalsCard from '$lib/components/cleanup/cleanup-arrivals.svelte';
  import CleanupLibrary from '$lib/components/cleanup/cleanup-library.svelte';
  import Question from '$lib/components/cleanup/cleanup-arrivals-question.svelte';
  import Runs from '$lib/components/cleanup/cleanup-arrivals-runs.svelte';
  import Tile from '$lib/components/cleanup/cleanup-arrivals-tile.svelte';
  import Shell, {
    type ShellRow,
    type ShellStep
  } from '$lib/components/cleanup/cleanup-page-shell.svelte';
  import SafetyPanel from '$lib/components/cleanup/cleanup-safety-panel.svelte';
  import SeriesPairs from '$lib/components/cleanup/cleanup-series-pairs.svelte';
  import SharedIdEditions from '$lib/components/cleanup/cleanup-shared-id-editions.svelte';
  import StepNote from '$lib/components/cleanup/step/step-note.svelte';
  import StepPanel from '$lib/components/cleanup/step/step-panel.svelte';
  import StepRun from '$lib/components/cleanup/step/step-run.svelte';
  import {
    RUN_ONLY_STEPS,
    TILE_PANELS,
    pageAcross,
    stepOpens,
    tileSub,
    type ArrivalsStatus
  } from '$lib/cleanup/arrivals-text';
  import {
    type CleanupApi,
    type CleanupLibrarySummary,
    type CleanupStatus
  } from '$lib/cleanup/cleanup-api';
  import { n } from '$lib/cleanup/cleanup-text';
  import type { FormatsStatus } from '$lib/cleanup/formats-text';
  import { OCR_OFF, formatsJob, isOcrOff, ocrState, seriesPairsJob } from '$lib/cleanup/job-states';
  import { needsOf, type Need } from '$lib/cleanup/needs';
  import { epubFollowState } from '$lib/cleanup/placeholders-text';
  import type { QuarantineStatus } from '$lib/cleanup/quarantine-text';
  import { fewerRowsWhy, keptRow } from '$lib/cleanup/safety-text';
  import type { SeriesPairsStatus } from '$lib/cleanup/series-pairs-text';
  import { pairQuestion, pictureLibrary } from '$lib/cleanup/stage3-text';
  import type { TrashStatus } from '$lib/cleanup/trash-text';
  import { heldOf, stopsOf, type StopNote } from '$lib/cleanup/page-notes';
  import { STEP, fewerStagesWhy, stagesOf, type RunStage } from '$lib/cleanup/run-steps';
  import {
    NO_STAGE,
    dayTime,
    dayWord,
    followStage,
    leadNumber,
    pickStage,
    rowResult,
    rowSoFar,
    rowTime,
    runningLines,
    runView,
    stageResult,
    stageSoFar,
    stageTime,
    type RunDetail,
    type StageOpen
  } from '$lib/cleanup/run-view';
  import { failedChecksText } from '$lib/cleanup/check-names';
  import { confirmDestructive } from '$lib/confirm/confirm';
  import { pagePath } from '$lib/data/env';
  import { LibraryApiError } from '$lib/library/api';

  /** This library's client (CleanupApi.withLibrary). */
  export let api: CleanupApi;
  export let library: CleanupLibrarySummary;
  /** The primary library's client: the move by language is run from it for every library. */
  export let primaryApi: CleanupApi;
  /** Every library of the cleanup (the names of the libraries books move to). */
  export let libraries: CleanupLibrarySummary[] = [];

  const POLL_MS = 5000;
  const SLOW_MS = 60_000;
  const DETAIL_MS = 30_000;

  let status: CleanupStatus | null = null;
  let arrivals: ArrivalsStatus | null = null;
  let detail: RunDetail | null = null;
  let detailAt = 0;
  let loadError = '';
  let actionError = '';
  let busy = false;
  let destroyed = false;
  let timer: ReturnType<typeof setTimeout> | undefined;
  let slowTimer: ReturnType<typeof setTimeout> | undefined;
  let now = Date.now();

  /** The questions as the server's counts give them. */
  let found: Need[] = [];
  /** Whether the questions were counted yet (until then the page does not say "nothing waits"). */
  let needsKnown = false;
  let guesses = 0;
  let settleMinutes: number | null = null;
  /** The safety rows' right-hand figures. */
  let safety: Record<string, string> = {};
  /** The row "Removed books, kept for a while": its sentence and figure. */
  let kept = keptRow(library.primary, null, null);
  /** Where each job outside the daily run stands (the right of its row). */
  let jobStates: Record<string, string> = {};

  /** The stage whose steps are open under the strip, and whether it opened by itself. */
  let stageOpen: StageOpen = NO_STAGE;
  /** The setting "Open the working stage by itself"; null until the server said. */
  let autoOpen: boolean | null = null;
  /** The panel that is open: a step, a question, a safety record, the run's switch or a tile's books. */
  let panel: {
    kind: 'step' | 'question' | 'safety' | 'switch' | 'tile';
    key: string;
    /** The question as its tile had it (its count may be gone by the time the panel closes). */
    need?: Need;
  } | null = null;

  $: rules = library.rules;
  // In a library of picture books the copies are told by their pages (the step's own rule).
  $: pictures3 = pictureLibrary(status?.stage3?.progress, status?.target?.present);
  $: needs = found.map((x) =>
    x.step === 's3' ? { ...x, title: pairQuestion(pictures3).title } : x
  );
  $: converts = arrivals?.pairs.some((p) => p.convert) ?? false;
  $: stages = stagesOf({
    stages: rules.stages,
    passes: rules.passes,
    primary: library.primary,
    converts,
    langMove: rules.passes
  });
  $: view = arrivals ? runView(arrivals, stages, detail, now) : null;
  $: lines = view?.at ? runningLines(stages, view.at) : null;
  // The working stage opens by itself and follows the run, unless the user chose during the run.
  $: if (view && autoOpen !== null)
    stageOpen = followStage(stageOpen, view.running && view.at ? view.at.stage : null, autoOpen);
  $: openStage = stageOpen.open !== null && stages[stageOpen.open] ? stageOpen.open : null;
  $: runDetail = view?.running && detail && detail.id === arrivals?.run?.id ? detail : null;
  $: shape = { pictures: converts, settleMinutes };
  $: report = arrivals?.last?.report ?? null;
  // A stage's and step's results are the last finished run's; while a run works they are the
  // running run's own, as far as it got.
  $: lastDetail = !view?.running && detail && detail.id === arrivals?.last?.id ? detail : null;
  $: stops = stopsOf(status, arrivals);
  $: held = heldOf(status);
  $: failing = (status?.checks ?? []).filter((c) => c.required && !c.ok);
  $: other = ['sp', 'fm', 'ef', 'ocr'].filter((id) => id === 'ocr' || rules.passes);
  // The libraries books move to, by their own names (a step's name says where its books go).
  $: manga = libraries.find((l) => !l.primary && l.rules.passes);
  $: english = libraries.find((l) => /^en/i.test(l.language ?? ''));
  $: first = libraries.find((l) => l.primary);
  $: stepNames = {
    ...(manga ? { mv: `Move manga to ${manga.name}` } : {}),
    ...(english ? { lm: `Move English books to ${english.name}` } : {})
  } as Record<string, string>;
  $: stepName = (id: string) => stepNames[id] ?? STEP[id]?.n ?? id;
  $: stepWhat = (id: string) =>
    id === 'scan' && settleMinutes
      ? STEP.scan.w.replace('for a while', `for ${n(settleMinutes)} minutes`)
      : (STEP[id]?.w ?? '');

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
      const [s, a] = await Promise.all([api.status(), rules.arrivals ? api.arrivals() : null]);
      if (destroyed) return;
      status = s;
      arrivals = a;
      now = Date.now();
      loadError = s.available ? '' : `The library cleanup is off on the server: ${s.error ?? ''}`;
      void loadDetail();
    } catch (err) {
      if (!destroyed) loadError = describe(err);
    }
    if (!destroyed)
      timer = setTimeout(
        () => void refresh(),
        document.visibilityState !== 'hidden' ? POLL_MS : POLL_MS * 6
      );
  }

  /** The run's own record: once per finished run, and slowly while a run works. */
  async function loadDetail() {
    const id = arrivals?.run?.id ?? arrivals?.last?.id ?? null;
    if (id === null) return;
    const fresh = detail?.id === id && (!arrivals?.run || Date.now() - detailAt < DETAIL_MS);
    if (fresh) return;
    detailAt = Date.now();
    void loadTiles(id);
    try {
      detail = await api.arrivalsRunDetail(id);
    } catch {
      // An older server has no such answer: the results it would give are left out.
      if (detail?.id !== id) detail = null;
    }
  }

  /** Per tile, the total of its panel's lists for one run (cleanup-arrivals-tile.svelte reads the same). */
  let tileTotals: { run: number; n: Record<string, number> } | null = null;
  async function loadTiles(run: number) {
    try {
      const found: Record<string, number> = {};
      for (const [key, def] of Object.entries(TILE_PANELS)) {
        const r = await pageAcross(def.lists, 0, 1, (list, o, l) =>
          api.arrivalsList(list, o, l, { run })
        );
        // A server that can't list one run's books answers every run's: its totals are not this run's.
        if (r.items.some((it) => it.run_id !== undefined && Number(it.run_id) !== run)) return;
        found[key] = r.total;
      }
      if (!destroyed) tileTotals = { run, n: found };
    } catch {
      // The tiles keep the run's own counts.
    }
  }

  const total = async (
    ask: () => Promise<unknown>,
    pick: (r: never) => unknown
  ): Promise<number> => {
    try {
      const v = pick((await ask()) as never);
      return typeof v === 'number' && Number.isFinite(v) ? v : 0;
    } catch {
      return 0;
    }
  };
  /** One answer of the server, or null when it can't be read (each on its own). */
  async function ask<T>(fn: () => Promise<T>): Promise<T | null> {
    try {
      return await fn();
    } catch {
      return null;
    }
  }
  /** The slower figures: what waits for the user, where the other jobs stand, the safety rows. */
  async function loadSlow() {
    if (destroyed) return;
    clearTimeout(slowTimer);
    const passes = rules.passes;
    const none = Promise.resolve(null);
    // The jobs outside the daily run, each from its own status. "Text from the pages" answers
    // only where the server has it switched in: there it says it is off ("Off"); no answer at
    // all, no state.
    const [sp, fm, ph, ocr] = await Promise.all([
      passes ? ask<SeriesPairsStatus>(() => api.seriesPairs()) : none,
      passes ? ask<FormatsStatus>(() => api.formats()) : none,
      passes ? ask(() => api.placeholders(0, 0)) : none,
      api.ocrBulk().catch((err) => (isOcrOff(err) ? OCR_OFF : null))
    ]);
    const [waiting, review, fits] = await Promise.all([
      needsOf(api, library, primaryApi, arrivals?.reviews ?? 0, { sp, fm }),
      total(
        () => api.review(),
        (r: { total: number }) => r.total
      ),
      total(
        () => api.titleFits(0, 1),
        (r: { total: number }) => r.total
      )
    ]);
    if (destroyed) return;
    guesses = review;
    found = waiting;
    needsKnown = true;
    jobStates = {
      sp: sp ? seriesPairsJob(sp) : '',
      fm: fm ? formatsJob(fm) : '',
      ef: ph ? epubFollowState(ph.epub) : '',
      ocr: typeof ocr === 'string' ? ocr : ocr ? ocrState(ocr) : ''
    };

    const next: Record<string, string> = {};
    if (fits) next.titles = `${n(fits)} ${fits === 1 ? 'title' : 'titles'}`;
    const b = (await ask(() => api.batches()))?.batches.find((x) => x.finishedAt);
    next.changes = b?.finishedAt ? `Last: ${dayTime(b.finishedAt)}` : 'None yet';
    const folder = library.primary ? await ask<QuarantineStatus>(() => api.quarantine()) : null;
    const bin = !library.primary && passes ? await ask<TrashStatus>(() => api.trash()) : null;
    await loadSettings();
    if (destroyed) return;
    kept = keptRow(library.primary, folder, bin);
    safety = next;
    slowTimer = setTimeout(
      () => void loadSlow(),
      document.visibilityState !== 'hidden' ? SLOW_MS : SLOW_MS * 6
    );
  }

  async function loadSettings() {
    try {
      const s = (await api.settings()).settings as unknown as {
        arrivals?: { settleMinutes?: number; openWorkingStage?: boolean };
      };
      settleMinutes = s.arrivals?.settleMinutes ?? null;
      // An older server has no such setting: it starts on.
      autoOpen = s.arrivals?.openWorkingStage ?? true;
    } catch {
      // The sentence stays general; the stage opens as the setting starts.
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
    if (!arrivals) return;
    const ok = await confirmDestructive({
      title: 'Run now?',
      message: [
        'Starts the daily run now instead of waiting for its scheduled time. It does exactly what the scheduled run does.'
      ],
      confirmLabel: 'Run now',
      irreversible: false,
      danger: false
    });
    if (!ok) return;
    await act(() => api.arrivalsRunNow());
    asked = !actionError;
  }

  async function stopRun() {
    const ok = await confirmDestructive({
      title: 'Stop the run?',
      message: [
        'The run stops after the step it is on. Books it already added stay added; the next run picks up the rest.'
      ],
      confirmLabel: 'Stop the run',
      irreversible: false
    });
    if (ok) await act(() => api.arrivalsStop());
  }

  async function resume(stop: StopNote) {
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
        ? api.arrivalsResume()
        : r.kind === 'stage'
          ? api.resumeStage(r.stage)
          : r.kind === 'field'
            ? api.resumeField(r.stage, r.field)
            : Promise.all(r.sites.map((site) => api.resumeSite(site)))
    );
  }

  const MODE_WORD: Record<string, string> = { off: 'Off', analyse: 'Preview', on: 'On' };

  /** Where a stage stands while a run works: done, the one it is on, or not reached yet. */
  // These four are reactive on purpose: the template calls them with only a stage or a row, so
  // as plain functions their lines would not follow the run or its record when those arrive.
  $: stageState = (i: number): 'done' | 'cur' | 'todo' => {
    if (!view?.running || !view.at) return 'done';
    return i < view.at.stage ? 'done' : i === view.at.stage ? 'cur' : 'todo';
  };
  $: rowState = (i: number, j: number): 'done' | 'cur' | 'todo' => {
    const s = stageState(i);
    if (s !== 'cur' || !view?.at) return s;
    return j < view.at.row ? 'done' : j === view.at.row ? 'cur' : 'todo';
  };

  $: stageLine = (g: RunStage, i: number): string => {
    const s = stageState(i);
    if (s === 'todo') return 'not yet';
    if (s === 'cur' && view?.at)
      return `step ${view.at.row + 1} of ${g.steps.length}${view.progress ? ` · ${view.progress}` : ''}`;
    if (view?.running)
      return stageSoFar(g, runDetail) || stageTime(g, arrivals?.run?.times) || 'done';
    return stageResult(g, report, lastDetail);
  };

  $: rowLine = (id: string, i: number, j: number): string => {
    const s = rowState(i, j);
    if (s === 'todo') return 'not yet';
    if (s === 'cur')
      return [view?.at?.part || 'working', view?.progress ?? ''].filter(Boolean).join(' · ');
    if (view?.running)
      return (
        [rowSoFar(id, runDetail), rowTime(id, arrivals?.run?.times)].filter(Boolean).join(' · ') ||
        'done'
      );
    return [rowResult(id, report, lastDetail), rowTime(id, lastDetail?.times)]
      .filter(Boolean)
      .join(' · ');
  };

  $: stageNote = (g: RunStage): string => {
    const stopped = stops.filter((x) => g.steps.includes(x.step)).length;
    if (stopped) return `${n(stopped)} stopped, needs you`;
    const h = g.steps.filter((id) => held[id]).length;
    return h ? `${n(h)} held by a check` : '';
  };

  /** A step of the run that has nothing to open: its row is a line, not a button. */
  $: flat = (id: string) => RUN_ONLY_STEPS.includes(id) && !stepOpens(id, shape);
  /** A step whose switch is not On: what that means for the books you already have. */
  $: modeTag = (id: string): string => {
    const k = /^s([1-5])$/.exec(id)?.[1];
    const mode = k ? status?.stages.find((x) => x.stage === Number(k) && x.built)?.mode : null;
    return mode === 'analyse' ? 'older books: lists only' : mode === 'off' ? 'off' : '';
  };
  $: needOf = (id: string) => needs.find((x) => x.step === id);
  const firstSentence = (text: string) => `${text.split('. ')[0].replace(/\.$/, '')}.`;

  $: panelKey = panel?.key ?? '';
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
      ? stageTime(stages[openStage], view?.running ? arrivals?.run?.times : lastDetail?.times)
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
            what: flat(id) ? stepWhat(id) : firstSentence(stepWhat(id)),
            flat: flat(id),
            lead: val.lead,
            rest: val.rest,
            tags
          };
        });

  /** “Best guesses you can check”: its panel's own subtitle ("14,676 in all · optional: …"). */
  let reviewSub = '';

  /** A tile of "Needs you" opens its question alone, in one click. */
  function openNeed(need: Need) {
    panel = { kind: 'question', key: need.step, need };
  }
  function closePanel() {
    panel = null;
    reviewSub = '';
    void refresh();
    void loadSlow();
  }

  const SAFETY: { key: string; title: string; what: string }[] = [
    {
      key: 'checks',
      title: 'Safety checks',
      what: 'Checked before every batch of changes. If one fails, nothing is written to Calibre until it passes.'
    },
    {
      key: 'changes',
      title: 'Changes made',
      what: 'Every batch written to Calibre, newest first. Each can be opened and undone.'
    },
    {
      key: 'runs',
      title: 'Daily runs',
      what: 'Every run, with what it added, skipped and left for you.'
    },
    { key: 'kept', title: 'Removed books, kept for a while', what: '' },
    {
      key: 'titles',
      title: 'Shortened titles',
      what: 'Titles cut to fit Calibre’s folder names, with the title as it was.'
    },
    {
      key: 'once',
      title: 'Finished one-time jobs',
      what: 'A repair that ran once and whose cause is fixed. Kept as a record.'
    }
  ];
  /** The records the page's own panel draws (cleanup-safety-panel.svelte). */
  const RECORDS = ['checks', 'changes', 'kept', 'titles', 'once'];
  $: hasRow = (key: string) =>
    (key !== 'runs' || rules.arrivals) &&
    (key !== 'kept' || rules.passes || library.primary) &&
    (key !== 'once' || rules.passes) &&
    (key !== 'titles' || !!safety.titles);
  $: safetyFigure = (key: string): string => {
    if (key === 'checks')
      return failing.length
        ? `${n(failing.length)} of ${n(status?.checks.length ?? 0)} ${failing.length === 1 ? 'fails' : 'fail'}`
        : `All ${n(status?.checks.length ?? 0)} pass`;
    if (key === 'runs') {
      if (arrivals?.run) return `Run ${arrivals.run.id} · running`;
      return arrivals?.last
        ? `Run ${arrivals.last.id} · ${dayWord(arrivals.last.startedAt, now)}`
        : 'None yet';
    }
    if (key === 'kept') return kept.figure;
    if (key === 'once') return '1 job';
    return safety[key] ?? '';
  };
  $: safetyRows = SAFETY.filter((r) => hasRow(r.key)).map(
    (r): ShellRow => ({
      key: r.key,
      title: r.title,
      what: r.key === 'kept' ? kept.what : r.what,
      figure: safetyFigure(r.key),
      ...(r.key === 'checks' ? { tone: failing.length ? 'bad' : 'ok' } : {})
    })
  );
  // A library with fewer rows than the first one says which and why.
  $: safetyWhy =
    library.primary || !first
      ? null
      : fewerRowsWhy(
          first.name,
          ['kept', 'titles', 'once'].filter((k) => !hasRow(k))
        );
  $: jobRows = other.map(
    (id): ShellRow => ({
      key: id,
      title: stepName(id),
      what: stepWhat(id),
      figure: jobStates[id] ?? ''
    })
  );

  // A tile's number is the total of the very lists its panel pages through, asked of the server
  // for the same run, so the two can't differ; until that answer is in (or from a server that
  // can't list one run's books) it is the run's own count.
  $: tiles = (view?.tiles ?? []).map((t) => ({
    ...t,
    count: tileTotals && tileTotals.run === view?.runId ? (tileTotals.n[t.key] ?? t.count) : t.count
  }));
  $: tileCount = (key: string) => tiles.find((t) => t.key === key)?.count ?? 0;
  $: panelNeed = panel?.kind === 'question' ? (needOf(panel.key) ?? panel.need) : undefined;
  $: panelTitle = !panel
    ? ''
    : panel.kind === 'step'
      ? stepName(panel.key)
      : panel.kind === 'question'
        ? (panelNeed?.title ?? '')
        : panel.kind === 'switch'
          ? 'The daily run’s switch'
          : panel.kind === 'tile'
            ? (TILE_PANELS[panel.key]?.title ?? '')
            : panel.key === 'runs'
              ? 'Daily runs'
              : 'Best guesses you can check';
  $: panelSub = !panel
    ? ''
    : panel.kind === 'step'
      ? stepWhat(panel.key)
      : panel.kind === 'question'
        ? `${n(panelNeed?.count ?? 0)} to decide · ${panelNeed?.until ?? ''} · from the step “${stepName(panel.key)}”`
        : panel.kind === 'switch'
          ? 'Whether the run adds new books at all'
          : panel.kind === 'tile'
            ? tileSub(tileCount(panel.key), !!view?.running)
            : panel.key === 'runs'
              ? `Every run of ${library.name}, newest first`
              : reviewSub;
  /** The open step's place in the run (null: a job outside it). */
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
    status && (failing.length || !status.sidecar.online)
      ? {
          title: 'Nothing is being written to Calibre.',
          text: `${
            failing.length
              ? failedChecksText(failing)
              : 'A safety check failed: the helper that writes to Calibre is not running.'
          } Reading books is not affected. Writing starts again by itself when the check passes.`,
          button: 'See the checks',
          testid: 'cleanup-not-writing'
        }
      : null;
  $: shellStops = stops.map((x) => ({
    key: x.key,
    title: x.title,
    detail: x.detail,
    resumeLabel: x.resume ? x.resumeLabel : null,
    openLabel: x.step !== 'run' ? 'Open the step ›' : null
  }));
  $: working = !!view?.running && !!lines;
  $: shellRun =
    arrivals && view
      ? {
          noun: 'books',
          modeWord: MODE_WORD[arrivals.mode] ?? arrivals.mode,
          running: view.running,
          bad: view.bad,
          canStop: true,
          canRunNow: arrivals.mode !== 'off',
          head: working && lines ? `${view.head} · ${lines.stage}` : view.head,
          sub: working && lines ? `${lines.step}${view.sub ? ` · ${view.sub}` : ''}` : view.sub,
          fraction: view.fraction,
          before: view.before ?? '',
          lines: [
            ...(asked
              ? [
                  {
                    text: 'You asked for a run now. It starts as soon as the cleanup is free.',
                    testid: 'cleanup-run-asked',
                    status: true
                  }
                ]
              : []),
            ...(arrivals.otherRun
              ? [
                  {
                    text: `Another library’s run (run ${arrivals.otherRun.id}) is working now; this library’s run starts after it.`,
                    testid: 'cleanup-run-other'
                  }
                ]
              : [])
          ],
          tilesLabel: view.tilesLabel,
          runNowTestid: 'cleanup-run-now'
        }
      : null;
  $: shellHeld =
    arrivals?.importProblem && arrivals.mode !== 'off'
      ? {
          title: 'The download folder is not being read',
          text: `${arrivals.importProblem.replace(/\.$/, '')}. Books added in Calibre are still checked.`,
          link: 'Open its setting',
          href: `${pagePath}/cleanup?tab=settings#cleanup-set-arrivals`,
          testid: 'cleanup-run-folder'
        }
      : null;
</script>

{#if loadError && !status}
  <p class="c-notice mt-6" role="alert">{loadError}</p>
{:else if !status}
  <Shell t="cleanup" rootTestid="cleanup-books" loading />
{:else if !rules.arrivals}
  <!-- A library whose language has no rules: stage 1 and the safety checks, as they were. -->
  <CleanupLibrary {api} primary={library.primary} />
{:else}
  <Shell
    t="cleanup"
    rootTestid="cleanup-books"
    {loadError}
    {actionError}
    {busy}
    alert={shellAlert}
    stops={shellStops}
    run={shellRun}
    held={shellHeld}
    tiles={tiles.map((x) => ({ ...x, act: x.key === 'look' }))}
    stages={strip}
    {openStage}
    {stageText}
    steps={openRows}
    stagesWhy={fewerStagesWhy(library, libraries)}
    {needs}
    {needsKnown}
    optional={guesses
      ? `${n(guesses)} best guesses you can check. The cleanup already used its best guess for each. Nothing waits for these.`
      : ''}
    jobs={jobRows}
    safety={safetyRows}
    {safetyWhy}
    on:alert={() => (panel = { kind: 'safety', key: 'checks' })}
    on:resume={(e) => {
      const stop = stops.find((x) => x.key === e.detail);
      if (stop) void resume(stop);
    }}
    on:openStop={(e) => {
      const stop = stops.find((x) => x.key === e.detail);
      if (stop) panel = { kind: 'step', key: stop.step };
    }}
    on:switch={() => (panel = { kind: 'switch', key: 'switch' })}
    on:stop={stopRun}
    on:runNow={runNow}
    on:tile={(e) => (panel = { kind: 'tile', key: e.detail })}
    on:stage={(e) => (stageOpen = pickStage(stageOpen, e.detail))}
    on:step={(e) => (panel = { kind: 'step', key: e.detail })}
    on:need={(e) => openNeed(e.detail)}
    on:optional={() => (panel = { kind: 'safety', key: 'review' })}
    on:job={(e) => (panel = { kind: 'step', key: e.detail })}
    on:safety={(e) => (panel = { kind: 'safety', key: e.detail })}
  />

  {#if panel && panel.kind === 'safety' && RECORDS.includes(panel.key)}
    <SafetyPanel
      {api}
      {library}
      {libraries}
      record={panel.key}
      {status}
      on:close={closePanel}
      on:step={(e) => (panel = { kind: 'step', key: e.detail })}
    />
  {:else if panel}
    <StepPanel title={panelTitle} subtitle={panelSub} testid="cleanup-panel" on:close={closePanel}>
      {#if panel.kind === 'step'}
        {#each stops.filter((x) => x.step === panelKey) as stop (stop.key)}
          <StepNote title="Stopped until you act" text="{stop.title}. {stop.detail}">
            {#if stop.resume}
              <button
                class="c-btn c-btn-primary c-btn-sm"
                disabled={busy}
                on:click={() => resume(stop)}>{stop.resumeLabel}</button
              >
            {/if}
          </StepNote>
        {/each}
        {#if held[panelKey]}
          <StepNote kind="held" title="Held by a check" text={held[panelKey].join(' ')} />
        {/if}
        <!-- The step's own "Where it stands" places itself above this block (step-run.svelte). -->
        {#if panelAt && panelLast}
          <StepRun
            title={view?.running ? 'In this run' : 'In the last run'}
            line={panelLast}
            fraction={panelHere ? (view?.fraction ?? null) : null}
          />
        {/if}
        {#if RUN_ONLY_STEPS.includes(panelKey)}
          <ArrivalsCard {api} step={panelKey} {settleMinutes} libraryId={library.id} />
        {:else if panelKey === 'lm'}
          {#if !library.primary}
            <p class="cb-note">
              This step is run from the first library and reads every library’s books.
            </p>
          {/if}
          <CleanupLibrary api={primaryApi} primary only="lm" {stepNames} />
        {:else}
          <CleanupLibrary {api} primary={library.primary} only={panelKey} {stepNames} />
        {/if}
      {:else if panel.kind === 'question'}
        {#if panelKey === 'compare'}
          <Question {api} libraryId={library.id} />
        {:else if panelKey === 'sid'}
          <SharedIdEditions {api} />
        {:else if panelKey === 'sp'}
          <SeriesPairs {api} question />
        {:else if panelKey === 'lm'}
          <!-- The move by language is run from the first library for every library. -->
          <CleanupLibrary api={primaryApi} primary only="lm" question {stepNames} />
        {:else}
          <CleanupLibrary {api} primary={library.primary} only={panelKey} question {stepNames} />
        {/if}
      {:else if panel.kind === 'switch'}
        <ArrivalsCard {api} only={['switch']} libraryId={library.id} />
      {:else if panel.kind === 'tile'}
        {#if view?.runId}
          <Tile
            {api}
            tile={panel.key}
            runId={view.runId}
            pictures={converts}
            libraryId={library.id}
          />
        {/if}
      {:else if panel.key === 'runs'}
        <Runs {api} {settleMinutes} libraryId={library.id} />
      {:else}
        <CleanupLibrary
          {api}
          primary={library.primary}
          only={panel.key}
          bind:subtitle={reviewSub}
        />
      {/if}
    </StepPanel>
  {/if}
{/if}

<style>
  .cb-note {
    color: var(--c-muted);
    font-size: 14px;
  }
</style>
