import type { FeatureId } from './features';

/*
 * Every setting the server stores, every stored key, and how each starts and why (Settings ›
 * Setup; the user, 2026-12-11: "A feature that isn't set up must refuse to run and say exactly
 * what's missing, with links to the settings", "Tell me every setting I must set before I need
 * it", "Every stored key gets a read-only Test/Check").
 *
 * tests/readiness.test.ts fails when
 *   - a server settings store (STORES) gains a top-level setting that isn't listed here,
 *   - any setting, at any depth, starts off or empty and isn't listed here by its full path,
 *   - an entry names a setting that no longer exists,
 *   - a stored key has no entry in CREDENTIALS or no read-only Check,
 *   - a link goes to a Settings row, section or control that doesn't exist.
 *
 * The synced settings each device keeps (Settings › Library, Reader…) that start off or empty are
 * listed in the web app, apps/web/src/lib/setup/global-settings.ts, with a test of their own.
 */

export type Role =
  /** A feature refuses to run (or can't) until it is set; it shows in the feature's list. */
  | 'needed'
  /** Off or empty by choice; the feature works without it, and the entry says what it adds. */
  | 'optional'
  /** Starts with a value that works; changing it only changes how something behaves. */
  | 'works'
  /** The server's own bookkeeping, or a value only the server sets; never shown as a setting. */
  | 'internal';

export interface SettingEntry {
  /** `<store>.<path>`: the store's id (STORES) and the setting's path in its defaults. */
  key: string;
  /** The words the user sees for it. */
  label: string;
  role: Role;
  /**
   * How it starts, in words. Left out for a setting that starts with a working value: Setup then
   * shows the value itself, read from the defaults, so the two can't disagree.
   */
  startsAs?: string;
  /** Why it starts that way (or what it is, for internal ones). */
  why: string;
  /**
   * Where the user sets it: `/settings?tab=<tab>#setting-<row>` (a row), `#s-<section>`, or the
   * cleanup page's Settings tab `/cleanup?tab=settings#cleanup-set-<part>`. None: only the
   * server sets it.
   */
  href?: string;
  /** Features that need it (role needed) or that it adds to (role optional). */
  features?: FeatureId[];
}

/** The server's settings stores: their ids here and where their defaults live. */
export const STORES = [
  'cleanup',
  'ai',
  'hardcover',
  'natively',
  'ratings',
  'reviews',
  'bookmeter',
  'ocr',
  'summaries',
  'notifications',
  'discordStatus',
] as const;
export type StoreId = (typeof STORES)[number];

const row = (tab: string, id: string) => `/settings?tab=${tab}#setting-${id}`;
const section = (tab: string, id: string) => `/settings?tab=${tab}#s-${id}`;
const cleanup = (part: string) => `/cleanup?tab=settings#cleanup-set-${part}`;
/** The /cleanup page's own cards (each stage and pass has its Off / Preview / On there). */
const CLEANUP_PAGE = '/cleanup';

// ------------------------------------------------------------------------------------- cleanup

