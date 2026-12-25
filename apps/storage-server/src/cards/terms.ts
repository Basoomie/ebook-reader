/**
 * The terms cards use, each with what it means (docs/design/anki-cards.md, the user 2026-12-24:
 * "the card may include info not in the book only when it is a verifiable fact, such as a
 * definition"). A meaning is never a model's memory: it is worded from a dictionary's entry, or
 * an encyclopedia article where the dictionary has none, both fetched by the program, with the
 * sentence it rests on, which the program finds in the source itself; a second model then checks
 * it. What fails is not shown.
 */
import { evidenceForm } from '../ai/evidence-check';
import type { CardBook } from './book';
import { cardId, notInSource, reverseName } from './pipeline';
import type { DefineAnswer, DefineEvidence, FoundTerm } from './specs';
import type { Card, CardTerm } from './types';

export interface SourcePage {
  /** The site's name as the card shows it. */
  site: string;
  title: string;
  url: string;
  text: string;
}
export interface TermLookup {
  /** Articles by title; null = no such article, or a page that only lists meanings. */
  pages(titles: string[]): Promise<Map<string, SourcePage | null>>;
  /** Titles of the articles a search for the term finds, best first. */
  search(term: string): Promise<string[]>;
  /** The dictionary's entry for the term, titled entryTitle(term); null = it has none. */
  entry(term: string): Promise<SourcePage | null>;
}

const ENTRY = ' (dictionary)';
/** What a term's dictionary entry is called among its sources. */
export const entryTitle = (term: string): string => `${term}${ENTRY}`;

/** The sources by title: dictionary entries and articles. */
export async function sourcePages(
  lookup: TermLookup,
  titles: string[],
): Promise<Map<string, SourcePage | null>> {
  const isEntry = (t: string) => t.endsWith(ENTRY);
  const out = await lookup.pages(titles.filter((t) => !isEntry(t)));
  for (const t of titles.filter(isEntry)) out.set(t, await lookup.entry(t.slice(0, -ENTRY.length)));
  return out;
}

/** The book as a source of a term's meaning, for a term no article explains. */
export const BOOK_SOURCE = 'THE BOOK';

const INTRO_CHARS = 2500;
const MORE_CHARS = 3000;

/** What the definer reads of an article: its introduction, and later paragraphs that name the term. */
export function sourceText(page: SourcePage, term: string): string {
  const at = page.text.search(/\n==/);
  const intro = (at < 0 ? page.text : page.text.slice(0, at)).trim().slice(0, INTRO_CHARS);
  const form = evidenceForm(term);
  let more = '';
  if (at >= 0 && form)
    for (const p of page.text.slice(at).split('\n')) {
      if (!evidenceForm(p).includes(form) || p.startsWith('==')) continue;
      if (more.length + p.length > MORE_CHARS) break;
      more += `\n${p.trim()}`;
    }
  return `${intro}${more}`;
}

