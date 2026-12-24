/**
 * Anki cards from a book: the book's text as the models read it, and where a quote is in it.
 *
 * The text comes from the reader's own import (the book script), as the summaries' does, so
 * every position is a reader position. Two things differ from the summaries' text
 * (summaries/book-text.ts, left exactly as it is):
 *
 * - The script trims each sentence, so the spaces between an English paragraph's sentences are
 *   gone. Here the pieces of a paragraph are joined with one space in languages written with
 *   spaces. Read the script with a very large `maxSentence` (CARD_SCRIPT_MAX_SENTENCE): the
 *   audiobook's 120 would cut English sentences in the middle of a word.
 * - A quote's place is kept as a span of the chapter's text, so a card carries the book's own
 *   words (its punctuation and capitals), never a model's retyping of them.
 *
 * A quote counts only when it is found whole and contiguous after the never-invent
 * normalization (`evidenceForm`), as for the summaries.
 */
import { evidenceForm } from '../ai/evidence-check';
import type { BookScript } from '../audio/book-script';
import { isCountedChar } from '../summaries/book-text';

/** No sentence is cut for length: a paragraph's pieces end only where the reader ends them. */
export const CARD_SCRIPT_MAX_SENTENCE = 1_000_000;

/** Languages whose words are not separated by spaces (pieces are joined as they are). */
const NO_SPACES = new Set(['ja', 'zh', 'th', 'lo', 'km', 'my']);

export function writtenWithSpaces(lang: string): boolean {
  return !NO_SPACES.has(lang.toLowerCase().split(/[-_]/)[0]);
}

export interface CardChapter {
  /** 0-based, the reader's chapter order. */
  index: number;
  title: string;
  /** The chapter's text, paragraphs on their own lines. */
  text: string;
}

export interface QuoteSpan {
  chapter: number;
  /** UTF-16 offsets in the chapter's text. */
  start: number;
  end: number;
  /** Reader position of the first character. */
  position: number;
  /** The book's own text of the span. */
  text: string;
}

/**
 * The book for the cards: chapter texts, and the comparison form of the whole book with each
 * form character's chapter, offset and reader position. Built once per book.
 */
export class CardBook {
  readonly chapters: CardChapter[] = [];
  /** Characters of all chapter texts. */
  readonly characters: number;
  private readonly form: string;
  private readonly formChapter: Int32Array;
  /** Offset (in the chapter's text) of the character each form character came from. */
  private readonly formOffset: Int32Array;
  private readonly formPosition: Int32Array;

  constructor(script: BookScript, lang: string) {
    const glue = writtenWithSpaces(lang) ? ' ' : '';
    const parts: string[] = [];
    const chap: number[] = [];
    const offs: number[] = [];
    const pos: number[] = [];
    let total = 0;
    script.chapters.forEach((c, ci) => {
      let text = '';
      let newParagraph = true;
      for (const s of c.sentences) {
        if (!newParagraph) text += glue;
        let counted = 0;
        for (const ch of s.text) {
          const f = evidenceForm(ch);
          for (let k = 0; k < f.length; k++) {
            chap.push(ci);
            offs.push(text.length);
            pos.push(s.position + counted);
          }
          if (f) parts.push(f);
          if (isCountedChar(ch)) counted++;
          text += ch;
        }
        newParagraph = s.paragraphEnd;
        if (s.paragraphEnd) text += '\n';
      }
      text = text.replace(/\n+$/, '');
      this.chapters.push({ index: ci, title: c.title, text });
      total += text.length;
    });
    this.characters = total;
    this.form = parts.join('');
    this.formChapter = Int32Array.from(chap);
    this.formOffset = Int32Array.from(offs);
    this.formPosition = Int32Array.from(pos);
  }

  /**
   * Where the quote is, or null when it isn't in the book whole or is shorter than `minForm`
   * comparison characters. With several places, the first one in `preferChapter`, else the first.
   */
  find(quote: string, minForm: number, preferChapter?: number): QuoteSpan | null {
    const q = evidenceForm(quote);
    if (q.length < minForm) return null;
    let first = -1;
    for (let at = this.form.indexOf(q); at >= 0; at = this.form.indexOf(q, at + 1)) {
      const last = at + q.length - 1;
      // A quote never runs over a chapter's end.
      if (this.formChapter[at] !== this.formChapter[last]) continue;
      if (preferChapter === undefined || this.formChapter[at] === preferChapter)
        return this.span(at, last);
      if (first < 0) first = at;
    }
    return first < 0 ? null : this.span(first, first + q.length - 1);
  }

