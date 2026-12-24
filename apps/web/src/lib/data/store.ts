/**
 * @license BSD-3-Clause
 * Copyright (c) 2026, ッツ Reader Authors
 * All rights reserved.
 */

import { browser } from '$app/environment';
import {
  ReaderImageGalleryAvailableKeybind,
  type ReaderImageGalleryKeybindMap
} from '$lib/components/book-reader/book-reader-image-gallery/book-reader-image-gallery';
import {
  ReadingGoalFrequency,
  TrackerAutoPause,
  TrackerSkipThresholdAction
} from '$lib/components/book-reader/book-reading-tracker/book-reading-tracker';
import { HeatmapDataAggregration } from '$lib/components/statistics/statistics-heatmap/statistics-heatmap';
import { BlurMode } from '$lib/data/blur-mode';
import type { ReadingGoal } from '$lib/data/reading-goal';
import { writableSubject } from '$lib/functions/svelte/store';
import { map } from 'rxjs';
import { BookReaderAvailableKeybind, type BookReaderKeybindMap } from './book-reader-keybind';
import { DatabaseService } from './database/books-db/database.service';
import { createBooksDb } from './database/books-db/factory';
import { FuriganaStyle } from './furigana-style';
import { ImportHTMLFixMode } from './import-html-fix-mode';
import { writableBooleanLocalStorageSubject } from './internal/writable-boolean-local-storage-subject';
import { writableNumberLocalStorageSubject } from './internal/writable-number-local-storage-subject';
import { writableObjectLocalStorageSubject } from './internal/writable-object-local-storage-subject';
import type { TextMarginMode } from './text-margin-mode';
import type { CustomTheme } from './theme-option';
import type { VerticalTextOrientation } from './vertical-text-orientation';
import type { PageTurnAnimation } from './page-turn-animation';
import { ViewMode } from './view-mode';
import type { WritingMode } from './writing-mode';
import { writableSetLocalStorageSubject } from './internal/writable-set-local-storage-subject';
import { writableStringLocalStorageSubject } from './internal/writable-string-local-storage-subject';

// Reader toolbars session 1: the two per-device lists (see lib/reader-toolbar/settings.ts).
export { readerBottomBar$, readerToolbar$ } from '$lib/reader-toolbar/settings';

export const theme$ = writableStringLocalStorageSubject()('theme', 'light-theme');
export const customThemes$ = writableObjectLocalStorageSubject<Record<string, CustomTheme>>()(
  'customThemes',
  {}
);

/** WP10d: switch the reader theme with the system's light/dark setting (per device). */
export const followSystemTheme$ = writableBooleanLocalStorageSubject()('followSystemTheme', false);

/** WP10d: theme used while the system is light ('' = the theme in use when following started). */
export const lightTheme$ = writableStringLocalStorageSubject()('lightTheme', '');

/** WP10d: theme used while the system is dark ('' = the built-in dark theme). */
export const darkTheme$ = writableStringLocalStorageSubject()('darkTheme', '');

/**
 * WP10d: E-ink mode (per device): pure black on white everywhere, no grays, shadows,
 * tinted backgrounds, transitions or animations. The reader ignores its theme while on.
 */
export const einkMode$ = writableBooleanLocalStorageSubject()('einkMode', false);
export const multiplier$ = writableNumberLocalStorageSubject()('autoScrollMultiplier', 20);
export const fontFamilyGroupOne$ = writableStringLocalStorageSubject()(
  'fontFamilyGroupOne',
  'Noto Serif JP'
);
export const fontFamilyGroupTwo$ = writableStringLocalStorageSubject()(
  'fontFamilyGroupTwo',
  'Noto Sans JP'
);
export const fontSize$ = writableNumberLocalStorageSubject()('fontSize', 20);
export const lineHeight$ = writableNumberLocalStorageSubject()('lineHeight', 1.65);
export const textIndentation$ = writableNumberLocalStorageSubject()('textIndentation', 0);
export const textMarginValue$ = writableNumberLocalStorageSubject()('textMarginValue', 0);
export const hideSpoilerImage$ = writableBooleanLocalStorageSubject()('hideSpoilerImage', true);
export const hideSpoilerImageMode$ = writableStringLocalStorageSubject<BlurMode>()(
  'hideSpoilerImageMode',
  BlurMode.AFTER_TOC
);
export const hideFurigana$ = writableBooleanLocalStorageSubject()('hideFurigana', false);
export const furiganaStyle$ = writableStringLocalStorageSubject<FuriganaStyle>()(
  'furiganaStyle',
  FuriganaStyle.Partial
);
export const writingMode$ = writableStringLocalStorageSubject<WritingMode>()(
  'writingMode',
  'vertical-rl'
);
export const enableVerticalFontKerning$ = writableBooleanLocalStorageSubject()(
  'enableVerticalFontKerning',
  false
);
export const enableFontVPAL$ = writableBooleanLocalStorageSubject()('enableFontVPAL', false);
export const verticalTextOrientation$ =
  writableStringLocalStorageSubject<VerticalTextOrientation>()('verticalTextOrientation', 'mixed');
