/**
 * The cleanup's settings (edited on /cleanup, stored in cleanup.db). Every behavior
 * threshold is a setting (CLAUDE.md); defaults are here. Bad values are refused with a
 * message, never silently clamped.
 *
 * Settings are shared by every stage (decided with the user 2026-11-14): one pacing, one gate
 * with per-field exceptions, one cover group, one set of safety thresholds. A later stage adds
 * a field exception or a group about a thing (covers, sources), never a copy per stage.
 * Values stored in the earlier per-stage shape are carried over when read (`fromLegacy`).
 */
import type Database from 'better-sqlite3';
import {
  AUDIO_SCHEDULE_KEYS,
  fromAudioNames,
  joinSchedules,
  scheduleOf,
  toAudioNames,
} from './daily-schedule';
import { DEFAULT_DUPLICATE_SETTINGS, type DuplicateSettings } from './stage3-rules';
import {
  DEFAULT_TAG_LIST,
  TagListError,
  validTagList,
  type TagListSetting,
} from './stage5/tag-list';
import { useTagNames } from './stage5/tag-names';
import { useTakeOffTags } from './stage5/take-off';
import { measuring } from './measuring';

export interface PacingSettings {
  /** How fast an analysis reads book files (MB/s); 0 = no limit. */
  readMbPerSecond: number;
  /** Pause between two items in the sidecar (seconds). */
  itemDelaySeconds: number;
  /** Items per batch (copies for removals, books for metadata; at most 500). */
  batchSize: number;
  /** Items per batch as a share of the library's present books (%), far under the reader's
   * 20 % mass-missing guard. */
  maxBatchPercent: number;
  /** Books the sidecar looks up in Calibre with one call (before and after its writes). */
  lookupChunk: number;
  /**
   * Books whose files stage 2 checks at the same time (is the EPUB or cover.jpg changed since
   * it was read). Each check waits ~0.3 s on the NAS's share layer, so one at a time is
   * ~2.5 books/s and 16 at once ~25 (measured 2026-12-04). Files that changed are still read
   * one at a time at the reading speed.
   */
  checkFilesAtOnce: number;
  /**
   * New arrivals' reading of the library's picture books waits while the server's main thread
   * lags more than this (ms, its longest delay in the last 10 s; loop-lag.ts); 0 = never waits. Run 66
   * (2026-12-09): with the server already busy, its reads helped push the health checks past
   * their 5 s and the NAS restarted the server in a loop.
   */
  pauseAtLagMs: number;
}

/** The check on the labeled books, for every stage and field. */
export interface GateSettings {
  /** A field must be right on the labeled books at least this often (%). */
  defaultPercent: number;
  /** Stage 2's fields with their own bar (decided: titles 85 % for stage 2's file titles). */
  fieldPercent: Record<string, number>;
  /** Stage 4's fields with their own bar; a field not listed uses the shared bar (WP20d). */
  stage4Percent: Record<string, number>;
  /**
   * English books part D: an English library's stage-4 fields with their own bar (fields of
   * EN_STAGE4_GATE_FIELDS); a field not listed uses the shared bar.
   */
  stage4EnPercent: Record<string, number>;
  /** Titles from the file must also be this many points better than Calibre's current ones. */
  marginPoints: number;
  /** A group with fewer labeled books than this is shown but not checked. */
  minBooks: number;
  /** The labeled books (gold800.json); empty = <DB_DIR>/cleanup/reference-sample/gold800.json. */
  labeledBooksFile: string;
  /**
   * Stage 3: the measured duplicate pairs with their expected classes; empty =
   * <DB_DIR>/cleanup/reference-sample/stage3-pairs.json.
   */
  duplicatePairsFile: string;
  /**
   * Manga part D1: the labeled picture pairs; empty =
   * <DB_DIR>/cleanup/reference-sample/manga-picture-pairs.json.
   */
  picturePairsFile: string;
  /**
   * Audiobooks stage 3: the labeled pairs (labels.json); empty =
   * <DB_DIR>/cleanup/reference-sample/audio/labels.json.
   */
  audiobookPairsFile: string;
  /**
   * Audiobooks stage 8 (WP21g): the labeled audiobook-ebook pairs (ebook-pairs.json); empty =
   * <DB_DIR>/cleanup/reference-sample/audio/ebook-pairs.json.
   */
  audiobookEbookPairsFile: string;
  /**
   * WP22a: the English audiobook library's labels (books and copy pairs, labels.json's form);
   * empty = <DB_DIR>/cleanup/reference-sample/audio-en/labels.json.
   */
  audiobookEnLabelsFile: string;
  /**
   * English part H2: the English recordings labeled against english-library's ebooks (stage 8's
   * gate for the English library, ebook-pairs.json's form); empty =
   * <DB_DIR>/cleanup/reference-sample/audio-en/ebook-pairs.json.
   */
  audiobookEnEbookPairsFile: string;
  /**
   * Audiobooks stage 5 (WP21d): a field's automatic values (the rules', or both models agreeing)
   * must be right on the labeled books at least this often (%).
   */
  audiobookMetaPercent: number;
  /**
   * Stage 5 (WP20f): the genre test's blind labels (genre-labels.json); empty =
   * <DB_DIR>/cleanup/reference-sample/genre-labels.json.
   */
  genreLabelsFile: string;
  /**
   * Manga D2 (2026-11-28): the labeled manga sample (manga-labels.json: stage 4's fields, genres
   * and tags of manga and image-only books, keyed by japanese-library id before the move); empty =
   * <DB_DIR>/cleanup/reference-sample/manga-labels.json. Scored as their own group with the same
   * bars, with gold800's manga-format labels.
   */
  mangaLabelsFile: string;
  /** Stage 5's bars on those labels (%): right share and found share, genres and tags apart. */
  stage5: { genresRight: number; tagsRight: number; genresFound: number; tagsFound: number };
  /**
   * The manga group's bars (2026-12-06, the user: "correct tags, even if they're sparse, is better
   * than nothing"): a manga's terms come only from sources that state them, so they are judged on
   * how many are right; the found bars stay 0 until a better source can raise them.
   */
  stage5Manga: { genresRight: number; tagsRight: number; genresFound: number; tagsFound: number };
  /**
   * English books part F: the bars of an English library's stage 5 on the English genre labels
   * (english/genre-labels.json; scored on the held-out half). The user's 2026-12-07: right 95 %
   * for genres with subjects and for tags; found 85 % and 70 % (provisional).
   */
  stage5En: { genresRight: number; tagsRight: number; genresFound: number; tagsFound: number };
}

export interface CoverSettings {
  /** Covers up to this size (MB) are handed to Calibre unchanged (JPEG/PNG). */
  maxMb: number;
  /** Covers longer than this (px) on their longest side are scaled down (JPEG). */
  maxSide: number;
  /** Two covers within this difference-hash distance are the same picture. */
  sameDistance: number;
  /** A cover counts as larger when its longest side is at least this much bigger (%). */
  largerPercent: number;
  /**
   * A picture whose entropy (bits, sharp's) is below this is a blank page, never a cover
   * (measured 2026-12-03 on converted books: blank and credits pages 0.00-0.15, covers 1.65+).
   */
  blankEntropy: number;
}

/** The audiobook cleanup (WP21a). Audiobookshelf is only read. */
export interface AudiobookSettings {
  /** Audiobookshelf's address as the storage server reaches it, e.g. http://192.168.1.5:13378. */
  absUrl: string;
  /**
   * WP21e-2: where Audiobookshelf sees media/audiobooks (its container's path; the old library
   * was on `/audiobooks/japanese`). The switch and the covers compare its libraries' folders
   * against `<this>/japanese` etc. as whole paths (a podcasts library on /podcasts/japanese is
   * not one of them: found live 2026-11-20).
   */
  absMediaFolder: string;
  /** Stage 1: how fast files are hashed (MB/s); 0 = no limit (it holds the disk lock alone). */
  readMbPerSecond: number;
  /**
   * Stage 2: files checked at the same time. While a Calibre job uses the disk, stage 2 waits
   * (it doesn't check slowly: even listing the folders slowed Calibre stage 3 down 3-4x).
   */
  healthWorkers: number;
  /** Stage 2: seconds decoded at the start and at the end of every file. */
  decodeSeconds: number;
  /** Stage 2: time limit for one ffprobe or ffmpeg run (s). */
  toolTimeoutSeconds: number;
  /** A folder's files look like full copies when each is at least this long (minutes) ... */
  copyHintMinMinutes: number;
  /** ... and their lengths are within this share of the longest (%). */
  copyHintPercent: number;
  /**
   * Files of one folder that are each at least this long (minutes) are separate books; shorter
   * files are parts of one book (stage 2; measured: every multi-file folder is all one or all
   * the other at 2 h).
   */
  fullBookMinutes: number;
  /** Time limit for one request to Audiobookshelf (s). */
  absTimeoutSeconds: number;
  /** Stage 3 (WP21b): length of each compared window (s). */
  dupWindowSeconds: number;
  /** Stage 3: how far two copies may be shifted at their start and at their end (s). */
  dupShiftSeconds: number;
  /** Stage 3: the middle window searches at most this much of the other copy (minutes). */
  dupMiddleSearchMinutes: number;
  /** Stage 3: a window counts as the same recording at this score or above (0-1). */
  dupSameScore: number;
  /** Stage 3: same title and volume are compared when the lengths are within this (%). */
  dupCandidatePercent: number;
  /** Stage 3: same ASIN counts as the same recording when the lengths are within this (s). */
  dupAsinToleranceSeconds: number;
  /** Stage 3: lengths this close count as equal (s). */
  dupLengthEqualSeconds: number;
  /** Stage 3: a copy this much shorter than its twin is incomplete (rule 0; s). */
  dupIncompleteSeconds: number;
  /** Stage 3: bitrates within this share count as equal (rule 5; %). */
  dupBitrateMarginPercent: number;
  /** Stage 3: chapters within this length count as the same (rule 1; s). */
  dupChapterToleranceSeconds: number;
  /** Stage 3: windows fingerprinted at the same time (small reads; wait while Calibre reads). */
  dupFingerprintWorkers: number;
  /** Stage 3: full decodes at the same time (they hold the shared disk lock). */
  dupDecodeWorkers: number;
  /** Stage 3: seconds played from the start or the end of a copy on the review page. */
  dupClipSeconds: number;
  /**
   * Stage 3: extra audio at most this long at the very start or end of the longer copy can be
   * Audible's opening and closing (checked against other books before it counts).
   */
  dupBrandingMaxSeconds: number;
  /** Stage 3: the extra audio is the same opening/closing as other books' at this score. */
  dupBrandingScore: number;
  /**
   * Stage 3: a copy counts as damaged when a player reports more than this many bad frames
   * (a few at the very start or end can't be heard: user, 2026-11-18).
   */
  dupNoticeableErrors: number;
  /**
   * Stage 4 (WP21c): a store record's length agrees with the recording within this many
   * minutes (Audible gives whole minutes; the sample's confirmed matches were within 1-2).
   */
  onlineRuntimeMinutes: number;
  /** Stage 4: the titles agree at this share of the file title's character pairs (0-1). */
  onlineTitleScore: number;
  /**
   * Stage 4: one title inside the other (or the pair share) counts only when the shorter has at
   * least this many characters (cleaned)... (WP21c follow-up (2): "audio" agreed with
   * "Académie de trading : Leçons audio").
   */
  onlineTitleMinChars: number;
  /** ...and at least this share of the longer title's characters (0-1). */
  onlineTitleMinShare: number;
  /** Stage 4: Audible search hits whose full record is fetched (per search). */
  onlineSearchProducts: number;
  /** Stage 4: kikubon and audiobook.jp product pages read per search (title agreeing only). */
  onlineStorePages: number;
  /** Stage 4: seconds of a recording's opening compared with the stores' sample audio. */
  onlineOpeningSeconds: number;
  /**
   * Stage 4: folders under the torrents whose recordings have no store record by nature (the
   * radio bonus clips; user, 2026-11-18): looked up nowhere. AI books never are either.
   */
  noStoreRecordFolders: string[];
  /**
   * Stage 5 (WP21d): 複数ナレーター when the chosen record lists at least this many narrators
   * (measured on the labeled books: every book with 2 or more is labeled multi-narrator).
   */
  multiNarratorMin: number;
  /** Stage 6 (WP21e-1): links, folders and metadata files the linking sidecar makes per batch. */
  buildBatchOps: number;
  /** Stage 6: source files the sidecar checks per preflight batch (read only). */
  buildPreflightOps: number;
  /** Stage 6: seconds the sidecar has for a batch before it is handed out again. */
  buildLeaseSeconds: number;
  /** Stage 6's check: linked files read again and compared with stage 1's SHA-256. */
  buildRehashSample: number;
  /** The switch (WP21e-2): seconds the sidecar has for a batch before it is handed out again. */
  switchLeaseSeconds: number;
  /** Deleting japanese-old (WP21e-2): entries the sidecar removes per batch. */
  deleteBatchOps: number;
  /** Covers (WP21e-2): milliseconds between two covers set through Audiobookshelf's API. */
  coverPaceMs: number;
  /**
   * Stage 7 (WP21f-1): the daily run's time of day. This and the next three are the books'
   * `arrivals` schedule under their old names (daily-schedule.ts), never stored here.
   */
  arrivalsTime: string;
  /** Stage 7: no run starts from this time (HH:MM) ... */
  arrivalsQuietStart: string;
  /** ... until this time (HH:MM; may be after midnight). */
  arrivalsQuietEnd: string;
  /**
   * Stage 7: the time zone of the three times above (IANA name, e.g. America/Los_Angeles); empty:
   * the server's (its TZ, UTC when the container has none). The backup runs at 00:00 NAS time.
   */
  arrivalsTimeZone: string;
  /** Stage 7: a file counts once its size and mtime have been unchanged this long (minutes). */
  arrivalsSettleMinutes: number;
  /** Stage 7: how long to wait for Audiobookshelf to show a new book (minutes). */
  arrivalsAbsWaitMinutes: number;
  /**
   * Library changes (item 6): a book's metadata.json counts as Audiobookshelf's version of our
   * write when its last change came within this many seconds after Audiobookshelf's own scan of
   * the book (its import, or a library scan the cleanup asked for). Measured: 0.1 s on a scratch
   * ABS 2.37.1, 32 s on the live library's scan of 4,787 books.
   */
  librarySeenSlackSeconds: number;
  /**
   * Stage 7: when Audiobookshelf hasn't shown a new book after the wait, tell it the new folder
   * (its watcher API, one folder; no setting is changed). Off until stop 3 shows it is needed
   * (user, 2026-11-20).
   */
  arrivalsAbsNudge: boolean;
  /** Stage 7: seconds the sidecar has to unpack one archive entry before it is handed out again. */
  extractLeaseSeconds: number;
  /**
   * Stage 7 (WP21f-2): changes to books already in the library (metadata.json, folders, link
   * names, reader-written files' originals). Its own mode, so a stage 7 that is On adds new books
   * while these stay a Preview until approved (user, 2026-11-21): off | analyse (Preview) | on.
   */
  libraryChanges: 'off' | 'analyse' | 'on';
  /**
   * WP22b: the English library's changes to its books, the same three modes; Preview until the
   * user says On (the Japanese library's mode stays its own).
   */
  libraryChangesEn: 'off' | 'analyse' | 'on';
  /**
   * Stage 8 (WP21g): an audiobook's title and its Calibre book's agree at this pair share (or
   * one inside the other), as stage 4's title check (`titlesAgree`).
   */
  ebookTitleScore: number;
  /** Stage 8: one title inside the other counts only from this many characters (cleaned)... */
  ebookTitleMinChars: number;
  /** ...and this share of the longer title's characters (0-1). */
  ebookTitleMinShare: number;
  /**
   * English part H2: stage 8 for the English library takes one title inside another (whole
   * words) only with at least this many content words (small words like "the" left out).
   */
  ebookEnMinWords: number;
}

