/**
 * English books part C: a file's edition kind from its titles (stage 3, plan P2), the English
 * words for stage3-kinds.ts' Japanese ones. The words are those part B found on the labeled
 * books (english-library-b-stop2.md section 3) and their plain neighbours:
 *
 *   sample   "(sample file, only includes up through …)", "Free Preview", "Excerpt", "Sampler"
 *   omnibus  "Omnibus", "3 Books in 1", "Box Set", "Six Pack", "Complete Series", "Books 1-3",
 *            "… Trilogy" when no single volume is named, titles joined with " + "
 *   special  "Enhanced Edition", "Deluxe Edition", "Illustrated", "Annotated", "With Study
 *            Guide" (an edition with content of its own; a later or revised edition is full)
 *   full     everything else
 *
 * English stores sell no bonus story as a book of its own in the sample, so nothing is "bonus".
 * As in Japanese, an error is on the safe side: a full book taken for a sample or an omnibus is
 * only kept, and the same text both ways overrides a sample (stage3-rules classifyPair).
 */
import type { KindResult } from '../stage3-kinds';

const SAMPLE =
  /\bsample (?:file|chapters?|edition|only)\b|\(\s*(?:free\s+)?(?:sample|preview|excerpt)\b[^)]*\)?|\b(?:free|extended|exclusive) (?:sample|preview|excerpt)\b|\bonly includes up (?:through|to)\b|\bsneak peek\b|\b(?:chapter )?sampler\b/i;

/** Always a collection. */
const OMNIBUS_SURE =
  /\bomnibus\b|\bbox(?:ed)?[\s-]?set\b|\bcomplete (?:series|collection|works|trilogy|saga|novels)\b|\bcollected (?:works|novels)\b|\b\d+\s*-?\s*books?\s*(?:in|-in-)\s*(?:1|one)\b|\b\d+\s+in\s+1\b|\b\d+\s*books?\s*(?:bundle|collection|set)\b|\bbundle\b|\bsix pack\b|\b(?:books?|vol(?:ume)?s?\.?|parts?)\s*\d+\s*(?:[-\u2013\u2014&]|to|and)\s*\d+\b/i;
/** A collection unless the title names one volume of it ("The Hunger Games Trilogy, Book 1"). */
const OMNIBUS_SERIES = /\b(?:trilogy|duology|tetralogy|quartet)\b/i;
const ONE_VOLUME = /(?:\b(?:book|vol(?:ume)?\.?|part|no\.?)\s*|#)\d+\b/i;
/** Two or more titles joined with " + ". */
const PLUS_JOINED = /\S{2,}\s+\+\s+\S{2,}/;

/**
 * Editions with content of their own. A later or revised edition ("Second Edition", "Revised and
 * Updated", "10th Anniversary Edition") is the book's current text, not a special edition: part
 * B's labels call 22 of 22 such books full.
 */
const SPECIAL =
  /\b(?:enhanced|deluxe|special|collector'?s|annotated|illustrated|commemorative)(?:\s+(?:and\s+)?(?:enhanced|deluxe|annotated|illustrated))*(?:\s+edition)?\b|\bwith (?:a )?study guide\b|\bauthor'?s (?:cut|preferred)\b/i;

const norm = (s: string) => s.normalize('NFKC').replace(/_/g, ' ');

function first(re: RegExp, titles: string[]): string | null {
  for (const t of titles) {
    const m = re.exec(t);
    if (m) return m[0].trim();
  }
  return null;
}

/** The kind from every title an English file has (empty ones ignored). */
export function editionKindEn(titles: (string | null | undefined)[]): KindResult {
  const ts = titles.filter((t): t is string => !!t && t.trim() !== '').map(norm);
  const sample = first(SAMPLE, ts);
  if (sample) return { kind: 'sample', marker: sample };
  const sure = first(OMNIBUS_SURE, ts);
  if (sure) return { kind: 'omnibus', marker: sure };
  for (const t of ts) {
    const m = OMNIBUS_SERIES.exec(t);
    if (m && !ONE_VOLUME.test(t)) return { kind: 'omnibus', marker: m[0] };
  }
  const plus = first(PLUS_JOINED, ts);
  if (plus) return { kind: 'omnibus', marker: '+' };
  const special = first(SPECIAL, ts);
  if (special) return { kind: 'special', marker: special };
  return { kind: 'full', marker: null };
}
