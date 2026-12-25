/**
 * The chapters a generated audiobook reads (docs/design/audiobook-languages.md 7f). English
 * audiobooks leave out the index at the back: an hour of page numbers in the first one made (the
 * user, 2026-12-24: "Leave it out"). Every other language keeps every chapter. Reading aloud and
 * sentence audio still read any page, the index too. Pure code.
 */
import type { ScriptChapter } from './book-script';

/** "Index", "Subject Index", "Index of Names", "12. General Index". */
const INDEX_TITLE = /^(?:[\p{L}’'&-]+\s+){0,3}ind(?:ex|exes|ices)(?:\s+(?:of|to)\s.+)?$/iu;
/** A sentence's end; an index entry has none ("dopamine, 12–14, 88"). */
const SENTENCE_END = /[.!?…]["'”’)\]]*\s*$/;

/** By its name and by its text: a story's chapter called "Index" is read. */
function isIndex(chapter: ScriptChapter): boolean {
  const title = chapter.title.replace(/^[\s\d.:–—-]+|[\s.:]+$/g, '');
  if (!INDEX_TITLE.test(title)) return false;
  const entries = chapter.sentences.filter((s) => !SENTENCE_END.test(s.text)).length;
  return entries * 2 > chapter.sentences.length;
}

export function spokenChapters(
  chapters: ScriptChapter[],
  language: string,
): { chapters: ScriptChapter[]; leftOut: ScriptChapter[] } {
  if (language !== 'en') return { chapters, leftOut: [] };
  const leftOut = chapters.filter(isIndex);
  // A book that is nothing but an index is still read.
  if (!leftOut.length || leftOut.length === chapters.length) return { chapters, leftOut: [] };
  // Numbered again without a gap: a job's chapters are 0 to their number (chapterOr404).
  const spoken = chapters.filter((c) => !leftOut.includes(c));
  return { chapters: spoken.map((c, index) => ({ ...c, index })), leftOut };
}