const CLEANUP: SettingEntry[] = [
  {
    key: 'cleanup.contentServerUrl',
    label: 'Calibre content server address',
    role: 'needed',
    startsAs: 'Empty',
    why: 'Only you know where your Calibre content server runs; the cleanup writes only through it.',
    href: cleanup('content-server'),
    features: ['cleanup'],
  },
  {
    key: 'cleanup.calibreUsername',
    label: 'Calibre user name',
    role: 'needed',
    startsAs: 'Empty',
    why: 'The content server’s own user account; the app never makes one.',
    href: cleanup('content-server'),
    features: ['cleanup'],
  },
  {
    key: 'cleanup.calibreLibraryId',
    label: 'Calibre content server library of the first library',
    role: 'works',
    startsAs: 'Empty (found by the library’s folder name)',
    why: 'Found automatically: the content server library named like the folder, else the only one it has. A name set here is used instead.',
    href: cleanup('content-server'),
  },
  {
    key: 'cleanup.targetLibraryId',
    label: 'Library to clean (old setting)',
    role: 'internal',
    startsAs: 'Not chosen',
    why: 'Replaced by the libraries list; kept so a server from before still reads it.',
  },
  {
    key: 'cleanup.libraries',
    label: 'Libraries the cleanup works on',
    role: 'needed',
    startsAs: 'None',
    why: 'Only you know which libraries the cleanup may change.',
    href: cleanup('library'),
    features: ['cleanup'],
  },
  {
    key: 'cleanup.models',
    label: 'Models per cleanup task',
    role: 'works',
    why: 'The models measured for each task.',
    href: cleanup('models'),
  },
  {
    key: 'cleanup.pacing',
    label: 'Pace (all stages)',
    role: 'works',
    why: 'A pace the NAS keeps up with while you read.',
    href: cleanup('pacing'),
  },
  {
    key: 'cleanup.pacing.itemDelaySeconds',
    label: 'Pause between books',
    role: 'works',
    startsAs: 'None',
    why: 'The batch size and the disk pace already keep the NAS free.',
    href: cleanup('pacing'),
  },
  {
    key: 'cleanup.customTags',
    label: 'Your own Calibre tags',
    role: 'works',
    startsAs: 'Empty (every tag you add in Calibre stays anyway)',
    why: 'Tags the cleanup never removes and carries over from a copy it removes.',
    href: cleanup('tags'),
  },
  {
    key: 'cleanup.takeOffTags',
    label: 'Tags to take off your books',
    role: 'optional',
    startsAs: 'Empty (no tag of yours is taken off)',
    why: 'Marks another program left in Calibre; only you know which they are.',
    href: cleanup('tags'),
    features: ['cleanup'],
  },
  {
    key: 'cleanup.tagLooks',
    label: 'When I add a tag, check the books I already have',
    role: 'works',
    startsAs: 'By hand',
    why: 'Automatically pays the AI without asking you first, so it is only on when you choose it.',
    href: cleanup('tags'),
  },
  {
    key: 'cleanup.siteTags',
    label: 'How a catalog site’s tag counts',
    role: 'internal',
    why: 'The limits measured for AniList and MangaUpdates, and how often the free sites are read again.',
  },
  {
    key: 'cleanup.tagList',
    label: 'Tags you can pick',
    role: 'works',
    why: 'Changes to the tag list offered when you edit a book.',
    href: row('library', 'tags-you-can-pick'),
  },
  {
    key: 'cleanup.tagList.removed',
    label: 'Tags taken off the list',
    role: 'works',
    startsAs: 'None',
    why: 'Every tag of the vocabulary is offered until you take one off.',
    href: row('library', 'tags-you-can-pick'),
  },
  {
    key: 'cleanup.tagList.added',
    label: 'Tags you added to the list',
    role: 'works',
    startsAs: 'None',
    why: 'The vocabulary’s own tags until you add one.',
    href: row('library', 'tags-you-can-pick'),
  },
  {
    key: 'cleanup.gate',
    label: 'Checks (all stages)',
    role: 'works',
    why: 'The share of right answers each field needs on your labeled books before it is written.',
    href: cleanup('checks'),
  },
  {
    key: 'cleanup.gate.stage4Percent',
    label: 'Stage 4 bars per field',
    role: 'works',
    startsAs: 'None (the default bar)',
    why: 'One bar for every field until you set one.',
    href: cleanup('checks'),
  },
  {
    key: 'cleanup.gate.stage4EnPercent',
    label: 'Stage 4 bars per field (English)',
    role: 'works',
    startsAs: 'None (the default bar)',
    why: 'One bar for every field until you set one.',
    href: cleanup('checks'),
  },
  ...(
    [
      ['labeledBooksFile', 'Labeled books file'],
      ['duplicatePairsFile', 'Labeled duplicate pairs file'],
      ['picturePairsFile', 'Labeled picture pairs file'],
      ['audiobookPairsFile', 'Labeled audiobook pairs file'],
      ['audiobookEbookPairsFile', 'Labeled audiobook and ebook pairs file'],
      ['audiobookEnLabelsFile', 'Labeled English audiobooks file'],
      ['audiobookEnEbookPairsFile', 'Labeled English audiobook and ebook pairs file'],
      ['genreLabelsFile', 'Labeled genres file'],
      ['mangaLabelsFile', 'Labeled manga file'],
    ] as const
  ).map(
    ([k, label]): SettingEntry => ({
      key: `cleanup.gate.${k}`,
      label,
      role: 'works',
      startsAs: 'Empty (the file shipped with the app)',
      why: 'The labels in the app’s reference sample are used until you name another file.',
      href: cleanup('checks'),
    }),
  ),
  {
    key: 'cleanup.reviewAlarmPercent',
    label: 'Pause a field when review results rise by',
    role: 'works',
    why: 'Stops a stage before many doubtful values pile up.',
    href: cleanup('checks'),
  },
  {
    key: 'cleanup.libraryChangedPausePercent',
    label: 'Pause when the library changed under a batch by',
    role: 'works',
    why: 'Stops a stage when Calibre changed a lot since the analysis.',
    href: cleanup('checks'),
  },
  {
    key: 'cleanup.failedPausePercent',
    label: 'Pause when a batch’s failed items pass',
    role: 'works',
    why: 'A few failed items are listed; more pause the stage.',
    href: cleanup('checks'),
  },
  {
    key: 'cleanup.covers',
    label: 'Covers',
    role: 'works',
    why: 'Limits that keep covers sharp and small enough.',
    href: cleanup('covers'),
  },
  {
    key: 'cleanup.duplicates',
    label: 'Same text in other files (stage 3)',
    role: 'works',
    why: 'The shares measured on your labeled pairs.',
    href: cleanup('duplicates'),
  },
  {
    key: 'cleanup.duplicates.spreadKeepBoth',
    label: 'Keep both copies from (extra text inside the chapters)',
    role: 'works',
    startsAs: 'Off',
    why: 'Extra text inside the chapters doesn’t decide by itself until you set a share.',
    href: cleanup('duplicates'),
  },
  {
    key: 'cleanup.duplicates.spreadIgnore',
    label: 'Extra text inside the chapters ignored below',
    role: 'works',
    startsAs: 'Off',
    why: 'Every difference counts until you set a share.',
    href: cleanup('duplicates'),
  },
  {
    key: 'cleanup.audiobooks',
    label: 'Audiobooks (the audiobook cleanup)',
    role: 'works',
    why: 'Paces and limits measured on the NAS.',
    href: cleanup('audiobooks'),
  },
  {
    key: 'cleanup.audiobooks.absUrl',
    label: 'Audiobookshelf address',
    role: 'needed',
    startsAs: 'Empty',
    why: 'Only you know where Audiobookshelf runs.',
    href: cleanup('audiobooks'),
    features: ['audiobook-cleanup'],
  },
  {
    key: 'cleanup.audiobooks.readMbPerSecond',
    label: 'Audiobook reading pace',
    role: 'works',
    startsAs: 'No limit',
    why: 'The shared disk lock already keeps one reader of disk1 at a time.',
    href: cleanup('audio-pace'),
  },
  {
    key: 'cleanup.audiobooks.noStoreRecordFolders',
    label: 'Audiobook folders with no store record',
    role: 'optional',
    startsAs: 'Empty',
    why: 'Only you know which folders hold recordings no store sells; without it they are looked up and not found.',
    href: cleanup('audio-online'),
    features: ['audiobook-cleanup'],
  },
  {
    key: 'cleanup.audiobooks.arrivalsTimeZone',
    label: 'Audiobook new arrivals’ time zone (old setting)',
    role: 'internal',
    startsAs: 'The books’',
    why: 'Books and audiobooks share one daily schedule, under New arrivals.',
  },
  {
    key: 'cleanup.audiobooks.arrivalsAbsNudge',
    label: 'Tell Audiobookshelf about new arrivals',
    role: 'optional',
    startsAs: 'Off',
    why: 'Audiobookshelf finds new folders on its own scan; on the NAS its nudge didn’t move a renamed folder.',
    href: cleanup('audio-nudge'),
    features: ['audiobook-cleanup'],
  },
  {
    key: 'cleanup.fetch',
    label: 'Online sources (stage 4)',
    role: 'works',
    why: 'Each site’s pace, measured so no site refuses the app.',
    href: cleanup('fetch'),
  },
  {
    key: 'cleanup.fetch.bookmeterReaskDays',
    label: 'Ask 読書メーター again for books without a link after (days)',
    role: 'works',
    startsAs: '60',
    why: '読書メーター answers the same search differently over time: asked again, 36 of 80 sampled books whose search had listings but no match found their own (2026-12-22). 0 never asks again.',
    href: cleanup('fetch'),
  },
  {
    key: 'cleanup.fetch.bookmeterReaskHold',
    label: 'Hold the links the first look again finds',
    role: 'works',
    startsAs: 'On',
    why: 'The first look after the update asks for about 13,000 books at once; its links are checked before any is written. Links not proven the book’s wait for a review whether it is on or off.',
    href: cleanup('fetch'),
  },
  {
    key: 'cleanup.fetch.bookmeterReaskAnswersMinutes',
    label: 'Take in the asked-again searches’ answers every (minutes)',
    role: 'works',
    startsAs: '10',
    why: '読書メーター answers about once a second; taking them in all the time would keep stage 4 On from writing.',
    href: cleanup('fetch'),
  },
  {
    key: 'cleanup.fetch.sites.sudachi.intervalSeconds',
    label: 'Sudachi readings: pause between requests',
    role: 'works',
    startsAs: 'None',
    why: 'Sudachi runs inside the fetch container, not on a web site.',
    href: cleanup('fetch'),
  },
  {
    key: 'cleanup.ai',
    label: 'The cleanup’s AI choices',
    role: 'works',
    why: 'The setups measured for each stage.',
    href: cleanup('ai'),
  },
  {
    key: 'cleanup.ai.labeledOnly',
    label: 'Ask the models about labeled books only',
    role: 'works',
    startsAs: 'Off',
    why: 'On only for a measurement on the labeled books.',
    href: cleanup('ai'),
  },
  {
    key: 'cleanup.ai.upgradeIncludeDecided',
    label: 'Ask the stronger models about decided values too',
    role: 'works',
    startsAs: 'Off',
    why: 'Values already decided are not asked again (it costs money).',
    href: cleanup('ai'),
  },
  {
    key: 'cleanup.arrivals',
    label: 'New arrivals (books and audiobooks)',
    role: 'works',
    why: 'The daily run’s time and quiet hours, one schedule for both.',
    href: cleanup('arrivals'),
  },
  {
    key: 'cleanup.arrivals.pairs',
    label: 'Folders the daily import reads',
    role: 'optional',
    startsAs: 'None',
    why: 'Only you know which folders hold new books; nothing is imported until you pair one with a library.',
    href: cleanup('arrivals'),
    features: ['cleanup'],
  },
  {
    key: 'cleanup.arrivals.timeZone',
    label: 'New arrivals’ time zone (books and audiobooks)',
    role: 'works',
    startsAs: 'Empty (the server’s time zone)',
    why: 'The daily run follows the server’s clock until you name a zone.',
    href: cleanup('arrivals'),
  },
  {
    key: 'cleanup.arrivals.audienceLookup',
    label: 'Look up whom new light novels are for',
    role: 'optional',
    startsAs: 'Off',
    why: 'It asks BookLive and two paid AI models (about 0.2 cents a book), so you switch it on.',
    href: cleanup('audience-lookup'),
    features: ['audience'],
  },
  {
    key: 'cleanup.arrivals.openWorkingStage',
    label: 'Open the working stage by itself',
    role: 'works',
    startsAs: 'On',
    why: 'While a daily run works, the stage it is on is opened on the Books and Audiobooks pages, and the open stage follows the run. If you open or close a stage yourself during a run, the page leaves your choice alone until that run ends. Off: a stage opens only when you select it.',
    href: cleanup('open-working-stage'),
  },
  {
    key: 'cleanup.convert',
    label: 'Picture books converted on import',
    role: 'works',
    why: 'Limits measured on real manga; each folder pair has its own on/off switch.',
    href: cleanup('arrivals'),
  },
  {
    key: 'cleanup.epubFollow',
    label: 'Converted EPUBs follow Calibre',
    role: 'works',
    why: 'Waits until Calibre is quiet before an EPUB is written again.',
    href: cleanup('epub-follow'),
  },
  {
    key: 'cleanup.disk',
    label: 'Deleting on disk1',
    role: 'works',
    why: 'Paced deletes, after the NAS stall of 2026-12-01.',
    href: cleanup('disk'),
  },
  {
    key: 'cleanup.formats',
    label: 'Books without an EPUB',
    role: 'works',
    why: 'Limits measured on the library’s own files; set only by the server.',
  },
  {
    key: 'cleanup.move',
    label: 'Moving manga to the manga library',
    role: 'works',
    why: 'The tags and limits of the move; set only by the server.',
  },
  {
    key: 'cleanup.move.targetLibraryId',
    label: 'Library manga move to',
    role: 'optional',
    startsAs: 'None (manga stay where they are)',
    why: 'Only you know which of your libraries holds your manga.',
    href: cleanup('library'),
    features: ['cleanup'],
  },
  {
    key: 'cleanup.langMove',
    label: 'Moving books by their text’s language',
    role: 'works',
    why: 'Shares measured on the whole library; set only by the server.',
  },
  {
    key: 'cleanup.en4',
    label: 'English books’ online lookups',
    role: 'works',
    why: 'Rounds and slices measured on the English library; set only by the server.',
  },
  {
    key: 'cleanup.checks',
    label: 'Stage 4’s checks on records and credits',
    role: 'works',
    why: 'Shares measured on the library; set only by the server.',
  },
  {
    key: 'cleanup.backup',
    label: 'The backup made before the cleanup started',
    role: 'internal',
    why: 'Where the first backup is and when it was checked.',
  },
  {
    key: 'cleanup.backup.confirmedAt',
    label: 'When you confirmed the backup',
    role: 'internal',
    startsAs: 'Not yet',
    why: 'Kept from the first stage’s safety check.',
  },
];