/** One source folder whose EPUBs the import adds to a Calibre library (WP20g, plan section 11). */
export interface ArrivalPair {
  /** Stable id (the pair's lists and first-run state keep it; a changed folder is a new pair). */
  id: string;
  /** The folder under the sources mount (CLEANUP_BOOK_SOURCES_DIR), "/"-separated, e.g. books/japanese. */
  source: string;
  /** The reader library (id) the books are added to. */
  libraryId: string;
  /**
   * Manga part C: picture folders, picture archives, mokuro volumes and Kindle files of this
   * folder are converted to EPUB on import (off unless switched on for the folder).
   */
  convert?: boolean;
}

/**
 * The Calibre library's new arrivals (WP20g): books added by hand in Calibre and the daily import
 * from the torrents folders. Both go through stages 1-5 with the cleanup's own rules.
 */
export interface BookArrivalSettings {
  pairs: ArrivalPair[];
  /**
   * The daily run of the books and of the audiobooks (the server's time zone unless one is set),
   * never inside the no-run window (CA Appdata Backup stops ttsu-storage at 00:00 NAS time).
   */
  time: string;
  quietStart: string;
  quietEnd: string;
  timeZone: string;
  /** A file counts once its size and modified time have not changed for this long. */
  settleMinutes: number;
  /** A book added by hand in Calibre waits until unchanged this long, then a run starts. */
  handCheckMinutes: number;
  /** How long a run waits for the catalogs' genres of its new manga (a later run finishes them). */
  catalogWaitMinutes: number;
  /**
   * Whom a new light novel is for, when the Audience rules have no clue (audience-lookup/):
   * BookLive and two models, filled only when all three agree. preview: asked, nothing filled.
   */
  audienceLookup: 'off' | 'preview' | 'on';
  /** Days until a book BookLive didn't have is asked for once more. */
  audienceAgainDays: number;
  /** Files added to Calibre per add batch (one calibredb add each). */
  addBatchSize: number;
  /** Seconds the sidecar may hold an add batch (extended by every report). */
  addLeaseSeconds: number;
  /**
   * "Open the working stage by itself" (the cleanup pages' redesign, 2026-12-27): while a daily run
   * works, the Books and Audiobooks pages open the stage it is on. Only the page reads it; no
   * run, stage or write does.
   */
  openWorkingStage: boolean;
}

/**
 * The cleanup's own AI choices (WP21d, WP21f-1). The provider settings, the keys and the
 * monthly spending limit are shared by every AI feature (src/ai/, Settings > AI); which model
 * does what is `models`.
 */
export interface CleanupAiSettings {
  /**
   * Ask the models only about the labeled books (the gate's check before a library run); the
   * other items are decided by the rules alone, with every open field flagged.
   */
  labeledOnly: boolean;
  /**
   * WP21f-1: the setup the daily new arrivals are decided with (default J: E, then the stronger
   * pair re-checks what E decided or guessed; user, 2026-11-17).
   */
  arrivalsDesign: 'E' | 'F' | 'J';
  /**
   * WP21f-1: a library-wide F or J upgrade also re-checks values already decided by that design
   * or a stronger one (the new arrivals decided with J). Off: they are skipped.
   */
  upgradeIncludeDecided: boolean;
  /**
   * WP20g: the setup the Calibre library's new arrivals are decided with (default J: E, then
   * Sonnet + Sol decide every field E left open or flagged; plan section 6 and 10).
   */
  booksArrivalsDesign: 'E' | 'F' | 'J';
}

/** The shortest interval a site can be set to (seconds; Sudachi runs locally and has none). */
export const MIN_INTERVAL_SECONDS = 0.25;
/** The most requests one site may have in flight at once. */
export const MAX_IN_FLIGHT = 4;

/** One site's queue in the fetch container (WP20d). */
export interface FetchSiteSettings {
  enabled: boolean;
  /** Seconds from the start of one request to the start of the next on this queue. */
  intervalSeconds: number;
  /**
   * Requests of this site in flight at once (1-4, for every site: the user's choice, 2026-11-19).
   * A site answering in about a second can't go faster than one request a second with one in
   * flight, whatever its interval (found 2026-11-19: Bookmeter at 1 s ran at 1.3 s). The pace
   * between starts holds either way (Amazon's shared slot included).
   */
  inFlight: number;
}

/**
 * Stage 4's online lookups (WP20d, plan section 6). The fetch container runs through gluetun; the
 * server hands out one request per site when its pace allows. Every threshold is a setting.
 */
export interface FetchSettings {
  sites: Record<string, FetchSiteSettings>;
  /**
   * Amazon's product pages and Kindle searches: one shared slot ('shared', the reference run's
   * rate), each its own pace ('separate'), or 'trial': the labeled books' first half shared, the
   * second half separate, to measure which is faster without more challenge pages.
   */
  amazonPace: 'shared' | 'separate' | 'trial';
  /** A challenge page backs off Amazon this long first (s), doubling up to the longest (s). */
  challengeBackoffSeconds: number;
  challengeBackoffMaxSeconds: number;
  /** This many challenge pages in a row pause the site until resumed on the page. */
  challengePauseAfter: number;
  /** Slow Amazon down (interval x 1.5) while challenges in the last N requests exceed this share (%). */
  slowDownPercent: number;
  slowDownWindow: number;
  /** A failed request (network, busy) is asked again after this long (s), doubling. */
  retrySeconds: number;
  /** A request is given up after this many attempts (it can be asked again later). */
  maxAttempts: number;
  /** A claimed request goes back to the queue when the fetcher hasn't answered in this time (s). */
  leaseSeconds: number;
  /** The fetcher's time limit for one request (s). */
  requestTimeoutSeconds: number;
  /** Largest answer kept (MB). */
  maxPageMb: number;
  /** Names per NDL query (NDL allows 1,000 result rows per query). */
  ndlNamesPerQuery: number;
  /** NDL's daily outage (from about 4:00 JST): no queries from this time (JST, HH:MM) ... */
  ndlOutageStartJst: string;
  /** ... for this long (minutes). */
  ndlOutageMinutes: number;
  /** Natively's sitemap is read again after this many days (new books). */
  nativelyRereadDays: number;
  /** A file cover whose longer side is under this (px) counts as small (store image looked up). */
  smallCoverPx: number;
  /**
   * Bookmeter listings, second look: the most pages of an author's listings read (20 a page,
   * most registered first) when looking for a listing with more readers (bookmeter-listings.md 8).
   */
  bookmeterAuthorPages: number;
  /**
   * A book with no Bookmeter link whose stored title search found no match asks Bookmeter again
   * once its answer is this old (days; 0 = never, also no one-time look; bookmeter-reask.ts).
   */
  bookmeterReaskDays: number;
  /** The first look's matches (answers stored before the deploy) wait until this is switched off. */
  bookmeterReaskHold: boolean;
  /** The answers to those asks are taken in at most this often (minutes; 0 = as they come). */
  bookmeterReaskAnswersMinutes: number;
  /** The fetcher counts as offline after this long without a heartbeat (s). */
  offlineSeconds: number;
}

/** When a site's word on a tag counts, and how its lists are read (stage5/site-tags/). */
export interface SiteTagSettings {
  /** AniList's own rank of a tag on a work, in percent. */
  anilistMinRank: number;
  /** Readers' votes for the category on MangaUpdates, less those against. */
  mangaUpdatesMinVotes: number;
  /** A list is read again after this many days (0 = never). */
  relistDays: number;
  /** The most pages of one list read (Kakuyomu's are the most popular first). */
  maxPages: number;
}

/** The Calibre cleanup's sites (WP20d): its stage-4 card and its lookups use only these. */
export const CALIBRE_FETCH_SITES = [
  'amazon-dp',
  'amazon-search',
  'amazon-img',
  'ranobedb',
  'bookwalker',
  'bookmeter',
  'natively',
  'ndl',
  'sudachi',
  // Store ids on several books (shared-store-ids.md, 2026-11-28): an ISBN's record (NDL Search)
  // and a google id's volume (Google Books' book page). Fetcher 1.5.0 and later only.
  'ndlsearch',
  'googlebooks',
  // Manga part C (stop 0, answer 3): an English or romaji series folder's Japanese title, from
  // AniList's GraphQL API (one POST per series). Fetcher 1.7.0 and later only.
  'anilist',
  // Ids of another volume (wrong-volume/, 2026-11-30): openBD's record of each ISBN, up to 1,000
  // ISBNs per POST. Fetcher 1.8.0 and later only.
  'openbd',
  // Manga genres from the catalogs (stage5/catalogs/, 2026-12-05): MyAnimeList's manga pages and
  // search, and Japanese Wikipedia's API. Fetcher 1.9.0 and later only.
  'myanimelist',
  'jawiki',
  // Whom a new light novel is for (audience-lookup/, 2026-12-28): BookLive's search. Fetcher
  // 1.11.1 and later only.
  'booklive',
  // The user's tags on the free sites (stage5/site-tags/, 2026-12-29): Kakuyomu's tag pages and
  // MangaUpdates' API. Fetcher 1.12.0 and later only.
  'kakuyomu',
  'mangaupdates',
] as const;
/** The Japanese audiobook library's sites (WP21c): Audible JP, kikubon, audiobook.jp, samples. */
export const JAPANESE_AUDIO_FETCH_SITES = [
  'audible',
  'audible-sample',
  'kikubon',
  'audiobookjp',
  'audiobookjp-sample',
] as const;
/**
 * The English audiobook library's sites (WP22a): Audible US and UK and their sample audio.
 * Fetcher 1.7.0 and later only (older fetchers refuse the hosts).
 */
export const ENGLISH_AUDIO_FETCH_SITES = [
  'audible-us',
  'audible-uk',
  'audible-us-sample',
  'audible-uk-sample',
] as const;
/** The audiobook cleanup's sites, both libraries. */
export const AUDIO_FETCH_SITES = [
  ...JAPANESE_AUDIO_FETCH_SITES,
  ...ENGLISH_AUDIO_FETCH_SITES,
] as const;
/**
 * English books part D (english-library-plan.md section 4, part B's report section 9): the
 * English library's stage-4 sources. Amazon US (its Kindle search and its Kindle pages, one
 * shared 8 s slot and its own back-off, never amazon.co.jp's), Goodreads' book pages (by ISBN or
 * an id another source gave; never its search), Open Library, Google Books' book pages (keyless)
 * and J-Novel Club's API (light novels only; RanobeDB is the Japanese site's own). Fetcher 1.10.0
 * and later only, and only the main fetcher (Q20).
 */
export const ENGLISH_BOOK_FETCH_SITES = [
  'amazon-us-search',
  'amazon-us-dp',
  'goodreads',
  'openlibrary',
  'googlebooks-en',
  'jnovel',
] as const;
export const FETCH_SITES = [
  ...CALIBRE_FETCH_SITES,
  ...AUDIO_FETCH_SITES,
  ...ENGLISH_BOOK_FETCH_SITES,
] as const;
export type EnglishBookFetchSite = (typeof ENGLISH_BOOK_FETCH_SITES)[number];
export type FetchSite = (typeof FETCH_SITES)[number];
export type CalibreFetchSite = (typeof CALIBRE_FETCH_SITES)[number];
export type AudioFetchSite = (typeof AUDIO_FETCH_SITES)[number];

