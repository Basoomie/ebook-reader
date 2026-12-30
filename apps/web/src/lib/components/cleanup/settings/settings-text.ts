/**
 * @license BSD-3-Clause
 * Copyright (c) 2026, ッツ Reader Authors
 * All rights reserved.
 */

/**
 * The words of the cleanup's Settings tab (cleanup-settings.svelte): its groups in the order
 * shown, what each setting does in one or two sentences, and the names of the sites the other
 * pages don't name. A setting's key here is its key in the saved settings.
 */

/** The groups, in the order of the list. */
export const GROUPS = [
  {
    key: 'connections',
    name: 'Connections',
    intro:
      'How the cleanup reaches Calibre and Audiobookshelf; nothing can be written or read without these.'
  },
  {
    key: 'libraries',
    name: 'Libraries and your tags',
    intro:
      'Which Calibre libraries the cleanup looks after, and which tags are yours and must never be lost.'
  },
  {
    key: 'daily-books',
    name: 'Daily run: books',
    intro:
      'The once-a-day run that adds new book files to Calibre and cleans them like the rest of the library.'
  },
  {
    key: 'daily-audio',
    name: 'Daily run: audiobooks',
    intro:
      'The once-a-day run that adds new audiobooks to the library and keeps existing ones in line with what the cleanup decided.'
  },
  {
    key: 'sites',
    name: 'Stores and sites',
    intro:
      'Which websites the cleanup asks about your books and audiobooks, how politely it asks, and what it does when a site says no.'
  },
  {
    key: 'ai',
    name: 'AI',
    intro:
      'When AI models are asked to help decide a book’s details, and which model does which job; keys, prices and the monthly spending limit are in Settings › AI.'
  },
  {
    key: 'quality',
    name: 'Quality checks',
    intro:
      'The bars the cleanup must pass on books whose right answers are known before it may change anything, and the lines it uses to decide whether two things are "the same".'
  },
  {
    key: 'speed',
    name: 'Speed',
    intro:
      'How hard the cleanup may work your disks, Calibre and the server at once; lower values are gentler on everything else running, higher values finish sooner.'
  },
  {
    key: 'storage',
    name: 'Storage and deleting',
    intro:
      'How long removed books and safety copies are kept before they are deleted for good, and how carefully big deletions are done so the storage box never stalls.'
  }
] as const;

export type GroupKey = (typeof GROUPS)[number]['key'];

/** The English book sites, in their own table. */
export const ENGLISH_SITES = new Set([
  'amazon-us-search',
  'amazon-us-dp',
  'goodreads',
  'openlibrary',
  'googlebooks-en',
  'jnovel'
]);

/** The audiobook stores, in their own table. */
export const isAudioSite = (site: string) => /^(audible|kikubon|audiobookjp)/.test(site);

/** Names of the sites that stage4-text.ts and audio-online-text.ts don't name. */
export const MORE_SITE_NAMES: Record<string, string> = {
  anilist: 'AniList (manga titles)',
  'amazon-us-search': 'Amazon US Kindle search',
  'amazon-us-dp': 'Amazon US product pages',
  goodreads: 'Goodreads',
  openlibrary: 'Open Library',
  'googlebooks-en': 'Google Books (English books)',
  jnovel: 'J-Novel Club'
};

/** A model step's name without its stage number or setup letter. */
export const stepLabel = (name: string) => name.replace(/\s*\([^)]*\)\s*$/, '').replace(': ', ', ');