export const prioritizeReaderStyles$ = writableBooleanLocalStorageSubject()(
  'prioritizeReaderStyles',
  false
);
export const enableTextJustification$ = writableBooleanLocalStorageSubject()(
  'enableTextJustification',
  false
);
export const enableTextWrapPretty$ = writableBooleanLocalStorageSubject()(
  'enableTextWrapPretty',
  false
);
export const textMarginMode$ = writableStringLocalStorageSubject<TextMarginMode>()(
  'textMarginMode',
  'auto'
);
/**
 * The look settings of the languages but Japanese, whose are the settings above
 * (lib/reader-language/language-looks.ts): only what was changed is kept.
 */
export interface StoredLanguageLook {
  own?: Record<string, unknown>;
  /** Uses this language's settings instead. */
  same?: string;
}
export const languageLooks$ = writableObjectLocalStorageSubject<
  Record<string, StoredLanguageLook>
>()('languageLooks', {});
/** "Books with no known language": the language they are taken for. */
export const unknownBookLanguage$ = writableStringLocalStorageSubject()(
  'unknownBookLanguage',
  'ja'
);
/** The note on the first book shown with another language's settings was shown here. */
export const languageLookNoted$ = writableBooleanLocalStorageSubject()('languageLookNoted', false);
export const enableReaderWakeLock$ = writableBooleanLocalStorageSubject()(
  'enableReaderWakeLock',
  false
);
export const verticalMode$ = writingMode$.pipe(map((writingMode) => writingMode === 'vertical-rl'));
export const showCharacterCounter$ = writableBooleanLocalStorageSubject()(
  'showCharacterCounter',
  true
);
export const showPercentage$ = writableBooleanLocalStorageSubject()('showPercentage', true);
export const showFooterChapterCharacterCounter$ = writableBooleanLocalStorageSubject()(
  'showFooterChapterCharacterCounter',
  false
);
export const showFooterChapterPercentage$ = writableBooleanLocalStorageSubject()(
  'showFooterChapterPercentage',
  false
);
export const viewMode$ = writableStringLocalStorageSubject<ViewMode>()(
  'viewMode',
  ViewMode.Paginated
);

export const secondDimensionMaxValue$ = writableNumberLocalStorageSubject()(
  'secondDimensionMaxValue',
  0
);
export const firstDimensionMargin$ = writableNumberLocalStorageSubject()('firstDimensionMargin', 0);

export const swipeThreshold$ = writableNumberLocalStorageSubject()('swipeThreshold', 10);

export const disableWheelNavigation$ = writableBooleanLocalStorageSubject()(
  'disableWheelNavigation',
  false
);

export const autoPositionOnResize$ = writableBooleanLocalStorageSubject()(
  'autoPositionOnResize',
  true
);

export const avoidPageBreak$ = writableBooleanLocalStorageSubject()('avoidPageBreak', false);

export const pauseTrackerOnCustomPointChange$ = writableBooleanLocalStorageSubject()(
  'pauseTrackerOnCustomPointChange',
  true
);

export const customReadingPointEnabled$ = writableBooleanLocalStorageSubject()(
  'customReadingPointEnabled',
  false
);

export const selectionToBookmarkEnabled$ = writableBooleanLocalStorageSubject()(
  'selectionToBookmarkEnabled',
  false
);

export const enableTapEdgeToFlip$ = writableBooleanLocalStorageSubject()(
  'enableTapEdgeToFlip',
  false
);

/** WP10a: Zen mode hides the reader's bottom bar (per device, remembered across books). */
export const zenMode$ = writableBooleanLocalStorageSubject()('zenMode', false);

/** WP10a: a horizontal mouse drag that selected no text turns the page. */
export const mouseDragPageTurn$ = writableBooleanLocalStorageSubject()('mouseDragPageTurn', true);

/** WP10a: how far (px) a mouse drag must move sideways to turn the page. */
export const mouseDragThreshold$ = writableNumberLocalStorageSubject()('mouseDragThreshold', 80);

/** How a page turns in pages mode: at once ('off', as always), or like paper ('curl'). */
export const pageTurnAnimation$ = writableStringLocalStorageSubject<PageTurnAnimation>()(
  'pageTurnAnimation',
  'off'
);

