<script lang="ts">
  /**
   * The picture reader (docs/design/picture-reader.md section 5; package 1): one page of a
   * picture book at a time, read from this device's page store (lib/picture-reader/) and,
   * for a page that is not here yet, from the server.
   *
   * Shown by the reader's door (routes/b/+page.svelte) for a book that was opened in the
   * picture reader on this device. It shares the text reader's bars (the same per-device
   * lists), keys, Save my place, Complete book, reading status, fullscreen and tab title.
   * Nothing here is used by the text reader.
   */
  import { createEventDispatcher, onDestroy, onMount, tick } from 'svelte';
  import { quintInOut } from 'svelte/easing';
  import { fly } from 'svelte/transition';
  import { swipe } from 'svelte-gestures';
  import Fa from 'svelte-fa';
  import { faNoteSticky, faPause, faPlay, faSpinner } from '@fortawesome/free-solid-svg-icons';
  import { goto } from '$app/navigation';
  import BookCompletionConfetti from '$lib/components/book-reader/book-completion-confetti/book-completion-confetti.svelte';
  import AddToCollectionDialog from '$lib/components/collections/add-to-collection-dialog.svelte';
  import BookStateDialog from '$lib/components/library/book-state-dialog.svelte';
  import { mergeEntries } from '$lib/components/merged-header-icon/merged-entries';
  import MessageDialog from '$lib/components/message-dialog.svelte';
  import { confirmDestructive } from '$lib/confirm/confirm';
  import { completeBookCopy, leaveUnbookmarkedCopy } from '$lib/confirm/confirm-copy';
  import { dialogManager } from '$lib/data/dialog-manager';
  import { pagePath } from '$lib/data/env';
  import { fullscreenManager } from '$lib/data/fullscreen-manager';
  import { logger } from '$lib/data/logger';
  import {
    addCharactersOnCompletion$,
    adjustStatisticsAfterIdleTime$,
    autoBookmark$,
    autoBookmarkTime$,
    bookReaderKeybindMap$,
    confirmClose$,
    customThemes$,
    database,
    disableWheelNavigation$,
    einkMode$,
    manualBookmark$,
    readerBottomBar$,
    showCharacterCounter$,
    showPercentage$,
    skipKeyDownListener$,
    startDayHoursForTracker$,
    statisticsEnabled$,
    swipeThreshold$,
    theme$,
    trackerAutoPause$,
    trackerAutostartTime$,
    trackerIdleTime$,
    trackerLongPressTime$,
    zenMode$
  } from '$lib/data/store';
  import { TrackerAutoPause } from '$lib/components/book-reader/book-reading-tracker/book-reading-tracker';
  import { AutoStartGate } from '$lib/components/book-reader/book-reading-tracker/tracker-auto';
  import { longPressHandler } from '$lib/functions/long-press-handler';
  import { randomId } from '$lib/functions/secure-context';
  import type { NowReadingReporter } from '$lib/discord-status/now-reading';
  import { reporterForBook } from '$lib/discord-status/reporter-for-book';
  import { watchCover } from '$lib/discord-status/watch-cover';
  import { getDateKey } from '$lib/functions/statistic-util';
  import { FirstTurn } from '$lib/picture-reader/first-turn';
  import { PageTimer, pagesLeft } from '$lib/picture-reader/page-timer';
  import { resolveBottomBar } from '$lib/reader-toolbar/toolbar-layout';
  import { lazyRecorderDeps, SessionRecorder } from '$lib/stats/session-recorder';
  import { availableThemes, EINK_THEME_OPTION, themeColors } from '$lib/data/theme-option';
  import { formatPageTitle } from '$lib/functions/format-page-title';
  import { clickOutside } from '$lib/functions/use-click-outside';
  import { dummyFn } from '$lib/functions/utils';
  import { leavingForgetsLastBook } from '$lib/home/open-target';
  import { setOpenInReader } from '$lib/library/offline/open-in-reader';
  import { readerSwitchPath } from '$lib/anki/reader-link';
  import { takePendingJump } from '$lib/notes/pending-jump';
  import { PageListChanged, PartError } from '$lib/picture-reader/page-download';
  import {
    carriedPage,
    chapterAt,
    chapterStep,
    clampPage,
    pageFraction,
    partKey,
    partsOfPage,
    type Part,
    type StoredPage,
    type TextBlock
  } from '$lib/picture-reader/page-list';
  import { pageOfPosition, recordPagePosition } from '$lib/picture-reader/page-place';
  import { sizeOfBlob } from '$lib/picture-reader/picture-size';
  import {
    clampZoom,
    isWide,
    lookFilter,
    looksLikeStrip,
    nearestZoomStep,
    pairStarts,
    readBookView,
    resolveView,
    screenPages,
    screenTurnCount,
    viewChoiceOf,
    writeBookView,
    zoomStep,
    type BookView,
    type PageSize,
    type PictureView
  } from '$lib/picture-reader/views';
  import { keyboardMayBeOpen, nextReaderSize } from '$lib/functions/on-screen-keyboard';
  import { getPageDownloads, savedPercent } from '$lib/picture-reader/picture-books';
  import { noteDoor } from '$lib/picture-reader/picture-door';
  import {
    getPictureStore,
    type PageCopyError,
    type PictureBook
  } from '$lib/picture-reader/picture-db';
  import {
    directionOf,
    fitOf,
    type PictureFit,
    pagesAheadOf,
    pictureReaderDim$,
    pictureReaderDirection$,
    pictureReaderFit$,
    pictureReaderGreyscale$,
    pictureReaderInvert$,
    pictureReaderKeepZoom$,
    pictureReaderPageText$,
    pictureReaderPageTextMinSize$,
    pictureReaderPagesAhead$,
    pictureReaderView$
  } from '$lib/picture-reader/settings';
  import {
    fitScrolls,
    pagesToKeep,
    placeToOffer,
    tapZone,
    turnForKey,
    turnForSwipe,
    turnForTap,
    turnForWheel,
    type OtherPlace,
    type Turn
  } from '$lib/picture-reader/turning';
  import type { HeaderEvent } from '$lib/reader-toolbar/toolbar-entries';
  import { positionPromptEnabled$, readingStatusSettleSeconds$ } from '$lib/sync/settings';
  import { onKeydownReader } from '../../../routes/b/on-keydown-reader';
  import BookmarkNameDialog from '$lib/components/book-reader/bookmark-name-dialog.svelte';
  import {
    defaultPageBookmarkName,
    pageBookmarkPlace,
    pageBookmarks,
    type PageBookmark
  } from '$lib/picture-reader/page-bookmarks';
  import ContentsDialog from './contents-dialog.svelte';
  import DeviceRoomDialog from './device-room-dialog.svelte';
  import PageJumpDialog from './page-jump-dialog.svelte';
  import PageOverviewDialog from './page-overview-dialog.svelte';
  import PageTimerDialog from './page-timer-dialog.svelte';
  import PageAnkiNotice from './page-anki-notice.svelte';
  import { getCharacterCount } from '$lib/functions/get-character-count';
  import PageCropDialog from './page-crop-dialog.svelte';
  import PageSearchDialog from './page-search-dialog.svelte';
  import { ankiAutoEnrich$, ankiNoticeSeconds$ } from '$lib/anki/settings';
  import { pageLinkPath } from '$lib/anki/reader-link';
  import type { AutoEnricher, NewCard } from '$lib/anki/auto-enrich';
  import type { ReaderEnrichContext, ReaderEnrichOutcome } from '$lib/anki/reader-enrich';
  import { sharedPopupWatch, type DictionaryPopupWatch } from '$lib/dictionary/popup-watch';
  import {
    bubbleText,
    findOnPages,
    pageSentence,
    type Crop,
    type PageSentence
  } from '$lib/picture-reader/page-anki';
  import PageTextDialog from './page-text-dialog.svelte';
  import {
    loadFixes,
    PAGE_TEXT_FIX_KIND,
    removeFix,
    saveFix,
    withFixes,
    type FixResult,
    type PageTextBubble,
    type PageTextFix
  } from '$lib/picture-reader/page-text-fix';
  import PageTextLayer from './page-text-layer.svelte';
  import PageViewDialog from './page-view-dialog.svelte';
  import {
    byPage,
    pageTextMinSizeOf,
    pageTextModeOf,
    textOfPage,
    wordPageText,
    type PageText,
    type StoredPageText
  } from '$lib/picture-reader/page-text';
  import { refreshPageText, storedPageText } from '$lib/picture-reader/picture-books';
  import PictureReaderHeader from './picture-reader-header.svelte';

  /** The book's entry in the `books` store (`/b?id=`). */
  export let localId: number;

  const dispatch = createEventDispatcher<{ notHere: number }>();
  const store = getPictureStore();
  const downloads = getPageDownloads();
  const views = downloads.views;

  type Item =
    | { page: number; kind: 'picture'; url: string }
    | { page: number; kind: 'text'; blocks: TextBlock[]; urls: (string | null)[] };
  /**
   * What is on screen: the first page shown and, in the paged views, its one or two pages.
   * `half`: the page is a wide picture shown half by half (0 the half read first, 1 the
   * other); null for a page shown whole. In the continuous view `items` is empty: the strip
   * draws its own pages.
   */
  type Shown = { page: number; items: Item[]; half: 0 | 1 | null };

  let book: PictureBook | null = null;
  let bookId = '';
  let title = '';
  let pages: StoredPage[] = [];
  /** The page being read (from 0). */
  let page = 0;
  /** The saved place, or null when none is saved yet. */
  let savedPage: number | null = null;
  let shown: Shown | null = null;
  let showToken = 0;
  /** A page has been on its way for longer than a moment. */
  let waiting = false;
  let problem: { reason: PageCopyError | 'changed' | 'other'; page: number } | null = null;
  let notice = '';
  let destroyed = false;
  let stage: HTMLElement | undefined;

  /**
   * The text over the pages (package 2): what this device keeps for the book, then the
   * server's when it can be asked. It belongs to one version of the page list; text of
   * another version is never laid over these pages.
   */
  let pageText: StoredPageText | null = null;
  /** The server was asked and answered (so "not read yet" is known, not guessed). */
  let pageTextAsked = false;
  $: textFits = !!pageText && !!book && pageText.version === book.version;
  /**
   * Readings the user fixed by hand (package 7): laid over the text when it is shown, so the
   * layer, lookups, Anki, search and the characters counted all take the fixed text. The text
   * kept on the device is never changed.
   */
  let fixes: PageTextFix[] = [];
  $: laid = withFixes(textFits ? pageText : null, fixes, (n) => {
    const at = pages[n];
    return at?.kind === 'picture' ? at.part : undefined;
  });
  $: shownText = laid.text;
  $: textPages = byPage(shownText);
  $: hasPageText = textFits && !!pageText?.text;
  $: textMode = pageTextModeOf($pictureReaderPageText$);
  $: textMinSize = pageTextMinSizeOf($pictureReaderPageTextMinSize$);

  // ---------------------------------------------------------------------------
  // Anki (package 4): "Enrich last card" from a picture book. The sentence is a bubble's
  // text (the user's selection, the bubble last looked at, or the card's own sentence found
  // on the pages), the picture is that page, the link opens it. Every step is caught: Anki
  // never gets in the way of reading.
  // ---------------------------------------------------------------------------

  let coverImage: Blob | string | undefined;
  let ankiNotice = '';
  let ankiRows: ReaderEnrichOutcome[] = [];
  let ankiSetup = false;
  let ankiBusy = false;
  let ankiQueued = false;
  let ankiTimer: ReturnType<typeof setTimeout> | undefined;
  /** The page's picture the last tap wrote: it can be framed from the notice. */
  let ankiFrame: { noteId: number; field: string; value: string; page: number } | null = null;
  let ankiPicturePage = 0;
  let ankiChain: Promise<void> = Promise.resolve();
  let autoEnricher: AutoEnricher | undefined;
  let popupWatch: DictionaryPopupWatch | undefined;
  /** The bubble under the pointer, the last lookup, and the last selection inside a bubble. */
  let bubbleSeen: { n: number; text: string } | null = null;
  let lookupLast: PageSentence | null = null;
  let selectedLast: {
    text: string;
    n: number;
    bubble: string;
    at: number;
    byUser: boolean;
  } | null = null;
  $: hasWordPages = pages.some((p) => p.kind === 'text');
  $: canSearch = hasPageText || hasWordPages;
  $: canEnrich = hasPageText && !!bookId;
  $: if (canEnrich) startAutoEnrich();
  $: ankiInBar =
    canEnrich && !!resolveBottomBar($readerBottomBar$).find((e) => e.id === 'anki')?.shown;

  function ankiExclusive(task: () => Promise<void>): Promise<void> {
    const run = ankiChain.then(task, task);
    ankiChain = run.catch(() => undefined);
    return run;
  }

  /** The bubble an element belongs to: on the page, or in "Text of this page". */
  function bubbleOf(target: EventTarget | Node | null): { n: number; text: string } | null {
    const element =
      target instanceof Element ? target : target instanceof Node ? target.parentElement : null;
    const block = element?.closest('.pt-block');
    if (block instanceof HTMLElement) {
      const n = Number(block.closest<HTMLElement>('[data-testid=page-text-layer]')?.dataset.n);
      const text = bubbleText(textPages.get(n), Number(block.dataset.block));
      return text ? { n, text } : null;
    }
    const listed = element?.closest('.ptd-bubble');
    if (listed instanceof HTMLElement) {
      return { n: Number(listed.dataset.n), text: listed.textContent ?? '' };
    }
    return null;
  }

  function onAnkiPointer(event: Event) {
    const hit = bubbleOf(event.target);
    if (!hit) return;
    bubbleSeen = hit;
    // A tap on a bubble is looking at it.
    if (event.type === 'pointerdown') lookupLast = pageSentence(hit.text, hit.n, Date.now());
  }

  function onAnkiSelection() {
    try {
      const selection = window.getSelection();
      if (!selection || selection.isCollapsed || !selection.rangeCount) return;
      const hit = bubbleOf(selection.anchorNode);
      const text = selection.toString().replace(/\s+/g, '');
      if (!hit || !text) return;
      selectedLast = {
        text,
        n: hit.n,
        bubble: hit.text,
        at: Date.now(),
        byUser: popupWatch?.selectionByUser ?? true
      };
    } catch {
      // Only this selection is not offered to Enrich.
    }
  }

  /** A dictionary popup showed a word: the bubble it is in is the last lookup. */
  function onAnkiPopup(change: { kind: string }) {
    if (change.kind === 'close') return;
    const now = Date.now();
    const word =
      selectedLast && !selectedLast.byUser && now - selectedLast.at < 2000 ? selectedLast : null;
    const hit = word ? { n: word.n, text: word.bubble } : bubbleSeen;
    if (hit) lookupLast = pageSentence(hit.text, hit.n, now, word?.text ?? '');
  }

  function closeAnkiNotice() {
    clearTimeout(ankiTimer);
    ankiNotice = '';
    ankiRows = [];
    ankiFrame = null;
  }

  function sayAnki(message: string) {
    clearTimeout(ankiTimer);
    ankiSetup = false;
    ankiRows = [];
    ankiFrame = null;
    ankiNotice = message;
  }

  function showAnkiOutcome(outcomes: ReaderEnrichOutcome[]) {
    clearTimeout(ankiTimer);
    ankiNotice = outcomes.map((o) => o.message).join(' ');
    ankiRows = outcomes;
    ankiSetup = outcomes.some((o) => o.unmapped);
    const last = outcomes[outcomes.length - 1];
    ankiFrame =
      outcomes.length === 1 && last?.picture && last.noteId !== undefined
        ? {
            noteId: last.noteId,
            field: last.picture.field,
            value: last.picture.value,
            page: last.picture.page ?? ankiPicturePage
          }
        : null;
    const seconds = Number($ankiNoticeSeconds$) || 0;
    // Longer while the picture can be framed from it.
    if (seconds > 0)
      ankiTimer = setTimeout(closeAnkiNotice, Math.max(seconds, ankiFrame ? 10 : 0) * 1000);
  }

  async function pictureBlob(n: number): Promise<Blob | null> {
    const target = pages[n];
    if (!target || target.kind !== 'picture') return null;
    const value = await downloads.part(bookId, target.part).catch(() => undefined);
    return value instanceof Blob ? value : null;
  }

  function ankiContext(
    sentence: Pick<ReaderEnrichContext, 'selection' | 'lookup' | 'placeCardSentence'>
  ): ReaderEnrichContext {
    const here = page;
    return {
      localId,
      localTitle: title,
      coverImage,
      ...sentence,
      noSentenceReason:
        'select text in a speech bubble or look a word up first; the card has no sentence of its own that is on this book’s pages',
      readingPosition: here,
      bookCharacters: pageCount,
      linkPath: (id, used) => pageLinkPath(id, (used as PageSentence | null)?.page ?? here),
      picture: async (id, used) => {
        const n = (used as PageSentence | null)?.page ?? here;
        const blob = await pictureBlob(n);
        if (!blob) return { skip: `page ${n + 1} has no picture that could be read` };
        ankiPicturePage = n;
        const { pagePictureFile } = await import('$lib/picture-reader/page-anki-send');
        return pagePictureFile(id ?? `local-${localId}`, n, blob, null);
      },
      noAudioReason: 'a picture book has no sentence audio'
    };
  }

  async function enrichAnkiCard() {
    showHeader = false;
    if (ankiQueued || !canEnrich) return;
    // What the tap means is taken now; an automatic run in progress finishes first.
    ankiQueued = true;
    const near = page;
    const selected = selectedLast;
    const context = ankiContext({
      selection: selected
        ? {
            at: selected.at,
            byUser: selected.byUser,
            sentence: () => pageSentence(selected.text, selected.n, selected.at)
          }
        : null,
      lookup: lookupLast,
      placeCardSentence: (text) => findOnPages(shownText, text, near, Date.now())
    });
    try {
      await ankiExclusive(async () => {
        ankiBusy = true;
        sayAnki('Sending to Anki…');
        try {
          const { enrichFromReader } = await import('$lib/anki/reader-enrich');
          const outcome = await enrichFromReader(context);
          // Enriched by hand: never enriched by itself afterwards.
          autoEnricher?.markHandled(outcome.noteId);
          showAnkiOutcome([outcome]);
        } catch (error) {
          sayAnki(`Could not enrich the card: ${(error as Error)?.message ?? error}`);
          logger.warn(`Anki: ${ankiNotice}`);
        } finally {
          ankiBusy = false;
        }
      });
    } finally {
      ankiQueued = false;
    }
  }

  /** Cards just made with a dictionary, whose sentences are on the pages just read. */
  async function autoEnrichCards(cards: NewCard[]) {
    if (!cards.length || !canEnrich) return;
    ankiBusy = true;
    sayAnki('Sending to Anki…');
    try {
      const { enrichFromReader } = await import('$lib/anki/reader-enrich');
      const outcomes: ReaderEnrichOutcome[] = [];
      for (const { note, sentence } of cards) {
        outcomes.push(
          await enrichFromReader(
            ankiContext({ selection: null, lookup: null, placeCardSentence: () => sentence }),
            note
          )
        );
      }
      showAnkiOutcome(outcomes);
    } catch (error) {
      sayAnki(`Could not enrich the new card: ${(error as Error)?.message ?? error}`);
      logger.warn(`Anki: ${ankiNotice}`);
    } finally {
      ankiBusy = false;
    }
  }

  /** "Frame the picture": the part of the page the card keeps, drawn by the user. */
  async function frameAnkiPicture() {
    const frame = ankiFrame;
    if (!frame || ankiBusy) return;
    clearTimeout(ankiTimer);
    const blob = await pictureBlob(frame.page);
    if (!blob) return;
    const answer = await ask<{ crop: Crop | null }>(PageCropDialog, {
      title,
      blob,
      pageLabel: `Page ${frame.page + 1}`
    });
    if (!answer) return;
    await ankiExclusive(async () => {
      ankiBusy = true;
      try {
        const { framePicture } = await import('$lib/picture-reader/page-anki-send');
        const value = await framePicture({
          noteId: frame.noteId,
          field: frame.field,
          written: frame.value,
          bookKey: bookId || `local-${localId}`,
          page: frame.page,
          blob,
          crop: answer.crop
        });
        const kept = { ...frame, value };
        sayAnki(
          answer.crop
            ? 'The card now shows the framed part of the page.'
            : 'The card shows the whole page again.'
        );
        ankiFrame = kept;
        const seconds = Number($ankiNoticeSeconds$) || 0;
        if (seconds > 0) ankiTimer = setTimeout(closeAnkiNotice, Math.max(seconds, 10) * 1000);
      } catch (error) {
        sayAnki(`Could not frame the picture: ${(error as Error)?.message ?? error}`);
        ankiFrame = frame;
      } finally {
        ankiBusy = false;
      }
    });
  }

  let autoLoading = false;
  function startAutoEnrich() {
    // Only for a book that can be enriched: Anki is never asked from a book without page text.
    if (destroyed || autoLoading || autoEnricher || !canEnrich || !ankiAutoEnrich$.getValue()) {
      return;
    }
    autoLoading = true;
    import('$lib/anki/reader-auto-enrich')
      .then(({ createReaderAutoEnricher }) => {
        if (destroyed) return;
        autoEnricher = createReaderAutoEnricher({
          exclusive: ankiExclusive,
          enrich: autoEnrichCards,
          // Only the pages just read: the same words may stand elsewhere in the book.
          place: (text) =>
            canEnrich
              ? findOnPages(shownText, text, page, Date.now(), {
                  from: page - 4,
                  to: lastShown + 1
                })
              : null,
          log: (message) => logger.warn(message)
        });
        autoEnricher.start();
      })
      .catch((error) => logger.warn(`Anki: automatic enrichment off: ${error?.message ?? error}`))
      .finally(() => (autoLoading = false));
  }

  function onAnkiVisible() {
    if (document.visibilityState === 'visible' && ankiAutoEnrich$.getValue()) {
      void autoEnricher?.check();
    }
  }

  onMount(() => {
    let release = () => undefined as void;
    let stopPopups = () => undefined as void;
    try {
      const popups = sharedPopupWatch(document, (message) => logger.warn(message));
      popupWatch = popups.watch;
      release = popups.release;
      stopPopups = popups.watch.subscribe(onAnkiPopup);
    } catch (error) {
      logger.warn(`Anki: lookups not seen: ${(error as Error)?.message ?? error}`);
    }
    document.addEventListener('selectionchange', onAnkiSelection);
    document.addEventListener('pointerover', onAnkiPointer, { passive: true });
    document.addEventListener('pointerdown', onAnkiPointer, { passive: true });
    document.addEventListener('visibilitychange', onAnkiVisible);
    const autoSetting = ankiAutoEnrich$.subscribe((on) => {
      if (on) autoEnricher?.reset();
      startAutoEnrich();
    });
    return () => {
      autoSetting.unsubscribe();
      autoEnricher?.stop();
      stopPopups();
      release();
      popupWatch = undefined;
      clearTimeout(ankiTimer);
      document.removeEventListener('selectionchange', onAnkiSelection);
      document.removeEventListener('pointerover', onAnkiPointer);
      document.removeEventListener('pointerdown', onAnkiPointer);
      document.removeEventListener('visibilitychange', onAnkiVisible);
    };
  });

  async function loadText() {
    const id = bookId;
    if (!id) return;
    const kept = await storedPageText(id);
    if (destroyed || id !== bookId) return;
    if (kept) pageText = kept;
    void loadTextFixes();
    const fresh = await refreshPageText(id);
    if (destroyed || id !== bookId || !fresh) return;
    pageText = fresh;
    pageTextAsked = true;
  }

  /** The book's fixed readings, and again whenever another device's change arrives. */
  let stopFixWatch: (() => void) | undefined;
  async function loadTextFixes() {
    const id = bookId;
    if (!id) return;
    try {
      const { getSyncEngine } = await import('$lib/sync/sync-service');
      const engine = await getSyncEngine();
      const found = await loadFixes(engine, id);
      if (destroyed || id !== bookId) return;
      fixes = found;
      stopFixWatch ??= engine.onRemoteChange((records) => {
        if (records.some((r) => r.kind === PAGE_TEXT_FIX_KIND && r.bookId === bookId)) {
          void loadTextFixes();
        }
      });
    } catch {
      // Fixes are extra: without them the pages show their reading.
    }
  }

  /** The bubbles of a page as "Text of this page" lists them. */
  function bubblesOf(n: number): PageTextBubble[] {
    const reading = textFits ? pageText?.pages.find((p) => p.n === n) : undefined;
    const fixedHere = laid.fixed.get(n);
    return (textPages.get(n)?.blocks ?? []).map((block, index) => ({
      lines: block.lines.map((l) => l.t),
      reading: (reading?.blocks[index]?.lines ?? []).map((l) => l.t),
      fixed: !!fixedHere?.has(index)
    }));
  }

  /** Saves the user's text for a bubble (null: back to the reading); the pages as they are then. */
  async function fixBubble(
    onScreen: number[],
    n: number,
    index: number,
    typed: string | null
  ): Promise<{ result: FixResult; pages: { n: number; bubbles: PageTextBubble[] }[] }> {
    let result: FixResult = 'failed';
    try {
      const at = pages[n];
      const block = textFits ? pageText?.pages.find((p) => p.n === n)?.blocks[index] : undefined;
      if (bookId && at?.kind === 'picture' && block) {
        const { getSyncEngine } = await import('$lib/sync/sync-service');
        const engine = await getSyncEngine();
        const held = laid.fixed.get(n)?.get(index);
        if (typed === null) result = held ? await removeFix(engine, held) : 'same';
        else result = await saveFix(engine, bookId, at.part, block, held, typed);
        if (result === 'saved' || result === 'removed') {
          fixes = await loadFixes(engine, bookId);
          await tick();
        }
      }
    } catch {
      result = 'failed';
    }
    return { result, pages: onScreen.map((p) => ({ n: p, bubbles: bubblesOf(p) })) };
  }

  let showHeader = false;
  let showFooter = true;
  let sliderValue = 1;
  let sliding = false;
  let bookCompleted = false;
  /** The book's own blur switch says "always": pages stay blurred until one is tapped. */
  let blurred = false;

  $: themeOption = $einkMode$
    ? EINK_THEME_OPTION
    : availableThemes.get($theme$) ||
      ($customThemes$[$theme$] ? themeColors($customThemes$[$theme$]) : undefined) ||
      availableThemes.get('light-theme');
  // Package 3: the views. This book's own view on this device (views.ts `BookView`), the
  // stage's size, every picture's size as far as it is known, and the zoom.
  let bookView: BookView = {};
  let stageSize = { width: 0, height: 0 };
  /** A picture page's size; null: a page of words or a picture whose size can't be read. */
  const sizeList: (PageSize | null | undefined)[] = [];
  let sizes: (PageSize | null | undefined)[] = [];
  let zoom = 1;

  $: direction = bookView.direction ?? book?.direction ?? directionOf($pictureReaderDirection$);
  $: fit = fitOf($pictureReaderFit$);
  $: stripBook = looksLikeStrip(sizes);
  $: mode = resolveView(
    bookView.view ?? viewChoiceOf($pictureReaderView$),
    stageSize,
    stripBook
  ) as PictureView;
  $: starts =
    mode === 'double'
      ? pairStarts(
          {
            count: pages.length,
            isText: (n) => pages[n]?.kind === 'text',
            wide: (n) => (sizes[n] ? isWide(sizes[n]) : undefined),
            spread: (n) => pages[n]?.spread
          },
          direction,
          !!bookView.shift
        )
      : [];
  $: onLayout(mode, starts);
  /** One page of words is on screen (the paged views show it alone). */
  $: textShown = mode !== 'strip' && shown?.items.length === 1 && shown.items[0].kind === 'text';
  /** The last page on screen (the second of two pages). */
  $: lastShown =
    mode === 'double' && shown && shown.items.length > 1
      ? shown.items[shown.items.length - 1].page
      : page;
  // A zoomed page and the strip are moved by scrolling, like the fits that are larger than
  // the screen: the wheel and a sideways drag then move the page and turn nothing.
  $: scrolls =
    mode === 'strip'
      ? { wheel: true, sideways: zoom > 1 }
      : zoom > 1
        ? { wheel: true, sideways: true }
        : fitScrolls(fit);
  $: filter = lookFilter({
    invert: $pictureReaderInvert$,
    greyscale: $pictureReaderGreyscale$,
    dim: $pictureReaderDim$,
    blurred
  });
  // The swipe helper sets the stage's touch handling once; it follows the page here: where a
  // picture scrolls sideways the finger moves it, everywhere else (a text page too, which
  // only scrolls up and down) a sideways swipe is the reader's. The browser's own pinch zoom
  // is never used: the reader zooms the page itself.
  $: if (stage) {
    stage.style.touchAction = scrolls.sideways && !textShown ? 'pan-x pan-y' : 'pan-y';
  }
  $: ahead = pagesAheadOf($pictureReaderPagesAhead$);
  $: pageCount = pages.length;
  $: contents = book?.contents ?? [];
  $: if (!sliding) sliderValue = page + 1;

  // What the download has stored, kept current by the download itself.
  $: view = bookId ? $views[bookId] : undefined;
  $: copy = view?.book ?? book;
  // The file changed on the server and the download took its new list.
  $: if (book && view?.book && view.book.version !== book.version) void reloadList();

  $: progressText = [
    $showCharacterCounter$ && pageCount
      ? `${lastShown > page ? `${page + 1}-${lastShown + 1}` : page + 1} / ${pageCount}`
      : '',
    $showPercentage$ && pageCount ? `${(pageFraction(page, pageCount) * 100).toFixed(2)}%` : ''
  ]
    .filter(Boolean)
    .join(' ');

  $: copyText = describeCopy(copy, !!view?.running);

  function describeCopy(c: PictureBook | null | undefined, running: boolean): string {
    if (!c || c.complete) return '';
    const done = `${savedPercent(c)}%`;
    if (c.error === 'space') return `Device full: ${done} saved`;
    if (running) return `Saving ${done}`;
    if (c.stoppedBy === 'user') return `Saving paused at ${done}`;
    if (c.error === 'network') return `Server not reachable: ${done} saved`;
    if (c.error) return `Not all pages saved: ${done}`;
    return `Saved ${done}`;
  }

  // ---------------------------------------------------------------------------
  // The pictures on screen: object URLs for the page shown and the pages around it.
  // ---------------------------------------------------------------------------

  const urls = new Map<string, string>();
  /** Decoded pictures of the pages ahead, so a turn shows at once. */
  const decoded = new Map<string, HTMLImageElement>();

  async function urlOf(part: Part): Promise<string> {
    const key = partKey(part);
    const have = urls.get(key);
    if (have) return have;
    const value = await downloads.part(bookId, part);
    if (!(value instanceof Blob)) throw new PartError('server');
    const again = urls.get(key);
    if (again) return again;
    // The reader was left meanwhile: its URLs are dropped already, none is made anew.
    if (destroyed) throw new PartError('network');
    const url = URL.createObjectURL(value);
    urls.set(key, url);
    return url;
  }

  function trimUrls() {
    const keep = new Set<string>();
    const wanted =
      mode === 'strip'
        ? [...stripNear]
        : pagesToKeep(page, pages.length, ahead + (mode === 'double' ? 2 : 0));
    if (mode === 'double' && page >= 2) wanted.push(page - 2);
    if (shown) for (const item of shown.items) wanted.push(item.page);
    for (const n of wanted) for (const part of partsOfPage(pages[n])) keep.add(partKey(part));
    for (const [key, url] of urls) {
      if (keep.has(key)) continue;
      URL.revokeObjectURL(url);
      urls.delete(key);
      decoded.delete(key);
    }
  }

  function dropUrls() {
    for (const url of urls.values()) URL.revokeObjectURL(url);
    urls.clear();
    decoded.clear();
  }

  /** One page made ready to draw: its picture's URL, or its words and their pictures. */
  async function itemOf(n: number): Promise<Item> {
    const target = pages[n];
    if (target.kind === 'picture')
      return { page: n, kind: 'picture', url: await urlOf(target.part) };
    const value = await downloads.part(bookId, target.part);
    const blocks = value instanceof Blob ? [] : value.blocks;
    // A picture of a text page that can't be had leaves its place empty; the words show.
    const shows = await Promise.all(target.shows.map((p) => urlOf(p).catch(() => null)));
    return { page: n, kind: 'text', blocks, urls: shows };
  }

  /** The pages that share the screen with page n in the view shown. */
  function screenOf(n: number): number[] {
    return mode === 'double' ? screenPages(starts, n) : [n];
  }

  /**
   * Shows the screen of page n. `lastHalf`: a wide picture shown half by half opens on its
   * second half (the page was reached by going back).
   */
  async function show(n: number, lastHalf = false): Promise<void> {
    const token = (showToken += 1);
    if (mode === 'strip') {
      problem = null;
      waiting = false;
      shown = { page: n, items: [], half: null };
      await tick();
      scrollStripTo(n);
      return;
    }
    const list = screenOf(n).filter((p) => pages[p]);
    if (!list.length) return;
    problem = null;
    const slow = setTimeout(() => {
      if (token === showToken) waiting = true;
    }, 250);
    try {
      const items = await Promise.all(list.map(itemOf));
      if (token !== showToken || destroyed) return;
      let half: 0 | 1 | null = null;
      if (mode === 'single' && bookView.split && items[0].kind === 'picture') {
        const size = await sizeFor(list[0]);
        if (token !== showToken || destroyed) return;
        if (isWide(size)) half = lastHalf ? 1 : 0;
      }
      shown = { page: list[0], items, half };
      waiting = false;
      await tick();
      placeStage();
      trimUrls();
      void makeReady(list[list.length - 1], token);
    } catch (error) {
      if (token !== showToken || destroyed) return;
      if (error instanceof PageListChanged) {
        await reloadList();
        return;
      }
      waiting = false;
      problem = { reason: error instanceof PartError ? error.reason : 'other', page: n };
      if (!(error instanceof PartError)) {
        logger.warn(`Picture reader: page ${n + 1}: ${(error as Error)?.message ?? error}`);
      }
    } finally {
      clearTimeout(slow);
    }
  }

  /** The pages ahead: fetched (and kept on this device), the next one also decoded. */
  async function makeReady(from: number, token: number) {
    for (let n = from + 1; n <= from + ahead && n < pages.length; n++) {
      if (token !== showToken || destroyed) return;
      const target = pages[n];
      try {
        if (target.kind === 'picture') {
          const url = await urlOf(target.part);
          const key = partKey(target.part);
          const soon = n <= from + (mode === 'double' ? 2 : 1);
          if (soon && !decoded.has(key) && typeof Image !== 'undefined') {
            const image = new Image();
            image.src = url;
            decoded.set(key, image);
            void image.decode?.().catch(() => undefined);
          }
        } else {
          await downloads.part(bookId, target.part);
        }
      } catch {
        // Shown as a problem only when the page is turned to.
        return;
      }
    }
  }

  /** A new page starts at its top, and at the side the book begins on. */
  function placeStage() {
    if (!stage) return;
    stage.scrollTop = 0;
    stage.scrollLeft = direction === 'rtl' ? stage.scrollWidth : 0;
  }

  /** The book's file changed on the server: its new list is in the store already. */
  async function reloadList() {
    const next = await store.get(bookId).catch(() => undefined);
    if (!next || destroyed) return;
    const before = pages.length;
    const changed = !book || next.version !== book.version;
    book = next;
    pages = next.pages;
    if (!changed) return;
    dropUrls();
    sizeList.length = 0;
    sizes = [];
    stripItems = {};
    stripFailed = {};
    void scanSizes();
    page = clampPage(carriedPage(page, before, pages.length), pages.length);
    if (savedPage !== null) savedPage = next.place ? next.place.page : null;
    void loadText();
    notice = 'This book’s file changed in the library. Its pages were read again.';
    await show(page);
  }

  // ---------------------------------------------------------------------------
  // Turning
  // ---------------------------------------------------------------------------

  /**
   * `byItself`: the reader moves the page (a Start over, another device's place, Complete
   * book), not the person reading: the timer counts no page for it and does not start on it.
   */
  function go(target: number, byItself = false, lastHalf = false) {
    if (!pages.length) return;
    let next = clampPage(target, pages.length);
    // Two pages: any page of a screen means that screen.
    if (mode === 'double') next = starts[next] ?? next;
    if (next === page && shown?.page === next && !problem) return;
    const from = page;
    page = next;
    if (next !== from) {
      noteStatusChange(byItself);
      notePageChange(from, next, byItself);
      if (!$pictureReaderKeepZoom$) zoom = 1;
    }
    notice = '';
    downloads.focus(bookId, page);
    void show(page, lastHalf);
    scheduleAutoSave();
  }

  function turn(by: Turn) {
    if (!by) return;
    if (mode === 'strip') {
      // The strip is scrolled, most of a screen at a time; the page read follows the scroll.
      releaseStrip();
      stage?.scrollBy({
        top: by * stage.clientHeight * 0.85,
        behavior: $einkMode$ ? 'auto' : 'smooth'
      });
      return;
    }
    // A wide picture shown half by half: the other half first.
    if (shown && shown.half !== null && shown.page === page && !problem) {
      if ((by > 0 && shown.half === 0) || (by < 0 && shown.half === 1)) {
        shown = { ...shown, half: by > 0 ? 1 : 0 };
        if (!$pictureReaderKeepZoom$) zoom = 1;
        noteStatusChange(false);
        notePageChange(page, page, false);
        void tick().then(placeStage);
        return;
      }
    }
    if (mode === 'double') {
      go(by > 0 ? page + screenPages(starts, page).length : page - 1);
      return;
    }
    go(page + by, false, by < 0);
  }

  // ---------------------------------------------------------------------------
  // The views (package 3): sizes, the layout following the view, the strip, the zoom
  // ---------------------------------------------------------------------------

  /** A page's picture size, read from its stored file (or fetched as when it is read). */
  async function sizeFor(n: number): Promise<PageSize | null> {
    const known = sizeList[n];
    if (known !== undefined) return known;
    const target = pages[n];
    let size: PageSize | null = null;
    if (target?.kind === 'picture') {
      try {
        const value = await downloads.part(bookId, target.part);
        if (value instanceof Blob) size = await sizeOfBlob(value);
      } catch {
        // Not known; asked again when the page is shown.
        return null;
      }
    }
    sizeList[n] = size;
    sizes = sizeList.slice();
    return size;
  }

  /**
   * The first pages' sizes before the book is first shown, when they are on this device: a
   * long-strip book then opens as a strip at once, not as one page that turns into a strip.
   */
  async function primeSizes() {
    const list = pages;
    const forBook = bookId;
    try {
      await Promise.all(
        list.slice(0, 8).map(async (target, n) => {
          if (target.kind !== 'picture') {
            sizeList[n] = null;
            return;
          }
          const stored = await store.getPart(forBook, target.part);
          if (stored instanceof Blob) sizeList[n] = await sizeOfBlob(stored);
        })
      );
    } catch {
      // The background read finds them.
    }
    if (list === pages) sizes = sizeList.slice();
  }

  let scanning = false;
  let scanAgain = false;
  let scanSoon: ReturnType<typeof setTimeout> | undefined;

  /**
   * Every stored picture's size, in the background: the two-page view pairs pages from the
   * start of the book, so it has to know which earlier pages are wide. Only pictures already
   * on this device are read (their first bytes); nothing is fetched for it.
   */
  async function scanSizes() {
    if (scanning) {
      scanAgain = true;
      return;
    }
    scanning = true;
    try {
      do {
        scanAgain = false;
        const list = pages;
        const forBook = bookId;
        let found = 0;
        for (let n = 0; n < list.length; n += 1) {
          if (destroyed || list !== pages) return;
          if (sizeList[n] !== undefined) continue;
          const target = list[n];
          if (target.kind !== 'picture') {
            sizeList[n] = null;
            continue;
          }
          const stored = await store.getPart(forBook, target.part).catch(() => undefined);
          if (destroyed || list !== pages) return;
          if (!(stored instanceof Blob)) continue;
          sizeList[n] = await sizeOfBlob(stored);
          found += 1;
          if (found % 40 === 0) {
            sizes = sizeList.slice();
            await new Promise((resolve) => setTimeout(resolve, 0));
          }
        }
        if (!destroyed && list === pages) sizes = sizeList.slice();
      } while (scanAgain && !destroyed);
    } catch (error) {
      logger.warn(`Picture reader: sizes: ${(error as Error)?.message ?? error}`);
    } finally {
      scanning = false;
    }
  }

  // More pages arrived on this device: their sizes are read a moment later.
  $: if (bookId && view?.book) scanLater(savedPercent(view.book));

  function scanLater(_saved: number) {
    if (scanSoon || destroyed) return;
    scanSoon = setTimeout(() => {
      scanSoon = undefined;
      void scanSizes();
    }, 1500);
  }

  let modeWas: PictureView | null = null;

  /** The view changed, or the pairs of the two-page view did: the screen follows. */
  function onLayout(next: PictureView, pairs: number[]) {
    if (!book || !shown) {
      modeWas = next;
      return;
    }
    if (modeWas !== next) {
      const was = modeWas;
      modeWas = next;
      zoom = 1;
      if (was === 'strip') leaveStrip();
      if (next === 'double') page = pairs[page] ?? page;
      void show(page);
      saveSoonUnlessShown();
      return;
    }
    if (next !== 'double') return;
    // A size that became known moved the pairs: the screen is the one that holds the page.
    const want = screenPages(pairs, page);
    const have = shown.items.map((item) => item.page);
    if (want.length === have.length && want.every((p, i) => p === have[i])) return;
    page = want[0];
    void show(page);
    saveSoonUnlessShown();
  }

  function changeBookView(next: BookView): PictureView {
    const splitChanged = !!next.split !== !!bookView.split;
    bookView = next;
    try {
      writeBookView(window.localStorage, bookId, next);
    } catch {
      // Holds for this visit.
    }
    if (splitChanged && mode === 'single') void show(page);
    // What the choice comes to now (the reactive `mode` follows a moment later).
    return resolveView(next.view ?? viewChoiceOf($pictureReaderView$), stageSize, stripBook);
  }

  function measureStage() {
    if (!stage) return;
    stageSize = nextReaderSize(
      stageSize.width ? stageSize : undefined,
      { width: stage.clientWidth, height: stage.clientHeight },
      keyboardMayBeOpen(window)
    );
  }

  // The continuous view: every page has its box in one strip; only the pages near the screen
  // hold their picture.
  let stripItems: Record<number, Item> = {};
  let stripFailed: Record<number, true> = {};
  const stripNear = new Set<number>();
  const stripEls: (HTMLElement | undefined)[] = [];
  let stripObserver: IntersectionObserver | undefined;
  /** The reader is scrolling the strip itself: the scroll is no page turn. */
  let stripJump = false;
  let stripFrame = 0;

  function stripPage(node: HTMLElement, n: number) {
    stripEls[n] = node;
    if (!stripObserver && typeof IntersectionObserver !== 'undefined') {
      stripObserver = new IntersectionObserver(onStripSeen, {
        root: stage,
        rootMargin: '150% 0px'
      });
    }
    stripObserver?.observe(node);
    // Without the observer (a very old browser) every page is loaded as it is drawn.
    if (!stripObserver) {
      stripNear.add(n);
      void loadStrip(n);
    }
    return {
      destroy() {
        stripObserver?.unobserve(node);
        if (stripEls[n] === node) stripEls[n] = undefined;
      }
    };
  }

  function onStripSeen(entries: IntersectionObserverEntry[]) {
    for (const entry of entries) {
      const n = Number((entry.target as HTMLElement).dataset.n);
      if (entry.isIntersecting) {
        stripNear.add(n);
        void loadStrip(n);
      } else {
        stripNear.delete(n);
      }
    }
    let dropped = false;
    const kept: Record<number, Item> = {};
    for (const key of Object.keys(stripItems)) {
      const n = Number(key);
      if (stripNear.has(n)) kept[n] = stripItems[n];
      else dropped = true;
    }
    if (dropped) {
      stripItems = kept;
      trimUrls();
    }
  }

  async function loadStrip(n: number) {
    if (stripItems[n] || !pages[n]) return;
    try {
      const item = await itemOf(n);
      // Its size first, so its box in the strip has the picture's height before it is drawn.
      await sizeFor(n);
      if (destroyed || mode !== 'strip' || !stripNear.has(n)) return;
      stripItems = { ...stripItems, [n]: item };
      if (stripFailed[n]) {
        const { [n]: _gone, ...rest } = stripFailed;
        stripFailed = rest;
      }
    } catch (error) {
      if (destroyed) return;
      if (error instanceof PageListChanged) {
        await reloadList();
        return;
      }
      stripFailed = { ...stripFailed, [n]: true };
    }
  }

  function leaveStrip() {
    stripObserver?.disconnect();
    stripObserver = undefined;
    stripNear.clear();
    stripItems = {};
    stripFailed = {};
    stripEls.length = 0;
  }

  /**
   * The page the reader put at the top of the strip, until the user moves the strip: boxes above
   * it get their real heights as the sizes arrive, and the page is put back at the top then.
   * Only the user's own input ends it (`releaseStrip`: the wheel, a touch, the mouse, a key or a
   * tap that scrolls), never a scroll event: the browser sends those for its own corrections
   * too, and one of them used to end the hold early, so a link to a page could land a page off.
   */
  let stripHold: number | null = null;
  const releaseStrip = () => {
    stripHold = null;
  };
  $: if (mode === 'strip' && sizes && stageSize && stripHold !== null) {
    void tick().then(() => {
      if (stripHold !== null && mode === 'strip') scrollStripTo(stripHold);
    });
  }

  function scrollStripTo(n: number) {
    const el = stripEls[n];
    if (!stage || !el) return;
    stripHold = n;
    if (Math.abs(stage.scrollTop - el.offsetTop) < 1) return;
    stripJump = true;
    stage.scrollTop = el.offsetTop;
    requestAnimationFrame(() => {
      stripJump = false;
    });
  }

  /** The box a page keeps in the strip before its picture is there. */
  function stripRatio(n: number, known: (PageSize | null | undefined)[]): string {
    const size = known[n];
    return size ? `${size.w} / ${size.h}` : '5 / 7';
  }

  function onStageScroll() {
    if (mode !== 'strip') return;
    if (stripFrame) return;
    stripFrame = requestAnimationFrame(() => {
      stripFrame = 0;
      stripRead();
    });
  }

  /** The page under the reading line (a third down the screen) is the page being read. */
  function stripRead() {
    if (!stage || stripJump || mode !== 'strip' || destroyed) return;
    const line = stage.scrollTop + stage.clientHeight * 0.35;
    let at = page;
    if (stage.scrollTop + stage.clientHeight >= stage.scrollHeight - 2) {
      at = pages.length - 1;
    } else {
      let low = 0;
      let high = pages.length - 1;
      while (low < high) {
        const mid = (low + high + 1) >> 1;
        const el = stripEls[mid];
        if (el && el.offsetTop <= line) low = mid;
        else high = mid - 1;
      }
      at = low;
    }
    if (at === page) return;
    const from = page;
    page = at;
    shown = { page: at, items: [], half: null };
    noteStatusChange(false);
    notePageChange(from, at, false);
    downloads.focus(bookId, page);
    scheduleAutoSave();
  }

  /**
   * Sets the zoom, keeping the point at (x, y) of the screen (the middle when none is given)
   * where it is. An E-ink screen only shows the steps. Returns the zoom set.
   */
  function setZoom(next: number, x?: number, y?: number): number {
    const to = textShown ? 1 : $einkMode$ ? nearestZoomStep(next) : clampZoom(next);
    if (!stage || to === zoom) {
      zoom = to;
      return zoom;
    }
    const rect = stage.getBoundingClientRect();
    const px = (x ?? rect.left + rect.width / 2) - rect.left;
    const py = (y ?? rect.top + rect.height / 2) - rect.top;
    const fx = (stage.scrollLeft + px) / zoom;
    const fy = (stage.scrollTop + py) / zoom;
    zoom = to;
    void tick().then(() => {
      if (!stage) return;
      stage.scrollLeft = fx * to - px;
      stage.scrollTop = fy * to - py;
    });
    return zoom;
  }

  let pinch: { distance: number; zoom: number } | null = null;
  let lastPinch = 0;

  const touchDistance = (touches: TouchList) =>
    Math.hypot(touches[0].clientX - touches[1].clientX, touches[0].clientY - touches[1].clientY);

  function onTouchStart(event: TouchEvent) {
    releaseStrip();
    if (event.touches.length === 2) pinch = { distance: touchDistance(event.touches) || 1, zoom };
  }

  function onTouchMove(event: TouchEvent) {
    if (!pinch || event.touches.length !== 2) return;
    lastPinch = Date.now();
    setZoom(
      (pinch.zoom * touchDistance(event.touches)) / pinch.distance,
      (event.touches[0].clientX + event.touches[1].clientX) / 2,
      (event.touches[0].clientY + event.touches[1].clientY) / 2
    );
  }

  function onTouchEnd(event: TouchEvent) {
    if (pinch && event.touches.length < 2) {
      pinch = null;
      lastPinch = Date.now();
    }
  }

  let lastZoomWheel = 0;

  /** Ctrl and the wheel (a pinch on a touchpad arrives as the same) zoom at the pointer. */
  function zoomWheel(node: HTMLElement) {
    const onZoomWheel = (event: WheelEvent) => {
      if (!event.ctrlKey || $skipKeyDownListener$) return;
      event.preventDefault();
      if ($einkMode$) {
        const now = Date.now();
        if (now - lastZoomWheel < 200) return;
        lastZoomWheel = now;
        setZoom(zoomStep(zoom, event.deltaY < 0 ? 1 : -1), event.clientX, event.clientY);
        return;
      }
      setZoom(zoom * Math.exp(-event.deltaY * 0.002), event.clientX, event.clientY);
    };
    node.addEventListener('wheel', onZoomWheel, { passive: false });
    return { destroy: () => node.removeEventListener('wheel', onZoomWheel) };
  }

  // A page larger than the screen is moved by dragging it with the mouse.
  let drag: { x: number; y: number; left: number; top: number; moved: boolean } | null = null;
  let dragging = false;
  let lastDrag = 0;

  function onPointerDown(event: PointerEvent) {
    releaseStrip();
    if (event.pointerType !== 'mouse' || event.button !== 0 || !stage || textShown) return;
    if (event.target instanceof Element && event.target.closest('article, .pt-block')) return;
    const scrollable =
      stage.scrollWidth > stage.clientWidth + 1 || stage.scrollHeight > stage.clientHeight + 1;
    if (!scrollable) return;
    drag = {
      x: event.clientX,
      y: event.clientY,
      left: stage.scrollLeft,
      top: stage.scrollTop,
      moved: false
    };
  }

  function onPointerMove(event: PointerEvent) {
    if (!drag || !stage) return;
    const dx = event.clientX - drag.x;
    const dy = event.clientY - drag.y;
    if (!drag.moved && Math.hypot(dx, dy) < 5) return;
    drag.moved = true;
    dragging = true;
    stage.scrollLeft = drag.left - dx;
    stage.scrollTop = drag.top - dy;
  }

  function onPointerUp() {
    if (drag?.moved) lastDrag = Date.now();
    drag = null;
    dragging = false;
  }

  /** The half of a wide picture shown as a page of its own: its size on the screen. */
  function halfStyle(
    n: number,
    half: 0 | 1,
    known: (PageSize | null | undefined)[],
    box: { width: number; height: number },
    by: PictureFit,
    z: number,
    way: string
  ): string {
    const size = known[n];
    if (!size) return '';
    const w = size.w / 2;
    const h = size.h;
    let width = w;
    if (by === 'page') width = Math.min(box.width, (box.height * w) / h);
    else if (by === 'width') width = box.width;
    else if (by === 'height') width = (box.height * w) / h;
    width *= z;
    // The half read first lies on the side the book starts on.
    const side = (way === 'rtl') === (half === 0) ? 'right' : 'left';
    return `width:${width}px;height:${(width * h) / w}px;object-fit:cover;object-position:${side} center;`;
  }

  function changeChapter(offset: number) {
    const target = chapterStep(contents, page, offset > 0);
    if (target !== null) go(target);
  }

  let lastSwipe = 0;
  /** The click that closed the top bar, seen before the page under it gets it. */
  let closedBarBy: MouseEvent | null = null;

  function onSwipe(event: CustomEvent<{ direction: string }>) {
    // A text page scrolls only up and down, so a swipe sideways turns it in every fit.
    if ($skipKeyDownListener$ || (scrolls.sideways && !textShown)) return;
    // The strip only scrolls; two fingers on the page are a zoom, not a swipe.
    if (mode === 'strip' || pinch || Date.now() - lastPinch < 400) return;
    if (textShown && window.getSelection()?.toString()) return;
    const by = turnForSwipe(event.detail.direction, direction);
    if (!by) return;
    lastSwipe = Date.now();
    turn(by);
  }

  function onStageClick(event: MouseEvent) {
    // The click that ends a swipe is not a tap, and the tap that closed the top bar (a tap
    // outside it) only closes it.
    if (event === closedBarBy) return;
    if (Date.now() - lastSwipe < 400 || $skipKeyDownListener$) return;
    // Neither is the click that ends a zoom with two fingers or a drag of the page.
    if (Date.now() - lastPinch < 400 || Date.now() - lastDrag < 300) return;
    if (blurred) {
      blurred = false;
      return;
    }
    // On a text page a tap on the words is left to the words (picking them, a dictionary
    // that looks up on a tap): only a tap beside or between them turns the page or shows
    // the bar. A swipe and the keys turn it from anywhere.
    const on = event.target instanceof Element ? event.target : null;
    if (textShown || on?.closest('article')) {
      if (window.getSelection()?.toString()) return;
      if (on?.closest('p, h1, h2, h3, h4, h5, h6, ruby, a, img')) return;
    }
    if (on?.closest('button')) return;
    const zone = tapZone(event.clientX, window.innerWidth);
    if (zone === 'middle') {
      if (textShown) {
        showHeader = !showHeader;
        return;
      }
      // A second tap at the same spot zooms in there (or back to the whole page); a single
      // tap shows the top bar once it is clear that no second one follows.
      const now = Date.now();
      clearTimeout(barTimer);
      if (
        now - middleTap.at < DOUBLE_TAP_MS &&
        Math.hypot(event.clientX - middleTap.x, event.clientY - middleTap.y) < 40
      ) {
        middleTap = { at: 0, x: 0, y: 0 };
        setZoom(zoom > 1 ? 1 : 2, event.clientX, event.clientY);
        return;
      }
      middleTap = { at: now, x: event.clientX, y: event.clientY };
      barTimer = setTimeout(() => {
        showHeader = !showHeader;
      }, DOUBLE_TAP_MS);
      return;
    }
    turn(turnForTap(zone, direction));
  }

  const DOUBLE_TAP_MS = 280;
  let middleTap = { at: 0, x: 0, y: 0 };
  let barTimer: ReturnType<typeof setTimeout> | undefined;

  let lastWheel = 0;

  function onWheel(event: WheelEvent) {
    releaseStrip();
    if ($disableWheelNavigation$ || $skipKeyDownListener$ || event.ctrlKey) return;
    // Where the page itself moves under the wheel, the wheel is left to it.
    if (scrolls.wheel || textShown) return;
    const now = Date.now();
    if (now - lastWheel < 200) return;
    const by = turnForWheel(event.deltaX, event.deltaY, direction);
    if (!by) return;
    lastWheel = now;
    turn(by);
  }

  function isTypingTarget(target: EventTarget | null) {
    return (
      target instanceof HTMLElement &&
      (target.isContentEditable || ['INPUT', 'TEXTAREA', 'SELECT'].includes(target.tagName))
    );
  }

  /** + and - zoom in steps, 0 shows the whole page again, unless a key is given to an action. */
  function zoomKey(event: KeyboardEvent): boolean {
    if ($skipKeyDownListener$ || event.altKey || event.ctrlKey || event.metaKey) return false;
    if (event.repeat || isTypingTarget(event.target) || textShown) return false;
    const map = bookReaderKeybindMap$.getValue() as Record<string, unknown>;
    if (map[event.code] || map[event.key]) return false;
    let next: number | null = null;
    if (event.key === '+' || event.key === '=' || event.code === 'NumpadAdd') {
      next = zoomStep(zoom, 1);
    } else if (event.key === '-' || event.code === 'NumpadSubtract') {
      next = zoomStep(zoom, -1);
    } else if (event.key === '0' || event.code === 'Numpad0') {
      next = 1;
    }
    if (next === null) return false;
    event.preventDefault();
    setZoom(next);
    return true;
  }

  function onKeydown(event: KeyboardEvent) {
    // Any key may scroll the strip (the browser's own keys too): the held page is let go.
    releaseStrip();
    if (zoomKey(event)) return;
    if (
      $skipKeyDownListener$ ||
      event.altKey ||
      event.ctrlKey ||
      event.shiftKey ||
      event.metaKey ||
      event.repeat ||
      isTypingTarget(event.target)
    ) {
      return;
    }
    if (event.key === 'Escape' && showHeader) {
      showHeader = false;
      return;
    }
    const by = turnForKey(event.code, direction);
    if (by) {
      event.preventDefault();
      turn(by);
      return;
    }
    if (event.code === 'Home' || event.code === 'End') {
      event.preventDefault();
      go(event.code === 'Home' ? 0 : pages.length - 1);
      return;
    }
    // K adds a bookmark at the page shown, unless K is given to another action (as in the
    // text reader).
    const map = bookReaderKeybindMap$.getValue() as Record<string, unknown>;
    if (event.key?.toLowerCase() === 'k' && !map.KeyK && !map.k) {
      event.preventDefault();
      void addBookmarkHere();
      return;
    }
    // The text reader's own keys (Settings: B, R, Page Up / Down, N / M, Z).
    const handled = onKeydownReader(
      event,
      bookReaderKeybindMap$.getValue(),
      () => void savePlace(true),
      returnToSaved,
      dummyFn,
      undefined,
      { nextPage: () => turn(1), prevPage: () => turn(-1), updateSectionDataByOffset: dummyFn },
      direction === 'rtl',
      changeChapter,
      dummyFn,
      toggleTimer,
      dummyFn,
      toggleZen,
      () => void enrichAnkiCard()
    );
    if (!handled) return;
    if (document.activeElement instanceof HTMLElement) document.activeElement.blur();
    event.preventDefault();
  }

  // ---------------------------------------------------------------------------
  // The place
  // ---------------------------------------------------------------------------

  let autoSaveTimer: ReturnType<typeof setTimeout> | undefined;

  /** The saved place is on the screen (either page of two). */
  function savedIsShown(): boolean {
    if (savedPage === null) return false;
    const on = mode === 'double' ? screenPages(starts, page) : [page];
    return on.includes(savedPage);
  }

  /**
   * The page shown changed without a page turn (the book opened, the pairs moved): saved
   * like a turn's, unless the saved place is still on the screen.
   */
  function saveSoonUnlessShown() {
    if (!savedIsShown()) scheduleAutoSave();
  }

  function scheduleAutoSave() {
    clearTimeout(autoSaveTimer);
    // As in the text reader: "Only save my place by hand" stops the save on leaving, not this one.
    if (!$autoBookmark$) return;
    const seconds = Math.max(1, Number($autoBookmarkTime$) || 3);
    autoSaveTimer = setTimeout(() => void savePlace(false), seconds * 1000);
  }

  /** Saves the page as the place: on this device, then as the synced place record. */
  async function savePlace(closeBar: boolean) {
    if (!bookId || !pages.length) return;
    if (closeBar) showHeader = false;
    clearTimeout(autoSaveTimer);
    const at = page;
    const count = pages.length;
    savedPage = at;
    try {
      const next = await store.update(bookId, (b) => ({
        ...b,
        place: { page: at, savedAt: Date.now() }
      }));
      if (next && book && next.version === book.version) book = next;
    } catch (error) {
      logger.warn(`Picture reader: place not saved: ${(error as Error)?.message ?? error}`);
    }
    // The synced record never delays or breaks reading.
    void (async () => {
      try {
        const { getSyncEngine } = await import('$lib/sync/sync-service');
        await recordPagePosition(await getSyncEngine(), bookId, at, count);
      } catch (error) {
        logger.warn(`Picture reader: place not sent: ${(error as Error)?.message ?? error}`);
      }
    })();
  }

  function returnToSaved() {
    showHeader = false;
    if (savedPage !== null) go(savedPage);
  }

  function onHidden() {
    if (document.visibilityState !== 'hidden') return;
    if (!$manualBookmark$ && savedPage !== page) void savePlace(false);
  }

  /** The places other devices saved for this book, as pages of this file. */
  async function otherPlaces(): Promise<{ own: OtherPlace | null; others: OtherPlace[] }> {
    const { getSyncEngine } = await import('$lib/sync/sync-service');
    const engine = await getSyncEngine();
    const records = (await engine.getForBook(bookId)).filter(
      (r) => r.kind === 'position' && r.deletedAt === null
    );
    let own: OtherPlace | null = null;
    const others: OtherPlace[] = [];
    for (const record of records) {
      const at = pageOfPosition(record.data, pages.length);
      if (at === null) continue;
      const deviceId = record.id.split(':')[1] ?? '';
      const place = { deviceId, page: at, at: record.updatedAt };
      if (deviceId === engine.deviceId) own = place;
      else others.push(place);
    }
    return { own, others };
  }

  /** Once the book is on screen: a Start over made elsewhere, then another device's place. */
  async function afterOpen(startedWithoutPlace: boolean) {
    try {
      const sync = await import('$lib/sync/sync-service');
      if (destroyed) return;
      const startedOver = await sync.readerPendingStartOver(bookId, page);
      if (startedOver && !destroyed) {
        go(0, true);
        await savePlace(false);
        notice = `Started over${
          startedOver.startedOn ? ` on ${startedOver.startedOn}` : ''
        }: reading again from the beginning.`;
        return;
      }
      if (!$positionPromptEnabled$ || startedWithoutPlace) return;
      await offerOtherPlace();
      await sync.positionPromptApi().syncSoon();
      if (!destroyed) await offerOtherPlace();
    } catch (error) {
      logger.warn(`Picture reader: ${(error as Error)?.message ?? error}`);
    }
  }

  let offering = false;

  async function offerOtherPlace() {
    if (offering || destroyed || dialogManager.dialogs$.getValue().length) return;
    const current = await store.get(bookId);
    if (!current) return;
    const { others } = await otherPlaces();
    const offer = placeToOffer(others, current.place, current.offeredAt ?? 0);
    if (!offer || offer.page === page) return;
    offering = true;
    try {
      const keysWereSkipped = $skipKeyDownListener$;
      skipKeyDownListener$.next(true);
      const yes = await confirmDestructive({
        title: `Continue from page ${offer.page + 1}?`,
        message: [
          `Another device saved page ${offer.page + 1} of ${pages.length} for this book on ${new Date(
            offer.at
          ).toLocaleString()}. This device is at page ${page + 1}.`
        ],
        confirmLabel: `Go to page ${offer.page + 1}`,
        cancelLabel: 'Stay here',
        danger: false,
        testid: 'picture-place-prompt'
      });
      skipKeyDownListener$.next(keysWereSkipped);
      await store.update(bookId, (b) => ({ ...b, offeredAt: offer.at }));
      if (yes && !destroyed) {
        go(offer.page, true);
        await savePlace(false);
      }
    } finally {
      offering = false;
    }
  }

  // ---------------------------------------------------------------------------
  // The reading timer (docs/design/picture-reader.md section 7; lib/picture-reader/
  // page-timer.ts holds its rules). It uses the text reader's own settings: Track reading
  // time, the auto start, the idle time, the auto pause and the day boundary. Nothing here
  // may ever block or break reading: every step is caught.
  // ---------------------------------------------------------------------------

  let recorder: SessionRecorder | null = null;
  let timer: PageTimer | null = null;
  let timerPaused = true;
  /** The Discord status (docs/design/discord-status.md): this visit's figures and reporter. */
  let nowReading: NowReadingReporter | null = null;
  let visitSeconds = 0;
  let visitChars = 0;
  let visitPages = 0;
  let timerIdle = false;
  let autoStart: AutoStartGate | undefined;
  let timerInterval: ReturnType<typeof setInterval> | undefined;
  /** Paused by the auto pause (the page hidden or out of focus), not by hand. */
  let pausedByAutoPause = false;
  let pausedByCover = false;
  let lastTimerSave = 0;
  let lastTimerActivity = 0;
  /** "Complete book" added the pages left in this visit already. */
  let completionCounted = false;

  $: timerShown =
    !!timer && !!resolveBottomBar($readerBottomBar$).find((e) => e.id === 'tracker')?.shown;

  function timerWarn(error: unknown) {
    logger.warn(`Stats: ${(error as Error)?.message ?? error}`);
  }

  const dayKeyAt = (at: number) => getDateKey(startDayHoursForTracker$.getValue(), new Date(at));

  /**
   * The text of a page, where it is known: a page of words, or a picture page of a book whose
   * pages were read (its speech bubbles, counted as the text reader counts characters).
   */
  let bubbleChars = new Map<number, number>();
  $: if (textPages) bubbleChars = new Map();
  function charsOfPage(index: number): number {
    const entry = pages[index];
    if (entry?.kind === 'text') return entry.chars;
    if (entry?.kind !== 'picture' || !hasPageText) return 0;
    let chars = bubbleChars.get(index);
    if (chars === undefined) {
      try {
        const words = textOfPage(textPages.get(index)).join('');
        chars = words ? getCharacterCount(document.createTextNode(words)) : 0;
      } catch {
        chars = 0;
      }
      bubbleChars.set(index, chars);
    }
    return chars;
  }

  /** Whether the page's text is known, so time on it counts for characters an hour. */
  function textKnown(index: number): boolean {
    const entry = pages[index];
    return entry?.kind === 'text' || (entry?.kind === 'picture' && hasPageText);
  }

  function startTimer() {
    if (timer || !statisticsEnabled$.getValue()) return;
    try {
      const entryTitle = title;
      const rec = new SessionRecorder(
        lazyRecorderDeps(
          async () =>
            (await import('$lib/sync/sync-service')).statsRecorderDeps(localId, entryTitle),
          randomId,
          (message) => logger.warn(message)
        )
      );
      const made: PageTimer = new PageTimer({
        now: () => Date.now(),
        dayKey: dayKeyAt,
        idleSeconds: () => Number(trackerIdleTime$.getValue()) || 0,
        rollBackIdle: () => !!adjustStatisticsAfterIdleTime$.getValue(),
        add: (day, seconds, chars, at, turned) => {
          rec.add(day, seconds, chars, at, turned, seconds && textKnown(page) ? seconds : 0);
          visitSeconds = Math.max(0, visitSeconds + seconds);
          visitChars = Math.max(0, visitChars + chars);
          visitPages = Math.max(0, visitPages + turned);
        },
        seal: (at) => void rec.seal(at),
        changed: () => {
          timerPaused = made.paused;
          timerIdle = made.pausedByIdle;
          if (made.paused) void rec.flush();
          tellNowReading();
        }
      });
      recorder = rec;
      timer = made;
      nowReading = reporterForBook(localId, entryTitle, (message) => logger.warn(message));
      const guard = Number(trackerAutostartTime$.getValue()) || 0;
      autoStart = guard > 0 ? new AutoStartGate(guard * 1000) : undefined;
      // The page the book opens at is no page turn: the settle time starts here.
      autoStart?.onPageChange(Date.now(), true);
      timerInterval = setInterval(onTimerTick, 1000);
    } catch (error) {
      timerWarn(error);
    }
  }

  function tellNowReading() {
    if (!timer) return;
    nowReading?.observe({
      seconds: visitSeconds,
      chars: visitChars,
      pages: visitPages,
      wordRatio: null,
      paused: timer.paused
    });
  }

  function onTimerTick() {
    if (!timer || !recorder) return;
    try {
      timer.tick();
      tellNowReading();
      const now = Date.now();
      if (!timer.paused && now - lastTimerSave > 10_000) {
        lastTimerSave = now;
        void recorder.flush();
      }
    } catch (error) {
      timerWarn(error);
    }
  }

  /** Unread becomes Reading on the first real page turn, as in the text reader. */
  let firstTurn: FirstTurn | null = null;

  function watchFirstTurn() {
    try {
      const entryTitle = title;
      firstTurn = new FirstTurn(Number(readingStatusSettleSeconds$.getValue()) || 0, () => {
        import('$lib/sync/sync-service')
          .then(({ noteReaderFirstPageTurn }) => noteReaderFirstPageTurn(localId, entryTitle))
          .catch(() => undefined);
      });
      firstTurn.opened(Date.now());
    } catch (error) {
      logger.warn(`Book state: ${(error as Error)?.message ?? error}`);
    }
  }

  function noteStatusChange(byItself: boolean) {
    try {
      firstTurn?.changed(Date.now(), byItself);
    } catch (error) {
      logger.warn(`Book state: ${(error as Error)?.message ?? error}`);
    }
  }

  function notePageChange(from: number, to: number, byItself: boolean) {
    if (!timer) return;
    try {
      const now = Date.now();
      if (byItself) {
        // This very change is the one to settle from: noted and taken at once, so the next
        // page turn is a page turn.
        autoStart?.noteSettling(now);
        autoStart?.onPageChange(now, true);
        // Not a page turn, but someone is there; it wakes an idle timer as any change does.
        timer.moved(0, 0);
        return;
      }
      if (timer.paused && !timer.pausedByIdle) {
        // The first page turn once the book has settled starts the timer (Settings ›
        // Statistics: the auto start), as in the text reader. That turn counts no page.
        if (autoStart?.onPageChange(now, true)) timer.start();
        return;
      }
      const { pages: turned, chars } = screenTurnCount(
        from,
        to,
        (first) => (mode === 'double' ? screenPages(starts, first).length : 1),
        charsOfPage
      );
      timer.moved(turned, chars);
    } catch (error) {
      timerWarn(error);
    }
  }

  /** Pause or resume by hand (the bottom bar's button, the key). Never resumes by itself. */
  function toggleTimer() {
    if (!timer) return;
    try {
      autoStart?.cancel();
      pausedByAutoPause = false;
      if (timer.paused) timer.start();
      else timer.pause();
    } catch (error) {
      timerWarn(error);
    }
  }

  function onTimerActivity() {
    const now = Date.now();
    if (!timer || now - lastTimerActivity < 1000) return;
    lastTimerActivity = now;
    try {
      timer.activity();
    } catch (error) {
      timerWarn(error);
    }
  }

  function autoPause(off: boolean) {
    if (!timer) return;
    try {
      if (off && !timer.paused) {
        pausedByAutoPause = true;
        timer.pause();
      } else if (!off && timer.paused && pausedByAutoPause) {
        pausedByAutoPause = false;
        timer.start();
      }
    } catch (error) {
      timerWarn(error);
    }
  }

  function onTimerVisibility() {
    const hidden = document.visibilityState === 'hidden';
    if (trackerAutoPause$.getValue() === TrackerAutoPause.MODERATE) autoPause(hidden);
    // A hidden page ends the session, as in the text reader (it may never come back).
    if (hidden) void sealTimerSession();
    nowReading?.setHidden(hidden);
  }

  /** As a hidden page, which an e-reader's cover doesn't always make of it (watch-cover.ts). */
  function onCoverClosed() {
    nowReading?.coverClosed();
    if (trackerAutoPause$.getValue() !== TrackerAutoPause.OFF && timer && !timer.paused) {
      pausedByCover = true;
      autoPause(true);
    }
    void sealTimerSession();
  }

  function onCoverOpened() {
    nowReading?.used();
    if (pausedByCover) autoPause(false);
    pausedByCover = false;
  }

  function onTimerBlur() {
    if (trackerAutoPause$.getValue() === TrackerAutoPause.STRICT) autoPause(true);
  }

  function onTimerFocus() {
    if (trackerAutoPause$.getValue() === TrackerAutoPause.STRICT) autoPause(false);
  }

  async function sealTimerSession(): Promise<void> {
    if (!recorder) return;
    try {
      await recorder.seal();
    } catch (error) {
      timerWarn(error);
    }
  }

  /** Leaving the book: what was counted is written and the session ends. */
  async function endTimer(): Promise<void> {
    try {
      pausedByAutoPause = false;
      timer?.pause();
    } catch (error) {
      timerWarn(error);
    }
    nowReading?.end();
    await sealTimerSession();
  }

  /**
   * "Complete book": the pages not read yet count as read today (Settings › Statistics,
   * "Add characters on completion"), never as time or speed. Once per visit.
   */
  async function countCompletion() {
    if (!recorder || completionCounted) return;
    if (!statisticsEnabled$.getValue() || !addCharactersOnCompletion$.getValue()) return;
    try {
      completionCounted = true;
      const left = pagesLeft(page, pages.length, charsOfPage);
      const now = Date.now();
      await recorder.addCompletion(dayKeyAt(now), left.chars, now, left.pages);
    } catch (error) {
      timerWarn(error);
    }
  }

  async function openTimerDialog() {
    if (!timer || !recorder) return;
    const wasRunning = !timer.paused;
    try {
      // As in the text reader: the timer rests while its numbers are looked at.
      if (wasRunning) timer.pause();
      await recorder.flush();
    } catch (error) {
      timerWarn(error);
    }
    await ask<void>(PageTimerDialog, { bookId, title, today: dayKeyAt(Date.now()) });
    try {
      if (wasRunning && timer.paused && !destroyed) timer.start();
    } catch (error) {
      timerWarn(error);
    }
  }

  // ---------------------------------------------------------------------------
  // The bars' actions
  // ---------------------------------------------------------------------------

  function toggleZen() {
    showHeader = false;
    zenMode$.next(!zenMode$.getValue());
  }

  function onFullscreenClick() {
    showHeader = false;
    if (!fullscreenManager.fullscreenElement) {
      void fullscreenManager.requestFullscreen(document.documentElement);
      return;
    }
    void fullscreenManager.exitFullscreen();
  }

  /** A dialog that answers through `resolver`; the reader's keys rest while it is open. */
  async function ask<T>(
    component: Parameters<typeof dialogManager.open>[0],
    props: Record<string, unknown>
  ): Promise<T | undefined> {
    showHeader = false;
    const keysWereSkipped = $skipKeyDownListener$;
    skipKeyDownListener$.next(true);
    try {
      return await dialogManager.open<T>(component, props);
    } finally {
      skipKeyDownListener$.next(keysWereSkipped);
    }
  }

  async function openContents() {
    const current = chapterAt(contents, page);
    await loadBookmarks();
    const target = await ask<number>(ContentsDialog, {
      contents,
      currentIndex: current ? contents.indexOf(current) : -1,
      page,
      bookmarks,
      removeBookmark: async (id: string) => {
        const { notesApi } = await import('$lib/sync/sync-service');
        return notesApi().removeBookmark(id);
      }
    });
    void loadBookmarks();
    if (typeof target === 'number') go(target);
  }

  // Named bookmarks: a page kept under a name. Making or using one never saves the place.
  let bookmarks: PageBookmark[] = [];

  async function loadBookmarks() {
    if (!bookId || !pages.length) return;
    try {
      const { notesApi } = await import('$lib/sync/sync-service');
      const found = pageBookmarks(await notesApi().bookmarksOf(bookId), pages.length);
      if (!destroyed) bookmarks = found;
    } catch (error) {
      logger.warn(`Bookmarks: ${(error as Error)?.message ?? error}`);
    }
  }

  let addingBookmark = false;

  async function addBookmarkHere() {
    if (!bookId || !pages.length || addingBookmark) return;
    addingBookmark = true;
    try {
      await loadBookmarks();
      // This page has one already: show it instead of making a second.
      if (bookmarks.some((b) => b.page === page)) {
        void openContents();
        return;
      }
      const at = page;
      const { name, chapter } = defaultPageBookmarkName(contents, at);
      const answer = await ask<string | null>(BookmarkNameDialog, {
        place: `Page ${at + 1} of ${pages.length}`,
        name
      });
      if (!answer) return;
      try {
        const { notesApi } = await import('$lib/sync/sync-service');
        await notesApi().addBookmark(bookId, pageBookmarkPlace(at, pages.length), answer, chapter);
        await loadBookmarks();
        notice = `Bookmark added: ${answer}`;
      } catch (error) {
        logger.warn(`Bookmarks: ${(error as Error)?.message ?? error}`);
        notice = `The bookmark was not saved: ${(error as Error)?.message ?? error}`;
      }
    } finally {
      addingBookmark = false;
    }
  }

  async function openView() {
    const next = await ask<'text' | 'search'>(PageViewDialog, {
      title,
      bookView,
      viewNow: mode,
      fileDirection: book?.direction ?? null,
      onBookView: changeBookView,
      getZoom: () => zoom,
      setZoom: (next: number) => setZoom(next),
      pageTextState: hasPageText ? 'read' : pageTextAsked ? 'none' : 'unknown',
      wordPages: hasWordPages,
      bookPagePath: bookId ? `/library/book?id=${encodeURIComponent(bookId)}` : ''
    });
    if (next === 'text') await openPageText();
    else if (next === 'search') await openSearch();
  }

  /** The pages on screen, with their bubbles in reading order. */
  async function openPageText() {
    if (!shown) return;
    const onScreen =
      mode === 'strip'
        ? [page]
        : shown.items.filter((i) => i.kind === 'picture').map((i) => i.page);
    await ask<void>(PageTextDialog, {
      title,
      pages: onScreen.map((n) => ({ n, bubbles: bubblesOf(n) })),
      fix: bookId
        ? (n: number, index: number, typed: string | null) => fixBubble(onScreen, n, index, typed)
        : undefined
    });
  }

  async function openSearch() {
    if (!canSearch) return;
    const forBook = bookId;
    const list = pages;
    // The pages of words, from the device's copy (fetched as when they are read).
    const words = async (): Promise<PageText[]> => {
      const out: PageText[] = [];
      for (let n = 0; n < list.length; n++) {
        const entry = list[n];
        if (entry?.kind !== 'text' || destroyed) continue;
        const value = await downloads.part(forBook, entry.part).catch(() => undefined);
        if (value && !(value instanceof Blob)) out.push(wordPageText(n, value.blocks));
      }
      return out;
    };
    const target = await ask<number>(PageSearchDialog, {
      title,
      text: hasPageText ? shownText : null,
      words: hasWordPages ? words : null
    });
    if (typeof target === 'number') go(target);
  }

  async function openJump() {
    const target = await ask<number>(PageJumpDialog, {
      pageCount: pages.length,
      current: page + 1
    });
    if (typeof target === 'number') go(target - 1);
  }

  /**
   * The picture overview: every page small, in reading order; a tap goes to the page. A page
   * not on this device yet is fetched for its small picture, as when it is read.
   */
  async function openOverview() {
    const forBook = bookId;
    const list = pages;
    const target = await ask<number>(PageOverviewDialog, {
      pageCount: list.length,
      current: page,
      direction,
      blurred,
      kindOf: (n: number) => list[n]?.kind ?? 'picture',
      load: async (n: number): Promise<Blob | null> => {
        const entry = list[n];
        const part = entry?.kind === 'text' ? entry.shows[0] : entry?.part;
        if (!part || destroyed) return null;
        const value = await downloads.part(forBook, part);
        return value instanceof Blob ? value : null;
      }
    });
    if (typeof target === 'number') go(target);
  }

  async function openBookState() {
    try {
      const { bookStateApi } = await import('$lib/sync/sync-service');
      const result = await ask<'start-over' | null>(BookStateDialog, {
        bookId,
        title,
        charCount: null,
        api: bookStateApi(),
        inReader: true
      });
      if (result === 'start-over') {
        go(0, true);
        await savePlace(false);
      }
    } catch (error) {
      logger.warn(`Book state: ${(error as Error)?.message ?? error}`);
    }
  }

  async function openAddToCollection() {
    try {
      const { collectionsApi } = await import('$lib/sync/sync-service');
      await ask<void>(AddToCollectionDialog, { bookId, title, api: collectionsApi() });
    } catch (error) {
      logger.warn(`Collections: ${(error as Error)?.message ?? error}`);
    }
  }

  async function completeBook() {
    showHeader = false;
    const keysWereSkipped = $skipKeyDownListener$;
    skipKeyDownListener$.next(true);
    const confirmed = await confirmDestructive(completeBookCopy(0));
    skipKeyDownListener$.next(keysWereSkipped);
    if (!confirmed || destroyed) return;
    try {
      await countCompletion();
      go(pages.length - 1, true);
      await savePlace(false);
      const { noteReaderBookCompleted } = await import('$lib/sync/sync-service');
      await noteReaderBookCompleted(localId, title).catch(() => undefined);
      bookCompleted = true;
      setTimeout(() => {
        bookCompleted = false;
      }, 10000);
    } catch (error) {
      dialogManager.dialogs$.next([
        {
          component: MessageDialog,
          props: {
            title: 'Error',
            message: `Error completing Book: ${(error as Error)?.message ?? error}`
          }
        }
      ]);
    }
  }

  async function openRoom() {
    const again = await ask<'retry' | undefined>(DeviceRoomDialog, { bookId, reading: true });
    if (again === 'retry') void downloads.start(bookId, page);
  }

  let leaving = false;

  async function leaveReader(routeId: string, forgetLast = leavingForgetsLastBook(routeId)) {
    if (leaving) return;
    showHeader = false;
    if ($confirmClose$ && !savedIsShown()) {
      const leave = await confirmDestructive({
        ...leaveUnbookmarkedCopy(),
        testid: 'leave-unbookmarked-dialog'
      });
      if (!leave) return;
    }
    leaving = true;
    try {
      if (forgetLast) await database.deleteLastItem();
      if (!$manualBookmark$) await savePlace(false);
      await endTimer();
    } catch (error) {
      logger.warn(`Picture reader: ${(error as Error)?.message ?? error}`);
    }
    await goto(`${pagePath}${routeId}`);
  }

  function onDomainHintClick() {
    dialogManager.dialogs$.next([
      {
        component: MessageDialog,
        props: {
          title: 'Old Domain',
          message:
            'You are currently using the old domain of ッツ Reader - consider switching to https://reader.ttsu.app to prevent issues and to ensure full features'
        }
      }
    ]);
  }

  const actions: Partial<Record<HeaderEvent, () => void>> = {
    tocClick: () => void openContents(),
    appearanceClick: () => void openView(),
    readerImageGalleryClick: () => void openOverview(),
    addBookmarkClick: () => void addBookmarkHere(),
    jumpClick: () => void openJump(),
    bookStateClick: () => void openBookState(),
    addToCollectionClick: () => void openAddToCollection(),
    completeBook: () => void completeBook(),
    fullscreenClick: onFullscreenClick,
    bookmarkClick: () => void savePlace(true),
    scrollToBookmarkClick: returnToSaved,
    statisticsClick: () =>
      void leaveReader(
        `${mergeEntries.STATISTICS.routeId}?book=${encodeURIComponent(bookId)}`,
        false
      ),
    settingsClick: () => void leaveReader(mergeEntries.SETTINGS.routeId, false),
    domainHintClick: onDomainHintClick,
    homeClick: () => void leaveReader(mergeEntries.HOME.routeId),
    libraryClick: () => void leaveReader(mergeEntries.LIBRARY.routeId),
    zenClick: toggleZen,
    // Decision 16: the book opens in the text reader from now on. The place is saved first,
    // and nothing is removed here before the text reader has its copy (open-picture-book.ts).
    otherReaderClick: () => void leaveReader(readerSwitchPath(bookId, 'text'), false),
    searchClick: () => void openSearch(),
    ankiEnrichClick: () => void enrichAnkiCard()
  };

  function run(event: HeaderEvent) {
    actions[event]?.();
  }

  function onSliderInput() {
    sliding = true;
  }

  function onSliderChange() {
    sliding = false;
    go(Number(sliderValue) - 1);
  }

  // ---------------------------------------------------------------------------
  // Opening and leaving
  // ---------------------------------------------------------------------------

  let stopStateWatch: (() => void) | undefined;

  async function open() {
    let record: PictureBook | undefined;
    let entryTitle: string | undefined;
    let unread = true;
    // A store that does not answer is asked once more: that is not "no pages here".
    for (let attempt = 0; attempt < 2 && unread && !destroyed; attempt++) {
      try {
        if (attempt) await new Promise((resolve) => setTimeout(resolve, 400));
        const [found, entry] = await Promise.all([
          store.getByLocalId(localId),
          database.getData(localId)
        ]);
        record = found;
        entryTitle = entry?.title;
        coverImage = entry?.coverImage;
        unread = false;
      } catch (error) {
        logger.warn(`Picture reader: ${(error as Error)?.message ?? error}`);
      }
    }
    if (destroyed) return;
    if (!record || entryTitle === undefined || !record.pages.length) {
      // Not a picture book on this device after all: the door shows today's reader. Only a
      // store that was read takes the book off the door's list.
      if (!unread) {
        try {
          noteDoor(window.localStorage, localId, false);
        } catch {
          // The door asks the store again next time.
        }
      }
      dispatch('notHere', localId);
      return;
    }

    book = record;
    bookId = record.bookId;
    title = entryTitle;
    pages = record.pages;
    void loadText();
    setOpenInReader(localId);
    void touchLastOpened();

    let start = record.place ? record.place.page : null;
    savedPage = start;
    const startedWithoutPlace = start === null;
    if (start === null) {
      // No place on this device yet: the newest synced place (this device's own from
      // before the book was removed here, or another device's).
      try {
        const { own, others } = await otherPlaces();
        const newest = [...others, ...(own ? [own] : [])].sort((a, b) => b.at - a.at)[0];
        if (newest) start = newest.page;
      } catch {
        // Starts at the first page.
      }
    }
    // "Open at" a page (a link, the Notes page): shown without saving it as the place.
    const jump = takePendingJump(bookId);
    if (jump && typeof jump.page === 'number') start = jump.page;
    if (destroyed) return;

    try {
      bookView = readBookView(window.localStorage, bookId);
    } catch {
      bookView = {};
    }
    measureStage();
    await primeSizes();
    await tick();
    page = clampPage(start ?? 0, pages.length);
    if (mode === 'double') page = starts[page] ?? page;
    startTimer();
    watchFirstTurn();
    void downloads.refresh(bookId);
    void loadBookmarks();
    if (!record.complete && record.stoppedBy !== 'user') void downloads.start(bookId, page);
    await show(page);
    modeWas = mode;
    // A page a link opened is shown without being saved as the place.
    if (!(jump && typeof jump.page === 'number')) saveSoonUnlessShown();
    void scanSizes();
    void readBlur();
    void afterOpen(startedWithoutPlace);
    void watchState();
  }

  async function touchLastOpened() {
    try {
      const db = await database.db;
      const tx = db.transaction('data', 'readwrite');
      const entry = await tx.store.get(localId);
      if (entry) await tx.store.put({ ...entry, lastBookOpen: Date.now() });
      await tx.done;
      // "Opening the app: Last book" finds the book, whatever page opened it.
      await database.putLastItem(localId);
    } catch (error) {
      logger.warn(`Picture reader: ${(error as Error)?.message ?? error}`);
    }
  }

  async function readBlur() {
    try {
      const { bookStateApi } = await import('$lib/sync/sync-service');
      const state = await bookStateApi().get(bookId);
      if (!destroyed) blurred = state.blur === 'always';
    } catch {
      // No blur.
    }
  }

  /** A Start over made on another device while the book is open here. */
  async function watchState() {
    try {
      const sync = await import('$lib/sync/sync-service');
      const off = await sync.bookStateApi().onChanged(
        (ids) => {
          if (!ids.has(bookId) || destroyed) return;
          void sync.readerPendingStartOver(bookId, page).then((startedOver) => {
            if (!startedOver || destroyed) return;
            go(0, true);
            void savePlace(false);
            notice = 'Started over: reading again from the beginning.';
          });
        },
        { remoteOnly: true }
      );
      if (destroyed) off();
      else stopStateWatch = off;
    } catch (error) {
      logger.warn(`Book state: ${(error as Error)?.message ?? error}`);
    }
  }

  onMount(() => {
    void open();
    document.addEventListener('visibilitychange', onHidden);
    document.addEventListener('visibilitychange', onTimerVisibility);
    document.addEventListener('selectionchange', onTimerActivity);
    window.addEventListener('pointermove', onTimerActivity, { passive: true });
    window.addEventListener('pointermove', onPointerMove, { passive: true });
    window.addEventListener('pointerup', onPointerUp);
    window.addEventListener('pointercancel', onPointerUp);
    measureStage();
    const watchSize =
      typeof ResizeObserver !== 'undefined' && stage ? new ResizeObserver(measureStage) : null;
    if (stage) watchSize?.observe(stage);
    window.addEventListener('blur', onTimerBlur);
    window.addEventListener('focus', onTimerFocus);
    const stopCover = watchCover({
      eink: () => $einkMode$,
      closed: onCoverClosed,
      opened: onCoverOpened
    });
    return () => {
      stopCover();
      document.removeEventListener('visibilitychange', onHidden);
      document.removeEventListener('visibilitychange', onTimerVisibility);
      document.removeEventListener('selectionchange', onTimerActivity);
      window.removeEventListener('pointermove', onTimerActivity);
      window.removeEventListener('pointermove', onPointerMove);
      window.removeEventListener('pointerup', onPointerUp);
      window.removeEventListener('pointercancel', onPointerUp);
      watchSize?.disconnect();
      window.removeEventListener('blur', onTimerBlur);
      window.removeEventListener('focus', onTimerFocus);
    };
  });

  onDestroy(() => {
    destroyed = true;
    stopFixWatch?.();
    clearInterval(timerInterval);
    void endTimer();
    clearTimeout(autoSaveTimer);
    clearTimeout(barTimer);
    clearTimeout(scanSoon);
    if (stripFrame) cancelAnimationFrame(stripFrame);
    stripObserver?.disconnect();
    setOpenInReader(null);
    stopStateWatch?.();
    dropUrls();
    if (typeof document !== 'undefined') dialogManager.dialogs$.next([]);
  });

  const PROBLEMS: Record<string, string> = {
    network:
      'This page is not on this device yet, and the library server cannot be reached. It shows as soon as the server answers.',
    missing: 'The library no longer has this book’s file, and this page is not on this device.',
    space: 'This page could not be shown.',
    server: 'The library server could not give this page.',
    changed: 'This book’s file changed in the library.',
    other: 'This page could not be shown.'
  };
