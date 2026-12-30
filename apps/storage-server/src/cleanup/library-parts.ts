/**
 * Manga part B (manga-library.md, approved 2026-11-25): what the cleanup keeps per Calibre
 * library. Each library the cleanup works on has its own stage 1-5 analyses, stage 4's AI check,
 * stage 5, the one-time passes, and the in-memory state of their rounds (what is running, why a
 * stage waits, the status caches). The batches, the fetch queue, the disk lock, the AI runner,
 * the sidecar, the new arrivals, the move and the user's edits stay one for every library
 * (CleanupService): one writer at a time across all libraries.
 */
import type { Stage1Analysis } from './stage1';
import type { RereadBar } from './stage4/analysis';
import type { Stage2Analysis } from './stage2';
import type { Stage3Analysis } from './stage3';
import type { Stage4Analysis } from './stage4/analysis';
import type { Stage4Ai } from './stage4/ai-step';
import type { Stage5 } from './stage5/step';
import type { BookmeterMore } from './stage4/bookmeter-more';
import type { SeriesPairs } from './series-pairs/pass';
import type { LinkDiscovery } from './stage4/link-discovery';
import type { BookmeterListings } from './stage4/bookmeter-listing';
import type { FormatsPass } from './formats/pass';
import type { InheritPass } from './inherit/pass';
import type { PlaceholderPass } from './placeholders/pass';
import type { EpubFollow } from './epub-follow/follow';
import type { SharedIdsPass } from './shared-ids/pass';
import type { RdbSeriesPass } from './rdb-series/pass';
import type { SeriesLinksPass } from './series-links/pass';
import type { WrongVolumePass } from './wrong-volume/pass';
import type { EnStage4 } from './stage4/en/analysis';
import type { En4Ai } from './stage4/en/ai-step';
import type { En5 } from './stage5/en/step';
import type { En4Write } from './stage4/en/write';

type Cache = { at: number; value: unknown } | null;