// ------------------------------------------------------------------------------------------ AI

const AI_ADVANCED: [string, string, string][] = [
  ['batchStallMinutes', 'ai-stall', 'A batch that hasn’t moved for this long is asked again'],
  ['batchStallMinutesOpenai', 'ai-stall-openai', 'The same for OpenAI, whose batches take longer'],
  ['flexRetries', 'ai-flex-retries', 'Flex refusals before the normal price'],
  ['batchFailWaitMinutes', 'ai-fail-wait', 'Wait after a failed batch'],
  ['batchFailMaxWaitMinutes', 'ai-fail-max-wait', 'Longest wait after failed batches'],
  [
    'batchFailPauseAfter',
    'ai-fail-pause',
    'Failed batches in a row before a model’s batches pause',
  ],
  ['batchFailFallback', 'ai-fail-fallback', 'What a paused model does'],
  ['batchQueueTokensDefault', 'ai-queue-default', 'Most prompt tokens at a provider per model'],
  ['connectAttemptMs', 'ai-connect', 'Connection attempt limit'],
  ['batchTurnaroundMinutes', 'ai-turnaround', 'Expected batch turnaround'],
  ['directWorkers', 'ai-workers', 'Direct calls at once'],
  ['batchSize', 'ai-batch-size', 'Questions per batch'],
  ['batchPollSeconds', 'ai-poll', 'How often batches are looked at'],
  ['maxTokens', 'ai-max-tokens', 'Longest answer'],
  ['requestTimeoutSeconds', 'ai-timeout', 'Request time limit'],
  ['attempts', 'ai-attempts', 'Tries per question'],
  ['batchPriceFactor', 'ai-batch-price', 'Batch price share'],
  ['structuredOutputs', 'ai-structured', 'Answers in a fixed form'],
];

