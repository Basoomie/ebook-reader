/**
 * One pipeline (the user's plan, approved 2026-12-13; decisions.md "One pipeline for new books"):
 * a fix lives in exactly one place, the step every book goes through. That step runs on new books
 * in the daily new-arrivals run and on the whole library on request or when its rules change.
 *
 * This is the list of every stage, card, one-time pass and command line repair of the Calibre
 * cleanup, each with how a book the daily run adds gets it. `tests/pipeline-steps.test.ts` reads
 * the code (the service's round, every pass with a "Look again", stage 4's one-time passes, the
 * `cli cleanup` commands, the run's phases) and fails when something there is not on this list,
 * and when the gaps (`daily.kind` 'gap' or `checked` false) are not exactly the ones the test
 * names: a new fix that the daily run does not call fails the test.
 *
 * Nothing here runs anything: the list describes the code and is checked against it.
 */

/** The work package (P1-P5) that closes a gap. */
export type PipelinePackage = 'P1' | 'P2' | 'P3' | 'P4' | 'P5';

/** How a book the daily new-arrivals run adds gets the step. */
export type DailyCall =
  /** A phase of the run itself (arrivals/run.ts `PHASES`). */
  | { kind: 'run-phase'; phases: string[] }
  /** The step's own loop in the service's round takes new books in by itself, with no "Look again". */
  | { kind: 'continuous'; how: string }
  /** The normal lookup or decision of a run's book already does what the one-time pass did. */
  | { kind: 'in-step'; how: string }
  /** The cause is stopped at the source: a new book cannot need the repair. */
  | { kind: 'source-fixed'; how: string }
  /** Not a change to a book's data (upkeep, a tool, a status). */
  | { kind: 'not-book-data'; why: string }
  /** The daily run does not call it: books added later never get it. */
  | { kind: 'gap'; package: PipelinePackage; missing: string };

export interface PipelineStep {
  id: string;
  /** The words the user sees (the card's or stage's name), or a plain description. */
  name: string;
  fixes: string;
  /** Source files under src/cleanup (or src/) that hold the step. */
  files: string[];
  /** The service's round method that runs it (cleanup-service.ts `round`). */
  loop?: string;
  /** Its key in stage 4's progress when it is a one-time pass (`oneTimePassesDone`). */
  oneTime?: string;
  /** Its `cli cleanup` command. */
  cli?: string;
  daily: DailyCall;
  /** The whole-library run: the action that exists today, or null when there is none. */
  whole: string | null;
  /**
   * Whether `daily` was read in the code for this list (true), or rests on a report nobody
   * re-read (false: counted as a gap of its package until it is read and proven).
   */
  checked: boolean;
  /** The package that reads and proves an unchecked claim. */
  verifyIn?: PipelinePackage;
}

