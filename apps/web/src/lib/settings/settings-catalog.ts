/**
 * @license BSD-3-Clause
 * Copyright (c) 2026, ッツ Reader Authors
 * All rights reserved.
 */

import { BOTTOM_IDS, TOP_IDS } from '$lib/reader-toolbar/toolbar-layout';
import { BOTTOM_LABELS, TOP_LABELS } from '$lib/reader-toolbar/toolbar-labels';
import { LINK_LABELS } from '$lib/book-links/link-labels';
import { BOOK_LINKS } from '$lib/book-links/links';
import type { SettingsTab } from './settings-tab';

/**
 * Every section and setting of the Settings page with its on-screen words, so the page and
 * "Search settings" can't disagree: a section (settings-group.svelte) and a row
 * (setting-row.svelte) read their title and description from here by id, and search
 * looks here. Ids are unique across the page; the DOM ids are `s-<section>` and
 * `setting-<row>`. A row's description may be replaced on screen by one that follows its
 * value (e.g. "Pause by itself"); `keywords` adds words people may search for.
 */

export interface CatalogSection {
  id: string;
  tab: SettingsTab;
  jp: string;
  title: string;
  description?: string;
  keywords?: string;
}

export interface CatalogSetting {
  id: string;
  section: string;
  title: string;
  description?: string;
  keywords?: string;
  /** A row that only shows while another is on: search opens the section instead. */
  parent?: string;
}

export const SETTINGS_SECTIONS: CatalogSection[] = [
  // Setup (2026-12-12, redesigned from the mock the user approved): its three views. Search
  // settings focuses a view's tab, which opens it (components/settings/setup-panel.svelte).
  {
    id: 'setup-todo',
    tab: 'Setup',
    jp: '準備',
    title: 'To do',
    description:
      'Only what stops a feature you use, one card per thing to set up, with what it unlocks.',
    keywords: 'setup ready readiness missing needed configure checklist steps to do'
  },
  {
    id: 'setup-features',
    tab: 'Setup',
    jp: '機能',
    title: 'Features',
    description: 'Every feature: ready, needs you, or not turned on, with what each needs.',
    keywords: 'features ready not ready turned on off'
  },
  {
    id: 'setup-keys',
    tab: 'Setup',
    jp: '鍵',
    title: 'Keys and passwords',
    description:
      'Every key the server keeps, with a Check that only asks the service whether it takes the key: it sends, saves and changes nothing.',
    keywords: 'key password token api check test webhook helper code'
  },
  // Reader
  {
    id: 'reader-theme',
    tab: 'Reader',
    jp: '外観',
    title: 'Theme and display',
    description: 'How books look on this device.'
  },
  {
    id: 'reader-languages',
    tab: 'Reader',
    jp: '言語',
    title: 'Languages',
    description:
      'How books in each language look on this device. A book uses the settings of its own language by itself.',
    keywords: 'fonts text layout english japanese horizontal vertical profile multiple languages'
  },
  {
    id: 'reader-pages',
    tab: 'Reader',
    jp: '操作',
    title: 'Turning pages',
    description: 'Taps, swipes, the mouse and the wheel.'
  },
  {
    id: 'reader-toolbars',
    tab: 'Reader',
    jp: '道具',
    title: 'Toolbars',
    description:
      'Which buttons the reader’s top bar and bottom bar show on this device, and in what order. Keys work whether or not their button is shown.',
    keywords: 'toolbar top bar bottom bar buttons menu order header footer'
  },
  {
    id: 'reader-bar',
    tab: 'Reader',
    jp: '表示',
    title: 'Bottom bar',
    description:
      'The progress text at the right of the reader’s bottom bar. Its buttons are under Toolbars; time left and the goals dot are under Statistics.'
  },
  {
    id: 'reader-place',
    tab: 'Reader',
    jp: '栞',
    title: 'Your place',
    description: 'When and how your place in a book is saved.'
  },
  {
    id: 'reader-opening',
    tab: 'Reader',
    jp: '起動',
    title: 'Opening books',
    description: 'What happens when the app or a book opens.'
  },
  { id: 'reader-highlights', tab: 'Reader', jp: '蛍光', title: 'Highlights' },
  { id: 'reader-images', tab: 'Reader', jp: '挿絵', title: 'Images' },
  {
    id: 'reader-pacer',
    tab: 'Reader',
    jp: '歩調',
    title: 'Pacer',
    description: 'Mode and speed are set inside a book: open the menu at the top and tap Pacer.'
  },
  {
    id: 'reader-readaloud',
    tab: 'Reader',
    jp: '朗読',
    title: 'Read aloud',
    description:
      'Play and speed are set inside a book: open the menu at the top and tap Read aloud (key V).'
  },
  {
    id: 'reader-pictures',
    tab: 'Reader',
    jp: '漫画',
    title: 'Picture books',
    description:
      'For manga and other books made of pictures, read in the picture reader. A book opens there when it is set to (“Opens in” in the ⋯ menu on the book’s page, or “Open in the picture reader” in the reader’s menu), or by itself once the first switch here is on.',
    keywords: 'manga comic picture image pages picture reader'
  },
  // Library (calibre-metadata-display.md): Look, Book page, Links, Downloading books.
  {
    id: 'library-appearance',
    tab: 'Library',
    jp: '外観',
    title: 'Theme and display',
    description: 'How Home, Library, Collections, Notes and Stats look on this device.',
    keywords: 'library theme look colours colors'
  },
  // Search history (2026-11-24): after Look.
  {
    id: 'library-search',
    tab: 'Library',
    jp: '検索',
    title: 'Search',
    description: 'The library search box’s recent searches, the same on every device.',
    keywords: 'search history recent searches'
  },
  // English library part G (2026-12-03): before Next in your series.
  {
    id: 'library-word-counts',
    tab: 'Library',
    jp: '語数',
    title: 'Count in words',
    description:
      'Books in these languages show their length, progress and speed in words instead of characters. The same on every device.',
    keywords: 'words word count english length wpm words per minute language characters'
  },
  // Recently viewed (2026-11-24): after Search.
  {
    id: 'library-next-in-series',
    tab: 'Library',
    jp: '続巻',
    title: 'Next in your series',
    description:
      'When you finish a volume, the next one in its series on Home and in the search status:next. The same on every device.',
    keywords: 'next volume series continue up next sequel status:next'
  },
  {
    id: 'library-recently-viewed',
    tab: 'Library',
    jp: '閲覧',
    title: 'Recently viewed',
    description:
      'Books, series, authors and tags you opened, for the “Recently viewed” row on Home. The same on every device.',
    keywords: 'recently viewed history browsing looked at details series authors tags'
  },
  // Series figures (2026-11-26): after Recently viewed.
  {
    id: 'library-series-figures',
    tab: 'Library',
    jp: '継続率',
    title: 'Went on to vol 2',
    description:
      'How many of a series’ volume 1 readers on 読書メーター went on to volume 2, for the Series tab’s sort and the kept: search, and when a series gets none. The same on every device.',
    keywords: 'went on to vol 2 kept: series retention readers 読書メーター sort'
  },
  // The Library's Overview tab (2026-11-28): after "Went on to vol 2".
  {
    id: 'library-overview',
    tab: 'Library',
    jp: '概要',
    title: 'Overview',
    description:
      'The Library’s Overview tab: what the library holds next to what you have read. The same on every device. Which sections show is chosen with Edit on the tab itself.',
    keywords: 'overview statistics library stats your level pace genres authors arrivals'
  },
  {
    id: 'library-book-page',
    tab: 'Library',
    jp: '書誌',
    title: 'Book page',
    description: 'This device only, except the settings marked All devices.'
  },
  // Book reviews (2026-12-02): after Book page.
  {
    id: 'library-reviews',
    tab: 'Library',
    jp: '感想',
    title: 'Reviews',
    description:
      'Other readers’ reviews on the book page, from 読書メーター, Amazon and Natively: kept on the library server.',
    keywords: 'reviews review 感想 レビュー bookmeter 読書メーター amazon natively spoiler ネタバレ'
  },
  // Bookmeter sync (2026-11-25): after Book page.
  {
    id: 'library-bookmeter',
    tab: 'Library',
    jp: '読書メーター',
    title: '読書メーター',
    description:
      'Your 読書メーター lists in the reader: books you read there marked Completed, 読みたい本 as a collection. Kept on the library server, the same on every device. Nothing is written to 読書メーター.',
    keywords:
      'bookmeter 読書メーター sync read reading want wish 読みたい本 読んだ本 completed account manga'
  },
  // Hardcover shelf sync (2026-12-08): after 読書メーター.
  {
    id: 'library-hardcover',
    tab: 'Library',
    jp: '本棚',
    title: 'Hardcover',
    description:
      'Your Hardcover shelves in the reader: books you read there marked Completed (each read), Want to Read as a collection. English libraries. Kept on the library server, the same on every device. Nothing is written to Hardcover.',
    keywords:
      'hardcover goodreads sync shelves read reading want to read did not finish paused dnf completed token api english'
  },
  // Book summaries session 4: after Book page.
  {
    id: 'library-summaries',
    tab: 'Library',
    jp: 'あらすじ',
    title: 'Summaries',
    description: 'The summary on a book’s page.',
    keywords: 'summary summaries recap ai'
  },
  {
    id: 'library-links',
    tab: 'Library',
    jp: '外部リンク',
    title: 'Links',
    description:
      'This device only. Button: on the page. Menu: under More, in this order. Drag or use ↑ / ↓ to reorder.',
    keywords: 'store stores links external amazon bookwalker order'
  },
  {
    id: 'library-editing',
    tab: 'Library',
    jp: '編集',
    title: 'Editing',
    description: 'Editing a Calibre book’s details from the reader.',
    keywords: 'edit series tags calibre metadata'
  },
  {
    id: 'data-downloads',
    tab: 'Library',
    jp: '保存',
    title: 'Downloading books',
    description: 'Downloading several books at once with Select in the Library.'
  },
  // Data
  {
    id: 'data-server',
    tab: 'Data',
    jp: '接続',
    title: 'Library server',
    description: 'The server this device reads the library from.',
    keywords: 'connection disconnect timeout'
  },
  {
    id: 'data-sync',
    tab: 'Data',
    jp: '同期',
    title: 'Record sync',
    description:
      'Places, highlights, notes, statistics and settings shared with your other devices.'
  },
  { id: 'data-device', tab: 'Data', jp: 'この端末', title: 'This device' },
  { id: 'data-import', tab: 'Data', jp: '取込', title: 'Importing books' },
  {
    id: 'data-tools',
    tab: 'Data',
    jp: '道具',
    title: 'Tools',
    description: 'Pages for one-off jobs.'
  },
  // Statistics
  {
    id: 'stats-days',
    tab: 'Statistics',
    jp: '暦',
    title: 'Days and weeks',
    description: 'The same on every device.'
  },
  {
    id: 'stats-tracker',
    tab: 'Statistics',
    jp: '計測',
    title: 'Reading tracker',
    description: 'The timer for reading sessions, in the reader’s bottom-left corner.'
  },
  {
    id: 'stats-skipping',
    tab: 'Statistics',
    jp: '跳躍',
    title: 'Skipping',
    description: 'When a page change is a jump rather than reading.'
  },
  {
    id: 'stats-goals',
    tab: 'Statistics',
    jp: '目標',
    title: 'Goals',
    description: 'Goals themselves are set on the Stats page.'
  },
  {
    id: 'stats-bar',
    tab: 'Statistics',
    jp: '表示',
    title: 'In the bottom bar',
    description: 'What the reader’s bottom bar shows about your reading speed and goals.'
  },
  // Audiobooks
  {
    id: 'audio-folder',
    tab: 'Audiobooks',
    jp: '音源',
    title: 'Audiobooks folder',
    description: 'What the server’s last scan of its audiobooks and subtitle folders found.',
    keywords: 'scan'
  },
  {
    id: 'audio-books',
    tab: 'Audiobooks',
    jp: '蔵書',
    title: 'Books',
    description:
      'Books with a linked audiobook, and books marked “No audiobook”. Link a book’s audiobook on the book’s page.',
    keywords: 'linked no audiobook problems subtitles'
  },
  {
    id: 'audio-pc',
    tab: 'Audiobooks',
    jp: '字幕作成',
    title: 'The PC',
    description:
      'The PC makes subtitles, audiobooks and sentence audio. Ask for them in a book’s Audiobook section (Subtitles, Text-to-speech); jobs wait while the PC is off.',
    keywords: 'subtitles worker jobs pause gpu'
  },
  {
    id: 'audio-voices',
    tab: 'Audiobooks',
    jp: '声',
    title: 'Voices',
    description:
      'The TTS voices the PC can read a book aloud in (a book’s Audiobook section > Text-to-speech). Stored on the server, so every device has them.',
    keywords: 'recording describe edit rename language'
  },
  {
    id: 'audio-default-voices',
    tab: 'Audiobooks',
    jp: '既定の声',
    title: 'Default voice per language',
    description:
      'The voice the PC reads with: Read aloud, audiobooks made on the PC, and Anki’s sentence audio for a book without an audiobook. A book’s page can choose its own. The same on every device.',
    keywords: 'tts dialogue model english japanese sentence audio'
  },
  {
    id: 'audio-pauses',
    tab: 'Audiobooks',
    jp: '間',
    title: 'Pauses in made audiobooks',
    description:
      'In milliseconds (1000 = one second), for audiobooks and previews started from now on. The same on every device.'
  },
  {
    id: 'audio-models',
    tab: 'Audiobooks',
    jp: 'モデル',
    title: 'Voice models',
    description:
      'The speech models the PC can read a book with. Each reads certain languages; a book is only offered models that read its language.',
    keywords: 'tts irodori qwen hugging face default'
  },
  {
    id: 'audio-speakers',
    tab: 'Audiobooks',
    jp: '話者',
    title: 'Speaker models',
    description:
      'The models the PC uses to work out who speaks each quote, so characters can have voices of their own.',
    keywords: 'characters gguf'
  },
  {
    id: 'audio-fixes',
    tab: 'Audiobooks',
    jp: '読み方',
    title: 'Pronunciation fixes',
    description:
      'How text-to-speech reads a word, in every book of a language. A book’s own list (on its page) wins over this one, and the book’s own furigana wins over both.',
    keywords: 'reading furigana'
  },
  // Anki
  {
    id: 'anki-connection',
    tab: 'Anki',
    jp: '接続',
    title: 'Connection',
    description: 'How this device reaches Anki (AnkiConnect). Saved on this device only.',
    keywords: 'ankiconnect'
  },
  {
    id: 'anki-enrich',
    tab: 'Anki',
    jp: '補完',
    title: 'Enriching cards',
    keywords: 'enrich yomitan'
  },
  {
    id: 'anki-audio',
    tab: 'Anki',
    jp: '音声',
    title: 'Sentence audio',
    keywords: 'clip subtitles pc voice'
  },
  {
    id: 'anki-fields',
    tab: 'Anki',
    jp: '項目',
    title: 'Card fields',
    description: 'Which field of each note type gets what. The same on every device.',
    keywords: 'note type mapping'
  },
  { id: 'anki-reader', tab: 'Anki', jp: '表示', title: 'In the reader' },
  {
    id: 'anki-pending',
    tab: 'Anki',
    jp: '待機',
    title: 'Waiting sentence audio',
    description: 'Sentence audio that couldn’t be added yet, waiting to be added to its card.',
    keywords: 'pending offline'
  },
  // AI
  {
    id: 'ai-keys',
    tab: 'AI',
    jp: '鍵',
    title: 'API keys',
    description:
      'Every AI feature uses these. They are kept encrypted on the server and never shown again.',
    keywords: 'anthropic openai claude gpt secret'
  },
  {
    id: 'ai-spending',
    tab: 'AI',
    jp: '費用',
    title: 'Spending',
    description:
      'One monthly limit for every AI feature together. Nothing is sent to a model until it is set; when it is reached, AI work waits until the next month or a higher limit.',
    keywords: 'limit cost money budget month'
  },
  {
    id: 'ai-models',
    tab: 'AI',
    jp: 'モデル',
    title: 'Models',
    description:
      'The models features can use. Batches cost half and take longer; one call each answers at once.',
    keywords: 'price batch test check haiku sonnet luna sol'
  },
  {
    id: 'ai-advanced',
    tab: 'AI',
    jp: '詳細',
    title: 'Advanced',
    description: 'Rarely needed tuning of how the models are asked.'
  },
  // Notifications
  {
    id: 'notify-channels',
    tab: 'Notifications',
    jp: '送信先',
    title: 'Where to send',
    description:
      'Both are optional. The webhook address and the app password are kept encrypted on the server and never shown again.',
    keywords: 'discord email gmail channels'
  },
  {
    id: 'notify-general',
    tab: 'Notifications',
    jp: '一般',
    title: 'When and how',
    description:
      'Alerts go out at once, at most one per problem. Everything else waits for one daily summary, sent only on days with something to say.',
    keywords: 'digest summary'
  },
  {
    id: 'notify-waits',
    tab: 'Notifications',
    jp: '待ち時間',
    title: 'Wait before an alert',
    description:
      'Some problems fix themselves (the PC starting up, a helper restarting). These alert only after they have lasted this long.'
  },
  {
    id: 'discord-status',
    tab: 'Notifications',
    jp: '読書中の表示',
    title: 'Discord status',
    description:
      'Shows the book you are reading as “Playing” on your Discord profile. Discord’s app must be open on the PC that runs the PC worker.',
    keywords: 'playing activity rich presence'
  },
  // Diagnostics
  {
    id: 'diag-device',
    tab: 'Diagnostics',
    jp: 'この端末',
    title: 'This device',
    keywords: 'version storage sync'
  },
  {
    id: 'diag-devices',
    tab: 'Diagnostics',
    jp: '端末一覧',
    title: 'All devices',
    description:
      'Every device that has synced with the library server. A new pairing or a new address counts as a new device.',
    keywords: 'last seen'
  },
  { id: 'diag-worker', tab: 'Diagnostics', jp: 'パソコン', title: 'PC worker' },
  { id: 'diag-helper', tab: 'Diagnostics', jp: '蔵書整理', title: 'Cleanup helper' },
  {
    id: 'diag-notify',
    tab: 'Diagnostics',
    jp: '通知',
    title: 'Notifications',
    description:
      'Problems the server told you about that are still there, and the messages it sent.',
    keywords: 'problems sent log'
  },
  {
    id: 'diag-server',
    tab: 'Diagnostics',
    jp: 'サーバー',
    title: 'Server',
    keywords: 'version database'
  }
];

