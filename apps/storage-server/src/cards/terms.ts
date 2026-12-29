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
import { printedPage, type PlacedPage } from './printed-pages';
import { cardId, numbersNotIn, reverseName } from './pipeline';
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
/** A paragraph that says what is normal, high or low of something, with a number. */
const NORMAL_VALUES =
  /^(?=.*\d).*\b(normal(ly)?|typical(ly)?|average|healthy|reference (range|value)|considered (high|low))\b/i;

/**
 * What the definer reads of an article: its introduction, and later paragraphs that name the term
 * or say which values are normal.
 */
export function sourceText(page: SourcePage, term: string): string {
  const at = page.text.search(/\n==/);
  const intro = (at < 0 ? page.text : page.text.slice(0, at)).trim().slice(0, INTRO_CHARS);
  const form = evidenceForm(term);
  let more = '';
  if (at >= 0 && form)
    for (const p of page.text.slice(at).split('\n')) {
      if (p.startsWith('==')) continue;
      if (!evidenceForm(p).includes(form) && !NORMAL_VALUES.test(p)) continue;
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
  /** Up to three words may stand between the term's words ("inner and outer wall" for "inner wall"). */
  loose = false,
): string[] {
  const text = book.chapters[chapter]?.text ?? '';
  const strict = term.replace(/[.*+?^${}()|[\]\\]/g, '\\$&').replace(/['’]/g, "['’]");
  const word = loose ? strict.split(/\s+/).join('(?:\\s+[^\\s.!?]+){0,3}\\s+') : strict;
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
  let lines = order.flatMap((c) => bookLines(book, term, c, 3, 500)).slice(0, 5);
  // The book may never write the term's words side by side.
  if (!lines.length && /\s/.test(term.trim()))
    lines = order.flatMap((c) => bookLines(book, term, c, 3, 500, true)).slice(0, 5);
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
  /**
   * A right meaning that would do for another term just as well. When no try tells the two apart,
   * the cards show it and only the other term gets a card.
   */
  like?: { term: CardTerm; other: string };
  /** A meaning that passed, while an article that says more was still to be read. */
  best?: CardTerm;
}

/** Whether a card uses the term, or at least its last word, in any form ("arches" for "arch"). */
export function saysTerm(card: Card, term: string): boolean {
  const text = [card.front, card.back, card.context, card.action ?? '', card.caution ?? ''].join(
    ' \n ',
  );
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
  const out = new Map<string, FoundTerm>();
  // A card teaches a term when its answer says what the thing is. One whose answer is only the
  // name ("What is the name for …?" / "X.") names it: its answer is no meaning.
  const teaches = (id: string, names: string[]): boolean => {
    const c = byId.get(id);
    if (!c) return false;
    const rest = [...names]
      .sort((x, y) => y.length - x.length)
      .reduce((q, n) => q.split(n.toLowerCase()).join(' '), c.back.toLowerCase());
    return wordCount(rest) >= 3;
  };
  for (const t of found) {
    const key = evidenceForm(t.term);
    // A thing a longer phrase rests on ("MRI scan" for "MRI angiogram") counts as used where the phrase stands.
    const names = [t.term, ...t.also];
    const places = t.within ? [...names, t.within] : names;
    const on = t.cards.filter((c) => byId.has(c) && places.some((n) => saysTerm(byId.get(c)!, n)));
    if (!key || !on.length) continue;
    // Listed under another of its names already: one term.
    const had =
      out.get(key) ??
      [...out.values()].find((x) =>
        [x.term, ...x.also].some((a) => names.some((n) => evidenceForm(a) === evidenceForm(n))),
      );
    if (!had)
      out.set(key, {
        ...t,
        titles: [entryTitle(t.term), ...t.titles],
        cards: [...new Set(on)],
        taught: teaches(t.taught, names) ? t.taught : '',
      });
    else {
      had.cards = [...new Set([...had.cards, ...on])];
      const own = evidenceForm(had.term);
      had.also = [...new Set([...had.also, ...names])].filter((n) => evidenceForm(n) !== own);
      had.titles = [...new Set([...had.titles, ...t.titles])];
      had.could_say = Math.min(had.could_say, t.could_say);
      had.asked ||= t.asked;
      if (!had.taught && teaches(t.taught, names)) had.taught = t.taught;
    }
  }
  const all = [...out.values()];
  const rare = (t: FoundTerm) => t.asked || t.could_say < explainBelow;
  return {
    terms: all.filter(rare),
    common: all.filter((t) => !rare(t)).map((t) => `${t.term} (${t.could_say})`),
  };
}

/** The card as the definer and its checker see it: the term may stand in any of its texts. */
const useOf = (c: Card): string =>
  [`${c.front} → ${c.back}`, c.context, c.action ?? '', c.caution ?? '']
    .filter(Boolean)
    .join(' | ');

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
    all: terms.map((t) => t.term),
    terms: terms.map((t, i) => ({
      id: `t${i}`,
      term: t.term,
      ...(t.also.length ? { also: t.also } : {}),
      uses: t.cards.slice(0, 2).map((id) => useOf(byId.get(id)!)),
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

/** The term's own sources, then its neighbours': an article fetched for one may serve another. */
export const sourcesFor = (
  e: DefineEvidence,
  t: DefineEvidence['terms'][number],
): { title: string; text: string }[] => [
  ...t.sources,
  ...e.terms.flatMap((x) => x.sources).filter((s) => s.title !== BOOK_SOURCE),
];

/** The first sentence of a text with this number, '' when there is none. */
function sentenceWith(text: string, number: string): string {
  for (const line of text.split('\n'))
    for (const p of new Intl.Segmenter(undefined, { granularity: 'sentence' }).segment(line))
      if (!numbersNotIn(number, p.segment).length) return p.segment.trim();
  return '';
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
    // A dictionary's sense can be two words long, and stands on a line of its own.
    const short = quote.length < (a.page.endsWith(ENTRY) ? 1 : minForm);
    if (!source || !page || short || !evidenceForm(source.text).includes(quote)) {
      drop("the sentence its meaning rests on isn't in the article");
      continue;
    }
    const second = a.more_quote ? sourcesFor(e, t).find((s) => s.title === a.more_page) : undefined;
    const secondPage = byTitle.get(a.more_page);
    if (
      a.more_quote &&
      (!second || !secondPage || !evidenceForm(second.text).includes(evidenceForm(a.more_quote)))
    ) {
      drop("the second sentence its meaning rests on isn't in the article named for it");
      continue;
    }
    const used = [source, ...(second ? [second] : [])];
    const more = second && secondPage ? [{ quote: a.more_quote, page: secondPage }] : [];
    let missing = numbersNotIn(a.meaning, used.map((s) => s.text).join('\n'));
    // What is normal for two measures stands in two articles beside the term's own: a number may
    // rest on another article given for this very term, whose sentence is then a source as well.
    for (const s of t.sources) {
      const p = byTitle.get(s.title);
      const quote =
        missing.length && p && !used.includes(s) ? sentenceWith(s.text, missing[0]) : '';
      if (!p || !quote) continue;
      used.push(s);
      more.push({ quote, page: p });
      missing = numbersNotIn(a.meaning, used.map((x) => x.text).join('\n'));
    }
    if (missing.length) {
      drop(`numbers not in the article: ${missing.join(', ')}`);
      continue;
    }
    out.terms.set(t.id, {
      term: t.term,
      ...(t.also?.length ? { also: t.also } : {}),
      meaning: a.meaning,
      question: a.question,
      quote: a.quote,
      source: page.site,
      sourceTitle: page.title,
      url: page.url,
      ...(more.length
        ? {
            more: more.map((m) => ({
              quote: m.quote,
              source: m.page.site,
              sourceTitle: m.page.title,
              url: m.page.url,
            })),
          }
        : {}),
    });
  }
  return out;
}

/** "term: meaning; …": the card's terms line. */
export const termsLine = (terms: CardTerm[]): string =>
  terms.map((t) => `${t.term}: ${t.meaning.replace(/[.\s]+$/, '')}`).join('; ');

type Named = { term: string; also?: string[] };
/** Two entries for one term: they share a name. */
export const sameTerm = (a: Named, b: Named): boolean => {
  const names = (t: Named) => [t.term, ...(t.also ?? [])].map(evidenceForm);
  return names(a).some((n) => names(b).includes(n));
};

/** A term a card of the book's own explains, for the other cards that use it: the same words. */
export const taughtTerm = (t: FoundTerm, c: Card): CardTerm => ({
  term: t.term,
  ...(t.also.length ? { also: t.also } : {}),
  meaning: c.back,
  question: c.front,
  quote: c.quote,
  source: 'The book',
  sourceTitle: BOOK_SOURCE,
  url: '',
});

/**
 * The question of a term's own card asks what the thing is: one that goes on after the term
 * ("What does X control?") asks something its answer doesn't say.
 */
export function termQuestion(t: CardTerm): string {
  const plainly = `What does “${t.term}” mean?`;
  const text = t.question.toLowerCase();
  const ends = [t.term, ...(t.also ?? [])].map((n) => {
    const at = text.lastIndexOf(n.toLowerCase());
    return at < 0 ? -1 : at + n.length;
  });
  const end = Math.max(...ends);
  if (end < 0) return plainly;
  // One question, about the thing alone: what is left without its names is a few words ("what is
  // a …, also called …?"), never a second question or part of the answer.
  const rest = [t.term, ...(t.also ?? [])]
    .sort((x, y) => y.length - x.length)
    .reduce((q, n) => q.split(n.toLowerCase()).join(' '), text);
  if (wordCount(rest) > 8) return plainly;
  // The field may follow ("… in finance?"): a word with several everyday meanings needs it.
  return /^(e?s)?["”’')]*\s*(mean)?(\s+in\s+[a-z-]+(\s+[a-z-]+)?)?\s*\?$/.test(text.slice(end))
    ? t.question
    : plainly;
}

/** A term's own card, placed where the first card that uses it stands, with the book's sentence. */
/** The page a reader position stands on, pages of `pageChars` reader characters. */
export const pageAt = (position: number, pageChars: number): number =>
  Math.floor(Math.max(0, position) / Math.max(1, pageChars)) + 1;

/**
 * Every quote from the book gets its page: a card's own quote from its position, a term's quote
 * (and each further one) from where the book has it. Nothing else on a card changes.
 */
export function withPages(
  book: CardBook,
  cards: Card[],
  pageChars: number,
  printed?: PlacedPage[],
): Card[] {
  // The file's own page numbers when it carries them, else pages counted from the position.
  const here = (position: number): number | string | undefined =>
    printed?.length ? printedPage(printed, position) : pageAt(position, pageChars);
  const pageOf = (at: { position: number } | null): number | string | undefined =>
    at ? here(at.position) : undefined;
  const of = (quote: string, chapter: number): number | string | undefined =>
    pageOf(quote ? book.find(quote, 1, chapter) : null);
  const paged = <T extends { quote: string; sourceTitle: string; page?: number | string }>(
    x: T,
    chapter: number,
  ): T => {
    if (x.sourceTitle !== BOOK_SOURCE) return x;
    const page = of(x.quote, chapter);
    return page ? { ...x, page } : x;
  };
  const term = (t: CardTerm, chapter: number): CardTerm => {
    const x = paged(t, chapter);
    return x.more ? { ...x, more: x.more.map((m) => paged(m, chapter)) } : x;
  };
  return cards.map((c0) => {
    // The example sentence is the book's too: in the card's chapter, else anywhere.
    const shown = c0.example
      ? (of(c0.example, c0.chapter) ?? pageOf(book.find(c0.example, 1)))
      : undefined;
    const c1 = shown ? { ...c0, examplePage: shown } : c0;
    // The words explained on the card rest on quotes too.
    const c = c1.glossary?.length
      ? { ...c1, glossary: c1.glossary.map((g) => term(g, c1.chapter)) }
      : c1;
    if (!c.outside) {
      const page = c.quote ? here(c.position) : undefined;
      return page ? { ...c, page } : c;
    }
    const outside = term(c.outside, c.chapter);
    return { ...c, outside, ...(outside.page ? { page: outside.page } : {}) };
  });
}

/** A book's name as one says it: no subtitle, no volume number. */
export const bookName = (title: string): string =>
  title
    .split(/[:(]/)[0]
    .replace(/\s+\d+\s*$/, '')
    .trim();

/**
 * A term's own card, placed where the first card that uses it stands, with the book's sentence.
 * A meaning that is the book's own (not a reference work's) is asked as the book's: the reader
 * knows the word in another sense (the user, 2026-12-25).
 */
export function termCard(t: CardTerm, on: Card, example: string, bookTitle = ''): Card {
  const plain = termQuestion(t);
  const name = bookName(bookTitle);
  const named =
    t.sourceTitle === BOOK_SOURCE &&
    !!name &&
    !name.toLowerCase().includes(t.term.toLowerCase()) &&
    !plain.toLowerCase().includes(name.toLowerCase());
  const front = named ? `In ${name}, ${plain[0].toLowerCase()}${plain.slice(1)}` : plain;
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