const AI: SettingEntry[] = [
  {
    key: 'ai.spendLimitUsd',
    label: 'Monthly spending limit',
    role: 'needed',
    startsAs: 'Not set',
    why: 'AI requests cost money, so nothing is asked of any model until you set a limit.',
    href: row('ai', 'ai-limit'),
    features: ['ai'],
  },
  {
    key: 'ai.models',
    label: 'Models you can use',
    role: 'works',
    why: 'The models the app’s features were measured with.',
    href: section('ai', 'ai-models'),
  },
  {
    key: 'ai.modes',
    label: 'Batch or one call each, per model',
    role: 'works',
    why: 'Batches cost half; a model a provider runs no batches for is asked one call at a time.',
    href: section('ai', 'ai-models'),
  },
  {
    key: 'ai.batchQueueTokens',
    label: 'Most prompt tokens at a provider, per model',
    role: 'works',
    startsAs: 'None (the default for every model)',
    why: 'One cap for every model until you set one for a model.',
    href: section('ai', 'ai-models'),
  },
  {
    key: 'ai.prices',
    label: 'Prices typed before the built-in list',
    role: 'internal',
    startsAs: 'None',
    why: 'Every current model’s price is built in; this keeps prices typed by hand before that.',
  },
  ...AI_ADVANCED.map(
    ([k, id, label]): SettingEntry => ({
      key: `ai.${k}`,
      label,
      role: 'works',
      why: 'Measured on the providers’ real batches and calls.',
      href: row('ai', id),
    }),
  ),
];