export interface BackupRecord {
  path: string;
  /** When the backup was verified (free text date, e.g. 2026-11-12). */
  verifiedOn: string;
  /** Set when the user ticked "the full library backup is done". */
  confirmedAt: number | null;
}

export interface CleanupSettings {
  /** The content server, e.g. http://192.168.1.5:8083 (the sidecar adds #<library id>). */
  contentServerUrl: string;
  calibreLibraryId: string;
  calibreUsername: string;
  /** The reader library (id) the cleanup works on; null = not chosen. */
  targetLibraryId: string | null;
  /**
   * English books part A (english-library-plan.md 1.1): the reader libraries the cleanup works
   * on, in order; the first is the default for ?library= (the primary library). null = derived
   * as before part A (targetLibraryId, then the move's target). cleanup.db 62 wrote the derived
   * list once, so a live server always has it.
   */
  libraries: string[] | null;
  /** Model per task (stored only in WP20a; used from WP20e). */
  models: Record<string, string>;
  pacing: PacingSettings;
  /** The user's own Calibre tags (a trailing * matches any ending). */
  customTags: string[];
  /** Marks other tools left in Calibre that stage 5 takes off (exact names, any case). */
  takeOffTags: string[];
  /** "Tags you can pick" (Settings › Library › Editing): the vocabulary's changes. */
  tagList: TagListSetting;
  /**
   * "When I add a tag, check the books I already have" (stage5/tag-looks.ts; the user, 2026-12-29:
   * by hand, with a warning before automatic, which asks the AI and pays without asking).
   */
  tagLooks: 'hand' | 'auto';
  /** The user's tags on the free sites (stage5/site-tags/). */
  siteTags: SiteTagSettings;
  gate: GateSettings;
  /** A field pauses when its share of review results is this many points above the labeled books'. */
  reviewAlarmPercent: number;
  /**
   * A stage pauses (instead of skipping items one by one) when more than this share of the
   * next batch changed in Calibre since the analysis (%).
   */
  libraryChangedPausePercent: number;
  /**
   * A batch pauses its stage only when more than this share of its items failed (%); fewer
   * failed items are listed in the batch and the run goes on. 0 = any failure pauses.
   */
  failedPausePercent: number;
  covers: CoverSettings;
  /** Stage 3: content duplicates (thresholds of plan section 5). */
  duplicates: DuplicateSettings;
  /** The audiobook cleanup (WP21a). */
  audiobooks: AudiobookSettings;
  /** Stage 4's online lookups (WP20d). */
  fetch: FetchSettings;
  /** The cleanup's own AI choices (WP21d; the shared provider settings are in src/ai/). */
  ai: CleanupAiSettings;
  /** The Calibre library's new arrivals and the import (WP20g). */
  arrivals: BookArrivalSettings;
  /** Manga part A: moving books to another Calibre library (manga-library.md). */
  move: MoveSettings;
  /** Moving books to the cleanup library of their text's language (move-by-language.md). */
  langMove: LangMoveSettings;
  /** Books without an EPUB (non-epub-books.md): their conversion and the copies folded in. */
  formats: FormatSettings;
  /** Manga part C: picture books converted on import (manga-library.md "C"). */
  convert: ConvertSettings;
  /** Bulk deletes on the NAS's disk1, paced (disk1-paced-deletes.md, after the 2026-12-01 stall). */
  disk: DiskSettings;
  /** Converted EPUBs follow Calibre (converted-epub-metadata.md, epub-follow/follow.ts). */
  epubFollow: EpubFollowSettings;
  /** English books part D: an English library's stage-4 lookups (stage4/en/analysis.ts). */
  en4: En4Settings;
  /** Cleanup leftovers (2026-12-08): stage 4's checks on records and credits (record-judge.ts). */
  checks: ChecksSettings;
  backup: BackupRecord;
}

/** Cleanup leftovers: stage 4's checks on a book's records and its credits. */
export interface ChecksSettings {
  /**
   * A text book's BOOK☆WALKER page is set aside as another book only when its title and the
   * book's share no run of this many letters or digits (and neither title holds the other).
   */
  textPageMinShared: number;
  /**
   * A manga gets back a co-author its own store record credits when at least this share of the
   * other books of its Calibre series carry that person.
   */
  seriesCreditShare: number;
  /** ...and at least this many of them. */
  seriesCreditMinBooks: number;
}

/** Converted EPUBs follow Calibre: Calibre's values written into the EPUB again after a change. */
/** English books part D: the English stage-4 lookups. */
export interface En4Settings {
  /** Rounds of follow-up requests a book may ask after its first (part B asked up to 3). */
  rounds: number;
  /** Books looked at in one step of the pass (a turn of the event loop between steps). */
  sliceBooks: number;
  /** The queue priority of its requests (the Japanese stage 4 asks at 0). */
  priority: number;
  /**
   * English books part E: the store ids of the spot check before On (Amazon US, Goodreads and
   * ISBN ids added to unlabeled books, drawn across the three); On needs every one marked and none
   * wrong.
   */
  spotSize: number;
}

/** The fields an English library's stage 4 decides (stage4/en/rules.ts EN_STAGE4_FIELDS). */
export const EN_STAGE4_GATE_FIELDS = [
  'title',
  'authors',
  'series',
  'isbn',
  'publisher',
  'asin',
  'goodreads',
] as const;

export interface EpubFollowSettings {
  /**
   * A book whose title, authors, series, language or cover changed in Calibre is written into its
   * EPUB once this many minutes passed without another change (several writes, one embed).
   */
  quietMinutes: number;
  /** A book handed to the apply sidecar and not answered for this long is handed out again. */
  leaseMinutes: number;
}

/**
 * Every bulk delete on disk1 (the audiobook switch's old library, Calibre's trash) goes in
 * batches and waits for the pool to commit (disk1-paced-deletes.md; the NAS stall of
 * 2026-12-01: 73 GB deleted in one go made one sync take 49 minutes and hung every share).
 */
export interface DiskSettings {
  /** The ZFS pool the deleted folders are on (its /proc/spl/kstat/zfs/<pool>/txgs). */
  pool: string;
  /** A delete batch frees at most this many GB (a slow sync halves the next one). */
  deleteBatchGb: number;
  /** A sync longer than this (s) makes the deletes wait until the pool is quick again. */
  slowSyncSeconds: number;
  /** After a batch, this many groups born after it must have committed before the next one. */
  commitGroups: number;
  /** Calibre's trash: a removed book is deleted for good after this many days (Calibre's own: 14). */
  trashKeepDays: number;
  /** Calibre's trash is listed again after this many hours (new removals). */
  trashListHours: number;
  /**
   * The cleanup's quarantine (quarantine-trim.md): a batch's folder is deleted this many days
   * after the batch finished (its Undo then works only while Calibre's trash has the book).
   */
  quarantineKeepDays: number;
}

/**
 * Manga part C (decided 2026-11-23, stop 0 2026-11-29): picture folders, picture archives,
 * mokuro volumes and Kindle files in a source folder whose pair converts them become EPUBs
 * before they are compared and added. The conversion itself uses the books-without-an-EPUB
 * pass's limits and checks (formats: timeout, lease, attempts, text kept, a book's least text).
 */
export interface ConvertSettings {
  /** A folder with fewer pictures than this is not a book (listed: chapters, a lone cover). */
  minPages: number;
  /** Converted EPUBs waiting in the server's cache, at most (GB): conversions wait beyond it. */
  cacheMaxGB: number;
  /**
   * A store record's cover is the book's own when its pHash is within this many bits (of 64) of
   * the book's first page (identification; measured at stop 1).
   */
  coverMaxBits: number;
  /**
   * A volume's extra page (a 単ページ / 見開き / (+color) / 特典 subfolder's) is already one of
   * its pages, or half of a joined spread, within this many bits of 64 (D1's page measure).
   */
  extraSameBits: number;
  /**
   * A colour extra page within this many bits of a black-and-white volume page is that page in
   * colour and takes its place (14; measured at stop 1: colour versions 6-14, other pages 18+).
   */
  colourSwapBits: number;
  /** An extra page is in colour from this chroma (D1's measure; colour pages measured 29-92). */
  colourChroma: number;
  /** A volume page is black and white below this chroma (scans on tinted paper measured 3-6). */
  bwChroma: number;
  /**
   * Manga part E 12b: a picture book the import can't identify has its first and last pages read
   * on the PC; an ISBN printed there whose record is its own title and volume identifies it.
   */
  pagesIsbn: boolean;
  /** How many pages from the front and from the back are read (measured: 3 and 6). */
  pagesFront: number;
  pagesBack: number;
}

/** Manga part A (manga-library.md, decided with the user 2026-11-23/24). */
export interface MoveSettings {
  /** The reader library (its id) manga move to; null = not chosen, and nothing moves. */
  targetLibraryId: string | null;
  /** A book with any of these Calibre tags moves (case-insensitive). */
  tags: string[];
  /**
   * A book whose counted characters reach this shows real text: it is held for review instead
   * of moved (the user: 5,000, stage 4's own line between a text book and manga/image-only).
   */
  realTextChars: number;
  /**
   * New arrivals: the longest the run's move step waits (minutes) for the reader to count the
   * run's tagged books before it decides; a book still uncounted then is held (no count). The
   * reader counts new books in the background after the index, about 7,000-8,000 an hour on the
   * NAS (measured 2026-11-25), so a big run's books may not all be counted when the run gets here.
   */
  arrivalsCountWaitMinutes: number;
  /**
   * Books per move batch (2026-11-25: the move's own, bigger than the cleanup's 500, since
   * between batches the move waits for the reader to index both libraries again). Still capped
   * by pacing.maxBatchPercent of the library.
   */
  batchSize: number;
  /** A move batch stops after this many books failed in a row (sidecar 1.6.1; 0 = never). */
  stopAfterFailures: number;
  /**
   * New arrivals into a library that isn't the manga library (2026-12-08, run 58: 805 manga of
   * japanese-library kept no format tag, so the move never took them): stage 5 adds マンガ to a
   * book there only when stage 4 decided manga, its source file sat under one of these folders
   * (one path segment, case-insensitive) and the reader counted fewer than
   * arrivalMangaMaxChars characters in it (stage5/arrival-manga.ts).
   */
  arrivalMangaFolders: string[];
  /** See arrivalMangaFolders: fewer counted characters than this (a picture book). */
  arrivalMangaMaxChars: number;
}

/**
 * Move books by language (move-by-language.md, the user's answers 2026-12-08): the letters of a
 * book's own text (as the reader imports it) decide its language; the shares are of every
 * letter of Japanese, Latin and Hangul script.
 */
export interface LangMoveSettings {
  /** Fewer letters than this: too little text to decide (review when the rest says move). */
  minLetters: number;
  /**
   * Fewer Latin words than this: too little English to decide (review when the rest says move).
   * Letters in tokens with digits ("Page-1073", a picture book's page labels) count as letters
   * but make no word (stop 1, 2026-12-08: 筆順カード had 8,615 letters and 3 words).
   */
  minWords: number;
  /** A Latin-script book with at most this share of Japanese letters moves. */
  moveBelowJa: number;
  /** Up to this share of Japanese letters: review (bilingual), above: the book stays. */
  reviewBelowJa: number;
  /** For a book whose Calibre Languages is the target's: review up to this share. */
  reviewMarkedBelowJa: number;
  /**
   * The share of its Latin words that are among English's most common words from which a
   * Latin text is English (below: another Latin-script language, listed only).
   */
  englishWordShare: number;
  /** Every automatic move goes in the spot check while there are at most this many; else 30. */
  spotAll: number;
  /** Books read at once for their language (the reader processes). */
  readAtOnce: number;
}

/** Books without an EPUB (non-epub-books.md, decided with the user 2026-11-26). */
export interface FormatSettings {
  /**
   * A converted text book keeps its text when calibre's text of the EPUB has at least this share
   * of calibre's text of the source (both counted by the reader's rule). Stop 1: a converted AZW3
   * came within 0.1 % of the library's own EPUB of the same book.
   */
  textKeptMin: number;
  /** A source with fewer counted characters than this is a picture book (its pages are checked). */
  pictureMaxChars: number;
  /**
   * A converted book with fewer characters than this (the reader's count) and no pictures on its
   * pages beyond a cover is no book: listed and left (the spot check, 2026-11-27: an 86-character
   * note and a download advert in TXT files).
   */
  minBookChars: number;
  /**
   * A mokuro archive is converted only when it holds at least this share of the pictures its page
   * lists (the spot check: archives with 3 or 8 of a volume's pictures); else listed and left.
   */
  mokuroPagesMin: number;
  /** One conversion may take this long (s) before the sidecar stops it. */
  convertTimeoutSeconds: number;
  /** A conversion job not heard of for this long (minutes) is handed out again. */
  jobLeaseMinutes: number;
  /** A job that failed this many times is listed as failed (a timeout or an error each time). */
  maxAttempts: number;
  /** EPUB books with the same title compared with a copy, at most. */
  maxTwins: number;
  /**
   * A copy is the same text as its EPUB twin (folded) at this share both ways or more (stop 1's
   * line, 95 %; below it, but still sharing text: review).
   */
  sameMin: number;
  /**
   * A copy folds only when its text that the twin lacks is at most this share of it (stage 3's
   * review principle: the book kept has everything the copy has; its file stays in the twin's
   * record either way).
   */
  copyExtraMax: number;
  /** Books per write batch. */
  batchSize: number;
}

