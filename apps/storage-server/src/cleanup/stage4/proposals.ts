/**
 * Stage 4's proposals (WP20d): one per book and field whose value would change, each with the
 * source its value came from, the rule, and auto or review. Nothing here writes to Calibre; in
 * WP20d stage 4 is Preview only, and WP20e adds the AI check before any field is written.
 *
 * - Titles take the decided form (light normalization, Japanese punctuation and edition markers
 *   as printed): the printed source title the rules chose, cut where the rules cut it.
 * - Names get stage 2's name form (normalizeName: ＆ kept) and Calibre's existing spelling.
 * - Stage 2's guards apply: a title or author whose Calibre folder or file name would exceed
 *   255 bytes, and "&" inside a name, go to review.
 * - A value the cleanup wrote and the user changed since (Calibre's value differs from
 *   applied_values) is never proposed automatically.
 */
import {
  N,
  NA,
  cleanTitle,
  cleanTitleV3,
  lightNormalize,
  looksLikeMojibake,
  normalizeName,
  nfkc,
  dropSeriesTag,
  pyStrip,
  stripSeriesTag,
} from '../title-rules';
import {
  AMAZON_JP,
  hammingHex,
  NAME_MAX_BYTES,
  calibreNameBytes,
  isProcessed,
  LONG_AUTHOR_REASON,
  type SpellingLookup,
} from '../stage2-rules';
import { fitTitle, type TitleFit } from '../title-fit';
import { editionWordsLost, putEditionsBack, sameButEditions } from './edition-words';
import { anthologyAuthors, bookletOf } from './anthology';
import type { Stage2Book } from '../stage2-snapshot';
import { sameTime } from '../stage2-batches';
import {
  chooseDescription,
  cleanDescription,
  googleDescriptionWrong,
  type RemovedLine,
} from './desc';
import { IMAGE_ONLY_MAX_CHARS, type Format, type RefRecord } from './rules-v3';
import { mangaCreditRole, type Stage4Decision } from './stage4-rules';
import { isConfirmed, isStrongFill, type AiFieldKey, type Stage4AiValues } from './ai-decide';
import { MANGA_FORMATS } from '../format-gate';
import {
  authorCredited,
  authorCreditedOwn,
  creditedAsNone,
  designOnly,
  illustratorBacked,
  ownBookwalkerCredits,
  workBookwalkerCredits,
} from './illustrator-credits';
import {
  identityless,
  inFileText,
  nameKey,
  otherKindRecord,
  recordVolumeBeyondTitle,
  sameNameSet,
  shortWorkTitle,
  titleCredits,
  tooShortForNovel,
} from './rules28';
import { FORMAT_TAGS } from '../stage5/vocab';

const AI_SOURCE_TEXT: Record<string, string> = {
  secondary_guess: "the second model's answer",
  rules_guess: "the rules' value",
  unknown: 'nobody knows',
  both_models: 'both models',
  rules: 'the rules',
  user: 'your value',
  upgrade_models: 'the stronger models',
};
const aiSourceText = (src: string) => AI_SOURCE_TEXT[src] ?? src;

const GARBLE_FIELDS = new Set(['title', 'authors', 'illustrator', 'series']);
const garbled = (v: unknown): boolean =>
  typeof v === 'string'
    ? looksLikeMojibake(v)
    : Array.isArray(v)
      ? v.some((x) => typeof x === 'string' && looksLikeMojibake(x))
      : !!v && typeof v === 'object' && typeof (v as { name?: unknown }).name === 'string'
        ? looksLikeMojibake((v as { name: string }).name)
        : false;
import type { StoreIds } from './store-links';
import { otherImprint } from './imprint';
import { bwProofHold, type BwProofHold } from './bw-proof';
import { seriesKey, spellingOf, unwrapSeries, wrappedSeries } from './series-spelling';
import {
  PART_PLACE,
  SUBWORK_PLACE,
  AMAZON_PLACE_SURE,
  EPISODE_PLACE,
  ISSUE_PLACE,
  RDB_PLACE_SURE,
  SIDE_COUNTED,
  SIDE_LISTED_SURE,
  SIDE_AFTER_SIDE,
  plainVolume,
  type SeriesChoice,
} from './series-order';
import type { Stage4Extras } from './snapshot4';
import { pageAuthor, pageForm, type PageForm } from '../wrong-volume/author';
import { amazonKind } from '../wrong-volume/kind';
type BwCredit = { role: string; name: string };

export const STAGE4_FIELDS = [
  'title',
  'authors',
  'illustrator',
  'series',
  'format',
  'kind',
  'description',
  'cover',
  'identifiers',
  'author_sort',
] as const;
export type Stage4Field = (typeof STAGE4_FIELDS)[number];

export interface Stage4Proposal {
  field: Stage4Field;
  old: unknown;
  new: unknown;
  class: 'auto' | 'review';
  /** Where the value came from (amazon-asin, amazon-search, ranobedb, bookwalker, bookmeter, colophon, file, ndl, generated, rules). */
  source: string;
  reason: string | null;
  evidence?: Record<string, unknown>;
}

export interface CoverCheck {
  fileSide: number | null;
  fileDhash: string | null;
  storeSide: number | null;
  storeDhash: string | null;
  distance: number | null;
  url: string | null;
}

export interface ProposalInput {
  book: Stage2Book;
  extras: Stage4Extras | null;
  record: RefRecord;
  decision: Stage4Decision;
  /** The Bookmeter match that passed acceptance, and its store ids. */
  bookmeter: { id: string; stores: StoreIds } | null;
  natively: string | null;
  /** Reading per author name: NDL's, or a generated one. */
  readings: Map<string, AuthorReading>;
  cover: CoverCheck | null;
  /** The values the cleanup wrote earlier (applied_values), by field. */
  applied: Map<string, unknown>;
  /** The AI's decided values (ai_values, so a user value wins); none = the rules alone. */
  ai?: (Stage4AiValues & { asked: boolean }) | null;
  /** Calibre's last_modified right after the cleanup's write, by field. */
  appliedLastModified?: Map<string, string | null>;
  /** The fields whose written value was a best guess (unconfirmed when written). */
  appliedGuess?: Set<string>;
  /**
   * Calibre's cover as it is now, read from its cover.jpg; only needed when the cleanup wrote
   * this book's cover (applied 'cover'). Undefined = not read: the cover counts as changed.
   */
  calibreCover?: CalibreCoverNow | null;
  spelling?: SpellingLookup;
  /** The chosen spelling per series key (series-spelling.ts); none = names as decided. */
  seriesSpelling?: ReadonlyMap<string, string> | null;
  /**
   * Series merged into another name (tier 4, Part 3; series_pair_decisions 'merged'): the kept
   * name's key -> the keys of the names merged into it. A decision naming one of those keeps the
   * book's current name (deciding again never moves a merged book back).
   */
  mergedSeries?: ReadonlyMap<string, ReadonlySet<string>> | null;
  /**
   * The fields Series from RanobeDB (rule A) wrote: the book matched by its own title to its own
   * RanobeDB entry, measured and spot-checked on its own. Deciding again never changes such a
   * series while Calibre holds it as written.
   */
  appliedRdb?: ReadonlySet<string> | null;
  /**
   * The merged-away names' keys -> the kept name as written: a decision naming a merged-away
   * series writes the kept name, whatever Calibre holds (a new copy has no series at all).
   */
  mergedInto?: ReadonlyMap<string, string> | null;
  /**
   * The series Calibre holds under two spellings or more now: key -> the one spelling. A name of
   * such a series is written in it, whichever way it was decided or written before.
   */
  calibreSplit?: ReadonlyMap<string, string> | null;
  /** Another book of the library, not this one's copy or edition, holds the value. */
  heldElsewhere?: ((key: string, value: string) => boolean) | null;
  /** A store id a cleanup change written to Calibre took off this book: never added again. */
  takenOff?: ((key: string, value: string) => boolean) | null;
  /**
   * The id's own record is another volume of the book's series (an ISBN, openBD) or the other
   * kind of edition (an ISBN, Amazon or Natively id; proven, or not proven yet): never added
   * (wrong-volume/rules.ts, wrong-volume/kind.ts).
   */
  otherVolume?: ((key: string, value: string) => boolean) | null;
  /**
   * The accepted 読書メーター listing is another edition (listing-edition.ts): the listing's ids
   * that are not added and why, kept in the change's evidence.
   */
  heldListing?: { why: string; ids: Record<string, string> } | null;
  /**
   * The series step's choice for this book (series-order.ts, stage4_series_order): its number,
   * a title with its number, a best guess with its reason, or a problem for review.
   */
  seriesOrder?: SeriesChoice | null;
  /**
   * Cleanup leftovers, item 3: the people most of the book's series-mates in its library hold as
   * authors (Calibre's spelling; settings.checks.seriesCreditShare and seriesCreditMinBooks).
   */
  seriesCredits?: readonly string[] | null;
  /** Cleanup leftovers, item 4e: a series of this library by name (Calibre's spelling, numbers). */
  seriesHeld?: ((name: string) => { name: string; numbers: ReadonlySet<number> } | null) | null;
  sameDistance: number;
  smallCoverPx: number;
}

const sameNames = (a: readonly string[], b: readonly string[]) => {
  const x = new Set(a.map((n) => NA(n)));
  const y = new Set(b.map((n) => NA(n)));
  return x.size === y.size && [...x].every((n) => y.has(n));
};

/** The printed title the rules' value came from, in the decided form. */
export function displayTitle(
  ruleTitle: string,
  sources: (string | null | undefined)[],
  authors: string[],
): string {
  const want = N(ruleTitle);
  for (const raw of sources) {
    if (!raw) continue;
    const d = cleanTitle(raw, authors);
    if (N(cleanTitleV3(d)) === want) return d;
    // The rules cut an appended series name or label: cut the printed title at the same place.
    const words = d.split(' ');
    for (let k = words.length - 1; k >= 1; k--) {
      const prefix = words.slice(0, k).join(' ');
      if (N(cleanTitleV3(prefix)) === want) return prefix;
    }
  }
  return lightNormalize(ruleTitle);
}

const sourceOf = (d: Stage4Decision, record: RefRecord) =>
  (record.amazon as { standin?: string } | undefined)?.standin === 'bookwalker' &&
  d.trace.amazonIdentified
    ? 'bookwalker'
    : d.trace.amazonIdentified
      ? d.trace.amazonByAsin
        ? 'amazon-asin'
        : 'amazon-search'
      : d.trace.ranobedbIdentified
        ? 'ranobedb'
        : 'file';

/** Calibre's cover.jpg now: its sha256 and difference hash (null when it can't be read). */
export interface CalibreCoverNow {
  sha256: string;
  dhash: string | null;
}

const lowerNames = (v: unknown): string[] | null =>
  Array.isArray(v) ? v.filter((x) => typeof x === 'string').map((x) => x.toLowerCase()) : null;