// -------------------------------------------------------------------- the reader's own features

const HARDCOVER: SettingEntry[] = [
  {
    key: 'hardcover.enabled',
    label: 'Hardcover shelf sync',
    role: 'optional',
    startsAs: 'Off',
    why: 'It needs your own Hardcover token; switch it on once you have pasted one.',
    href: row('library', 'hardcover-sync'),
    features: ['hardcover'],
  },
  {
    key: 'hardcover.libraries',
    label: 'Libraries Hardcover’s shelves may match',
    role: 'optional',
    startsAs: 'None chosen: every English library',
    why: 'Every English library is matched until you choose only some.',
    href: row('library', 'hardcover-sync'),
    features: ['hardcover'],
  },
  ...(
    [
      ['statuses', 'Apply reading statuses'],
      ['wish', 'Want to Read as a collection'],
      ['quickMinutes', 'Quick check every'],
      ['fullHours', 'Full check every'],
      ['askAbove', 'Ask before applying more changes than'],
    ] as const
  ).map(
    ([k, label]): SettingEntry => ({
      key: `hardcover.${k}`,
      label,
      role: 'works',
      why: 'Your choices when the sync was built.',
      href: row('library', 'hardcover-sync'),
    }),
  ),
  {
    key: 'hardcover.reviewedAt',
    label: 'When you first reviewed Hardcover’s changes',
    role: 'internal',
    startsAs: 'Not yet',
    why: 'The first changes always wait for Review.',
  },
  {
    key: 'hardcover.collectionId',
    label: 'The Want to Read collection',
    role: 'internal',
    startsAs: 'Not made yet',
    why: 'Made by the first check that finds a wanted book.',
  },
];

const NATIVELY: SettingEntry[] = (
  ['maxAgeDays', 'requestSeconds', 'maxBackoffMinutes'] as const
).map(
  (k): SettingEntry => ({
    key: `natively.${k}`,
    label: {
      maxAgeDays: 'Read a level again after',
      requestSeconds: 'Pause between Natively pages',
      maxBackoffMinutes: 'Longest wait after Natively refuses',
    }[k],
    role: 'works',
    why: 'A pace Natively keeps answering at.',
    href: row('library', 'natively-levels'),
  }),
);

const RATINGS: SettingEntry[] = [
  {
    key: 'ratings.refresh',
    label: 'Keep store ratings up to date',
    role: 'optional',
    startsAs: 'Off',
    why: 'It asks the stores through the fetch container; books still show the ratings read by the cleanup.',
    href: row('library', 'store-ratings'),
    features: ['ratings'],
  },
  {
    key: 'ratings.refreshEnglish',
    label: 'Keep English books’ ratings up to date',
    role: 'optional',
    startsAs: 'Off',
    why: 'It asks Goodreads and Amazon US; English books still show the ratings read by the cleanup.',
    href: row('library', 'store-ratings'),
    features: ['ratings'],
  },
  ...(
    [
      ['newDays', 'Read a new book’s ratings again after'],
      ['recentDays', 'Read a recent book’s ratings again after'],
      ['oldDays', 'Read an older book’s ratings again after'],
      ['openMaxAgeDays', 'Read ratings again when you open a book older than'],
      ['scoreRatings', 'Ratings that count fully in the score'],
      ['queuedPerSite', 'Requests waiting per store'],
      ['newBookWaitHours', 'A new book waits for the cleanup’s page'],
    ] as const
  ).map(
    ([k, label]): SettingEntry => ({
      key: `ratings.${k}`,
      label,
      role: 'works',
      why: 'Paces measured so the stores keep answering.',
      href: row('library', 'store-ratings'),
    }),
  ),
];