/** How long the page curl takes (ms). */
export const pageCurlDuration$ = writableNumberLocalStorageSubject()('pageCurlDuration', 450);

/** WP10b: how many places the jump history keeps on each side (back and forward). */
export const jumpHistoryLimit$ = writableNumberLocalStorageSubject()('jumpHistoryLimit', 50);

/** WP11a: the highlight color used by `H` and the bar's Note button (1-5). */
export const highlightLastColor$ = writableNumberLocalStorageSubject()('highlightLastColor', 1);

/**
 * WP11a: when a book's file changed, a highlight whose text is still in the book but whose
 * surroundings changed is placed again only within this many characters of its old place.
 */
export const highlightRefindChars$ = writableNumberLocalStorageSubject()(
  'highlightRefindChars',
  2000
);

/**
 * WP11a: show the highlight bar for any text selection in the book, not only after a
 * long-press or a mouse drag (for browsers that don't report a long-press).
 */
export const highlightBarAnySelection$ = writableBooleanLocalStorageSubject()(
  'highlightBarAnySelection',
  false
);

export const confirmClose$ = writableBooleanLocalStorageSubject()('confirmClose', false);

export const manualBookmark$ = writableBooleanLocalStorageSubject()('manualBookmark', false);

export const autoBookmark$ = writableBooleanLocalStorageSubject()('autoBookmark', true);

export const autoBookmarkTime$ = writableNumberLocalStorageSubject()('autoBookmarkTime', 3);

export const pageColumns$ = writableNumberLocalStorageSubject()('pageColumns', 0);

export const requestPersistentStorage$ = writableBooleanLocalStorageSubject()(
  'requestPersistentStorage',
  true
);

export const importHTMLFixMode$ = writableStringLocalStorageSubject<ImportHTMLFixMode>()(
  'importHTMLFixMode',
  ImportHTMLFixMode.OFF
);

export const restrictImportFixToAnchor$ = writableBooleanLocalStorageSubject()(
  'restrictImportFixToAnchor',
  true
);

// WP15e: the old sync's settings (cache, auto import/export, save behavior, placeholders,
// storage sources, sync target, merge modes) were removed with it. Their localStorage
// values are left alone; nothing reads them any more.

export const keepLocalStatisticsOnDeletion$ = writableBooleanLocalStorageSubject()(
  'keepLocalStatisticsOnDeletion',
  true
);

export const overwriteBookCompletion$ = writableBooleanLocalStorageSubject()(
  'overwriteBookCompletion',
  false
);

export const startDayHoursForTracker$ = writableNumberLocalStorageSubject()(
  'startDayHoursForTracker',
  0
);

/** WP12: the first day of a stats week, 0 = Sunday … 6 = Saturday (global, default Monday). */
export const statsWeekStart$ = writableNumberLocalStorageSubject()('statsWeekStart', 1);

/** WP12c: tracked minutes a period needs before a speed goal counts (global). */
export const speedGoalMinMinutes$ = writableNumberLocalStorageSubject()('speedGoalMinMinutes', 15);

/** WP12c: time left uses the newest N minutes of reading in the book (per device). */
export const timeLeftRecentMinutes$ = writableNumberLocalStorageSubject()(
  'timeLeftRecentMinutes',
  60
);

/** WP12c: with less reading than this in the book, time left uses the overall speed. */
export const timeLeftMinMinutes$ = writableNumberLocalStorageSubject()('timeLeftMinMinutes', 10);

/** WP12c: time left in the reader's bottom bar (per device; off by default). */
export const bottomBarTimeLeft$ = writableStringLocalStorageSubject<
  'off' | 'chapter' | 'book' | 'both'
>()('bottomBarTimeLeft', 'off');

/**
 * Season 2 §9: the on-track dot at the right end of the reader's bottom bar (per device,
 * off by default), and how week and month goals are judged (`lib/stats/on-track.ts`).
 */
export const onTrackDot$ = writableBooleanLocalStorageSubject()('onTrackDot', false);

export const onTrackDotRule$ = writableStringLocalStorageSubject<'pace' | 'share'>()(
  'onTrackDotRule',
  'pace'
);

/**
 * Season 2 pacer (per device, decided with the user 2026-11-15). Mode off by default: the
 * reader is unchanged until a mode is picked. Speed in characters per hour, like the stats.
 */
export const pacerMode$ = writableStringLocalStorageSubject<
  'off' | 'paragraph' | 'reveal' | 'disappear' | 'reveal-disappear'
>()('pacerMode', 'off');