export const MODEL_TASKS = [
  'stage4.primary',
  'stage4.secondary',
  'stage4.upgradePrimary',
  'stage4.upgradeSecondary',
  'stage5.primary',
  'stage5.secondary',
  // WP20g: new books' genres and tags (chosen by the user after stop 1: Sonnet AND Sol).
  'stage5.upgradePrimary',
  'stage5.upgradeSecondary',
  // The audiobook cleanup's stage 5 (WP21d).
  'audio5.primary',
  'audio5.secondary',
  'audio5.upgradePrimary',
  'audio5.upgradeSecondary',
  // WP22a: the English audiobook library's stage 5 (setup E; J for its new arrivals later).
  'audio5en.primary',
  'audio5en.secondary',
  'audio5en.upgradePrimary',
  'audio5en.upgradeSecondary',
  // English books part E: an English Calibre library's stage-4 AI check (setup E).
  'stage4en.primary',
  'stage4en.secondary',
  'stage4en.upgradePrimary',
  'stage4en.upgradeSecondary',
  // English books part F: an English Calibre library's genres and tags (stage 5).
  'stage5en.primary',
  'stage5en.secondary',
  'stage5en.upgradePrimary',
  'stage5en.upgradeSecondary',
  // Whom a new light novel is for (audience-lookup/, 2026-12-28; the measured pair).
  'audience.primary',
  'audience.secondary',
] as const;

export const DEFAULT_SETTINGS: CleanupSettings = {
  contentServerUrl: '',
  calibreLibraryId: '',
  calibreUsername: '',
  targetLibraryId: null,
  libraries: null,
  models: {
    'stage4.primary': 'claude-haiku-5-5',
    'stage4.secondary': 'gpt-6-luna',
    'stage4.upgradePrimary': 'claude-sonnet-5-5',
    'stage4.upgradeSecondary': 'gpt-6.1-sol',
    'stage5.primary': 'claude-haiku-5-5',
    'stage5.secondary': 'gpt-6-luna',
    'stage5.upgradePrimary': 'claude-sonnet-5-5',
    'stage5.upgradeSecondary': 'gpt-6.1-sol',
    'audio5.primary': 'claude-haiku-5-5',
    'audio5.secondary': 'gpt-6-luna',
    'audio5.upgradePrimary': 'claude-sonnet-5-5',
    'audio5.upgradeSecondary': 'gpt-6.1-sol',
    'audio5en.primary': 'claude-haiku-5-5',
    'audio5en.secondary': 'gpt-6-luna',
    'audio5en.upgradePrimary': 'claude-sonnet-5-5',
    'audio5en.upgradeSecondary': 'gpt-6.1-sol',
    'stage4en.primary': 'claude-haiku-5-5',
    'stage4en.secondary': 'gpt-6-luna',
    'stage4en.upgradePrimary': 'claude-sonnet-5-5',
    'stage4en.upgradeSecondary': 'gpt-6.1-sol',
    'stage5en.primary': 'claude-haiku-5-5',
    'stage5en.secondary': 'gpt-6-luna',
    'stage5en.upgradePrimary': 'claude-sonnet-5-5',
    'stage5en.upgradeSecondary': 'gpt-6.1-sol',
    'audience.primary': 'claude-sonnet-5-5',
    'audience.secondary': 'gpt-6.1-sol',
  },
  pacing: {
    readMbPerSecond: 40,
    itemDelaySeconds: 0,
    batchSize: 500,
    maxBatchPercent: 2,
    lookupChunk: 25,
    checkFilesAtOnce: 16,
    pauseAtLagMs: 500,
  },
  customTags: [],
  takeOffTags: [],
  tagList: DEFAULT_TAG_LIST,
  tagLooks: 'hand',
  siteTags: { anilistMinRank: 60, mangaUpdatesMinVotes: 0, relistDays: 30, maxPages: 400 },
  gate: {
    defaultPercent: 95,
    fieldPercent: { title: 85 },
    stage4Percent: {},
    stage4EnPercent: {},
    marginPoints: 20,
    minBooks: 20,
    labeledBooksFile: '',
    duplicatePairsFile: '',
    picturePairsFile: '',
    audiobookPairsFile: '',
    audiobookEbookPairsFile: '',
    audiobookEnLabelsFile: '',
    audiobookEnEbookPairsFile: '',
    audiobookMetaPercent: 95,
    genreLabelsFile: '',
    mangaLabelsFile: '',
    // Tags found 68 since stage 5's rules 11 (the user, 2026-12-24: "You may lower the bar to 68";
    // 68.6 % on the labeled novels without the lead tags of books given both).
    stage5: { genresRight: 95, tagsRight: 95, genresFound: 85, tagsFound: 68 },
    stage5Manga: { genresRight: 95, tagsRight: 95, genresFound: 0, tagsFound: 0 },
    stage5En: { genresRight: 95, tagsRight: 95, genresFound: 85, tagsFound: 70 },
  },
  reviewAlarmPercent: 5,
  libraryChangedPausePercent: 5,
  failedPausePercent: 1,
  covers: { maxMb: 10, maxSide: 4096, sameDistance: 5, largerPercent: 10, blankEntropy: 1 },
  duplicates: { ...DEFAULT_DUPLICATE_SETTINGS },
  audiobooks: {
    absUrl: '',
    absMediaFolder: '/audiobooks',
    readMbPerSecond: 0,
    healthWorkers: 4,
    decodeSeconds: 20,
    toolTimeoutSeconds: 60,
    copyHintMinMinutes: 60,
    copyHintPercent: 3,
    fullBookMinutes: 120,
    absTimeoutSeconds: 30,
    // Stage 3 (WP21b). The score and the length limits were set from the labeled pairs (see
    // decisions.md "WP21b"): same recording >= 0.894 and different <= 0.613 in every window of
    // the sample, so the line sits in the middle of that gap; the same recording differed by at
    // most 15 s (Discord vs TMW), so 60 s is "incomplete".
    dupWindowSeconds: 45,
    dupShiftSeconds: 60,
    dupMiddleSearchMinutes: 15,
    dupSameScore: 0.75,
    dupCandidatePercent: 5,
    dupAsinToleranceSeconds: 60,
    dupLengthEqualSeconds: 2,
    dupIncompleteSeconds: 60,
    dupBitrateMarginPercent: 5,
    dupChapterToleranceSeconds: 2,
    dupFingerprintWorkers: 4,
    dupDecodeWorkers: 2,
    dupClipSeconds: 10,
    dupBrandingMaxSeconds: 12,
    dupBrandingScore: 0.9,
    dupNoticeableErrors: 100,
    // Stage 4 (WP21c). The runtime and title lines are checked on the labeled books (decisions.md
    // "WP21c"); the search and page counts are the reference sample's (refsample.py).
    onlineRuntimeMinutes: 2,
    onlineTitleScore: 0.8,
    // Measured on the live run's 196 partial agreements (decisions.md "WP21c follow-up (2)").
    onlineTitleMinChars: 3,
    onlineTitleMinShare: 0.25,
    onlineSearchProducts: 2,
    onlineStorePages: 3,
    onlineOpeningSeconds: 240,
    noStoreRecordFolders: [],
    multiNarratorMin: 2,
    // Stage 6 (WP21e-1): a batch of 50 small operations is about a second of disk time.
    buildBatchOps: 50,
    buildPreflightOps: 500,
    buildLeaseSeconds: 120,
    buildRehashSample: 20,
    // The switch (WP21e-2): the renames and the five library-only files are small batches; a
    // batch of 200 deletions is about a second of disk time.
    switchLeaseSeconds: 300,
    deleteBatchOps: 200,
    coverPaceMs: 1000,
    // Stage 7 (WP21f-1): after the backup (00:00-00:07 NAS time) and before the day starts.
    arrivalsTime: '05:00',
    arrivalsQuietStart: '23:30',
    arrivalsQuietEnd: '00:30',
    arrivalsTimeZone: '',
    arrivalsSettleMinutes: 30,
    arrivalsAbsWaitMinutes: 30,
    librarySeenSlackSeconds: 600,
    arrivalsAbsNudge: false,
    extractLeaseSeconds: 1800,
    libraryChanges: 'analyse',
    libraryChangesEn: 'analyse',
    // Stage 8 (WP21g): stage 4's title check and its guard (measured at stop 1).
    ebookTitleScore: 0.9,
    ebookTitleMinChars: 3,
    ebookTitleMinShare: 0.25,
    // English part H2: part H1's measured minimum (two content words).
    ebookEnMinWords: 2,
  },
  ai: {
    labeledOnly: false,
    arrivalsDesign: 'J',
    upgradeIncludeDecided: false,
    booksArrivalsDesign: 'J',
  },
  arrivals: {
    // The first pair as decided 2026-11-17 (torrents/books/japanese -> japanese-library); the
    // library is filled in from the cleanup's own library when the pair is first shown.
    pairs: [],
    time: '05:00',
    quietStart: '23:30',
    quietEnd: '00:30',
    timeZone: '',
    settleMinutes: 30,
    handCheckMinutes: 60,
    catalogWaitMinutes: 60,
    audienceLookup: 'off',
    audienceAgainDays: 30,
    addBatchSize: 50,
    addLeaseSeconds: 300,
    openWorkingStage: true,
  },
  convert: {
    minPages: 40,
    cacheMaxGB: 200,
    coverMaxBits: 12,
    extraSameBits: 4,
    colourSwapBits: 14,
    colourChroma: 20,
    bwChroma: 15,
    pagesIsbn: true,
    pagesFront: 3,
    pagesBack: 6,
  },
  formats: {
    textKeptMin: 0.97,
    pictureMaxChars: 1000,
    minBookChars: 2000,
    mokuroPagesMin: 0.9,
    convertTimeoutSeconds: 1800,
    jobLeaseMinutes: 45,
    maxAttempts: 2,
    maxTwins: 5,
    sameMin: 0.95,
    copyExtraMax: 0.001,
    batchSize: 100,
  },
  epubFollow: {
    quietMinutes: 30,
    leaseMinutes: 15,
  },
  checks: {
    textPageMinShared: 4,
    seriesCreditShare: 0.75,
    seriesCreditMinBooks: 3,
  },
  en4: {
    rounds: 3,
    sliceBooks: 25,
    priority: -1,
    spotSize: 50,
  },
  disk: {
    pool: 'disk1',
    deleteBatchGb: 2,
    slowSyncSeconds: 5,
    commitGroups: 2,
    trashKeepDays: 13,
    trashListHours: 24,
    quarantineKeepDays: 30,
  },
  move: {
    targetLibraryId: null,
    tags: ['マンガ', '画像のみ'],
    realTextChars: 5000,
    arrivalsCountWaitMinutes: 360,
    batchSize: 2000,
    stopAfterFailures: 5,
    arrivalMangaFolders: ['Manga', 'マンガ', '漫画', 'Comic', 'Comics', 'コミック'],
    arrivalMangaMaxChars: 2000,
  },
  langMove: {
    minLetters: 5000,
    minWords: 1000,
    moveBelowJa: 0.005,
    reviewBelowJa: 0.2,
    reviewMarkedBelowJa: 0.5,
    englishWordShare: 0.2,
    spotAll: 100,
    readAtOnce: 2,
  },
  fetch: {
    // Paces of plan section 6 (Bookmeter and Natively as BookWalker; the cover images as decided
    // in the WP20d plan); Sudachi runs inside the fetch container, no network.
    sites: {
      'amazon-dp': { enabled: true, intervalSeconds: 8, inFlight: 1 },
      'amazon-search': { enabled: true, intervalSeconds: 8, inFlight: 1 },
      'amazon-img': { enabled: true, intervalSeconds: 5, inFlight: 1 },
      ranobedb: { enabled: true, intervalSeconds: 1, inFlight: 1 },
      bookwalker: { enabled: true, intervalSeconds: 5, inFlight: 1 },
      bookmeter: { enabled: true, intervalSeconds: 5, inFlight: 1 },
      natively: { enabled: true, intervalSeconds: 5, inFlight: 1 },
      ndl: { enabled: true, intervalSeconds: 30, inFlight: 1 },
      sudachi: { enabled: true, intervalSeconds: 0, inFlight: 1 },
      ndlsearch: { enabled: true, intervalSeconds: 5, inFlight: 1 },
      googlebooks: { enabled: true, intervalSeconds: 5, inFlight: 1 },
      anilist: { enabled: true, intervalSeconds: 2, inFlight: 1 },
      openbd: { enabled: true, intervalSeconds: 2, inFlight: 1 },
      // The measured pace of the catalog lookups (2.5 s between MyAnimeList requests ran 218
      // series without a refusal); Wikipedia's API asks for one request at a time.
      myanimelist: { enabled: true, intervalSeconds: 3, inFlight: 1 },
      jawiki: { enabled: true, intervalSeconds: 1, inFlight: 1 },
      // The measured pace (about 3,500 searches without a refusal).
      booklive: { enabled: true, intervalSeconds: 3, inFlight: 1 },
      // Kakuyomu's robots.txt asks for a second between requests; twice that.
      kakuyomu: { enabled: true, intervalSeconds: 2, inFlight: 1 },
      mangaupdates: { enabled: true, intervalSeconds: 2, inFlight: 1 },
      // The audiobook cleanup (WP21c): its own sites, never paced or backed off with Amazon's.
      // Paces of the audiobook plan section 6 (the probes' and the reference sample's).
      audible: { enabled: true, intervalSeconds: 3, inFlight: 1 },
      'audible-sample': { enabled: true, intervalSeconds: 5, inFlight: 1 },
      kikubon: { enabled: true, intervalSeconds: 5, inFlight: 1 },
      audiobookjp: { enabled: true, intervalSeconds: 5, inFlight: 1 },
      'audiobookjp-sample': { enabled: true, intervalSeconds: 5, inFlight: 1 },
      // The English library (WP22a): Audible US and UK at Audible JP's pace, their own back-off.
      'audible-us': { enabled: true, intervalSeconds: 3, inFlight: 1 },
      'audible-uk': { enabled: true, intervalSeconds: 3, inFlight: 1 },
      'audible-us-sample': { enabled: true, intervalSeconds: 5, inFlight: 1 },
      'audible-uk-sample': { enabled: true, intervalSeconds: 5, inFlight: 1 },
      // English books part D: part B's measured paces (report section 4). Amazon US's search and
      // pages share one slot at 8 s (as production asks amazon.co.jp); Goodreads 8 s (its 3-hour
      // run); Open Library 1.5 s; Google's book pages 5 s; J-Novel Club 3 s.
      'amazon-us-search': { enabled: true, intervalSeconds: 8, inFlight: 1 },
      'amazon-us-dp': { enabled: true, intervalSeconds: 8, inFlight: 1 },
      goodreads: { enabled: true, intervalSeconds: 8, inFlight: 1 },
      openlibrary: { enabled: true, intervalSeconds: 1.5, inFlight: 1 },
      'googlebooks-en': { enabled: true, intervalSeconds: 5, inFlight: 1 },
      jnovel: { enabled: true, intervalSeconds: 3, inFlight: 1 },
    },
    amazonPace: 'trial',
    challengeBackoffSeconds: 60,
    challengeBackoffMaxSeconds: 900,
    challengePauseAfter: 8,
    slowDownPercent: 10,
    slowDownWindow: 100,
    retrySeconds: 30,
    maxAttempts: 6,
    leaseSeconds: 120,
    requestTimeoutSeconds: 30,
    maxPageMb: 16,
    ndlNamesPerQuery: 50,
    ndlOutageStartJst: '03:55',
    ndlOutageMinutes: 20,
    nativelyRereadDays: 30,
    smallCoverPx: 800,
    bookmeterAuthorPages: 8,
    bookmeterReaskDays: 60,
    bookmeterReaskHold: true,
    bookmeterReaskAnswersMinutes: 10,
    offlineSeconds: 90,
  },
  backup: {
    path: '',
    verifiedOn: '',
    confirmedAt: null,
  },
};