const REVIEWS: SettingEntry[] = [
  {
    key: 'reviews.readAheadEnglish',
    label: 'Read English books’ reviews ahead',
    role: 'optional',
    startsAs: 'Off',
    why: 'Goodreads is asked only for a book you open until you switch this on.',
    href: row('library', 'reviews-server'),
    features: ['reviews'],
  },
  ...(
    [
      ['bookmeterPages', '読書メーター pages read per round'],
      ['readAhead', 'Read reviews ahead'],
      ['refreshDays', 'Read reviews again after'],
      ['aheadQueued', 'Books read ahead at once'],
      ['readersSay', 'What readers say'],
      ['readersSayAhead', 'Write What readers say ahead'],
      ['readersSayMinReviews', 'Reviews What readers say needs'],
      ['readersSayMinBookmeter', '読書メーター reviews it needs'],
      ['readersSayMinLearners', 'Learners’ reviews it needs'],
      ['readersSayRewriteNew', 'New reviews before it is written again'],
      ['readersSayRewriteShare', 'Share of new reviews before it is written again'],
      ['readersSayAheadQueued', 'Books written ahead at once'],
      ['readersSayModel', 'Model that writes What readers say'],
    ] as const
  ).map(
    ([k, label]): SettingEntry => ({
      key: `reviews.${k}`,
      label,
      role: 'works',
      why: 'Your choices when reviews were built.',
      href: row('library', 'reviews-server'),
    }),
  ),
];

const BOOKMETER: SettingEntry[] = [
  {
    key: 'bookmeter.accounts',
    label: '読書メーター accounts',
    role: 'optional',
    startsAs: 'None',
    why: 'Only you know your 読書メーター user number; nothing is read until you add one.',
    href: row('library', 'bookmeter-sync'),
    features: ['bookmeter'],
  },
  ...(
    [
      ['enabled', '読書メーター sync'],
      ['quickMinutes', 'Quick check every'],
      ['fullHours', 'Full check every'],
      ['askAbove', 'Ask before applying more changes than'],
    ] as const
  ).map(
    ([k, label]): SettingEntry => ({
      key: `bookmeter.${k}`,
      label,
      role: 'works',
      why: 'Your choices when the sync was built; nothing is read without an account.',
      href: row('library', 'bookmeter-sync'),
    }),
  ),
];

const OCR: SettingEntry[] = [
  {
    key: 'ocr.windowFrom',
    label: 'Read pages only from',
    role: 'works',
    startsAs: 'Any time',
    why: 'The PC reads pages whenever it has nothing else to do until you set hours.',
    href: CLEANUP_PAGE,
  },
  {
    key: 'ocr.windowTo',
    label: 'Read pages only until',
    role: 'works',
    startsAs: 'Any time',
    why: 'The PC reads pages whenever it has nothing else to do until you set hours.',
    href: CLEANUP_PAGE,
  },
  ...(
    [
      ['resultMaxMb', 'Largest page text kept'],
      ['maxPages', 'Most pages in a book'],
      ['pictureBookMaxChars', 'A picture book has fewer characters than'],
      ['mangaSecondsEach', 'A manga takes about (seconds)'],
      ['mangaBesideSecondsEach', 'A manga beside a scan takes about (seconds)'],
      ['otherSecondsEach', 'A scan takes about (seconds)'],
      ['otherBesideSecondsEach', 'A scan beside a manga takes about (seconds)'],
      ['scansBesideManga', 'Read a scan beside each manga'],
    ] as const
  ).map(
    ([k, label]): SettingEntry => ({
      key: `ocr.${k}`,
      label,
      role: 'works',
      why: 'Measured on real manga and scans on the PC.',
      href: CLEANUP_PAGE,
    }),
  ),
];

const SUMMARIES: SettingEntry[] = (
  [
    ['route', 'Models that make a summary, in order'],
    ['translator', 'Model that translates'],
    ['fallbackAfterMinutes', 'Try the next models after'],
    ['parallelBooks', 'Books summarized at once'],
    ['costPer100kChars', 'Estimated cost per 100,000 characters'],
    ['recapDelayMinutes', 'Story so far waits after a change'],
  ] as const
).map(
  ([k, label]): SettingEntry => ({
    key: `summaries.${k}`,
    label,
    role: 'works',
    why: 'Your choice after the accuracy test (the mixed setup).',
    href: row('library', 'summary-models'),
  }),
);