  private span(at: number, last: number): QuoteSpan {
    const chapter = this.formChapter[at];
    const text = this.chapters[chapter].text;
    const start = this.formOffset[at];
    // The last form character's source character may be two UTF-16 units long.
    const lastAt = this.formOffset[last];
    const end = lastAt + (text.codePointAt(lastAt)! > 0xffff ? 2 : 1);
    return { chapter, start, end, position: this.formPosition[at], text: text.slice(start, end) };
  }

  /** Whether a string (any length) is written anywhere in the book. */
  has(s: string): boolean {
    const f = evidenceForm(s);
    return f.length > 0 && this.form.includes(f);
  }

  /**
   * The text around a span: `chars` characters before and after, widened to whole words. The
   * place a fact's checks read.
   */
  passage(chapter: number, start: number, end: number, chars: number): [number, number] {
    const text = this.chapters[chapter].text;
    let a = Math.max(0, start - chars);
    let b = Math.min(text.length, end + chars);
    while (a > 0 && !/\s/.test(text[a - 1])) a--;
    while (b < text.length && !/\s/.test(text[b])) b++;
    return [a, b];
  }
}

/** Ranges of one chapter merged where they touch or overlap, in order. */
export function mergeRanges(ranges: [number, number][]): [number, number][] {
  const sorted = [...ranges].sort((x, y) => x[0] - y[0] || x[1] - y[1]);
  const out: [number, number][] = [];
  for (const r of sorted) {
    const last = out[out.length - 1];
    if (last && r[0] <= last[1]) last[1] = Math.max(last[1], r[1]);
    else out.push([r[0], r[1]]);
  }
  return out;
}

/**
 * The passages of several spans, as text: one per merged range, chapters in order. `chars` before
 * and after each span, or the span's own.
 */
export function passagesOf(book: CardBook, spans: Span[], chars: number): string[] {
  return pooledPassages(book, [spans], chars).passages;
}

export interface Span {
  chapter: number;
  start: number;
  end: number;
  chars?: number;
}

/**
 * The passages of several lists of spans, each piece of text once, and per list the numbers (from
 * 1) of the passages that hold its spans: cards of one chapter share most of their text, and
 * giving each its own copy sent the same words almost six times (measured 2026-12-23).
 */
export function pooledPassages(
  book: CardBook,
  lists: Span[][],
  chars: number,
): { passages: string[]; of: number[][] } {
  const range = (s: Span) => book.passage(s.chapter, s.start, s.end, s.chars ?? chars);
  const byChapter = new Map<number, [number, number][]>();
  for (const s of lists.flat())
    byChapter.set(s.chapter, [...(byChapter.get(s.chapter) ?? []), range(s)]);
  const merged = [...byChapter.keys()]
    .sort((a, b) => a - b)
    .flatMap((ch) => mergeRanges(byChapter.get(ch)!).map(([a, b]) => ({ ch, a, b })));
  return {
    passages: merged.map((m) => book.chapters[m.ch].text.slice(m.a, m.b)),
    of: lists.map((spans) => {
      const own = new Set<number>();
      for (const s of spans) {
        const [a, b] = range(s);
        own.add(merged.findIndex((m) => m.ch === s.chapter && m.a <= a && b <= m.b) + 1);
      }
      return [...own].sort((x, y) => x - y);
    }),
  };
}

/** Chapters grouped in order into windows of at most `maxChars` (a longer chapter stands alone). */
export function chapterWindows(book: CardBook, maxChars: number): number[][] {
  const out: number[][] = [];
  let cur: number[] = [];
  let size = 0;
  for (const c of book.chapters) {
    if (cur.length && size + c.text.length > maxChars) {
      out.push(cur);
      cur = [];
      size = 0;
    }
    cur.push(c.index);
    size += c.text.length;
  }
  if (cur.length) out.push(cur);
  return out;
}