export const MAX_BATCH_SIZE = 500;
export const MAX_BATCH_PERCENT = 10;
/** Fields the gate knows (a bar for anything else is refused). */
export const GATE_FIELDS = [
  'title',
  'authors',
  'illustrators',
  'series',
  'number',
  'format',
] as const;

export class SettingsError extends Error {}

type Key = keyof CleanupSettings;
/** Keys of the earlier per-stage shape, removed when the settings are saved again. */
const LEGACY_KEYS = ['gateThresholdPercent', 'stage2'];

function readRows(db: Database.Database): { key: string; value_json: string }[] {
  return db.prepare('SELECT key, value_json FROM settings').all() as {
    key: string;
    value_json: string;
  }[];
}

function readRaw(db: Database.Database): Map<string, unknown> {
  return new Map(readRows(db).map((r) => [r.key, JSON.parse(r.value_json) as unknown]));
}

type Obj = Record<string, unknown>;
const isObj = (v: unknown): v is Obj => typeof v === 'object' && v !== null && !Array.isArray(v);

/**
 * Settings stored in the earlier per-stage shape (WP20a's pacing with hashMbPerSecond, the
 * unused gateThresholdPercent, WP20b's stage2 group) in today's shape. The old page saved every
 * field, so the old defaults it stored (200 per batch, a 2 s pause) become today's
 * recommendations (500, none); any other stored value is kept.
 */
export function fromLegacy(raw: Map<string, unknown>): Map<string, unknown> {
  const out = new Map(raw);
  const pacing = raw.get('pacing');
  if (isObj(pacing) && 'hashMbPerSecond' in pacing) {
    const { hashMbPerSecond, ...rest } = pacing;
    out.set('pacing', {
      ...rest,
      readMbPerSecond: hashMbPerSecond,
      batchSize: rest.batchSize === 200 ? 500 : rest.batchSize,
      itemDelaySeconds: rest.itemDelaySeconds === 2 ? 0 : rest.itemDelaySeconds,
    });
  }
  const stage2 = raw.get('stage2');
  const oldGate = raw.get('gateThresholdPercent');
  if (!raw.has('gate') && (isObj(stage2) || typeof oldGate === 'number')) {
    const gate: Obj = {};
    if (typeof oldGate === 'number') gate.defaultPercent = oldGate;
    if (isObj(stage2)) {
      const fieldPercent: Obj = {};
      if (typeof stage2.titleMinPercent === 'number') fieldPercent.title = stage2.titleMinPercent;
      if (
        typeof stage2.authorsMinPercent === 'number' &&
        stage2.authorsMinPercent !== (gate.defaultPercent ?? 95)
      ) {
        fieldPercent.authors = stage2.authorsMinPercent;
      }
      gate.fieldPercent = fieldPercent;
      if (stage2.titleMarginPoints !== undefined) gate.marginPoints = stage2.titleMarginPoints;
      if (stage2.gateMinBooks !== undefined) gate.minBooks = stage2.gateMinBooks;
      if (stage2.referenceFile !== undefined) gate.labeledBooksFile = stage2.referenceFile;
    }
    out.set('gate', gate);
  }
  if (!raw.has('covers') && isObj(stage2)) {
    const covers: Obj = {};
    if (stage2.coverMaxMb !== undefined) covers.maxMb = stage2.coverMaxMb;
    if (stage2.coverMaxSide !== undefined) covers.maxSide = stage2.coverMaxSide;
    if (stage2.coverSameDistance !== undefined) covers.sameDistance = stage2.coverSameDistance;
    if (stage2.coverLargerPercent !== undefined) covers.largerPercent = stage2.coverLargerPercent;
    out.set('covers', covers);
  }
  if (isObj(stage2) && typeof stage2.chunkSize === 'number') {
    const p = out.get('pacing');
    out.set('pacing', { ...(isObj(p) ? p : {}), lookupChunk: stage2.chunkSize });
  }
  // WP21a: the per-second pace of stage 2 was replaced by waiting for Calibre (never deployed,
  // but test and dry-run databases may hold it).
  const audio = out.get('audiobooks');
  if (isObj(audio) && 'healthFilesPerSecond' in audio) {
    const { healthFilesPerSecond: _pace, ...rest } = audio;
    out.set('audiobooks', rest);
  }
  for (const k of LEGACY_KEYS) out.delete(k);
  return out;
}

function stage5Bars(value: unknown): GateSettings['stage5'] {
  if (!isObj(value)) throw new SettingsError('Genre and tag bars must be an object');
  const v = value as Record<string, unknown>;
  return {
    genresRight: num('Genres: right at least (%)', v.genresRight, 50, 100),
    tagsRight: num('Tags: right at least (%)', v.tagsRight, 50, 100),
    genresFound: num('Genres: found at least (%)', v.genresFound, 0, 100),
    tagsFound: num('Tags: found at least (%)', v.tagsFound, 0, 100),
  };
}

/**
 * The settings as validated last time, per database, by the stored rows they were made from
 * (2026-11-29: validated afresh on every call, 811 calls a minute took 12 s of the server's
 * minute while stage 5 decided; a stored row read is cheap). Each call gets its own copy.
 */
const validated = new WeakMap<Database.Database, { key: string; settings: CleanupSettings }>();

export function getSettings(db: Database.Database): CleanupSettings {
  const rows = readRows(db);
  let key = measuring() ? 'measuring\u0000' : '';
  for (const r of rows) key += `${r.key}\u0000${r.value_json}\u0000`;
  const hit = validated.get(db);
  if (hit && hit.key === key) {
    useTagNames(hit.settings.tagList);
    useTakeOffTags(hit.settings.takeOffTags);
    return structuredClone(hit.settings);
  }
  const settings = validateSettings(
    new Map(rows.map((r) => [r.key, JSON.parse(r.value_json) as unknown])),
  );
  validated.set(db, { key, settings });
  useTagNames(settings.tagList);
  useTakeOffTags(settings.takeOffTags);
  return structuredClone(settings);
}

const CHECKED_FILES_OFF = {
  labeledBooksFile: '',
  duplicatePairsFile: '',
  picturePairsFile: '',
  audiobookPairsFile: '',
  audiobookEbookPairsFile: '',
  audiobookEnLabelsFile: '',
  audiobookEnEbookPairsFile: '',
  genreLabelsFile: '',
  mangaLabelsFile: '',
} satisfies Partial<CleanupSettings['gate']>;

function validateSettings(stored: Map<string, unknown>): CleanupSettings {
  const raw = fromLegacy(stored);
  const s: CleanupSettings = structuredClone(DEFAULT_SETTINGS);
  for (const key of Object.keys(DEFAULT_SETTINGS) as Key[]) {
    if (!raw.has(key)) continue;
    const value = raw.get(key);
    try {
      (s as unknown as Record<string, unknown>)[key] = validate(key, value, s);
    } catch {
      // A stored value that no longer validates falls back to the default.
    }
  }
  // One daily schedule (daily-schedule.ts). The audiobooks' own values are stored only by a
  // server from before 2026-12-25: joined with the books' until the next save drops them.
  const audio = raw.get('audiobooks');
  if (isObj(audio) && AUDIO_SCHEDULE_KEYS.some((k) => k in audio)) {
    const mine = fromAudioNames(s.audiobooks);
    Object.assign(s.arrivals, raw.has('arrivals') ? joinSchedules(s.arrivals, mine) : mine);
  }
  Object.assign(s.audiobooks, toAudioNames(s.arrivals));
  if (!measuring()) {
    // The app never reads checked books (measuring.ts), wherever an earlier save says they are.
    Object.assign(s.gate, CHECKED_FILES_OFF);
    s.ai.labeledOnly = false;
  }
  return s;
}

/**
 * A save of either group changes the one schedule: a value changed under `arrivals` counts, else
 * one changed under its old audiobook name. Both groups are stored, the audiobooks' without it.
 */
function shareSchedule(next: Partial<Record<Key, unknown>>, current: CleanupSettings): void {
  if (!next.arrivals && !next.audiobooks) return;
  const arrivals = (next.arrivals ?? current.arrivals) as BookArrivalSettings;
  const audio = (next.audiobooks ?? current.audiobooks) as AudiobookSettings;
  const old = fromAudioNames(audio);
  const schedule = scheduleOf(arrivals);
  for (const k of ['time', 'quietStart', 'quietEnd', 'timeZone'] as const)
    if (schedule[k] === current.arrivals[k]) schedule[k] = old[k];
  next.arrivals = { ...arrivals, ...schedule };
  const rest: Partial<AudiobookSettings> = { ...audio };
  for (const k of AUDIO_SCHEDULE_KEYS) delete rest[k];
  next.audiobooks = rest;
}

/** An absolute folder path inside Audiobookshelf's container, without a trailing slash. */
export function absFolder(value: unknown): string {
  if (typeof value !== 'string' || !/^\/[^\0]*$/.test(value.trim()) || value.length > 200)
    throw new SettingsError(
      'Audiobookshelf’s audiobooks folder must be an absolute path like /audiobooks',
    );
  return value.trim().replace(/\/+$/, '') || '/';
}

function num(name: string, value: unknown, min: number, max: number, integer = false): number {
  if (typeof value !== 'number' || !Number.isFinite(value) || value < min || value > max) {
    throw new SettingsError(`${name} must be a number from ${min} to ${max}`);
  }
  if (integer && !Number.isInteger(value))
    throw new SettingsError(`${name} must be a whole number`);
  return value;
}

function bool(name: string, value: unknown): boolean {
  if (typeof value !== 'boolean') throw new SettingsError(`${name} must be on or off`);
  return value;
}

/** A time of day, HH:MM (24 h). */
function clock(name: string, value: unknown): string {
  if (typeof value !== 'string' || !/^([01]\d|2[0-3]):[0-5]\d$/.test(value.trim()))
    throw new SettingsError(`${name} must be a time like 05:00`);
  return value.trim();
}

/** Time zone names already found valid (building a formatter to check one is slow). */
const validZones = new Set<string>();

/** An IANA time zone name, or empty (the server's). */
function zone(name: string, value: unknown): string {
  const v = typeof value === 'string' ? value.trim() : '';
  if (typeof value !== 'string') throw new SettingsError(`${name} must be a time zone name`);
  if (!v) return '';
  if (validZones.has(v)) return v;
  try {
    new Intl.DateTimeFormat('en-US', { timeZone: v }).format(0);
  } catch {
    throw new SettingsError(`${name} must be a time zone name like America/Los_Angeles`);
  }
  validZones.add(v);
  return v;
}

function text(name: string, value: unknown, max = 500): string {
  if (typeof value !== 'string' || value.length > max) {
    throw new SettingsError(`${name} must be text of at most ${max} characters`);
  }
  return value.trim();
}

function group<T extends object>(name: string, value: unknown, current: T): T {
  if (!isObj(value)) throw new SettingsError(`${name} must be an object`);
  for (const k of Object.keys(value)) {
    if (!(k in current)) throw new SettingsError(`Unknown ${name.toLowerCase()} setting: ${k}`);
  }
  return { ...current, ...(value as Partial<T>) };
}