const NOTIFICATIONS: SettingEntry[] = [
  {
    key: 'notifications.email',
    label: 'Gmail addresses',
    role: 'works',
    why: 'Email needs your address and the one to send to.',
    href: row('notifications', 'notify-email'),
  },
  {
    key: 'notifications.email.from',
    label: 'Gmail address that sends',
    role: 'optional',
    startsAs: 'Empty',
    why: 'Only you know your Gmail address; email stays off until it is set with an app password.',
    href: row('notifications', 'notify-email'),
    features: ['notifications'],
  },
  {
    key: 'notifications.email.to',
    label: 'Address to send to',
    role: 'optional',
    startsAs: 'Empty',
    why: 'Only you know where alerts should go.',
    href: row('notifications', 'notify-email'),
    features: ['notifications'],
  },
  {
    key: 'notifications.linkBase',
    label: 'Address links in messages open',
    role: 'works',
    why: 'The reader’s address on the home network; change it when the app moves.',
    href: row('notifications', 'notify-link-base'),
  },
  {
    key: 'notifications.digest',
    label: 'Daily digest',
    role: 'works',
    why: 'Once a day, in the morning.',
    href: row('notifications', 'notify-digest-time'),
  },
  {
    key: 'notifications.digest.timeZone',
    label: 'Time zone',
    role: 'works',
    startsAs: 'The server’s time zone',
    why: 'The server’s clock until you pick a zone.',
    href: row('notifications', 'notify-zone'),
  },
  {
    key: 'notifications.finishedJobs',
    label: 'Finished jobs',
    role: 'works',
    why: 'In the daily digest, so a long night of jobs is one message.',
    href: row('notifications', 'notify-finished'),
  },
  {
    key: 'notifications.waits',
    label: 'How long a problem waits before an alert',
    role: 'works',
    why: 'Long enough that a short hiccup sends nothing.',
    href: section('notifications', 'notify-waits'),
  },
  {
    key: 'notifications.sections',
    label: 'Kinds of messages',
    role: 'works',
    why: 'Problems and the digest are on; the stats messages start off.',
    href: section('notifications', 'notify-general'),
  },
  {
    key: 'notifications.sections.stats',
    label: 'Stats messages',
    role: 'optional',
    startsAs: 'Off',
    why: 'Your daily, weekly and monthly reading numbers; off until you want them.',
    href: section('notifications', 'notify-general'),
    features: ['notifications'],
  },
  {
    key: 'notifications.stats',
    label: 'Stats messages: no reading and comparisons',
    role: 'works',
    why: 'A day without reading sends nothing; each number shows its change.',
    href: section('notifications', 'notify-general'),
  },
  {
    key: 'notifications.events',
    label: 'Each alert’s channels',
    role: 'works',
    why: 'Every alert goes to every channel you set up.',
    href: section('notifications', 'notify-general'),
  },
  {
    key: 'notifications.events.series_arrival.discord',
    label: 'New volumes of series you’re reading (Discord)',
    role: 'optional',
    startsAs: 'Off',
    why: 'Switching it on is when it starts counting; nothing from before is told.',
    href: section('notifications', 'notify-general'),
    features: ['notifications'],
  },
  {
    key: 'notifications.events.series_arrival.email',
    label: 'New volumes of series you’re reading (email)',
    role: 'optional',
    startsAs: 'Off',
    why: 'Switching it on is when it starts counting; nothing from before is told.',
    href: section('notifications', 'notify-general'),
    features: ['notifications'],
  },
];

const DISCORD_STATUS: SettingEntry[] = [
  {
    key: 'discordStatus.enabled',
    label: 'Show what I’m reading on Discord',
    role: 'optional',
    startsAs: 'Off',
    why: 'Anyone who can see your Discord activity sees it; off until you want it.',
    href: row('notifications', 'discord-status-on'),
    features: ['discord-status'],
  },
  {
    key: 'discordStatus.applicationId',
    label: 'Discord application ID',
    role: 'needed',
    startsAs: 'Empty',
    why: 'Only you can make the application on Discord’s developer page. It isn’t a secret.',
    href: row('notifications', 'discord-status-id'),
    features: ['discord-status'],
  },
  {
    key: 'discordStatus.title',
    label: 'Show the title',
    role: 'works',
    why: 'A book whose cover your rules blur shows “Reading” in place of its title.',
    href: row('notifications', 'discord-status-title'),
  },
  {
    key: 'discordStatus.showCover',
    label: 'Show the book’s cover',
    role: 'optional',
    startsAs: 'Off',
    why: 'Anyone who can see your Discord activity sees the cover; off until you want it.',
    href: row('notifications', 'discord-status-cover'),
    features: ['discord-status'],
  },
  {
    key: 'discordStatus.showSpeed',
    label: 'Show the speed',
    role: 'works',
    why: 'Your characters an hour (words a minute, or pages) this session.',
    href: row('notifications', 'discord-status-speed'),
  },
  {
    key: 'discordStatus.speedAfterMinutes',
    label: 'Speed shows after (minutes)',
    role: 'works',
    why: 'In the first minutes the number jumps around.',
    href: row('notifications', 'discord-status-speed-after'),
  },
  {
    key: 'discordStatus.hideAfterPauseMinutes',
    label: 'Hide after a pause of (minutes)',
    role: 'works',
    why: 'A dictionary lookup pauses the timer too: a short pause keeps the status.',
    href: row('notifications', 'discord-status-pause'),
  },
  {
    key: 'discordStatus.updateSeconds',
    label: 'Update every (seconds)',
    role: 'works',
    why: 'Often enough for the speed, seldom enough for an e-reader’s battery.',
    href: row('notifications', 'discord-status-update'),
  },
  {
    key: 'discordStatus.expireSeconds',
    label: 'Forget a silent device after (seconds)',
    role: 'works',
    why: 'A closed book or a sleeping e-reader doesn’t show for long.',
    href: row('notifications', 'discord-status-expire'),
  },
  {
    key: 'discordStatus.ownerId',
    label: 'Whose reading shows',
    role: 'internal',
    why: 'The user who switched it on; the server fills it in.',
  },
];