const sameIds = (a: unknown, b: unknown): boolean => {
  const norm = (x: unknown) => {
    const o: Record<string, string> = {};
    if (x && typeof x === 'object' && !Array.isArray(x))
      for (const [k, v] of Object.entries(x as Record<string, unknown>))
        if (typeof v === 'string') o[k.toLowerCase()] = v;
    return o;
  };
  const x = norm(a);
  const y = norm(b);
  const kx = Object.keys(x).sort();
  const ky = Object.keys(y).sort();
  return kx.length === ky.length && kx.every((k, i) => k === ky[i] && x[k] === y[k]);
};

/**
 * Whether Calibre still holds the value the cleanup wrote, compared the way the write path
 * compares it (stage 2's fieldEquals): identifiers whatever the key order, names ignoring case
 * (Calibre may keep a spelling it knows), the cover by its bytes. WP20e: the plain JSON
 * comparison sent 1,081 covers (a hash against Calibre's has_cover flag) and 3,578 store-link
 * changes (the same ids in another order) to review although nothing had changed.
 */
export function stillAsWritten(
  field: string,
  written: unknown,
  current: unknown,
  cover?: {
    hasCover: boolean;
    now: CalibreCoverNow | null | undefined;
    fileDhash: string | null;
    sameDistance: number;
    /** Calibre's last_modified now, and right after the cleanup's write. */
    lastModified?: string | null;
    writtenLastModified?: string | null;
  },
): boolean {
  switch (field) {
    case 'identifiers':
      return sameIds(written, current);
    case 'authors':
    case 'illustrator': {
      const a = lowerNames(written);
      const b = lowerNames(current);
      return !!a && !!b && a.length === b.length && a.every((x, i) => x === b[i]);
    }
    case 'cover': {
      if (!cover || !cover.hasCover || !cover.now) return false;
      const w = (written ?? {}) as { sha256?: string; mediaType?: string };
      if (w.sha256 && w.sha256 === cover.now.sha256) return true;
      // Calibre stores a JPEG as given (1,651 of 1,651 identical, measured); other types it
      // converts to JPEG: the same picture, or nothing written to the book since the write.
      if (w.mediaType === 'image/jpeg') return false;
      const d = hammingHex(cover.fileDhash, cover.now.dhash);
      if (d !== null && d <= cover.sameDistance) return true;
      return !!cover.writtenLastModified && sameTime(cover.lastModified, cover.writtenLastModified);
    }
    case 'series': {
      const a = (written ?? {}) as { name?: string | null; index?: number | null };
      const b = (current ?? {}) as { name?: string | null; index?: number | null };
      if ((a.name ?? null) !== (b.name ?? null)) return false;
      // Calibre stores a series written with no number as number 1 (series-order stop 2:
      // (仮)花嫁 vol 8, written with none, went to review as "changed in Calibre").
      const ai = a.index ?? null;
      const bi = b.index ?? null;
      return ai === bi || (ai === null && a.name != null && bi === 1);
    }
    default:
      return JSON.stringify(written ?? null) === JSON.stringify(current ?? null);
  }
}