</script>

<svelte:head>
  <title>{formatPageTitle(title)}</title>
</svelte:head>

<svelte:window
  on:keydown={onKeydown}
  on:pagehide={() => {
    onHidden();
    void sealTimerSession();
    nowReading?.end();
  }}
/>

<div
  class="picture-reader writing-horizontal-tb fixed inset-0"
  style:background-color={themeOption?.backgroundColor}
  style:color={themeOption?.fontColor}
  data-testid="picture-reader"
  data-page={shown ? shown.page : ''}
  data-pages={pageCount}
  data-direction={direction}
  data-fit={fit}
  data-view={mode}
  data-zoom={zoom}
  data-screen={shown
    ? shown.items.length
      ? shown.items.map((i) => i.page).join(',')
      : shown.page
    : ''}
  data-half={shown && shown.half !== null ? shown.half : ''}
>
  <!-- The page. Its events turn pages; it is no control of its own (keys do the same). -->
  <!-- svelte-ignore a11y-click-events-have-key-events a11y-no-static-element-interactions -->
  <div
    class="stage"
    class:stage-fit-page={mode !== 'strip' && fit === 'page' && zoom === 1}
    class:stage-text={textShown}
    class:stage-strip={mode === 'strip'}
    class:stage-dragging={dragging}
    bind:this={stage}
    use:swipe={{
      timeframe: 500,
      minSwipeDistance: $swipeThreshold$,
      touchAction: scrolls.sideways ? 'auto' : 'pan-y'
    }}
    use:zoomWheel
    on:swipe={onSwipe}
    on:click={onStageClick}
    on:wheel|passive={onWheel}
    on:scroll|passive={onStageScroll}
    on:touchstart|passive={onTouchStart}
    on:touchmove|passive={onTouchMove}
    on:touchend|passive={onTouchEnd}
    on:touchcancel|passive={onTouchEnd}
    on:pointerdown={onPointerDown}
  >
    {#if mode === 'strip'}
      <div class="strip" style:--z={zoom} data-testid="picture-strip">
        {#each pages as entry, n (n)}
          {#each [stripItems[n]] as item}
            <div
              class="strip-page"
              class:strip-waiting={!item}
              class:strip-sized={!!sizes[n]}
              data-n={n}
              use:stripPage={n}
              style:aspect-ratio={entry.kind === 'picture' ? stripRatio(n, sizes) : undefined}
            >
              {#if item?.kind === 'picture'}
                <img
                  class="strip-picture"
                  style:filter={filter || undefined}
                  src={item.url}
                  alt="Page {n + 1}"
                  draggable="false"
                  data-testid="picture-page"
                  data-n={n}
                />
                {#each [textPages.get(n)] as words}
                  {#if words && textMode !== 'off' && !blurred}
                    <PageTextLayer
                      text={words}
                      always={textMode === 'always'}
                      minSize={textMinSize}
                    />
                  {/if}
                {/each}
              {:else if item?.kind === 'text'}
                <article class="text-page" data-testid="picture-text-page">
                  {#each item.blocks as block, index (index)}
                    {#if block.kind === 'picture'}
                      {#if item.urls[block.k]}
                        <img
                          class="text-picture"
                          style:filter={filter || undefined}
                          src={item.urls[block.k]}
                          alt=""
                          draggable="false"
                        />
                      {/if}
                    {:else}
                      <svelte:element
                        this={block.level ? `h${Math.min(6, Math.max(1, block.level))}` : 'p'}
                      >
                        {#each block.runs as run}{#if typeof run === 'string'}{run}{:else}<ruby
                              >{run.rb}<rt>{run.rt}</rt></ruby
                            >{/if}{/each}
                      </svelte:element>
                    {/if}
                  {/each}
                </article>
              {:else if stripFailed[n]}
                <div class="strip-problem" data-testid="strip-problem">
                  <p>Page {n + 1} could not be shown.</p>
                  <button
                    type="button"
                    class="c-btn c-btn-secondary"
                    on:click|stopPropagation={() => void loadStrip(n)}
                  >
                    Try again
                  </button>
                </div>
              {/if}
            </div>
          {/each}
        {/each}
      </div>
    {:else if shown && textShown}
      {#each shown.items as item (item.page)}
        {#if item.kind === 'text'}
          <article class="text-page" data-testid="picture-text-page">
            {#each item.blocks as block, index (index)}
              {#if block.kind === 'picture'}
                {#if item.urls[block.k]}
                  <img
                    class="text-picture"
                    style:filter={filter || undefined}
                    src={item.urls[block.k]}
                    alt=""
                    draggable="false"
                  />
                {/if}
              {:else}
                <svelte:element
                  this={block.level ? `h${Math.min(6, Math.max(1, block.level))}` : 'p'}
                >
                  {#each block.runs as run}{#if typeof run === 'string'}{run}{:else}<ruby
                        >{run.rb}<rt>{run.rt}</rt></ruby
                      >{/if}{/each}
                </svelte:element>
              {/if}
            {/each}
          </article>
        {/if}
      {/each}
    {:else if shown && shown.items.length}
      <div
        class="sheet sheet-{fit}"
        class:sheet-double={shown.items.length === 2}
        class:sheet-rtl={direction === 'rtl'}
        class:sheet-half={shown.half !== null}
        style:--z={zoom}
        data-testid="picture-sheet"
      >
        {#each shown.items as item, index (item.page)}
          {#if item.kind === 'picture'}
            {#key item.url}
              {#if shown.half !== null}
                <img
                  class="page"
                  style="{halfStyle(
                    item.page,
                    shown.half,
                    sizes,
                    stageSize,
                    fit,
                    zoom,
                    direction
                  )}{filter ? `filter:${filter};` : ''}"
                  src={item.url}
                  alt="Page {item.page + 1}, {shown.half === 0 ? 'first' : 'second'} half"
                  draggable="false"
                  decoding="sync"
                  data-testid="picture-page"
                  data-n={item.page}
                />
              {:else}
                <img
                  class="page page-{fit}"
                  class:page-in-left={shown.items.length === 2 &&
                    (direction === 'rtl') === (index === 0)}
                  class:page-in-right={shown.items.length === 2 &&
                    (direction === 'rtl') !== (index === 0)}
                  style:filter={filter || undefined}
                  src={item.url}
                  alt="Page {item.page + 1}"
                  draggable="false"
                  decoding="sync"
                  data-testid="picture-page"
                  data-n={item.page}
                />
              {/if}
              {#each [textPages.get(item.page)] as words}
                {#if words && textMode !== 'off' && !blurred}
                  <PageTextLayer
                    text={words}
                    always={textMode === 'always'}
                    minSize={textMinSize}
                  />
                {/if}
              {/each}
            {/key}
          {/if}
        {/each}
      </div>
    {/if}
  </div>

  {#if ankiNotice}
    <PageAnkiNotice
      message={ankiNotice}
      rows={ankiRows}
      setup={ankiSetup}
      canFrame={!!ankiFrame}
      busy={ankiBusy}
      on:close={closeAnkiNotice}
      on:frame={() => void frameAnkiPicture()}
      on:setup={() => void leaveReader(`${mergeEntries.SETTINGS.routeId}?tab=anki`, false)}
    />
  {/if}

  {#if blurred && shown}
    <div class="pointer-events-none fixed inset-x-0 top-1/2 z-10 text-center text-sm">
      <span class="rounded-[10px] bg-black/70 px-3 py-2 text-white">Tap to show the pages</span>
    </div>
  {/if}

  {#if problem}
    <div class="fixed inset-0 z-10 flex items-center justify-center p-6" data-testid="page-problem">
      <div class="max-w-md text-center">
        <p class="mb-4">
          Page {problem.page + 1}: {PROBLEMS[problem.reason] ?? PROBLEMS.other}
        </p>
        <button type="button" class="c-btn c-btn-secondary" on:click={() => void show(page)}>
          Try again
        </button>
        {#if copy?.error === 'space'}
          <button type="button" class="c-btn c-btn-ghost" on:click={() => void openRoom()}>
            Free up room
          </button>
        {/if}
      </div>
    </div>
  {:else if waiting || !shown}
    <div
      class="pointer-events-none fixed inset-0 flex items-center justify-center text-7xl"
      data-testid="page-waiting"
    >
      <Fa icon={faSpinner} spin={!$einkMode$} />
    </div>
  {/if}

  {#if notice}
    <button
      type="button"
      class="fixed inset-x-0 bottom-10 z-10 mx-auto w-fit max-w-[90vw] rounded-[10px] bg-black/75 px-4 py-2 text-sm text-white"
      data-testid="picture-notice"
      on:click={() => (notice = '')}
    >
      {notice}
    </button>
  {/if}
</div>

<button
  class="fixed inset-x-0 top-0 z-10 h-8 w-full"
  aria-label="Show the top bar"
  on:click={() => (showHeader = true)}
/>
{#if showHeader}
  <div
    class="elevation-4 writing-horizontal-tb fixed inset-x-0 top-0 z-10 w-full"
    transition:fly|local={{ y: -300, easing: quintInOut, duration: $einkMode$ ? 0 : 400 }}
    use:clickOutside={(event) => {
      showHeader = false;
      closedBarBy = event;
    }}
  >
    <PictureReaderHeader
      hasChapterData={contents.length > 0 || bookmarks.length > 0}
      showFullscreenButton={fullscreenManager.fullscreenEnabled}
      isBookmarkScreen={savedPage !== null && savedPage >= page && savedPage <= lastShown}
      hasBookmarkData={savedPage !== null}
      hasBookState={!!bookId}
      hasPages={pageCount > 0}
      {canSearch}
      {canEnrich}
      on:ankiEnrichClick={() => run('ankiEnrichClick')}
      on:searchClick={() => run('searchClick')}
      on:tocClick={() => run('tocClick')}
      on:appearanceClick={() => run('appearanceClick')}
      on:readerImageGalleryClick={() => run('readerImageGalleryClick')}
      on:jumpClick={() => run('jumpClick')}
      on:bookStateClick={() => run('bookStateClick')}
      on:addToCollectionClick={() => run('addToCollectionClick')}
      on:completeBook={() => run('completeBook')}
      on:fullscreenClick={() => run('fullscreenClick')}
      on:bookmarkClick={() => run('bookmarkClick')}
      on:scrollToBookmarkClick={() => run('scrollToBookmarkClick')}
      on:statisticsClick={() => run('statisticsClick')}
      on:settingsClick={() => run('settingsClick')}
      on:domainHintClick={() => run('domainHintClick')}
      on:homeClick={() => run('homeClick')}
      on:libraryClick={() => run('libraryClick')}
      on:zenClick={() => run('zenClick')}
      on:otherReaderClick={() => run('otherReaderClick')}
    />
    {#if pageCount > 1}
      <div class="slider-row bg-gray-700 text-white" data-testid="picture-slider-row">
        <input
          type="range"
          class="slider"
          min="1"
          max={pageCount}
          step="1"
          dir={direction}
          aria-label="Page"
          data-testid="picture-slider"
          bind:value={sliderValue}
          on:input={onSliderInput}
          on:change={onSliderChange}
        />
        <span class="slider-number tabular-nums">{sliderValue} / {pageCount}</span>
      </div>
    {/if}
  </div>
{/if}

<div
  id="ttu-page-footer"
  tabindex="0"
  role="button"
  class="writing-horizontal-tb fixed bottom-0 left-0 z-10 flex h-8 w-full items-center justify-between px-2 text-xs leading-none"
  class:ttu-zen={$zenMode$}
  data-testid="reader-footer"
  style:color={themeOption?.tooltipTextFontColor}
  on:click={() => (showFooter = !showFooter)}
  on:keyup={dummyFn}
>
  <div class="flex h-full items-center">
    {#if timerShown}
      <div
        role="button"
        title={timerPaused
          ? timerIdle
            ? 'Reading timer paused (no page turned for a while): the next page turn starts it. Tap to start it now, long-press for its numbers.'
            : 'Reading timer paused: tap to start it, long-press for its numbers.'
          : 'Reading timer running: tap to pause it, long-press for its numbers.'}
        aria-label={timerPaused ? 'Start the reading timer' : 'Pause the reading timer'}
        class="-ml-2 flex h-full w-8 items-center justify-center text-sm sm:text-lg"
        class:text-red-500={timerPaused}
        data-testid="footer-tracker"
        data-paused={timerPaused ? '1' : '0'}
        use:longPressHandler={{
          onTap: toggleTimer,
          onLongPress: () => void openTimerDialog(),
          getDuration: () => $trackerLongPressTime$
        }}
      >
        <Fa icon={timerPaused ? faPlay : faPause} />
      </div>
    {/if}
    {#if ankiInBar}
      <div
        tabindex="0"
        role="button"
        title="Enrich the last Anki card (E)"
        aria-label="Enrich the last Anki card"
        class="flex h-full min-w-[2.5rem] items-center justify-center text-sm sm:text-lg"
        class:animate-pulse={ankiBusy}
        data-testid="footer-anki"
        on:click|stopPropagation={() => void enrichAnkiCard()}
        on:keyup={dummyFn}
      >
        <Fa icon={faNoteSticky} />
      </div>
    {/if}
    {#if copyText}
      {#if copy?.error === 'space'}
        <button
          type="button"
          class="underline"
          data-testid="footer-copy"
          on:click|stopPropagation={() => void openRoom()}
        >
          {copyText}
        </button>
      {:else}
        <span data-testid="footer-copy">{copyText}</span>
      {/if}
    {/if}
  </div>
  {#if showFooter && progressText}
    <span class="select-none whitespace-pre" data-testid="footer-progress">{progressText}</span>
  {/if}
</div>

{#if bookCompleted && !$einkMode$}
  <BookCompletionConfetti confettiWidthModifier={0} confettiMaxRuns={3} {window} />
{/if}

<style>
  /* The page takes the screen above the bottom bar, which keeps its room in Zen mode too, so
     a page never changes size when the bar is hidden. */
  .stage {
    position: absolute;
    inset: 0 0 2rem 0;
    display: flex;
    overflow: auto;
    overscroll-behavior: contain;
    -webkit-user-select: none;
    user-select: none;
  }

  .stage-fit-page {
    overflow: hidden;
  }

  .stage-text {
    -webkit-user-select: text;
    user-select: text;
  }

  .stage-strip {
    display: block;
  }

  .stage-dragging {
    cursor: grabbing;
  }

  /* The sheet is the page area, as large as the screen times the zoom; the pictures take
     their size from it, so a zoom of 1 is the page as the fit shows it. margin: auto centres
     a sheet smaller than the screen and lets a larger one scroll from its very edge
     (centring by alignment would cut its start off). Every page keeps its own proportions. */
  .sheet {
    position: relative;
    display: flex;
    flex: none;
    align-items: flex-start;
    margin: auto;
  }

  .sheet-rtl.sheet-double {
    flex-direction: row-reverse;
  }

  .sheet-page {
    width: calc(100% * var(--z, 1));
    height: calc(100% * var(--z, 1));
  }

  .sheet-width {
    width: calc(100% * var(--z, 1));
  }

  .sheet-height {
    width: max-content;
    height: calc(100% * var(--z, 1));
  }

  .sheet-original {
    width: max-content;
    zoom: var(--z, 1);
  }

  /* Half a wide picture: its size is worked out for it (halfStyle). */
  .sheet-half {
    width: max-content;
    height: max-content;
    zoom: 1;
  }

  .page {
    display: block;
    flex: none;
  }

  .page-page {
    width: 100%;
    height: 100%;
    object-fit: contain;
  }

  .page-width {
    width: 100%;
    height: auto;
  }

  .page-height {
    height: 100%;
    width: auto;
    max-width: none;
  }

  .page-original {
    max-width: none;
  }

  /* Two pages: each takes its half and they meet in the middle. */
  .sheet-double .page-page,
  .sheet-double .page-width {
    width: 50%;
  }

  .page-in-left {
    object-position: left center;
  }

  .page-in-right {
    object-position: right center;
  }

  /* The continuous view: one strip, as wide as the screen (a column on a wide one). */
  .strip {
    width: calc(min(100%, 56rem) * var(--z, 1));
    margin: 0 auto;
  }

  .strip-page {
    position: relative;
    width: 100%;
  }

  /* A page whose picture's size is known keeps its box while the picture is put in: without
     it the box was 0 high for a moment, the strip got shorter, and a jump to the last pages
     (End, a link) was left a screen short. */
  .strip-page:not(.strip-waiting):not(.strip-sized) {
    aspect-ratio: auto !important;
  }

  .strip-waiting {
    min-height: 4rem;
  }

  .strip-picture {
    display: block;
    width: 100%;
    height: auto;
  }

  .strip-problem {
    position: absolute;
    inset: 0;
    display: flex;
    flex-direction: column;
    align-items: center;
    justify-content: center;
    gap: 0.75rem;
    padding: 1rem;
    text-align: center;
  }

  .text-page {
    margin: 0 auto;
    width: 100%;
    max-width: 40rem;
    padding: 3rem 1.25rem 2rem;
    font-size: 1.125rem;
    line-height: 1.9;
    overflow-wrap: anywhere;
  }

  .text-page :global(p) {
    margin: 0 0 0.75em;
  }

  .text-page :global(h1),
  .text-page :global(h2),
  .text-page :global(h3),
  .text-page :global(h4),
  .text-page :global(h5),
  .text-page :global(h6) {
    margin: 1em 0 0.6em;
    font-size: 1.25em;
    font-weight: 700;
  }

  .text-picture {
    display: block;
    margin: 1rem auto;
    max-width: 100%;
    height: auto;
  }

  .slider-row {
    display: flex;
    align-items: center;
    gap: 0.75rem;
    padding: 0.25rem 1rem 0.5rem;
  }

  .slider {
    flex: 1 1 auto;
    min-width: 0;
    height: var(--c-btn-h, 48px);
  }

  .slider-number {
    flex: none;
    min-width: 5.5rem;
    text-align: right;
    font-size: 0.875rem;
  }

  /* Zen mode: the bottom bar is hidden but keeps its room (as in the text reader). */
  :global(#ttu-page-footer.ttu-zen) {
    visibility: hidden;
  }
</style>
