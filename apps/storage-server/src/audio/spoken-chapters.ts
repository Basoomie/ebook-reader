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
/** An entry that ends in its pages: "love, 3", "XII, 87n–88n, 149". */
const PAGES = /\d(?:n|f{1,2}|t)?\d*\.?\s*$/;

/** Fewer lines than this are no index, and what stays of a chapter that is one is its heading. */
const FEW = 8;
/** So many entries are an index wherever they stand. */
const LONG = 200;

/**
 * Where the index is in a chapter named so: the stretch with the most entries over sentences
 * [from, to). Some books keep their notes or credits in the same chapter ("Thinking, Fast and
 * Slow"); those are read, and so is a story's chapter called "Index". null: no index here.
 */
function indexLines(chapter: ScriptChapter): [from: number, to: number] | null {
  const title = chapter.title.replace(/^[\s\d.:–—-]+|[\s.:]+$/g, '');
  if (!INDEX_TITLE.test(title)) return null;
  const best = { sum: 0, from: 0, to: 0 };
  let sum = 0;
  let from = 0;
  chapter.sentences.forEach((s, i) => {
    sum += SENTENCE_END.test(s.text) ? -1 : 1;
    if (sum <= 0) {
      sum = 0;
      from = i + 1;
    } else if (sum > best.sum) {
      Object.assign(best, { sum, from, to: i + 1 });
    }
  });
  if (best.to - best.from < FEW) return null;
  // Its heading, and an editor's note about its page numbers, stand before the entries.
  const above = Math.max(0, best.from - FEW);
  const heading = chapter.sentences
    .slice(above, best.from)
    .findIndex((s) => INDEX_TITLE.test(s.text.trim()));
  if (heading >= 0) best.from = above + heading;
  // What follows it ("About the Author", a title page) has no sentence ends either: an index with
  // page numbers ends at its last one.
  const pages = (i: number) => PAGES.test(chapter.sentences[i].text);
  let last = best.to - 1;
  while (last > best.from && !pages(last)) last--;
  const paged = chapter.sentences.slice(best.from, best.to).filter((s) => PAGES.test(s.text));
  if (paged.length * 2 > best.to - best.from) best.to = last + 1;
  // Without page numbers, a list in a chapter such as "Relative Strength Index" looks the same,
  // only never this long.
  else if (best.sum < LONG && (best.to - best.from) * 2 <= chapter.sentences.length) return null;
  const rest = chapter.sentences.length - (best.to - best.from);
  return rest < FEW ? [0, chapter.sentences.length] : [best.from, best.to];
}

export function spokenChapters(
  chapters: ScriptChapter[],
  language: string,
): { chapters: ScriptChapter[]; leftOut: { title: string; characters: number }[] } {
  if (language !== 'en') return { chapters, leftOut: [] };
  const leftOut: { title: string; characters: number }[] = [];
  const spoken: ScriptChapter[] = [];
  for (const chapter of chapters) {
    const lines = indexLines(chapter);
    if (!lines) {
      spoken.push(chapter);
      continue;
    }
    const [from, to] = lines;
    const { sentences, startCharacter } = chapter;
    const at = (i: number) => sentences[i]?.position ?? startCharacter + chapter.characters;
    const characters = to - from === sentences.length ? chapter.characters : at(to) - at(from);
    leftOut.push({ title: chapter.title, characters });
    if (to - from === sentences.length) continue;
    spoken.push({
      ...chapter,
      characters: chapter.characters - characters,
      sentences: [...sentences.slice(0, from), ...sentences.slice(to)],
    });
  }
  // A book that is nothing but an index is still read.
  if (!leftOut.length || !spoken.length) return { chapters, leftOut: [] };
  // Numbered again without a gap: a job's chapters are 0 to their number (chapterOr404).
  return { chapters: spoken.map((c, index) => ({ ...c, index })), leftOut };
}