export function proposeStage4(input: ProposalInput): Stage4Proposal[] {
  const { book, extras, record, decision: d } = input;
  const out: Stage4Proposal[] = [];
  const spell = input.spelling ?? ((_k: unknown, n: string) => n);
  const v = d.values;
  const src = sourceOf(d, record);

  const coverNow = {
    hasCover: book.hasCover,
    now: input.calibreCover,
    fileDhash: input.cover?.fileDhash ?? null,
    sameDistance: input.sameDistance,
    lastModified: book.lastModified,
  };
  // Rules 17 (manga-ndl-roles.md, decision 2): credits read from the book's own NDL record correct
  // the authors and illustrators the cleanup wrote, and an illustrator NDL names as an author
  // leaves the illustrators (NDL's statement names everyone: not absence).
  const ndlCredits = d.trace.mangaCredits === 'ndl';
  let ndlAuthorsAuto = false;
  let creditsMoved = false;
  const push = (p: Stage4Proposal, current: unknown, appliedField = p.field) => {
    if (JSON.stringify(p.old) === JSON.stringify(p.new)) return;
    // Rules 27: an illustrator the book's own credits prove wrong, taken off a value the cleanup
    // wrote (illustrator-credits.ts): proof, not absence.
    // The sort follows authors such a move changed automatically.
    const byCredits =
      p.source === 'manga-credits' ||
      p.source === 'credits-added' ||
      p.source === 'anthology' ||
      (p.field === 'author_sort' && creditsMoved);
    const byNdl =
      ndlCredits &&
      (p.field === 'authors' ||
        p.field === 'illustrator' ||
        // The sort follows authors NDL's roles changed automatically.
        (p.field === 'author_sort' && ndlAuthorsAuto));
    // Written already and still as written: not proposed again. A cover's "before" is only "has
    // a cover", never the value written (series-order stop 1: deciding again proposed all 1,290
    // written covers once more).
    const asWritten =
      input.applied.has(appliedField) &&
      stillAsWritten(appliedField, input.applied.get(appliedField), current, {
        ...coverNow,
        writtenLastModified: input.appliedLastModified?.get(appliedField) ?? null,
      });
    if (asWritten) {
      if (JSON.stringify(input.applied.get(appliedField)) === JSON.stringify(p.new)) return;
      // A cover is stored as the file written: the same store picture as Calibre's cover now.
      const d =
        p.field === 'cover' && input.calibreCover
          ? hammingHex(input.cover?.storeDhash ?? null, input.calibreCover.dhash)
          : null;
      if (d !== null && d <= input.sameDistance) return;
    }
    // Rules 25: a title whose only change is the title rules' own removal of a store's series tag
    // (「三毛猫ホームズ」シリーズ, and the imprint before it) is no new decision: written as the
    // stage-2 rules write their cleaning, also over a title the cleanup wrote and for a book whose
    // other values are guesses (24 titles held in review or never proposed, 2026-12-03).
    const tagOnly =
      p.field === 'title' &&
      typeof current === 'string' &&
      typeof p.new === 'string' &&
      stripSeriesTag(current) !== current &&
      nfkc(dropSeriesTag(current)) === nfkc(p.new) &&
      p.reason !== LONG_AUTHOR_REASON;
    if (tagOnly) {
      p.class = 'auto';
      p.reason = null;
    }
    // Cleanup leftovers, item 2: only the edition marks the book's own file prints, put back into
    // Calibre's title (also over a title the cleanup wrote without them).
    const editionOnly =
      p.field === 'title' &&
      p.class === 'auto' &&
      typeof current === 'string' &&
      typeof p.new === 'string' &&
      !!(p.evidence as { editionBack?: unknown } | undefined)?.editionBack &&
      sameButEditions(p.new, current);
    // Garbled text (a file read in the wrong encoding) never goes into Calibre (lessons 2),
    // whichever source gave it: the AI's fallback to the rules' guess found one (WP20e stop 1).
    if (p.class === 'auto' && GARBLE_FIELDS.has(p.field) && garbled(p.new)) {
      p.class = 'review';
      p.reason = 'The value is garbled (wrong text encoding)';
    }
    // A value the cleanup wrote and Calibre still holds is not changed automatically by deciding
    // again (the user, 2026-11-22: "must not overwrite a correct field with an incorrect one"):
    // the live Preview proposed 979 written descriptions replaced, most by another wording of the
    // same text or another source's equally plausible one, and authors and illustrators that
    // changed with the models' answers. To review, with the suggestion. The series order's own
    // numbers and titles (measured on the labeled series) stay automatic.
    if (
      p.class === 'auto' &&
      asWritten &&
      !byNdl &&
      !byCredits &&
      !tagOnly &&
      !editionOnly &&
      WRITTEN_KEPT.has(p.field) &&
      !(p.field === 'title' && p.source === 'series-order') &&
      !(p.evidence as { notesOut?: unknown } | undefined)?.notesOut &&
      !(p.evidence as { wrongPage?: unknown } | undefined)?.wrongPage
    ) {
      p.class = 'review';
      p.reason = 'Would replace a value the cleanup wrote';
    }
    // Absence is no evidence: a value Calibre has is never removed automatically (the live Preview
    // of 2026-11-22: illustrators removed because a store page lists none, or because the models'
    // answer changed when asked again: 安倍吉俊 for 僕らはどこにも開かない). The Google run's
    // descriptions are the agreed exception.
    if (
      p.class === 'auto' &&
      !byNdl &&
      !byCredits &&
      emptyValue(p.new) &&
      !emptyValue(current) &&
      !(p.field === 'description' && p.source === 'rules')
    ) {
      p.class = 'review';
      p.reason = 'Would remove the value Calibre has';
    }
    // A best guess is never written automatically (the user, 2026-11-22: "must not introduce any
    // new bugs or incorrect fields, and especially must not overwrite a correct field with an
    // incorrect one"; the live Preview's guessed series numbers made 10 right numbers of the
    // labeled books wrong). It is listed for review with its suggestion, also for an empty field.
    if (
      p.class === 'auto' &&
      !tagOnly &&
      !editionOnly &&
      (p.evidence as { unconfirmed?: unknown } | undefined)?.unconfirmed
    ) {
      p.class = 'review';
      p.reason = emptyValue(current)
        ? 'A best guess: listed, not written'
        : 'A best guess would replace the value Calibre has';
    }
    // What only the new arrivals' four models agree on (isStrongFill) goes into an empty field;
    // it never replaces what Calibre has.
    if (
      p.class === 'auto' &&
      !emptyValue(current) &&
      (p.evidence as { strongFill?: unknown } | undefined)?.strongFill
    ) {
      p.class = 'review';
      p.reason = 'A best guess would replace the value Calibre has';
    }
    if (
      p.class === 'auto' &&
      input.applied.has(appliedField) &&
      !stillAsWritten(appliedField, input.applied.get(appliedField), current, {
        hasCover: book.hasCover,
        now: input.calibreCover,
        fileDhash: input.cover?.fileDhash ?? null,
        sameDistance: input.sameDistance,
        lastModified: book.lastModified,
        writtenLastModified: input.appliedLastModified?.get(appliedField) ?? null,
      })
    ) {
      p.class = 'review';
      p.reason = 'Changed in Calibre after the cleanup wrote it';
    }
    out.push(p);
  };

  // The value and class of each scored field: the AI's decision (setup E) when the models
  // were asked about this book, else the rules' (WP20d). A flagged AI field is written as its
  // best guess, marked unconfirmed (plan section 6: "flagged fields are never left as they
  // are"); the guards below (name length, "&", changed in Calibre) still send it to review.
  const ai = input.ai && input.ai.asked ? input.ai : null;
  const field = <V>(k: AiFieldKey, rulesValue: V, rulesAuto: boolean, rulesReason: string) => {
    const a = ai?.[k];
    if (!a)
      return {
        value: rulesValue as V | null,
        auto: rulesAuto,
        unconfirmed: false,
        strong: false,
        reason: rulesAuto ? null : rulesReason,
        ai: null as { source: string; flagged: boolean; reason: string | null } | null,
      };
    const confirmed = isConfirmed(k, a);
    return {
      value: (a.value ?? null) as V | null,
      auto: true,
      unconfirmed: !confirmed,
      // Only the new arrivals' four models say so: it fills an empty field (ai-decide.ts).
      strong: isStrongFill(k, a),
      reason: confirmed
        ? null
        : `Unconfirmed (${aiSourceText(a.source)}): ${a.reason ?? 'the models do not settle it'}`,
      ai: { source: a.source, flagged: a.flagged, reason: a.reason } as {
        source: string;
        flagged: boolean;
        reason: string | null;
      } | null,
    };
  };
  const withAi = (
    p: Stage4Proposal,
    x: { unconfirmed: boolean; strong?: boolean; ai: unknown },
  ): Stage4Proposal =>
    x.ai
      ? {
          ...p,
          evidence: {
            ...(p.evidence ?? {}),
            ai: x.ai,
            ...(x.unconfirmed ? { unconfirmed: true } : {}),
            ...(x.strong ? { strongFill: true } : {}),
          },
        }
      : p;
  const srcOf = (x: { ai: { source: string } | null }, rulesSrc: string) =>
    x.ai && x.ai.source !== 'rules' ? `ai:${x.ai.source}` : rulesSrc;

  // The format (decided first: the credits rules below read it).
  const ffmt0 = field<string>(
    'fmt',
    v.fmt,
    d.auto.fmt,
    d.amazonRejected ?? 'Amazon does not confirm the format',
  );
  // A book whose own file has text is never image-only: the rules' format (not image-only) stands,
  // sure only when the rules are.
  const fileHasText = (input.record.file?.chars ?? 0) >= IMAGE_ONLY_MAX_CHARS;
  const ffmt =
    ffmt0.value === 'image-only' && fileHasText
      ? {
          ...ffmt0,
          value: v.fmt === 'image-only' ? null : v.fmt,
          auto: d.auto.fmt && v.fmt !== 'image-only',
          unconfirmed: false,
          reason: d.auto.fmt
            ? null
            : 'The file has text, so not image-only; the format is not confirmed',
        }
      : d.comicListed && ffmt0.auto
        ? {
            ...ffmt0,
            auto: false,
            reason: COMIC_LISTED_REASON,
          }
        : ffmt0;
  // Rules 27: a manga's or image-only book's credits (illustrator-credits.ts).
  const mangaFmt = ffmt.value !== null && MANGA_FORMATS.has(ffmt.value);
  // The credits rules below change names Calibre has: not on the strength of a strong fill.
  const mangaSure = mangaFmt && ffmt.auto && !ffmt.unconfirmed && !ffmt.strong;
  const bwCredits = ownBookwalkerCredits(record, d);
  // Rules 28: the roles a BOOK☆WALKER page of the same work gives (its 合本 too), for design-only
  // credits (エイルン・ラストコード: only the 【合本版】's page lists 汐山このむ as メカデザイン).
  const workCredits = bwCredits ?? workBookwalkerCredits(record, book.title);
  const fileText = `${record.file.front_text ?? ''} ${record.file.colophon_text ?? ''}`;

  // Title
  const ft = field<string>('t', v.t, d.auto.t, 'The online sources do not confirm the title');
  const amazonTitle = record.amazon?.product?.title ?? null;
  // The series step's title (the store's form with the volume number, or the file's own when
  // the models added a number no source prints).
  const soTitle = input.seriesOrder?.title ?? null;
  const decidedTitle = soTitle
    ? soTitle
    : ft.ai && ft.ai.source !== 'rules'
      ? ft.value
        ? pyStrip(lightNormalize(ft.value))
        : null
      : displayTitle(
          v.t,
          [
            record.file.opf_title,
            amazonTitle,
            record.ranobedb?.book?.title_orig,
            record.bookwalker?.detail?.title,
            book.title,
          ],
          book.authors,
        );
  // Rules 25: a series tag the models kept from the file (both answered 13536's title with its
  // 「涼宮ハルヒ」シリーズ) goes as the title rules take it off.
  const title = decidedTitle ? dropSeriesTag(decidedTitle) : decidedTitle;
  // Authors in stage 2's name form, Calibre's own spelling for case-only differences.
  const fau = field<string[]>(
    'au',
    v.au,
    d.auto.au,
    'The online sources do not confirm the authors',
  );
  let authors = (fau.value ?? [])
    .map((a) => spell('author', normalizeName(a)))
    .filter((a) => a !== '');
  const firstAuthor = authors[0] ?? book.authors[0] ?? 'Unknown';
  // Calibre's names too long for the disk (lessons 2): the title is fitted (cleaned, shortened or
  // cut; title-fit.ts), only when too long (user, 2026-11-22). A first author too long on its own
  // is bad data: review, as before.
  const tooLong = calibreNameBytes(book.calibreId, '', firstAuthor) > NAME_MAX_BYTES;
  const fitOf = (t: string) =>
    tooLong
      ? null
      : fitTitle(t, {
          calibreId: book.calibreId,
          firstAuthor,
          authors: [...new Set([...authors, ...book.authors])],
        });
  const titleFit = title ? fitOf(title) : null;
  let fitted = titleFit && titleFit.step !== 'none' ? titleFit.title : title;
  // Cleanup leftovers, item 2 (edition-words.ts): an edition word the book's own file prints in
  // its title (新装版, 特装版, 一般版…) stays. Put back where the decided title is the file's but for
  // its edition marks and punctuation (and still fits a folder); a decision that only drops such a
  // word from Calibre's title is no change; one that drops it and changes more goes to review.
  const fileTitle = record.file.opf_title ? cleanTitle(record.file.opf_title, book.authors) : null;
  let editionBack: string[] | null = null;
  let editionLost = false;
  if (fileTitle && fitted && (!titleFit || titleFit.step === 'none')) {
    const back = putEditionsBack(fitted, fileTitle);
    const backFit = back ? fitOf(back) : null;
    if (back && (!backFit || backFit.step === 'none')) {
      editionBack = editionWordsLost(fitted, fileTitle);
      fitted = back;
    } else {
      const lost = editionWordsLost(fitted, fileTitle).filter((w) => nfkc(book.title).includes(w));
      if (lost.length && sameButEditions(fitted, book.title)) fitted = book.title;
      else if (lost.length) editionLost = true;
    }
  }
  const fitNote = (f: TitleFit | null, from: string) =>
    f && f.step !== 'none' && f.step !== 'author_too_long'
      ? { fit: { from, step: f.step, rules: f.rules } }
      : {};

  // A title that only loses the volume number Calibre's title has is never proposed (the user's
  // decision 4: the store's printed form keeps its number). The series step takes out a number
  // no source prints itself, through its own title. After stop 3 wrote 「解剖探偵 1」, deciding
  // again proposed 「解剖探偵」 for 111 books (the step no longer gives a title it doesn't change).
  const digits = (t: string) => (t.normalize('NFKC').match(/[0-9]/gu) ?? []).length;
  const onlyNumberLost =
    !soTitle &&
    !!fitted &&
    onlyNumberAdded(fitted, book.title) &&
    digits(book.title) > digits(fitted);
  if (
    title &&
    fitted &&
    !onlyNumberLost &&
    (N(fitted) !== N(book.title) || fitted !== book.title)
  ) {
    let cls: 'auto' | 'review' = ft.auto ? 'auto' : 'review';
    let reason = ft.reason;
    // A first author too long on its own: its own reason (never the planner's "Too long for a
    // folder name", which lifts once the names fit: it replaced a best guess's reason once, live
    // 2026-11-22, and the guess was written).
    if (tooLong && calibreNameBytes(book.calibreId, title, firstAuthor) > NAME_MAX_BYTES) {
      cls = 'review';
      reason = LONG_AUTHOR_REASON;
    }
    if (editionLost && cls === 'auto') {
      cls = 'review';
      reason = EDITION_LOST_REASON;
    }
    if (soTitle && !tooLong) {
      // Only the number added: other words a store's title brings are no part of the decision.
      if (onlyNumberAdded(book.title, soTitle)) {
        cls = 'auto';
        reason = null;
      } else {
        cls = 'review';
        reason = "The store's title adds more than the volume number";
      }
    }
    const titleProposal: Stage4Proposal = {
      field: 'title',
      old: book.title,
      new: fitted,
      class: cls,
      source: soTitle ? 'series-order' : srcOf(ft, ft.auto && !ft.unconfirmed ? src : 'file'),
      reason,
    };
    // Only the file's edition marks added to Calibre's title: the file's own words, automatic.
    if (editionBack && sameButEditions(fitted, book.title) && !tooLong) {
      titleProposal.class = 'auto';
      titleProposal.reason = null;
      titleProposal.source = 'file';
    }
    if (editionBack) titleProposal.evidence = { ...(titleProposal.evidence ?? {}), editionBack };
    const withFit = (x: Stage4Proposal): Stage4Proposal =>
      titleFit && titleFit.step !== 'none'
        ? { ...x, evidence: { ...(x.evidence ?? {}), ...fitNote(titleFit, title) } }
        : x;
    push(
      withFit(
        soTitle
          ? {
              ...titleProposal,
              evidence: { seriesOrder: { title: input.seriesOrder?.titleFrom ?? null } },
            }
          : withAi(titleProposal, ft),
      ),
      book.title,
    );
  } else {
    // No title change, but Calibre's own title makes names the disk refuses (with the first author
    // decided here): Calibre's title fitted, so the book's other fields can be written at all.
    const own = fitOf(book.title);
    if (own && own.step !== 'none' && own.title !== book.title) {
      push(
        {
          field: 'title',
          old: book.title,
          new: own.title,
          class: 'auto',
          source: 'title-fit',
          reason: null,
          evidence: fitNote(own, book.title),
        },
        book.title,
      );
    }
  }

  // Cleanup leftovers, item 4d: an anthology's authors are every contributor as Amazon lists them
  // (anthology.ts): メイドインアビス公式アンソロジー's 「窓口基、他、つくしあきひと」, お兄ちゃんはおしまい！
  // 公式アンソロジーコミック 5's 「アンソロジー」.
  const anth = anthologyAuthors(book, record, d);
  if (anth) authors = anth.map((a) => spell('author', a));
  // Cleanup leftovers, item 4c: a company the book's own BOOK☆WALKER page credits as 原作 is one
  // of its authors (the user: アトラス for 真・女神転生if…, カバー株式会社 for 魔法少女ホロウィッチ！).
  // One name only: a credit joining several (「虚淵玄（ニトロプラス）／TYPE-MOON」) is left as it is.
  const originals = (bwCredits ?? [])
    .filter((c) => /原作/u.test(nfkc(c.role)) && !/[/／]/u.test(nfkc(c.name)) && c.name.trim())
    .map((c) => normalizeName(c.name));
  const originalCredit = (a: string) => originals.some((o) => NA(o) === NA(a));
  // The authors Calibre holds after the write: the decided ones only when written automatically.
  let authorsAfter = book.authors;
  let authorsProp: Stage4Proposal | null = null;
  if (authors.length && !sameNames(authors, book.authors)) {
    let cls: 'auto' | 'review' = fau.auto ? 'auto' : 'review';
    let reason = fau.reason;
    if (authors.some((a) => a.includes('&'))) {
      cls = 'review';
      reason = 'A name holds "&", which Calibre splits into two names';
    } else if (tooLong) {
      cls = 'review';
      reason = LONG_AUTHOR_REASON;
    } else if (authors.some((a) => COMPANY.test(a) && !originalCredit(a))) {
      cls = 'review';
      reason = "A company's name, not a person's";
    }
    // Rules 28 (rules28.ts): the models' authors over nothing only when a record of this book,
    // the file or the title's own credit names exactly them; never dropping someone a record of
    // this book credits as an author.
    if (cls === 'auto' && fau.ai && fau.ai.source !== 'rules' && fau.ai.source !== 'user') {
      const fromNothing =
        book.authors.length === 0 || book.authors.every((a) => /^unknown$/iu.test(a.trim()));
      const credited = (a: string) =>
        authorCredited(a, record, d) ||
        (d.trace.ranobedbIdentified &&
          (d.trace.ranobedb?.au ?? []).some((x) => nameKey(x) === nameKey(a))) ||
        (record.file.creators ?? []).some(
          (c) => (c.role === 'aut' || !c.role) && nameKey(c.name) === nameKey(a),
        ) ||
        inFileText(a, fileText);
      const tag = titleCredits(book.title);
      const dropped = book.authors.filter(
        (b) => !authors.some((a) => nameKey(a) === nameKey(b)) && authorCredited(b, record, d),
      );
      if (fromNothing && !authors.every(credited) && !(tag && sameNameSet(tag, authors))) {
        cls = 'review';
        reason = `No record of this book credits ${authors.filter((a) => !credited(a)).join(', ')}`;
      } else if (dropped.length) {
        cls = 'review';
        reason = `Would drop ${dropped.join(', ')}, whom a record of this book credits as an author`;
      }
    }
    const prop = anth
      ? ({
          field: 'authors',
          old: book.authors,
          new: authors,
          class: cls === 'review' && reason === LONG_AUTHOR_REASON ? 'review' : 'auto',
          source: 'anthology',
          reason: reason === LONG_AUTHOR_REASON ? reason : null,
          evidence: { anthology: 'amazon' },
        } as Stage4Proposal)
      : withAi(
          {
            field: 'authors',
            old: book.authors,
            new: authors,
            class: cls,
            source: srcOf(fau, fau.auto && !fau.unconfirmed ? src : 'file'),
            reason,
          },
          fau,
        );
    push(prop, book.authors);
    // Rules 27: on a manga, confirmed authors that only add people Calibre holds as illustrators
    // (the manga's artist, written as its illustrator before manga D2's credits) move them to the
    // authors: the illustrators the cleanup wrote follow below.
    const added = authors.filter((a) => !book.authors.some((b) => NA(b) === NA(a)));
    if (
      prop.class === 'review' &&
      prop.reason === 'Would replace a value the cleanup wrote' &&
      mangaSure &&
      fau.auto &&
      !fau.unconfirmed &&
      book.authors.length > 0 &&
      book.authors.every((b, i) => authors[i] !== undefined && NA(authors[i]) === NA(b)) &&
      added.length > 0 &&
      added.every((a) => (book.illustrators ?? []).some((x) => NA(x) === NA(a)))
    ) {
      prop.class = 'auto';
      prop.reason = null;
      prop.evidence = { ...(prop.evidence ?? {}), credits: { moved: added } };
      creditsMoved = true;
    }
    // After push's guards (a value the cleanup wrote kept, a best guess listed): a reading for
    // authors held for review would not match the names Calibre shows (manga D2 rehearsal: 自省録
    // would have had the translator's reading beside マルクス・アウレーリウス).
    // Cleanup leftovers, Q2: a manga's confirmed authors that keep everyone Calibre has and only
    // add people the book's own BOOK☆WALKER page credits as authors (manga D2's credits, held by
    // the rules-7 guard on a value the cleanup wrote: 163 manga-library books, mostly 原作 writers).
    if (
      prop.class === 'review' &&
      prop.reason === 'Would replace a value the cleanup wrote' &&
      mangaSure &&
      fau.auto &&
      !fau.unconfirmed &&
      d.trace.mangaCredits === 'bookwalker' &&
      book.authors.length > 0 &&
      book.authors.every((b) => authors.some((a) => NA(a) === NA(b))) &&
      added.length > 0 &&
      added.every(
        (a) =>
          // One person's name only: a credit joining several (「経験値/TYPE-MOON」) stays held.
          !/[/／×&＆、,，]/u.test(nfkc(a)) &&
          (bwCredits ?? []).some(
            (c) => NA(c.name) === NA(a) && mangaCreditRole(c.role) === 'author',
          ),
      )
    ) {
      prop.class = 'auto';
      prop.reason = null;
      prop.evidence = { ...(prop.evidence ?? {}), credits: { added, by: 'bookwalker' } };
      creditsMoved = true;
    }
    if (prop.class === 'auto') authorsAfter = authors;
    if (prop.class === 'auto' && ndlCredits) ndlAuthorsAuto = true;
    // An anthology's contributors written automatically: the sort follows them (VS.こち亀).
    if (prop.class === 'auto' && prop.source === 'anthology') creditsMoved = true;
    authorsProp = out.includes(prop) ? prop : null;
  }

  // Cleanup leftovers, item 3: a manga missing someone its series-mates hold as an author and its
  // own record credits as one (not for the source: 原案/監修) gets that person, added after the
  // names it has (ポーション頼みで生き延びます！ 第6話: 戸部淑). Never a name inside a joined name.
  const originalAdd =
    mangaSure &&
    d.trace.mangaCredits === 'bookwalker' &&
    !(authorsProp && authorsProp.class !== 'auto')
      ? originals.filter(
          (x) => !authorsAfter.some((a) => NA(a).includes(NA(x)) || NA(x).includes(NA(a))),
        )
      : [];
  const seriesAdd = mangaSure
    ? (input.seriesCredits ?? []).filter(
        (x) =>
          !/[/／×&＆、,，]/u.test(nfkc(x)) &&
          !authorsAfter.some((a) => NA(a).includes(NA(x)) || NA(x).includes(NA(a))) &&
          !(authorsProp && authorsProp.class !== 'auto') &&
          authorCreditedOwn(x, record, d),
      )
    : [];
  const creditAdd = [
    ...originalAdd,
    ...seriesAdd.filter((x) => !originalAdd.some((o) => NA(o) === NA(x))),
  ];
  if (creditAdd.length) {
    const next = [...authorsAfter, ...creditAdd];
    if (authorsProp) {
      authorsProp.new = next;
      authorsProp.evidence = {
        ...(authorsProp.evidence ?? {}),
        creditsAdded: { series: seriesAdd, original: originalAdd },
      };
    } else {
      push(
        {
          field: 'authors',
          old: book.authors,
          new: next,
          class: 'auto',
          source: 'credits-added',
          reason: null,
          evidence: { creditsAdded: { series: seriesAdd, original: originalAdd } },
        },
        book.authors,
      );
    }
    authorsAfter = next;
    creditsMoved = true;
  }

  // Illustrators (#illustrator)
  if (book.illustrators !== null) {
    const fil = field<string[]>(
      'il',
      v.il,
      d.auto.il,
      'The online sources do not confirm the illustrators',
    );
    const calibreIll = book.illustrators;
    const inCalibre = (a: string) => calibreIll.some((x) => NA(x) === NA(a));
    const decidedIll = (fil.value ?? [])
      .map((a) => spell('illustrator', normalizeName(a)))
      .filter((a) => a !== '');
    // Rules 27: a person the book's own page credits only with a design role (メカデザイン) is not
    // added as its illustrator (エイルン・ラストコード: two of three proposed).
    const designOut = decidedIll.filter((a) => !inCalibre(a) && designOnly(a, workCredits));
    const ill = decidedIll.filter((a) => !designOut.includes(a));
    if (fil.value !== null && !sameNames(ill, book.illustrators)) {
      let cls: 'auto' | 'review' = fil.auto ? 'auto' : 'review';
      let reason = fil.reason;
      if (ill.some((a) => a.includes('&'))) {
        cls = 'review';
        reason = 'A name holds "&", which Calibre splits into two names';
      }
      // Rules 27: on a manga, an illustrator is added only when a record of this book credits
      // that person with its pictures (NDL's roles decide on their own).
      const unbacked =
        mangaFmt && d.trace.mangaCredits !== 'ndl' && fil.ai?.source !== 'user'
          ? ill.filter((a) => !inCalibre(a) && !illustratorBacked(a, record, d, ffmt.value))
          : [];
      if (cls === 'auto' && unbacked.length) {
        cls = 'review';
        reason = `No record of this book credits ${unbacked.join(', ')} as its illustrator`;
      }
      // Rules 28: on any book, the models' illustrator is someone a record of this book credits
      // (Amazon's 著 is how つばさ文庫 lists its artist), never one of its authors, or someone
      // its own file names (阪急電車's 徒花スクモ and 半分の月がのぼる空's 「山本」: nobody).
      // Never a value the user set.
      if (
        cls === 'auto' &&
        !mangaFmt &&
        fil.ai &&
        fil.ai.source !== 'rules' &&
        fil.ai.source !== 'user'
      ) {
        const amazonPeople = d.trace.amazonIdentified
          ? (record.amazon?.product?.authors ?? []).map((a) => a.name)
          : [];
        const anyCredit = (a: string) =>
          illustratorBacked(a, record, d, ffmt.value) ||
          (amazonPeople.some((x) => nameKey(x) === nameKey(a)) &&
            !authorsAfter.some((x) => nameKey(x) === nameKey(a))) ||
          (bwCredits ?? []).some((c) => nameKey(c.name) === nameKey(a)) ||
          inFileText(a, fileText);
        const none = ill.filter((a) => !inCalibre(a) && !anyCredit(a));
        if (none.length) {
          cls = 'review';
          reason = `No record of this book credits ${none.join(', ')}`;
        }
      }
      const isrc =
        d.trace.ranobedbIdentified && v.il.length
          ? 'ranobedb'
          : d.trace.amazonIdentified
            ? src
            : 'colophon';
      push(
        withAi(
          {
            field: 'illustrator',
            old: book.illustrators,
            new: ill,
            class: cls,
            source: srcOf(fil, isrc),
            reason,
            ...(designOut.length ? { evidence: { credits: { designOnly: designOut } } } : {}),
          },
          fil,
        ),
        book.illustrators,
      );
    }
    // Rules 27: an illustrator the cleanup wrote on a manga is taken off when the book's credits
    // prove it wrong: the person is one of its authors (manga D2: no author is also its
    // illustrator), or its own BOOK☆WALKER page credits them only as キャラクター原案, 監修 and the
    // like. Never a name the cleanup didn't write; never over a decided change written as it is.
    const written = input.applied.get('illustrator');
    const wrote = Array.isArray(written) ? (written as unknown[]).map(String) : [];
    if (mangaSure && wrote.length && d.trace.mangaCredits !== 'ndl') {
      // A record of the book crediting the person with its pictures keeps them: a コミックノベル's
      // 「絵」 (くちびるピアニシモ: 圭島ユウ), a picture book's 作・絵.
      const why = (x: string) =>
        !wrote.some((w) => NA(w) === NA(x)) || illustratorBacked(x, record, d, ffmt.value)
          ? null
          : authorsAfter.some((a) => NA(a) === NA(x)) && authorCredited(x, record, d)
            ? 'author'
            : creditedAsNone(x, bwCredits)
              ? 'credited as neither'
              : null;
      const proven = calibreIll.filter((x) => why(x) !== null);
      const decidedAuto = out.some((p) => p.field === 'illustrator' && p.class === 'auto');
      if (proven.length && !decidedAuto) {
        const at = out.findIndex((p) => p.field === 'illustrator');
        if (at >= 0) out.splice(at, 1);
        push(
          {
            field: 'illustrator',
            old: calibreIll,
            new: calibreIll.filter((x) => !proven.includes(x)),
            class: 'auto',
            source: 'manga-credits',
            reason: null,
            evidence: { credits: { removed: proven.map((x) => ({ name: x, why: why(x) })) } },
          },
          calibreIll,
        );
      }
    }
  }

  // Series and number together (Calibre's series and series_index).
  const fse = field<{ name: string | null }>(
    'se',
    { name: v.se },
    d.auto.se,
    'The online sources do not confirm the series',
  );
  const fix = field<{ n: number | null }>(
    'ix',
    { n: v.ix ?? d.numberGuess?.value ?? null },
    d.auto.ix,
    d.numberGuess
      ? `The number is a best guess (${d.numberGuess.rule})`
      : 'The online sources do not confirm the number',
  );
  const seName = fse.value?.name ?? null;
  const decidedSeries = seName ? pyStrip(lightNormalize(seName)) : null;
  // One spelling per series across the library (series-spelling.ts); a value the user set is
  // never changed.
  const respell = (n: string | null) =>
    n && input.seriesSpelling && fse.ai?.source !== 'user'
      ? spellingOf(input.seriesSpelling, n)
      : n;
  const oldName = extras?.series ?? null;
  // A series name stage 4 wrote and Calibre still holds keeps its spelling when the decision
  // names the same series: only its number may change (series-order stop 2: index-only changes
  // counted with the decided spelling flipped the one-spelling choice of 21 series and respelled
  // 346 books, 〈Infinite Dendrogram〉 to <Infinite Dendrogram>, ！ to !).
  const writtenName =
    oldName &&
    fse.ai?.source !== 'user' &&
    input.applied.has('series') &&
    stillAsWritten('series', input.applied.get('series'), {
      name: oldName,
      index: extras?.seriesIndex ?? null,
    }) &&
    ((input.applied.get('series') ?? {}) as { name?: string | null }).name === oldName
      ? oldName
      : null;
  // (Not a name merged away since it was written: new arrivals wrote 忘却探偵シリーズ after the
  // merge into 忘却探偵, and keeping it would hold the books outside the merged series.)
  // (Nor a name wrapped whole in 「」/『』: the brackets go, rules 23.)
  const keepWritten =
    !!writtenName &&
    !wrappedSeries(writtenName) &&
    !!decidedSeries &&
    seriesKey(decidedSeries) === seriesKey(writtenName) &&
    !input.mergedInto?.has(seriesKey(writtenName));
  // R3 (series audit, 2026-12-03): a series the cleanup wrote, still as written, stays when stage
  // 4 decides no series today (absence is no evidence); the series step may give it a number,
  // written automatically only from the book itself or its store list (nameKept below).
  const keptAbsent =
    !decidedSeries &&
    !!writtenName &&
    !wrappedSeries(writtenName) &&
    !input.mergedInto?.has(seriesKey(writtenName)) &&
    !!input.seriesOrder;
  // A name merged into the book's current one (series under two names): Calibre's name stays,
  // only the number may change.
  const keepMerged =
    !keepWritten &&
    !!oldName &&
    !!decidedSeries &&
    fse.ai?.source !== 'user' &&
    !!input.mergedSeries?.get(seriesKey(oldName))?.has(seriesKey(decidedSeries));
  // A decision naming a series merged into another name, the book under neither: the kept name
  // (as the merge wrote it, in the library's chosen spelling).
  const mergedName =
    !keepWritten && !keepMerged && !!decidedSeries && fse.ai?.source !== 'user'
      ? (input.mergedInto?.get(seriesKey(decidedSeries)) ?? null)
      : null;
  const keptMerged =
    mergedName !== null && oldName !== null && seriesKey(oldName) === seriesKey(mergedName)
      ? oldName
      : mergedName !== null
        ? respell(mergedName)
        : null;
  // A name wrapped whole in 「」/『』 is written without them, however it came (the decision, a
  // merge, Calibre's own name kept; rules 23: 「六とん」 beside 六とん); a value the user set never.
  const unwrap = (n: string | null) => (n && fse.ai?.source !== 'user' ? unwrapSeries(n) : n);
  const named = unwrap(
    keepWritten || keptAbsent
      ? writtenName
      : keepMerged
        ? oldName
        : keptMerged !== null
          ? keptMerged
          : respell(decidedSeries),
  );
  // A series Calibre holds under two spellings: the one spelling, whichever way the name came
  // (2026-11-28: each side was kept as written, 最強少年はチートな(元)/（元）貴族だった stayed split).
  const unsplit =
    named && fse.ai?.source !== 'user'
      ? unwrap(input.calibreSplit?.get(seriesKey(named)) ?? null)
      : null;
  const series = unsplit ?? named;
  const spelling =
    unsplit !== null && unsplit !== named
      ? { spelling: { asDecided: decidedSeries, split: true } }
      : keepWritten || keptAbsent
        ? { spelling: { asDecided: writtenName } }
        : keepMerged || keptMerged !== null
          ? { spelling: { asDecided: decidedSeries, merged: true } }
          : series !== decidedSeries
            ? { spelling: { asDecided: decidedSeries } }
            : undefined;
  // The series step's choice (series-order.ts): the number from what the series' sources print,
  // a best guess marked with its reason, or a problem for review.
  const so = series ? (input.seriesOrder ?? null) : null;
  const index = so ? so.index : (fix.value?.n ?? null);
  const oldSeries = { name: extras?.series ?? null, index: extras?.seriesIndex ?? null };
  const newSeries = { name: series, index: series ? index : null };
  // Calibre's own name kept (no change proposed) but spelled another way than the series' chosen
  // spelling: only the spelling changes, the number stays.
  // (A written name wrapped whole in 「」/『』 loses them too: rules 23.)
  // R4 (series audit, 2026-12-03): the one spelling of a series Calibre holds under two (the
  // user's first; a split-off series in its parent's spelling) also for a name the cleanup wrote,
  // Series from RanobeDB's included: a written name kept its spelling only against the decision's
  // (辺境モブ貴族…? stayed beside the user's ？, 本好きの下剋上~…~ 短編集 beside 〜…〜).
  const splitNow =
    oldSeries.name && fse.ai?.source !== 'user'
      ? unwrap(input.calibreSplit?.get(seriesKey(oldSeries.name)) ?? null)
      : null;
  const chosenNow =
    splitNow && splitNow !== oldSeries.name
      ? splitNow
      : !writtenName || wrappedSeries(writtenName)
        ? unwrap(respell(oldSeries.name))
        : null;
  let seriesProposed = false;
  // A series Series from RanobeDB wrote and Calibre still holds as written is the book's (the
  // re-decision of 2026-12-02 on a live copy: 30 of its 539 books came back as automatic changes
  // undoing it, NARUTO―ナルト― 木ノ葉秘伝 to NARUTO 4, デート・ア・ライブ アンコール4 onto the main
  // series' 4, 【雷魔術】 dropped from 雷帝の軌跡's name; 165 more as review items).
  const rdbKept =
    !!input.appliedRdb?.has('series') &&
    fse.ai?.source !== 'user' &&
    input.applied.has('series') &&
    stillAsWritten('series', input.applied.get('series'), oldSeries);
  // Calibre's name and number kept, only its 「」/『』 dropped: a spelling change (below), whatever
  // the decision's confirmation (rules 23).
  const onlyUnwrapped =
    oldSeries.name !== null &&
    newSeries.name !== oldSeries.name &&
    newSeries.name === unwrap(oldSeries.name) &&
    newSeries.index === oldSeries.index;
  // R4 (rehearsal of 2026-12-03): the same for a decision that only spells Calibre's name the
  // series' one way, its number Calibre's: written as the spelling change below, whatever the
  // decision's confirmation (この素晴らしい世界に祝福を！エクストラ 1 and 8 and きゅーきゅーキュート！SS 1,
  // numbers only guessed, were held while their series-mates were respelled: one series under two
  // spellings in Calibre).
  const onlyRespelled =
    oldSeries.name !== null &&
    newSeries.name !== null &&
    newSeries.name !== oldSeries.name &&
    newSeries.name === chosenNow &&
    seriesKey(newSeries.name) === seriesKey(oldSeries.name) &&
    newSeries.index === oldSeries.index;
  // Cleanup leftovers, item 4e (decision Q6 A): a booklet the cleanup wrote into a series of its
  // own (「お兄ちゃんはおしまい! 小冊子」) goes to its main series on N.1 when its title prints the
  // volume it came with (「…」お兄ちゃんはおしまい！7巻 特装版小冊子電子版 → 7.1) and that volume is in
  // the library; else (no volume printed: ゆるゆり, 大室家) to review with the main series.
  const booklet = bookletOf(book.title);
  const bookletWritten =
    !!booklet &&
    fse.ai?.source !== 'user' &&
    input.applied.has('series') &&
    stillAsWritten('series', input.applied.get('series'), oldSeries) &&
    oldSeries.name !== null &&
    /小冊子/u.test(nfkc(oldSeries.name));
  if (booklet && bookletWritten) {
    const held = input.seriesHeld?.(booklet.series) ?? null;
    const name = held?.name ?? booklet.series;
    const at = booklet.volume !== null ? Math.round((booklet.volume + 0.1) * 100) / 100 : null;
    const sure = at !== null && !!held?.numbers.has(booklet.volume!) && !held.numbers.has(at);
    if (name !== oldSeries.name || at !== oldSeries.index) {
      seriesProposed = true;
      push(
        {
          field: 'series',
          old: oldSeries,
          new: { name, index: at },
          class: sure ? 'auto' : 'review',
          source: 'booklet',
          reason: sure
            ? null
            : at === null
              ? 'A booklet: its title prints no volume of the series'
              : held?.numbers.has(at)
                ? `Another book of the series is on ${at}`
                : `Volume ${booklet.volume} of the series is not in the library`,
          evidence: { booklet: { volume: booklet.volume } },
        },
        oldSeries,
      );
    }
  }
  if (
    !bookletWritten &&
    !rdbKept &&
    !onlyUnwrapped &&
    !onlyRespelled &&
    (fse.value !== null || keptAbsent) &&
    (N(newSeries.name ?? '') !== N(oldSeries.name ?? '') ||
      newSeries.index !== oldSeries.index ||
      (newSeries.name !== null && newSeries.name !== oldSeries.name && spelling !== undefined))
  ) {
    seriesProposed = true;
    // A series stage 4 wrote is never removed automatically: removing it means the evidence it
    // was written from changed (series-order stop 2: 31 books whose pick changed would have lost
    // ハリー・ポッター #6, 源氏物語 #42, 十津川警部シリーズ #56…). It goes to review.
    const removesWritten = newSeries.name === null && !!writtenName;
    // A number the series step gives that the book's own decided number (store, rules, models)
    // doesn't (the live Preview of rules 8, 2026-11-22: numbers read from a subtitle, 「文豪
    // ストレイドッグス 55Minutes」 4 -> 55, 「…社畜勇者(28)…」 1 -> 28; 「ひめゆり1,2,3」 3.9 -> 1;
    // 「テイマーさん… 2」 2 -> 1 as a first volume): one source only, to review. The user's
    // conventions over the series' agreed numbers stay automatic: volumes in parts and arcs
    // counted straight through, where the book's decided number is the one Calibre has. A number
    // the cleanup wrote is changed only by those conventions (rules 7; 本好きの下剋上 第五部 IX
    // written 30, the models asked again said 9).
    const decidedN = fix.value?.n ?? null;
    // Two of the conventions are automatic whatever number the book was decided with: a work in
    // parts numbered by its 上/中/下 marks, and arcs counted straight through by the series list
    // (rules 11: every one of the 30 held reviews of these two kinds checked by hand, 28 right
    // after the change, 1 right before and after, 1 not decidable, none made wrong).
    // Also RanobeDB's places where two other volumes of the list sit on theirs, and side books
    // after the count of the list's main volumes before them (rules 11: the census of all 214
    // held RanobeDB and side-book reviews, 2026-11-25: 18 and 8 right, none wrong).
    // And a later part's volume on its place in the series list beside two volumes on theirs
    // (rules 12: every book of the library it places, 24 in 4 series, right; 本好き 第五部).
    // And a side book listed after the volume just before it, none missing between them, its
    // date agreeing and both neighbours on their numbers (rules 12: the 20 books of the library
    // it moves, 19 right by the labels or before and after, 1 by its publisher's date).
    // And a side book right after a side book on its number in RanobeDB's list, only side
    // entries (or none) between them and the dates agreeing (rules 31: このすば よりみち4回目！).
    // And, rules 33, a work's own count inside the series on its list place beside volumes on
    // theirs (NEXT BOX GTAきみとあさまで I-IV), and Amazon's list place where Amazon's list orders
    // the series against RanobeDB's, two volumes on theirs beside it (無責任シリーズ 外伝, キッズ:
    // counted straight through as Amazon numbers them, the user's rule).
    const convention =
      !!so &&
      ((/^the reading order/u.test(so.from) && decidedN !== null && decidedN === oldSeries.index) ||
        so.from === 'its own title (上/中/下)' ||
        so.from === RDB_PLACE_SURE ||
        so.from === PART_PLACE ||
        so.from === SUBWORK_PLACE ||
        so.from === AMAZON_PLACE_SURE ||
        so.from === EPISODE_PLACE ||
        so.from === ISSUE_PLACE ||
        so.from.startsWith(`a side book ${SIDE_LISTED_SURE} after volume `) ||
        so.from.startsWith(`a side book ${SIDE_COUNTED} after volume `) ||
        so.from.startsWith(`a side book ${SIDE_AFTER_SIDE} after volume `) ||
        /^the reading order \(the series list/u.test(so.from));
    // A number written as a best guess is not kept against a confirmed one ((仮)花嫁 3 and 8).
    const writtenIndex =
      !input.appliedGuess?.has('series') &&
      input.applied.has('series') &&
      stillAsWritten('series', input.applied.get('series'), oldSeries) &&
      oldSeries.index !== null;
    // A title that prints the number plainly after the name is a source of its own (「闇の皇太子
    // 19 光と闇のロマンス」: Calibre 18.5): measured right on 25 of 26 labeled books.
    const titlePrints =
      !!so &&
      so.from === 'its own title' &&
      newSeries.index !== null &&
      [input.book.title, d.values.t].some(
        (t) => typeof t === 'string' && plainVolume(t, series!) === newSeries.index,
      );
    const loneNumber =
      !!so &&
      newSeries.index !== oldSeries.index &&
      (oldSeries.name !== null || newSeries.index !== null) &&
      !convention &&
      !titlePrints &&
      (newSeries.index !== decidedN || writtenIndex);
    // The series Calibre holds kept (only its number changes), the number from the book itself
    // (its own title, its 上/中/下, an omnibus' range) or Amazon's list agreeing: whether the
    // name is confirmed is no matter (2026-11-28: 鳴門秘帖 05 剣山の巻, its title printing 5,
    // waited as "a best guess" over Calibre's 3 because the models' name was flagged; a list
    // place alone in a flagged series is not enough: 無責任シリーズ's RanobeDB places, Amazon's
    // differing, and ダマスカス・ハート〈下〉's recount stay in review).
    const ownNumber =
      !!so &&
      (so.from === 'its own title' ||
        so.from === 'its own title (上/中/下)' ||
        so.from === EPISODE_PLACE ||
        so.from === ISSUE_PLACE ||
        so.from.startsWith('an omnibus of volumes up to ') ||
        !!so.storeAgrees);
    const nameKept =
      ownNumber &&
      newSeries.name !== null &&
      oldSeries.name !== null &&
      seriesKey(newSeries.name) === seriesKey(oldSeries.name);
    // R3: a name kept only because the cleanup wrote it goes on automatically only with a number
    // the book itself or its store list backs.
    const nameAuto = keptAbsent ? nameKept : fse.auto || nameKept;
    const nameUnconfirmed = (fse.unconfirmed || keptAbsent) && !nameKept;
    const auto =
      !removesWritten &&
      !loneNumber &&
      (so ? nameAuto && !so.review : fse.auto && (newSeries.name === null || fix.auto));
    const unconfirmed = so
      ? nameUnconfirmed || so.guess
      : fse.unconfirmed || (newSeries.name !== null && fix.unconfirmed);
    const both = {
      unconfirmed,
      strong: fse.strong || fix.strong,
      ai: fse.ai || fix.ai ? { series: fse.ai, number: fix.ai } : null,
    };
    push(
      withAi(
        {
          field: 'series',
          old: oldSeries,
          new: newSeries,
          class: auto ? 'auto' : 'review',
          source: srcOf(
            fse.ai && fse.ai.source !== 'rules' ? fse : fix,
            d.trace.amazonIdentified && d.trace.amazon?.se
              ? src
              : d.trace.ranobedbIdentified
                ? 'ranobedb'
                : 'rules',
          ),
          reason: removesWritten
            ? 'Would remove a series the cleanup wrote'
            : loneNumber && !so?.review && !so?.guess && !nameUnconfirmed
              ? writtenIndex && newSeries.index === decidedN
                ? 'Would replace a number the cleanup wrote'
                : `The series order gives ${newSeries.index ?? 'no number'}; the book's own sources give ${decidedN ?? 'none'}`
              : so
                ? (so.review ??
                  (keptAbsent && !nameKept
                    ? (so.guess && so.reason) ||
                      'Stage 4 decides no series now; the series the cleanup wrote is kept'
                    : nameUnconfirmed || !nameAuto
                      ? fse.reason
                      : so.guess
                        ? so.reason
                        : null))
                : auto && !unconfirmed
                  ? null
                  : fse.unconfirmed || !fse.auto
                    ? fse.reason
                    : fix.reason,
          evidence:
            so || spelling
              ? {
                  ...(spelling ?? {}),
                  ...(so
                    ? {
                        seriesOrder: { from: so.from, ...(so.reason ? { reason: so.reason } : {}) },
                      }
                    : {}),
                }
              : undefined,
        },
        both,
      ),
      oldSeries,
    );
  }
  if (!seriesProposed && oldSeries.name && chosenNow && chosenNow !== oldSeries.name) {
    push(
      {
        field: 'series',
        old: oldSeries,
        new: { name: chosenNow, index: oldSeries.index },
        class: 'auto',
        source: 'spelling',
        reason: null,
        evidence: {
          spelling: {
            asDecided: oldSeries.name,
            ...(chosenNow === splitNow ? { split: true } : {}),
          },
        },
      },
      oldSeries,
    );
  }

  // Format and edition kind (no Calibre field yet; stage 5 makes the format a tag); decided
  // above, with the other fields.
  if (ffmt.value !== null)
    push(
      withAi(
        {
          field: 'format',
          old: null,
          new: ffmt.value,
          class: ffmt.auto ? 'auto' : 'review',
          source: srcOf(ffmt, ffmt.auto && !ffmt.unconfirmed ? src : 'rules'),
          reason: ffmt.reason,
        },
        ffmt,
      ),
      null,
    );
  push(
    {
      field: 'kind',
      old: null,
      new: v.kind,
      class: 'auto',
      source: 'file',
      reason: null,
      evidence: d.kindMarker ? { marker: d.kindMarker } : undefined,
    },
    null,
  );

  // Description
  // The description case of setup E: both models say Amazon's result is this book (not when the
  // rules set Amazon aside: it lists the book as manga while the file has text).
  const { source: dsrc, text } = chooseDescription(
    record,
    !!input.ai?.asked && !!input.ai.amazonIsBook && !d.amazonRejected,
  );
  if (text) {
    const cleaned = cleanDescription(text);
    if (
      cleaned.text !== (extras?.comments ?? '') &&
      !onlySpacing(extras?.comments, cleaned.text) &&
      !sameText(extras?.comments, cleaned.text)
    ) {
      // Rules 28: never another volume's description (the record prints 7 after the title the
      // book prints with no number) or the other kind of edition's (the novel's blurb on its manga).
      const fromAmazon = /^amazon/u.test(dsrc ?? '');
      const otherVolume =
        fromAmazon && amazonTitle ? recordVolumeBeyondTitle(book.title, amazonTitle) : null;
      // A picture book (image-only) may be a novel's scan: the novel's record is the other kind
      // only when the rules did not identify it as the book (ロリのヒモ 1, the comic, took the
      // MF文庫J novel's blurb from the models' match).
      const otherKind =
        fromAmazon &&
        otherKindRecord(
          amazonTitle,
          ffmt.value === 'manga' || (ffmt.value === 'image-only' && !d.trace.amazonIdentified),
        );
      // The description Calibre holds is the text of a BOOK☆WALKER page proven another author's
      // book (analysis.ts other_author), and this one comes from the book's own record (Amazon's,
      // or the BOOK☆WALKER page stage 4 holds now), which credits one of its authors: written
      // automatically, though the cleanup wrote the one it replaces (the user, 2026-12-15: "fix
      // the bug automatically"; measured that day: 41 books hold such a description).
      const oa = (
        record.bookwalker as
          | { other_author?: { url: string; description: string | null; form?: PageForm } }
          | null
          | undefined
      )?.other_author;
      const bwNow = record.bookwalker?.detail as
        | { title?: string | null; keywords?: string | null; credits?: BwCredit[] }
        | null
        | undefined;
      const credited = fromAmazon
        ? pageAuthor(book.authors, {
            title: amazonTitle ?? '',
            keywords: '',
            credits: (record.amazon?.product?.authors ?? []).map((a) => ({
              role: a.role || '著',
              name: a.name,
            })),
          }).verdict
        : /^bookwalker/u.test(dsrc ?? '') && bwNow
          ? pageAuthor(book.authors, {
              title: bwNow.title ?? '',
              keywords: bwNow.keywords ?? '',
              credits: bwNow.credits ?? [],
            }).verdict
          : 'unproven';
      // Such a book's Amazon record naming another author too (ギフテッド, 鈴木涼美: the record is
      // 藤野恵美's): its description is another book's again, and is not offered.
      // A page set aside as the same work's other form (the manga's on the novel): the record
      // that replaces its text must be the book's own form, by its label (kind.ts amazonKind) or
      // the store's category; a record of the other form again is not offered.
      const ownForm = oa?.form ? (oa.form === 'comic' ? 'text' : 'comic') : null;
      const recordForm = fromAmazon
        ? amazonKind(amazonTitle ?? '')
        : bwNow
          ? pageForm({ keywords: bwNow.keywords ?? '' })
          : null;
      const offered =
        !(oa && fromAmazon && credited === 'wrong') &&
        !(oa?.form && fromAmazon && recordForm === oa.form);
      const wrongPage =
        !!oa?.description &&
        sameText(extras?.comments, cleanDescription(oa.description).text) &&
        credited === 'kept' &&
        (!ownForm || recordForm === ownForm)
          ? oa.url
          : null;
      if (offered)
        push(
          {
            field: 'description',
            old: extras?.comments ?? null,
            new: cleaned.text,
            class: otherVolume !== null || otherKind ? 'review' : 'auto',
            source: dsrc ?? 'none',
            reason:
              otherVolume !== null
                ? `The store record is volume ${otherVolume}; the book's title prints no number`
                : otherKind
                  ? "The store record is the other kind of edition (a novel's, not the manga's)"
                  : null,
            evidence:
              cleaned.removed.length || wrongPage
                ? {
                    ...(cleaned.removed.length
                      ? { removed: cleaned.removed as RemovedLine[] }
                      : {}),
                    ...(wrongPage ? { wrongPage } : {}),
                  }
                : undefined,
          },
          extras?.comments ?? null,
          'description',
        );
    }
  } else if (
    isProcessed(book.tags, book.marks) &&
    extras?.comments &&
    // Only the Google run's description: never on a book the cleanup wrote one for (the live
    // Preview of 2026-11-22 would have cleared 16 that stage 4 wrote from Amazon, after the
    // models were asked again and disagreed about Amazon's record).
    !input.applied.has('description')
  ) {
    // Rules 27: only a description proven another book's is cleared (desc.ts
    // googleDescriptionWrong); 7 of the 9 the rule cleared were right for their book (A History of
    // the Federal Reserve). Any other stays as Calibre has it.
    const anotherBook = googleDescriptionWrong(extras.comments, {
      title: book.title,
      fileText: `${record.file.front_text ?? ''}${record.file.colophon_text ?? ''}`,
      fileJapanese: ((record.file.language as string[] | undefined) ?? []).includes('ja'),
    });
    if (anotherBook)
      push(
        {
          field: 'description',
          old: extras.comments,
          new: '',
          class: 'auto',
          source: 'rules',
          reason: null,
          evidence: {
            rule: 'No confirmed description; the Google Books run wrote this one',
            anotherBook,
          },
        },
        extras.comments,
      );
  }

  // Cover: only a small file cover replaced by the same picture; a 帯 cover only without any cover.
  const c = input.cover;
  if (c && c.url && c.storeSide !== null) {
    const noCover = !book.hasCover && c.fileSide === null;
    const small = c.fileSide !== null && c.fileSide < input.smallCoverPx;
    const same = c.distance !== null && c.distance <= input.sameDistance;
    if ((small && same && c.storeSide > (c.fileSide ?? 0)) || noCover) {
      push(
        {
          field: 'cover',
          old: book.hasCover,
          new: { url: c.url, side: c.storeSide },
          class: 'auto',
          source: src,
          reason: null,
          evidence: { ...c, hadCover: book.hasCover, lastModified: book.lastModified },
        },
        book.hasCover,
      );
    } else if (small || noCover) {
      push(
        {
          field: 'cover',
          old: book.hasCover,
          new: { url: c.url, side: c.storeSide },
          class: 'review',
          source: src,
          reason: same
            ? 'The store cover is not larger'
            : 'The store cover is another picture (a 帯 version or another edition)',
          evidence: { ...c, hadCover: book.hasCover, lastModified: book.lastModified },
        },
        book.hasCover,
      );
    }
  }

  // Identifiers: the fixed keys, ids only from accepted matches (decided 2026-11-15).
  const ids: Record<string, string> = { ...book.identifiers };
  const added: Record<string, string> = {};
  // Never a value another book of the library holds unless the two are one book (the user,
  // 2026-11-28: the same id only on the same book; 読書メーター's store list had given one ISBN to
  // several volumes).
  const elsewhere: Record<string, string> = {};
  const otherEdition: Record<string, string> = {};
  const unproven: Record<string, BwProofHold> = {};
  for (const [k, val] of evidenceStoreIds(d, record, v, input.bookmeter, input.natively)) {
    if (!val || ids[k] === val) continue;
    // Rules 39: the novel's records on a picture file whose comic is listed (stage4-rules.ts).
    if (d.comicListed) continue;
    // Rules 39: RanobeDB lists novels only, so its entry is never a manga's or a picture book's
    // (a re-decide offered 63 manga-library manga their novel's entry automatically: ありふれた職業で
    // 世界最強 1-14, 異世界のんびり農家; More direct links' novelSiteOnPictures, 2026-12-21).
    if (k === 'ranobedb' && (MANGA_FORMATS.has(d.values.fmt) || book.tags.includes('マンガ')))
      continue;
    if (ids[k] && ids[k] !== val) continue; // never replace an id Calibre already has
    if (input.takenOff?.(k, val)) continue; // taken off by a later pass: never put back
    if (input.heldElsewhere?.(k, val)) {
      elsewhere[k] = val;
      continue;
    }
    if (input.otherVolume?.(k, val)) {
      elsewhere[k] = val;
      continue;
    }
    // Never a BOOK☆WALKER page of another imprint than the book's own Amazon record names (雪国:
    // the file is 角川文庫's, the page read was 新潮文庫's; 2026-12-16): two editions, one of the
    // two records is not this book's, so the id is not added.
    if (
      k === 'bookwalker' &&
      d.trace.amazonIdentified &&
      bwDetailOf(record, val) &&
      otherImprint(
        (record.amazon?.product as { title?: string } | null | undefined)?.title,
        bwDetailOf(record, val),
      )
    ) {
      otherEdition[k] = val;
      continue;
    }
    // Rules 39: a BOOK☆WALKER id only when its own page, read, is this book's edition (bw-proof.ts:
    // 8番出口's listing id answered "not found"; 青空文庫 files given 新潮文庫's page).
    if (k === 'bookwalker') {
      const why = bwProofHold(record, val, {
        authors: book.authors,
        illustrators: book.illustrators,
      });
      if (why) {
        unproven[val] = why;
        continue;
      }
    }
    ids[k] = val;
    added[k] = val;
  }
  if (Object.keys(added).length) {
    push(
      {
        field: 'identifiers',
        old: book.identifiers,
        new: ids,
        class: 'auto',
        source: Object.keys(added).join(','),
        reason: null,
        evidence: {
          added,
          ...(Object.keys(elsewhere).length ? { heldElsewhere: elsewhere } : {}),
          ...(Object.keys(otherEdition).length ? { otherImprint: otherEdition } : {}),
          ...(Object.keys(unproven).length ? { bookwalkerUnproven: unproven } : {}),
          ...(input.heldListing ? { heldListing: input.heldListing } : {}),
        },
      },
      book.identifiers,
    );
  }

  // Author readings (author_sort), credited to Web NDL Authorities; generated ones marked.
  // Of the authors Calibre holds after the write (a reading for authors left to review would not
  // match the names Calibre shows).
  const names = authorsAfter;
  const parts = names.map((n) => input.readings.get(n) ?? input.readings.get(nfkc(n)));
  if (names.length && parts.every((p) => p)) {
    const sort = parts.map((p) => p!.reading).join(' & ');
    const generated = parts.some((p) => p!.source === 'generated');
    // Namesakes NDL reads differently (渡部正和: ワタナベ, ワタベ): which one is meant is a guess.
    const ambiguous = parts.some((p) => p!.ambiguous);
    // Calibre's value with NDL's notes left out and nothing else changed ("アオキ, クニコ,
    // トウゲイカ" written by stage 4 before READINGS_VERSION 1): a correction, written however
    // sure the reading is (the reading itself stays as it is).
    const noted = new Map(parts.filter((p) => p!.noted).map((p) => [p!.noted!, p!.reading]));
    const notesOut =
      noted.size > 0 &&
      book.authorSort !== null &&
      book.authorSort
        .split(' & ')
        .map((x) => noted.get(x) ?? x)
        .join(' & ') === sort;
    if (sort !== book.authorSort) {
      push(
        {
          field: 'author_sort',
          old: book.authorSort,
          new: sort,
          class: 'auto',
          source: generated ? 'generated' : 'ndl',
          reason: notesOut
            ? null
            : generated
              ? 'Generated reading: listed for spot checks'
              : ambiguous
                ? 'Namesakes are read differently: listed, not written'
                : null,
          // A generated reading is a guess (植西聰 would be 「ウエニシ, ソウ」; it is Akira).
          evidence: {
            credit: 'Web NDL Authorities',
            names,
            ...(notesOut
              ? { notesOut: true }
              : generated || ambiguous
                ? { unconfirmed: true }
                : {}),
          },
        },
        book.authorSort,
      );
    }
  }
  // Rules 28 (rules28.ts): a book nothing names (a title of only a number: 「8 | mokuro」 found
  // イクサガミ（８）) or a picture file too short for the novel its record is (a 10-page SS got
  // 女神の化身XII's title and ids): only what the file itself gives stays automatic.
  // A title of only a number names a book with an author of its own (川島誠's 「800」).
  const nameless =
    book.authors.every((a) => /^unknown$/iu.test(a.trim())) &&
    identityless([book.title, record.file.opf_title ?? null]);
  const rdbTitle = record.ranobedb?.book?.title_orig ?? null;
  const tooShort =
    !nameless &&
    tooShortForNovel(record.file) &&
    (d.trace.ranobedbIdentified || otherKindRecord(amazonTitle, true)) &&
    ![book.title, amazonTitle, rdbTitle].some(shortWorkTitle);
  if (nameless || tooShort)
    for (const p of out)
      if (p.class === 'auto' && !FILE_SOURCES.has(p.source) && !FILE_FIELDS.has(p.field)) {
        p.class = 'review';
        p.reason = nameless
          ? 'The title is only a number: no record can be proven this book'
          : `A file of ${record.file.images ?? 0} pictures is not the novel its record is`;
      }
  // Rules 39: a picture file on a light novel's record with a comic of its title listed: no value
  // from the records is proven the book's (今日から俺はロリのヒモ!: the novel's blurb and
  // illustrator, held before only because its store ids were offered to several books).
  if (d.comicListed)
    for (const p of out)
      if (p.class === 'auto' && !FILE_SOURCES.has(p.source) && p.field !== 'kind') {
        p.class = 'review';
        p.reason = COMIC_LISTED_REASON;
      }
  // Cleanup leftovers' live Preview (2026-12-08): a book whose BOOK☆WALKER page the text pages'
  // pass set aside as another book (analysis.ts TEXT_PAGES_VERSION) had that page holding these
  // fields in review; without it, the values the stores and the models give became automatic
  // and were measured wrong (オールタイムベスト小説100 a novel, 平家物語 巻第十 at 65, 出逢い respelled
  // 出会い, a free sample's 【無料お試し版】 dropped). They stay in review on such books.
  // A format whose tag Calibre already holds stays: the hold must not take a written tag off
  // (stage 5 keeps the format tag of an automatic format; 4,495 such books kept theirs).
  if (record.bookwalker?.text_aside)
    for (const p of out)
      if (
        p.class === 'auto' &&
        TEXT_ASIDE_HELD.has(p.field) &&
        !(p.evidence as { wrongPage?: unknown } | undefined)?.wrongPage &&
        !(p.field === 'format' && book.tags.includes(FORMAT_TAGS[p.new as Format]?.ja ?? ' '))
      ) {
        p.class = 'review';
        p.reason = TEXT_ASIDE_REASON;
      }
  return holdOtherColourEdition(out, [book.title, record.file.opf_title ?? null]);
}

/**
 * The fields held in review on a book whose BOOK☆WALKER page the text pages' pass set aside,
 * measured on the live Preview's new automatic changes on those books (blind labels): formats,
 * titles, series and illustrators each had wrong or unproven values, and 2 of 12 descriptions
 * were another edition's blurb (徳間's reissue of a サンガ file; a 新潮文庫 解説 the file lacks).
 */
export const TEXT_ASIDE_HELD = new Set(['format', 'title', 'series', 'illustrator', 'description']);
export const TEXT_ASIDE_REASON =
  "The book's BOOK☆WALKER page was another book: this field is held for review without it";

/** Rules 39's hold (stage4-rules.ts comicOfTitleListed). */
const COMIC_LISTED_REASON =
  "A picture file on a light novel's Amazon record, and a comic of its title is listed: the novel scanned or its manga, not proven";

/** Rules 28: proposals that come from the book's own file (or no record), kept by its guards. */
const FILE_SOURCES = new Set(['file', 'colophon', 'title-fit', 'rules', 'ndl', 'generated']);
/** The format and edition kind are read from the file itself (its text and pictures). */
const FILE_FIELDS = new Set(['format', 'kind']);

/** A colour or black-and-white edition's own words in a title or series name (NFKC). */
const COLOUR_EDITION = /カラー版|フルカラー|パートカラー|[[【(（]カラー[\]】)）]/u;
const MONO_EDITION = /モノクロ|白黒版/u;

/** The edition kinds a name marks: 'colour', 'mono' (none for 三ツ星カラーズ). */
export function colourEditionsOf(s: string | null | undefined): Set<'colour' | 'mono'> {
  const t = (s ?? '').normalize('NFKC');
  const out = new Set<'colour' | 'mono'>();
  if (COLOUR_EDITION.test(t)) out.add('colour');
  if (MONO_EDITION.test(t)) out.add('mono');
  return out;
}

export const OTHER_COLOUR_EDITION_REASON =
  "The store's record is another edition (colour or black and white) than the book's own names show";

/**
 * Plan 2's stop 3 (2026-12-01): nine ordinary To LOVEる ダークネス volumes took the カラー版's title,
 * series and description, because the store search found the colour edition and both models
 * agreed on it. A title or series that adds a colour or black-and-white edition mark none of the
 * book's own names carry (Calibre's title and series, the file's title) is the record of another
 * edition: those values, and the description, cover and store ids from that record, go to review.
 * Values already written and still as written are not proposed again, so nothing written changes.
 */
export function holdOtherColourEdition(
  out: Stage4Proposal[],
  ownNames: (string | null | undefined)[],
): Stage4Proposal[] {
  const own = new Set<'colour' | 'mono'>();
  const series = out.find((p) => p.field === 'series');
  const names = [...ownNames, (series?.old as { name?: string | null } | null)?.name ?? null];
  for (const n of names) for (const k of colourEditionsOf(n)) own.add(k);
  const nameOf = (p: Stage4Proposal) =>
    p.field === 'series'
      ? ((p.new as { name?: string | null } | null)?.name ?? null)
      : typeof p.new === 'string'
        ? p.new
        : null;
  let other = false;
  for (const p of out) {
    if (p.class !== 'auto' || (p.field !== 'title' && p.field !== 'series')) continue;
    if ([...colourEditionsOf(nameOf(p))].some((k) => !own.has(k))) other = true;
  }
  if (!other) return out;
  for (const p of out) {
    if (p.class !== 'auto') continue;
    if (!['title', 'series', 'description', 'cover', 'identifiers'].includes(p.field)) continue;
    p.class = 'review';
    p.reason = OTHER_COLOUR_EDITION_REASON;
  }
  return out;
}

/**
 * A description that differs from Calibre's only by its spacing, without more paragraph breaks:
 * no change (the live run of 2026-11-22 proposed 180 such, most taking the breaks away: the same
 * store text formatted another way by another source).
 */
export function onlySpacing(now: string | null | undefined, next: string): boolean {
  if (!now) return false;
  const bare = (s: string) => s.replace(/\s+/gu, '');
  if (bare(now) !== bare(next)) return false;
  const breaks = (s: string) => (s.match(/\n/gu) ?? []).length;
  return breaks(next) <= breaks(now);
}

/** A field without a value in Calibre (a series without its name counts as none). */
export function emptyValue(v: unknown): boolean {
  if (v === null || v === undefined || v === '') return true;
  if (Array.isArray(v)) return v.length === 0;
  if (typeof v === 'object') {
    const o = v as Record<string, unknown>;
    if ('name' in o && 'index' in o) return !o.name;
    return Object.keys(o).length === 0;
  }
  return false;
}

/** Fields a value the cleanup wrote is kept in when deciding again (to review instead). */
export const EDITION_LOST_REASON = "Would drop an edition word the book's own file prints";

const WRITTEN_KEPT = new Set(['description', 'authors', 'illustrator', 'title', 'author_sort']);

/** A company, not a person (「フランク出版」 as the author of a book Calibre had as Unknown). */
const COMPANY = /出版|書房|株式会社|有限会社|\(株\)|（株）/u;

/**
 * Whether a store's title with the volume number only adds that number to the title Calibre has
 * (「グラノール王国遊撃隊 紅玉の涙と奇跡の翼」 -> 「グラノール王国遊撃隊2 …」); not one that brings other words
 * (「城の絵図面」 -> 「城の絵図面: 銭形平次捕物全集第62話 (銭形倶楽部)」, 「講談名作文庫17 寛永三馬術」).
 */
export function onlyNumberAdded(now: string, next: string): boolean {
  const bare = (t: string) =>
    t
      .normalize('NFKC')
      .replace(/[0-9０-９]+(?:\.[0-9]+)?|[(（][0-9]+[)）]|巻|第/gu, '')
      .replace(/[\s、。,.:：!！?？「」『』…・\-—―~～()（）［］[\]]/gu, '');
  return bare(now) === bare(next) && bare(now).length > 0;
}

/**
 * The same description: equal once markup, spacing and punctuation are set aside, or one holding
 * the other whole (a store adding a lead line: 「神獣ちゃんとドキドキ子育て生活！ ある日…」). No change.
 */
export function sameText(now: string | null | undefined, next: string): boolean {
  if (!now) return false;
  const bare = (t: string) =>
    t
      .normalize('NFKC')
      .replace(/<[^>]+>/gu, '')
      .replace(/[\s、。,.!！?？「」『』…・\-—―~～☆★]/gu, '');
  const a = bare(now);
  const b = bare(next);
  if (!a || !b) return false;
  return a === b || (a.length >= 40 && b.includes(a)) || (b.length >= 40 && a.includes(b));
}

/** An author's reading for author_sort (ReadingLookup in analysis.ts). */
export interface AuthorReading {
  reading: string;
  source: 'ndl' | 'generated';
  /** Namesakes in NDL read the name differently: a best guess. */
  ambiguous?: boolean;
  /** The reading as stored before NDL's notes were left out (READINGS_VERSION 1). */
  noted?: string | null;
}

/** The title of the book's stored BOOK☆WALKER page when it is the page of this id; else null. */
function bwDetailOf(record: RefRecord, id: string): string | null {
  const d = record.bookwalker?.detail as { url?: string; title?: string } | null | undefined;
  return d?.url?.includes(`/de${id}`) ? (d.title ?? null) : null;
}

/**
 * The store ids stage 4's own evidence gives a book, in the order they are added: its accepted
 * Amazon, RanobeDB and BOOK☆WALKER records, its 読書メーター listing and that listing's store
 * list, Natively's id. Shared by the identifiers proposal and the pass over shared ids
 * (shared-ids/pass.ts: a book owns a value its own evidence gives).
 */
export function evidenceStoreIds(
  d: Stage4Decision,
  record: RefRecord,
  v: { t: string | null; se: string | null },
  bookmeter: { id: string; stores: StoreIds } | null,
  natively: string | null,
): [string, string | null | undefined][] {
  const out: [string, string | null | undefined][] = [];
  // Rules 17: NDL's record confirms a manga's credits, not its store records: their ids are
  // accepted as before the record (rehearsal: 26 books would otherwise have gained store ids).
  const au = d.trace.mangaCredits === 'ndl' ? !!d.trace.ndl?.auBefore : d.auto.au;
  // Rules 29: or the volume two sources agree on (their series names may differ), for a single
  // volume only, its special editions too (a 合本 holding 1-2 sits on volume 1's place; a sample or
  // a bonus is not the volume).
  const volumeSure =
    !!d.trace.volumeSure && (d.values.kind === 'full' || d.values.kind === 'special edition');
  const accepted = d.auto.t && au && d.auto.fmt && (d.auto.ix || v.se === null || volumeSure);
  const prod = record.amazon?.product as { asin?: string | null } | null | undefined;
  if (d.trace.amazonIdentified && accepted) out.push([AMAZON_JP, prod?.asin ?? null]);
  if (d.trace.ranobedbIdentified && accepted)
    out.push([
      'ranobedb',
      record.ranobedb?.book?.id != null ? String(record.ranobedb.book.id) : null,
    ]);
  const bwUrl = (record.bookwalker?.detail as { url?: string } | null | undefined)?.url;
  const bwId = bwUrl ? /bookwalker\.jp\/de([0-9a-f-]{36})/.exec(bwUrl)?.[1] : null;
  const bwOk =
    accepted && !!bwId && !!d.trace.cleaned.bookwalker && N(d.trace.cleaned.bookwalker) === N(v.t);
  if (bwOk) out.push(['bookwalker', bwId]);
  if (bookmeter) {
    out.push(['bookmeter', bookmeter.id]);
    const st = bookmeter.stores;
    out.push(['isbn', st.isbn]);
    out.push(['rakuten', st.rakuten]);
    out.push(['honto', st.honto]);
    out.push(['ebookjapan', st.ebookjapan]);
    out.push(['unext', st.unext]);
    if (!bwOk) out.push(['bookwalker', st.bookwalker]);
  }
  out.push(['natively', natively]);
  return out;
}
