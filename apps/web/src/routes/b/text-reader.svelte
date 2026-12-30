<script lang="ts">
  import {
    BehaviorSubject,
    combineLatest,
    debounceTime,
    distinctUntilChanged,
    defer,
    EMPTY,
    filter,
    fromEvent,
    map,
    merge,
    NEVER,
    of,
    scan,
    share,
    shareReplay,
    skip,
    startWith,
    switchMap,
    take,
    takeWhile,
    tap,
    timer,
    Subject,
    type Observable
  } from 'rxjs';
  import { quintInOut } from 'svelte/easing';
  import { fly } from 'svelte/transition';
  import { browser, version } from '$app/environment';
  import { base } from '$app/paths';
  import { staleBuild } from '$lib/app-update/stale-build';
  import { page } from '$app/stores';
  import { goto } from '$app/navigation';
  import {
    faGaugeHigh,
    faNoteSticky,
    faPause,
    faPlay,
    faSpinner,
    faVolumeHigh
  } from '@fortawesome/free-solid-svg-icons';
  import BookReader from '$lib/components/book-reader/book-reader.svelte';
  import { fontSwapsIn$, serverFonts } from '$lib/fonts/server-fonts-browser';
  import {
    turnPageByUser,
    type AutoScroller,
    type BookmarkManager,
    type PageManager
  } from '$lib/components/book-reader/types';
  import MessageDialog from '$lib/components/message-dialog.svelte';
  import StyleSheetRenderer from '$lib/components/style-sheet-renderer.svelte';
  import {
    languageLookNoted$,
    autoBookmark$,
    autoBookmarkTime$,
    autoPositionOnResize$,
    avoidPageBreak$,
    bookReaderKeybindMap$,
    database,
    enableTapEdgeToFlip$,
    hideSpoilerImage$,
    multiplier$,
    showFooterChapterCharacterCounter$,
    showFooterChapterPercentage$,
    theme$,
    trackerAutostartTime$,
    trackerLongPressTime$,
    viewMode$,
    selectionToBookmarkEnabled$,
    skipKeyDownListener$,
    confirmClose$,
    verticalCustomReadingPosition$,
    horizontalCustomReadingPosition$,
    customReadingPointEnabled$,
    statisticsEnabled$,
    openTrackerOnCompletion$,
    addCharactersOnCompletion$,
    manualBookmark$,
    customThemes$,
    pauseTrackerOnCustomPointChange$,
    hideSpoilerImageMode$,
    showCharacterCounter$,
    bottomBarTimeLeft$,
    timeLeftMinMinutes$,
    timeLeftRecentMinutes$,
    onTrackDot$,
    onTrackDotRule$,
    startDayHoursForTracker$,
    statsWeekStart$,
    speedGoalMinMinutes$,
    showPercentage$,
    zenMode$,
    mouseDragPageTurn$,
    mouseDragThreshold$,
    pageTurnAnimation$,
    swipeThreshold$,
    jumpHistoryLimit$,
    einkMode$,
    highlightLastColor$,
    highlightRefindChars$,
    highlightBarAnySelection$,
    readerBottomBar$,
    pacerMode$,
    pacerSpeed$,
    pacerWordsPerMinute$,
    pacerTurnPages$,
    pacerKeepBehind$,
    pacerEinkStep$,
    pacerLookupResume$,
    pacerIdleMinutes$,
    pacerTextlessPageSeconds$
  } from '$lib/data/store';
  import {
    enableTextJustification$,
    enableTextWrapPretty$,
    firstDimensionMargin$,
    fontFamilyGroupOne$,
    fontFamilyGroupTwo$,
    fontSize$,
    furiganaStyle$,
    hideFurigana$,
    pageColumns$,
    prioritizeReaderStyles$,
    secondDimensionMaxValue$,
    textIndentation$,
    textMarginValue$,
    verticalMode$,
    writingMode$,
    lineHeight$,
    enableVerticalFontKerning$,
    enableFontVPAL$,
    verticalTextOrientation$,
    bookLook$,
    lookOfBook,
    useLook
  } from '$lib/reader-language/book-look';
  import { languageLabel } from '$lib/reader-language/language-looks';
  import { pageLang } from '$lib/reader-language/book-language';
  import {
    openBookLanguage,
    saveLanguageMark,
    saveShowWith
  } from '$lib/reader-language/open-book-language';
  import type { OpenedLanguage } from '$lib/reader-language/opened-language';
  import BookLanguageDialog from '$lib/components/book-reader/book-language-dialog.svelte';
  import HighlightBar from '$lib/components/book-reader/highlight-bar.svelte';
  import NotesPanel from '$lib/components/book-reader/notes-panel.svelte';
  import NoteEditorDialog from '$lib/components/book-reader/note-editor-dialog.svelte';
  import QuoteImageDialog from '$lib/components/notes/quote-image-dialog.svelte';
  import {
    ReaderHighlights,
    type BarState,
    type NotesPanelAnswer
  } from '$lib/components/book-reader/reader-highlights';
  import BookmarkNameDialog from '$lib/components/book-reader/bookmark-name-dialog.svelte';
  import { ReturnMarker } from '$lib/components/book-reader/return-marker';
  import { bookmarkPlaceAt, defaultBookmarkName } from '$lib/notes/bookmarks';
  import { readerSwitchPath } from '$lib/anki/reader-link';
  import { takePendingJump } from '$lib/notes/pending-jump';
  import {
    isHighlightColor,
    quoteOf,
    type HighlightColor,
    type HighlightItem
  } from '$lib/notes/highlights';
  import { chapterLabelAt } from '$lib/sync/position-prompt';
  import { readable, type Readable } from 'svelte/store';
  import { JumpHistory } from '$lib/components/book-reader/jump-history';
  import AppearancePanel from '$lib/components/book-reader/appearance-panel.svelte';
  import PacerPanel from '$lib/components/book-reader/pacer/pacer-panel.svelte';
  import ReadAloudPanel from '$lib/components/book-reader/read-aloud/read-aloud-panel.svelte';
  import type { ReadAloudController, ReadAloudView } from '$lib/read-aloud/session';
  import type { ReadAloudFollow } from '$lib/read-aloud/follow';
  import {
    readAloudAheadSeconds$,
    readAloudLookupResume$,
    readAloudSpeed$,
    stepSpeed as stepReadAloudSpeed,
    usableSpeed
  } from '$lib/read-aloud/settings';
  import { currentPauses } from '$lib/audio/tts-settings';
  import { LibraryApi } from '$lib/library/api';
  import { getLibraryStore } from '$lib/library/library-db';
  import { libraryRequestTimeoutSeconds$ } from '$lib/library/settings';
  import { engineSpeed, stepSpeed, stepWpm } from '$lib/components/book-reader/pacer/pacer-clock';
  import type { Pacer, PacerSettings, PacerState } from '$lib/components/book-reader/pacer/pacer';
  import BookSearchDialog from '$lib/components/book-reader/book-search-dialog.svelte';
  import {
    buildBookTextIndex,
    findMatches,
    matchRange,
    parseBookHtml,
    searchBook,
    type BookTextIndex,
    type SearchResult,
    type SearchState
  } from '$lib/components/book-reader/book-search';
  import ShortcutsDialog from '$lib/components/book-reader/shortcuts-dialog.svelte';
  import { readerShortcutGroups } from '$lib/components/book-reader/shortcuts';
  import { decideMouseDrag, isPointOverText } from '$lib/components/book-reader/mouse-drag';
  import {
    DEFAULT_TWO_FINGER_TAP_OPTIONS,
    TwoFingerTapDetector
  } from '$lib/functions/two-finger-tap';
  import BookCompletionConfetti from '$lib/components/book-reader/book-completion-confetti/book-completion-confetti.svelte';
  import BookReaderHeader from '$lib/components/book-reader/book-reader-header.svelte';
  import {
    readerImageGalleryPictures$,
    toggleImageGalleryPictureSpoiler$,
    updateImageGalleryPictureSpoilers$
  } from '$lib/components/book-reader/book-reader-image-gallery/book-reader-image-gallery';
  import BookReaderImageGallery from '$lib/components/book-reader/book-reader-image-gallery/book-reader-image-gallery.svelte';
  import {
    isTrackerMenuOpen$,
    isTrackerPaused$,
    isTrackerPausedByIdle$
  } from '$lib/components/book-reader/book-reading-tracker/book-reading-tracker';
  import { AutoStartGate } from '$lib/components/book-reader/book-reading-tracker/tracker-auto';
  import BookReadingTracker from '$lib/components/book-reader/book-reading-tracker/book-reading-tracker.svelte';
  import {
    getChapterData,
    nextChapter$,
    sectionList$,
    sectionProgress$,
    tocIsOpen$,
    type SectionWithProgress
  } from '$lib/components/book-reader/book-toc/book-toc';
  import BookToc from '$lib/components/book-reader/book-toc/book-toc.svelte';
  import { confirmDestructive } from '$lib/confirm/confirm';
  import { completeBookCopy, leaveUnbookmarkedCopy } from '$lib/confirm/confirm-copy';
  import NumberDialog from '$lib/components/number-dialog.svelte';
  import PositionPromptDialog from '$lib/components/book-reader/position-prompt-dialog.svelte';
  import {
    keepPlaceForReload,
    tabStorage,
    takePlaceAfterReload
  } from '$lib/components/book-reader/reload-place';
  import BookStateDialog from '$lib/components/library/book-state-dialog.svelte';
  import AddToCollectionDialog from '$lib/components/collections/add-to-collection-dialog.svelte';
  import { readingStatusSettleSeconds$ } from '$lib/sync/settings';
  import type { PositionPrompt, PromptRow } from '$lib/sync/position-prompt-service';
  import type { ReaderPositionPrompt } from '$lib/sync/reader-position-prompt';
  import { mergeEntries } from '$lib/components/merged-header-icon/merged-entries';
  import {
    currentDbVersion,
    type BooksDbBookData,
    type BooksDbBookmarkData
  } from '$lib/data/database/books-db/versions/books-db';
  import { dialogManager } from '$lib/data/dialog-manager';
  import { pagePath } from '$lib/data/env';
  import { DB_VERSION, PAGE_CHANGE, SKIPKEYLISTENER, SYNCED } from '$lib/data/events';
  import { fullscreenManager } from '$lib/data/fullscreen-manager';
  import { logger } from '$lib/data/logger';
  import { getBrowserStorageHandler } from '$lib/data/storage/storage-handler-factory';
  import type { BrowserStorageHandler } from '$lib/data/storage/handler/browser-handler';
  import { StorageDataType } from '$lib/data/storage/storage-types';
  import { availableThemes, EINK_THEME_OPTION, themeColors } from '$lib/data/theme-option';
  import { ViewMode } from '$lib/data/view-mode';
  import loadBookData from '$lib/functions/book-data-loader/load-book-data';
  import { formatPageTitle } from '$lib/functions/format-page-title';
  import { setOpenInReader } from '$lib/library/offline/open-in-reader';
  import { iffBrowser } from '$lib/functions/rxjs/iff-browser';
  import { readableToObservable } from '$lib/functions/rxjs/readable-to-observable';
  import { reduceToEmptyString } from '$lib/functions/rxjs/reduce-to-empty-string';
  import { takeWhenBrowser } from '$lib/functions/rxjs/take-when-browser';
  import {
    keyboardMayBeOpen,
    nextReaderSize,
    type ViewSize
  } from '$lib/functions/on-screen-keyboard';
  import { tapDom } from '$lib/functions/rxjs/tap-dom';
  import { longPressHandler } from '$lib/functions/long-press-handler';
  import { clickOutside } from '$lib/functions/use-click-outside';
  import {
    convertRemToPixels,
    dummyFn,
    isMobile$,
    limitToRange,
    getWeightedAverage
  } from '$lib/functions/utils';
  import { onKeydownReader } from './on-keydown-reader';
  import { onDestroy, onMount, tick } from 'svelte';
  import Fa from 'svelte-fa';
  import {
    clearRange,
    getParagraphToPoint,
    getRangeForUserSelection,
    getReferencePoints,
    pulseElement
  } from '$lib/functions/range-util';
  import AudioBookMenu from '$lib/whispersync/components/AudioBookMenu.svelte';
  import '$lib/whispersync/styles.css';
  import type { IDBPDatabase } from 'idb';
  import {
    createReaderWhispersync,
    withinRequestTime,
    type ReaderWhispersync,
    type WhispersyncHideFacts
  } from '$lib/audio/whispersync-reader';
  import {
    audiobookHideFor$,
    hideAudiobook,
    hideForListsSomething
  } from '$lib/audio/audiobook-hide';
  import { leavingForgetsLastBook } from '$lib/home/open-target';
  import { formatTimeLeft, secondsLeft, speedEstimate } from '$lib/stats/time-left';
  import { chapterPlace, charsToWords, wordCountLanguages$ } from '$lib/library/count-unit';
  import { countWordsOf } from '$lib/library/device-word-counts';
  import { needsWords, readerWordsOf, sameUnitAs } from '$lib/library/word-books';
  import OnTrackDot from '$lib/components/book-reader/on-track-dot.svelte';
  import {
    goalTrackLine,
    normalizeOnTrackRule,
    onTrackView,
    type OnTrackDotState
  } from '$lib/stats/on-track';
  import { goalTitle } from '$lib/stats/goals';
  import { getDateKey } from '$lib/functions/statistic-util';
  import { dismissOnOutsideTap } from '$lib/anki/outside-tap';
  import { ankiAutoEnrich$, ankiNoticeSeconds$ } from '$lib/anki/settings';
  import { resolveBottomBar } from '$lib/reader-toolbar/toolbar-layout';
  import type { LookupCapture, LookupSentence } from '$lib/anki/lookup-capture';
  import type { AutoEnricher, NewCard } from '$lib/anki/auto-enrich';
  import type { ReaderEnrichContext, ReaderEnrichOutcome } from '$lib/anki/reader-enrich';
  import { sharedPopupWatch, type DictionaryPopupWatch } from '$lib/dictionary/popup-watch';

  let showSpinner = true;
  let showHeader = false;
  let isBookmarkScreen = false;
  let showFooter = true;
  let whisperContainerEl: HTMLDivElement;
  let bookContentEl: HTMLDivElement | null = null;
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  let readerDb: IDBPDatabase<any> | undefined;
  database.db.then((db) => {
    readerDb = db;
  });

  // WP14: "Enrich last Anki card". The sentence is picked once the card is known
  // (lib/anki/sentence-choice.ts): the user's own selection, the card's own sentence placed in
  // the book (lib/anki/lookup-capture.ts), or the last lookup; the action loads on first use.
  // Isolated like the stats code: failures end up in the banner or the log, never in reading.
  let lookupCapture: LookupCapture | undefined;
  let ankiNotice = '';
  let ankiNoticeSetup = false;
  let ankiRows: ReaderEnrichOutcome[] = [];
  let ankiRowsFor = '';
  let ankiBusy = false;
  let ankiNoticeTimer: ReturnType<typeof setTimeout> | undefined;
  // Phase 8: a card made with Yomitan is enriched by itself (lib/anki/auto-enrich.ts; loaded
  // only once the setting is on). The button and automatic runs take turns (one queue).
  let autoEnricher: AutoEnricher | undefined;
  let ankiQueue: Promise<unknown> = Promise.resolve();
  let ankiTapQueued = false;
  // Whether the selection was made by the user (drag, long-press, keyboard) or set by a script
  // (Yomitan selects the word it looked up): only the user's own selection is Enrich's
  // sentence. The shared popup watch decides, by the rule it uses for lookups.
  let selectionWatch: DictionaryPopupWatch | undefined;

  function closeAnkiNotice() {
    clearTimeout(ankiNoticeTimer);
    ankiNotice = '';
  }

  /** Runs `task` after any Enrich in progress (by the button or by itself). */
  function ankiExclusive(task: () => Promise<void>): Promise<void> {
    const run = ankiQueue.then(task, task);
    ankiQueue = run.catch(() => undefined);
    return run;
  }

  function showAnkiOutcome(outcomes: ReaderEnrichOutcome[]) {
    ankiNotice = outcomes.map((o) => o.message).join(' ');
    // The rows are shown only while the notice still says this (any other message replaces them).
    ankiRowsFor = ankiNotice;
    ankiRows = outcomes.filter((o) => o.lines?.length);
    ankiNoticeSetup = outcomes.some((o) => o.unmapped);

    // The card was updated: the message closes by itself (problems stay until closed).
    const seconds = Number($ankiNoticeSeconds$) || 0;

    if (outcomes.every((o) => o.ok && !o.unmapped) && seconds > 0) {
      ankiNoticeTimer = setTimeout(closeAnkiNotice, seconds * 1000);
    }
  }

  // WP15c: whispersync's audio comes from the book's linked audiobook, and its position,
  // saved subtitles and saved match sync through the library server (not the old sync).
  // AudioBookMenu mounts once the open book's first sync is done (at most the library
  // request time); reading never waits for it.
  let whispersync: ReaderWhispersync | undefined;
  let whispersyncReady = false;
  let whispersyncNotice = false;
  let stopWhispersyncWatch: (() => void) | undefined;
  // "Hide the Audiobook section for books in these libraries or with these tags" (2026-12-04):
  // the Audiobook menu isn't mounted for such a book without a linked audiobook or audio on
  // this device. Its facts are read only while the setting lists something; until they are
  // known the menu waits (no flash), and whatever can't be read shows the menu.
  let whispersyncFacts: WhispersyncHideFacts | null = null;
  let whispersyncFactsFor: ReaderWhispersync | undefined;
  $: hideListed = hideForListsSomething($audiobookHideFor$);
  // The setting filled in while a book is open. (A newly opened book starts its read in
  // setUpWhispersync: this statement runs before that one and isn't run again in the same update.)
  $: if (hideListed) loadWhispersyncFacts(whispersync);
  $: whispersyncHidden =
    hideListed &&
    (whispersyncFacts === null ||
      hideAudiobook(whispersyncFacts.book, $audiobookHideFor$, whispersyncFacts));

  function loadWhispersyncFacts(ws: ReaderWhispersync | undefined) {
    if (!ws || whispersyncFactsFor === ws) return;
    whispersyncFactsFor = ws;
    void ws.hideFacts().then((facts) => {
      if (whispersync === ws) whispersyncFacts = facts;
    });
  }

  $: if ($rawBookData$ && readerDb && whispersync?.localId !== $rawBookData$.id) {
    setUpWhispersync($rawBookData$.id, $rawBookData$.title, readerDb);
  }

  function setUpWhispersync(
    localId: number,
    title: string,
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    db: IDBPDatabase<any>
  ) {
    stopWhispersyncWatch?.();
    whispersyncReady = false;
    whispersyncNotice = false;
    whispersyncFacts = null;
    whispersyncFactsFor = undefined;
    const ws = createReaderWhispersync({
      localId,
      title,
      db,
      leave: (route) => void leaveReader(route, false)
    });
    whispersync = ws;
    if (hideForListsSomething(audiobookHideFor$.getValue())) loadWhispersyncFacts(ws);
    let mounted = false;
    void withinRequestTime(ws.ready, null).then(() => {
      if (whispersync !== ws) return;
      whispersyncReady = true;
      mounted = true;
    });
    void ws.ready.then((changed) => {
      if (whispersync !== ws || !changed) return;
      // The page already shows the book's old text, so a newer match always needs a
      // reload; position and subtitles only when they came after whispersync loaded.
      if (changed.match || (mounted && (changed.position || changed.subtitles))) {
        whispersyncNotice = true;
      }
    });
    stopWhispersyncWatch = ws.watch(() => {
      if (whispersync === ws) whispersyncNotice = true;
    });
  }

  /** The notice's Reload: the book opens again at the page showing now (not saved). */
  function reloadForWhispersync() {
    if ($rawBookData$) keepPlaceForReload(tabStorage(), $rawBookData$.id, exploredCharCount);
    window.location.reload();
  }
  let exploredCharCount = 0;
  let bookCharCount = 0;
  let autoScroller: AutoScroller | undefined;
  let bookmarkManager: BookmarkManager | undefined;
  let pageManager: PageManager | undefined;
  let bookmarkData: Promise<BooksDbBookmarkData | undefined> = Promise.resolve(undefined);
  let customReadingPointTop = -2;
  let customReadingPointLeft = -2;
  let customReadingPoint = $verticalMode$
    ? $verticalCustomReadingPosition$
    : $horizontalCustomReadingPosition$;
  let customReadingPointScrollOffset = 0;
  let customReadingPointRange: Range | undefined;
  let lastSelectedRange: Range | undefined;
  let lastSelectedRangeWasEmpty = true;
  /** When the selection last changed to some text (ms), for Enrich's sentence choice. */
  let lastSelectedAt = 0;
  /** That selection was made by the user (not set by a script such as Yomitan). */
  let lastSelectedByUser = false;
  let isSelectingCustomReadingPoint = false;
  let showCustomReadingPoint = false;
  let localStorageHandler: BrowserStorageHandler;
  let storedExploredCharacter = 0;
  let hasBookmarkData = false;
  let blockDataUpdates = false;
  let trackerElm: BookReadingTracker;
  let showTrackerIcon = false;
  let autoStartGate: AutoStartGate | undefined;
  /** WP8a: detects the first real page turn for the book's status (independent of the tracker). */
  let statusGate: AutoStartGate | undefined;
  /** WP8a: the open book's catalog id (only catalog books have a status), once known. */
  let stateBookId: string | null = null;
  /**
   * English library part G: this book's words when its language (as the reader opened it, or as
   * you marked it since) counts in words, with words ÷ characters (Q14b). Places stay in
   * characters; only the figures shown change.
   */
  $: readerWords = readerWordsOf(
    countedBook,
    bookLanguage?.bookId ?? stateBookId,
    bookLanguage?.language,
    $wordCountLanguages$,
    bookCharCount
  );
  /** The words of a book whose copy had none, counted as it was opened or marked. */
  let countedWords: { id: number; words: number } | undefined;
  $: countedBook =
    $rawBookData$ && countedWords?.id === $rawBookData$.id
      ? { ...$rawBookData$, words: countedWords.words }
      : $rawBookData$;
  $: if (
    $rawBookData$ &&
    countedWords?.id !== $rawBookData$.id &&
    needsWords($rawBookData$, bookLanguage?.language, $wordCountLanguages$)
  ) {
    void countWords($rawBookData$.id);
  }
  async function countWords(id: number) {
    const words = await countWordsOf(id);
    if (words !== undefined && $rawBookData$?.id === id) countedWords = { id, words };
  }
  let startOverNotice = '';
  /** WP11c: one line after opening at a highlight that couldn't be placed (tap to close). */
  let openNotice = '';
  let stopStartOverWatch: (() => void) | undefined;
  let wasTrackerPaused = true;
  let frozenPosition = -1;
  let skipFirstFreezeChange = false;
  let bookCompleted = false;
  let confettiWidthModifier = 36;
  let confettiMaxRuns = 0;
  let showReaderImageGallery = false;
  let dismissDialogs = true;
  let syncedResolver: () => void;

  const syncedPromise = new Promise<void>((resolver) => {
    syncedResolver = resolver;
  });
  const queuedReaderImageGalleryPictures = new Map<string, boolean>();
  /**
   * WP10e: the layout settings the reader is mounted with. They change only together with a
   * remount (remountReader), after the current place has been taken, so the reader never
   * re-lays itself out at a different place first.
   */
  interface ReaderLayout {
    viewMode: ViewMode;
    writingMode: string;
    firstDimensionMargin: number;
    secondDimensionMaxValue: number;
    pageColumns: number;
    hideFurigana: boolean;
    furiganaStyle: ReturnType<typeof furiganaStyle$.getValue>;
    verticalTextOrientation: string;
    kerning: boolean;
    vpal: boolean;
  }

  function currentLayout(): ReaderLayout {
    return {
      viewMode: viewMode$.getValue(),
      writingMode: writingMode$.getValue(),
      firstDimensionMargin: firstDimensionMargin$.getValue(),
      secondDimensionMaxValue: secondDimensionMaxValue$.getValue(),
      pageColumns: pageColumns$.getValue(),
      hideFurigana: hideFurigana$.getValue(),
      furiganaStyle: furiganaStyle$.getValue(),
      verticalTextOrientation: verticalTextOrientation$.getValue(),
      kerning: enableVerticalFontKerning$.getValue(),
      vpal: enableFontVPAL$.getValue()
    };
  }

  let readerLayout = currentLayout();

  /** The writing mode of the mounted reader (also set on the root element). */
  const readerWritingMode$ = new BehaviorSubject(readerLayout.writingMode);

  $: readerVertical = readerLayout.writingMode === 'vertical-rl';

  $: fontFeatureSettings = [readerLayout.kerning && '"vkrn"', readerLayout.vpal && '"vpal"']
    .filter((f) => !!f && readerVertical)
    .join(', ');

  $: verticalTextOrientation = readerVertical ? readerLayout.verticalTextOrientation : '';

  /** The open book's language, how it was decided and what it is shown with. */
  let bookLanguage: OpenedLanguage | undefined;

  /** The text settings the page is laid out with. */
  const currentText = () =>
    JSON.stringify(
      [
        fontSize$,
        lineHeight$,
        fontFamilyGroupOne$,
        fontFamilyGroupTwo$,
        textIndentation$,
        textMarginValue$
      ].map((setting) => setting.getValue())
    );
  let laidOutText = currentText();

  /** The reader starts with the settings of the book's language, known only once it is read. */
  function layOutForBook() {
    laidOutText = currentText();

    const next = currentLayout();

    if (JSON.stringify(next) === JSON.stringify(readerLayout)) return;

    readerLayout = next;
    readerWritingMode$.next(next.writingMode);
  }

  const bookId$ = iffBrowser(() => readableToObservable(page)).pipe(
    map((pageObj) => Number(pageObj.url.searchParams.get('id'))),
    shareReplay({ refCount: true, bufferSize: 1 })
  );

  const rawBookData$ = bookId$.pipe(
    switchMap(async (id) => {
      let bookData: BooksDbBookData | undefined;

      try {
        localStorageHandler = getBrowserStorageHandler(window);
        // Season 2: a changed library file isn't put into the book while it is open here.
        setOpenInReader(id);

        localStorageHandler.startContext({ id, title: '' });
        bookData = await localStorageHandler.getBook();

        if (!bookData) {
          return bookData;
        }

        const currentContext = {
          id: bookData.id,
          title: bookData.title,
          imagePath: bookData.coverImage
        };

        localStorageHandler.startContext(currentContext);

        // WP15e: books are read from this device's copy only (the old sync, which could
        // fetch a placeholder's text from elsewhere, is gone). A placeholder opens from
        // the Library, which fills it with the library copy.
        if (!bookData.elementHtml) {
          throw new Error("This book's text is not on this device. Open it from the Library.");
        }

        bookData.lastBookOpen = new Date().getTime();

        // Worked out while the date is saved (it never rejects), so opening doesn't wait for it.
        const openedLanguage = openBookLanguage(bookData);
        await localStorageHandler.updateLastRead(bookData);
        // WP7b: remember the book for "Opening the app: Last book", whatever page opened it.
        database.putLastItem(bookData.id).catch(() => {});

        // The look settings of the book's language, before anything of it is shown.
        bookLanguage = await openedLanguage;
        useLook(lookOfBook(bookLanguage));
        document.documentElement.lang = bookLanguage.lang;
        layOutForBook();
      } catch (error: any) {
        const message = `Error loading book: ${error.message}`;

        logger.warn(message);

        dialogManager.dialogs$.next([
          {
            component: MessageDialog,
            props: {
              title: 'Load Error',
              message
            }
          }
        ]);
        return undefined;
      } finally {
        syncedResolver();

        showSpinner = false;
      }

      return bookData;
    }),
    share()
  );

  const leaveIfBookMissing$ = rawBookData$.pipe(
    tap((data) => {
      if (!data) {
        goto(`${pagePath}${mergeEntries.LIBRARY.routeId}`);
      }
    }),
    reduceToEmptyString()
  );

  const initBookmarkData$ = rawBookData$.pipe(
    tap((rawBookData) => {
      if (!rawBookData) return;
      bookmarkData = database.getBookmark(rawBookData.id);
    }),
    reduceToEmptyString()
  );

  /** WP10e: the view mode the book is formatted for (paginated and continuous differ). */
  const formatViewMode$ = new BehaviorSubject<ViewMode>(readerLayout.viewMode);

  const bookData$ = combineLatest([rawBookData$, formatViewMode$]).pipe(
    switchMap(([rawBookData, formatViewMode]) => {
      if (!rawBookData) return EMPTY;

      sectionList$.next(rawBookData.sections || []);

      return loadBookData(
        rawBookData,
        '.book-content',
        document,
        formatViewMode === ViewMode.Paginated,
        $hideSpoilerImageMode$
      );
    }),
    shareReplay({ refCount: true, bufferSize: 1 })
  );

  const resize$ = iffBrowser(() =>
    visualViewport ? fromEvent(visualViewport, 'resize') : of()
  ).pipe(share());

  // The on-screen keyboard makes the visible area shorter: the book keeps its size while a
  // text box is focused on a touch device (on-screen-keyboard.ts), so it doesn't re-lay out.
  const containerViewportSize$ = resize$.pipe(
    startWith(0),
    map(() => ({ width: visualViewport?.width || 0, height: visualViewport?.height || 0 })),
    scan(
      (prev: ViewSize | undefined, current) =>
        nextReaderSize(prev, current, keyboardMayBeOpen(window)),
      undefined
    ),
    filter((size): size is ViewSize => !!size),
    shareReplay({ refCount: true, bufferSize: 1 }),
    takeWhenBrowser()
  );

  const containerViewportWidth$ = containerViewportSize$.pipe(
    map((size) => size.width),
    distinctUntilChanged()
  );

  const containerViewportHeight$ = containerViewportSize$.pipe(
    map((size) => size.height),
    distinctUntilChanged()
  );

  // WP10d: E-ink mode shows the book in pure black on white, whatever the theme.
  const themeOption$ = combineLatest([theme$, einkMode$]).pipe(
    map(([theme, eink]) => {
      if (eink) {
        return EINK_THEME_OPTION;
      }

      const custom = $customThemes$[theme];

      return (
        availableThemes.get(theme) ||
        (custom ? themeColors(custom) : undefined) ||
        availableThemes.get('light-theme')
      );
    }),
    filter((o): o is NonNullable<typeof o> => !!o),
    takeWhenBrowser()
  );

  const backgroundColor$ = themeOption$.pipe(map((o) => o.backgroundColor));

  const collectReaderImageGallerySpoilerToggles$ = toggleImageGalleryPictureSpoiler$.pipe(
    tap((readerImageGalleryPicture) => {
      queuedReaderImageGalleryPictures.set(
        readerImageGalleryPicture.url,
        readerImageGalleryPicture.unspoilered
      );

      updateImageGalleryPictureSpoilers$.next();
    }),
    reduceToEmptyString()
  );

  const handleUpdateImageGalleryPictureSpoilers$ = updateImageGalleryPictureSpoilers$.pipe(
    debounceTime(250),
    tap(() => {
      $readerImageGalleryPictures$ = $readerImageGalleryPictures$.map((galleryPicture) => {
        const picture = galleryPicture;

        if (queuedReaderImageGalleryPictures.has(picture.url)) {
          picture.unspoilered = queuedReaderImageGalleryPictures.get(picture.url)!;
        }

        return picture;
      });

      queuedReaderImageGalleryPictures.clear();
    }),
    reduceToEmptyString()
  );

  const backgroundStyleName = 'background-color';
  const setBackgroundColor$ = backgroundColor$.pipe(
    tapDom(
      () => document.body,
      (backgroundColor, body) => body.style.setProperty(backgroundStyleName, backgroundColor),
      (body) => body.style.removeProperty(backgroundStyleName)
    ),
    reduceToEmptyString(),
    takeWhenBrowser()
  );

  const writingModeStyleName = 'writing-mode';
  const setWritingMode$ = readerWritingMode$.pipe(
    tapDom(
      () => document.documentElement,
      (writingMode, documentElement) =>
        documentElement.style.setProperty(writingModeStyleName, writingMode),
      (documentElement) => documentElement.style.removeProperty(writingModeStyleName)
    ),
    reduceToEmptyString(),
    takeWhenBrowser()
  );

  const sectionData$ = iffBrowser(() => sectionProgress$).pipe(
    map((sectionProgress) => [...sectionProgress.values()])
  );

  const textSelector$ = iffBrowser(() => fromEvent(document, 'selectionchange')).pipe(
    debounceTime(200),
    tap(() => {
      const currentSelected = window.getSelection()?.toString() || '';

      if (!currentSelected && lastSelectedRangeWasEmpty) {
        lastSelectedRange = undefined;
      } else if (currentSelected) {
        lastSelectedRange = window.getSelection()?.getRangeAt(0);
        lastSelectedRangeWasEmpty = false;
        lastSelectedAt = Date.now();
        lastSelectedByUser = selectionWatch?.selectionByUser ?? false;
      } else {
        lastSelectedRangeWasEmpty = true;
      }
    }),
    reduceToEmptyString()
  );

  // Auto-start on the first page turn. The first position report and page changes
  // while the book settles (position restore, layout) only extend the settle period
  // of trackerAutostartTime seconds (see AutoStartGate).
  const autoStartTracker$ = iffBrowser(() =>
    $statisticsEnabled$ && $trackerAutostartTime$ > 0
      ? defer(() => {
          autoStartGate = new AutoStartGate($trackerAutostartTime$ * 1000);

          return fromEvent<CustomEvent>(document, PAGE_CHANGE);
        })
      : NEVER
  ).pipe(
    filter(isAutoStartPageTurn),
    take(1),
    tap(() => {
      wasTrackerPaused = false;
      isTrackerPaused$.next(wasTrackerPaused);
    }),
    reduceToEmptyString()
  );

  // WP8a: Unread becomes Reading on the first real page turn. Same settling rule
  // as the tracker's auto-start (position restore and layout are not page
  // turns), with its own per-device settle time; works with statistics off.
  const firstPageTurnStatus$ = iffBrowser(() =>
    defer(() => {
      statusGate = new AutoStartGate(
        Math.max(1, (Number($readingStatusSettleSeconds$) || 0) * 1000)
      );

      return fromEvent<CustomEvent>(document, PAGE_CHANGE);
    })
  ).pipe(
    filter(isFirstStatusPageTurn),
    take(1),
    tap(() => {
      if (!$rawBookData$) return;
      const { id, title } = $rawBookData$;
      import('$lib/sync/sync-service')
        .then(({ noteReaderFirstPageTurn }) => noteReaderFirstPageTurn(id, title))
        .catch(() => {});
    }),
    reduceToEmptyString()
  );

  $: if ($tocIsOpen$) {
    autoScroller?.off();
  }

  $: if (browser && bookCharCount) {
    document.dispatchEvent(new CustomEvent(PAGE_CHANGE, { detail: { exploredCharCount } }));
  }

  $: if (browser) {
    document.dispatchEvent(new CustomEvent(PAGE_CHANGE, { detail: { bookCharCount } }));
  }

  $: if (showCustomReadingPoint) {
    pauseTracker();

    pulseElement(customReadingPointRange?.endContainer?.parentElement, 'add', 1);

    fromEvent(document, 'click')
      .pipe(skip(1), take(1))
      .subscribe(() => {
        showCustomReadingPoint = false;
        pulseElement(customReadingPointRange?.endContainer?.parentElement, 'remove', 1);
        restartTrackerAfterCharacterChangeOrTime(1);
      });
  }

  $: if (frozenPosition !== -1 && exploredCharCount >= frozenPosition) {
    if (skipFirstFreezeChange) {
      skipFirstFreezeChange = false;
    } else {
      frozenPosition = -1;
    }
  }

  $: isPaginated = readerLayout.viewMode === ViewMode.Paginated;

  $: firstDimensionMargin =
    browser && $enableTapEdgeToFlip$ && isPaginated && readerVertical
      ? limitToRange(
          convertRemToPixels(window, 0.5),
          window.innerWidth,
          readerLayout.firstDimensionMargin
        )
      : (readerLayout.firstDimensionMargin ?? 0);

  $: tapButtonHeight = `calc(100% - ${showHeader ? 5 : 4}rem)`;

  $: tapButtonTop = `${showHeader ? 3 : 2}rem`;

  $: footerChapterProgress = getCurrentChapterProgress($sectionData$, readerWords?.ratio);
  $: [chapterFigure, chapterRest] = footerChapterProgress.split(' words') as [string, string?];

  // WP12c: time left in the bottom bar (opt-in per device), redone after page changes only.
  let timeLeftText = '';
  let timeLeftTimer: ReturnType<typeof setTimeout> | undefined;

  $: scheduleTimeLeft($bottomBarTimeLeft$, exploredCharCount, bookCharCount);

  // Season 2 §9: the on-track dot (opt-in per device). Recomputed after stats records
  // change (each tracker flush, each pull), when the tab returns, when its settings change
  // and when the day changes; the DOM changes only when the state or the card text changes.
  let onTrackState: OnTrackDotState | null = null;
  let onTrackLines: { title: string; text: string }[] = [];
  let onTrackNote = '';
  let onTrackOpen = false;
  let onTrackTimer: ReturnType<typeof setTimeout> | undefined;
  let onTrackDayTimer: ReturnType<typeof setInterval> | undefined;
  let onTrackDayKey = '';
  let onTrackOff: (() => void) | undefined;
  let onTrackRun = 0;

  $: onTrackActive = browser && $onTrackDot$ && $statisticsEnabled$;
  $: setUpOnTrack(onTrackActive);
  $: if (onTrackActive) {
    scheduleOnTrack(
      $onTrackDotRule$,
      $statsWeekStart$,
      $speedGoalMinMinutes$,
      $startDayHoursForTracker$,
      stateBookId
    );
  }
  $: if ($zenMode$) onTrackOpen = false;

  $: if ($bookData$) {
    tick().then(() => {
      bookContentEl = document.querySelector<HTMLDivElement>('.book-content');
    });
  }

  $: bookmarkData.then((data) => {
    hasBookmarkData = !!data;
    storedExploredCharacter = data?.exploredCharCount || 0;
  });

  /** Experimental Code - May be removed any time without warning */

  $: if (browser) {
    document.dispatchEvent(new CustomEvent(SKIPKEYLISTENER, { detail: $skipKeyDownListener$ }));
  }

  onMount(() => document.addEventListener('ttu-action', handleAction, false));

  onMount(() => {
    // WP10b: a TOC visit is one jump, from the place where the TOC was opened.
    let isTocOpen = false;
    const tocOpen = tocIsOpen$.subscribe((open) => {
      isTocOpen = open;
      tocOrigin = open ? exploredCharCount : undefined;
    });
    const tocJump = nextChapter$.subscribe(() => {
      // N/M chapter keys also use nextChapter$, but only while the TOC is closed.
      if (isTocOpen && tocOrigin !== undefined) {
        recordJump(tocOrigin);
        tocOrigin = undefined;
      }
    });
    const bookChange = bookId$.subscribe(() => {
      jumpHistory.clear();
      refreshJumpHistory();
      searchState = { query: '', results: [], more: false, searched: false };
      searchIndex = undefined;
      clearSearchMark?.();
      stopHighlights();
      returnMarker.clear();
      refreshReturnMarker();
    });

    return () => {
      tocOpen.unsubscribe();
      tocJump.unsubscribe();
      bookChange.unsubscribe();
      clearSearchMark?.();
      stopHighlights();
    };
  });

  onMount(() => {
    if (!browser) return;
    let stopped = false;
    import('$lib/anki/lookup-capture')
      .then(({ LookupCapture }) => {
        if (stopped) return;
        lookupCapture = new LookupCapture(
          document,
          {
            root: () => document.querySelector('.book-content'),
            base: () => bookmarkManager?.sectionStartCount?.() ?? 0
          },
          (message) => logger.warn(message)
        );
        lookupCapture.start();
        startAutoEnrich();
      })
      .catch((error) => logger.warn(`Anki: lookups not recorded: ${error?.message ?? error}`));
    // Who made the selection (lib/dictionary/popup-watch.ts); passive, never in reading's way.
    const popups = sharedPopupWatch(document, (message) => logger.warn(message));
    selectionWatch = popups.watch;
    // Shown again (e.g. back from Anki): check for new cards at once.
    const onVisible = () => {
      if (document.visibilityState === 'visible' && ankiAutoEnrich$.getValue()) {
        void autoEnricher?.check();
      }
    };
    document.addEventListener('visibilitychange', onVisible);
    // bookId$ repeats on every page-store update; only another book forgets the lookup.
    let lookupBook: number | undefined;
    const bookChange = bookId$.subscribe((id) => {
      if (lookupBook !== undefined && id !== lookupBook) {
        lookupCapture?.reset();
        autoEnricher?.reset();
      }
      lookupBook = id;
    });
    // Loaded once the setting is on (also when it arrives from another device meanwhile).
    let autoLoading = false;
    const startAutoEnrich = () => {
      if (stopped || autoLoading || autoEnricher || !lookupCapture || !ankiAutoEnrich$.getValue()) {
        return;
      }

      autoLoading = true;
      const capture = lookupCapture;
      import('$lib/anki/reader-auto-enrich')
        .then(({ createReaderAutoEnricher }) => {
          if (stopped) return;
          autoEnricher = createReaderAutoEnricher({
            exclusive: ankiExclusive,
            enrich: autoEnrichCards,
            place: (text) => capture.findSentence(text, exploredCharCount),
            log: (message) => logger.info(message)
          });
          autoEnricher.start();
        })
        .catch((error) => logger.warn(`Anki: automatic enrichment off: ${error?.message ?? error}`))
        .finally(() => {
          autoLoading = false;
        });
    };
    const autoSetting = ankiAutoEnrich$.subscribe((on) => {
      // Switched on again: only cards made from now on.
      if (on) autoEnricher?.reset();
      startAutoEnrich();
    });

    return () => {
      stopped = true;
      bookChange.unsubscribe();
      autoSetting.unsubscribe();
      selectionWatch = undefined;
      popups.release();
      document.removeEventListener('visibilitychange', onVisible);
      autoEnricher?.stop();
      lookupCapture?.stop();
      clearTimeout(ankiNoticeTimer);
    };
  });

  /**
   * What Enrich may take the card's sentence from (decided once the card is known, see
   * lib/anki/sentence-choice.ts): the selection, the last lookup the reader saw, and the
   * card's own sentence placed in the book.
   */
  function ankiSentenceCandidates(): Pick<
    ReaderEnrichContext,
    'selection' | 'lookup' | 'placeCardSentence'
  > {
    const capture = lookupCapture;
    const near = exploredCharCount;

    if (!capture) {
      return { selection: null, lookup: null, placeCardSentence: () => null };
    }

    const selection = window.getSelection();
    const range =
      selection && selection.rangeCount && !selection.isCollapsed
        ? selection.getRangeAt(0)
        : lastSelectedRange?.startContainer.isConnected && !lastSelectedRange.collapsed
          ? lastSelectedRange
          : undefined;

    return {
      selection: range
        ? {
            at: lastSelectedAt,
            byUser: lastSelectedByUser && !capture.isLookupSelection(range),
            sentence: () => capture.selectionSentence(range)
          }
        : null,
      lookup: capture.lastLookup,
      placeCardSentence: (text) => capture.findSentence(text, near)
    };
  }

  async function enrichAnkiCard() {
    showHeader = false;

    const book = $rawBookData$;

    if (ankiTapQueued || !book) {
      return;
    }

    // What the tap means is taken now; an automatic run in progress finishes first.
    ankiTapQueued = true;
    const context = {
      localId: book.id,
      localTitle: book.title,
      coverImage: book.coverImage,
      ...ankiSentenceCandidates(),
      readingPosition: exploredCharCount,
      bookCharacters: bookCharCount
    };

    try {
      await ankiExclusive(async () => {
        ankiBusy = true;
        ankiNoticeSetup = false;
        clearTimeout(ankiNoticeTimer);
        ankiNotice = 'Sending to Anki…';

        try {
          const { enrichFromReader } = await import('$lib/anki/reader-enrich');
          const outcome = await enrichFromReader(context);
          // Enriched by hand: never enriched by itself afterwards.
          autoEnricher?.markHandled(outcome.noteId);
          showAnkiOutcome([outcome]);
        } catch (error) {
          ankiNotice = (await staleBuild(version, base).check(error))
            ? `Could not enrich the card: the app was updated. Reload the page, then enrich it again.`
            : `Could not enrich the card: ${(error as Error)?.message ?? error}`;
          logger.warn(`Anki: ${ankiNotice}`);
        } finally {
          ankiBusy = false;
        }
      });
    } finally {
      ankiTapQueued = false;
    }
  }

  /** Phase 8: cards just made with Yomitan (in the queue, oldest first, one banner). */
  async function autoEnrichCards(cards: NewCard[]) {
    const book = $rawBookData$;

    if (!book || !cards.length) return;

    ankiBusy = true;
    ankiNoticeSetup = false;
    clearTimeout(ankiNoticeTimer);
    ankiNotice = 'Sending to Anki…';

    try {
      const { enrichFromReader } = await import('$lib/anki/reader-enrich');
      const outcomes: ReaderEnrichOutcome[] = [];

      for (const { note, sentence } of cards) {
        outcomes.push(
          await enrichFromReader(
            {
              localId: book.id,
              localTitle: book.title,
              coverImage: book.coverImage,
              // The card's own sentence, already placed in the book.
              selection: null,
              lookup: null,
              placeCardSentence: () => sentence,
              readingPosition: exploredCharCount,
              bookCharacters: bookCharCount
            },
            note
          )
        );
      }

      showAnkiOutcome(outcomes);
    } catch (error) {
      ankiNotice = (await staleBuild(version, base).check(error))
        ? `Could not enrich the new card: the app was updated. Reload the page, then enrich it again.`
        : `Could not enrich the new card: ${(error as Error)?.message ?? error}`;
      logger.warn(`Anki: ${ankiNotice}`);
    } finally {
      ankiBusy = false;
    }
  }

  onMount(() => {
    // WP10a: two-finger tap (Zen mode) and mouse-drag page turns. Document level, so both
    // reader modes get them; capture phase and passive, so nothing else is held up.
    const options = { capture: true, passive: true };
    document.addEventListener('pointerdown', onReaderPointerDown, options);
    document.addEventListener('pointermove', onReaderPointerMove, options);
    document.addEventListener('pointerup', onReaderPointerUp, options);
    document.addEventListener('pointercancel', onReaderPointerCancel, options);
    window.addEventListener('click', swallowGestureClick, true);
    document.addEventListener('selectstart', blockOffTextSelection, true);
    // Fix of 2026-11-16: an element another extension adds to <body> (Yomitan's popup host)
    // must not open a line beside the book and widen the page (see app.scss).
    document.body.classList.add('ttu-reader-body');

    return () => {
      document.body.classList.remove('ttu-reader-body');
      document.removeEventListener('selectstart', blockOffTextSelection, true);
      document.removeEventListener('pointerdown', onReaderPointerDown, options);
      document.removeEventListener('pointermove', onReaderPointerMove, options);
      document.removeEventListener('pointerup', onReaderPointerUp, options);
      document.removeEventListener('pointercancel', onReaderPointerCancel, options);
      window.removeEventListener('click', swallowGestureClick, true);
    };
  });

  function handleAction({ detail }: any) {
    if (!detail.type) {
      return;
    }

    if (detail.type === 'dbVersion') {
      document.dispatchEvent(new CustomEvent(DB_VERSION, { detail: currentDbVersion }));
    } else if (detail.type === 'waitForSync') {
      syncedPromise.finally(() => document.dispatchEvent(new CustomEvent(SYNCED)));
    } else if (detail.type === 'skipKeyDownListener') {
      skipKeyDownListener$.next(detail.params.value);
    } else if (detail.type === 'sync' && detail.syncType === StorageDataType.AUDIOBOOK) {
      // WP15c: whispersync's position goes to the library server (not the old sync).
      whispersync?.onPositionSaved();
    } else if (detail.type === 'sync' && detail.syncType === StorageDataType.SUBTITLE) {
      whispersync?.onSubtitlesSaved();
    } else if (detail.type === 'syncAndReload') {
      // Dispatched by onSaveMatch after writing matched HTML to local IDB. Upload the
      // match before reloading so other devices get it without re-matching (WP15c).
      const upload = whispersync ? whispersync.onMatchSaved() : Promise.resolve();
      upload.finally(() => window.location.reload());
    }
  }
  /** Experimental Code - May be removed any time without warning */

  onDestroy(() => {
    setOpenInReader(null);
    if (browser) {
      document.removeEventListener('ttu-action', handleAction, false);
      document.documentElement.lang = 'ja';
    }

    readerImageGalleryPictures$.next([]);

    if (quoteCoverUrl?.startsWith('blob:')) {
      URL.revokeObjectURL(quoteCoverUrl);
    }

    stopPositionPrompt();
    stopStartOverWatch?.();
    stopPacerAutoScroll?.();
    destroyPacer();
    stopReadAloudAutoScroll?.();
    destroyReadAloud();
    stopOnTrack();

    if (dismissDialogs) {
      dialogManager.dialogs$.next([]);
    }
  });

  function handleUnload(event: BeforeUnloadEvent) {
    if ($confirmClose$ && storedExploredCharacter !== exploredCharCount) {
      event.preventDefault();
      // eslint-disable-next-line no-param-reassign
      return (event.returnValue = 'Are you sure you want to exit?');
    }

    return event;
  }

  function isFirstStatusPageTurn(event: CustomEvent) {
    try {
      return (
        typeof event.detail?.exploredCharCount === 'number' &&
        !!statusGate?.onPageChange(Date.now(), true)
      );
    } catch (error) {
      logger.warn(`Book state: ${(error as Error)?.message ?? error}`);
      return false;
    }
  }

  function isAutoStartPageTurn(event: CustomEvent) {
    try {
      if (typeof event.detail?.exploredCharCount !== 'number' || !autoStartGate) {
        return false;
      }

      return autoStartGate.onPageChange(Date.now(), $isTrackerPaused$);
    } catch ({ message }: any) {
      logger.error(`Error in tracker autostart: ${message}`);

      return false;
    }
  }

  function openTrackerMenu() {
    if (!$statisticsEnabled$) {
      return;
    }

    wasTrackerPaused = $isTrackerPaused$;
    isTrackerPaused$.next(true);
    isTrackerMenuOpen$.next(true);
  }

  /** Manual pause/resume (bottom-bar tap, keyboard). A manual pause never auto-resumes. */
  function toggleTrackerManually() {
    if (!$statisticsEnabled$) {
      return;
    }

    autoStartGate?.cancel();
    isTrackerPausedByIdle$.next(false);
    dialogManager.dialogs$.next([]);
    wasTrackerPaused = !$isTrackerPaused$;
    isTrackerPaused$.next(wasTrackerPaused);
  }

  // -------------------------------------------------------------------------
  // WP10b: jump history. Search, TOC, bookmark, Jump to Position and "Continue there"
  // record where they leave from; back/forward return there (in memory, per open book).

  const jumpHistory = new JumpHistory(() => jumpHistoryLimit$.getValue());

  let canJumpBack = false;

  let canJumpForward = false;

  /** Where the TOC was opened, until its first chapter jump is recorded. */
  let tocOrigin: number | undefined;

  function refreshJumpHistory() {
    canJumpBack = jumpHistory.canGoBack;
    canJumpForward = jumpHistory.canGoForward;
  }

  function recordJump(from = exploredCharCount) {
    try {
      jumpHistory.push(from);
      refreshJumpHistory();
      // WP11b: the first jump of an excursion keeps where you were reading.
      returnMarker.noteJump(from);
      refreshReturnMarker();
    } catch (error) {
      logger.warn(`Jump history: ${(error as Error)?.message ?? error}`);
    }
  }

  // -------------------------------------------------------------------------
  // WP11b: the return marker, "where you were reading" before the first jump. In memory for
  // the open book; cleared by returning there (the marker, or Back/Forward landing on it)
  // or by closing it. Shown in the notes panel and the reader menu, and in the bottom bar
  // when "Show Return Marker" is on (per device) while that place is not on screen.

  const returnMarker = new ReturnMarker();

  let returnMarkerPos: number | undefined;

  let returnMarkerOnScreen = false;

  function refreshReturnMarker() {
    returnMarkerPos = returnMarker.position;
    returnMarkerOnScreen =
      returnMarkerPos !== undefined &&
      readerHighlights?.isPositionOnScreen(returnMarkerPos) === true;
  }

  function returnToMarker() {
    showHeader = false;
    const target = returnMarker.position;

    if (target === undefined || !bookmarkManager || !getBookIdSync()) {
      return;
    }

    // Like Back after "Continue there": a jump that saves the place (unless Manual Save Place).
    jumpToPosition(target, { save: !$manualBookmark$, record: true });
    returnMarker.clear();
    refreshReturnMarker();
  }

  function clearReturnMarker() {
    returnMarker.clear();
    refreshReturnMarker();
  }

  onMount(() => {
    const pageChanges = fromEvent(document, PAGE_CHANGE)
      .pipe(debounceTime(300))
      .subscribe(() => {
        if (returnMarker.position !== undefined) refreshReturnMarker();
      });

    return () => pageChanges.unsubscribe();
  });

  // -------------------------------------------------------------------------
  // WP11b: named bookmarks. A bookmark keeps the page you are on under a name; making one
  // never saves the place or writes a position record.

  async function addBookmarkHere() {
    showHeader = false;
    const controller = readerHighlights;

    if (dialogManager.dialogs$.getValue().length || !controller || !$bookData$) {
      return;
    }

    if (!controller.bookId) {
      void openNotes('bookmarks');
      return;
    }

    const bookId = controller.bookId;
    const position = exploredCharCount;
    let place: ReturnType<typeof bookmarkPlaceAt>;
    let name = '';

    try {
      const index = getSearchIndex();
      place = bookmarkPlaceAt(index, position);
      name = defaultBookmarkName(index, position);
    } catch (error) {
      logger.warn(`Bookmarks: ${(error as Error)?.message ?? error}`);
      place = { pos: position, text: '', before: '', after: '' };
    }

    const chapter = chapterLabelAt(sectionList$.getValue(), position) ?? null;
    const placeLabel = [
      chapter ? `「${chapter}」` : '',
      bookCharCount ? `${((position / bookCharCount) * 100).toFixed(1)}%` : ''
    ]
      .filter(Boolean)
      .join(' · ');
    const wasPaused = $statisticsEnabled$ ? $isTrackerPaused$ : true;
    pauseTracker();
    const keysWereSkipped = $skipKeyDownListener$;
    skipKeyDownListener$.next(true);

    const answer = await new Promise<string | null>((resolver) => {
      dialogManager.dialogs$.next([
        {
          component: BookmarkNameDialog,
          props: { place: placeLabel, name: name || chapter || 'Bookmark', resolver }
        }
      ]);
    });

    skipKeyDownListener$.next(keysWereSkipped);

    if (answer) {
      try {
        const { notesApi } = await import('$lib/sync/sync-service');
        await notesApi().addBookmark(bookId, place, answer, chapter);
      } catch (error) {
        logger.warn(`Bookmarks: ${(error as Error)?.message ?? error}`);
      }
    }

    if ($statisticsEnabled$ && !wasPaused) {
      restartTrackerAfterCharacterChangeOrTime(1);
    }
  }

  /** Back or forward: the same jump as "Continue there" (saves the place, tracker untouched). */
  function goJumpHistory(direction: 'back' | 'forward') {
    showHeader = false;

    if (!bookmarkManager || !getBookIdSync()) {
      return;
    }

    const target =
      direction === 'back'
        ? jumpHistory.back(exploredCharCount)
        : jumpHistory.forward(exploredCharCount);
    refreshJumpHistory();

    if (target !== undefined) {
      jumpToPosition(target, { save: !$manualBookmark$, record: false });
      returnMarker.noteArrived(target);
      refreshReturnMarker();
    }
  }

  // -------------------------------------------------------------------------
  // WP10e: the appearance panel and live changes. Style changes (font, size, line height,
  // indentation, paragraph spacing, font features) re-measure the page in place; changes of
  // layout (view mode, writing, page margins, columns, furigana) reopen the reader in place
  // at the same character. Neither saves the place, prompts, or counts as reading.

  let showAppearance = false;

  let bookReaderRef:
    | { relayout(waitForFonts?: boolean): Promise<void>; holdPlace(): void }
    | undefined;

  /** Changes to remount the reader for; the view mode also formats the book again. */
  let readerKey = 0;

  let remountTarget: number | undefined;

  let remountTrackerWasRunning = false;

  /** The old reader's bookmark manager, to know when the new one has arrived. */
  let remountStaleManager: BookmarkManager | undefined;

  /** A view mode change waits for the book formatted for the new mode before reopening. */
  let awaitingBookHtml = false;

  let restoreAppearanceKeys: (() => void) | undefined;

  function openAppearance() {
    showHeader = false;

    if (showAppearance || dialogManager.dialogs$.getValue().length) {
      return;
    }

    const keysWereSkipped = $skipKeyDownListener$;
    skipKeyDownListener$.next(true);
    restoreAppearanceKeys = () => {
      restoreAppearanceKeys = undefined;
      skipKeyDownListener$.next(keysWereSkipped);
    };
    showAppearance = true;
  }

  function closeAppearance() {
    showAppearance = false;
    restoreAppearanceKeys?.();
  }

  /** The book's language window, over the Appearance panel it is opened from. */
  function openBookLanguageDialog() {
    const book = $rawBookData$;
    if (!bookLanguage || !book) return;

    dialogManager.dialogs$.next([
      {
        component: BookLanguageDialog,
        props: {
          title: book.title,
          opened: bookLanguage,
          onMark: async (language: string) => {
            if (!bookLanguage) throw new Error('The book was closed');
            await saveLanguageMark({ localId: book.id, bookId: bookLanguage.bookId }, language);
            const file = book.languageMissing ? undefined : book.language;
            const { overruled: _, ...before } = bookLanguage;
            bookLanguage = { ...before, language, from: 'mark', lang: pageLang(language, file) };
            document.documentElement.lang = bookLanguage.lang;
            useLook(lookOfBook(bookLanguage));
            return bookLanguage;
          },
          onShowWith: async (language: string | null) => {
            if (!bookLanguage) return;
            await saveShowWith({ localId: book.id, bookId: bookLanguage.bookId }, language);
            bookLanguage = { ...bookLanguage, showWith: language };
            // The reader reopens in place with the other settings, as when one is changed.
            useLook(lookOfBook(bookLanguage));
          }
        }
      }
    ]);
  }

  // The first book shown with other settings than Japanese's on this device: said once.
  let languageNote = '';

  $: if ($bookData$ && $bookLook$.language !== 'ja' && !languageLookNoted$.getValue()) {
    languageLookNoted$.next(true);
    languageNote = `Shown with ${languageLabel($bookLook$.language)} settings. Change them under Aa.`;
  }

  // -------------------------------------------------------------------------
  // Season 2 pacer (lib/components/book-reader/pacer). Off by default; its code is loaded
  // only when it is started, and nothing listens or paints until then. Painted with the
  // CSS Custom Highlight API (no DOM changes); its page turns are the reader's own, so the
  // tracker sees them like yours. Failures are logged and stop the pacer only.

  const PACER_IDLE_STATE: PacerState = {
    running: false,
    pausedFor: [],
    ended: false,
    failed: false
  };

  const pacerSupported =
    browser && !!(window as any).CSS?.highlights && typeof (window as any).Highlight === 'function';

  let pacer: Pacer | undefined;

  let pacerLoading: Promise<Pacer | undefined> | undefined;

  let pacerState: PacerState = PACER_IDLE_STATE;

  let showPacerPanel = false;

  let stopPacerLookups: (() => void) | undefined;

  let stopPacerAutoScroll: (() => void) | undefined;

  let pacerBookId: number | undefined;

  function pacerSettings(): PacerSettings {
    return {
      mode: $pacerMode$,
      // English library part G: a book counted in words goes at its words per minute.
      speed: engineSpeed(
        Number($pacerSpeed$),
        Number($pacerWordsPerMinute$),
        readerWords?.ratio ?? null
      ),
      turnPages: $pacerTurnPages$,
      keep: Number($pacerKeepBehind$),
      einkStep: $pacerEinkStep$ === 'line' ? 'line' : 'sentence',
      lookupResume: Number($pacerLookupResume$),
      idleMinutes: Number($pacerIdleMinutes$),
      textlessSeconds: Number($pacerTextlessPageSeconds$),
      eink: $einkMode$
    };
  }

  function loadPacer(): Promise<Pacer | undefined> {
    if (pacer) return Promise.resolve(pacer);

    pacerLoading ??= import('$lib/components/book-reader/pacer/pacer')
      .then(({ createPacer }) => {
        if (pacer) return pacer;
        if ($pacerMode$ === 'off' || !$rawBookData$) return undefined;

        const created = createPacer({
          page: {
            root: () => document.querySelector('.book-content'),
            base: () => bookmarkManager?.sectionStartCount?.() ?? 0,
            paginated: () => isPaginated,
            vertical: () => readerLayout.writingMode === 'vertical-rl'
          },
          host: {
            paginated: () => isPaginated,
            settings: pacerSettings,
            nextPage: () => pageManager?.nextPage(),
            onState: (state) => {
              pacerState = state;
            },
            warn: (message) => logger.warn(message)
          }
        });
        pacer = created;
        pacerBookId = $rawBookData$.id;
        return created;
      })
      .catch((error) => {
        logger.warn(`Pacer: ${(error as Error)?.message ?? error}`);
        return undefined;
      })
      .finally(() => {
        pacerLoading = undefined;
      });

    return pacerLoading;
  }

  function destroyPacer() {
    stopPacerLookups?.();
    stopPacerLookups = undefined;
    pacer?.destroy();
    pacer = undefined;
    pacerBookId = undefined;
    pacerState = PACER_IDLE_STATE;
  }

  async function togglePacer() {
    if ($pacerMode$ === 'off' || !pacerSupported) {
      openPacerPanel();
      return;
    }

    const loaded = await loadPacer();

    if (!loaded) return;

    if (!loaded.state().running) {
      autoScroller?.off();
    }

    loaded.toggle();
  }

  function openPacerPanel() {
    showHeader = false;

    if (showAppearance) {
      closeAppearance();
    }

    showPacerPanel = true;
  }

  /** The "Use my speed" figure: the same estimate as "Time left". */
  async function pacerSpeedEstimate() {
    if (!$rawBookData$) return null;

    const sync = await import('$lib/sync/sync-service');
    const bookId =
      stateBookId ?? (await sync.bookIdForLocalBook($rawBookData$.id, $rawBookData$.title));
    const entries = await sync.statsApi().allEntries();
    return speedEstimate(
      bookId ?? '',
      entries,
      Math.max(1, Number($timeLeftRecentMinutes$) || 60) * 60,
      Math.max(0, Number($timeLeftMinMinutes$) || 0) * 60,
      sameUnitAs(bookId)
    );
  }

  $: if (pacer && $pacerMode$ === 'off') {
    destroyPacer();
  }

  $: if (pacer && pacerBookId !== undefined && $rawBookData$?.id !== pacerBookId) {
    destroyPacer();
  }

  function refreshPacer(..._changed: unknown[]) {
    pacer?.refresh();
  }

  // Settings that change the painting (the speed is read on every frame).
  $: refreshPacer(
    pacer,
    $pacerMode$,
    $pacerKeepBehind$,
    $pacerEinkStep$,
    $einkMode$,
    $themeOption$
  );

  // Automatic pauses: a dialog or menu that has the keys (the Aa panel, whispersync's menus),
  // the TOC, the highlight bar. The Pacer panel itself doesn't pause it.
  $: pacer?.setPaused('dialog', !!$skipKeyDownListener$ || !!$tocIsOpen$);

  $: pacer?.setPaused('selection', $highlightBarState.mode !== 'hidden');

  $: if (pacer && lookupCapture && !stopPacerLookups) {
    const target = pacer;
    stopPacerLookups = lookupCapture.onLookup((_lookup, change) => target.lookup(change));
  }

  // Auto-scroll (continuous mode) and the pacer don't run together.
  $: {
    stopPacerAutoScroll?.();
    const subscription = autoScroller?.wasAutoScrollerEnabled$.subscribe((on) => {
      if (on) pacer?.pause();
    });
    stopPacerAutoScroll = () => subscription?.unsubscribe();
  }

  // -------------------------------------------------------------------------
  // Season 2 Phase 12 session 3: live read-aloud with the PC's voice (lib/read-aloud). Its
  // code is loaded on first use (the menu, the bottom-bar button, V); nothing listens, plays
  // or paints until then. The sentence is painted with the CSS Custom Highlight API like the
  // pacer; its page turns are the reader's own (the tracker counts them, as the pacer's). It
  // doesn't run together with the pacer or auto-scroll, and one audio plays at a time
  // (whispersync's own code is unchanged: read-aloud pauses when other audio starts).

  const READ_ALOUD_IDLE: ReadAloudView = {
    phase: 'idle',
    pausedFor: null,
    status: '',
    voice: null,
    voiceFrom: null,
    line: null,
    needsVoice: false
  };

  let readAloud: ReadAloudController | undefined;

  let readAloudFollow: ReadAloudFollow | undefined;

  let readAloudLoading: Promise<ReadAloudController | undefined> | undefined;

  let readAloudView: ReadAloudView = READ_ALOUD_IDLE;

  let readAloudFollowing = true;

  let showReadAloudPanel = false;

  let readAloudApi: LibraryApi | null = null;

  let readAloudBookId: string | null = null;

  let readAloudLocalId: number | undefined;

  let readAloudCoverUrl: string | undefined;

  let stopReadAloudWatch: (() => void) | undefined;

  $: readAloudActive = readAloudView.phase !== 'idle';

  /**
   * Reader toolbars session 1: the bottom bar's left side in this device's order. Each
   * button shows when its entry is shown AND its own condition holds (as before); read-aloud
   * also shows while it runs. The right side (progress, on-track dot) isn't part of it.
   */
  $: bottomBarEntries = resolveBottomBar($readerBottomBar$);

  $: readAloudPlaying =
    readAloudView.phase === 'playing' ||
    readAloudView.phase === 'waiting' ||
    readAloudView.phase === 'preparing';

  function loadReadAloud(): Promise<ReadAloudController | undefined> {
    if (readAloud) return Promise.resolve(readAloud);

    readAloudLoading ??= Promise.all([
      import('$lib/read-aloud/session'),
      import('$lib/read-aloud/follow'),
      import('$lib/read-aloud/script')
    ])
      .then(async ([{ ReadAloudController }, { ReadAloudFollow }, { ReadAloudScript }]) => {
        if (readAloud) return readAloud;
        const book = $rawBookData$;
        if (!book) return undefined;

        const connection = await getLibraryStore().getConnection();
        readAloudApi = connection
          ? new LibraryApi(
              connection.serverUrl,
              connection.token,
              Math.max(0, Number(libraryRequestTimeoutSeconds$.getValue()) || 0)
            )
          : null;
        const sync = await import('$lib/sync/sync-service');
        readAloudBookId = stateBookId ?? (await sync.bookIdForLocalBook(book.id, book.title));

        const follow = new ReadAloudFollow({
          page: {
            root: () => document.querySelector('.book-content'),
            base: () => bookmarkManager?.sectionStartCount?.() ?? 0,
            paginated: () => isPaginated,
            vertical: () => readerLayout.writingMode === 'vertical-rl'
          },
          nextPage: () => pageManager?.nextPage(),
          jump: (position) => jumpToPosition(position, { save: false, record: false }),
          eink: () => $einkMode$,
          onFollowChange: (following) => {
            readAloudFollowing = following;
          }
        });

        if (readAloudCoverUrl) URL.revokeObjectURL(readAloudCoverUrl);
        readAloudCoverUrl =
          book.coverImage instanceof Blob ? URL.createObjectURL(book.coverImage) : undefined;

        const created = new ReadAloudController({
          api: () => readAloudApi,
          bookId: () => readAloudBookId,
          language: () => bookLanguage?.language ?? 'ja',
          script: async (language) =>
            ReadAloudScript.build(
              book.elementHtml,
              book.sections ?? [],
              book.characters ?? 0,
              language
            ),
          pauses: () => currentPauses(),
          speed: () => usableSpeed($readAloudSpeed$),
          aheadSeconds: () => Math.max(10, Number($readAloudAheadSeconds$) || 60),
          lookupResume: () => Math.max(0, Number($readAloudLookupResume$) || 0),
          screenPosition: () => follow.screenPosition() ?? exploredCharCount,
          onLine: (line, progress) => {
            follow.show(line ? { position: line.position, end: line.end } : null, progress);
          },
          onView: (view) => {
            readAloudView = view;
          },
          media: () => ({
            title: book.title,
            artwork:
              readAloudCoverUrl ??
              (typeof book.coverImage === 'string' && book.coverImage ? book.coverImage : undefined)
          }),
          warn: (message) => logger.warn(message)
        });

        // The reader's page changes and scrolls: ours, or the user's (it stops following).
        const onMoved = () => follow.moved();
        const onVisible = () => {
          if (document.visibilityState === 'visible') follow.update();
        };
        // Your inputs: a page change after one of them is yours (it stops the following).
        const onInput = () => follow.noteInput();
        const inputs = ['keydown', 'wheel', 'touchstart', 'pointerdown'] as const;
        document.addEventListener(PAGE_CHANGE, onMoved);
        window.addEventListener('scroll', onMoved, { passive: true });
        document.addEventListener('visibilitychange', onVisible);
        for (const type of inputs) {
          document.addEventListener(type, onInput, { capture: true, passive: true });
        }
        const stopLookups = lookupCapture?.onLookup((_lookup, change) => created.lookup(change));
        stopReadAloudWatch = () => {
          document.removeEventListener(PAGE_CHANGE, onMoved);
          window.removeEventListener('scroll', onMoved);
          document.removeEventListener('visibilitychange', onVisible);
          for (const type of inputs) {
            document.removeEventListener(type, onInput, { capture: true });
          }
          stopLookups?.();
        };

        readAloud = created;
        readAloudFollow = follow;
        readAloudLocalId = book.id;
        readAloudFollowing = true;
        return created;
      })
      .catch((error) => {
        logger.warn(`Read-aloud: ${(error as Error)?.message ?? error}`);
        return undefined;
      })
      .finally(() => {
        readAloudLoading = undefined;
      });

    return readAloudLoading;
  }

  function destroyReadAloud() {
    stopReadAloudWatch?.();
    stopReadAloudWatch = undefined;
    readAloud?.destroy();
    readAloud = undefined;
    readAloudFollow?.destroy();
    readAloudFollow = undefined;
    readAloudLocalId = undefined;
    readAloudView = READ_ALOUD_IDLE;
    readAloudFollowing = true;
    if (readAloudCoverUrl) URL.revokeObjectURL(readAloudCoverUrl);
    readAloudCoverUrl = undefined;
  }

  /** The pacer and auto-scroll don't run together with read-aloud. */
  function readAloudTakesOver() {
    autoScroller?.off();
    if (pacer?.state().running) pacer.pause();
  }

  async function toggleReadAloud() {
    const loaded = await loadReadAloud();

    if (!loaded) {
      openReadAloudPanel();
      return;
    }

    if (!loaded.playing) readAloudTakesOver();
    await loaded.toggle();

    // Without a voice the panel shows the choice.
    if (readAloudView.needsVoice) openReadAloudPanel();
  }

  async function readAloudFromHere(position?: number) {
    const loaded = await loadReadAloud();

    if (!loaded) return;

    readAloudTakesOver();
    readAloudFollow?.back();
    await loaded.readFrom(position ?? readAloudFollow?.screenPosition() ?? exploredCharCount);
  }

  async function readAloudFromSelection() {
    const position = readerHighlights?.selectionStart();
    readerHighlights?.close();

    if (position === undefined) return;

    await readAloudFromHere(position);
  }

  function openReadAloudPanel() {
    showHeader = false;

    if (showAppearance) {
      closeAppearance();
    }

    showPacerPanel = false;
    showReadAloudPanel = true;
    void loadReadAloud();
  }

  // The speed applies at once, also while it reads.
  $: readAloud?.setSpeed(usableSpeed($readAloudSpeed$));

  // Another book opened in this page: read-aloud of the last one ends.
  $: if (readAloud && readAloudLocalId !== undefined && $rawBookData$?.id !== readAloudLocalId) {
    destroyReadAloud();
  }

  // The pacer started while read-aloud plays: read-aloud pauses.
  $: if (pacerState.running && readAloud?.playing) {
    readAloud.pause();
  }

  let stopReadAloudAutoScroll: (() => void) | undefined;

  // Auto-scroll turned on: read-aloud pauses.
  $: {
    stopReadAloudAutoScroll?.();
    const subscription = autoScroller?.wasAutoScrollerEnabled$.subscribe((on) => {
      if (on) readAloud?.pause();
    });
    stopReadAloudAutoScroll = () => subscription?.unsubscribe();
  }

  function noteLayoutSettling() {
    const now = Date.now();
    autoStartGate?.noteSettling(now);
    statusGate?.noteSettling(now);
  }

  const fontLanded$ = new Subject<void>();

  /** A look changed while the reader was reopening: it is laid out again afterwards. */
  let relayoutAfterRemount = false;

  async function relayoutInPlace(waitForFonts = true) {
    if (!bookReaderRef || remountTarget !== undefined) {
      relayoutAfterRemount = remountTarget !== undefined;
      return;
    }

    const wasRunning = $statisticsEnabled$ && !$isTrackerPaused$;
    const pacerAtStart = pacer;

    try {
      if (wasRunning) {
        pauseTracker();
      }

      pacerAtStart?.setPaused('layout', true);
      readAloudFollow?.hold(true);
      noteLayoutSettling();
      clearSearchMark?.();
      await bookReaderRef.relayout(waitForFonts);
      noteLayoutSettling();
    } catch (error) {
      logger.warn(`Appearance: ${(error as Error)?.message ?? error}`);
    } finally {
      if (wasRunning) {
        restartTrackerAfterCharacterChangeOrTime(500);
      }

      pacerAtStart?.setPaused('layout', false);
      readAloudFollow?.hold(false);
    }
  }

  function remountReader() {
    const next = currentLayout();

    if (
      !$bookData$ ||
      !bookmarkManager ||
      remountTarget !== undefined ||
      JSON.stringify(next) === JSON.stringify(readerLayout)
    ) {
      return;
    }

    remountTarget = exploredCharCount;
    remountStaleManager = bookmarkManager;
    remountTrackerWasRunning = $statisticsEnabled$ && !$isTrackerPaused$;

    if (remountTrackerWasRunning) {
      pauseTracker();
    }

    pacer?.setPaused('layout', true);
    readAloudFollow?.hold(true);
    noteLayoutSettling();
    clearSearchMark?.();
    // Whispersync holds the page element and its writing mode: it starts again with the new
    // page (as after coming back from Settings).
    bookContentEl = null;

    const applyLayout = () => {
      readerLayout = next;
      readerWritingMode$.next(next.writingMode);
      readerKey += 1;
    };

    if (next.viewMode !== readerLayout.viewMode) {
      awaitingBookHtml = true;
      bookData$.pipe(skip(1), take(1)).subscribe({
        next: () => {
          awaitingBookHtml = false;
          applyLayout();
        },
        error: (error) => {
          awaitingBookHtml = false;
          remountTarget = undefined;
          logger.warn(`Appearance: ${(error as Error)?.message ?? error}`);
          pacer?.setPaused('layout', false);
          readAloudFollow?.hold(false);

          if (remountTrackerWasRunning) {
            restartTrackerAfterCharacterChangeOrTime(1);
          }
        }
      });
      formatViewMode$.next(next.viewMode);
      return;
    }

    applyLayout();
  }

  async function finishRemount() {
    const target = remountTarget ?? 0;

    try {
      // The new reader's bookmark manager reaches this page through a binding, sometimes a
      // few frames after the reader reports its restore: wait for it (at most ~1 s).
      await tick();
      for (let i = 0; i < 60 && bookmarkManager === remountStaleManager; i++) {
        await new Promise((resolve) => requestAnimationFrame(resolve));
      }
      await new Promise((resolve) => requestAnimationFrame(resolve));
      remountTarget = undefined;
      remountStaleManager = undefined;
      bookContentEl = document.querySelector<HTMLDivElement>('.book-content');
      jumpToPosition(target, { save: false, record: false });

      // Safety net: if something moved the reader away again (a late restore), go back once.
      await pageSettled();
      if (Math.abs(exploredCharCount - target) > 3000) {
        jumpToPosition(target, { save: false, record: false });
      }
    } catch (error) {
      remountTarget = undefined;
      logger.warn(`Appearance: ${(error as Error)?.message ?? error}`);
    }

    if (remountTrackerWasRunning) {
      restartTrackerAfterCharacterChangeOrTime(1000);
    }

    pacer?.setPaused('layout', false);
    readAloudFollow?.hold(false);

    const relayoutToo = relayoutAfterRemount;
    relayoutAfterRemount = false;

    // Changed again while reopening: reopen once more for the latest settings.
    if (JSON.stringify(currentLayout()) !== JSON.stringify(readerLayout)) {
      setTimeout(remountReader, 500);
    } else if (relayoutToo) {
      void relayoutInPlace();
    }
  }

  onMount(() => {
    const changes = (...subjects: Observable<unknown>[]) =>
      merge(...subjects.map((s) => s.pipe(distinctUntilChanged(), skip(1)))).pipe(
        debounceTime(350)
      );

    const inPlace = changes(
      fontSize$,
      lineHeight$,
      fontFamilyGroupOne$,
      fontFamilyGroupTwo$,
      textIndentation$,
      textMarginValue$
    ).subscribe(() => {
      if (currentText() === laidOutText) return;
      laidOutText = currentText();
      // A changed page layout as well (another language's settings): it reopens with both.
      if (JSON.stringify(currentLayout()) === JSON.stringify(readerLayout)) void relayoutInPlace();
    });

    // WP13: a server font this book uses arrived after the page was laid out (its first
    // download on this device): lay out again in place, like a font change.
    const isFontInUse = (name: string) =>
      firstPositionRestored &&
      (name === fontFamilyGroupOne$.getValue() || name === fontFamilyGroupTwo$.getValue());
    // The place is taken just before the font changes the page.
    const fontArrived = merge(
      fontSwapsIn$.pipe(
        filter(isFontInUse),
        tap(() => bookReaderRef?.holdPlace())
      ),
      serverFonts.arrived$.pipe(filter(isFontInUse)),
      // Any other font that landed late: the reader holds the place itself (late-fonts.ts).
      fontLanded$
    )
      .pipe(debounceTime(350))
      .subscribe(() => relayoutInPlace(false));

    const reopen = changes(
      viewMode$,
      writingMode$,
      firstDimensionMargin$,
      secondDimensionMaxValue$,
      pageColumns$,
      hideFurigana$,
      furiganaStyle$,
      verticalTextOrientation$,
      enableVerticalFontKerning$,
      enableFontVPAL$
    ).subscribe(() => remountReader());

    return () => {
      inPlace.unsubscribe();
      fontArrived.unsubscribe();
      reopen.unsubscribe();
      restoreAppearanceKeys?.();
    };
  });

  // -------------------------------------------------------------------------
  // WP10c: in-book search. The index is built from the reader's own HTML with the reader's
  // own character positions, so a result jumps to exactly the place the reader counts.

  const SEARCH_LIMIT = 500;

  let searchState: SearchState = { query: '', results: [], more: false, searched: false };

  let searchIndex: { html: string; index: BookTextIndex } | undefined;

  let clearSearchMark: (() => void) | undefined;

  function getSearchIndex() {
    const html = $bookData$?.htmlContent ?? '';

    if (searchIndex?.html !== html) {
      const index = buildBookTextIndex(parseBookHtml(html));
      searchIndex = { html, index };

      if (bookCharCount && index.total !== bookCharCount) {
        logger.warn(`Search: counted ${index.total} characters, the reader ${bookCharCount}`);
      }
    }

    return searchIndex.index;
  }

  async function openSearch() {
    showHeader = false;

    if (dialogManager.dialogs$.getValue().length || !$bookData$) {
      return;
    }

    const wasPaused = $statisticsEnabled$ ? $isTrackerPaused$ : true;
    pauseTracker();
    const keysWereSkipped = $skipKeyDownListener$;
    skipKeyDownListener$.next(true);

    const answer = await new Promise<{ state: SearchState; result: SearchResult | null }>(
      (resolver) => {
        dialogManager.dialogs$.next([
          {
            component: BookSearchDialog,
            props: {
              state: searchState,
              total: bookCharCount,
              sections: sectionList$.getValue(),
              limit: SEARCH_LIMIT,
              search: (query: string) => searchBook(getSearchIndex(), query, SEARCH_LIMIT),
              // Search history (2026-11-24): this book's remembered searches first.
              historyBook: $rawBookData$
                ? {
                    serverBookId: stateBookId,
                    localId: $rawBookData$.id,
                    title: $rawBookData$.title ?? ''
                  }
                : null,
              resolver
            }
          }
        ]);
      }
    );

    skipKeyDownListener$.next(keysWereSkipped);
    searchState = answer.state;

    if (answer.result) {
      // Like Jump to Position: recorded in the jump history, saved by the next page turn.
      jumpToPosition(answer.result.position, { save: false, record: true });

      try {
        await revealSearchMatch(searchState.query, answer.result.position);
      } catch (error) {
        logger.warn(`Search: ${(error as Error)?.message ?? error}`);
      }
    }

    // The tracker stays paused through the jump and any page turn that reveals the match.
    if ($statisticsEnabled$ && !wasPaused) {
      restartTrackerAfterCharacterChangeOrTime(1);
    }
  }

  function isOnScreen(range: Range) {
    return Array.from(range.getClientRects()).some(
      (r) =>
        r.width > 0 &&
        r.right > 0 &&
        r.bottom > 0 &&
        r.left < window.innerWidth &&
        r.top < window.innerHeight
    );
  }

  /** Resolves once the page has stopped changing (or right away if it doesn't change). */
  function pageSettled() {
    return new Promise<void>((resolve) => {
      merge(fromEvent(document, PAGE_CHANGE), timer(300))
        .pipe(debounceTime(450), take(1))
        .subscribe(() => resolve());
    });
  }

  function liveMatches(query: string) {
    const root = document.querySelector('.book-content');

    if (!root) {
      return [];
    }

    const index = buildBookTextIndex(root, true);

    return findMatches(index, query, 5000)
      .matches.map((match) => ({ match, range: matchRange(index, match, document) }))
      .filter((m): m is { match: typeof m.match; range: Range } => !!m.range);
  }

  /**
   * After a search jump, makes sure the match is on screen and marks it until the next page
   * change. The reader places a position by text node, so a match inside a long paragraph can
   * land one page off: paginated mode then turns at most one page each way (noted as
   * settling, so it never starts the tracker or sets Reading); continuous mode scrolls the
   * exact occurrence (the whole book is on the page there) into view.
   */
  async function revealSearchMatch(query: string, position: number) {
    clearSearchMark?.();
    await pageSettled();

    const visible = await bringOnScreen(
      () => liveMatches(query).map((m) => m.range),
      () => liveMatches(query).find((m) => m.match.position === position)?.range
    );

    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const highlights = (globalThis as any).CSS?.highlights as Map<string, unknown> | undefined;
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const HighlightCtor = (globalThis as any).Highlight as
      | (new (...r: Range[]) => unknown)
      | undefined;

    if (!highlights || !HighlightCtor || !visible.length) {
      return;
    }

    highlights.set('ttu-search', new HighlightCtor(...visible));
    const nextTurn = fromEvent(document, PAGE_CHANGE)
      .pipe(take(1))
      .subscribe(() => clearSearchMark?.());
    clearSearchMark = () => {
      nextTurn.unsubscribe();
      highlights.delete('ttu-search');
      clearSearchMark = undefined;
    };
  }

  /**
   * After a jump to a place found in the text (search, highlight), makes sure it is on
   * screen. The reader places a position by text node, so a place inside a long paragraph
   * can land one page off: paginated mode then turns at most one page each way (noted as
   * settling, so it never starts the tracker or sets Reading); continuous mode scrolls the
   * exact range (the whole book is on the page there) into view. Returns the ranges of
   * `find` that are on screen.
   */
  async function bringOnScreen(find: () => Range[], exact: () => Range | undefined) {
    let visible = find().filter(isOnScreen);

    if (!visible.length && isPaginated && pageManager) {
      const manager = pageManager;
      const turn = async (step: 'prev' | 'next') => {
        autoStartGate?.noteSettling(Date.now());
        statusGate?.noteSettling(Date.now());

        if (step === 'prev') {
          manager.prevPage();
        } else {
          manager.nextPage();
        }

        await pageSettled();
        return find().filter(isOnScreen);
      };

      // Most often the place starts on the page before the one the position lands on.
      visible = await turn('prev');

      if (!visible.length) {
        await turn('next');
        visible = await turn('next');

        if (!visible.length) {
          await turn('prev');
        }
      }
    } else if (!visible.length && !isPaginated) {
      const target = exact()?.startContainer.parentElement;

      if (target) {
        target.scrollIntoView({ block: 'center', inline: 'center' });
        await pageSettled();
        visible = find().filter(isOnScreen);
      }
    }

    return visible;
  }

  // -------------------------------------------------------------------------
  // WP11a: highlights and notes. Isolated in ReaderHighlights: painted with the CSS Custom
  // Highlight API (no DOM changes), shown only for selections the user made (long-press,
  // mouse drag), and never in the way of taps, Yomitan or page turns. Failures are logged.

  let readerHighlights: ReaderHighlights | undefined;

  let highlightBarState: Readable<BarState> = readable<BarState>({
    mode: 'hidden',
    colors: [],
    message: ''
  });

  $: readerHighlights?.attach(bookContentEl);

  function highlightLastColor(): HighlightColor {
    const color = Number($highlightLastColor$);
    return isHighlightColor(color) ? color : 1;
  }

  function startHighlights(localId: number, title: string) {
    if (readerHighlights || !browser) {
      return;
    }

    try {
      const controller = new ReaderHighlights({
        root: () => document.querySelector('.book-content'),
        base: () => bookmarkManager?.sectionStartCount?.() ?? 0,
        wholeIndex: getSearchIndex,
        chapterAt: (position) => chapterLabelAt(sectionList$.getValue(), position) ?? null,
        resolveBookId: async () =>
          (await import('$lib/sync/sync-service')).bookIdForLocalBook(localId, title),
        api: async () => (await import('$lib/sync/sync-service')).notesApi(),
        refindChars: () => $highlightRefindChars$,
        anySelection: () => $highlightBarAnySelection$,
        lastColor: highlightLastColor,
        setLastColor: (color) => highlightLastColor$.next(color),
        editNote: (item) => void openNoteEditor(item),
        warn: (message) => logger.warn(message)
      });
      readerHighlights = controller;
      highlightBarState = controller.bar;
      controller.attach(bookContentEl);
      void controller.start();
      void consumePendingJump(controller);
    } catch (error) {
      logger.warn(`Highlights: ${(error as Error)?.message ?? error}`);
    }
  }

  /**
   * WP11c: "Open in book" on the Notes page or in the Library left a jump to a highlight.
   * Like a jump from the panel: recorded (the return marker leads back), not saved. A
   * highlight this device can't place opens at its stored position, with a notice.
   */
  async function consumePendingJump(controller: ReaderHighlights) {
    try {
      await controller.loaded;

      if (readerHighlights !== controller) {
        return;
      }

      const jump = takePendingJump(controller.bookId);

      if (!jump) {
        return;
      }

      const id = jump.highlightId;
      const place = id ? controller.placeOf(id) : undefined;

      if (id && place === null) {
        openNotice =
          "This highlight wasn't found in this copy of the book; opened at its old place.";
      } else if (id && place === undefined) {
        openNotice = 'This highlight was removed; opened at its old place.';
      }

      jumpToPosition(place ?? jump.position, { save: false, record: true });

      if (id && typeof place === 'number') {
        await pageSettled();
        await bringOnScreen(
          () => {
            const range = readerHighlights?.rangeOf(id);
            return range ? [range] : [];
          },
          () => readerHighlights?.rangeOf(id)
        );
      }
    } catch (error) {
      logger.warn(`Highlights: ${(error as Error)?.message ?? error}`);
    }
  }

  function stopHighlights() {
    readerHighlights?.destroy();
    readerHighlights = undefined;
    highlightBarState = readable<BarState>({ mode: 'hidden', colors: [], message: '' });
  }

  async function openNoteEditor(item: HighlightItem) {
    if (dialogManager.dialogs$.getValue().length) {
      return;
    }

    const wasPaused = $statisticsEnabled$ ? $isTrackerPaused$ : true;
    pauseTracker();
    const keysWereSkipped = $skipKeyDownListener$;
    skipKeyDownListener$.next(true);

    const answer = await new Promise<
      { action: 'save'; body: string } | { action: 'remove' } | null
    >((resolver) => {
      dialogManager.dialogs$.next([
        {
          component: NoteEditorDialog,
          props: {
            heading: item.note ? 'Edit note' : 'Note',
            quote: quoteOf(item.text),
            body: item.note?.body ?? '',
            canRemove: !!item.note,
            resolver
          }
        }
      ]);
    });

    skipKeyDownListener$.next(keysWereSkipped);

    if (answer) {
      try {
        const { notesApi } = await import('$lib/sync/sync-service');
        await notesApi().saveNote(
          { bookId: item.bookId, highlight: item, noteId: item.note?.id },
          answer.action === 'save' ? answer.body : ''
        );
      } catch (error) {
        logger.warn(`Highlights: ${(error as Error)?.message ?? error}`);
      }
    }

    if ($statisticsEnabled$ && !wasPaused) {
      restartTrackerAfterCharacterChangeOrTime(1);
    }
  }

  /** WP19d: the book's cover for quote images (an object URL, revoked when the reader closes). */
  let quoteCoverUrl: string | null | undefined;

  function quoteCover(): string | null {
    if (quoteCoverUrl !== undefined) {
      return quoteCoverUrl;
    }

    const cover = $rawBookData$?.coverImage;
    quoteCoverUrl =
      cover instanceof Blob ? URL.createObjectURL(cover) : typeof cover === 'string' ? cover : null;
    return quoteCoverUrl;
  }

  /**
   * WP19d: "Quote image" in the highlight bar. Like the note editor: the tracker pauses and
   * keys don't turn pages while the dialog is open. Any failure is logged, never thrown, so
   * it can't get in the way of reading. The author is the one this device remembers for
   * the book (from the library); the dialog asks the server for a newer one.
   */
  async function openQuoteImage() {
    try {
      if (dialogManager.dialogs$.getValue().length) {
        return;
      }

      const quote = readerHighlights?.chooseQuote();

      if (!quote) {
        return;
      }

      const wasPaused = $statisticsEnabled$ ? $isTrackerPaused$ : true;
      pauseTracker();
      const keysWereSkipped = $skipKeyDownListener$;
      skipKeyDownListener$.next(true);

      let author = '';
      let refreshAuthor: (() => Promise<string | null>) | null = null;
      const localId = $rawBookData$?.id;

      if (typeof localId === 'number') {
        try {
          const { readerQuoteAuthor } = await import('$lib/library/reader-quote-author');
          const found = await readerQuoteAuthor(localId);
          author = found.author;
          refreshAuthor = found.refresh;
        } catch (error) {
          logger.warn(`Quote image author: ${(error as Error)?.message ?? error}`);
        }
      }

      dialogManager.dialogs$.next([
        {
          component: QuoteImageDialog,
          props: {
            content: {
              text: quote.text,
              note: quote.note,
              title: $rawBookData$?.title ?? '',
              author,
              color: quote.color,
              coverUrl: quoteCover()
            },
            refreshAuthor
          }
        }
      ]);
      const subscription = dialogManager.dialogs$.subscribe((dialogs) => {
        if (dialogs.length) {
          return;
        }

        queueMicrotask(() => subscription.unsubscribe());
        skipKeyDownListener$.next(keysWereSkipped);

        if ($statisticsEnabled$ && !wasPaused) {
          restartTrackerAfterCharacterChangeOrTime(1);
        }
      });
    } catch (error) {
      logger.warn(`Quote image: ${(error as Error)?.message ?? error}`);
    }
  }

  async function openNotes(initialTab: 'notes' | 'bookmarks' = 'notes') {
    showHeader = false;
    const controller = readerHighlights;

    if (dialogManager.dialogs$.getValue().length || !controller || !$bookData$) {
      return;
    }

    const wasPaused = $statisticsEnabled$ ? $isTrackerPaused$ : true;
    pauseTracker();
    const keysWereSkipped = $skipKeyDownListener$;
    skipKeyDownListener$.next(true);

    try {
      const { notesApi } = await import('$lib/sync/sync-service');
      const api = notesApi();
      const answer = await new Promise<NotesPanelAnswer>((resolver) => {
        dialogManager.dialogs$.next([
          {
            component: NotesPanel,
            props: {
              view: controller.view,
              bookId: controller.bookId,
              total: bookCharCount,
              sections: sectionList$.getValue(),
              canPaint: controller.supported,
              eink: $einkMode$,
              returnMarker: returnMarker.position ?? null,
              initialTab,
              actions: {
                setColor: api.setColor,
                saveNote: api.saveNote,
                removeHighlight: api.removeHighlight,
                removeNote: api.removeNote,
                renameBookmark: api.renameBookmark,
                removeBookmark: api.removeBookmark,
                clearReturnMarker
              },
              resolver
            }
          }
        ]);
      });

      skipKeyDownListener$.next(keysWereSkipped);

      if (answer?.kind === 'return') {
        returnToMarker();
      } else if (answer?.kind === 'add-bookmark') {
        if ($statisticsEnabled$ && !wasPaused) {
          restartTrackerAfterCharacterChangeOrTime(1);
        }

        void addBookmarkHere();
        return;
      } else if (answer?.kind === 'jump') {
        // Like search: recorded in the jump history, saved by the next page turn.
        jumpToPosition(answer.position, { save: false, record: true });

        if (answer.highlightId) {
          const id = answer.highlightId;
          await pageSettled();
          await bringOnScreen(
            () => {
              const range = readerHighlights?.rangeOf(id);
              return range ? [range] : [];
            },
            () => readerHighlights?.rangeOf(id)
          );
        }
      }
    } catch (error) {
      skipKeyDownListener$.next(keysWereSkipped);
      logger.warn(`Highlights: ${(error as Error)?.message ?? error}`);
    }

    if ($statisticsEnabled$ && !wasPaused) {
      restartTrackerAfterCharacterChangeOrTime(1);
    }
  }

  /** Keys for highlights; true when the key was used. */
  function onHighlightKey(ev: KeyboardEvent) {
    const controller = readerHighlights;

    if (!controller || isTypingTarget(ev.target)) {
      return false;
    }

    if (controller.barOpen) {
      if (ev.key === 'Escape') {
        controller.close();
        return true;
      }

      const digit = Number(ev.key);

      if (isHighlightColor(digit)) {
        void controller.chooseColor(digit);
        return true;
      }
    }

    const map = bookReaderKeybindMap$.getValue();
    const key = ev.key.toLowerCase();

    if (key === 'h' && !map.KeyH && !map.h) {
      void controller.highlightSelection();
      return true;
    }

    if (key === 'l' && !map.KeyL && !map.l) {
      void openNotes();
      return true;
    }

    // WP11b: K adds a bookmark at the page you are on.
    if (key === 'k' && !map.KeyK && !map.k) {
      void addBookmarkHere();
      return true;
    }

    return false;
  }

  // -------------------------------------------------------------------------
  // WP10a: Zen mode, the `?` cheat sheet, two-finger tap and mouse-drag page turns.

  /** Zen mode hides the bottom bar only; the tracker, audio and every key keep working. */
  function toggleZen() {
    showHeader = false;
    zenMode$.next(!zenMode$.getValue());
  }

  async function openShortcuts() {
    showHeader = false;

    if (dialogManager.dialogs$.getValue().length) {
      return;
    }

    const wasPaused = $statisticsEnabled$ ? $isTrackerPaused$ : true;
    pauseTracker();
    const keysWereSkipped = $skipKeyDownListener$;
    skipKeyDownListener$.next(true);

    await new Promise<void>((resolver) => {
      dialogManager.dialogs$.next([
        {
          component: ShortcutsDialog,
          props: {
            groups: readerShortcutGroups({
              keybindMap: bookReaderKeybindMap$.getValue(),
              paginated: isPaginated,
              verticalMode: $verticalMode$,
              tapEdgeToFlip: $enableTapEdgeToFlip$,
              mouseDragPageTurn: $mouseDragPageTurn$,
              statisticsEnabled: $statisticsEnabled$,
              pacerOn: $pacerMode$ !== 'off' && pacerSupported
            }),
            resolver
          }
        }
      ]);
    });

    skipKeyDownListener$.next(keysWereSkipped);

    if ($statisticsEnabled$ && !wasPaused) {
      restartTrackerAfterCharacterChangeOrTime(1);
    }
  }

  const twoFingerTap = new TwoFingerTapDetector({
    ...DEFAULT_TWO_FINGER_TAP_OPTIONS,
    // No more movement than a swipe needs, so a two-finger tap never turns the page.
    getMaxMove: () => swipeThreshold$.getValue()
  });

  /** Clicks that end a two-finger tap or a mouse-drag page turn are swallowed until then. */
  let swallowClicksUntil = 0;

  /** `offText`: the drag started on blank space, so it must not start a text selection. */
  let mouseDrag: { x: number; y: number; at: number; offText: boolean } | undefined;

  /** The page itself (text or blank space around it), not a bar, menu or dialog. */
  function isReaderSurface(target: EventTarget | null) {
    if (!(target instanceof Element)) {
      return false;
    }

    if (target === document.body || target === document.documentElement) {
      return true;
    }

    return !!target.closest('.book-content');
  }

  function onReaderPointerDown(ev: PointerEvent) {
    if (ev.pointerType === 'touch') {
      twoFingerTap.down(ev.pointerId, ev.clientX, ev.clientY, performance.now());
      return;
    }

    mouseDrag = undefined;

    if (
      ev.pointerType !== 'mouse' ||
      ev.button !== 0 ||
      ev.altKey ||
      ev.ctrlKey ||
      ev.metaKey ||
      ev.shiftKey ||
      !$mouseDragPageTurn$ ||
      $skipKeyDownListener$ ||
      isSelectingCustomReadingPoint ||
      !isReaderSurface(ev.target)
    ) {
      return;
    }

    mouseDrag = {
      x: ev.clientX,
      y: ev.clientY,
      at: performance.now(),
      offText: !isPointOverText(document, ev.clientX, ev.clientY)
    };
  }

  /** A drag that started on blank space turns pages instead of selecting text. */
  function blockOffTextSelection(ev: Event) {
    if (mouseDrag?.offText) {
      ev.preventDefault();
    }
  }

  function onReaderPointerMove(ev: PointerEvent) {
    if (ev.pointerType === 'touch') {
      twoFingerTap.move(ev.pointerId, ev.clientX, ev.clientY, performance.now());
    }
  }

  function onReaderPointerUp(ev: PointerEvent) {
    const now = performance.now();

    if (ev.pointerType === 'touch') {
      if (twoFingerTap.up(ev.pointerId, ev.clientX, ev.clientY, now)) {
        swallowClicksUntil = now + 500;

        // Not while a dialog, the tracker menu or another overlay has the keys.
        if (!$skipKeyDownListener$) {
          toggleZen();
        }
      }

      return;
    }

    const drag = mouseDrag;
    mouseDrag = undefined;

    if (!drag || ev.pointerType !== 'mouse' || $skipKeyDownListener$ || !pageManager) {
      return;
    }

    const selection = window.getSelection();
    const decision = decideMouseDrag({
      dx: ev.clientX - drag.x,
      dy: ev.clientY - drag.y,
      durationMs: now - drag.at,
      selectionCollapsed: !selection || selection.isCollapsed,
      threshold: $mouseDragThreshold$,
      paginated: isPaginated,
      swipeThreshold: $swipeThreshold$,
      verticalMode: $verticalMode$
    });

    if (!decision) {
      return;
    }

    swallowClicksUntil = now + 400;

    // The page curl followed this drag and has turned the page, or put it back.
    if (pageManager.dragTaken?.()) {
      return;
    }

    turnPageByUser(pageManager, decision === 'next' ? 1 : -1, ev.clientY);
  }

  function onReaderPointerCancel(ev: PointerEvent) {
    if (ev.pointerType === 'touch') {
      twoFingerTap.cancel(ev.pointerId, performance.now());
    } else {
      mouseDrag = undefined;
    }
  }

  function swallowGestureClick(ev: MouseEvent) {
    const now = performance.now();

    if (now < swallowClicksUntil || now - twoFingerTap.lastMultiTouchAt < 500) {
      ev.preventDefault();
      ev.stopPropagation();
    }
  }

  async function handleJump() {
    const dataId = getBookIdSync();

    if (!bookmarkManager || !dataId) {
      return;
    }

    pauseTracker();
    skipKeyDownListener$.next(true);

    let target: number | undefined;
    try {
      // Settles however the dialog closes (Go, Esc, ✕, a click outside).
      target = await dialogManager.open<number>(NumberDialog, {
        dialogHeader: 'Jump to position',
        minValue: 1,
        maxValue: bookCharCount || 1
      });
    } finally {
      skipKeyDownListener$.next(false);
    }

    if (typeof target !== 'number') {
      restartTrackerAfterCharacterChangeOrTime(1);
      return;
    }

    restartTrackerAfterCharacterChangeOrTime(1000);

    recordJump();
    bookmarkManager.scrollToBookmark(
      {
        dataId: dataId,
        exploredCharCount: target,
        lastBookmarkModified: new Date().getTime(),
        progress: 0
      },
      customReadingPointScrollOffset
    );
  }

  async function completeBook() {
    if (!$rawBookData$) {
      return;
    }

    const wasAutoscrollerEnabled = autoScroller?.wasAutoScrollerEnabled$.getValue();
    const wasTrackerPausedBefore = $statisticsEnabled$ ? $isTrackerPaused$ : true;

    showHeader = false;
    autoScroller?.off();

    if ($statisticsEnabled$) {
      wasTrackerPaused = true;
      isTrackerPaused$.next(true);
    }

    const diffToComplete =
      $statisticsEnabled$ && $addCharactersOnCompletion$
        ? Math.max(0, bookCharCount - exploredCharCount)
        : 0;
    // WP19: closing the dialog any other way (backdrop, Esc) is Cancel too, so the tracker
    // and auto scroll always come back.
    const confirmed = await confirmDestructive(completeBookCopy(diffToComplete));

    if (!confirmed) {
      if ($statisticsEnabled$ && !wasTrackerPausedBefore) {
        wasTrackerPaused = false;
        $isTrackerPaused$ = false;
      }

      if (wasAutoscrollerEnabled) {
        autoScroller?.toggle();
      }

      return;
    }

    dialogManager.dialogs$.next([
      {
        component: '<div/>'
      }
    ]);

    try {
      // WP12: the read-through (below) is the only completion record; no stat row is
      // marked. The characters left count as read today, never as time or speed.
      if (diffToComplete && trackerElm && !(await trackerElm.recordCompletion(diffToComplete))) {
        logger.warn('Stats: the completion characters will be saved on the next try');
      }

      if (bookmarkManager) {
        const data = {
          ...bookmarkManager.formatBookmarkData($rawBookData$.id, customReadingPointScrollOffset),
          exploredCharCount: Math.max(0, bookCharCount - 1),
          progress: 1
        };

        await database.putBookmark(data);

        recordShadowPosition($rawBookData$.id, $rawBookData$.title, data);

        bookmarkData = Promise.resolve(data);
      }

      // WP8a: also Completed, finishing the read-through as a tracked one. Fire
      // and forget; the tracker then shows the new completion (WP12).
      noteBookCompletedForStatus($rawBookData$.id, $rawBookData$.title).then(() =>
        trackerElm?.refreshCompletion()
      );

      if ($statisticsEnabled$ && $openTrackerOnCompletion$) {
        confettiWidthModifier = 36;
        confettiMaxRuns = 0;
        bookCompleted = window.matchMedia('(min-width: 900px)').matches;
        isTrackerMenuOpen$.next(true);
      } else {
        dialogManager.dialogs$.next([]);
        confettiWidthModifier = 0;
        confettiMaxRuns = 3;
        bookCompleted = true;

        merge(fromEvent(document, 'pointerup'), timer(10000))
          .pipe(take(1))
          .subscribe(() => {
            bookCompleted = false;
          });
      }
    } catch ({ message }: any) {
      dialogManager.dialogs$.next([
        {
          component: MessageDialog,
          props: {
            title: 'Error',
            message: `Error completing Book: ${message}`
          }
        }
      ]);
    }
  }

  function scheduleTimeLeft(mode: string, _position: number, _total: number) {
    clearTimeout(timeLeftTimer);

    if (!browser || mode === 'off') {
      timeLeftText = '';
      return;
    }

    timeLeftTimer = setTimeout(() => updateTimeLeft(mode), 600);
  }

  /** Recent speed in this book (every device), else overall; never blocks reading. */
  async function updateTimeLeft(mode: string) {
    try {
      if (!$rawBookData$ || !bookCharCount) return;

      const sync = await import('$lib/sync/sync-service');
      const bookId =
        stateBookId ?? (await sync.bookIdForLocalBook($rawBookData$.id, $rawBookData$.title));
      const entries = await sync.statsApi().allEntries();
      const estimate = speedEstimate(
        bookId ?? '',
        entries,
        Math.max(1, Number($timeLeftRecentMinutes$) || 60) * 60,
        Math.max(0, Number($timeLeftMinMinutes$) || 0) * 60,
        // English library part G: only books counted in the same unit as this one.
        sameUnitAs(bookId)
      );
      const book = formatTimeLeft(secondsLeft(bookCharCount - exploredCharCount, estimate));
      let chapter = '–';

      if ($sectionData$?.length) {
        const [mainChapters, chapterIndex] = getChapterData($sectionData$);
        const current = mainChapters[chapterIndex];

        if (current) {
          chapter = formatTimeLeft(
            secondsLeft(
              (current.startCharacter ?? 0) + (current.characters ?? 0) - exploredCharCount,
              estimate
            )
          );
        }
      }

      if ($bottomBarTimeLeft$ !== mode) return;

      timeLeftText =
        mode === 'chapter'
          ? `Chapter ${chapter}`
          : mode === 'book'
            ? `Book ${book}`
            : `Chapter ${chapter} · Book ${book}`;
    } catch (error: any) {
      logger.warn(`Stats: time left: ${error?.message ?? error}`);
    }
  }

  function onTrackVisibility() {
    if (document.visibilityState === 'visible') scheduleOnTrack();
  }

  function stopOnTrack() {
    onTrackRun += 1;
    clearTimeout(onTrackTimer);
    clearInterval(onTrackDayTimer);
    onTrackDayTimer = undefined;
    onTrackOff?.();
    onTrackOff = undefined;

    if (browser) {
      document.removeEventListener('visibilitychange', onTrackVisibility);
    }

    onTrackState = null;
    onTrackLines = [];
    onTrackNote = '';
    onTrackOpen = false;
  }

  /** Starts or stops the dot's listeners; with the dot off nothing is loaded or listened to. */
  function setUpOnTrack(active: boolean) {
    stopOnTrack();

    if (!active) return;

    const run = onTrackRun;

    onTrackDayKey = getDateKey($startDayHoursForTracker$);
    onTrackDayTimer = setInterval(() => {
      if (getDateKey($startDayHoursForTracker$) !== onTrackDayKey) scheduleOnTrack();
    }, 60_000);
    document.addEventListener('visibilitychange', onTrackVisibility);
    import('$lib/sync/sync-service')
      .then((sync) => sync.statsApi().onChanged(() => scheduleOnTrack()))
      .then((off) => {
        if (run === onTrackRun) {
          onTrackOff = off;
        } else {
          off();
        }
      })
      .catch((error: any) => logger.warn(`Stats: on-track dot: ${error?.message ?? error}`));
  }

  function scheduleOnTrack(..._inputs: unknown[]) {
    clearTimeout(onTrackTimer);

    if (!onTrackActive) return;

    onTrackTimer = setTimeout(() => void updateOnTrack(), 600);
  }

  /** The goals' current periods from every device's records; never blocks reading. */
  async function updateOnTrack() {
    const run = onTrackRun;

    try {
      const sync = await import('$lib/sync/sync-service');
      const api = sync.statsApi();
      const [data, goals] = await Promise.all([api.pageData(), api.goals()]);
      const book = $rawBookData$;
      const bookId =
        stateBookId ?? (book ? await sync.bookIdForLocalBook(book.id, book.title) : null);

      if (run !== onTrackRun || !onTrackActive) return;

      const today = getDateKey($startDayHoursForTracker$);
      const speedMinMinutes = Math.max(0, Number($speedGoalMinMinutes$) || 0);
      const view = onTrackView(
        goals,
        today,
        $statsWeekStart$,
        {
          entries: data.entries,
          readThroughs: data.readThroughs,
          books: new Map(),
          speedMinSeconds: speedMinMinutes * 60
        },
        normalizeOnTrackRule($onTrackDotRule$)
      );
      const lines = view.goals.map((track) => ({
        title: goalTitle(track.goal),
        text: goalTrackLine(track, speedMinMinutes)
      }));
      const note =
        book && !bookId ? "This book isn't in the library, so its reading isn't counted." : '';

      onTrackDayKey = today;

      if (view.state !== onTrackState) onTrackState = view.state;
      if (JSON.stringify(lines) !== JSON.stringify(onTrackLines)) onTrackLines = lines;
      if (note !== onTrackNote) onTrackNote = note;
    } catch (error: any) {
      logger.warn(`Stats: on-track dot: ${error?.message ?? error}`);
    }
  }

  function getCurrentChapterProgress(sectionData: SectionWithProgress[], wordRatio?: number) {
    if (
      (!$showFooterChapterCharacterCounter$ && !$showFooterChapterPercentage$) ||
      !sectionData?.length
    ) {
      return '';
    }

    let chapterProgress = '';
    let chapterCharacters = '';

    const [mainChapters, chapterIndex, referenceId] = getChapterData($sectionData$);

    if ($showFooterChapterPercentage$) {
      const relevantSections = sectionData.filter(
        (section) => section.reference === referenceId || section.parentChapter === referenceId
      );

      chapterProgress = `${getWeightedAverage(
        relevantSections.map((section) => section.progress),
        relevantSections.map((section) => section.charactersWeight)
      ).toFixed(2)}%`;
    }

    if ($showFooterChapterCharacterCounter$) {
      const currentChapter = mainChapters[chapterIndex];

      if (currentChapter) {
        chapterCharacters = chapterPlace(exploredCharCount, currentChapter, wordRatio);
      }
    }

    return [chapterCharacters, chapterProgress, 'C'].filter(Boolean).join(' ');
  }

  function copyCurrentProgress(currentProgress: string) {
    try {
      navigator.clipboard.writeText(currentProgress);
    } catch (error: any) {
      logger.error(`Error writing Progress to Clipboard: ${error.message}`);
    }
  }

  function freezeTrackerPosition() {
    if (!$statisticsEnabled$) {
      return;
    }

    if (frozenPosition > -1) {
      frozenPosition = -1;
    } else {
      skipFirstFreezeChange = true;
      frozenPosition = exploredCharCount;
    }
  }

  function onKeydown(ev: KeyboardEvent) {
    // WP10a: `?` is Shift+/ on most layouts, so it is checked before the modifier guard.
    if (
      ev.key === '?' &&
      !$skipKeyDownListener$ &&
      !ev.altKey &&
      !ev.ctrlKey &&
      !ev.metaKey &&
      !ev.repeat &&
      !isTypingTarget(ev.target)
    ) {
      ev.preventDefault();
      openShortcuts();
      return;
    }

    // Season 2 Phase 12 session 3: "<" / ">" the previous / next sentence while read-aloud is
    // on (typed characters, usually with Shift, so checked before the modifier guard).
    if (
      (ev.key === '<' || ev.key === '>') &&
      readAloudActive &&
      !$skipKeyDownListener$ &&
      !ev.altKey &&
      !ev.ctrlKey &&
      !ev.metaKey &&
      !ev.repeat &&
      !isTypingTarget(ev.target)
    ) {
      ev.preventDefault();
      void readAloud?.skip(ev.key === '>' ? 1 : -1);
      return;
    }

    if (
      $skipKeyDownListener$ ||
      ev.altKey ||
      ev.ctrlKey ||
      ev.shiftKey ||
      ev.metaKey ||
      ev.repeat
    ) {
      return;
    }

    // WP10b: matched by the typed character, so `[` and `]` work on any keyboard layout.
    if ((ev.key === '[' || ev.key === ']') && !isTypingTarget(ev.target)) {
      ev.preventDefault();
      goJumpHistory(ev.key === '[' ? 'back' : 'forward');
      return;
    }

    // WP10c: `/` opens the search (by the typed character, like `[` and `]`).
    if (ev.key === '/' && !isTypingTarget(ev.target)) {
      ev.preventDefault();
      openSearch();
      return;
    }

    // Season 2 pacer: "," slower, "." faster (typed characters, like `[` and `]`).
    if ((ev.key === ',' || ev.key === '.') && $pacerMode$ !== 'off' && !isTypingTarget(ev.target)) {
      ev.preventDefault();
      if (readerWords) {
        pacerWordsPerMinute$.next(stepWpm($pacerWordsPerMinute$, ev.key === '.' ? 1 : -1));
      } else {
        pacerSpeed$.next(stepSpeed($pacerSpeed$, ev.key === '.' ? 1 : -1));
      }
      return;
    }

    // WP11a: H highlights the selection, L opens the notes, 1-5 / Esc while the bar is open.
    if (onHighlightKey(ev)) {
      ev.preventDefault();
      return;
    }

    const result = onKeydownReader(
      ev,
      bookReaderKeybindMap$.getValue(),
      bookmarkPage,
      scrollToBookmark,
      (x) => multiplier$.next(multiplier$.getValue() + x),
      autoScroller,
      pageManager,
      $verticalMode$,
      changeChapter,
      handleSetCustomReadingPoint,
      toggleTrackerManually,
      freezeTrackerPosition,
      toggleZen,
      () => void enrichAnkiCard(),
      () => void togglePacer(),
      () => void toggleReadAloud()
    );

    if (!result) return;

    if (document.activeElement instanceof HTMLElement) {
      document.activeElement.blur();
    }
    ev.preventDefault();
  }

  function isTypingTarget(target: EventTarget | null) {
    return (
      target instanceof HTMLElement &&
      (target.isContentEditable || ['INPUT', 'TEXTAREA', 'SELECT'].includes(target.tagName))
    );
  }

  function getBookIdSync() {
    let bookId: number | undefined;
    bookId$.subscribe((x) => (bookId = x)).unsubscribe();
    return bookId;
  }

  /** "Save my place" by hand (the bar's button, the B key): the bar closes, as before. */
  function bookmarkPage() {
    return savePlace(true);
  }

  /**
   * Reader toolbars session 2: the automatic save ("Save my place automatically", a few
   * seconds after a page turn or scroll) never closes the bar. It used to share
   * bookmarkPage's `showHeader = false`, so on the PC a wheel turn under the open bar shut it
   * 3 s later while the pointer was still on its buttons (known-bugs.md, the critical one).
   */
  function autoSavePlace() {
    return savePlace(false);
  }

  async function savePlace(closeBar: boolean) {
    const bookId = getBookIdSync();
    if (!bookId || !bookmarkManager) return;

    let data: BooksDbBookmarkData;

    if (closeBar) {
      showHeader = false;
    }

    if (isPaginated) {
      const userSelectedRange = $selectionToBookmarkEnabled$
        ? getRangeForUserSelection(window, lastSelectedRange)
        : undefined;
      const bookmarkRange = userSelectedRange || customReadingPointRange;

      pulseElement(bookmarkRange?.endContainer?.parentElement, 'add', 0.5, 500);

      data = bookmarkManager.formatBookmarkDataByRange(bookId, bookmarkRange);

      if (userSelectedRange) {
        clearRange(window);
      }
    } else {
      data = bookmarkManager.formatBookmarkData(bookId, customReadingPointScrollOffset);
    }

    await database.putBookmark(data);

    if ($rawBookData$) recordShadowPosition(bookId, $rawBookData$.title, data);

    bookmarkData = Promise.resolve(data);
  }

  /**
   * Record sync (WP4): also note this device's position for Calibre books.
   * Fire and forget; loaded on demand so the reader never depends on it.
   * The bookmark above stays the source of truth.
   */
  function recordShadowPosition(localId: number, title: string, data: BooksDbBookmarkData) {
    import('$lib/sync/sync-service')
      .then(({ recordReaderPosition }) => recordReaderPosition(localId, title, data))
      .catch(() => {});
  }

  /**
   * "Continue from...?" (WP9): once the saved place is restored, offer another
   * device's place when it is further along (Calibre books only). Loaded on
   * demand and isolated: any failure is logged and reading goes on unchanged.
   */
  let positionPrompt: ReaderPositionPrompt | undefined;
  let positionPromptStarted = false;
  let positionPromptStopped = false;
  let restorePromptKeys: (() => void) | undefined;

  /** WP13: the book has been placed on the page once (a late font then lays out again). */
  let firstPositionRestored = false;

  async function onPositionRestored() {
    firstPositionRestored = true;

    // WP10e: the reader was reopened in place for a layout change; return to where it was.
    if (remountTarget !== undefined) {
      // A view mode change shows the new mode before the book is formatted for it; only the
      // restore after the reformatted book counts.
      if (!awaitingBookHtml) {
        finishRemount();
      }

      return;
    }

    // WP11a: highlights start once the book is on the page.
    if (browser && $rawBookData$ && !readerHighlights) {
      startHighlights($rawBookData$.id, $rawBookData$.title);
    }

    if (!browser || positionPromptStarted || !$rawBookData$) return;
    positionPromptStarted = true;
    try {
      const { id: localId, title } = $rawBookData$;
      let restoredPos = (await bookmarkData)?.exploredCharCount ?? 0;
      const [{ positionPromptApi }, { ReaderPositionPrompt }] = await Promise.all([
        import('$lib/sync/sync-service'),
        import('$lib/sync/reader-position-prompt')
      ]);
      if (positionPromptStopped) return;

      // WP8a: a Start over not applied on this device yet opens the book at the
      // start, before "Continue from...?" looks at other devices' places.
      const startedOver = await startOverOnOpen(localId, title, restoredPos);
      if (startedOver) restoredPos = 0;
      if (positionPromptStopped) return;

      // The reader's own reload (newer audiobook data) comes back to the page that was
      // showing, without saving it ("Only save my place by hand" still holds).
      const reloadPlace = takePlaceAfterReload(tabStorage(), localId);
      if (reloadPlace !== null && !startedOver && reloadPlace !== restoredPos) {
        jumpToPosition(reloadPlace, { save: false, record: false });
        restoredPos = reloadPlace;
      }

      positionPrompt = new ReaderPositionPrompt(positionPromptApi(), {
        livePos: () => exploredCharCount,
        total: () => bookCharCount,
        otherDialogOpen: () => dialogManager.dialogs$.getValue().length > 0,
        onDialogsClosed: (callback) => {
          const sub = dialogManager.dialogs$
            .pipe(filter((dialogs) => !dialogs.length))
            .subscribe(() => callback());
          return () => sub.unsubscribe();
        },
        onVisible: (callback) => {
          const listener = () => {
            if (document.visibilityState === 'visible') callback();
          };
          document.addEventListener('visibilitychange', listener);
          return () => document.removeEventListener('visibilitychange', listener);
        },
        ask: askPositionPrompt,
        jump: jumpToPromptedPosition,
        warn: (message) => logger.warn(message)
      });
      void positionPrompt.start(localId, title, restoredPos);
    } catch (error) {
      logger.warn(`Position prompt not started: ${(error as Error)?.message ?? error}`);
    }
  }

  function stopPositionPrompt() {
    positionPromptStopped = true;
    try {
      positionPrompt?.destroy();
      restorePromptKeys?.();
      const dialogs = dialogManager.dialogs$.getValue();
      if (dialogs.some((d) => d.component === PositionPromptDialog)) {
        dialogManager.dialogs$.next(dialogs.filter((d) => d.component !== PositionPromptDialog));
      }
    } catch {
      // never disturb leaving the reader
    }
  }

  function askPositionPrompt(prompt: PositionPrompt) {
    return new Promise<PromptRow | null>((resolve) => {
      const keysWereSkipped = $skipKeyDownListener$;
      skipKeyDownListener$.next(true);
      restorePromptKeys = () => {
        restorePromptKeys = undefined;
        skipKeyDownListener$.next(keysWereSkipped);
      };
      dialogManager.dialogs$.next([
        {
          component: PositionPromptDialog,
          props: {
            prompt,
            livePos: exploredCharCount,
            total: bookCharCount,
            sections: sectionList$.getValue(),
            resolver: (row: PromptRow | null) => {
              restorePromptKeys?.();
              resolve(row);
            }
          }
        }
      ]);
    });
  }

  // -------------------------------------------------------------------------
  // WP8a: book state (status, read-throughs, Start over). Isolated like the
  // prompt: every failure is logged and reading goes on unchanged.
  // -------------------------------------------------------------------------

  function noteBookCompletedForStatus(localId: number, title: string): Promise<void> {
    return import('$lib/sync/sync-service')
      .then(({ noteReaderBookCompleted }) => noteReaderBookCompleted(localId, title))
      .catch(() => {});
  }

  /** Resolves the catalog id, applies a pending Start over, and watches for new ones. */
  async function startOverOnOpen(localId: number, title: string, restoredPos: number) {
    try {
      const sync = await import('$lib/sync/sync-service');
      stateBookId = await sync.bookIdForLocalBook(localId, title);
      if (!stateBookId || positionPromptStopped) return false;
      const bookId = stateBookId;

      const off = await sync.bookStateApi().onChanged(
        (ids) => {
          if (ids.has(bookId)) void applyStartOverNow(bookId);
        },
        { remoteOnly: true }
      );
      if (positionPromptStopped) off();
      else stopStartOverWatch = off;

      return await applyPendingStartOver(bookId, restoredPos);
    } catch (error) {
      logger.warn(`Book state: ${(error as Error)?.message ?? error}`);
      return false;
    }
  }

  /** A sync brought a Start over for the open book (made on another device). */
  async function applyStartOverNow(bookId: string) {
    if (await applyPendingStartOver(bookId, exploredCharCount)) {
      void positionPrompt?.check(false);
    }
  }

  async function applyPendingStartOver(bookId: string, place: number) {
    try {
      const { readerPendingStartOver } = await import('$lib/sync/sync-service');
      const readThrough = await readerPendingStartOver(bookId, place);
      if (!readThrough || positionPromptStopped) return false;
      jumpToStart();
      startOverNotice = `Started over${
        readThrough.startedOn ? ` on ${readThrough.startedOn}` : ''
      }: reading again from the beginning.`;
      return true;
    } catch (error) {
      logger.warn(`Book state: ${(error as Error)?.message ?? error}`);
      return false;
    }
  }

  /**
   * Start over: to the first character, saved as the bookmark with the same
   * steps as the prompt's jump (local bookmark, position record carrying the
   * new read-through, old-sync upload), so old and new data agree. Saved also
   * with Manual Bookmark on: Start over is an explicit action.
   */
  function jumpToStart() {
    const dataId = getBookIdSync();
    if (!bookmarkManager || !dataId) return;

    const now = Date.now();
    autoStartGate?.noteSettling(now);
    statusGate?.noteSettling(now);
    if ($statisticsEnabled$ && !$isTrackerPaused$) {
      pauseTracker();
      restartTrackerAfterCharacterChangeOrTime(0);
    }

    // Character 1 is the first page in both modes (0 means "no bookmark" to the managers).
    bookmarkManager.scrollToBookmark(
      { dataId, exploredCharCount: 1, lastBookmarkModified: now, progress: 0 },
      customReadingPointScrollOffset
    );
    void saveJumpBookmark({ dataId, exploredCharCount: 0, lastBookmarkModified: now, progress: 0 });
  }

  /** WP8b: the lists this catalog book is in, like Book status (tracker paused, keys off). */
  async function openAddToCollection() {
    const bookId = stateBookId;
    if (!bookId || !$rawBookData$) return;
    showHeader = false;
    try {
      const { collectionsApi } = await import('$lib/sync/sync-service');
      const wasPaused = $statisticsEnabled$ ? $isTrackerPaused$ : true;
      pauseTracker();
      const keysWereSkipped = $skipKeyDownListener$;
      skipKeyDownListener$.next(true);
      await new Promise<void>((resolver) => {
        dialogManager.dialogs$.next([
          {
            component: AddToCollectionDialog,
            props: {
              bookId,
              title: $rawBookData$?.title ?? '',
              api: collectionsApi(),
              resolver
            }
          }
        ]);
      });
      skipKeyDownListener$.next(keysWereSkipped);
      if ($statisticsEnabled$ && !wasPaused) restartTrackerAfterCharacterChangeOrTime(1);
    } catch (error) {
      logger.warn(`Collections: ${(error as Error)?.message ?? error}`);
    }
  }

  async function openBookState() {
    const bookId = stateBookId;
    if (!bookId || !$rawBookData$) return;
    showHeader = false;
    try {
      const { bookStateApi } = await import('$lib/sync/sync-service');
      const wasPaused = $statisticsEnabled$ ? $isTrackerPaused$ : true;
      pauseTracker();
      const keysWereSkipped = $skipKeyDownListener$;
      skipKeyDownListener$.next(true);
      const result = await new Promise<'start-over' | null>((resolver) => {
        dialogManager.dialogs$.next([
          {
            component: BookStateDialog,
            props: {
              bookId,
              title: $rawBookData$?.title ?? '',
              charCount: bookCharCount || null,
              api: bookStateApi(),
              inReader: true,
              resolver
            }
          }
        ]);
      });
      skipKeyDownListener$.next(keysWereSkipped);
      if (result === 'start-over') {
        jumpToStart();
      } else if ($statisticsEnabled$ && !wasPaused) {
        restartTrackerAfterCharacterChangeOrTime(1);
      }
    } catch (error) {
      logger.warn(`Book state: ${(error as Error)?.message ?? error}`);
    }
  }

  /**
   * The prompt's one jump ("Back" in the jump history undoes it). Saved also with
   * Manual Bookmark on: answering "Continue there" is an explicit choice, like Start over.
   */
  function jumpToPromptedPosition(row: PromptRow) {
    jumpToPosition(row.target, { save: true, record: true });
  }

  /**
   * WP9's jump, shared by "Continue there", jump-history back/forward and (WP10c) search.
   * `save` keeps the target as the bookmark at once; `record` adds the place it leaves from
   * to the jump history.
   */
  function jumpToPosition(target: number, { save, record }: { save: boolean; record: boolean }) {
    const dataId = getBookIdSync();
    if (!bookmarkManager || !dataId) return;

    if (record) {
      recordJump();
    }

    // The jump is not reading: before auto-start it only settles the book; a
    // running tracker pauses and resumes from the new place (nothing counted).
    autoStartGate?.noteSettling(Date.now());
    statusGate?.noteSettling(Date.now());
    if ($statisticsEnabled$ && !$isTrackerPaused$) {
      pauseTracker();
      restartTrackerAfterCharacterChangeOrTime(0);
    }

    const data: BooksDbBookmarkData = {
      dataId,
      exploredCharCount: target,
      lastBookmarkModified: Date.now(),
      progress: bookCharCount ? target / bookCharCount : 0
    };
    // Character 0 means "no bookmark" to the managers; 1 is the first page (as jumpToStart).
    bookmarkManager.scrollToBookmark(
      target < 1 ? { ...data, exploredCharCount: 1 } : data,
      customReadingPointScrollOffset
    );

    // Keep the new place as the bookmark right away (the same steps as
    // bookmarkPage, with the exact target, so a slow section load can't save
    // a place on the way). Manual bookmarking leaves that to the user, as
    // when leaving the reader.
    if (save) {
      void saveJumpBookmark(data);
    }
  }

  async function saveJumpBookmark(data: BooksDbBookmarkData) {
    try {
      await database.putBookmark(data);
      if ($rawBookData$) recordShadowPosition(data.dataId, $rawBookData$.title, data);
      bookmarkData = Promise.resolve(data);
    } catch (error) {
      logger.warn(`Could not save the bookmark: ${(error as Error)?.message ?? error}`);
    }
  }

  async function scrollToBookmark() {
    const data = await bookmarkData;
    if (!data || !bookmarkManager) return;

    if (data.exploredCharCount !== exploredCharCount) {
      pauseTracker(true);
      recordJump();
    }

    bookmarkManager.scrollToBookmark(data, customReadingPointScrollOffset);
  }

  function onFullscreenClick() {
    showHeader = false;

    if (!fullscreenManager.fullscreenElement) {
      fullscreenManager.requestFullscreen(document.documentElement);
      return;
    }
    fullscreenManager.exitFullscreen();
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

  function changeChapter(offset: number) {
    if (!$sectionData$?.length) {
      return;
    }

    const [mainChapters, currentChapterIndex] = getChapterData($sectionData$);

    if (
      (!currentChapterIndex && offset === -1) ||
      (offset === 1 && currentChapterIndex === mainChapters.length - 1)
    ) {
      return;
    }

    const nextChapter = mainChapters[currentChapterIndex + offset];

    if (!nextChapter) {
      return;
    }

    if (nextChapter.startCharacter !== exploredCharCount) {
      pauseTracker(true);
    }

    nextChapter$.next(nextChapter.reference);
  }

  function openActionBackdrop() {
    dialogManager.dialogs$.next([
      {
        component: '<div/>'
      }
    ]);
  }

  // Leaving for Home, Library or Collections forgets the last book; Settings and
  // Statistics keep it (WP7b, opening the app).
  async function leaveReader(routeId: string, deleteLastItem = leavingForgetsLastBook(routeId)) {
    let message;

    try {
      blockDataUpdates = true;

      await tick();

      autoScroller?.off();
      wasTrackerPaused = true;
      isTrackerPaused$.next(true);

      if ($confirmClose$ && storedExploredCharacter !== exploredCharCount) {
        const leave = await confirmDestructive({
          ...leaveUnbookmarkedCopy(),
          testid: 'leave-unbookmarked-dialog'
        });

        if (!leave) {
          blockDataUpdates = false;
          return;
        }

        await tick();
      }

      openActionBackdrop();

      if (deleteLastItem) {
        await database.deleteLastItem();
      }

      if (!$manualBookmark$) {
        await bookmarkPage();
      }

      if ($statisticsEnabled$ && trackerElm) {
        const [hadError] = await trackerElm.flushUpdates(true);
        const sealed = await trackerElm.sealSession();

        // WP12: stats never block reading or leaving; the session is retried later.
        if (hadError || !sealed) {
          logger.warn('Stats: the reading session will be saved on the next try');
        }
      }

      dialogManager.dialogs$.next([]);
    } catch (error: any) {
      message = error.message;
    }

    if (message) {
      logger.error(message);

      dismissDialogs = false;
      dialogManager.dialogs$.next([
        {
          component: MessageDialog,
          props: {
            title: 'Error',
            message
          }
        }
      ]);
    }

    goto(`${pagePath}${routeId}`);
  }

  function handleSetCustomReadingPoint() {
    if (!$customReadingPointEnabled$ && !isPaginated) {
      return;
    }

    const contentEl = document.querySelector('.book-content');

    if (!contentEl) {
      return;
    }

    autoScroller?.off();

    if ($pauseTrackerOnCustomPointChange$) {
      pauseTracker();
    }

    if (isPaginated) {
      customReadingPointTop = window.innerHeight / 2 - 2;
      customReadingPointLeft = window.innerWidth / 2 - 2;
    }

    showHeader = false;
    isSelectingCustomReadingPoint = true;
    document.body.classList.add('cursor-crosshair');

    const {
      elLeftReferencePoint,
      elTopReferencePoint,
      elRightReferencePoint,
      elBottomReferencePoint,
      pointGap
    } = getReferencePoints(window, contentEl, $verticalMode$, firstDimensionMargin);

    merge(fromEvent(document, 'pointerup'), fromEvent(document, 'pointermove'))
      // eslint-disable-next-line rxjs/no-ignored-takewhile-value
      .pipe(takeWhile(() => isSelectingCustomReadingPoint))
      .subscribe((event: Event) => {
        if (!(event instanceof PointerEvent)) {
          return;
        }

        if (event.type === 'pointerup') {
          document.body.classList.remove('cursor-crosshair');
          isSelectingCustomReadingPoint = false;

          tick().then(() => {
            customReadingPointLeft = $verticalMode$ ? event.x : customReadingPointLeft;
            customReadingPointTop = $verticalMode$ ? customReadingPointTop : event.y;

            const result = getParagraphToPoint(customReadingPointLeft, customReadingPointTop);

            if (result) {
              pulseElement(result.parent, 'add', 0.5, 500);
            }

            if (isPaginated) {
              customReadingPointRange = result?.range;
            } else {
              let newPercentage = 0;

              if ($verticalMode$) {
                newPercentage = Math.ceil(
                  (Math.max(0, customReadingPointLeft - elLeftReferencePoint) /
                    (elRightReferencePoint - elLeftReferencePoint)) *
                    100
                );

                verticalCustomReadingPosition$.next(newPercentage);
              } else {
                newPercentage = Math.ceil(
                  (Math.max(0, customReadingPointTop - elTopReferencePoint) /
                    (elBottomReferencePoint - elTopReferencePoint)) *
                    100
                );

                horizontalCustomReadingPosition$.next(newPercentage);
              }

              customReadingPoint = newPercentage;
            }

            if ($pauseTrackerOnCustomPointChange$) {
              restartTrackerAfterCharacterChangeOrTime(1000);
            }
          });
        } else {
          const insideXBound =
            event.x >= elLeftReferencePoint + pointGap && event.x <= elRightReferencePoint;
          const insideYBound =
            event.y >= elTopReferencePoint && event.y <= elBottomReferencePoint - pointGap;

          if (isPaginated) {
            customReadingPointTop = insideYBound ? event.y : customReadingPointTop;
            customReadingPointLeft = insideXBound ? event.x : customReadingPointLeft;
          } else if ($verticalMode$ && insideXBound) {
            customReadingPointLeft = event.x;
          } else if (!$verticalMode$ && insideYBound) {
            customReadingPointTop = event.y;
          }
        }
      });
  }

  function pauseTracker(restartAfterCharacterChange = false) {
    if ($statisticsEnabled$ && !$isTrackerPaused$) {
      wasTrackerPaused = false;
      $isTrackerPaused$ = true;

      if (restartAfterCharacterChange) {
        restartTrackerAfterCharacterChangeOrTime();
      }
    }
  }

  function restartTrackerAfterCharacterChangeOrTime(timerAmount = 0) {
    if (!$statisticsEnabled$ || wasTrackerPaused) {
      return;
    }

    merge(fromEvent(document, PAGE_CHANGE), timerAmount ? timer(timerAmount) : NEVER)
      .pipe(debounceTime(200), take(1))
      .subscribe(() => {
        wasTrackerPaused = false;
        $isTrackerPaused$ = false;
      });
  }
</script>

<svelte:head>
  <title>{formatPageTitle($rawBookData$?.title ?? '')}</title>
</svelte:head>

{$collectReaderImageGallerySpoilerToggles$ ?? ''}
{$handleUpdateImageGalleryPictureSpoilers$ ?? ''}
<button class="fixed inset-x-0 top-0 z-10 h-8 w-full" on:click={() => (showHeader = true)} />
{#if showHeader}
  <div
    class="elevation-4 writing-horizontal-tb fixed inset-x-0 top-0 z-10 w-full"
    transition:fly|local={{ y: -300, easing: quintInOut, duration: $einkMode$ ? 0 : 400 }}
    use:clickOutside={() => (showHeader = false)}
  >
    <BookReaderHeader
      hasChapterData={!!$sectionData$?.length}
      hasText={!!bookCharCount}
      hasCustomReadingPoint={!!(
        ($customReadingPointEnabled$ || isPaginated) &&
        ((isPaginated && customReadingPointRange) ||
          (!isPaginated && customReadingPointLeft > -1 && customReadingPointTop > -1))
      )}
      showFullscreenButton={fullscreenManager.fullscreenEnabled}
      autoScrollMultiplier={$multiplier$}
      {hasBookmarkData}
      {canJumpBack}
      {canJumpForward}
      canReturnToMarker={returnMarkerPos !== undefined}
      hasBookState={!!stateBookId}
      canSearch={!!bookCharCount}
      canNote={!!bookCharCount}
      bind:isBookmarkScreen
      on:tocClick={() => {
        pauseTracker();

        showHeader = false;
        tocIsOpen$.next(true);
      }}
      on:jumpClick={handleJump}
      on:bookStateClick={openBookState}
      on:addToCollectionClick={openAddToCollection}
      on:completeBook={completeBook}
      on:setCustomReadingPoint={handleSetCustomReadingPoint}
      on:showCustomReadingPoint={() => {
        showHeader = false;
        showCustomReadingPoint = true;
      }}
      on:resetCustomReadingPoint={() => {
        showHeader = false;

        if ($pauseTrackerOnCustomPointChange$) {
          pauseTracker();
        }

        if (isPaginated) {
          customReadingPointRange = undefined;
        } else if ($verticalMode$) {
          verticalCustomReadingPosition$.next(100);
          customReadingPoint = 100;
        } else {
          horizontalCustomReadingPosition$.next(0);
          customReadingPoint = 0;
        }

        if ($pauseTrackerOnCustomPointChange$) {
          restartTrackerAfterCharacterChangeOrTime(1000);
        }
      }}
      on:fullscreenClick={onFullscreenClick}
      on:bookmarkClick={bookmarkPage}
      on:scrollToBookmarkClick={() => {
        showHeader = false;
        scrollToBookmark();
      }}
      on:statisticsClick={() => {
        // WP12b: the Stats page opens on this book when it has a library id.
        const query = stateBookId ? `?book=${encodeURIComponent(stateBookId)}` : '';

        leaveReader(`${mergeEntries.STATISTICS.routeId}${query}`, false);
      }}
      on:readerImageGalleryClick={() => {
        showHeader = false;
        showReaderImageGallery = true;
      }}
      on:settingsClick={() => leaveReader(mergeEntries.SETTINGS.routeId, false)}
      on:domainHintClick={onDomainHintClick}
      on:homeClick={() => leaveReader(mergeEntries.HOME.routeId)}
      on:libraryClick={() => leaveReader(mergeEntries.LIBRARY.routeId)}
      on:otherReaderClick={() => {
        // Picture reader, decision 16: this book opens in the picture reader from now on.
        if (stateBookId) leaveReader(readerSwitchPath(stateBookId, 'pictures'), false);
      }}
      on:zenClick={toggleZen}
      on:searchClick={openSearch}
      on:notesClick={() => openNotes()}
      on:appearanceClick={openAppearance}
      on:jumpBackClick={() => goJumpHistory('back')}
      on:jumpForwardClick={() => goJumpHistory('forward')}
      on:returnMarkerClick={returnToMarker}
      on:addBookmarkClick={addBookmarkHere}
      on:ankiEnrichClick={() => void enrichAnkiCard()}
      on:pacerClick={openPacerPanel}
      on:readAloudClick={openReadAloudPanel}
      on:shortcutsClick={openShortcuts}
    />
  </div>
{/if}

{#if $bookData$ && $rawBookData$}
  {#if $statisticsEnabled$}
    <BookReadingTracker
      fontColor={$themeOption$.fontColor}
      backgroundColor={$backgroundColor$}
      bookTitle={$rawBookData$.title}
      bookLocalId={$rawBookData$.id}
      sectionData={$sectionData$}
      {frozenPosition}
      {exploredCharCount}
      {bookCharCount}
      wordRatio={readerWords?.ratio ?? null}
      {autoScroller}
      {blockDataUpdates}
      bind:wasTrackerPaused
      bind:this={trackerElm}
      on:freezeCurrentLocation={freezeTrackerPosition}
      on:trackerAvailable={() => (showTrackerIcon = true)}
      on:trackerMenuClosed={() => {
        if (!wasTrackerPaused) {
          isTrackerPaused$.next(false);
        }

        isTrackerMenuOpen$.next(false);

        bookCompleted = false;
      }}
    />
  {/if}
  <StyleSheetRenderer styleSheet={$bookData$.styleSheet} />
  {#key readerKey}
    <BookReader
      bind:this={bookReaderRef}
      htmlContent={$bookData$.htmlContent}
      width={$containerViewportWidth$ ?? 0}
      height={$containerViewportHeight$ ?? 0}
      {fontFeatureSettings}
      {verticalTextOrientation}
      prioritizeReaderStyles={$prioritizeReaderStyles$}
      enableTextJustification={$enableTextJustification$}
      enableTextWrapPretty={$enableTextWrapPretty$}
      verticalMode={readerVertical}
      fontColor={$themeOption$?.fontColor}
      backgroundColor={$backgroundColor$}
      hintFuriganaFontColor={$themeOption$?.hintFuriganaFontColor}
      hintFuriganaShadowColor={$themeOption$?.hintFuriganaShadowColor}
      fontFamilyGroupOne={$fontFamilyGroupOne$}
      fontFamilyGroupTwo={$fontFamilyGroupTwo$}
      fontSize={$fontSize$ * $bookData$.textScale}
      lineHeight={$lineHeight$}
      textIndentation={$textIndentation$}
      textMarginValue={$textMarginValue$}
      hideSpoilerImage={$hideSpoilerImage$}
      hideFurigana={readerLayout.hideFurigana}
      furiganaStyle={readerLayout.furiganaStyle}
      viewMode={readerLayout.viewMode}
      secondDimensionMaxValue={readerLayout.secondDimensionMaxValue}
      {firstDimensionMargin}
      autoPositionOnResize={$autoPositionOnResize$}
      avoidPageBreak={$avoidPageBreak$}
      pageColumns={readerLayout.pageColumns}
      autoBookmark={$autoBookmark$}
      autoBookmarkTime={$autoBookmarkTime$}
      multiplier={$multiplier$}
      bind:exploredCharCount
      bind:bookCharCount
      bind:isBookmarkScreen
      bind:bookmarkData
      bind:autoScroller
      bind:bookmarkManager
      bind:pageManager
      bind:customReadingPoint
      bind:customReadingPointTop
      bind:customReadingPointLeft
      bind:customReadingPointScrollOffset
      bind:customReadingPointRange
      bind:showCustomReadingPoint
      on:bookmark={autoSavePlace}
      on:fontLanded={() => fontLanded$.next()}
      on:trackerPause={() => pauseTracker(true)}
      on:positionRestored={onPositionRestored}
    />
  {/key}
  {$initBookmarkData$ ?? ''}
  {$setBackgroundColor$ ?? ''}
  {$setWritingMode$ ?? ''}
  {$textSelector$ ?? ''}
  {$autoStartTracker$ ?? ''}
  {$firstPageTurnStatus$ ?? ''}
{:else}
  {$leaveIfBookMissing$ ?? ''}
{/if}

{#if showAppearance}
  <AppearancePanel
    opened={bookLanguage}
    changeLanguage={openBookLanguageDialog}
    on:close={closeAppearance}
  />
{/if}

{#if showPacerPanel}
  <PacerPanel
    supported={pacerSupported}
    running={pacerState.running}
    pausedFor={pacerState.pausedFor}
    ended={pacerState.ended}
    failed={pacerState.failed}
    loadSpeed={pacerSpeedEstimate}
    wordRatio={readerWords?.ratio ?? null}
    on:toggle={() => void togglePacer()}
    on:close={() => (showPacerPanel = false)}
  />
{/if}

{#if showReadAloudPanel}
  <ReadAloudPanel
    view={readAloudView}
    following={readAloudFollowing}
    highlightSupported={pacerSupported}
    api={readAloudApi}
    bookId={readAloudBookId}
    on:toggle={() => void toggleReadAloud()}
    on:stop={() => void readAloud?.stop()}
    on:skip={({ detail }) => void readAloud?.skip(detail)}
    on:here={() => void readAloudFromHere()}
    on:back={() => readAloudFollow?.back()}
    on:voiceChanged={() => readAloud?.noteVoiceChanged()}
    on:close={() => (showReadAloudPanel = false)}
  />
{/if}

{#if readerHighlights}
  <HighlightBar
    state={$highlightBarState}
    lastColor={highlightLastColor()}
    eink={$einkMode$}
    readAloud
    on:readAloud={() => void readAloudFromSelection()}
    on:color={({ detail }) => readerHighlights?.chooseColor(detail)}
    on:note={() => readerHighlights?.chooseNote()}
    on:quote={openQuoteImage}
    on:remove={() => readerHighlights?.chooseRemove()}
    on:undo={() => readerHighlights?.chooseUndo()}
    on:close={() => readerHighlights?.close()}
  />
{/if}

{#if languageNote && !showAppearance}
  <div
    class="c-reader-notice writing-horizontal-tb fixed inset-x-4 bottom-10 z-20 mx-auto flex max-w-md flex-wrap items-center justify-between gap-2 p-3"
    role="status"
    data-testid="language-note"
  >
    <span class="min-w-0 flex-1">{languageNote}</span>
    <button
      class="c-btn c-btn-secondary c-btn-sm"
      on:click={() => {
        languageNote = '';
        openAppearance();
      }}>Open Aa</button
    >
    <button class="c-btn c-btn-ghost c-btn-sm" on:click={() => (languageNote = '')}>OK</button>
  </div>
{/if}

{#if startOverNotice}
  <!-- WP8a: one line after a Start over moved the book to the start (tap to close). -->
  <button
    class="c-reader-notice writing-horizontal-tb fixed inset-x-4 top-4 z-20 mx-auto max-w-md p-3 text-left"
    role="status"
    data-testid="start-over-notice"
    on:click={() => (startOverNotice = '')}
  >
    {startOverNotice} <span class="underline">OK</span>
  </button>
{/if}

{#if whispersyncNotice}
  <!-- WP15c: newer audiobook data (position, subtitles or match) came from another device. -->
  <div
    class="c-reader-notice writing-horizontal-tb fixed inset-x-4 top-4 z-20 mx-auto flex max-w-md items-center gap-2 p-2"
    role="status"
    data-testid="whispersync-reload-notice"
  >
    <span class="grow px-1">Newer audiobook data from another device.</span>
    <button
      class="c-btn c-btn-secondary c-btn-sm shrink-0 px-3"
      data-testid="whispersync-reload"
      on:click={reloadForWhispersync}
    >
      Reload
    </button>
    <button
      class="c-btn c-btn-ghost c-btn-icon c-btn-sm"
      aria-label="Close"
      data-testid="whispersync-reload-close"
      on:click={() => (whispersyncNotice = false)}
    >
      ✕
    </button>
  </div>
{/if}

{#if ankiNotice}
  <!-- WP14: what "Enrich last Anki card" did, or why it couldn't. -->
  <div
    class="c-reader-notice writing-horizontal-tb fixed inset-x-4 top-4 z-20 mx-auto flex max-w-md items-center gap-2 p-2"
    role="status"
    data-testid="anki-notice"
    use:dismissOnOutsideTap={closeAnkiNotice}
  >
    {#if ankiRows.length && ankiRowsFor === ankiNotice}
      <div class="grow px-1" data-testid="anki-notice-text">
        {#each ankiRows as o}
          <div class="anki-card">
            {#if o.title}<p class="font-bold">{o.title}</p>{/if}
            <ul>
              {#each o.lines ?? [] as line}
                <li class="anki-row anki-{line.kind}">
                  <span class="anki-label">{line.label}</span>
                  <span class="anki-text">{line.text}</span>
                </li>
              {/each}
            </ul>
          </div>
        {/each}
      </div>
    {:else}
      <span class="grow px-1" data-testid="anki-notice-text">{ankiNotice}</span>
    {/if}
    {#if ankiNoticeSetup}
      <button
        class="c-btn c-btn-secondary c-btn-sm shrink-0 px-3"
        data-testid="anki-notice-setup"
        on:click={() => leaveReader(`${mergeEntries.SETTINGS.routeId}?tab=anki`, false)}
      >
        Set up fields
      </button>
    {/if}
    <!-- Also while sending: closing only hides it (the result still shows when done). -->
    <button
      class="c-btn c-btn-ghost c-btn-icon c-btn-sm"
      aria-label="Close"
      data-testid="anki-notice-close"
      on:click={closeAnkiNotice}
    >
      ✕
    </button>
  </div>
{/if}

{#if openNotice}
  <div
    class="c-reader-notice writing-horizontal-tb fixed inset-x-4 top-4 z-20 mx-auto max-w-md overflow-hidden"
    role="status"
    data-testid="open-notice"
  >
    <button class="w-full p-3 text-left" on:click={() => (openNotice = '')}>
      {openNotice} <span class="underline">OK</span>
    </button>
  </div>
{/if}

{#if $tocIsOpen$ && $sectionData$}
  <div
    class="writing-horizontal-tb fixed top-0 left-0 z-[60] flex h-full w-full max-w-xl flex-col justify-between"
    style:color={$themeOption$?.fontColor}
    style:background-color={$backgroundColor$}
    in:fly|local={{ x: -100, duration: $einkMode$ ? 0 : 100, easing: quintInOut }}
    use:clickOutside={() => {
      if ($statisticsEnabled$ && !wasTrackerPaused) {
        isTrackerPaused$.next(false);
      }
      tocIsOpen$.next(false);
    }}
  >
    <BookToc
      sectionData={$sectionData$}
      verticalMode={$verticalMode$}
      {exploredCharCount}
      wordRatio={readerWords?.ratio}
      {wasTrackerPaused}
    />
  </div>
{/if}

{#if showReaderImageGallery}
  <BookReaderImageGallery
    fontColor={$themeOption$.fontColor}
    backgroundColor={$backgroundColor$}
    on:close={() => (showReaderImageGallery = false)}
  />
{/if}

{#if (isSelectingCustomReadingPoint && !$isMobile$) || (!isPaginated && showCustomReadingPoint)}
  <div
    class="fixed left-0 z-20 h-[1px] w-full border border-red-500"
    style:top={`${customReadingPointTop}px`}
  />
  <div
    class="fixed top-0 z-20 h-full w-[1px] border border-red-500"
    style:left={`${customReadingPointLeft}px`}
  />
{/if}

{#if $enableTapEdgeToFlip$ && isPaginated && !$skipKeyDownListener$}
  <button
    class="fixed left-0 z-10 w-5"
    class:ttu-page-held={$pageTurnAnimation$ === 'curl' && !$einkMode$}
    data-ttu-page-edge
    on:click={(ev) => turnPageByUser(pageManager, $verticalMode$ ? 1 : -1, ev.clientY || undefined)}
    style:height={tapButtonHeight}
    style:top={tapButtonTop}
  />
  <button
    class="fixed right-0 z-10 w-5"
    class:ttu-page-held={$pageTurnAnimation$ === 'curl' && !$einkMode$}
    data-ttu-page-edge
    on:click={(ev) => turnPageByUser(pageManager, $verticalMode$ ? -1 : 1, ev.clientY || undefined)}
    style:height={tapButtonHeight}
    style:top={tapButtonTop}
  />
{/if}

{#if showSpinner}
  <div class="fixed inset-0 flex h-full w-full items-center justify-center text-7xl">
    <Fa icon={faSpinner} spin />
  </div>
{/if}

<div
  id="ttu-page-footer"
  tabindex="0"
  role="button"
  class="writing-horizontal-tb fixed bottom-0 left-0 z-10 flex h-8 w-full items-center justify-between text-xs leading-none"
  class:ttu-zen={$zenMode$}
  data-testid="reader-footer"
  style:color={$themeOption$?.tooltipTextFontColor}
  on:click={() => (showFooter = !showFooter)}
  on:keyup={dummyFn}
>
  <div class="flex h-full">
    {#each bottomBarEntries as entry (entry.id)}
      {#if entry.id === 'tracker'}
        {#if entry.shown && showTrackerIcon}
          <div
            role="button"
            title="Tap to pause or resume the Tracker, long-press to open the Tracker Menu"
            class="flex h-full w-8 items-center justify-center text-sm sm:text-lg"
            class:text-red-500={$isTrackerPaused$}
            class:animate-pulse={frozenPosition > -1}
            use:longPressHandler={{
              onTap: toggleTrackerManually,
              onLongPress: openTrackerMenu,
              getDuration: () => $trackerLongPressTime$
            }}
          >
            <Fa icon={$isTrackerPaused$ ? faPlay : faPause} />
          </div>
        {/if}
      {:else if entry.id === 'anki'}
        {#if entry.shown}
          <!-- WP14: one tap to enrich the last Anki card (opt-in per device). -->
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
      {:else if entry.id === 'pacer'}
        {#if entry.shown && $pacerMode$ !== 'off' && pacerSupported}
          <!-- Season 2 pacer: shown only while a pacer mode is picked (off by default). -->
          <div
            tabindex="0"
            role="button"
            title="Pacer: start or pause (S)"
            aria-label={pacerState.running ? 'Pause the pacer' : 'Start the pacer'}
            class="flex h-full min-w-[3rem] items-center justify-center gap-1 text-sm sm:text-lg"
            data-testid="footer-pacer"
            data-running={pacerState.running ? '1' : '0'}
            on:click|stopPropagation={() => void togglePacer()}
            on:keyup={dummyFn}
          >
            <Fa icon={faGaugeHigh} />
            <Fa icon={pacerState.running ? faPause : faPlay} size="xs" />
          </div>
        {/if}
      {:else if entry.id === 'readAloud'}
        {#if entry.shown || readAloudActive}
          <!-- Season 2 Phase 12 session 3: read-aloud (opt-in per device; shown while it is on). -->
          <div
            tabindex="0"
            role="button"
            title="Read aloud: play or pause (V)"
            aria-label={readAloudPlaying ? 'Pause read-aloud' : 'Read aloud'}
            class="flex h-full min-w-[3rem] items-center justify-center gap-1 text-sm sm:text-lg"
            class:animate-pulse={readAloudView.phase === 'waiting' ||
              readAloudView.phase === 'preparing'}
            data-testid="footer-read-aloud"
            data-phase={readAloudView.phase}
            on:click|stopPropagation={() => void toggleReadAloud()}
            on:keyup={dummyFn}
          >
            <Fa icon={faVolumeHigh} />
            <Fa icon={readAloudPlaying ? faPause : faPlay} size="xs" />
          </div>
          {#if readAloudActive && !readAloudFollowing}
            <div
              tabindex="0"
              role="button"
              title="Back to the sentence being read"
              class="flex h-full items-center px-2 text-xs sm:text-sm"
              data-testid="footer-read-aloud-back"
              on:click|stopPropagation={() => readAloudFollow?.back()}
              on:keyup={dummyFn}
            >
              ↩ Voice
            </div>
          {/if}
        {/if}
      {:else if entry.id === 'returnMarker'}
        {#if entry.shown && returnMarkerPos !== undefined && !returnMarkerOnScreen && bookCharCount}
          <!-- WP11b: where you were reading before jumping (opt-in per device). -->
          <div
            tabindex="0"
            role="button"
            title="Back to where you were reading"
            class="flex h-full items-center px-2 text-xs sm:text-sm"
            data-testid="footer-return-marker"
            on:click|stopPropagation={returnToMarker}
            on:keyup={dummyFn}
          >
            ↩ {((returnMarkerPos / bookCharCount) * 100).toFixed(1)}%
          </div>
        {/if}
      {:else if entry.id === 'audiobook'}
        <!-- Hidden, the audiobook's bar part takes no room and can't be seen, but whispersync
             stays mounted: its keys, playback, side menu and dialogs work as before. -->
        <div class="flex h-full" class:ttu-bar-hidden={!entry.shown} data-bottom-id="audiobook">
          <div
            bind:this={whisperContainerEl}
            class="h-full"
            on:click|stopPropagation
            on:keyup={dummyFn}
            role="none"
          >
            {#if $rawBookData$ && bookContentEl && readerDb && whispersync && whispersyncReady && !whispersyncHidden}
              <AudioBookMenu
                componentContainerElement={whisperContainerEl}
                bookContentElement={bookContentEl}
                currentBookId={$rawBookData$.id}
                readerDatabase={readerDb}
                externalElementHtml={$rawBookData$.elementHtml}
                externalBlobs={$rawBookData$.blobs}
                externalBookData={$rawBookData$}
                linkedAudio={whispersync.linkedAudio}
              />
            {/if}
          </div>
        </div>
      {/if}
    {/each}
  </div>
  {#if showFooter && bookCharCount}
    <!-- prettier-ignore -->
    {@const currentProgress = [
      $showCharacterCounter$
        ? readerWords
          ? `${charsToWords(exploredCharCount, readerWords.ratio)} / ${readerWords.total} words`
          : `${exploredCharCount} / ${bookCharCount}`
        : '',
      $showPercentage$ ? `${((exploredCharCount / bookCharCount) * 100).toFixed(2)}%` : '',
      $showFooterChapterCharacterCounter$ || $showFooterChapterPercentage$ ? 'T' : ''
    ]
      .filter(Boolean)
      .join(' ')}
    <div
      tabindex="0"
      role="button"
      title="Click to copy Progress"
      class="writing-horizontal-tb fixed bottom-2 right-2 z-10 text-xs leading-none select-none whitespace-pre"
      class:invisible={!$showCharacterCounter$ &&
        !$showPercentage$ &&
        !$showFooterChapterCharacterCounter$ &&
        !$showFooterChapterPercentage$ &&
        !timeLeftText}
      style:color={$themeOption$?.tooltipTextFontColor}
      style:right={onTrackState ? '2.5rem' : null}
      data-testid="footer-progress"
      on:click|stopPropagation={({ target }) => {
        if (!$showCharacterCounter$ && !$showPercentage$) {
          return;
        }

        copyCurrentProgress(currentProgress.replace(/ T$/, ''));

        if (target instanceof HTMLElement) {
          pulseElement(target.parentElement || target, 'add', 0.5, 500);
        }
      }}
      on:keyup={dummyFn}
    >
      {#if timeLeftText}
        <span class="mr-4" data-testid="footer-time-left">{timeLeftText}</span>
      {/if}
      <!-- On a phone the unit is said once, by the whole book's figure: twice runs over the buttons. -->
      <!-- prettier-ignore -->
      <span class="mr-4" class:invisible={!footerChapterProgress} data-testid="footer-chapter">{chapterFigure}{#if chapterRest !== undefined}<span class={$showCharacterCounter$ ? 'hidden sm:inline' : ''}>{' words'}</span>{chapterRest}{/if}</span>
      <span class:invisible={!$showCharacterCounter$ && !$showPercentage$}>{currentProgress}</span>
    </div>
  {/if}
  {#if onTrackState}
    <!-- Season 2 §9: the on-track dot at the right end (opt-in per device); Zen hides it. -->
    <OnTrackDot
      state={onTrackState}
      lines={onTrackLines}
      note={onTrackNote}
      eink={$einkMode$}
      barColor={$themeOption$?.tooltipTextFontColor ?? 'currentColor'}
      fontColor={$themeOption$?.fontColor ?? '#000'}
      backgroundColor={$themeOption$?.backgroundColor ?? '#fff'}
      bind:open={onTrackOpen}
      on:stats={() => leaveReader(mergeEntries.STATISTICS.routeId, false)}
    />
  {/if}
</div>

{#if bookCompleted && !$einkMode$}
  <BookCompletionConfetti {confettiWidthModifier} {confettiMaxRuns} {window} />
{/if}

<svelte:window
  on:keydown={onKeydown}
  on:beforeunload={handleUnload}
  on:resize={() => {
    if ($statisticsEnabled$ && !$isTrackerPaused$) {
      pauseTracker();

      merge(fromEvent(document, PAGE_CHANGE), timer(1000))
        .pipe(debounceTime(1000), take(1))
        .subscribe(() => {
          restartTrackerAfterCharacterChangeOrTime(1000);
        });
    }
  }}
/>

<style>
  /*
   * WP10a Zen mode: the bottom bar is hidden but keeps its space, so the page layout (and
   * the reading position) does not change. Whispersync renders its side menu, dialogs and
   * line menu inside the bar, so those stay visible.
   */
  :global(#ttu-page-footer.ttu-zen) {
    visibility: hidden;
  }

  :global(#ttu-page-footer.ttu-zen .ttu-whispersync-container),
  :global(#ttu-page-footer.ttu-zen .ttu-whispersync-dialog) {
    visibility: visible;
  }

  /*
   * Reader toolbars session 1: the audiobook entry set to hidden. Its bar part takes no room
   * and can't be seen or tapped; whispersync's side menu, dialogs and line menu still show.
   */
  .ttu-bar-hidden {
    width: 0;
    visibility: hidden;
  }

  .ttu-bar-hidden :global(.ttu-whispersync-container),
  .ttu-bar-hidden :global(.ttu-whispersync-dialog) {
    visibility: visible;
  }

  /* The Anki banner: one row per outcome, a coloured label then the parts. */
  .anki-card + .anki-card {
    margin-top: 0.5rem;
  }
  .anki-row {
    display: flex;
    gap: 0.75rem;
    padding: 0.375rem 0;
    line-height: 1.35;
  }
  /* A thin line between the sections, in the notice's own text colour. */
  .anki-row + .anki-row {
    border-top: 1px solid var(--c-line);
  }
  .anki-label {
    flex: none;
    width: 5.25rem;
    font-weight: 600;
  }
  .anki-card > p {
    padding-bottom: 0.25rem;
  }
  .anki-text {
    min-width: 0;
    overflow-wrap: anywhere;
  }
  /* The app's own tokens, so light, dark and E-ink all follow the theme. */
  .anki-added .anki-label,
  .anki-replaced .anki-label {
    color: var(--c-label);
  }
  .anki-kept .anki-label,
  .anki-info .anki-label,
  .anki-waiting .anki-label {
    color: var(--c-muted);
  }
  .anki-skipped .anki-label {
    color: var(--c-danger);
  }
</style>