export class LibraryParts {
  analysing: Promise<void> | null = null;
  analysing2: Promise<void> | null = null;
  analysing3: Promise<void> | null = null;
  analysing4: Promise<void> | null = null;
  analysing5: Promise<void> | null = null;
  /** Why stage 1 is not applying right now (not a pause; it clears by itself). */
  waiting: string | null = null;
  waiting2: string | null = null;
  waiting3: string | null = null;
  waiting4: string | null = null;
  waiting5: string | null = null;
  /**
   * The labels-only write (stage5/checked-pictures.ts): what the last plan in Preview found
   * nothing to write for (analysis, open label changes, pauses). No new plan while it is the same.
   */
  labelsOnlyIdle: string | null = null;
  bookmeterRunning: Promise<void> | null = null;
  /** More Bookmeter matches' daily pass (one pipeline P2): it lists, never writes. */
  bookmeterNew: BookmeterMore | null = null;
  bookmeterNewRunning: Promise<void> | null = null;
  seriesPairsRunning: Promise<void> | null = null;
  linksRunning: Promise<void> | null = null;
  listingsRunning: Promise<void> | null = null;
  /** One pipeline P3: Bookmeter links for the daily run's books (its own rows), and its loop. */
  listingsNew: BookmeterListings | null = null;
  listingsNewRunning: Promise<void> | null = null;
  /** Books without an EPUB: this library's pass (set once made) and its running loop. */
  formats: FormatsPass | null = null;
  formatsRunning: Promise<void> | null = null;
  /** Replaced books (inherit/pass.ts): this library's pass and its running loop. */
  inherit: InheritPass | null = null;
  inheritRunning: Promise<void> | null = null;
  /** Converted books' placeholders (placeholders/pass.ts): this library's pass and its loop. */
  placeholders: PlaceholderPass | null = null;
  placeholdersRunning: Promise<void> | null = null;
  /** Converted EPUBs follow Calibre (epub-follow/follow.ts): this library's pass and its loop. */
  epubFollow: EpubFollow | null = null;
  epubFollowRunning: Promise<void> | null = null;
  /** Ids on several books (shared-ids/pass.ts): this library's pass, its loop and its card. */
  sharedIds: SharedIdsPass | null = null;
  /** One pipeline P1: the same card over the daily run's books only (its own rows). */
  sharedIdsNew: SharedIdsPass | null = null;
  sharedIdsRunning: Promise<void> | null = null;
  sharedIdsCache: Cache = null;
  /** Books follow RanobeDB's series (rdb-series/pass.ts): this library's pass, its loop and its card. */
  rdbSeries: RdbSeriesPass | null = null;
  /** One pipeline P3: the same card for the daily run's books (its own rows). */
  rdbSeriesNew: RdbSeriesPass | null = null;
  rdbSeriesRunning: Promise<void> | null = null;
  rdbSeriesCache: Cache = null;
  seriesLinks: SeriesLinksPass | null = null;
  /** One pipeline P2: the same card over the series of the daily run's books (its own rows). */
  seriesLinksNew: SeriesLinksPass | null = null;
  /** One pipeline P2: More direct links over the daily run's books and their series-mates. */
  linksNew: LinkDiscovery | null = null;
  seriesLinksRunning: Promise<void> | null = null;
  seriesLinksCache: Cache = null;
  /** Ids of another volume (wrong-volume/pass.ts): this library's pass, its loop and its card. */
  wrongVolume: WrongVolumePass | null = null;
  /** One pipeline P1: the same card over the daily run's books only (its own rows). */
  wrongVolumeNew: WrongVolumePass | null = null;
  wrongVolumeRunning: Promise<void> | null = null;
  wrongVolumeCache: Cache = null;
  /**
   * English books part D: an English library's stage 4 (Preview only); its loop is analysing4.
   * Null in a Japanese library (analysis4 is the Japanese one).
   */
  en4: EnStage4 | null = null;
  /** English books part E: its AI check (runs in analysing4 after the lookups). */
  en4Ai: En4Ai | null = null;
  /** English books part E: stage 4's proposals, spot check and On (stage4/en/write.ts). */
  en4Write: En4Write | null = null;
  /** English books part F: an English library's stage 5 (null in a Japanese library: stage5 is). */
  en5: En5 | null = null;
  status4Cache: Cache = null;
  status5Cache: Cache = null;
  bookmeterCache: Cache = null;
  linksCache: Cache = null;
  listingsCache: Cache = null;
  labeled4Cache: {
    at: number;
    analysisId: string;
    value: { site: string; n: number }[];
  } | null = null;
  fields4Cache: { at: number; value: { field: string; class: string; n: number }[] } | null = null;
  /** Stage 4's re-read pass bar, counted at most every 30 s. */
  reread4Cache: { at: number; value: RereadBar | null } | null = null;
  /** Books written per finished stage-4 batch (counted once each; write-progress.ts). */
  batchBooks = new Map<string, number>();
  /** Stage 5's books written (each once) and the finished batches already counted. */
  batchBooks5: { analysisId: string | null; counted: Set<string>; books: number } = {
    analysisId: null,
    counted: new Set(),
    books: 0,
  };
  /** The status's counts of written books being read in slices (one reading for all who ask). */
  writtenBooksReading: Promise<void> | null = null;
  /** Books read at each status (the reading's measured rate over the last minutes). */
  readMarks: { at: number; n: number; analysisId: string }[] = [];
  /**
   * English books part A: the language rule set these parts were made under ('ja', 'en', '' for
   * none). The stage objects a language has no rules for are never made (null).
   */
  rulesCode = '';

  constructor(
    readonly libraryId: string,
    readonly analysis: Stage1Analysis | null,
    readonly analysis2: Stage2Analysis | null,
    readonly analysis3: Stage3Analysis | null,
    readonly analysis4: Stage4Analysis | null,
    readonly stage4Ai: Stage4Ai | null,
    readonly stage5: Stage5 | null,
    readonly bookmeter: BookmeterMore | null,
    readonly seriesPairs: SeriesPairs | null,
    readonly links: LinkDiscovery | null,
    readonly listings: BookmeterListings | null,
  ) {}

  /** Nothing of these parts is running (they may be made again under another rule set). */
  idle(): boolean {
    return (
      this.busy() === null &&
      !this.bookmeterRunning &&
      !this.bookmeterNewRunning &&
      !this.seriesPairsRunning &&
      !this.linksRunning &&
      !this.listingsRunning &&
      !this.listingsNewRunning &&
      !this.formatsRunning &&
      !this.inheritRunning &&
      !this.placeholdersRunning &&
      !this.epubFollowRunning &&
      !this.sharedIdsRunning &&
      !this.rdbSeriesRunning &&
      !this.seriesLinksRunning &&
      !this.wrongVolumeRunning
    );
  }

  /** A library-wide analysis of this library is running (stage 1-5), as words for the page. */
  busy(): string | null {
    if (this.analysing) return "stage 1's analysis";
    if (this.analysing2) return "stage 2's analysis";
    if (this.analysing3) return "stage 3's analysis";
    if (this.analysing4) return "stage 4's analysis";
    if (this.analysing5) return "stage 5's analysis";
    return null;
  }
}