export const pacerSpeed$ = writableNumberLocalStorageSubject()('pacerSpeed', 18000);
/** English library part G: the pacer speed for books counted in words, in words per minute. */
export const pacerWordsPerMinute$ = writableNumberLocalStorageSubject()('pacerWordsPerMinute', 250);

/** Turn the page (scroll, in continuous mode) at the end of the screen, else wait. */
export const pacerTurnPages$ = writableBooleanLocalStorageSubject()('pacerTurnPages', true);

/** Disappearing text: characters kept visible behind the reading point. */
export const pacerKeepBehind$ = writableNumberLocalStorageSubject()('pacerKeepBehind', 40);

/** E-ink mode moves in steps: a sentence or a line at a time. */
export const pacerEinkStep$ = writableStringLocalStorageSubject<'sentence' | 'line'>()(
  'pacerEinkStep',
  'sentence'
);

/** Seconds after a dictionary popup closes before the pacer goes on (0 = stays paused). */
export const pacerLookupResume$ = writableNumberLocalStorageSubject()('pacerLookupResume', 1);

/** Minutes without touch, key or mouse before the pacer pauses itself (0 = never). */
export const pacerIdleMinutes$ = writableNumberLocalStorageSubject()('pacerIdleMinutes', 0);

/** Seconds on a page without text (a full-page illustration) before the pacer turns it. */
export const pacerTextlessPageSeconds$ = writableNumberLocalStorageSubject()(
  'pacerTextlessPageSeconds',
  3
);

export const statisticsEnabled$ = writableBooleanLocalStorageSubject()('statisticsEnabled', true);

export const trackerAutoPause$ = writableStringLocalStorageSubject<TrackerAutoPause>()(
  'trackerAutoPause',
  TrackerAutoPause.MODERATE
);

export const openTrackerOnCompletion$ = writableBooleanLocalStorageSubject()(
  'openTrackerOnCompletion',
  true
);

export const addCharactersOnCompletion$ = writableBooleanLocalStorageSubject()(
  'addCharactersOnCompletion',
  false
);

export const trackerAutostartTime$ = writableNumberLocalStorageSubject()('trackerAutoStartTime', 3);

export const trackerIdleTime$ = writableNumberLocalStorageSubject()('trackerIdleTime', 180);

export const trackerLongPressTime$ = writableNumberLocalStorageSubject()(
  'trackerLongPressTime',
  500
);

export const trackerForwardSkipThreshold$ = writableNumberLocalStorageSubject()(
  'trackerForwardSkipThreshold',
  2700
);

export const trackerBackwardSkipThreshold$ = writableNumberLocalStorageSubject()(
  'trackerBackwardSkipThreshold',
  2700
);

export const trackerSkipThresholdAction$ =
  writableStringLocalStorageSubject<TrackerSkipThresholdAction>()(
    'trackerSkipThresholdAction',
    TrackerSkipThresholdAction.IGNORE
  );

export const trackerPopupDetection$ = writableBooleanLocalStorageSubject()(
  'trackerPopupDetection',
  false
);

export const adjustStatisticsAfterIdleTime$ = writableBooleanLocalStorageSubject()(
  'adjustStatisticsAfterIdleTime',
  true
);

export const readingGoal$ = writableObjectLocalStorageSubject<ReadingGoal>()('readingGoal', {
  timeGoal: 0,
  characterGoal: 0,
  goalFrequency: ReadingGoalFrequency.DAILY,
  goalStartDate: '',
  lastGoalModified: Date.now()
});

export const lastBlurredTrackerItems$ = writableSetLocalStorageSubject<string>()(
  'lastBlurredTrackerItems',
  new Set<string>()
);

export const lastReadingGoalsModified$ = writableNumberLocalStorageSubject()(
  'lastReadingGoalsModified',
  0
);

export const confirmStatisticsDeletion$ = writableBooleanLocalStorageSubject()(
  'confirmStatisticsDeletion',
  true
);

export const lastReadingDataHeatmapAggregationMode$ =
  writableStringLocalStorageSubject<HeatmapDataAggregration>()(
    'lastReadingDataHeatmapAggregationMode',
    HeatmapDataAggregration.ALL_TIME
  );

export const fileCountData$ = writableSubject<Record<string, number> | undefined>(undefined);