/** Every server setting, by store. */
export const SERVER_SETTINGS: Record<StoreId, SettingEntry[]> = {
  cleanup: CLEANUP,
  ai: AI,
  hardcover: HARDCOVER,
  natively: NATIVELY,
  ratings: RATINGS,
  reviews: REVIEWS,
  bookmeter: BOOKMETER,
  ocr: OCR,
  summaries: SUMMARIES,
  notifications: NOTIFICATIONS,
  discordStatus: DISCORD_STATUS,
};

export const ALL_SETTINGS: SettingEntry[] = STORES.flatMap((s) => SERVER_SETTINGS[s]);

// --------------------------------------------------------------------------------- stored keys

export interface CredentialEntry {
  /** The key's stored name (each store's list of names, or `hardcoverToken`). */
  name: string;
  label: string;
  /** Where it is pasted. */
  href: string;
  /** The read-only Check: the route and what it asks. */
  check: string;
  /** The features that use it. */
  features: FeatureId[];
}

/** Keys you paste: each is kept encrypted and has a read-only Check that sends or changes nothing. */
export const CREDENTIALS: CredentialEntry[] = [
  {
    name: 'anthropicApiKey',
    label: 'Anthropic API key',
    href: row('ai', 'ai-key-anthropic'),
    check: 'POST /ai/models/check (lists the models the key can use)',
    features: ['ai'],
  },
  {
    name: 'openaiApiKey',
    label: 'OpenAI API key',
    href: row('ai', 'ai-key-openai'),
    check: 'POST /ai/models/check (lists the models the key can use)',
    features: ['ai'],
  },
  {
    name: 'discordWebhookUrl',
    label: 'Discord webhook',
    href: row('notifications', 'notify-discord'),
    check: 'POST /notifications/secrets/discordWebhookUrl/check (GET the webhook’s details)',
    features: ['notifications'],
  },
  {
    name: 'gmailAppPassword',
    label: 'Gmail app password',
    href: row('notifications', 'notify-email'),
    check: 'POST /notifications/secrets/gmailAppPassword/check (signs in, sends nothing)',
    features: ['notifications'],
  },
  {
    name: 'calibrePassword',
    label: 'Calibre content server password',
    href: cleanup('content-server'),
    check: 'POST /cleanup/secrets/calibrePassword/check (GET the library list)',
    features: ['cleanup'],
  },
  {
    name: 'absApiKey',
    label: 'Audiobookshelf API key',
    href: cleanup('audiobooks'),
    check: 'POST /cleanup/secrets/absApiKey/check (GET the users list)',
    features: ['audiobook-cleanup'],
  },
  {
    name: 'hardcoverToken',
    label: 'Hardcover token',
    href: row('library', 'hardcover-sync'),
    check: 'POST /hardcover/token/check (asks whose token it is)',
    features: ['hardcover'],
  },
];

/**
 * Keys the server makes for its helpers (`cli token …`): it keeps only their hashes, so it can't
 * check them itself; their Check is the helper's last contact, shown in Setup.
 */
export const ISSUED_TOKENS: { scope: string; label: string; command: string; seenBy: string }[] = [
  {
    scope: 'worker',
    label: 'PC worker token',
    command: 'docker exec ttsu-storage node dist/cli.js token worker "PC"',
    seenBy: 'The PC worker’s last contact (Settings › Audiobooks › PC)',
  },
  {
    scope: 'cleanup',
    label: 'Cleanup apply helper token',
    command: 'docker exec ttsu-storage node dist/cli.js token cleanup "apply helper"',
    seenBy: 'The apply helper’s last contact (Settings › Diagnostics)',
  },
  {
    scope: 'fetch',
    label: 'Fetch container token',
    command: 'docker exec ttsu-storage node dist/cli.js token fetch "fetch"',
    seenBy: 'The fetch container’s last contact (Settings › Diagnostics)',
  },
  {
    scope: 'link',
    label: 'Audiobook linking helper token',
    command: 'docker exec ttsu-storage node dist/cli.js token link "link"',
    seenBy: 'The linking helper’s last contact (the audiobook cleanup)',
  },
];