/** Folders under the torrents root (relative, "/"-separated, no "..": at most 50). */
function folderList(value: unknown): string[] {
  if (!Array.isArray(value) || value.length > 50) {
    throw new SettingsError('Folders without a store record must be a list of at most 50 folders');
  }
  const out: string[] = [];
  for (const v of value) {
    const f = text('Folder', v, 500)
      .replace(/\\/g, '/')
      .replace(/^\/+|\/+$/g, '');
    if (f === '') continue;
    if (f.split('/').some((s) => s === '..' || s === '.')) {
      throw new SettingsError(`Folder ${f}: no "." or ".." parts`);
    }
    out.push(f);
  }
  return [...new Set(out)];
}

/**
 * The import's source folders (WP20g): relative to the sources mount, no "." or "..", never the
 * audiobooks' torrents, no folder inside another pair's, at most 20.
 */
export function arrivalPairs(value: unknown): ArrivalPair[] {
  if (!Array.isArray(value) || value.length > 20)
    throw new SettingsError('Source folders must be a list of at most 20');
  const out: ArrivalPair[] = [];
  for (const raw of value) {
    if (!isObj(raw)) throw new SettingsError('Each source folder needs a folder and a library');
    const id = text('Source folder id', raw.id ?? '', 40);
    if (!/^[A-Za-z0-9_-]{1,40}$/.test(id))
      throw new SettingsError('Source folder id: letters, digits, - and _ only');
    const source = text('Source folder', raw.source, 500)
      .replace(/\\/g, '/')
      .replace(/^\/+|\/+$/g, '');
    if (source === '') throw new SettingsError('Source folder: choose a folder');
    if (source.split('/').some((x) => x === '..' || x === '.' || x === ''))
      throw new SettingsError(`Source folder ${source}: no "." or ".." parts`);
    if (/^audiobooks(\/|$)/i.test(source))
      throw new SettingsError('Source folder: the audiobooks have their own cleanup');
    if (source.split('/').includes('_extracted'))
      throw new SettingsError('Source folder: _extracted is the import’s own output');
    const libraryId = text('Library of a source folder', raw.libraryId, 100);
    if (libraryId === '') throw new SettingsError(`Source folder ${source}: choose a library`);
    for (const o of out) {
      if (o.id === id) throw new SettingsError(`Two source folders have the id ${id}`);
      const a = o.source.toLowerCase() + '/';
      const b = source.toLowerCase() + '/';
      if (a.startsWith(b) || b.startsWith(a))
        throw new SettingsError(`Source folders ${o.source} and ${source} overlap`);
    }
    const convert = raw.convert === undefined ? false : bool('Convert picture books', raw.convert);
    out.push(convert ? { id, source, libraryId, convert } : { id, source, libraryId });
  }
  return out;
}

/** Audiobookshelf's address: http(s), no query, fragment or login; '' = not set. */
function absAddress(value: unknown): string {
  const v = text('Audiobookshelf address', value);
  if (v === '') return v;
  let url: URL;
  try {
    url = new URL(v);
  } catch {
    throw new SettingsError('Audiobookshelf address must look like http://192.168.1.5:13378');
  }
  if (url.protocol !== 'http:' && url.protocol !== 'https:') {
    throw new SettingsError('Audiobookshelf address must start with http:// or https://');
  }
  if (url.hash || url.search || url.username || url.password) {
    throw new SettingsError(
      'Audiobookshelf address: no #, query or login in the address (the API key has its own field)',
    );
  }
  return url.toString().replace(/\/$/, '');
}