export const SETTINGS_CATALOG: CatalogSetting[] = [
  // Reader › Theme and display
  {
    id: 'theme',
    section: 'reader-theme',
    title: 'Theme',
    description: 'The colours of the book’s pages. Your own themes are shared with every device.',
    keywords: 'colour color custom theme'
  },
  {
    id: 'follow-system',
    section: 'reader-theme',
    title: 'Follow the device’s light or dark mode',
    description: 'Use one theme while the device is light and another while it is dark.',
    keywords: 'dark mode system'
  },
  {
    id: 'light-theme',
    section: 'reader-theme',
    title: 'Theme while the device is light',
    description: 'Picking one also switches the reader right away while the device is light.',
    parent: 'follow-system'
  },
  {
    id: 'dark-theme',
    section: 'reader-theme',
    title: 'Theme while the device is dark',
    description: 'Picking one also switches the reader right away while the device is dark.',
    parent: 'follow-system'
  },
  {
    id: 'eink',
    section: 'reader-theme',
    title: 'E-ink mode',
    description:
      'This device only: pure black on white everywhere, without grays, shadows or animations. The book ignores the theme while it is on.',
    keywords: 'boox epaper'
  },
  {
    id: 'library-look',
    section: 'library-appearance',
    title: 'Library look',
    description:
      'Light or dark for Home, Library, Collections, Notes and Stats, in the themes picked below. “Like the book” uses the dark one when the book’s theme is dark (also when it follows the device). The 夜/紙 button in the header (key D) switches between them. E-ink always wins.',
    keywords: 'dark'
  },
  {
    id: 'library-light-theme',
    section: 'library-appearance',
    title: 'Light theme',
    description:
      'Used for Light, and for “Like the book” on a light book. Your own library themes are shared with every device; the picks are this device’s.',
    keywords: 'colour color custom theme library'
  },
  {
    id: 'library-dark-theme',
    section: 'library-appearance',
    title: 'Dark theme',
    description: 'Used for Dark, and for “Like the book” on a dark book.',
    keywords: 'colour color custom theme library night'
  },
  // Library › Search (search history, 2026-11-24; suggestions and Reads as, search palette step 1)
  {
    id: 'search-suggestions-on',
    section: 'library-search',
    title: 'Suggestions while typing',
    description:
      'As you type a search, suggests the search words (tag:, author:, chars: …) and the library’s own tags, authors, series and illustrators. Tab completes one.',
    keywords: 'search suggestions autocomplete complete tag author series illustrator'
  },
  {
    id: 'search-reads-as-on',
    section: 'library-search',
    title: 'Show what a search means',
    description:
      'A line under the search box puts the search in plain words, for example “tag contains SF or BL and not completed”.',
    keywords: 'search reads as explain meaning help syntax comma'
  },
  {
    id: 'search-header-button',
    section: 'library-search',
    title: 'Search button in the header',
    description:
      'Opens the search from Home, the Library, Collections, Notes, Recently viewed and Stats, with your recent searches and recently viewed books. The / key opens it too.',
    keywords: 'search palette button header anywhere slash shortcut'
  },
  {
    id: 'search-palette-ctrl-k',
    section: 'library-search',
    title: 'Open the search with Ctrl+K',
    description:
      'On this device, Ctrl+K (⌘K on a Mac) opens the search too. Off by default: browsers use Ctrl+K for their own search.',
    keywords: 'search palette keyboard shortcut ctrl k command'
  },
  {
    id: 'search-history-on',
    section: 'library-search',
    title: 'Remember library searches',
    description:
      'Shows your recent searches under the search box. Off: nothing new is remembered and the list is hidden.',
    keywords: 'search history recent searches remember'
  },
  {
    id: 'search-history-limit',
    section: 'library-search',
    title: 'Library searches to keep',
    description: 'The oldest are removed beyond this.',
    keywords: 'search history recent searches number'
  },
  {
    id: 'search-history-clear',
    section: 'library-search',
    title: 'Clear library search history',
    description: 'Removes every remembered library search, on every device.',
    keywords: 'search history recent searches delete forget clear'
  },
  // Library › Recently viewed (2026-11-24)
  {
    id: 'word-count-languages',
    section: 'library-word-counts',
    title: 'Languages counted in words',
    description:
      'Language codes, separated by commas (en, fr). Each book follows its own language, whichever library it is in. Places and stored statistics stay in characters.',
    keywords: 'words word count english language codes'
  },
  {
    id: 'next-in-series-on',
    section: 'library-next-in-series',
    title: 'Show the next volume of your series',
    description:
      'For each series you have finished a volume of, the first later volume you haven’t started. Off: the Home row is empty and status:next finds nothing.',
    keywords: 'next volume series continue up next'
  },
  {
    id: 'next-in-series-bonus',
    section: 'library-next-in-series',
    title: 'Count bonus books as next volumes',
    description:
      'Bonus books (numbered 3.1 and so on) can be the next volume. Off: they are passed over. Omnibus volumes (3.9) never are.',
    keywords: 'bonus extra omnibus side story numbering'
  },
  {
    id: 'next-in-series-hidden',
    section: 'library-next-in-series',
    title: 'Hidden series',
    description:
      'Series you hid from Next in your series (a book’s ⋮ menu on Home). Show again to bring one back.',
    keywords: 'hidden series hide show again next'
  },
  {
    id: 'recently-viewed-on',
    section: 'library-recently-viewed',
    title: 'Remember what you view',
    description:
      'A book, series, author or tag counts once its page has been open for the time below. Off: nothing new is remembered and the row is empty.',
    keywords: 'recently viewed history browsing remember'
  },
  {
    id: 'recently-viewed-books',
    section: 'library-recently-viewed',
    title: 'Books',
    description: 'A book’s details page. Off: books are neither remembered nor shown.',
    keywords: 'recently viewed books details remember show'
  },
  {
    id: 'recently-viewed-series',
    section: 'library-recently-viewed',
    title: 'Series',
    description:
      'A series opened in the Library (in a collection too). Off: series are neither remembered nor shown.',
    keywords: 'recently viewed series remember show'
  },
  {
    id: 'recently-viewed-authors',
    section: 'library-recently-viewed',
    title: 'Authors',
    description: 'An author opened in the Library. Off: authors are neither remembered nor shown.',
    keywords: 'recently viewed authors remember show'
  },
  {
    id: 'recently-viewed-tags',
    section: 'library-recently-viewed',
    title: 'Tags',
    description: 'A tag opened in the Library. Off: tags are neither remembered nor shown.',
    keywords: 'recently viewed tags genres remember show'
  },
  {
    id: 'recently-viewed-dwell',
    section: 'library-recently-viewed',
    title: 'Counts after',
    description:
      'How long a page stays open (and on screen) before it counts as viewed. 0: as soon as it opens.',
    keywords: 'recently viewed seconds time open'
  },
  {
    id: 'recently-viewed-keep',
    section: 'library-recently-viewed',
    title: 'Keep',
    description:
      'The last so many items (books, series, authors and tags together), those of the last so many days, or everything.',
    keywords: 'recently viewed limit number days forever keep'
  },
  {
    id: 'recently-viewed-keep-books',
    section: 'library-recently-viewed',
    title: 'Items to keep',
    description: 'With Keep set to Last items: the oldest beyond this are removed.',
    keywords: 'recently viewed limit number'
  },
  {
    id: 'recently-viewed-keep-days',
    section: 'library-recently-viewed',
    title: 'Days to keep',
    description: 'With Keep set to Last days: anything viewed longer ago is removed.',
    keywords: 'recently viewed limit days'
  },
  {
    id: 'recently-viewed-clear',
    section: 'library-recently-viewed',
    title: 'Clear recently viewed',
    description: 'Empties the list on every device. Everything in it stays in your library.',
    keywords: 'recently viewed history delete forget clear'
  },
  {
    id: 'overview-on-collections',
    section: 'library-overview',
    title: 'Overview tab on collections',
    description: 'Each collection gets the same tab, counted inside that collection.',
    keywords: 'overview collections tab'
  },
  {
    id: 'overview-level-books',
    section: 'library-overview',
    title: '“Your level” is worked out from your last',
    description:
      'Finished books that have a Natively level. The middle level of these marks your level (at least 5 are needed).',
    keywords: 'your level natively difficulty finished'
  },
  {
    id: 'overview-pace-days',
    section: 'library-overview',
    title: '“At your pace” uses your reading of the last',
    description: 'Your reading speed and time per day over these days, from your Stats.',
    keywords: 'pace reading speed time per day years'
  },
  {
    id: 'series-kept-min-readers',
    section: 'library-series-figures',
    title: 'Volume 1 needs at least',
    description:
      'A series whose volume 1 has fewer 読書メーター readers gets no figure (too few to tell).',
    keywords: 'readers minimum volume 1 kept'
  },
  {
    id: 'series-kept-neighbour',
    section: 'library-series-figures',
    title: 'Volume 2 needs at least, of volume 3',
    description:
      'A volume 2 with fewer readers than this share of volume 3’s is likely linked to a 読書メーター listing almost nobody logs: no figure.',
    keywords: 'volume 3 listing link kept'
  },
  {
    id: 'series-kept-max',
    section: 'library-series-figures',
    title: 'No figure above',
    description:
      'More readers on volume 2 than on volume 1 by this much points at a wrong link: no figure. Up to it, the figure shows as 100 %.',
    keywords: 'maximum wrong link kept'
  },
  {
    id: 'series-kept-months',
    section: 'library-series-figures',
    title: 'No figure for a volume 2 newer than',
    description:
      'Readers haven’t caught up with a new volume 2 yet. A volume 2 without a date counts as old.',
    keywords: 'new release months kept'
  },
  {
    id: 'collection-groups-as',
    section: 'library-appearance',
    title: 'Series, authors and tags in a collection',
    description:
      'Tabs: All, Series, Authors and Tags under the collection’s name, like the Library. Sections: one list of books under headings, picked with Group by.',
    keywords: 'collection group by series authors tags tabs sections headings'
  },
  {
    id: 'tag-labels-mixed',
    section: 'library-appearance',
    title: 'Tag names when the view mixes languages',
    description:
      'Japanese and English books share genres and tags (ファンタジー and Fantasy are one tag). Where a view holds both, show both names, both only where both are used, or the name most books there have. One library or one language always shows its own name.',
    keywords: 'tag tags genre language english japanese label name both mixed lang'
  },
  {
    id: 'wake-lock',
    section: 'reader-theme',
    title: 'Keep the screen on while reading',
    description:
      'Asks the browser to stop the screen from dimming or locking while a book is open.',
    keywords: 'wake lock sleep'
  },
  // Reader › Languages: a language's settings (language-look-rows.svelte), then every one's
  {
    id: 'book-languages',
    section: 'reader-languages',
    title: 'Your languages',
    description: 'Pick one to see and change its settings, or to remove one you added.',
    keywords: 'language english japanese remove delete'
  },
  {
    id: 'add-language',
    section: 'reader-languages',
    title: 'Add a language',
    description: 'For books in other languages that are read from left to right.',
    keywords: 'new language'
  },
  {
    id: 'font-main',
    section: 'reader-languages',
    title: 'Main font',
    description:
      'Used for most of the text: everywhere the book doesn’t ask for a sans-serif font.',
    keywords: 'font family group 1 serif mincho'
  },
  {
    id: 'font-sans',
    section: 'reader-languages',
    title: 'Second font',
    description:
      'Used where the book asks for a sans-serif (gothic) font, often for headings and emphasis.',
    keywords: 'sans-serif font family group 2 gothic'
  },
  {
    id: 'font-size',
    section: 'reader-languages',
    title: 'Font size',
    description: 'How big the letters are.',
    keywords: 'text size bigger smaller'
  },
  {
    id: 'line-height',
    section: 'reader-languages',
    title: 'Line height',
    description:
      'The distance from one line to the next, compared with the font size: 1.5 is one and a half times.',
    keywords: 'line spacing'
  },
  {
    id: 'first-indent',
    section: 'reader-languages',
    title: 'First-line indent',
    description:
      'How far the first line of a paragraph starts in. 1 rem is about one letter wide at normal size; 0 is no indent.',
    keywords: 'indentation paragraph'
  },
  {
    id: 'paragraph-spacing',
    section: 'reader-languages',
    title: 'Space between paragraphs',
    description: 'None adds no space of your own; Set adds as much as you choose.',
    keywords: 'paragraph spacing margin mode'
  },
  {
    id: 'paragraph-margins',
    section: 'reader-languages',
    title: 'Space around each paragraph',
    description: 'On both sides of every paragraph, in rem.',
    keywords: 'paragraph margins',
    parent: 'paragraph-spacing'
  },
  {
    id: 'justify',
    section: 'reader-languages',
    title: 'Justify text',
    description:
      'Every full line ends at the same edge, instead of where its last word ends. Long words may be split with a hyphen.',
    keywords: 'justification straight right edge'
  },
  {
    id: 'pretty-wrap',
    section: 'reader-languages',
    title: 'Balanced line breaks',
    description: 'Avoids a very short last line in a paragraph, where the browser supports it.',
    keywords: 'pretty text wrap'
  },
  {
    id: 'prioritize-styles',
    section: 'reader-languages',
    title: 'Use my layout over the book’s',
    description:
      'Makes your first-line indent, paragraph space, justification and line breaks win when the book’s own styles set them differently.',
    keywords: 'prioritize reader styles important'
  },
  {
    id: 'writing-direction',
    section: 'reader-languages',
    title: 'Writing direction',
    description:
      'Vertical: lines run from top to bottom, the first at the right. Horizontal: lines run from left to right.',
    keywords: 'vertical horizontal text direction'
  },
  {
    id: 'page-margin',
    section: 'reader-languages',
    title: 'Page margin',
    description: 'Empty space at two sides of the screen.',
    keywords: 'margins'
  },
  {
    id: 'longest-line',
    section: 'reader-languages',
    title: 'Longest line',
    description: 'How long a line of text may get, for large screens. 0: no limit.',
    keywords: 'width height limit maximum'
  },
  {
    id: 'page-columns',
    section: 'reader-languages',
    title: 'Columns',
    description:
      'How many columns of text a page shows side by side. 0: chosen by the screen’s width.',
    keywords: 'page columns'
  },
  {
    id: 'font-kerning',
    section: 'reader-languages',
    title: 'Font kerning',
    description:
      'Can balance the spacing of vertical text better, if the font and browser support it.',
    keywords: 'vertical'
  },
  {
    id: 'font-vpal',
    section: 'reader-languages',
    title: 'Proportional spacing (VPAL)',
    description: 'Can give vertical text more natural spacing, if the font and browser support it.',
    keywords: 'vertical'
  },
  {
    id: 'text-orientation',
    section: 'reader-languages',
    title: 'Latin letters and numbers',
    keywords: 'vertical text orientation upright mixed sideways'
  },
  {
    id: 'hide-furigana',
    section: 'reader-languages',
    title: 'Hide furigana',
    description: 'Hides the small readings beside kanji.',
    keywords: 'ruby readings'
  },
  {
    id: 'furigana-style',
    section: 'reader-languages',
    title: 'How furigana is hidden',
    keywords: 'ruby faint hover tap never',
    parent: 'hide-furigana'
  },
  {
    id: 'unknown-language',
    section: 'reader-languages',
    title: 'Books with no known language',
    description:
      'What a book is taken for when it has no language tag and its text doesn’t show one, or when its language isn’t in the list above.',
    keywords: 'unknown language missing tag default'
  },
  {
    id: 'custom-fonts',
    section: 'reader-languages',
    title: 'Custom fonts',
    description:
      'Add a font file or a Google font once on the library server; every device gets it and keeps it for reading offline. Then pick it as a language’s font above.',
    keywords: 'google fonts upload manage'
  },
  // Reader › Turning pages
  {
    id: 'avoid-page-break',
    section: 'reader-pages',
    title: 'Keep words and sentences on one page',
    description: 'Moves a word or sentence to the next page instead of splitting it across two.',
    keywords: 'avoid page break'
  },
  {
    id: 'tap-to-flip',
    section: 'reader-pages',
    title: 'Tap the edges to turn pages',
    description:
      'Keeps a narrow strip at the left and right of the page that turns it when tapped.',
    keywords: 'tap flip margin'
  },
  {
    id: 'page-turn-animation',
    section: 'reader-pages',
    title: 'Page turn animation',
    description:
      'Page curl: the page folds over like paper, and follows your finger when you drag it. Off: the next page shows at once.',
    keywords: 'curl flip effect transition paper'
  },
  {
    id: 'page-curl-duration',
    section: 'reader-pages',
    title: 'Page curl time',
    description: 'How long a page takes to turn over.',
    keywords: 'speed animation curl',
    parent: 'page-turn-animation'
  },
  {
    id: 'swipe-threshold',
    section: 'reader-pages',
    title: 'Swipe distance',
    description: 'How far a swipe must go to turn the page.',
    keywords: 'swipe threshold touch'
  },
  {
    id: 'mouse-drag',
    section: 'reader-pages',
    title: 'Drag with the mouse to turn pages',
    description: 'Drag sideways to turn the page. A drag that selects text only selects it.'
  },
  {
    id: 'mouse-drag-distance',
    section: 'reader-pages',
    title: 'Drag distance',
    description: 'How far the mouse must move sideways.',
    parent: 'mouse-drag'
  },
  {
    id: 'mouse-wheel',
    section: 'reader-pages',
    title: 'Turn pages with the mouse wheel',
    description: 'Off: the wheel doesn’t turn pages.',
    keywords: 'disable wheel navigation scroll'
  },
  {
    id: 'auto-position',
    section: 'reader-pages',
    title: 'Keep my place when the window resizes',
    description: 'After a resize, scrolls back to the text you were reading.',
    keywords: 'auto position resize'
  },
  // Reader › Bottom bar
  {
    id: 'show-chars',
    section: 'reader-bar',
    title: 'Characters read in the book',
    keywords: 'character counter footer'
  },
  {
    id: 'show-percent',
    section: 'reader-bar',
    title: 'Percentage of the book',
    keywords: 'progress footer'
  },
  {
    id: 'show-chapter-chars',
    section: 'reader-bar',
    title: 'Characters read in the chapter',
    keywords: 'footer chapter'
  },
  {
    id: 'show-chapter-percent',
    section: 'reader-bar',
    title: 'Percentage of the chapter',
    keywords: 'footer chapter'
  },
  // Reader › Your place
  {
    id: 'auto-save',
    section: 'reader-place',
    title: 'Save my place automatically',
    description: 'Saves your place when you stop turning pages or scrolling.',
    keywords: 'auto bookmark'
  },
  {
    id: 'auto-save-time',
    section: 'reader-place',
    title: 'Save after',
    description: 'Without turning pages or scrolling.',
    parent: 'auto-save'
  },
  {
    id: 'manual-save',
    section: 'reader-place',
    title: 'Only save my place by hand',
    description:
      'Leaving the book from the menu doesn’t save your place; only Save my place (B) does.',
    keywords: 'manual bookmark'
  },
  {
    id: 'selection-place',
    section: 'reader-place',
    title: 'Save the place of selected text',
    description:
      'Save my place (B) saves the paragraph near the selected text instead of the top of the page.',
    keywords: 'selection bookmark'
  },
  {
    id: 'custom-point',
    section: 'reader-place',
    title: 'Custom reading line',
    description:
      'A line on the screen you set, from which your progress and saved place are measured.',
    keywords: 'custom reading point'
  },
  {
    id: 'reset-point',
    section: 'reader-place',
    title: 'Reading line',
    description: 'Puts the line back where it started.',
    parent: 'custom-point'
  },
  {
    id: 'confirm-close',
    section: 'reader-place',
    title: 'Ask before closing with unsaved changes',
    description: 'Asks before a book tab is closed or reloaded while it has unsaved changes.',
    keywords: 'close confirmation'
  },
  {
    id: 'jump-history',
    section: 'reader-place',
    title: 'Places to remember after jumps',
    description:
      'How many places Back ([) and Forward (]) remember after jumps: search, contents, saved place, bookmarks, highlights, Jump and Continue there.',
    keywords: 'jump history back forward'
  },
  // Search history (2026-11-24): "Search in this book"
  {
    id: 'book-search-history-on',
    section: 'reader-place',
    title: 'Remember searches in books',
    description:
      'Search in this book lists your recent searches: the book’s own first, then other books’. Off: nothing new is remembered and the list is hidden.',
    keywords: 'search history recent searches remember find'
  },
  {
    id: 'book-search-history-limit',
    section: 'reader-place',
    title: 'Searches to keep per book',
    description: 'The oldest of a book are removed beyond this.',
    keywords: 'search history recent searches number find'
  },
  {
    id: 'book-search-history-clear',
    section: 'reader-place',
    title: 'Clear search history in books',
    description: 'Removes every remembered search in every book, on every device.',
    keywords: 'search history recent searches delete forget clear find'
  },
  // Reader › Opening books
  {
    id: 'app-open',
    section: 'reader-opening',
    title: 'When the app opens',
    description: 'Go straight back into the book you were reading, or show Home.',
    keywords: 'start home last book'
  },
  {
    id: 'continue-prompt',
    section: 'reader-opening',
    title: 'Offer to continue from another device',
    description:
      'For library books: asks whether to continue where another device is further along. Needs record sync.',
    keywords: 'position prompt'
  },
  {
    id: 'continue-chars',
    section: 'reader-opening',
    title: 'Only when it is ahead by at least',
    description: '0 asks for any amount.',
    parent: 'continue-prompt'
  },
  {
    id: 'settle-time',
    section: 'reader-opening',
    title: 'Ignore page changes while a book opens',
    description:
      'A library book becomes Reading on its first page turn. Page changes this soon after the previous one, while the book opens, count as loading.',
    keywords: 'reading status settle'
  },
  // Reader › Highlights
  {
    id: 'highlight-bar-any',
    section: 'reader-highlights',
    title: 'Show the highlight bar for any selection',
    description:
      'Normally the bar appears after a long-press or a mouse selection. Turn this on if it never appears on this device.'
  },
  {
    id: 'highlight-refind',
    section: 'reader-highlights',
    title: 'Find moved highlights within',
    description:
      'When a book’s file changes, a highlight whose surrounding text changed is placed again only this close to its old place. Others are kept and listed as not placed.'
  },
  // Reader › Images
  {
    id: 'blur-images',
    section: 'reader-images',
    title: 'Hide spoiler images',
    description: 'Blurs the book’s pictures so they don’t give the story away.',
    keywords: 'blur image spoiler'
  },
  {
    id: 'blur-mode',
    section: 'reader-images',
    title: 'Which pictures',
    description: 'All of them, or only those after the table of contents.',
    parent: 'blur-images'
  },
  {
    id: 'illustrations-position',
    section: 'library-book-page',
    title: 'Illustrations on the book page',
    description:
      'This device only: where a book’s page in the Library shows its illustrations. Hidden pictures follow Hide spoiler images.'
  },
  // Reader › Pacer
  {
    id: 'pacer-eink-step',
    section: 'reader-pacer',
    title: 'E-ink steps',
    description:
      'This device only. In E-ink mode the pacer moves a sentence or a line at a time instead of smoothly.'
  },
  {
    id: 'pacer-lookup-resume',
    section: 'reader-pacer',
    title: 'Wait after a dictionary lookup',
    description:
      'The pacer waits while a dictionary popup is open and goes on this long after it closes. 0: it stays paused until you start it again.'
  },
  {
    id: 'pacer-idle',
    section: 'reader-pacer',
    title: 'Pause after no input',
    description:
      'Pauses after this long without a touch, key or mouse. It can’t tell reading from not reading, so it also pauses while you read hands-free. 0: never.'
  },
  {
    id: 'pacer-textless',
    section: 'reader-pacer',
    title: 'Pages without text',
    description:
      'On a page with only an illustration, turns the page after this long (when the pacer turns pages by itself).'
  },
  // Reader › Read aloud (its bottom-bar button is under Reader › Toolbars)
  {
    id: 'read-aloud-ahead',
    section: 'reader-readaloud',
    title: 'Read ahead',
    description:
      'How much audio the PC prepares ahead of what is playing. More bridges short gaps but makes the PC read sentences you may skip.'
  },
  {
    id: 'read-aloud-lookup-resume',
    section: 'reader-readaloud',
    title: 'Wait after a dictionary lookup',
    description:
      'Read-aloud pauses while a dictionary popup is open and goes on this long after it closes. 0: it stays paused until you play it again.'
  },

  // Reader › Picture books (picture reader package 1)
  {
    id: 'picture-automatic',
    section: 'reader-pictures',
    title: 'Open picture books in the picture reader',
    description:
      'On: a book left on “Automatic” opens in the picture reader when the cleanup labelled it as manga, or when the server looked at its pages and found a picture book (the two numbers below say when). Its file is checked when it opens: a book the picture reader cannot show stays in the text reader, and so does a book with notes or highlights. Off: Automatic opens every book in the text reader. A book set to “Picture reader” or “Text reader” itself always opens there.',
    keywords: 'manga comic automatic rule picture reader text reader switch'
  },
  {
    id: 'picture-rule-share',
    section: 'reader-pictures',
    title: 'A picture book has at least this share of picture pages',
    description:
      'Of the book’s pages, how many must be pictures and nothing else. 90 % leaves room for a title page, a table of contents and an afterword.',
    keywords: 'rule share percent picture pages manga'
  },
  {
    id: 'picture-rule-chars',
    section: 'reader-pictures',
    title: 'A picture book has at most this much text',
    description:
      'The most characters of text a book may have on its other pages and still count as a picture book. A light novel with many illustrations has far more and stays in the text reader.',
    keywords: 'rule characters text limit manga light novel'
  },
  {
    id: 'picture-direction',
    section: 'reader-pictures',
    title: 'Page direction when the book does not say',
    description:
      'Most books say which way their pages turn. For one that does not: right to left, as manga read, or left to right.',
    keywords: 'rtl ltr right to left manga direction'
  },
  {
    id: 'picture-fit',
    section: 'reader-pictures',
    title: 'Fit',
    description:
      'How a page is fitted to the screen. Whole page shows all of it; with the others the page is moved by scrolling, and the wheel and a sideways drag no longer turn it.',
    keywords: 'fit width height original size zoom whole page'
  },
  {
    id: 'picture-view',
    section: 'reader-pictures',
    title: 'View',
    description:
      'One page, two pages side by side, or Strip: every page in one strip you scroll. Automatic: two pages on a screen wider than tall, one page on a tall one, and a long-strip book (a webtoon) as a strip. A book can keep its own view: the reader’s Appearance button.',
    keywords: 'single double two pages spread continuous strip webtoon scroll view'
  },
  {
    id: 'picture-keep-zoom',
    section: 'reader-pictures',
    title: 'Keep the zoom when the page turns',
    description:
      'Zoom by pinching, a double tap or double click in the middle of the page, Ctrl and the wheel, or the + and - keys (0: whole page again). Off: every page starts whole.',
    keywords: 'zoom pinch magnify double tap'
  },
  {
    id: 'picture-invert',
    section: 'reader-pictures',
    title: 'Invert the pages',
    description: 'White becomes black and black white: easier on the eyes in the dark.',
    keywords: 'invert negative dark night'
  },
  {
    id: 'picture-greyscale',
    section: 'reader-pictures',
    title: 'Show the pages in greys',
    description: 'Colour pages are shown without colour.',
    keywords: 'greyscale grayscale black white colour color'
  },
  {
    id: 'picture-dim',
    section: 'reader-pictures',
    title: 'Dim the pages',
    description: 'Makes the pages darker by this much. 0: as they are.',
    keywords: 'dim dimmer brightness dark'
  },
  {
    id: 'picture-page-text',
    section: 'reader-pictures',
    title: 'Text over the pages',
    description:
      'A book whose pages have been read ("Text from the pages" on the book’s page) has its text laid over each speech bubble, so a dictionary finds the words. Shown when the pointer is over a bubble or it is tapped, always, or never.',
    keywords: 'mokuro ocr text bubble yomitan dictionary lookup hover overlay'
  },
  {
    id: 'picture-page-text-size',
    section: 'reader-pictures',
    title: 'Smallest size of the text over the pages',
    description:
      'The text is as large as the print. On a small screen that can be too small to read: letters are never shown smaller than this. 0: always as large as the print.',
    keywords: 'mokuro ocr text size font small bubble'
  },
  {
    id: 'picture-ahead',
    section: 'reader-pictures',
    title: 'Pages loaded ahead',
    description:
      'How many pages after the one shown are made ready, so a turn shows at once. More uses more memory.',
    keywords: 'preload ahead memory'
  },

  // Data
  { id: 'server-address', section: 'data-server', title: 'Server', keywords: 'address url' },
  {
    id: 'request-timeout',
    section: 'data-server',
    title: 'Wait for the server',
    description: 'How long a request may take before it counts as failed. 0: no limit.',
    keywords: 'request timeout'
  },
  {
    id: 'server-check',
    section: 'data-server',
    title: 'Quick server check',
    description:
      'If the server doesn’t answer within this time, the Library shows the books on this device. 0: off.',
    keywords: 'offline away'
  },
  {
    id: 'disconnect',
    section: 'data-server',
    title: 'Disconnect',
    description:
      'Forgets the token on this device. To block it on the server too, run token revoke there.'
  },
  { id: 'sync-status', section: 'data-sync', title: 'Status', keywords: 'sync now last sync' },
  {
    id: 'record-sync',
    section: 'data-sync',
    title: 'Sync this device',
    description: 'Off: this device keeps saving locally but never talks to the server.',
    keywords: 'record sync'
  },
  {
    id: 'sync-debounce',
    section: 'data-sync',
    title: 'Wait after a change before syncing',
    parent: 'record-sync'
  },
  {
    id: 'sync-interval',
    section: 'data-sync',
    title: 'Check for other devices’ changes every',
    description: '0: only when something changes here.',
    parent: 'record-sync'
  },
  {
    id: 'copy-device',
    section: 'data-device',
    title: 'Copy settings from another device',
    description:
      'Pick a device, then what to copy: the settings of one language’s books, the theme, or everything.'
  },
  {
    id: 'export-data',
    section: 'data-device',
    title: 'Export my data',
    description:
      'One readable file (JSON) with everything synced for you: places, statuses and times read, highlights, notes, bookmarks, collections, statistics and every device’s settings. Book and font files are not in it.',
    keywords: 'download backup json'
  },
  {
    id: 'calibre-metadata',
    section: 'data-device',
    title: 'Calibre metadata',
    description:
      'The details of every book in the libraries you pick: titles, authors, series, tags, descriptions, store IDs and more, as an Excel or CSV file or as Calibre’s own database. Book files and covers are not in it.',
    keywords: 'download export library excel xlsx csv spreadsheet backup metadata.db details'
  },
  {
    id: 'persistent-storage',
    section: 'data-device',
    title: 'Keep this device’s data',
    description:
      'Asks the browser not to clear the books and data saved on this device when space runs low.',
    keywords: 'persistent storage quota'
  },
  {
    id: 'bulk-download-mode',
    section: 'data-downloads',
    title: 'Several files arrive as',
    description:
      'One ZIP file per download, or each file on its own (the browser may ask once to allow several downloads).',
    keywords: 'zip select multiple bulk'
  },
  {
    id: 'download-confirm-size',
    section: 'data-downloads',
    title: 'Ask before downloads larger than',
    description: '0: never ask.',
    keywords: 'size confirm gb warning'
  },
  // Library › Summaries (book summaries session 4; the switch and descriptions: session 4b)
  {
    id: 'bookmeter-sync',
    section: 'library-bookmeter',
    title: 'Accounts and lists',
    description:
      'The 読書メーター users to read, the libraries each covers, how often, and the books that need you: changes waiting, Not matched, and books finished here but not logged there.',
    keywords: 'bookmeter 読書メーター account user profile check now not matched link log'
  },
  {
    id: 'hardcover-sync',
    section: 'library-hardcover',
    title: 'Token and shelves',
    description:
      'Your Hardcover API token (kept encrypted on the library server, never shown again), the libraries matched, how often, and the books that need you: changes waiting and Not matched.',
    keywords: 'hardcover token api key check now not matched link shelves'
  },
  {
    id: 'summary-auto',
    section: 'library-summaries',
    title: 'Make a summary when a book is first completed',
    description:
      'Off: completing a book makes no summary, and turning this back on makes none for the books completed meanwhile. You can still make one from the book page.',
    keywords: 'automatic auto completed complete finish generate ai cost'
  },
  // Book summaries session 5: the series recap.
  {
    id: 'summary-recap-auto',
    section: 'library-summaries',
    title: 'Update the story so far automatically',
    description:
      'A series’ story so far is made again when a volume summary changes or a volume with a summary is completed. Off: only its Regenerate button on the series page updates it.',
    keywords: 'story so far recap series previously automatic update rebuild ai cost'
  },
  {
    id: 'summary-languages',
    section: 'library-summaries',
    title: 'Summary languages',
    description:
      'A button for each on a book’s summary and description, beside its own language. A language is translated the first time you choose it, then kept for offline reading.',
    keywords: 'language translation translate english japanese description'
  },
  // Book reviews (2026-12-02)
  {
    id: 'review-sources',
    section: 'library-reviews',
    title: 'Sources and their order',
    description:
      'The tabs of the reviews panel, in this order: Japanese books’ sources, and Goodreads for English books. A source with no reviews for a book is left out. This device only.',
    keywords: 'reviews sources tabs order bookmeter 読書メーター amazon natively goodreads english'
  },
  {
    id: 'review-amazon-summary',
    section: 'library-reviews',
    title: 'Amazon’s AI summary',
    description:
      'Shown above Amazon’s reviews when Amazon has one (written by Amazon’s AI from its reviews); for an English book, Amazon US’s “Customers say” beside What readers say. This device only.',
    keywords: 'amazon ai summary お客様のご意見 aspects customers say amazon us english'
  },
  {
    id: 'review-strip',
    section: 'library-reviews',
    title: 'Review highlights under the description',
    description:
      'A row of review cards after the description: the first source’s best, or every source in turn. Spoilers are never in it. This device only.',
    keywords: 'highlights carousel strip cards reviews description'
  },
  {
    id: 'review-spoilers',
    section: 'library-reviews',
    title: 'Spoilers',
    description:
      'Reviews 読書メーター flags, reviews that say ネタバレ, and Natively’s marked parts, until you complete the book. The same on every device.',
    keywords: 'spoiler spoilers ネタバレ blur hide completed reviews'
  },
  {
    id: 'readers-say-panel',
    section: 'library-reviews',
    title: 'What readers say, in the panel',
    description:
      'An AI summary of the reviews at the top of the reviews panel: short points, each with the reviews it comes from. Never a spoiler. This device only.',
    keywords: 'what readers say ai summary reviews 読者の声 points'
  },
  {
    id: 'readers-say-book-page',
    section: 'library-reviews',
    title: 'What readers say, on the book page',
    description:
      'One line after the description with the summary’s first point, when the book has one. This device only.',
    keywords: 'what readers say ai summary reviews book page line description'
  },
  {
    id: 'reviews-server',
    section: 'library-reviews',
    title: 'Reading reviews',
    description:
      'How many of 読書メーター’s newest reviews are read, reading ahead for the books you’re reading, next in your series or in a collection, and the AI summaries of the reviews. Kept on the library server.',
    keywords:
      'bookmeter 読書メーター pages newest read ahead prefetch refresh what readers say ai summary model'
  },
  {
    id: 'summary-spoiler-blur',
    section: 'library-summaries',
    title: 'Spoiler blur',
    description: 'A blurred summary shows only part of its overview until you tap Show summary.',
    keywords: 'spoiler spoilers blur hide hidden completed'
  },
  {
    id: 'summary-character-layout',
    section: 'library-summaries',
    title: 'Characters',
    description: 'This device only: how the Characters tab shows the characters.',
    keywords: 'characters layout list cards carousel'
  },
  {
    id: 'summary-relationship-layout',
    section: 'library-summaries',
    title: 'Relationships',
    description: 'This device only: a list, or a diagram of who is tied to whom.',
    keywords: 'relationships layout list diagram'
  },
  {
    id: 'summary-models',
    section: 'library-summaries',
    title: 'Models',
    description:
      'Which AI models make summaries, in fallback order: the first setup that works makes it. Kept on the library server.',
    keywords: 'ai model models fallback order sonnet opus sol translator setup'
  },
  // Library › Book page: the links (calibre-metadata-display.md)
  {
    id: 'links-placement',
    section: 'library-book-page',
    title: 'Where the links go',
    description: 'Store and book-site links on a Calibre book’s page.',
    keywords: 'links store placement section panel buttons'
  },
  {
    id: 'links-more-as',
    section: 'library-book-page',
    title: 'More opens as',
    description: 'How the More button shows the links set to Menu.',
    keywords: 'links store dropdown modal menu'
  },
  {
    id: 'links-search',
    section: 'library-book-page',
    title: 'Search links',
    description:
      'When a store has no saved id for the book, link to a search for its title and author (marked with a magnifier). Off: that store isn’t shown for the book.',
    keywords: 'links store search magnifier'
  },
  {
    id: 'book-edit-as',
    section: 'library-book-page',
    title: 'Book form opens as',
    description:
      'The pencil on a Calibre book’s page opens its edit form in a side panel or a modal.',
    keywords: 'edit details pencil form side panel modal calibre'
  },
  {
    id: 'book-rating-empty',
    section: 'library-book-page',
    title: 'A book without a rating',
    description: 'The line under the byline: hidden, or “No rating”.',
    keywords: 'rating stars no rating'
  },
  // The Natively level (2026-11-24): read by the library server, so kept there.
  {
    id: 'natively-levels',
    section: 'library-book-page',
    title: 'Natively level',
    description:
      'The library server reads the level of every book with a direct Natively link, and again when its page opens and the level is old. Kept on the library server.',
    keywords: 'natively level difficulty jlpt grading level: sort'
  },
  // Store ratings (2026-11-25): what other readers thought, read by the library server.
  {
    id: 'store-ratings',
    section: 'library-book-page',
    title: 'Store ratings',
    description:
      'Other readers’ ratings from Amazon and BOOK☆WALKER (and 読書メーター’s readers and Natively’s learners; for English books Goodreads and Amazon US) on the book page, for the Rating, Most rated and Most read sorts and the rating:, ratings: and readers: searches. Which ones this device shows; the rest is kept on the library server.',
    keywords:
      'rating ratings reviews readers stars amazon bookwalker bookmeter 読書メーター natively goodreads sort rating: ratings: readers: myrating:'
  },
  // Editions in other languages and manga (2026-12-08, ln-original-links.md).
  {
    id: 'edition-switch-place',
    section: 'library-book-page',
    title: 'Other editions',
    description:
      'This device only: where a book’s page shows 日本語 | English | Manga when the library holds the book in another language or as a manga.',
    keywords:
      'edition editions translation original japanese english manga adaptation 日本語 switch'
  },
  {
    id: 'edition-missing-line',
    section: 'library-book-page',
    title: 'Editions not in the library',
    description:
      'A line under the editions naming a translation RanobeDB knows that no library holds. The same on every device.',
    keywords: 'edition translation missing not in library ranobedb english japanese'
  },
  // English books' ratings (2026-12-08): how the Rating sort compares the languages.
  {
    id: 'rating-sort-languages',
    section: 'library-book-page',
    title: 'Rating sort across languages',
    description:
      'Goodreads readers rate lower than Japanese store readers. Within each language: every book is placed against its own language’s books, so a good English book sits beside a good Japanese one. By stars: the rating itself. Within one language both give the same order.',
    keywords: 'rating sort language english japanese goodreads amazon stars rank'
  },
  // Hide the Audiobook section for chosen libraries or tags (2026-12-04, manga-library.md
  // "After E"): one synced setting.
  {
    id: 'audiobook-hide',
    section: 'library-book-page',
    title: 'Hide the Audiobook section for books in these libraries or with these tags',
    description:
      'A book in any of these libraries, or with any of these tags, shows no Audiobook section on its page and no Audiobook menu in the reader. A book with a linked audiobook, or audio stored on this device, still shows them; uploaded books always do.',
    keywords:
      'audiobook audio hide section manga picture books whispersync tags libraries マンガ 画像のみ'
  },
  {
    id: 'series-edit-as',
    section: 'library-editing',
    title: 'Series editor opens as',
    description: 'Edit series (on a series page) in a side panel or a modal. This device only.',
    keywords: 'edit series rename numbers side panel modal'
  },
  {
    id: 'tags-you-can-pick',
    section: 'library-editing',
    title: 'Tags you can pick',
    description:
      'The tags the edit form offers, and the list the cleanup’s tagging of new books picks from. Changing this list writes nothing to your books: they keep the tags they have. One list for every device.',
    keywords: 'tags genres list vocabulary your tags cleanup new books'
  },
  {
    id: 'epub-fixes',
    section: 'data-import',
    title: 'Fix EPUB files on import',
    keywords: 'epub import fixes html'
  },
  {
    id: 'restrict-links',
    section: 'data-import',
    title: 'Only fix links',
    description: 'Applies the fix for wrongly closed elements to links only.',
    parent: 'epub-fixes'
  },
  {
    id: 'migration',
    section: 'data-tools',
    title: 'Migration from the old sync',
    description:
      'The one-time move of books, places and statistics from the old file sync to the library server, and its check page.'
  },
  {
    id: 'cleanup',
    section: 'data-tools',
    title: 'Calibre library cleanup',
    description:
      'Removes duplicate copies from the Calibre library and fixes metadata, in batches you can undo. Off until you turn it on there.'
  },
  {
    id: 'cleanup-libraries-as',
    section: 'data-tools',
    title: 'Libraries on the cleanup page',
    description:
      'Picker: a button for each Calibre library, and the cleanup of the one you pick. Side by side: both libraries at once, one column each (one after the other on a phone). On this device.',
    keywords: 'cleanup libraries manga picker side by side columns'
  },

  // Statistics
  {
    id: 'day-start',
    section: 'stats-days',
    title: 'Day starts at',
    description:
      'Reading before this time counts for the previous day. Applies to reading recorded from now on; days from before device tracking keep their date.'
  },
  {
    id: 'week-start',
    section: 'stats-days',
    title: 'Week starts on',
    description: 'Used by the Stats page and weekly goals.'
  },
  {
    id: 'stats-enabled',
    section: 'stats-tracker',
    title: 'Track reading time',
    description:
      'Shows the tracker button in the reader’s bottom-left corner. Tap it to start or pause a session.',
    keywords: 'statistics enable tracker'
  },
  {
    id: 'auto-pause',
    section: 'stats-tracker',
    title: 'Pause by itself',
    keywords: 'tracker auto pause',
    parent: 'stats-enabled'
  },
  {
    id: 'popup-detection',
    section: 'stats-tracker',
    title: 'Keep running while a dictionary popup is open',
    description:
      'For Yomitan and jpdb-browser-reader popups. Off: the tracker pauses while one is open. With Yomitan’s “Use a secure container around popups” on (its default), a lookup made while text is selected isn’t seen.',
    keywords: 'dictionary detection yomitan',
    parent: 'stats-enabled'
  },
  {
    id: 'idle-time',
    section: 'stats-tracker',
    title: 'Pause when idle',
    description:
      'Pauses after this long without a page turn or scroll; the next one resumes it. 0: never (12 hours at most).',
    keywords: 'idle',
    parent: 'stats-enabled'
  },
  {
    id: 'idle-rollback',
    section: 'stats-tracker',
    title: 'Take the idle time back out',
    description: 'Subtracts the idle wait from the session when the tracker pauses.',
    keywords: 'rollback statistics idle',
    parent: 'stats-enabled'
  },
  {
    id: 'autostart',
    section: 'stats-tracker',
    title: 'Start on the first page turn',
    description:
      'Starts the tracker on your first page turn after opening a book; page changes in the first seconds (restoring your place, layout) are ignored until the count has been still this long. 0: off.',
    keywords: 'autostart tracker',
    parent: 'stats-enabled'
  },
  {
    id: 'long-press',
    section: 'stats-tracker',
    title: 'Hold to open the tracker menu',
    description: 'A tap pauses or resumes the tracker; holding it this long opens its menu.',
    keywords: 'long press',
    parent: 'stats-enabled'
  },
  {
    id: 'open-on-done',
    section: 'stats-tracker',
    title: 'Open the tracker when a book is finished',
    parent: 'stats-enabled'
  },
  {
    id: 'add-on-done',
    section: 'stats-tracker',
    title: 'Count the rest of the book when finished',
    description:
      'Adds the characters (in the picture reader: the pages) between your place and the end of the book to the statistics.',
    keywords: 'update on completion',
    parent: 'stats-enabled'
  },
  {
    id: 'custom-point-pause',
    section: 'stats-tracker',
    title: 'Pause while setting the reading line',
    description: 'Pauses the tracker while you move the custom reading line, and resumes it after.',
    keywords: 'custom point pauses tracker',
    parent: 'stats-enabled'
  },
  {
    id: 'forward-skip',
    section: 'stats-skipping',
    title: 'Forward jump',
    description: 'Moving forward more than this between two ticks counts as a jump. 0: off.',
    keywords: 'skip threshold'
  },
  {
    id: 'backward-skip',
    section: 'stats-skipping',
    title: 'Backward jump',
    description: 'Moving back more than this between two ticks counts as a jump. 0: off.',
    keywords: 'skip threshold'
  },
  {
    id: 'skip-action',
    section: 'stats-skipping',
    title: 'After a jump',
    description: 'Ignore it, or pause the tracker.',
    keywords: 'threshold action'
  },
  {
    id: 'speed-goal-min',
    section: 'stats-goals',
    title: 'A speed goal counts after',
    description:
      'A speed goal counts for a day, week or month only after this much tracked reading in it.'
  },
  {
    id: 'time-left',
    section: 'stats-bar',
    title: 'Time left',
    description:
      'This device only. How long the chapter or the book will take at your recent speed in the book.'
  },
  {
    id: 'time-left-recent',
    section: 'stats-bar',
    title: 'Based on your newest reading',
    description: 'Time left uses this much of your newest reading in the book.',
    parent: 'time-left'
  },
  {
    id: 'time-left-min',
    section: 'stats-bar',
    title: 'Use your overall speed below',
    description:
      'With less reading than this in a book, time left uses your overall speed instead.',
    parent: 'time-left'
  },
  {
    id: 'on-track-dot',
    section: 'stats-bar',
    title: 'On-track dot',
    description:
      'This device only. A dot at the right end of the bottom bar: filled when your goals are on track, with a tick when they are met, an empty ring when one is behind. Tap it to see each goal.',
    keywords: 'goals dot'
  },
  {
    id: 'on-track-rule',
    section: 'stats-bar',
    title: 'Week and month goals',
    parent: 'on-track-dot'
  },

  // Audiobooks
  {
    id: 'audio-scan',
    section: 'audio-folder',
    title: 'Scan again',
    description:
      'New audiobooks show up after the next scan: every day, when the server starts, or now.'
  },
  {
    id: 'audio-books-list',
    section: 'audio-books',
    title: 'Linked books',
    keywords: 'audiobook list search'
  },
  { id: 'pc-state', section: 'audio-pc', title: 'The PC', keywords: 'status online' },
  {
    id: 'pc-keep-loaded',
    section: 'audio-pc',
    title: 'Keep the voice loaded',
    description:
      'After read-aloud or an Enrich clip. Loading the voice takes about 2 minutes; while it is kept, audiobooks and subtitles wait. 0 lets it go at once.'
  },
  {
    id: 'pc-pause',
    section: 'audio-pc',
    title: 'Pause the PC',
    description: 'While paused, the PC takes no new jobs; a job already running finishes.'
  },
  { id: 'pc-jobs', section: 'audio-pc', title: 'Waiting and running', keywords: 'jobs queue' },
  {
    id: 'voice-upload',
    section: 'audio-voices',
    title: 'Add your own recording',
    keywords: 'upload voice'
  },
  { id: 'voice-describe', section: 'audio-voices', title: 'Describe a voice', keywords: 'sample' },
  {
    id: 'voice-model-add',
    section: 'audio-models',
    title: 'Add a model',
    keywords: 'hugging face download language'
  },
  { id: 'pause-sentence', section: 'audio-pauses', title: 'After a sentence' },
  { id: 'pause-paragraph', section: 'audio-pauses', title: 'After a paragraph' },
  { id: 'pause-chapter', section: 'audio-pauses', title: 'After a chapter' },
  {
    id: 'pause-dialogue',
    section: 'audio-pauses',
    title: 'Between narration and dialogue',
    description:
      'Inside a sentence like 「行こう」と彼は言った。 when the dialogue has a voice of its own (also for read-aloud and Anki’s sentence audio).'
  },
  {
    id: 'speaker-unsure',
    section: 'audio-speakers',
    title: 'A speaker is unsure below',
    description:
      'Quotes whose speaker the PC was less sure of are listed under “To check” on a book’s “Check quotes” page.'
  },

  // Anki
  {
    id: 'anki-url',
    section: 'anki-connection',
    title: 'AnkiConnect address',
    keywords: 'url port'
  },
  {
    id: 'anki-key',
    section: 'anki-connection',
    title: 'AnkiConnect key',
    description: 'Only if AnkiConnect asks for one. It stays on this device.'
  },
  { id: 'anki-timeout', section: 'anki-connection', title: 'Wait for Anki' },
  {
    id: 'anki-check',
    section: 'anki-connection',
    title: 'Connect to Anki',
    description: 'Checks the address and loads your note types.'
  },
  {
    id: 'anki-auto-enrich',
    section: 'anki-enrich',
    title: 'Enrich new cards automatically',
    description:
      'When you make a card in Yomitan while reading, it gets the sentence audio, cover and link as Enrich would. A card is enriched when the sentence in its Sentence field is in the open book, so the note type needs its Sentence field set up below.',
    keywords: 'auto'
  },
  {
    id: 'anki-auto-enrich-seconds',
    section: 'anki-enrich',
    title: 'Ask Anki for new cards every',
    parent: 'anki-auto-enrich'
  },
  {
    id: 'anki-days',
    section: 'anki-enrich',
    title: 'Enrich notes added in the last',
    description: 'Enrich changes the newest note added in this time.'
  },
  {
    id: 'anki-tag-prefix',
    section: 'anki-enrich',
    title: 'Before the title tag',
    description:
      'Cards get the book’s title as a tag. For example book:: gives book::タイトル; empty gives the title alone.'
  },
  {
    id: 'anki-picture-side',
    section: 'anki-enrich',
    title: 'Picture of the page: longest side',
    description:
      'In the picture reader a card can get the page it was made on (the field “Picture of the page” under Fields). The picture is made no larger than this.',
    keywords: 'manga picture image page screenshot size'
  },
  {
    id: 'anki-picture-quality',
    section: 'anki-enrich',
    title: 'Picture of the page: quality',
    description: 'JPEG quality. Higher looks better and takes more room in Anki.',
    keywords: 'manga picture image page jpeg quality'
  },
  { id: 'anki-audio-max', section: 'anki-audio', title: 'Longest sentence audio' },
  {
    id: 'anki-audio-threshold',
    section: 'anki-audio',
    title: 'How closely the subtitles must match',
    description:
      'To find a sentence’s audio, its text is looked for in the subtitles. When they word it a little differently (kana instead of kanji, a missing word), the closest lines are used if they are at least this similar: 0.6 = 60 %. Higher is stricter.'
  },
  {
    id: 'anki-pc-audio',
    section: 'anki-audio',
    title: 'Sentence audio read by TTS',
    description:
      'For a book without an audiobook, the PC reads the sentence with its default voice for the book’s language, and the audio is added to the card once the PC has read it (it waits under Waiting sentence audio on the device you used). The pronunciation fixes in Audiobooks apply; a book’s page can choose its own voice.',
    keywords: 'voice model dialogue'
  },
  { id: 'anki-note-type', section: 'anki-fields', title: 'Note type' },
  {
    id: 'anki-notice-seconds',
    section: 'anki-reader',
    title: 'Close the message after',
    description: 'After enriching a card. 0 keeps it open.'
  },

  // AI
  { id: 'ai-key-anthropic', section: 'ai-keys', title: 'Anthropic API key', keywords: 'claude' },
  { id: 'ai-key-openai', section: 'ai-keys', title: 'OpenAI API key', keywords: 'gpt' },
  {
    id: 'ai-limit',
    section: 'ai-spending',
    title: 'Monthly spending limit',
    description: 'For every AI feature together. Empty: nothing is sent to a model.',
    keywords: 'budget'
  },
  { id: 'ai-month', section: 'ai-spending', title: 'This month', keywords: 'spent' },
  { id: 'ai-history', section: 'ai-spending', title: 'Earlier months', keywords: 'history' },
  {
    id: 'ai-check',
    section: 'ai-models',
    title: 'Check models',
    description: 'Asks each provider, with your key, which models it offers.'
  },
  {
    id: 'ai-add-model',
    section: 'ai-models',
    title: 'Add a model',
    description:
      'From the models Anthropic and OpenAI offer your keys, checked with one tiny test request before it is added.',
    keywords: 'new model'
  },
  {
    id: 'ai-stall',
    section: 'ai-advanced',
    title: 'Cancel an Anthropic batch with no answers after',
    description:
      "If Anthropic hasn't answered anything in a batch by then, the batch is cancelled and its questions are asked one call each. 0 = wait as long as the provider takes (up to 24 hours)."
  },
  {
    id: 'ai-stall-openai',
    section: 'ai-advanced',
    title: 'Cancel an OpenAI batch with no answers after',
    description:
      'The same for OpenAI, whose batches often take an hour or more. 0 = wait as long as OpenAI takes (up to 24 hours).'
  },
  {
    id: 'ai-flex-retries',
    section: 'ai-advanced',
    title: 'Flex: tries before the normal price',
    description:
      'A model set to Flex is asked at half price when OpenAI has room. When OpenAI refuses a call for lack of room (not charged), it is tried this many more times, then sent at the normal price.',
    keywords: 'flex service tier'
  },
  {
    id: 'ai-fail-wait',
    section: 'ai-advanced',
    title: 'Wait after a failed batch',
    description:
      'When a provider refuses a whole batch, that model sends no batch for this long, twice as long after each further failure in a row.',
    keywords: 'backoff refused batch'
  },
  {
    id: 'ai-fail-max-wait',
    section: 'ai-advanced',
    title: 'Longest wait between failing batches',
    description: 'Also how often a model whose batches are paused tries one batch.'
  },
  {
    id: 'ai-fail-pause',
    section: 'ai-advanced',
    title: 'Pause batches after failures in a row',
    description:
      "Then the model's batches are paused and a notification goes out; it ends once a batch is accepted again."
  },
  {
    id: 'ai-fail-fallback',
    section: 'ai-advanced',
    title: 'While batches are paused',
    description:
      "Wait (the model's questions wait for its batches), or ask its questions one call each for the rest of the run, at full price. The model's own setting is not changed."
  },
  {
    id: 'ai-queue-default',
    section: 'ai-advanced',
    title: 'Batch queue cap per model',
    description:
      "The most estimated prompt tokens one model may have in batches at its provider, unless its row says otherwise. Your account's real limit is on the provider's Limits page (OpenAI: enqueued tokens per model). 0 = no cap.",
    keywords: 'enqueued tokens limit'
  },
  {
    id: 'ai-turnaround',
    section: 'ai-advanced',
    title: 'Expected batch time before one is measured',
    description:
      "Only for the time left until a run's first batch comes back; after that, the measured time is used."
  },
  {
    id: 'ai-connect',
    section: 'ai-advanced',
    title: 'Wait for each address when connecting',
    description:
      'A provider can have several addresses (IPv4 and IPv6). If one takes longer than this to connect, the next is tried. Your network has no IPv6 route, so a short wait (250 ms is Node’s own) cut off the working IPv4 connection on 2026-11-19.'
  },
  {
    id: 'ai-workers',
    section: 'ai-advanced',
    title: 'Calls at the same time',
    description:
      'For a model asked one call each: how many questions run at once (a new one starts as each ends). More is faster and costs the same; past the provider’s own limit it answers “busy” and the work waits and tries again.'
  },
  {
    id: 'ai-batch-size',
    section: 'ai-advanced',
    title: 'Questions per batch',
    description: 'Providers allow up to 50,000.'
  },
  {
    id: 'ai-poll',
    section: 'ai-advanced',
    title: 'Check a batch every',
    description: 'How often the server asks a provider whether a batch is done.'
  },
  {
    id: 'ai-max-tokens',
    section: 'ai-advanced',
    title: 'Longest Claude answer',
    description:
      'Thinking included. Too low cuts answers off (8,000 starved one book in the tests); you pay only for what is written.'
  },
  {
    id: 'ai-timeout',
    section: 'ai-advanced',
    title: 'Time limit per call',
    description: 'A call that takes longer is tried again.'
  },
  {
    id: 'ai-attempts',
    section: 'ai-advanced',
    title: 'Tries per question',
    description:
      'Only when the provider is busy or has a server error. A refusal or an unusable answer is never asked again.'
  },
  {
    id: 'ai-batch-price',
    section: 'ai-advanced',
    title: 'Batch price',
    description: '0.5 = half price; used to count what batches cost.'
  },
  {
    id: 'ai-structured',
    section: 'ai-advanced',
    title: 'Ask for answers in the exact format',
    description:
      'The providers then always answer in the shape the feature reads. Turn off only if a provider refuses it.'
  },

  // Notifications
  { id: 'notify-discord', section: 'notify-channels', title: 'Discord', keywords: 'webhook' },
  {
    id: 'notify-email',
    section: 'notify-channels',
    title: 'Email (Gmail)',
    keywords: 'gmail app password'
  },
  {
    id: 'notify-digest-time',
    section: 'notify-general',
    title: 'Daily summary at',
    keywords: 'digest time'
  },
  { id: 'notify-zone', section: 'notify-general', title: 'Time zone' },
  {
    id: 'notify-link-base',
    section: 'notify-general',
    title: 'Link address',
    description: 'Messages link here, to the page where a problem is fixed.'
  },
  {
    id: 'notify-finished',
    section: 'notify-general',
    title: 'Finished jobs',
    description: 'Subtitles and audiobooks made on the PC, merges on the NAS.'
  },
  {
    id: 'discord-status-on',
    section: 'discord-status',
    title: 'Show what I’m reading on Discord',
    description:
      'The book, your speed and the time of this session, from any device, while the PC is on with Discord open. Anyone who can see your Discord activity sees it.',
    keywords: 'playing rich presence'
  },
  {
    id: 'discord-status-id',
    section: 'discord-status',
    title: 'Discord application ID',
    keywords: 'playing rich presence developer'
  },
  {
    id: 'discord-status-title',
    section: 'discord-status',
    title: 'Show the title',
    description: 'A book whose cover is blurred shows “Reading” in place of its title.'
  },
  {
    id: 'discord-status-cover',
    section: 'discord-status',
    title: 'Show the book’s cover',
    description:
      'From Amazon or BOOK☆WALKER, in place of your application’s icon. A book without a store cover keeps the icon; one whose title is hidden never shows its cover.'
  },
  {
    id: 'discord-status-speed',
    section: 'discord-status',
    title: 'Show the speed',
    description: 'Characters an hour, words a minute, or pages in the picture reader.'
  },
  {
    id: 'discord-status-speed-after',
    section: 'discord-status',
    title: 'Speed shows after',
    description: 'The first minutes of a session jump around.'
  },
  {
    id: 'discord-status-pause',
    section: 'discord-status',
    title: 'Hide after a pause of',
    description:
      'A dictionary lookup pauses the timer too, so a short pause keeps the status. Turning the screen off or going to another app or tab hides it at once.'
  },
  {
    id: 'discord-status-update',
    section: 'discord-status',
    title: 'Update every',
    description:
      'How often a device reports while you read. At most half of “Forget a silent device after”.'
  },
  {
    id: 'discord-status-expire',
    section: 'discord-status',
    title: 'Forget a silent device after',
    description:
      'When a device goes without a word: no connection, or asleep before it could tell. At least twice “Update every”.'
  },

  // Diagnostics
  { id: 'diag-refresh', section: 'diag-device', title: 'Refresh', keywords: 'as of' },
  { id: 'diag-open-problems', section: 'diag-notify', title: 'Open problems' },
  { id: 'diag-sent', section: 'diag-notify', title: 'Sent messages', keywords: 'log failed' },

  // Reader › Toolbars (reader toolbars session 2): one row per entry of each bar, with the
  // screen's own words (toolbar-labels.ts). The bottom bar's Anki, Read aloud and return
  // marker rows replace the old switches; their old titles are keywords, so old searches land.
  ...TOP_IDS.map((id) => ({
    id: `toolbar-top-${id}`,
    section: 'reader-toolbars',
    title: TOP_LABELS[id].name,
    description: TOP_LABELS[id].description,
    keywords: `top bar toolbar ${TOP_LABELS[id].keywords ?? ''}`.trim()
  })),
  ...BOTTOM_IDS.map((id) => ({
    id: `toolbar-bottom-${id}`,
    section: 'reader-toolbars',
    title: BOTTOM_LABELS[id].name,
    description: BOTTOM_LABELS[id].description,
    keywords: `bottom bar toolbar footer ${BOTTOM_LABELS[id].keywords ?? ''}`.trim()
  })),

  // Library › Links: one row per link, with the screen's own words (link-labels.ts).
  ...BOOK_LINKS.map((link) => ({
    id: `book-link-${link.id}`,
    section: 'library-links',
    title: link.name,
    description: LINK_LABELS[link.id].description,
    keywords: `link store ${LINK_LABELS[link.id].keywords ?? ''}`.trim()
  }))
];

const SECTION_BY_ID = new Map(SETTINGS_SECTIONS.map((s) => [s.id, s]));
const SETTING_BY_ID = new Map(SETTINGS_CATALOG.map((s) => [s.id, s]));

export function catalogSection(id: string): CatalogSection | undefined {
  return SECTION_BY_ID.get(id);
}

export function catalogSetting(id: string): CatalogSetting | undefined {
  return SETTING_BY_ID.get(id);
}

/** DOM ids: a section is `s-<id>`, a row `setting-<id>`. */
export const sectionDomId = (id: string) => `s-${id}`;
export const settingDomId = (id: string) => `setting-${id}`;