/** The book's lines around the term's first places, so the meaning fits the sense used. */
export function bookLines(
  book: CardBook,
  term: string,
  chapter: number,
  most = 3,
  around = 200,
): string[] {
  const text = book.chapters[chapter]?.text ?? '';
  const word = term.replace(/[.*+?^${}()|[\]\\]/g, '\\$&').replace(/['’]/g, "['’]");
  const out: string[] = [];
  let end = -1;
  for (const m of text.matchAll(new RegExp(word, 'giu'))) {
    if (m.index < end) continue;
    const [a, b] = book.passage(chapter, m.index, m.index + m[0].length, around);
    out.push(text.slice(a, b).replace(/\s+/g, ' '));
    end = b;
    if (out.length >= most) break;
  }
  return out;
}

/** Words in a text, in any language. */
export const wordCount = (text: string): number =>
  [...new Intl.Segmenter(undefined, { granularity: 'word' }).segment(text)].filter(
    (w) => w.isWordLike,
  ).length;

/** An example says something and is read in one breath. */
const EXAMPLE_WORDS = [8, 30];

/**
 * The book's sentence with the term, its own chapter first: the example on the term's card. The
 * first of a good length; when there is none, the first at all.
 */
export function bookSentence(book: CardBook, term: string, chapter: number): string {
  const word = new RegExp(
    `(?<![\\p{L}\\p{N}])${term.replace(/[.*+?^${}()|[\]\\]/g, '\\$&').replace(/['’]/g, "['’]")}`,
    'iu',
  );
  const order = [chapter, ...book.chapters.map((c) => c.index).filter((c) => c !== chapter)];
  let first = '';
  for (const c of order)
    for (const line of book.chapters[c]?.text.split('\n') ?? []) {
      if (!word.test(line)) continue;
      for (const p of new Intl.Segmenter(undefined, { granularity: 'sentence' }).segment(line)) {
        if (!word.test(p.segment)) continue;
        const text = p.segment.replace(/\s+/g, ' ').trim();
        const n = wordCount(text);
        if (n >= EXAMPLE_WORDS[0] && n <= EXAMPLE_WORDS[1]) return text;
        first ||= text;
      }
    }
  return first;
}

/** The book's own lines on a term, from the whole book, as a source. */
export function bookSource(book: CardBook, term: string, chapter: number): SourcePage | null {
  const order = [chapter, ...book.chapters.map((c) => c.index).filter((c) => c !== chapter)];
  const lines = order.flatMap((c) => bookLines(book, term, c, 3, 500)).slice(0, 5);
  return lines.length
    ? { site: 'The book', title: BOOK_SOURCE, url: '', text: lines.join(' … ') }
    : null;
}

/**
 * What the checker is told when the article isn't titled like the term: a neighbouring thing's
 * article once explained a scale it never named. '' = the article is the term's own.
 */
export function titleNote(term: string, page: SourcePage): string {
  if (page.title === BOOK_SOURCE) return '';
  const form = (s: string) => evidenceForm(s).replace(/s$/, '');
  if (form(page.title.replace(/ \([^)]*\)$/, '')) === form(term)) return '';
  return evidenceForm(page.text).includes(form(term))
    ? `the article is titled "${page.title}", not "${term}": sense is other when the meaning is of a wider or narrower thing than "${term}" names by itself and doesn't say so.`
    : `the article is titled "${page.title}" and never uses "${term}": right only when that is certainly another name of the very same thing; a neighbouring, similar, wider or narrower thing is other.`;
}

/** A term still without a meaning: what was tried, and what was wrong with it. */
export interface OpenTerm {
  found: FoundTerm;
  off: string;
  meaning: string;
}

/** Whether a card uses the term, or at least its last word, in any form ("arches" for "arch"). */
export function saysTerm(card: Card, term: string): boolean {
  const text = [card.front, card.back, card.context, card.action ?? ''].join(' \n ');
  if (evidenceForm(text).includes(evidenceForm(term))) return true;
  const last = term.toLowerCase().split(/\s+/).at(-1) ?? '';
  const stem = last.slice(0, Math.max(4, last.length - 3));
  return text
    .toLowerCase()
    .split(/[^\p{L}\p{N}]+/u)
    .some((w) => w.startsWith(stem));
}

/**
 * One entry per term (whatever its case), only with cards that exist and use the word, its dictionary entry first
 * among its sources; `common` = the words that enough people know (`explainBelow` of 100 or more).
 */
export function cleanTerms(
  found: FoundTerm[],
  cards: Card[],
  explainBelow: number,
): { terms: FoundTerm[]; common: string[] } {
  const byId = new Map(cards.map((c) => [c.id, c]));
  const ids = new Set(byId.keys());
  const out = new Map<string, FoundTerm>();
  for (const t of found) {
    const key = evidenceForm(t.term);
    const on = t.cards.filter((c) => byId.has(c) && saysTerm(byId.get(c)!, t.term));
    if (!key || !on.length) continue;
    const had = out.get(key);
    if (!had)
      out.set(key, {
        ...t,
        titles: [entryTitle(t.term), ...t.titles],
        cards: [...new Set(on)],
        taught: ids.has(t.taught) ? t.taught : '',
      });
    else {
      had.cards = [...new Set([...had.cards, ...on])];
      had.titles = [...new Set([...had.titles, ...t.titles])];
      had.could_say = Math.min(had.could_say, t.could_say);
      had.asked ||= t.asked;
      if (!had.taught && ids.has(t.taught)) had.taught = t.taught;
    }
  }
  const all = [...out.values()];
  const rare = (t: FoundTerm) => t.asked || t.could_say < explainBelow;
  return {
    terms: all.filter(rare),
    common: all.filter((t) => !rare(t)).map((t) => `${t.term} (${t.could_say})`),
  };
}