const HELP: Record<string, string> = {
  contentServerUrl:
    'The web address of Calibre’s built-in server. Every change the cleanup makes to your books goes through it; while it is empty, nothing can be written to Calibre.',
  calibreUsername:
    'The Calibre user the cleanup signs in as. It must be allowed to make changes (not read-only) in Calibre’s sharing settings.',
  'secret:calibrePassword':
    'That user’s password, kept encrypted on the server. The page never shows it again, only whether one is saved; without it the helper that writes to Calibre is given no login.',
  calibreLibraryId:
    'Which of the Calibre server’s libraries matches the library being cleaned. It is found automatically; a choice appears only when the server has several and the cleanup can’t tell which one.',
  'audiobooks.absUrl':
    'Where the cleanup reaches Audiobookshelf to read its books and everyone’s listening progress. Without it (and the key) the audiobook steps that need Audiobookshelf don’t run.',
  'secret:absApiKey':
    'The key the cleanup shows Audiobookshelf, made there for an admin user so all users’ progress can be read. It is tested against Audiobookshelf when saved; a key Audiobookshelf refuses never replaces a working one. Make it in Audiobookshelf under Settings › API Keys.',
  'audiobooks.absTimeoutSeconds':
    'How long the cleanup waits for one answer from Audiobookshelf before giving up on that request. Raise it only if Audiobookshelf is slow and requests fail.',
  libraries:
    'Tick the reader libraries the cleanup should look after and order them with the arrows; the first is the one the pages open on. Unticking a library only stops work there: everything already done and found is kept.',
  mangaTarget:
    'Books tagged as manga move to this library. It must be ticked in the list above. With none chosen, manga stay where they are.',
  takeOffTags:
    'Marks another program left on your books, such as “needs-metadata”. The genre-and-tag step takes exactly these off, unless a tag is also in your own Calibre tags above.',
  customTags:
    'Tags you added yourself. When two copies of a book are compared, the copy with more of these stays and the removed copy’s tags from this list are carried over; the genre-and-tag step never removes them.',
  tagLooks: 'New books are always checked. This is only about the books already in your libraries.',
  'arrivals.openWorkingStage':
    'While a daily run works, the stage it is on is opened on the Books and Audiobooks pages, and the open stage follows the run. If you open or close a stage yourself during a run, the page leaves your choice alone until that run ends. Off: a stage opens only when you select it.',
  'arrivals.time':
    'The time of day the run starts, once a day. Books and audiobooks are added by the same run, so this time is for both.',
  'arrivals.timeZone':
    'The time zone the run time and the no-run window are read in, for example America/Los_Angeles. Blank uses the server’s own clock, which is UTC when the server was given no time zone.',
  'arrivals.quietStart':
    'Start of the window in which a run never starts, so it doesn’t collide with the nightly backup that stops the server.',
  'arrivals.quietEnd': 'End of that no-run window (it may be after midnight).',
  'arrivals.settleMinutes':
    'A file is taken only once its size and date have stopped changing for this long, so a book still downloading is never added half-finished. Higher is safer but a new book waits longer; when it settles later, a follow-up run picks it up.',
  'arrivals.handCheckMinutes':
    'A book you add yourself in Calibre is left alone until this long after you last touched it, then a run cleans it. This is also how often the cleanup looks for such books.',
  'arrivals.catalogWaitMinutes':
    'A new manga’s genres come from Wikipedia, MyAnimeList and AniList. When a site is slow or refuses, the run goes on after this long and the next daily run adds the genres that were missing.',
  'arrivals.audienceLookup':
    'When no store record says whom a new light novel is for, it is looked up on BookLive. If BookLive has an answer, two AI models judge the book without being told it, and the book is filled only when all three agree; otherwise it stays “not known”. It never replaces an answer, and yours always wins. About 0.2 cents a book. Preview: everything is asked and shown in the run’s report, but no book is filled.',
  'arrivals.audienceAgainDays':
    'A new book can reach BookLive after it reached you, so one that wasn’t found is asked for once more after this many days.',
  'arrivals.addBatchSize':
    'How many new files are handed to the helper that writes to Calibre in one go. Smaller batches mean less to redo when something stops half-way.',
  'arrivals.addLeaseSeconds':
    'How long the helper may hold one batch without reporting before it is handed out again (every report restarts the clock). Raise it only if adds are slow and batches are repeated.',
  'convert.minPages':
    'A folder with fewer pictures than this is not treated as a book (loose chapters, a lone cover): it is listed and left alone. Lower it to convert thinner books.',
  'convert.cacheMaxGB':
    'Disk space converted EPUBs may take while they wait to be added to Calibre. When it is full, converting pauses until books have been added.',
  'epubFollow.quietMinutes':
    'When you change a converted book’s title, authors, series, language or cover in Calibre, its EPUB file is rewritten to match once the book has had no other change for this long, so several edits cause one rewrite.',
  'epubFollow.leaseMinutes':
    'If the helper that writes to Calibre took such a rewrite and hasn’t answered for this long, the job is given out again.',
  'audiobooks.arrivalsSettleMinutes':
    'A new audio file is taken only once it has stopped changing for this long, so a book still downloading waits for a later run.',
  'audiobooks.arrivalsAbsWaitMinutes':
    'After adding a book, the run waits up to this long for Audiobookshelf to notice it by itself before reporting it as not shown (or nudging Audiobookshelf, if “Tell Audiobookshelf about a new book it doesn’t show yet” is on).',
  'audiobooks.arrivalsAbsNudge':
    'On: after the wait set under Fine-tuning, the run tells Audiobookshelf to look at that one new folder (no Audiobookshelf setting is changed). Off: the report lists the books it doesn’t show and you press Scan in Audiobookshelf.',
  'audiobooks.libraryChanges':
    'After the new books, each run compares every audiobook already in the library with the cleanup’s current decisions: updated details, a folder move when author, series, volume or title changed. Preview only lists the changes; On makes them (only while the daily run itself is On); Off skips this. Fields you edited in Audiobookshelf stay yours.',
  'audiobooks.libraryChangesEn':
    'The same choice for the English audiobook library, kept separate so one library can be On while the other is still Preview.',
  'audiobooks.librarySeenSlackSeconds':
    'Audiobookshelf rewrites a book’s details file in its own wording shortly after scanning it. A difference that appears within this many seconds of its scan counts as Audiobookshelf’s; a later one counts as your own edit and is never overwritten. Too low and its rewrites look like your edits; too high and a quick edit of yours could be taken for its rewrite.',
  'audiobooks.extractLeaseSeconds':
    'How long unpacking one file from a zip or rar may take before the job is handed out again. Raise it only if very large archives keep restarting.',
  'fetch.sites.amazon-dp': 'Reads a book’s page on Amazon Japan for its details.',
  'fetch.sites.amazon-search':
    'Searches Amazon Japan’s Kindle store to find a book’s page. By default it shares one turn with the product pages (see "Amazon product pages and searches").',
  'fetch.sites.amazon-img':
    'Downloads cover pictures from Amazon when a book’s own cover is small.',
  'fetch.sites.ranobedb': 'Light-novel database: series, volume numbers and genres.',
  'fetch.sites.bookwalker': 'Japanese ebook store: book details and store links.',
  'fetch.sites.bookmeter': 'Japanese reading-log site: finds each book’s Bookmeter page.',
  'fetch.sites.natively':
    'Language-learner site: its list of books (for difficulty levels and links).',
  'fetch.sites.ndl': 'Japan’s national library: how authors’ names are read, used for sorting.',
  'fetch.sites.sudachi': 'Works out name readings on your own server with no internet request.',
  'fetch.sites.ndlsearch':
    'Japan’s national library catalogue: a book’s record by its ISBN, and manga credits.',
  'fetch.sites.googlebooks':
    'Reads a Google Books page when a book carries a Google id, to check which book that id really is.',
  'fetch.sites.openbd':
    'A Japanese book database asked for the record behind an ISBN, to catch ids that belong to another volume.',
  'fetch.sites.myanimelist': 'Manga genres from MyAnimeList.',
  'fetch.sites.jawiki': 'Manga genres from Japanese Wikipedia.',
  'fetch.sites.booklive': 'Whom a new light novel is for, when nothing else says.',
  'fetch.sites.kakuyomu': 'The tags you added, as a story’s own author gave them on Kakuyomu.',
  'fetch.sites.mangaupdates': 'The tags you added, for manga; AniList must say the same.',
  'fetch.sites.anilist':
    'Finds the Japanese title of a manga series whose folder is named in English or romaji, and lists the books with the tags you added.',
  'fetch.sites.amazon-us-search':
    'Searches Amazon US’s Kindle store for English books. It always takes turns with the Amazon US pages.',
  'fetch.sites.amazon-us-dp': 'Reads an English book’s page on Amazon US.',
  'fetch.sites.goodreads':
    'Reads an English book’s Goodreads page (by ISBN or a known id, never its search).',
  'fetch.sites.openlibrary': 'Open Library: details of English books.',
  'fetch.sites.googlebooks-en': 'Google Books pages for English books.',
  'fetch.sites.jnovel': 'J-Novel Club: English light novels only.',
  'fetch.sites.audible': 'Audible Japan: store records for Japanese audiobooks.',
  'fetch.sites.audible-sample':
    'Downloads Audible Japan’s short sample clips, compared with your recording’s opening to tell editions apart.',
  'fetch.sites.kikubon': 'Japanese audiobook store kikubon: store records.',
  'fetch.sites.audiobookjp': 'Japanese audiobook store audiobook.jp: store records.',
  'fetch.sites.audiobookjp-sample':
    'Audiobook.jp’s sample clips, compared with your recording’s opening.',
  'fetch.sites.audible-us': 'Audible US: store records for English audiobooks.',
  'fetch.sites.audible-uk': 'Audible UK: store records for English audiobooks.',
  'fetch.sites.audible-us-sample':
    'Audible US sample clips, compared with your recording’s opening.',
  'fetch.sites.audible-uk-sample':
    'Audible UK sample clips, compared with your recording’s opening.',
  'fetch.amazonPace':
    'Whether Amazon Japan’s searches and product pages take turns in one queue (slower, the proven safe rate) or each go at their own pace (faster, more chance Amazon refuses). "Measure both" uses one queue for the first half of the test books’ requests, then switches to separate queues.',
  'fetch.challengeBackoffSeconds':
    'When Amazon answers with a "are you a robot" page or a busy error, all Amazon requests wait this long before trying again; each further refusal doubles the wait.',
  'fetch.challengeBackoffMaxSeconds': 'The doubling wait never grows beyond this.',
  'fetch.challengePauseAfter':
    'After this many refusals in a row the site is paused completely until you resume it on the page. Lower = stops sooner; higher = keeps trying longer.',
  'fetch.slowDownPercent':
    'While more than this share of recent Amazon requests were refused, Amazon is asked 1.5 times more slowly; it returns to its normal pace by itself when refusals drop.',
  'fetch.slowDownWindow': 'How many of the most recent Amazon requests that share is counted over.',
  'fetch.retrySeconds':
    'A request that failed for an ordinary reason (network trouble, a busy site) is tried again after this long, doubling each time.',
  'fetch.maxAttempts':
    'After this many failed tries a request is marked as given up (it can be asked again later), so one broken page can’t hold up the run.',
  'fetch.requestTimeoutSeconds':
    'How long the helper that fetches web pages waits for one page before counting it as failed.',
  'fetch.ndlNamesPerQuery':
    'How many author names are sent to Japan’s national library in one question. More names = fewer questions, but each answer is bigger.',
  'fetch.ndlOutageStartJst':
    'Japan’s national library service goes down for maintenance every night; no questions are sent to it from this time (Japan time).',
  'fetch.ndlOutageMinutes': 'How long that nightly break is. 0 switches the break off.',
  'fetch.nativelyRereadDays':
    'Natively’s full list of books is downloaded again once it is this old, to pick up newly added books.',
  'fetch.smallCoverPx':
    'When the cover inside a book file is shorter than this on its longer side, the cleanup looks for a bigger cover picture in the store. Raise it to replace more covers with store pictures.',
  'fetch.bookmeterAuthorPages':
    'When looking for a book’s Bookmeter page among an author’s books, at most this many pages of the author’s list are read. More pages find more books of very prolific authors but mean more requests.',
  'fetch.bookmeterReaskDays':
    'A book whose Bookmeter search found nothing is searched again once that answer is this old, in case the book has been added there since. 0 never asks again.',
  'fetch.bookmeterReaskAnswersMinutes':
    'How often the answers to those repeat searches are processed. 0 processes each answer the moment it arrives.',
  'fetch.bookmeterReaskHold':
    'On: Bookmeter links found by the very first repeat search wait, unwritten, until you switch this off. Either way a link is written by itself only when it is proven to be the book’s own; any other waits for your review.',
  'audiobooks.onlineRuntimeMinutes':
    'A store’s record counts as your recording only if its running time is within this many minutes of your file’s. Higher accepts more matches but risks picking a different edition.',
  'audiobooks.onlineTitleScore':
    'How alike your file’s title and the store’s title must be (1 = identical). Lower accepts looser matches.',
  'audiobooks.onlineTitleMinChars':
    'A short title found inside a longer store title only counts as a match when the short one has at least this many characters, so a word like "audio" doesn’t match everything.',
  'audiobooks.onlineTitleMinShare':
    '…and when it makes up at least this share of the longer title.',
  'audiobooks.onlineSearchProducts':
    'How many of the top Audible search results are opened and read for each search. More finds harder cases but means more requests.',
  'audiobooks.onlineStorePages':
    'The same for the two Japanese audiobook stores: how many promising results per search are opened.',
  'audiobooks.onlineOpeningSeconds':
    'When two editions differ only by narrator, the start of your recording is compared with the store’s sample clip; this is how many seconds of the opening are meant to be used.',
  'audiobooks.noStoreRecordFolders':
    'Folders whose recordings are never sold in a store (radio bonus clips). Nothing in them is looked up online, which saves pointless searches.',
  'ai.labeledOnly':
    'On: the models are asked only about the small set of test books whose right answers are known, and every other book is decided by the fixed rules alone. Use it for a cheap trial before paying for the whole library.',
  'ai.booksArrivalsDesign':
    'How thoroughly the daily run’s new books are checked. E: two cheaper models only. F: two stronger models re-check only values left unconfirmed. J: the stronger models re-check what the first two decided or guessed (most thorough, costs the most per book).',
  'ai.arrivalsDesign': 'The same choice for the daily run’s new audiobooks.',
  'ai.upgradeIncludeDecided':
    'Off (recommended): if you later run the stronger models over the whole audiobook library, books already checked that thoroughly are skipped. On: they are asked about again, which costs more for no expected gain.',
  'models.audio5.primary':
    'One of the two models that read every audiobook’s evidence. A value is confirmed when the rules are sure or both models agree.',
  'models.audio5.secondary':
    'The other of the two. Where they disagree, this model’s answer is kept as the best guess and marked unconfirmed.',
  'models.audio5.upgradePrimary':
    'One of two stronger (dearer) models that re-check the daily run’s new audiobooks; a value both agree on is confirmed.',
  'models.audio5.upgradeSecondary': 'The other stronger model for new audiobooks.',
  'models.stage4.primary':
    'One of the two models that read what the websites said about every book (title, authors, series…). A value is confirmed when the rules are sure or both agree.',
  'models.stage4.secondary':
    'The other of the two; on a disagreement its answer is kept as an unconfirmed best guess.',
  'models.stage5.primary':
    'One of two models that suggest genres and tags for every book. A genre or tag is applied only when both suggest it.',
  'models.stage5.secondary': 'The other of the two.',
  'models.stage4.upgradePrimary':
    'One of two stronger models that look again at values left open or only guessed, for the daily run’s new books only.',
  'models.stage4.upgradeSecondary': 'The other stronger model for new books.',
  'models.stage5.upgradePrimary':
    'For the daily run’s new books these two models suggest the genres and tags instead of the library’s pair; a term is applied only when both give it.',
  'models.stage5.upgradeSecondary': 'The other of that pair.',
  'models.audience.primary':
    'One of the two models that judge whom a new light novel is for. The lookup was tested with claude-sonnet-5-5 and gpt-6.1-sol; how often another model is right was never measured.',
  'models.audience.secondary': 'The other of the two.',
  'gate.defaultPercent':
    'Before a kind of value (authors, series…) is written to your library, the cleanup’s answers for the test books with known right answers must be right at least this often; otherwise that kind of value is paused. Higher is stricter.',
  'gate.fieldPercent.title':
    'A separate bar for titles taken from the book files. Empty uses the bar above.',
  'gate.marginPoints':
    'Titles from the files are only written if, on the test books, they are right this many percentage points more often than the titles Calibre has now. It stops the cleanup replacing titles for little gain.',
  'gate.minBooks':
    'A group with fewer test books than this is shown but not judged, because a handful of books proves nothing either way.',
  reviewAlarmPercent:
    'If the whole library sends noticeably more books "to review" for a field than the test books did (by more than this many points), that field is paused: the test books were probably not typical.',
  libraryChangedPausePercent:
    'If more than this share of the books about to be written were changed in Calibre since the cleanup looked at them, it pauses instead of skipping them one by one, because something else is editing the library.',
  failedPausePercent:
    'A few failed books in a batch are listed and the run goes on; above this share the run pauses. 0 pauses on any single failure.',
  'gate.labeledBooksFile':
    'Where the list of test books with known right answers is kept. Leave empty unless you moved the file.',
  'covers.maxMb':
    'A cover picture up to this size is given to Calibre as it is; a bigger one is saved again as a smaller JPEG first.',
  'covers.maxSide':
    'Covers longer than this on their longest side are shrunk to it before they go to Calibre.',
  'covers.sameDistance':
    'How different two cover pictures may look and still count as the same picture (0 = identical). Higher treats more covers as the same.',
  'covers.largerPercent':
    'The cover inside the book file counts as "larger" than Calibre’s only when its longest side is at least this much bigger, so tiny differences don’t swap covers.',
  'covers.blankEntropy':
    'A page with almost no detail (a blank or near-blank page; "entropy" is a measure of how much detail a picture has) is never used as a cover. Raise it if blank pages still slip through.',
  'duplicates.bothWays':
    'Two book files count as the same text when each contains at least this share of the other’s text (0.8 = 80 %). Lower finds more duplicates but risks treating different books as one.',
  'duplicates.bothWaysWords':
    'The same line for English libraries, which compare by words and need a stricter value.',
  'duplicates.superset':
    'When one copy contains at least this share of the other’s text but not the other way round, the fuller copy "holds" the other (for example a complete edition and a sample).',
  'duplicates.reviewFloor':
    'Two files sharing less than this are simply different books. Between this and the lines above they go to your review.',
  'duplicates.spreadKeepBoth':
    'When one copy has extra text scattered inside the chapters (a revised edition) of at least this share, both copies are kept. While this is empty, every such pair goes to review.',
  'duplicates.spreadIgnore':
    'Extra text below this share is ignored (small corrections). Between the two values the pair goes to review as "close to the limit".',
  'duplicates.imageOnlyMaxChars':
    'A book with less text than this is treated as a picture book (manga, artbooks) and compared by its pictures instead of its text.',
  'duplicates.imageOnlyMaxWords': 'The same line for English libraries, counted in words.',
  'duplicates.imageMatchDistance':
    'How different two pictures inside books may look and still count as the same picture when copies are compared.',
  'duplicates.commonWindowBooks':
    'A passage that appears in more books than this (copyright notices, publisher adverts) is ignored, so it can’t make unrelated books look alike.',
  'gate.duplicatePairsFile':
    'Where the list of test pairs of book copies with known right answers is kept. Leave empty unless you moved it.',
  'audiobooks.decodeSeconds':
    'Each audio file is test-played for this many seconds at its start and its end to see that it really plays; a file that doesn’t is flagged. More seconds = a more thorough but slower check.',
  'audiobooks.copyHintMinMinutes':
    'Several files in one folder look like copies of the same book (not chapters) when each is at least this long…',
  'audiobooks.fullBookMinutes':
    'When a folder holds several files that are each at least this long, each file is treated as its own book instead of one part of a book.',
  'audiobooks.copyHintPercent':
    '…and their lengths are within this share of the longest. Otherwise they are treated as parts of one book.',
  'audiobooks.dupSameScore':
    'Two audiobook copies are compared by listening to a few short stretches; they count as the same recording when every stretch is at least this alike (1 = identical). Lower risks calling two different narrations the same.',
  'audiobooks.dupWindowSeconds': 'How long each of those compared stretches is.',
  'audiobooks.dupShiftSeconds':
    'One copy may start or end this much earlier or later than the other (an added jingle, trimmed silence) and still be lined up.',
  'audiobooks.dupMiddleSearchMinutes':
    'How far around the middle of the other copy the comparison searches for the matching stretch.',
  'audiobooks.dupCandidatePercent':
    'Two audiobooks with the same title and volume are only compared when their lengths differ by no more than this; a bigger gap means a different edition.',
  'audiobooks.dupAsinToleranceSeconds':
    'Two copies carrying the same Audible product number (ASIN) count as the same recording when their lengths are this close.',
  'audiobooks.dupLengthEqualSeconds':
    'Lengths this close are treated as equal when picking the best copy.',
  'audiobooks.dupIncompleteSeconds':
    'A copy shorter than its twin by more than this is considered cut off and loses to the longer one.',
  'audiobooks.dupBitrateMarginPercent':
    'Sound-quality numbers (bitrates) within this share count as equal, so a trivially higher number doesn’t decide which copy is best.',
  'audiobooks.dupChapterToleranceSeconds':
    'Chapter marks this close in two copies count as the same chapters.',
  'audiobooks.dupClipSeconds':
    'How long the listening clips are when you compare two copies yourself on the review page.',
  'audiobooks.dupBrandingMaxSeconds':
    'Extra audio no longer than this at the very start or end of a copy may be Audible’s "This is Audible" jingle rather than book content.',
  'audiobooks.dupBrandingScore':
    'That extra audio only counts as the jingle when it sounds this alike to the same extra bit on other books.',
  'audiobooks.dupNoticeableErrors':
    'A copy counts as damaged when playing it all the way through reports more broken spots than this (a few at the very start or end can’t be heard). Damaged copies lose to clean ones.',
  'audiobooks.multiNarratorMin':
    'An audiobook gets the "several narrators" tag when its store record lists at least this many narrators.',
  'gate.audiobookMetaPercent':
    'The audiobook version of the first bar: each kind of value the cleanup decides by itself must be right this often on the test audiobooks, or the run stops.',
  'gate.audiobookPairsFile':
    'Where the list of test audiobooks with known right answers is kept. Leave empty unless you moved it.',
  'pacing.readMbPerSecond':
    'The fastest the cleanup reads book files from disk. Lower it if other programs get slow while it runs; 0 removes the limit.',
  'pacing.itemDelaySeconds':
    'A rest the helper that writes to Calibre takes after each book. 0 is fastest; a small pause gives Calibre air if it struggles.',
  'pacing.batchSize':
    'How many books are changed in one batch. Each batch is checked before and after and can be undone as a whole, so smaller batches mean smaller steps.',
  'pacing.maxBatchPercent':
    'A batch never touches more than this share of the library, whatever the number above says. It keeps any single step small compared with the whole library.',
  'pacing.lookupChunk':
    'How many books the helper asks Calibre about in one question when it checks them before and after writing.',
  'pacing.checkFilesAtOnce':
    'How many books are checked at the same time for "has this file changed since it was last read". More is much faster on a network drive; changed files are still read one at a time.',
  'pacing.pauseAtLagMs':
    'While the server is this slow to respond, the daily run pauses its heavy reading of picture books so the reader stays usable. 0 never pauses.',
  'duplicates.textWorkers':
    'How many books have their text read at once when copies are compared. More is faster but uses more memory and disk.',
  'duplicates.textTimeoutSeconds':
    'Reading one book’s text is given up after this long, so one broken file can’t hang the run.',
  'audiobooks.readMbPerSecond':
    'The fastest audio files are read when the cleanup works out which files are identical. 0 = no limit.',
  'audiobooks.healthWorkers':
    'How many audio files are test-played at once. More is faster but busier on the disk.',
  'audiobooks.toolTimeoutSeconds':
    'The least time one audio check may take before it is stopped (long files get more automatically).',
  'audiobooks.dupFingerprintWorkers':
    'How many short stretches are listened to at once when copies are compared.',
  'audiobooks.dupDecodeWorkers':
    'How many whole audiobooks are played through at once to look for damage. This is the heaviest audiobook job, so keep it low.',
  'disk.trashKeepDays':
    'Books the cleanup removed sit in Calibre’s trash for this many days, then they are deleted for good. Until then a removal can be undone. Calibre itself empties its trash after 14 days.',
  'disk.quarantineKeepDays':
    'The cleanup keeps safety copies of what each batch removed; they are deleted this many days after the batch finished. After that, Undo only works while Calibre’s trash still has the book.',
  'disk.trashListHours':
    'How often the cleanup re-reads what is in the trash (and in the safety copies) and how big it is, to find new removals.',
  'disk.pool':
    'The name of the storage drive the deleted folders are on (ZFS is the drive’s file system; a "pool" is its name for a drive). The cleanup watches this drive to see when it has finished the last deletion; with a wrong name nothing is deleted at all.',
  'disk.deleteBatchGb':
    'Big deletions go in pieces of at most this size, because deleting a lot at once froze the whole storage box once. Smaller is gentler and slower.',
  'disk.slowSyncSeconds':
    'If the drive takes longer than this to finish saving, deleting waits until it is quick again.',
  'disk.commitGroups':
    'After each piece, the drive must complete this many of its own save rounds before the next piece is deleted. Higher is more cautious.'
};

/** What a setting does ('' when it has no line). */
export const help = (key: string): string => HELP[key] ?? '';