function validate(key: Key, value: unknown, current: CleanupSettings): unknown {
  switch (key) {
    case 'contentServerUrl': {
      const v = text('Content server address', value);
      if (v === '') return v;
      let url: URL;
      try {
        url = new URL(v);
      } catch {
        throw new SettingsError('Content server address must look like http://192.168.1.5:8083');
      }
      if (url.protocol !== 'http:' && url.protocol !== 'https:') {
        throw new SettingsError('Content server address must start with http:// or https://');
      }
      if (url.hash || url.search || url.username || url.password) {
        throw new SettingsError(
          'Content server address: no #library id, query or login in the address (they have their own fields)',
        );
      }
      return url.toString().replace(/\/$/, '');
    }
    case 'audiobooks': {
      const v = group('Audiobooks', value, current.audiobooks);
      return {
        absUrl: absAddress(v.absUrl),
        absMediaFolder: absFolder(v.absMediaFolder),
        readMbPerSecond: num('Hashing speed (MB/s)', v.readMbPerSecond, 0, 2000),
        healthWorkers: num('Files checked at the same time', v.healthWorkers, 1, 16, true),
        decodeSeconds: num('Seconds decoded at each end', v.decodeSeconds, 1, 600, true),
        toolTimeoutSeconds: num(
          'Time limit for one check (s)',
          v.toolTimeoutSeconds,
          5,
          3600,
          true,
        ),
        copyHintMinMinutes: num(
          'Copies: each file at least (minutes)',
          v.copyHintMinMinutes,
          0,
          6000,
        ),
        copyHintPercent: num('Copies: lengths within (%)', v.copyHintPercent, 0, 50),
        fullBookMinutes: num(
          'Files this long are separate books (minutes)',
          v.fullBookMinutes,
          1,
          6000,
        ),
        absTimeoutSeconds: num('Audiobookshelf time limit (s)', v.absTimeoutSeconds, 1, 600, true),
        dupWindowSeconds: num('Window length (s)', v.dupWindowSeconds, 10, 300, true),
        dupShiftSeconds: num('Shift searched at each end (s)', v.dupShiftSeconds, 0, 600, true),
        dupMiddleSearchMinutes: num(
          'Middle window: minutes searched',
          v.dupMiddleSearchMinutes,
          1,
          120,
        ),
        dupSameScore: num('Same recording at a score of', v.dupSameScore, 0.5, 1),
        dupCandidatePercent: num('Same title: lengths within (%)', v.dupCandidatePercent, 0, 50),
        dupAsinToleranceSeconds: num(
          'Same ASIN: lengths within (s)',
          v.dupAsinToleranceSeconds,
          0,
          3600,
        ),
        dupLengthEqualSeconds: num('Lengths equal within (s)', v.dupLengthEqualSeconds, 0, 600),
        dupIncompleteSeconds: num(
          'Incomplete when shorter by (s)',
          v.dupIncompleteSeconds,
          1,
          36000,
        ),
        dupBitrateMarginPercent: num('Bitrates equal within (%)', v.dupBitrateMarginPercent, 0, 50),
        dupChapterToleranceSeconds: num(
          'Chapters equal within (s)',
          v.dupChapterToleranceSeconds,
          0,
          600,
        ),
        dupFingerprintWorkers: num(
          'Windows read at the same time',
          v.dupFingerprintWorkers,
          1,
          16,
          true,
        ),
        dupDecodeWorkers: num('Full decodes at the same time', v.dupDecodeWorkers, 1, 8, true),
        dupClipSeconds: num('Seconds played on the review page', v.dupClipSeconds, 2, 60, true),
        dupBrandingMaxSeconds: num('Opening/closing at most (s)', v.dupBrandingMaxSeconds, 0, 60),
        dupBrandingScore: num('Opening/closing match at a score of', v.dupBrandingScore, 0.5, 1),
        dupNoticeableErrors: num(
          'Damaged above this many bad frames',
          v.dupNoticeableErrors,
          0,
          1000000,
          true,
        ),
        onlineRuntimeMinutes: num(
          'Store length agrees within (minutes)',
          v.onlineRuntimeMinutes,
          0,
          60,
        ),
        onlineTitleScore: num('Titles agree at a score of', v.onlineTitleScore, 0.3, 1),
        onlineTitleMinChars: num(
          'A title inside another counts from (characters)',
          v.onlineTitleMinChars,
          1,
          20,
          true,
        ),
        onlineTitleMinShare: num(
          'A title inside another counts from (share of the longer)',
          v.onlineTitleMinShare,
          0,
          1,
        ),
        onlineSearchProducts: num(
          'Audible records read per search',
          v.onlineSearchProducts,
          1,
          10,
          true,
        ),
        onlineStorePages: num(
          'kikubon / audiobook.jp pages read per search',
          v.onlineStorePages,
          1,
          10,
          true,
        ),
        onlineOpeningSeconds: num(
          'Opening compared with sample audio (s)',
          v.onlineOpeningSeconds,
          30,
          900,
          true,
        ),
        noStoreRecordFolders: folderList(v.noStoreRecordFolders),
        multiNarratorMin: num('Several narrators from', v.multiNarratorMin, 2, 20, true),
        buildBatchOps: num('Operations per build batch', v.buildBatchOps, 1, 1000, true),
        buildPreflightOps: num('Files per preflight batch', v.buildPreflightOps, 10, 5000, true),
        buildLeaseSeconds: num('Seconds per build batch', v.buildLeaseSeconds, 15, 3600, true),
        buildRehashSample: num(
          'Linked files read again in the check',
          v.buildRehashSample,
          0,
          1000,
          true,
        ),
        switchLeaseSeconds: num('Seconds per switch batch', v.switchLeaseSeconds, 30, 3600, true),
        deleteBatchOps: num('Entries deleted per batch', v.deleteBatchOps, 1, 5000, true),
        coverPaceMs: num('Milliseconds between covers', v.coverPaceMs, 0, 60000, true),
        arrivalsTime: clock('Time of the daily run', v.arrivalsTime),
        arrivalsQuietStart: clock('No run from', v.arrivalsQuietStart),
        arrivalsQuietEnd: clock('No run until', v.arrivalsQuietEnd),
        arrivalsTimeZone: zone('Time zone of the daily run', v.arrivalsTimeZone),
        arrivalsSettleMinutes: num(
          'A file counts once unchanged for (minutes)',
          v.arrivalsSettleMinutes,
          0,
          10080,
        ),
        arrivalsAbsWaitMinutes: num(
          'Wait for Audiobookshelf to show a new book (minutes)',
          v.arrivalsAbsWaitMinutes,
          0,
          1440,
        ),
        librarySeenSlackSeconds: num(
          "Seconds after Audiobookshelf's scan that its rewrite of metadata.json may come",
          v.librarySeenSlackSeconds,
          1,
          3600,
        ),
        arrivalsAbsNudge: bool('Tell Audiobookshelf the new folder', v.arrivalsAbsNudge),
        extractLeaseSeconds: num(
          'Seconds to unpack one archive entry',
          v.extractLeaseSeconds,
          60,
          86400,
          true,
        ),
        libraryChanges: (() => {
          const m = v.libraryChanges ?? 'analyse';
          if (m !== 'off' && m !== 'analyse' && m !== 'on')
            throw new Error('Changes to books in the library: off, Preview or On');
          return m;
        })(),
        libraryChangesEn: (() => {
          const m = v.libraryChangesEn ?? 'analyse';
          if (m !== 'off' && m !== 'analyse' && m !== 'on')
            throw new Error('Changes to books in the English library: off, Preview or On');
          return m;
        })(),
        ebookTitleScore: num('Ebook pairs: titles agree at a score of', v.ebookTitleScore, 0.3, 1),
        ebookTitleMinChars: num(
          'Ebook pairs: a title inside another counts from (characters)',
          v.ebookTitleMinChars,
          1,
          20,
          true,
        ),
        ebookTitleMinShare: num(
          'Ebook pairs: a title inside another counts from (share of the longer)',
          v.ebookTitleMinShare,
          0,
          1,
        ),
        ebookEnMinWords: num(
          'English ebook pairs: a title inside another counts from (content words)',
          v.ebookEnMinWords ?? 2,
          1,
          10,
          true,
        ),
      };
    }
    case 'ai': {
      // The provider settings stored here until cleanup.db v20 moved to ttsu.db with v21
      // (src/ai/settings.ts); v21 removed them from this group.
      const v = group('AI', value, current.ai);
      return {
        labeledOnly: v.labeledOnly === true,
        arrivalsDesign:
          v.arrivalsDesign === 'E' || v.arrivalsDesign === 'F' || v.arrivalsDesign === 'J'
            ? v.arrivalsDesign
            : (() => {
                throw new SettingsError('The new arrivals’ AI setup must be E, F or J');
              })(),
        upgradeIncludeDecided: v.upgradeIncludeDecided === true,
        booksArrivalsDesign:
          v.booksArrivalsDesign === 'E' ||
          v.booksArrivalsDesign === 'F' ||
          v.booksArrivalsDesign === 'J'
            ? v.booksArrivalsDesign
            : (() => {
                throw new SettingsError('The books’ new arrivals’ AI setup must be E, F or J');
              })(),
      };
    }
    case 'arrivals': {
      const v = group('New arrivals', value, current.arrivals);
      return {
        pairs: arrivalPairs(v.pairs),
        time: clock('Time of the daily run', v.time),
        quietStart: clock('No run from', v.quietStart),
        quietEnd: clock('No run until', v.quietEnd),
        timeZone: zone('Time zone of the daily run', v.timeZone),
        settleMinutes: num('A file counts once unchanged for (minutes)', v.settleMinutes, 0, 10080),
        handCheckMinutes: num(
          'A book added in Calibre waits until unchanged for (minutes)',
          v.handCheckMinutes,
          0,
          10080,
        ),
        catalogWaitMinutes: num(
          'A run waits for its new manga’s genres at most (minutes)',
          v.catalogWaitMinutes,
          0,
          1440,
        ),
        audienceLookup: (() => {
          const m = v.audienceLookup;
          if (m !== 'off' && m !== 'preview' && m !== 'on')
            throw new SettingsError('Whom new light novels are for must be off, preview or on');
          return m;
        })(),
        audienceAgainDays: num(
          'A book BookLive didn’t have is asked for again after (days)',
          v.audienceAgainDays,
          1,
          3650,
          true,
        ),
        addBatchSize: num('Books added per batch', v.addBatchSize, 1, 500, true),
        addLeaseSeconds: num('Seconds per add batch', v.addLeaseSeconds, 30, 3600, true),
        openWorkingStage: bool('Open the working stage by itself', v.openWorkingStage),
      } satisfies BookArrivalSettings;
    }
    case 'convert': {
      const v = group('Picture books converted on import', value, current.convert);
      return {
        minPages: num('A picture book has at least (pictures)', v.minPages, 1, 10_000, true),
        cacheMaxGB: num('Converted books waiting, at most (GB)', v.cacheMaxGB, 1, 100_000),
        coverMaxBits: num(
          'A store cover is the book’s own within (bits)',
          v.coverMaxBits,
          0,
          32,
          true,
        ),
        extraSameBits: num(
          'An extra page is one of the volume’s within (bits)',
          v.extraSameBits,
          0,
          32,
          true,
        ),
        colourSwapBits: num(
          'A colour page replaces its black-and-white page within (bits)',
          v.colourSwapBits,
          0,
          32,
          true,
        ),
        colourChroma: num('A page is in colour from (chroma)', v.colourChroma, 0, 255),
        bwChroma: num('A page is black and white below (chroma)', v.bwChroma, 0, 255),
        pagesIsbn: bool('Read the ISBN off an unidentified book’s pages', v.pagesIsbn),
        pagesFront: num('Pages read from the front', v.pagesFront, 0, 50, true),
        pagesBack: num('Pages read from the back', v.pagesBack, 0, 50, true),
      } satisfies ConvertSettings;
    }
    case 'formats': {
      const v = group('Books without an EPUB', value, current.formats);
      return {
        textKeptMin: num('Text kept: at least this share (0-1)', v.textKeptMin, 0.5, 1),
        pictureMaxChars: num(
          'A source with fewer characters is a picture book',
          v.pictureMaxChars,
          0,
          1_000_000,
          true,
        ),
        minBookChars: num(
          'A book with fewer characters and no pictures is no book',
          v.minBookChars,
          0,
          1_000_000,
          true,
        ),
        mokuroPagesMin: num(
          'A mokuro archive needs at least this share of its pages’ pictures (0-1)',
          v.mokuroPagesMin,
          0,
          1,
        ),
        convertTimeoutSeconds: num(
          'One conversion may take at most (s)',
          v.convertTimeoutSeconds,
          60,
          86_400,
          true,
        ),
        jobLeaseMinutes: num(
          'A conversion not heard of for this long is handed out again (min)',
          v.jobLeaseMinutes,
          5,
          1440,
          true,
        ),
        maxAttempts: num(
          'A conversion is tried at most this many times',
          v.maxAttempts,
          1,
          10,
          true,
        ),
        maxTwins: num('EPUB books with the same title compared, at most', v.maxTwins, 1, 50, true),
        sameMin: num('Same text: at least this share both ways (0-1)', v.sameMin, 0.8, 1),
        copyExtraMax: num(
          "A copy's own text its EPUB book lacks: at most this share (0-1)",
          v.copyExtraMax,
          0,
          0.2,
        ),
        batchSize: num('Books per write batch', v.batchSize, 1, 2000, true),
      } satisfies FormatSettings;
    }
    case 'disk': {
      const v = group('Deleting on disk1', value, current.disk);
      if (typeof v.pool !== 'string' || !/^[A-Za-z0-9][A-Za-z0-9_.:-]{0,254}$/.test(v.pool.trim()))
        throw new SettingsError('Deleting on disk1: the pool must be a ZFS pool name like disk1');
      return {
        pool: v.pool.trim(),
        deleteBatchGb: num('GB freed per delete batch, at most', v.deleteBatchGb, 0.1, 20),
        slowSyncSeconds: num('A sync counts as slow after (s)', v.slowSyncSeconds, 1, 120),
        commitGroups: num(
          'Groups the pool must commit after each batch',
          v.commitGroups,
          1,
          10,
          true,
        ),
        trashKeepDays: num(
          "Calibre's trash: delete removed books after (days)",
          v.trashKeepDays,
          7,
          365,
          true,
        ),
        trashListHours: num(
          "Calibre's trash: list it again after (hours)",
          v.trashListHours,
          1,
          168,
        ),
        quarantineKeepDays: num(
          'The quarantine: delete a batch’s folder after (days)',
          v.quarantineKeepDays,
          7,
          3650,
          true,
        ),
      } satisfies DiskSettings;
    }
    case 'epubFollow': {
      const v = group('Converted EPUBs follow Calibre', value, current.epubFollow);
      return {
        quietMinutes: num(
          'Write a change into the EPUB after it has been quiet for (minutes)',
          v.quietMinutes,
          0,
          1440,
          true,
        ),
        leaseMinutes: num(
          'Hand a book out again when not answered for (minutes)',
          v.leaseMinutes,
          5,
          240,
          true,
        ),
      } satisfies EpubFollowSettings;
    }
    case 'checks': {
      const v = group("Stage 4's checks", value, current.checks);
      return {
        textPageMinShared: num(
          "Letters a text book's title must share with a store page to keep it",
          v.textPageMinShared,
          2,
          20,
          true,
        ),
        seriesCreditShare: num(
          "Share of a series' books that must carry a co-author",
          v.seriesCreditShare,
          0.5,
          1,
        ),
        seriesCreditMinBooks: num(
          'Books of a series that must carry a co-author',
          v.seriesCreditMinBooks,
          2,
          50,
          true,
        ),
      } satisfies ChecksSettings;
    }
    case 'en4': {
      const v = group('English stage 4', value, current.en4);
      return {
        rounds: num('Rounds of follow-up lookups per book', v.rounds, 0, 6, true),
        sliceBooks: num('Books looked at per step', v.sliceBooks, 1, 500, true),
        priority: num('Priority of its requests', v.priority, -10, 10, true),
        spotSize: num('Store ids in the spot check', v.spotSize ?? 50, 1, 500, true),
      } satisfies En4Settings;
    }
    case 'move': {
      const v = group('Moving manga', value, current.move);
      const target = v.targetLibraryId ?? null;
      if (target !== null && (typeof target !== 'string' || target === '' || target.length > 100))
        throw new SettingsError('Moving manga: choose one of the reader’s libraries');
      if (
        !Array.isArray(v.tags) ||
        v.tags.length === 0 ||
        v.tags.length > 20 ||
        !v.tags.every((t) => typeof t === 'string' && t.trim() !== '' && t.length <= 100)
      )
        throw new SettingsError('Moving manga: give one to 20 tags');
      if (
        !Array.isArray(v.arrivalMangaFolders) ||
        v.arrivalMangaFolders.length > 20 ||
        !v.arrivalMangaFolders.every(
          (t) => typeof t === 'string' && /^[^/\\]{1,100}$/.test(t.trim()),
        )
      )
        throw new SettingsError('Moving manga: give at most 20 manga folder names');
      return {
        targetLibraryId: target,
        tags: [...new Set((v.tags as string[]).map((t) => t.trim()))],
        realTextChars: num(
          'A book with at least this many characters is held (real text)',
          v.realTextChars,
          1,
          10_000_000,
          true,
        ),
        arrivalsCountWaitMinutes: num(
          'New arrivals wait at most this many minutes for the reader to count their books',
          v.arrivalsCountWaitMinutes,
          0,
          10_080,
          true,
        ),
        batchSize: num('Books per move batch', v.batchSize, 1, 100_000, true),
        stopAfterFailures: num(
          'A move batch stops after this many books failed in a row (0: never)',
          v.stopAfterFailures,
          0,
          1000,
          true,
        ),
        arrivalMangaFolders: [...new Set((v.arrivalMangaFolders as string[]).map((t) => t.trim()))],
        arrivalMangaMaxChars: num(
          'New arrivals: a manga outside the manga library has fewer characters than this',
          v.arrivalMangaMaxChars,
          1,
          1_000_000,
          true,
        ),
      } satisfies MoveSettings;
    }
    case 'langMove': {
      const v = group('Moving books by language', value, current.langMove);
      const shareOf = (name: string, x: unknown) => num(name, x, 0, 1);
      const out = {
        minLetters: num('Fewest letters to decide a language', v.minLetters, 0, 10_000_000, true),
        minWords: num('Fewest English words to move a book', v.minWords, 0, 10_000_000, true),
        moveBelowJa: shareOf('Japanese share a moved book may have', v.moveBelowJa),
        reviewBelowJa: shareOf('Japanese share up to which a book is reviewed', v.reviewBelowJa),
        reviewMarkedBelowJa: shareOf(
          'Japanese share up to which a book marked in the language is reviewed',
          v.reviewMarkedBelowJa,
        ),
        englishWordShare: shareOf('Share of common English words', v.englishWordShare),
        spotAll: num('Spot-check every move up to', v.spotAll, 0, 10_000, true),
        readAtOnce: num('Books read at once', v.readAtOnce, 1, 16, true),
      } satisfies LangMoveSettings;
      if (out.moveBelowJa > out.reviewBelowJa || out.reviewBelowJa > out.reviewMarkedBelowJa)
        throw new SettingsError(
          'Moving books by language: the move share must be below the review shares',
        );
      return out;
    }
    case 'fetch': {
      const v = group('Online sources', value, current.fetch);
      if (!isObj(v.sites)) throw new SettingsError('Online sources: sites must be an object');
      const sites: Record<string, FetchSiteSettings> = {};
      for (const site of FETCH_SITES) {
        const got = (v.sites as Record<string, unknown>)[site];
        const cur = current.fetch.sites[site];
        const o = got === undefined ? cur : group(`Site ${site}`, got, cur);
        if (typeof o.enabled !== 'boolean')
          throw new SettingsError(`${site}: on/off must be true or false`);
        sites[site] = {
          enabled: o.enabled,
          intervalSeconds: num(
            `${site}: seconds between requests`,
            o.intervalSeconds,
            site === 'sudachi' ? 0 : MIN_INTERVAL_SECONDS,
            3600,
          ),
          inFlight: num(`${site}: requests at once`, o.inFlight ?? 1, 1, MAX_IN_FLIGHT, true),
        };
      }
      for (const k of Object.keys(v.sites as object)) {
        if (!(FETCH_SITES as readonly string[]).includes(k))
          throw new SettingsError(`Unknown site: ${k}`);
      }
      if (!['shared', 'separate', 'trial'].includes(v.amazonPace as string)) {
        throw new SettingsError('Amazon pace must be shared, separate or trial');
      }
      if (
        typeof v.ndlOutageStartJst !== 'string' ||
        !/^([01]\d|2[0-3]):[0-5]\d$/.test(v.ndlOutageStartJst)
      ) {
        throw new SettingsError('NDL outage start must be a time like 03:55');
      }
      const out: FetchSettings = {
        sites,
        amazonPace: v.amazonPace as FetchSettings['amazonPace'],
        challengeBackoffSeconds: num(
          'First wait after Amazon refuses (s)',
          v.challengeBackoffSeconds,
          10,
          86400,
          true,
        ),
        challengeBackoffMaxSeconds: num(
          'Longest back-off (s)',
          v.challengeBackoffMaxSeconds,
          10,
          86400,
          true,
        ),
        challengePauseAfter: num(
          'Pause after refusals in a row',
          v.challengePauseAfter,
          1,
          1000,
          true,
        ),
        slowDownPercent: num(
          'Slow Amazon down above this share of refusals (%)',
          v.slowDownPercent,
          0,
          100,
        ),
        slowDownWindow: num(
          'Refusal share over the last (requests)',
          v.slowDownWindow,
          10,
          10000,
          true,
        ),
        retrySeconds: num('Ask a failed request again after (s)', v.retrySeconds, 1, 86400, true),
        maxAttempts: num('Give a request up after (attempts)', v.maxAttempts, 1, 100, true),
        leaseSeconds: num('Fetcher answer time (s)', v.leaseSeconds, 30, 3600, true),
        requestTimeoutSeconds: num(
          'Time limit for one request (s)',
          v.requestTimeoutSeconds,
          5,
          600,
          true,
        ),
        maxPageMb: num('Largest answer kept (MB)', v.maxPageMb, 1, 64),
        ndlNamesPerQuery: num('Names per NDL query', v.ndlNamesPerQuery, 1, 200, true),
        ndlOutageStartJst: v.ndlOutageStartJst,
        ndlOutageMinutes: num('NDL outage length (minutes)', v.ndlOutageMinutes, 0, 240, true),
        nativelyRereadDays: num(
          'Read Natively again after (days)',
          v.nativelyRereadDays,
          1,
          3650,
          true,
        ),
        smallCoverPx: num('Small cover below (px)', v.smallCoverPx, 100, 5000, true),
        bookmeterAuthorPages: num(
          "Pages of an author's 読書メーター listings",
          v.bookmeterAuthorPages ?? 8,
          1,
          50,
          true,
        ),
        bookmeterReaskDays: num(
          'Ask Bookmeter again after (days)',
          v.bookmeterReaskDays ?? 60,
          0,
          3650,
          true,
        ),
        bookmeterReaskHold: bool(
          "Hold the first look's new Bookmeter links",
          v.bookmeterReaskHold ?? true,
        ),
        bookmeterReaskAnswersMinutes: num(
          "Take in the asked-again searches' answers every (minutes)",
          v.bookmeterReaskAnswersMinutes ?? 10,
          0,
          1440,
          true,
        ),
        offlineSeconds: num('Fetcher offline after (s)', v.offlineSeconds, 30, 3600, true),
      };
      if (out.challengeBackoffMaxSeconds < out.challengeBackoffSeconds) {
        throw new SettingsError('The longest back-off must not be shorter than the first');
      }
      return out;
    }
    case 'calibreLibraryId': {
      const v = text('Calibre library id', value, 200);
      if (/[#/\s]/.test(v))
        throw new SettingsError('Calibre library id must not contain #, / or spaces');
      return v;
    }
    case 'calibreUsername':
      return text('Calibre user name', value, 200);
    case 'targetLibraryId':
      if (value === null) return null;
      return text('Library', value, 100);
    case 'libraries': {
      if (value === null) return null;
      if (!Array.isArray(value)) throw new SettingsError('The libraries must be a list');
      if (value.length === 0) throw new SettingsError('Keep at least one library in the cleanup');
      if (value.length > 20) throw new SettingsError('At most 20 libraries');
      const out: string[] = [];
      for (const v of value) {
        const id = text('Library', v, 100);
        if (!id) throw new SettingsError('A library id is empty');
        if (out.includes(id)) throw new SettingsError('A library is listed twice');
        out.push(id);
      }
      return out;
    }
    case 'models': {
      if (!isObj(value)) throw new SettingsError('Models must be an object');
      const out: Record<string, string> = { ...current.models };
      for (const [task, model] of Object.entries(value)) {
        if (!(MODEL_TASKS as readonly string[]).includes(task)) {
          throw new SettingsError(`Unknown model task: ${task}`);
        }
        out[task] = text(`Model for ${task}`, model, 100);
      }
      return out;
    }
    case 'pacing': {
      const v = group('Pacing', value, current.pacing);
      return {
        readMbPerSecond: num('Reading speed (MB/s)', v.readMbPerSecond, 0, 2000),
        itemDelaySeconds: num('Pause between items (s)', v.itemDelaySeconds, 0, 600),
        batchSize: num('Batch size', v.batchSize, 1, MAX_BATCH_SIZE, true),
        maxBatchPercent: num(
          'Largest batch (% of the library)',
          v.maxBatchPercent,
          0.1,
          MAX_BATCH_PERCENT,
        ),
        lookupChunk: num('Books per Calibre look-up', v.lookupChunk, 1, 100, true),
        checkFilesAtOnce: num('Files checked at once', v.checkFilesAtOnce, 1, 64, true),
        pauseAtLagMs: num(
          'Wait while the server lags (ms)',
          v.pauseAtLagMs ?? current.pacing.pauseAtLagMs,
          0,
          60_000,
          true,
        ),
      };
    }
    case 'tagList': {
      try {
        return validTagList(value);
      } catch (err) {
        if (err instanceof TagListError) throw new SettingsError(err.message);
        throw err;
      }
    }
    case 'tagLooks':
      if (value !== 'hand' && value !== 'auto')
        throw new SettingsError('Checking your books for a new tag is by hand or automatic');
      return value;
    case 'siteTags': {
      const v = group('Tags on the free sites', value, current.siteTags);
      return {
        anilistMinRank: num('A tag on AniList counts from (%)', v.anilistMinRank, 1, 100, true),
        mangaUpdatesMinVotes: num(
          'A tag on MangaUpdates counts from (votes)',
          v.mangaUpdatesMinVotes,
          0,
          1000,
          true,
        ),
        relistDays: num('Read a site’s list again after (days; 0 = never)', v.relistDays, 0, 3650),
        maxPages: num('Pages of a site’s list read at most', v.maxPages, 1, 10_000, true),
      };
    }
    case 'takeOffTags': {
      if (!Array.isArray(value) || value.length > 100)
        throw new SettingsError('Tags to take off must be a list of at most 100 tags');
      const tags = value.map((t) => text('Tag to take off', t, 200)).filter((t) => t !== '');
      return [...new Set(tags)];
    }
    case 'customTags': {
      if (!Array.isArray(value) || value.length > 100) {
        throw new SettingsError('Custom tags must be a list of at most 100 tags');
      }
      const tags = value.map((t) => text('Custom tag', t, 200)).filter((t) => t !== '');
      return [...new Set(tags)];
    }
    case 'gate': {
      const v = group('Gate', value, current.gate);
      if (!isObj(v.fieldPercent)) throw new SettingsError('Field bars must be an object');
      const fieldPercent: Record<string, number> = {};
      for (const [f, p] of Object.entries(v.fieldPercent)) {
        if (!(GATE_FIELDS as readonly string[]).includes(f))
          throw new SettingsError(`No such field: ${f}`);
        fieldPercent[f] = num(`Bar for ${f} (%)`, p, 50, 100);
      }
      if (!isObj(v.stage4Percent)) throw new SettingsError('Stage 4 field bars must be an object');
      const stage4Percent: Record<string, number> = {};
      for (const [f, p] of Object.entries(v.stage4Percent)) {
        if (!(GATE_FIELDS as readonly string[]).includes(f))
          throw new SettingsError(`No such field: ${f}`);
        stage4Percent[f] = num(`Stage 4 bar for ${f} (%)`, p, 50, 100);
      }
      const en = isObj(v.stage4EnPercent) ? v.stage4EnPercent : {};
      const stage4EnPercent: Record<string, number> = {};
      for (const [f, p] of Object.entries(en)) {
        if (!(EN_STAGE4_GATE_FIELDS as readonly string[]).includes(f))
          throw new SettingsError(`No such English stage-4 field: ${f}`);
        stage4EnPercent[f] = num(`English stage 4 bar for ${f} (%)`, p, 50, 100);
      }
      return {
        defaultPercent: num('Bar for every field (%)', v.defaultPercent, 50, 100),
        fieldPercent,
        stage4Percent,
        stage4EnPercent,
        marginPoints: num('Better than Calibre by (points)', v.marginPoints, 0, 100),
        minBooks: num('Smallest group checked (books)', v.minBooks, 1, 800, true),
        labeledBooksFile: text('Labeled books file', v.labeledBooksFile, 1000),
        duplicatePairsFile: text('Measured duplicate pairs file', v.duplicatePairsFile, 1000),
        picturePairsFile: text('Labeled picture pairs file', v.picturePairsFile ?? '', 1000),
        audiobookPairsFile: text('Labeled audiobook pairs file', v.audiobookPairsFile, 1000),
        audiobookEbookPairsFile: text(
          'Labeled audiobook-ebook pairs file',
          v.audiobookEbookPairsFile ?? '',
          1000,
        ),
        audiobookEnLabelsFile: text(
          'Labeled English audiobooks file',
          v.audiobookEnLabelsFile ?? '',
          1000,
        ),
        audiobookEnEbookPairsFile: text(
          'Labeled English audiobook-ebook pairs file',
          v.audiobookEnEbookPairsFile ?? '',
          1000,
        ),
        audiobookMetaPercent: num(
          'Audiobook metadata: bar per field (%)',
          v.audiobookMetaPercent,
          50,
          100,
        ),
        genreLabelsFile: text('Genre labels file', v.genreLabelsFile ?? '', 1000),
        mangaLabelsFile: text('Manga labels file', v.mangaLabelsFile ?? '', 1000),
        stage5: stage5Bars(v.stage5 ?? current.gate.stage5),
        stage5Manga: stage5Bars(v.stage5Manga ?? current.gate.stage5Manga),
        stage5En: stage5Bars(v.stage5En ?? current.gate.stage5En),
      };
    }
    case 'reviewAlarmPercent':
      return num('Review alarm (points)', value, 0, 100);
    case 'libraryChangedPausePercent':
      return num('Pause when items changed in Calibre (%)', value, 0, 100);
    case 'failedPausePercent':
      return num('Pause when items of a batch failed (%)', value, 0, 100);
    case 'covers': {
      const v = group('Covers', value, current.covers);
      return {
        maxMb: num('Covers passed on unchanged up to (MB)', v.maxMb, 1, 32),
        maxSide: num('Longest cover side (px)', v.maxSide, 500, 20000, true),
        sameDistance: num('Same cover picture up to (hash distance)', v.sameDistance, 0, 32, true),
        largerPercent: num('A cover is larger by (%)', v.largerPercent, 0, 500),
        blankEntropy: num('A blank page below (entropy)', v.blankEntropy, 0, 8),
      };
    }
    case 'duplicates': {
      const v = group('Duplicates', value, current.duplicates);
      const share = (name: string, x: unknown) => num(name, x, 0, 1);
      const optional = (name: string, x: unknown) => (x === null ? null : share(name, x));
      const out: DuplicateSettings = {
        bothWays: share('Same text both ways from', v.bothWays),
        bothWaysWords: share('Same text both ways in a word library from', v.bothWaysWords),
        superset: share('One copy holds the other from', v.superset),
        reviewFloor: share('Different books below', v.reviewFloor),
        spreadKeepBoth: optional(
          'Keep both copies from (extra text inside the chapters)',
          v.spreadKeepBoth,
        ),
        spreadIgnore: optional('Extra text inside the chapters ignored below', v.spreadIgnore),
        imageOnlyMaxChars: num(
          'Image-only books: fewer characters than',
          v.imageOnlyMaxChars,
          0,
          100_000,
          true,
        ),
        imageOnlyMaxWords: num(
          'Image-only books in a word library: fewer words than',
          v.imageOnlyMaxWords,
          0,
          100_000,
          true,
        ),
        imageMatchDistance: num(
          'Same picture up to (hash distance)',
          v.imageMatchDistance,
          0,
          32,
          true,
        ),
        commonWindowBooks: num(
          'Text shared by more books than this is ignored',
          v.commonWindowBooks,
          2,
          10_000,
          true,
        ),
        textTimeoutSeconds: num(
          'Time limit to read one book (s)',
          v.textTimeoutSeconds,
          10,
          3600,
          true,
        ),
        textWorkers: num('Books read at the same time', v.textWorkers, 1, 8, true),
      };
      if (out.reviewFloor > out.bothWays || out.bothWays > out.superset) {
        throw new SettingsError(
          'The limits must go up: different books below ≤ same text both ways ≤ one copy holds the other',
        );
      }
      if (out.reviewFloor > out.bothWaysWords || out.bothWaysWords > out.superset) {
        throw new SettingsError(
          'The limits must go up: different books below ≤ same text both ways in a word library ≤ one copy holds the other',
        );
      }
      if ((out.spreadKeepBoth === null) !== (out.spreadIgnore === null)) {
        throw new SettingsError('Set both limits for extra text inside the chapters, or neither');
      }
      if (out.spreadKeepBoth !== null && out.spreadIgnore! > out.spreadKeepBoth) {
        throw new SettingsError('"Ignored below" must not be above "keep both copies from"');
      }
      return out;
    }
    case 'backup': {
      const v = group('Backup', value, current.backup);
      const confirmedAt = v.confirmedAt;
      if (
        confirmedAt !== null &&
        (typeof confirmedAt !== 'number' || !Number.isFinite(confirmedAt))
      ) {
        throw new SettingsError('Backup confirmation must be a time or null');
      }
      return {
        path: text('Backup folder', v.path),
        verifiedOn: text('Backup verified on', v.verifiedOn, 50),
        confirmedAt,
      };
    }
  }
}

/** The bar a stage-2 field must reach on the labeled books (its own, else the shared one). */
export function gateBar(s: CleanupSettings, field: string): number {
  return s.gate.fieldPercent[field] ?? s.gate.defaultPercent;
}

/** English books part D: the bar an English stage-4 field must reach (its own, else the shared one). */
export function stage4EnBar(s: CleanupSettings, field: string): number {
  return s.gate.stage4EnPercent[field] ?? s.gate.defaultPercent;
}

/** The bar a stage-4 field must reach on the labeled books (its own, else the shared one). */
export function stage4Bar(s: CleanupSettings, field: string): number {
  return s.gate.stage4Percent[field] ?? s.gate.defaultPercent;
}

/** Saves the given keys (each validated against the current values). Returns the new settings. */
export function updateSettings(
  db: Database.Database,
  changes: Record<string, unknown>,
  now = Date.now(),
): CleanupSettings {
  const current = getSettings(db);
  const next: Partial<Record<Key, unknown>> = {};
  for (const [key, value] of Object.entries(changes)) {
    if (!(key in DEFAULT_SETTINGS)) throw new SettingsError(`Unknown setting: ${key}`);
    next[key as Key] = validate(key as Key, value, current);
  }
  shareSchedule(next, current);
  const put = db.prepare(
    `INSERT INTO settings (key, value_json, updated_at) VALUES (?, ?, ?)
     ON CONFLICT(key) DO UPDATE SET value_json = excluded.value_json, updated_at = excluded.updated_at`,
  );
  db.transaction(() => {
    // The earlier per-stage shape goes once today's shape is stored (everything carried over).
    const raw = readRaw(db);
    if (
      LEGACY_KEYS.some((k) => raw.has(k)) ||
      (isObj(raw.get('pacing')) && 'hashMbPerSecond' in (raw.get('pacing') as Obj))
    ) {
      for (const k of ['pacing', 'gate', 'covers'] as const)
        put.run(k, JSON.stringify(current[k]), now);
      for (const k of LEGACY_KEYS) db.prepare('DELETE FROM settings WHERE key = ?').run(k);
    }
    for (const [key, value] of Object.entries(next)) put.run(key, JSON.stringify(value), now);
  })();
  return getSettings(db);
}

/**
 * Matches a tag against the user's custom-tag patterns (a trailing * = any ending).
 * Case-insensitive, like Calibre's tag names.
 */
export function isCustomTag(tag: string, patterns: string[]): boolean {
  const t = tag.toLowerCase();
  return patterns.some((raw) => {
    const p = raw.toLowerCase();
    return p.endsWith('*') ? t.startsWith(p.slice(0, -1)) : t === p;
  });
}