export const bookReaderKeybindMap$ = writableSubject<BookReaderKeybindMap>({
  KeyB: BookReaderAvailableKeybind.BOOKMARK,
  b: BookReaderAvailableKeybind.BOOKMARK,
  KeyR: BookReaderAvailableKeybind.JUMP_TO_BOOKMARK,
  r: BookReaderAvailableKeybind.JUMP_TO_BOOKMARK,
  PageDown: BookReaderAvailableKeybind.NEXT_PAGE,
  pagedown: BookReaderAvailableKeybind.NEXT_PAGE,
  PageUp: BookReaderAvailableKeybind.PREV_PAGE,
  pageup: BookReaderAvailableKeybind.PREV_PAGE,
  Space: BookReaderAvailableKeybind.AUTO_SCROLL_TOGGLE,
  ' ': BookReaderAvailableKeybind.AUTO_SCROLL_TOGGLE,
  KeyA: BookReaderAvailableKeybind.AUTO_SCROLL_INCREASE,
  a: BookReaderAvailableKeybind.AUTO_SCROLL_INCREASE,
  KeyD: BookReaderAvailableKeybind.AUTO_SCROLL_DECREASE,
  d: BookReaderAvailableKeybind.AUTO_SCROLL_DECREASE,
  KeyN: BookReaderAvailableKeybind.PREV_CHAPTER,
  n: BookReaderAvailableKeybind.PREV_CHAPTER,
  KeyM: BookReaderAvailableKeybind.NEXT_CHAPTER,
  m: BookReaderAvailableKeybind.NEXT_CHAPTER,
  KeyT: BookReaderAvailableKeybind.SET_READING_POINT,
  t: BookReaderAvailableKeybind.SET_READING_POINT,
  KeyP: BookReaderAvailableKeybind.TOGGLE_TRACKING,
  p: BookReaderAvailableKeybind.TOGGLE_TRACKING,
  KeyF: BookReaderAvailableKeybind.TOGGLE_TRACKING_FREEZE,
  f: BookReaderAvailableKeybind.TOGGLE_TRACKING_FREEZE,
  KeyZ: BookReaderAvailableKeybind.TOGGLE_ZEN,
  z: BookReaderAvailableKeybind.TOGGLE_ZEN,
  // WP14: plain E (whispersync's Anki keys are Ctrl+E and Alt+E; the reader ignores modifiers).
  KeyE: BookReaderAvailableKeybind.ANKI_ENRICH,
  e: BookReaderAvailableKeybind.ANKI_ENRICH,
  // Season 2 pacer: start / pause.
  KeyS: BookReaderAvailableKeybind.PACER_TOGGLE,
  s: BookReaderAvailableKeybind.PACER_TOGGLE,
  // Season 2 Phase 12 session 3: read-aloud play / pause.
  KeyV: BookReaderAvailableKeybind.READ_ALOUD_TOGGLE,
  v: BookReaderAvailableKeybind.READ_ALOUD_TOGGLE
});

export const readerImageGalleryKeybindMap$ = writableSubject<ReaderImageGalleryKeybindMap>({
  PageDown: ReaderImageGalleryAvailableKeybind.NEXT_IMAGE,
  pagedown: ReaderImageGalleryAvailableKeybind.NEXT_IMAGE,
  ArrowDown: ReaderImageGalleryAvailableKeybind.NEXT_IMAGE,
  arrowdown: ReaderImageGalleryAvailableKeybind.NEXT_IMAGE,
  ArrowRight: ReaderImageGalleryAvailableKeybind.NEXT_IMAGE,
  arrowright: ReaderImageGalleryAvailableKeybind.NEXT_IMAGE,
  ArrowUp: ReaderImageGalleryAvailableKeybind.PREVIOUS_IMAGE,
  arrowup: ReaderImageGalleryAvailableKeybind.PREVIOUS_IMAGE,
  ArrowLeft: ReaderImageGalleryAvailableKeybind.PREVIOUS_IMAGE,
  arrowleft: ReaderImageGalleryAvailableKeybind.PREVIOUS_IMAGE,
  PageUp: ReaderImageGalleryAvailableKeybind.PREVIOUS_IMAGE,
  pageup: ReaderImageGalleryAvailableKeybind.PREVIOUS_IMAGE,
  Escape: ReaderImageGalleryAvailableKeybind.CLOSE,
  escape: ReaderImageGalleryAvailableKeybind.CLOSE
});

const db = browser ? createBooksDb() : import('fake-indexeddb/auto').then(() => createBooksDb());

export const database = new DatabaseService(db);

export const domainHintSeen$ = writableBooleanLocalStorageSubject()('domainHintSeen', false);

export const verticalCustomReadingPosition$ = writableNumberLocalStorageSubject()(
  'verticalCustomReadingPosition',
  100
);

export const horizontalCustomReadingPosition$ = writableNumberLocalStorageSubject()(
  'horizontalCustomReadingPosition',
  0
);

export const isOnline$ = writableSubject<boolean>(true);

export const skipKeyDownListener$ = writableSubject<boolean>(false);