export const PIPELINE_STEPS: PipelineStep[] = [
  // ------------------------------------------------------------------ the run and the stages
  {
    id: 'arrivals',
    name: 'New arrivals (books)',
    fixes: 'Takes a new book in and runs the steps below on it.',
    files: ['arrivals/run.ts'],
    loop: 'runArrivals',
    daily: {
      kind: 'run-phase',
      phases: [
        'scan',
        'archives',
        'convert',
        'identify',
        'compare',
        'confirm',
        'plan',
        'add',
        'index',
        'language',
        'check',
        'report',
        'done',
      ],
    },
    whole: null,
    checked: true,
  },
  {
    id: 'stage1',
    name: 'Stage 1: identical files',
    fixes: 'A copy identical to a library book is not kept twice.',
    files: ['stage1.ts'],
    loop: 'round1',
    daily: { kind: 'run-phase', phases: ['stage1', 'removals'] },
    whole: 'Run the analysis again',
    checked: true,
  },
  {
    id: 'stage2',
    name: 'Stage 2: the file’s own details',
    fixes: 'Title, authors, publisher, language, ids and cover from the book’s own file.',
    files: ['stage2.ts', 'stage2-rules.ts'],
    loop: 'round2',
    daily: { kind: 'run-phase', phases: ['stage2', 'write2'] },
    whole: 'Run the analysis again',
    checked: true,
  },
  {
    id: 'stage3',
    name: 'Stage 3: the same book twice',
    fixes: 'The same text or the same pages under two records.',
    files: ['stage3.ts', 'stage3-pictures.ts', 'arrivals/pictures.ts'],
    loop: 'round3',
    daily: { kind: 'run-phase', phases: ['stage3', 'removals'] },
    whole: 'Run the analysis again',
    checked: true,
  },
  {
    id: 'stage4',
    name: 'Stage 4: online sources and the AI check',
    fixes: 'Title, authors, illustrator, series and number, description, store ids.',
    files: [
      'stage4/analysis.ts',
      'stage4/ai-step.ts',
      'arrivals/stage4-ai.ts',
      'stage4/arrival-isbns.ts',
    ],
    loop: 'round4',
    daily: { kind: 'run-phase', phases: ['stage4', 'ai', 'write4'] },
    whole: 'Decided again by a rules deploy (STAGE4_RULES_VERSION)',
    checked: true,
  },
  {
    id: 'stage5',
    name: 'Stage 5: genres and tags',
    fixes: 'Genres, subjects, tags and the format tag.',
    files: ['stage5/step.ts', 'arrivals/stage5-pass.ts'],
    loop: 'round5',
    daily: { kind: 'run-phase', phases: ['stage5', 'write5'] },
    whole: 'Decided again by a rules deploy (STAGE5_RULES_VERSION)',
    checked: true,
  },

  // ------------------------------------------------------------------ cards that run by themselves
  {
    id: 'inherit',
    name: 'Replaced books',
    fixes: 'A new copy kept over a library book gets the values the old record had.',
    files: ['inherit/pass.ts', 'inherit/rules.ts', 'inherit/google.ts'],
    loop: 'runInherit',
    daily: { kind: 'run-phase', phases: ['inherit'] },
    whole: null,
    checked: true,
  },
  {
    id: 'series-pairs',
    name: 'Series under two names',
    fixes: 'One series held under a short and a full name.',
    files: ['series-pairs/pass.ts'],
    loop: 'runSeriesPairs',
    daily: {
      kind: 'continuous',
      how: 'a finished run starts again when the library holds a pair it never saw (step: newPairs)',
    },
    whole: 'Look again from the start',
    checked: true,
  },
  {
    id: 'placeholders',
    name: 'Converted books’ titles and covers',
    fixes: 'Calibre’s placeholder title, language and cover written over a converted book’s own.',
    files: ['placeholders/pass.ts', 'arrivals/converted-books.ts'],
    loop: 'runPlaceholders',
    daily: {
      kind: 'source-fixed',
      how: 'stages 2 and 4 read no placeholder values (blankFileFacts, blankRefFile); the pass still looks at every new conversion (pending)',
    },
    whole: null,
    checked: true,
  },
  {
    id: 'epub-follow',
    name: 'The EPUB files follow Calibre',
    fixes: 'A converted book’s EPUB carries Calibre’s title, authors and cover.',
    files: ['epub-follow/follow.ts'],
    loop: 'runEpubFollow',
    daily: {
      kind: 'continuous',
      how: 'its list of converted books is rebuilt at every look (books)',
    },
    whole: null,
    checked: true,
  },
  {
    id: 'formats',
    name: 'Books without an EPUB',
    fixes: 'A book with no EPUB gets one converted from its own file.',
    files: ['formats/pass.ts'],
    loop: 'runFormats',
    daily: {
      kind: 'continuous',
      how: 'a finished run takes in books a newer snapshot brings (hasNewBooks)',
    },
    whole: 'Look again from the start',
    checked: true,
  },
  {
    id: 'move',
    name: 'Manga moved to the manga library',
    fixes: 'A manga in the text library is moved to the manga library.',
    files: ['move/pass.ts'],
    loop: 'runMove',
    daily: { kind: 'run-phase', phases: ['move'] },
    whole: 'Look again from the start',
    checked: true,
  },
  {
    id: 'lang-move',
    name: 'Books moved to their language’s library',
    fixes: 'A book in another language is moved to that language’s library.',
    files: ['move/lang-pass.ts'],
    loop: 'runLangMove',
    daily: { kind: 'run-phase', phases: ['langmove'] },
    whole: 'Look again from the start',
    checked: true,
  },

  // ------------------------------------------------------------------ cards the daily run does not call
  {
    id: 'wrong-volume',
    name: 'Ids of another volume',
    fixes:
      'An ISBN, Amazon, Natively or BOOK☆WALKER id whose own record is another volume or the other kind of edition.',
    files: ['wrong-volume/pass.ts'],
    loop: 'runWrongVolume',
    // P1: the card's own pass over the run's books (`scoped`, its rows under '<library>#new'),
    // after the run's writes are in the index; before the stage-4 write the ISBNs the run would
    // add are asked of openBD (stage4/arrival-isbns.ts). Writes only under approved rules.
    daily: { kind: 'run-phase', phases: ['ids'] },
    whole: 'Look again from the start',
    checked: true,
  },
  {
    id: 'shared-ids',
    name: 'Ids on several books',
    fixes: 'One store id on two books that are not the same book.',
    files: ['shared-ids/pass.ts'],
    loop: 'runSharedIds',
    // P1: the card's own pass over the ids of the run's books (`scoped`), after Ids of another
    // volume. Writes only under approved rules; its list of two editions stays the user's.
    daily: { kind: 'run-phase', phases: ['ids'] },
    whole: 'Look again from the start',
    checked: true,
  },
  {
    id: 'link-discovery',
    name: 'More direct links',
    fixes: 'A store link the book’s other records or its series lead to.',
    files: ['stage4/link-discovery.ts'],
    loop: 'runLinks',
    // One pipeline P2: its daily pass (the card's own code over the run's books and their
    // series), after the id cards. Writes only under approved rules.
    daily: { kind: 'run-phase', phases: ['ids'] },
    whole: 'Look again from the start',
    checked: true,
  },
  {
    id: 'series-links',
    name: 'Store links in a series',
    fixes: 'A book missing a kind of store link its series-mates have.',
    files: ['series-links/pass.ts'],
    loop: 'runSeriesLinks',
    // One pipeline P2: its daily pass (the card's own code over the run's books and their
    // series), after the id cards. Writes only under approved rules.
    daily: { kind: 'run-phase', phases: ['ids'] },
    whole: 'Look again from the start',
    checked: true,
  },
  {
    id: 'bookmeter-more',
    name: 'More Bookmeter matches',
    fixes:
      'A Bookmeter link for a book stage 4’s first search did not match (second search, the AI on near misses).',
    files: ['stage4/bookmeter-more.ts', 'stage4/bookmeter-proof.ts', 'stage4/bookmeter-plain.ts'],
    loop: 'runBookmeter',
    daily: {
      kind: 'gap',
      package: 'P2',
      missing:
        'the daily run hands its books to the card’s daily pass: a near miss its listing’s own store list proves (bookmeter-proof.ts, measured none wrong) and a listed match of the book’s own title, number, author and form (bookmeter-plain.ts, measured none wrong) are written while the card is On; every other match is listed, not written (the card’s first run allowed 1 wrong in 50; its "Look again from the start" writes only what the daily pass would)',
    },
    whole: 'Look again from the start',
    checked: true,
  },
  {
    id: 'bookmeter-listing',
    name: 'Bookmeter links',
    fixes: 'The saved Bookmeter link goes to the listing readers use.',
    files: ['stage4/bookmeter-listing.ts'],
    loop: 'runListings',
    // One pipeline P3: the run's phase `ids` hands its books to the card's daily pass, which
    // reads their authors' pages beside the run and writes only under approved rules.
    daily: { kind: 'run-phase', phases: ['ids'] },
    whole: 'Look again from the start',
    checked: true,
  },
  {
    id: 'rdb-series',
    name: 'Series from RanobeDB',
    fixes: 'A book’s series and number follow RanobeDB’s list of the series.',
    files: ['rdb-series/pass.ts'],
    loop: 'runRdbSeries',
    // One pipeline P3: its daily pass (the card's own steps; changes for the run's books only),
    // after the link cards. Writes only under approved rules.
    daily: { kind: 'run-phase', phases: ['ids'] },
    whole: 'Look again from the start',
    checked: true,
  },

  // ------------------------------------------------------------------ stage 4's one-time passes
  {
    id: 'one-time:text-pages',
    name: 'Stage 4: a text book’s BOOK☆WALKER page that is another book',
    fixes: 'The page is set aside and the fields it fed are held for review.',
    files: ['stage4/analysis.ts'],
    oneTime: 'textPages',
    daily: {
      kind: 'in-step',
      how: 'a run’s stage 4 passes its own proposed books through the pass’s per-book code (arrivalStep, arrivalTextPagesPass → textPagesBook)',
    },
    whole: 'TEXT_PAGES_VERSION',
    checked: true,
  },
  {
    id: 'one-time:error-read',
    name: 'Stage 4: books whose file could not be read',
    fixes: 'A book left unread is read again at its current path.',
    files: ['stage4/analysis.ts'],
    oneTime: 'errorRead',
    daily: {
      kind: 'in-step',
      how: 'a run reads its failed reads again before it ends (arrivalFailedReads); the library’s analysis reads a failed book again when Calibre holds it at another path (failedReadsMoved)',
    },
    whole: 'ERROR_READ_VERSION',
    checked: true,
  },
  {
    id: 'one-time:ndl-roles',
    name: 'Stage 4: manga credits from NDL Search',
    fixes: 'A manga credited only 「著」 gets its credits from NDL’s record.',
    files: ['stage4/analysis.ts', 'stage4/ndl-credits.ts'],
    oneTime: 'ndlRoles',
    daily: {
      kind: 'in-step',
      how: 'a run’s lookups ask NDL themselves (afterCore; arrivalView’s note)',
    },
    whole: 'NDL_ROLES_VERSION',
    checked: true,
  },
  {
    id: 'one-time:repick',
    name: 'Stage 4: the pick among stored store records',
    fixes: 'A record picked by older rules is picked again.',
    files: ['stage4/analysis.ts'],
    oneTime: 'repick',
    daily: {
      kind: 'in-step',
      how: 'a run’s lookup picks with today’s rules (pick.ts, closeTitles); the pass’s set-aside of a manga’s page that is clearly another book finds none among the 492 run-added manga holding a page (both libraries, the 2026-12-16 copy)',
    },
    whole: 'REPICK_VERSION',
    checked: true,
  },
  {
    id: 'one-time:readings',
    name: 'Stage 4: author readings without NDL’s notes',
    fixes: 'A reading stored with NDL’s note is stored clean.',
    files: ['stage4/analysis.ts'],
    oneTime: 'readingNotes',
    daily: {
      kind: 'in-step',
      how: 'every reading is read by ndlNameReading (store-links.ts), the only reader of NDL’s rows',
    },
    whole: 'READINGS_VERSION',
    checked: true,
  },
  {
    id: 'one-time:title-fit',
    name: 'Stage 4: titles too long for a Calibre folder',
    fixes: 'A held long title is fitted.',
    files: ['stage4/analysis.ts', 'title-fit.ts'],
    oneTime: 'titleFit',
    daily: {
      kind: 'in-step',
      how: 'proposalsFor fits every title it proposes (fitTitle), a run’s too',
    },
    whole: 'TITLE_FIT_VERSION',
    checked: true,
  },
  {
    id: 'one-time:reread',
    name: 'Stage 4: files first read with no text',
    fixes: 'A file an older reader found empty is read again.',
    files: ['stage4/analysis.ts'],
    oneTime: 'reread',
    daily: {
      kind: 'in-step',
      how: 'a run reads its books with readBook → readRefEpub, the reader the pass read again with',
    },
    whole: 'REREAD_VERSION',
    checked: true,
  },
  {
    id: 'one-time:bookmeter-editions',
    name: 'Stage 4: Bookmeter’s edition check',
    fixes: 'A Bookmeter match of another edition is not taken.',
    files: ['stage4/analysis.ts', 'stage4/store-links.ts'],
    oneTime: 'bookmeterEditions',
    daily: {
      kind: 'in-step',
      how: 'acceptBookmeter judges every hit with editionNotes (store-links.ts), in a run’s lookups too',
    },
    whole: null,
    checked: true,
  },

  // ------------------------------------------------------------------ gaps inside the run's own steps
  {
    id: 'gap:series-holds',
    name: 'Stage 4 for a run: two books on one number, a series split by spelling',
    fixes: 'An automatic series change that would collide or split is held for review.',
    files: ['stage4/ai-step.ts', 'arrivals/stage4-ai.ts'],
    daily: {
      kind: 'in-step',
      how: 'the run holds its own automatic series changes after its series phase (ArrivalStage4Ai.holdSeries): a number another book keeps unless the two are the same volume, and a second spelling of a series',
    },
    whole: 'Decided again by a rules deploy',
    checked: true,
  },
  {
    id: 'gap:ready-books',
    name: 'Stage 4: a run’s books left "ready"',
    fixes:
      'Books looked up by a run but left out of every later decision and card (608 on 2026-12-13).',
    files: ['stage4/analysis.ts', 'stage4/ai-step.ts'],
    daily: {
      kind: 'continuous',
      how: 'the library’s analysis takes a finished run’s books that are read, waiting or ready into itself and proposes them (adoptRunBooks; the cause: a one-time pass reopened them and the lookups propose only the analysis’s own books)',
    },
    whole: null,
    checked: true,
  },
  {
    id: 'stage4:bookmeter-reask',
    name: 'Stage 4: 読書メーター asked again for books without a link',
    fixes:
      'A stored title search that found no match is asked again (Bookmeter answers the same search differently over time); a match proven the book’s (reaskProven) is proposed as a fresh lookup would, any other waits for a review (POST /cleanup/stages/4/bookmeter-reask/review).',
    files: ['stage4/bookmeter-reask.ts', 'stage4/analysis.ts'],
    daily: {
      kind: 'continuous',
      how: 'the library’s analysis looks at its proposed books once a day (reaskStep) and asks again each one without a Bookmeter id whose answer is fetch.bookmeterReaskDays old; books a run added and kept in its own analysis are not asked again (their search was asked when they arrived)',
    },
    whole: 'The first look after the deploy (every answer stored before it, held)',
    cli: 'reask-review',
    checked: true,
  },
  {
    id: 'one-time:converted-lookups',
    name: 'Stage 4: converted books a run added, after a rules change',
    fixes:
      'A rules deploy decides them again like other books; one looked up under the converter’s title ("in") is looked up again under its own first.',
    files: ['stage4/analysis.ts', 'stage4/ai-step.ts', 'arrivals/converted-books.ts'],
    oneTime: 'convertedLookups',
    daily: {
      kind: 'in-step',
      how: 'a run looks a converted book up under Calibre’s title (blankRefFile leaves the converter’s out), and books(withArrivals) decides it again with every other book (placeholderLookups holds one out until it is looked up again)',
    },
    whole: 'CONVERTED_LOOKUPS_VERSION',
    checked: true,
  },
  {
    id: 'one-time:moved-books',
    name: 'Stage 4: books moved from another library, after a rules change',
    fixes:
      'A moved book kept the old library’s analysis id, so the new library’s re-decides left it out (371 in manga-library).',
    files: ['stage4/analysis.ts', 'move/rekey.ts'],
    oneTime: 'movedBooks',
    daily: {
      kind: 'in-step',
      how: 'a move gives the book’s stage-4 record the new library’s analysis id (rekeyCleanupState), a move back the old one’s',
    },
    whole: 'MOVED_BOOKS_VERSION',
    checked: true,
  },
  {
    id: 'gap:hand-pictures',
    name: 'Stage 3: picture books added by hand',
    fixes: 'A picture book added in Calibre is compared by its pages.',
    files: ['arrivals/run.ts'],
    daily: {
      kind: 'in-step',
      how: 'the run’s stage 3 compares a hand-added picture book by its pages (handPictures → matchNewPictures)',
    },
    whole: 'PICTURES_VERSION',
    checked: true,
  },
  {
    id: 'gap:stage3-rules',
    name: 'Stage 3: pairs with a run’s books, after a rules change',
    fixes: 'A rules change judges them again.',
    files: ['stage3.ts', 'arrivals/stage-passes.ts'],
    loop: 'round3',
    daily: {
      kind: 'continuous',
      how: 'once a run has finished, stage 3’s finished analysis takes in the books after the last one it took in with its own steps (pairs with a new book only), so they are stage-3 pairs (step: takeInNewBooks)',
    },
    whole: 'Run the analysis again',
    checked: true,
  },
  {
    id: 'gap:marks',
    name: 'Stage 5: workflow tags recorded before removal',
    fixes: 'A workflow tag taken off a new book is recorded first.',
    files: ['stage5/step.ts', 'arrivals/stage5-pass.ts'],
    daily: {
      kind: 'in-step',
      how: 'the run’s stage 5 records its books’ marks before it proposes their tags (ArrivalStage5 propose → recordMarks)',
    },
    whole: null,
    checked: true,
  },

  // ------------------------------------------------------------------ command line
  {
    id: 'cli:stale-writes',
    name: 'cli cleanup stale-writes',
    fixes: 'A write made on a stale base (an older decision over a newer one).',
    files: ['stale-writes.ts', 'stage2-batches.ts'],
    cli: 'stale-writes',
    daily: {
      kind: 'source-fixed',
      how: 'a field write accepts only its own stage’s value as its base (matchingOld; CLAUDE.md’s rule)',
    },
    whole: 'cli cleanup stale-writes',
    checked: true,
  },
  {
    id: 'cli:data-repair',
    name: 'cli cleanup data-repair',
    fixes:
      'Another book’s or edition’s ids and publishers already in Calibre, from a reviewed list with proof per value (written by the round as stage 2’s changes, with Undo).',
    files: ['data-repair.ts'],
    loop: 'runDataRepair',
    cli: 'data-repair',
    daily: {
      kind: 'source-fixed',
      how: 'stage 4 never adds a value another book holds, another volume’s or edition’s record, or one an applied change took off (proposals.ts: heldElsewhere, otherVolume, takenOff); the loop writes only a list proposed by the cli',
    },
    whole: 'cli cleanup data-repair <list.tsv> --propose',
    checked: true,
  },
  {
    id: 'cli:picture-labels',
    name: 'cli cleanup picture-labels',
    fixes:
      'A picture book outside the manga library whose pages were looked at gets the format label found right (マンガ or 画像のみ), from a reviewed list; stage 5 writes it as its own change.',
    files: ['stage5/checked-pictures.ts', 'stage5/hold.ts'],
    cli: 'picture-labels',
    daily: {
      kind: 'in-step',
      how: 'a manga a run adds from a manga folder gets マンガ by the three facts (stage5/arrival-manga.ts); any other picture book outside the manga library stays held, as before, until its pages are looked at and it is listed (no rule tells a comic from a novel’s scan), and opens in the picture reader either way',
    },
    whole: 'cli cleanup picture-labels <list>',
    checked: true,
  },
  {
    id: 'cli:arrivals-continue',
    name: 'cli cleanup arrivals-continue',
    fixes: 'A run cut before stage 4 read its books is taken up again.',
    files: ['arrivals/run.ts'],
    cli: 'arrivals-continue',
    daily: {
      kind: 'continuous',
      how: 'the library’s analysis reads the books of a finished On run that stage 4 never read (readCutRunBooks) and takes up the ones it read but never proposed (adoptRunBooks)',
    },
    whole: null,
    checked: true,
  },
  {
    id: 'cli:status',
    name: 'cli cleanup status',
    fixes: '',
    files: ['../cli.ts'],
    cli: 'status',
    daily: { kind: 'not-book-data', why: 'prints the stages, batches and tokens' },
    whole: null,
    checked: true,
  },
  {
    id: 'cli:revoke',
    name: 'cli cleanup revoke',
    fixes: '',
    files: ['../cli.ts'],
    cli: 'revoke',
    daily: { kind: 'not-book-data', why: 'revokes a sidecar token' },
    whole: null,
    checked: true,
  },
  {
    id: 'cli:decide',
    name: 'cli cleanup decide 3',
    fixes: '',
    files: ['../cli.ts'],
    cli: 'decide',
    daily: { kind: 'not-book-data', why: 'records the user’s review decisions' },
    whole: null,
    checked: true,
  },
  {
    id: 'cli:resume',
    name: 'cli cleanup resume 3',
    fixes: '',
    files: ['../cli.ts'],
    cli: 'resume',
    daily: { kind: 'not-book-data', why: 'resumes a failed analysis' },
    whole: null,
    checked: true,
  },
  {
    id: 'cli:audio-dryrun',
    name: 'cli cleanup audio-dryrun',
    fixes: '',
    files: ['../cli.ts'],
    cli: 'audio-dryrun',
    daily: { kind: 'not-book-data', why: 'the audiobook cleanup’s dry run (another library kind)' },
    whole: null,
    checked: true,
  },
  {
    id: 'cli:audio-import-dryrun',
    name: 'cli cleanup audio-import-dryrun',
    fixes: '',
    files: ['../cli.ts'],
    cli: 'audio-import-dryrun',
    daily: { kind: 'not-book-data', why: 'the audiobook cleanup’s dry run (another library kind)' },
    whole: null,
    checked: true,
  },
  {
    id: 'cli:audio-inode-moves',
    name: 'cli cleanup audio-inode-moves',
    fixes: '',
    files: ['../cli.ts', 'audio/inode-moves.ts'],
    cli: 'audio-inode-moves',
    daily: { kind: 'not-book-data', why: 'loads a file journal for the audiobook cleanup' },
    whole: null,
    checked: true,
  },
];

/** The steps a book the daily run adds does not get today, or whose claim nobody proved yet. */
export function pipelineGaps(
  steps: PipelineStep[] = PIPELINE_STEPS,
): Record<PipelinePackage, string[]> {
  const out: Record<PipelinePackage, string[]> = { P1: [], P2: [], P3: [], P4: [], P5: [] };
  for (const s of steps) {
    if (s.daily.kind === 'gap') out[s.daily.package].push(s.id);
    else if (!s.checked) out[s.verifyIn ?? 'P4'].push(s.id);
  }
  for (const k of Object.keys(out) as PipelinePackage[]) out[k].sort();
  return out;
}