export function defineEvidence(
  title: string,
  book: CardBook,
  cards: Card[],
  terms: FoundTerm[],
  pages: Map<string, SourcePage | null>,
): DefineEvidence {
  const byId = new Map(cards.map((c) => [c.id, c]));
  return {
    title,
    terms: terms.map((t, i) => ({
      id: `t${i}`,
      term: t.term,
      uses: t.cards.slice(0, 2).map((id) => `${byId.get(id)!.front} → ${byId.get(id)!.back}`),
      book: bookLines(book, t.term, byId.get(t.cards[0])!.chapter),
      sources: t.titles.flatMap((x) => {
        const p = pages.get(x);
        return p ? [{ title: p.title, text: sourceText(p, t.term) }] : [];
      }),
    })),
  };
}

export interface CheckedTerms {
  /** Meanings that rest on a sentence of their source, by the evidence's term id. */
  terms: Map<string, CardTerm>;
  /** Why a term has none, by the evidence's term id. */
  dropped: Map<string, string>;
}

/** The program's own check: the sentence is in the article, and the meaning's numbers are too. */
export function checkDefined(
  e: DefineEvidence,
  answers: DefineAnswer['terms'],
  pages: (SourcePage | null)[],
  minForm: number,
): CheckedTerms {
  const out: CheckedTerms = { terms: new Map(), dropped: new Map() };
  const byTitle = new Map(pages.flatMap((p) => (p ? [[p.title, p] as const] : [])));
  for (const t of e.terms) {
    const a = answers.find((x) => x.id === t.id);
    const drop = (why: string) => out.dropped.set(t.id, why);
    if (!t.sources.length) {
      drop('no article found for it');
      continue;
    }
    if (!a || !a.meaning) {
      drop(a ? "its article doesn't say what it means" : 'no answer for it');
      continue;
    }
    const source = t.sources.find((s) => s.title === a.page);
    const page = byTitle.get(a.page);
    const quote = evidenceForm(a.quote);
    if (!source || !page || quote.length < minForm || !evidenceForm(source.text).includes(quote)) {
      drop("the sentence its meaning rests on isn't in the article");
      continue;
    }
    const missing = notInSource(a.meaning, source.text).filter((x) => /^\d/.test(x));
    if (missing.length) {
      drop(`numbers not in the article: ${missing.join(', ')}`);
      continue;
    }
    out.terms.set(t.id, {
      term: t.term,
      meaning: a.meaning,
      question: a.question,
      quote: a.quote,
      source: page.site,
      sourceTitle: page.title,
      url: page.url,
    });
  }
  return out;
}

/** "term: meaning; …": the card's terms line. */
export const termsLine = (terms: CardTerm[]): string =>
  terms.map((t) => `${t.term}: ${t.meaning.replace(/[.\s]+$/, '')}`).join('; ');

/** A term's own card, placed where the first card that uses it stands, with the book's sentence. */
export function termCard(t: CardTerm, on: Card, example: string): Card {
  const front = t.question || `What does “${t.term}” mean?`;
  return {
    id: cardId([t.url], front, t.meaning),
    kind: 'concept',
    front,
    back: t.meaning,
    explanation: '',
    example,
    context: '',
    terms: '',
    glossary: [],
    action: '',
    references: '',
    reverse: reverseName(t.term, t.meaning),
    outside: t,
    cites: [],
    mentions: [],
    quote: t.quote,
    chapter: on.chapter,
    chapterTitle: on.chapterTitle,
    position: on.position,
    importance: 1,
    topic: '',
  };
}
