/**
 * Anki cards from a book: the code checks between the model steps (pure).
 *
 * 1. Every fact's quote is looked for in this book: a fact whose quote isn't there is left out
 *    and counted; a kept fact carries the book's own text of the quote.
 * 2. Chapters an answer left out are asked again alone.
 * 3. Two readers: facts both found (paired) are confirmed; a fact only one found goes to the
 *    other's support check with its passage. One reader: every fact goes to its own check.
 * 4. A written card must cite checked facts, and every number and name in it must stand in the
 *    passages of the facts it cites (or be the book's title or author).
 * 5. A second reader answers the card's question from the passages alone and the card is judged
 *    against them; a card the passages show only partly is judged again against its chapter.
 *
 * Whatever is left out is kept with its reason (LeftOut), never dropped silently.
 */
import { createHash } from 'crypto';
import { evidenceForm } from '../ai/evidence-check';
import { passagesOf, type CardBook } from './book';
import type {
  AnswerEvidence,
  AnswerStatus,
  JudgeCard,
  JudgeChapterEvidence,
  JudgeEvidence,
  JudgeVerdict,
  NoItems,
  PairEvidence,
  RawFact,
  ReadAnswer,
  ReadChapterEvidence,
  ReadEvidence,
  SupportChapterEvidence,
  SupportEvidence,
  Verdict,
  WriteAnswer,
  WriteEvidence,
} from './specs';
import type { Card, Fact, Importance, LeftOut } from './types';

export interface BookMeta {
  title: string;
  author: string;
}

/** The measuring step's settings (each one a user setting when the feature is built). */
export interface CardOptions {
  /** Characters of chapter text one reading request holds at most. */
  windowChars: number;
  /** Shortest quote (in the comparison form: letters and digits only) that counts as evidence. */
  minQuoteForm: number;
  /** Characters before and after a quote that the checks read. */
  passageChars: number;
  /** Facts per support request, cards per answer and judge request. */
  perRequest: number;
}
export const DEFAULT_CARD_OPTIONS: CardOptions = {
  windowChars: 120_000,
  minQuoteForm: 20,
  passageChars: 1500,
  perRequest: 30,
};

const cmp = (a: string, b: string): number => (a < b ? -1 : a > b ? 1 : 0);
const contentsOf = (book: CardBook) =>
  book.chapters.map((c) => ({ index: c.index, title: c.title }));

// ---------------------------------------------------------------------------------------------
// Read

export function readEvidence(meta: BookMeta, book: CardBook, window: number[]): ReadEvidence {
  return {
    title: meta.title,
    author: meta.author,
    contents: contentsOf(book),
    chapters: window.map((i) => {
      const c = book.chapters[i];
      return { index: c.index, title: c.title, text: c.text };
    }),
  };
}

export function readChapterEvidence(
  meta: BookMeta,
  book: CardBook,
  chapter: number,
): ReadChapterEvidence {
  const c = book.chapters[chapter];
  return {
    title: meta.title,
    author: meta.author,
    contents: contentsOf(book),
    chapter: { index: c.index, title: c.title, text: c.text },
  };
}

export interface ReadCheck {
  facts: Fact[];
  /** Facts the reader gave, before the quote check. */
  extracted: number;
  quoteNotFound: number;
  /** Chapters the window answers left out (asked again alone). */
  missedChapters: number[];
  /** Of those, the chapters with no answer even alone: the reader has not read them. */
  unread: number[];
  /** Chapters the reader called "nothing worth remembering" / "not content". */
  nothing: number[];
  notContent: number[];
  leftOut: LeftOut[];
}

/** Chapters no answer covers: neither facts nor a "none" reason. */
export function missedChapters(book: CardBook, answers: ReadAnswer[]): number[] {
  const seen = new Set<number>();
  for (const a of answers)
    for (const c of a.chapters) if (c.items.length || c.none !== '') seen.add(c.chapter);
  return book.chapters.filter((c) => !seen.has(c.index)).map((c) => c.index);
}

/**
 * The quote check of one reader's answers (its windows, plus the chapters asked again). Fact ids
 * follow the answers' order, so the same answers give the same ids.
 */
export function checkRead(
  role: string,
  model: string,
  book: CardBook,
  answers: ReadAnswer[],
  followUps: Map<number, { none: NoItems; items: RawFact[] }>,
  minQuoteForm: number,
): ReadCheck {
  const missed = missedChapters(book, answers);
  const perChapter = new Map<number, RawFact[]>();
  const none = new Map<number, NoItems>();
  for (const a of answers)
    for (const c of a.chapters) {
      if (c.chapter < 0 || c.chapter >= book.chapters.length) continue;
      if (c.none !== '' && !c.items.length) none.set(c.chapter, c.none);
      if (c.items.length)
        perChapter.set(c.chapter, [...(perChapter.get(c.chapter) ?? []), ...c.items]);
    }
  for (const ch of missed) {
    const f = followUps.get(ch);
    if (!f) continue;
    if (f.items.length) perChapter.set(ch, f.items);
    else if (f.none !== '') none.set(ch, f.none);
  }
  const out: ReadCheck = {
    facts: [],
    extracted: 0,
    quoteNotFound: 0,
    missedChapters: missed,
    unread: missed.filter((ch) => !followUps.has(ch)),
    nothing: [...none].filter(([, v]) => v === 'nothing_worth_remembering').map(([k]) => k),
    notContent: [...none].filter(([, v]) => v === 'not_content').map(([k]) => k),
    leftOut: [],
  };
  out.nothing.sort((a, b) => a - b);
  out.notContent.sort((a, b) => a - b);
  for (const ch of [...perChapter.keys()].sort((a, b) => a - b)) {
    let n = 0;
    for (const raw of perChapter.get(ch)!) {
      out.extracted++;
      const id = `${role}:${ch}:${n++}`;
      const hit = book.find(raw.quote, minQuoteForm, ch);
      if (!hit) {
        out.quoteNotFound++;
        out.leftOut.push({
          step: 'quote',
          why:
            evidenceForm(raw.quote).length < minQuoteForm
              ? 'its quote is too short to be evidence'
              : "its quote isn't in the book",
          text: raw.text,
          back: raw.quote,
          chapter: ch,
        });
        continue;
      }
      out.facts.push({
        id,
        model,
        chapter: hit.chapter,
        kind: raw.kind,
        topic: raw.topic,
        importance: raw.importance,
        text: raw.text,
        quote: hit.text,
        position: hit.position,
        start: hit.start,
        end: hit.end,
      });
    }
  }
  return out;
}

// ---------------------------------------------------------------------------------------------
// Cross-check

export function pairEvidence(title: string, a: Fact[], b: Fact[]): PairEvidence {
  const short = (x: Fact) => ({ id: x.id, chapter: x.chapter, text: x.text });
  return { title, a: a.map(short), b: b.map(short) };
}

/** Pairs as the pair step gave them, kept only one-to-one and between existing facts. */
export function cleanPairs(
  pairs: { a: string; b: string }[],
  a: Fact[],
  b: Fact[],
): { a: string; b: string }[] {
  const aIds = new Set(a.map((x) => x.id));
  const bIds = new Set(b.map((x) => x.id));
  const usedA = new Set<string>();
  const usedB = new Set<string>();
  const out: { a: string; b: string }[] = [];
  for (const p of pairs) {
    if (!aIds.has(p.a) || !bIds.has(p.b) || usedA.has(p.a) || usedB.has(p.b)) continue;
    usedA.add(p.a);
    usedB.add(p.b);
    out.push(p);
  }
  return out;
}

function factPassage(book: CardBook, f: Fact, chars: number): string {
  return passagesOf(book, [f], chars)[0] ?? '';
}

/** Facts to check, grouped by chapter, at most `perRequest` per request. */
export function supportParts(
  title: string,
  book: CardBook,
  facts: Fact[],
  o: CardOptions,
): { key: string; evidence: SupportEvidence }[] {
  const byChapter = new Map<number, Fact[]>();
  for (const x of facts) byChapter.set(x.chapter, [...(byChapter.get(x.chapter) ?? []), x]);
  const out: { key: string; evidence: SupportEvidence }[] = [];
  for (const ch of [...byChapter.keys()].sort((a, b) => a - b)) {
    const list = byChapter.get(ch)!;
    for (let i = 0; i < list.length; i += o.perRequest)
      out.push({
        key: `${ch}.${i / o.perRequest}`,
        evidence: {
          title,
          claims: list.slice(i, i + o.perRequest).map((x) => ({
            id: x.id,
            text: x.text,
            passage: factPassage(book, x, o.passageChars),
          })),
        },
      });
  }
  return out;
}

/** Facts to check again against their whole chapter, one request per chapter. */
export function supportChapterParts(
  title: string,
  book: CardBook,
  facts: Fact[],
): { key: string; evidence: SupportChapterEvidence }[] {
  const byChapter = new Map<number, Fact[]>();
  for (const x of facts) byChapter.set(x.chapter, [...(byChapter.get(x.chapter) ?? []), x]);
  return [...byChapter.keys()]
    .sort((a, b) => a - b)
    .map((ch) => {
      const c = book.chapters[ch];
      return {
        key: `ch${ch}`,
        evidence: {
          title,
          chapter: { index: c.index, title: c.title, text: c.text },
          claims: [...byChapter.get(ch)!]
            .sort((x, y) => cmp(x.id, y.id))
            .map((x) => ({ id: x.id, text: x.text })),
        },
      };
    });
}

export interface CrossCheck {
  /** The facts the writer gets, in the book's order. */
  facts: Fact[];
  confirmed: number;
  /** Facts sent to the support check. */
  checked: number;
  supported: number;
  partly: number;
  notSupported: number;
  noVerdict: number;
  leftOut: LeftOut[];
}

/**
 * The facts that pass. Two readers: each pair once (reader A's wording, the higher importance of
 * the two), plus single facts the other reader's check supported. One reader (b and pairs
 * empty): its facts its own check supported.
 */
export function crossChecked(
  a: Fact[],
  b: Fact[],
  pairs: { a: string; b: string }[],
  verdicts: Map<string, Verdict>,
): CrossCheck {
  const byB = new Map(b.map((x) => [x.id, x]));
  const pairOf = new Map(pairs.map((p) => [p.a, p.b]));
  const pairedB = new Set(pairs.map((p) => p.b));
  const out: CrossCheck = {
    facts: [],
    confirmed: pairs.length,
    checked: 0,
    supported: 0,
    partly: 0,
    notSupported: 0,
    noVerdict: 0,
    leftOut: [],
  };
  for (const x of a) {
    const other = pairOf.has(x.id) ? byB.get(pairOf.get(x.id)!) : undefined;
    if (!other) continue;
    const importance = Math.max(x.importance, other.importance) as Importance;
    out.facts.push({ ...x, importance });
  }
  const single = [...a.filter((x) => !pairOf.has(x.id)), ...b.filter((x) => !pairedB.has(x.id))];
  for (const x of single) {
    out.checked++;
    const v = verdicts.get(x.id);
    if (v === 'supported') {
      out.supported++;
      out.facts.push(x);
      continue;
    }
    if (v === 'partly') out.partly++;
    else if (v === 'not_supported') out.notSupported++;
    else out.noVerdict++;
    out.leftOut.push({
      step: 'cross-check',
      why:
        v === 'partly'
          ? 'the book shows only part of it'
          : v === 'not_supported'
            ? "the check found the book doesn't say it"
            : 'the check gave no verdict',
      text: x.text,
      back: x.quote,
      chapter: x.chapter,
    });
  }
  out.facts.sort((x, y) => x.chapter - y.chapter || x.position - y.position || cmp(x.id, y.id));
  return out;
}

// ---------------------------------------------------------------------------------------------
// Write

export function writeEvidence(meta: BookMeta, book: CardBook, facts: Fact[]): WriteEvidence {
  return {
    title: meta.title,
    author: meta.author,
    chapters: contentsOf(book),
    facts: facts.map((f) => ({
      id: f.id,
      chapter: f.chapter,
      kind: f.kind,
      topic: f.topic,
      importance: f.importance,
      text: f.text,
      quote: f.quote,
    })),
  };
}

const NUMBER = /\d+(?:[.,]\d+)*/g;
/** "1,000" and "1000" are the same number; a decimal point stays. */
function numberForm(s: string): string {
  return /^\d{1,3}(?:,\d{3})+(?:\.\d+)?$/.test(s) ? s.replace(/,/g, '') : s.replace(/[.,]+$/, '');
}
export function numbersIn(text: string): string[] {
  return (text.normalize('NFKC').match(NUMBER) ?? []).map(numberForm);
}

const WORD = /\p{L}[\p{L}\p{M}\p{N}'’-]*/gu;
/** What may stand before a word that starts a sentence (so its capital says nothing). */
const SENTENCE_START = /(?:^|[.!?:…\n]|\[…\])[\s"'“‘(（[\]]*$/u;
/** A title's full stop ends no sentence: the name after "Dr." is a name. */
const AFTER_TITLE = /(?:^|[^\p{L}])(?:Dr|Mr|Mrs|Ms|Prof|St|Sr|Jr)\.\s*$/u;
/** A step list's own numbering ("1. …", "2) …") is no number of the book. */
const LIST_NUMBER = /^\s*\d+[.)]\s+/gm;

/**
 * The capitalised words of a text that are not at a sentence's start: its names, as far as
 * capitals show them (languages without capitals have none here).
 */
export function namesIn(text: string): string[] {
  const out: string[] = [];
  for (const m of text.matchAll(WORD)) {
    const w = m[0].replace(/['’]s$/u, '').replace(/['’-]+$/u, '');
    const first = [...w][0];
    if (!first || first === first.toLowerCase() || first !== first.toUpperCase()) continue;
    if (w === 'I') continue;
    const before = text.slice(0, m.index);
    if (SENTENCE_START.test(before) && !AFTER_TITLE.test(before)) continue;
    out.push(w);
  }
  return out;
}

/**
 * The numbers and names of `text` that are not in the source (the passages of the cited facts,
 * plus the book's title and author).
 */
export function notInSource(text: string, source: string): string[] {
  const form = evidenceForm(source);
  const numbers = new Set(numbersIn(source));
  const missing = new Set<string>();
  for (const n of numbersIn(text.replace(LIST_NUMBER, ''))) if (!numbers.has(n)) missing.add(n);
  for (const w of namesIn(text)) if (!form.includes(evidenceForm(w))) missing.add(w);
  return [...missing];
}

export function cardId(cites: string[], front: string, back: string): string {
  return createHash('sha1')
    .update(JSON.stringify([[...cites].sort(), front, back]))
    .digest('hex')
    .slice(0, 12);
}

export interface WrittenCheck {
  cards: Card[];
  /** Cards the writer gave, before the code checks. */
  written: number;
  /** Facts the writer said make no card. */
  noCard: number;
  /** Facts neither on a card nor under no_card. */
  unused: string[];
  leftOut: LeftOut[];
}

/** The code checks of the writer's answers (one per window of facts). */
export function checkWritten(
  answers: WriteAnswer[],
  facts: Fact[],
  book: CardBook,
  meta: BookMeta,
  o: CardOptions,
): WrittenCheck {
  const byId = new Map(facts.map((f) => [f.id, f]));
  const out: WrittenCheck = { cards: [], written: 0, noCard: 0, unused: [], leftOut: [] };
  const used = new Set<string>();
  const seen = new Set<string>();
  for (const answer of answers) {
    for (const n of answer.no_card) {
      const f = byId.get(n.id);
      if (!f || used.has(n.id)) continue;
      used.add(n.id);
      out.noCard++;
      out.leftOut.push({
        step: 'writer',
        why: `the writer made no card: ${n.reason || 'no reason given'}`,
        text: f.text,
        back: f.quote,
        chapter: f.chapter,
      });
    }
    for (const w of answer.cards) {
      out.written++;
      const cites = [...new Set(w.cites)].filter((c) => byId.has(c));
      const drop = (why: string) =>
        out.leftOut.push({ step: 'code', why, text: w.front, back: w.back, cites });
      if (!w.front || !w.back) {
        drop('an empty question or answer');
        continue;
      }
      if (!cites.length) {
        drop('it cites no checked fact');
        continue;
      }
      for (const c of cites) used.add(c);
      const cited = cites.map((c) => byId.get(c)!);
      const source = [...passagesOf(book, cited, o.passageChars), meta.title, meta.author].join(
        '\n',
      );
      const missing = notInSource(
        [w.front, w.back, w.explanation, w.example, w.context].join('\n'),
        source,
      );
      if (missing.length) {
        drop(`not in the passages it cites: ${missing.join(', ')}`);
        continue;
      }
      const key = evidenceForm(`${w.front}|${w.back}`);
      if (seen.has(key)) {
        drop('the same card twice');
        continue;
      }
      seen.add(key);
      const from = cites.includes(w.quote_from) ? byId.get(w.quote_from)! : cited[0];
      const topics = [...new Set(cited.map((f) => f.topic).filter(Boolean))];
      out.cards.push({
        id: cardId(cites, w.front, w.back),
        kind: w.kind,
        front: w.front,
        back: w.back,
        explanation: w.explanation,
        example: w.example,
        // A card of facts without a topic has no shared whole to describe.
        context: topics.length ? w.context : '',
        cites,
        quote: from.quote,
        chapter: from.chapter,
        chapterTitle: book.chapters[from.chapter].title,
        position: from.position,
        importance: Math.max(...cited.map((f) => f.importance)) as Importance,
        topic: from.topic || topics[0] || '',
      });
    }
  }
  out.unused = facts.filter((f) => !used.has(f.id)).map((f) => f.id);
  return out;
}

// ---------------------------------------------------------------------------------------------
// The cards' checks

function batches<T>(list: T[], size: number): T[][] {
  const out: T[][] = [];
  for (let i = 0; i < list.length; i += size) out.push(list.slice(i, i + size));
  return out;
}

function cardPassages(book: CardBook, c: Card, byId: Map<string, Fact>, chars: number): string[] {
  return passagesOf(
    book,
    c.cites.map((id) => byId.get(id)!),
    chars,
  );
}

export function answerParts(
  title: string,
  book: CardBook,
  cards: Card[],
  facts: Fact[],
  o: CardOptions,
): { key: string; evidence: AnswerEvidence }[] {
  const byId = new Map(facts.map((f) => [f.id, f]));
  return batches(cards, o.perRequest).map((part, i) => ({
    key: `a${i}`,
    evidence: {
      title,
      questions: part.map((c) => ({
        id: c.id,
        front: c.front,
        passages: cardPassages(book, c, byId, o.passageChars),
      })),
    },
  }));
}

export type OtherAnswers = Map<string, { status: AnswerStatus; answer: string }>;

function judgeCard(c: Card, other: OtherAnswers): JudgeCard {
  const a = other.get(c.id)!;
  return {
    id: c.id,
    front: c.front,
    back: c.back,
    explanation: c.explanation,
    example: c.example,
    context: c.context,
    other: a.answer,
    otherStatus: a.status,
  };
}

/** The cards the second reader answered (or said why not), with the passages, for the judge. */
export function judgeParts(
  title: string,
  book: CardBook,
  cards: Card[],
  facts: Fact[],
  other: OtherAnswers,
  o: CardOptions,
): { key: string; evidence: JudgeEvidence }[] {
  const byId = new Map(facts.map((f) => [f.id, f]));
  return batches(
    cards.filter((c) => other.has(c.id)),
    o.perRequest,
  ).map((part, i) => ({
    key: `j${i}`,
    evidence: {
      title,
      cards: part.map((c) => ({
        ...judgeCard(c, other),
        passages: cardPassages(book, c, byId, o.passageChars),
      })),
    },
  }));
}

/**
 * Whether a card's passages may simply have been too narrow: the judge found the answer or the
 * extras go beyond them, or the second reader couldn't find the answer in them.
 */
export function needsChapter(
  v: JudgeVerdict | undefined,
  status: AnswerStatus | undefined,
): boolean {
  if (!v) return false;
  if (v.answer === 'differs' || v.question !== 'ok') return false;
  return v.answer === 'beyond' || v.extras === 'beyond' || status === 'not_in_passage';
}

export function judgeChapterParts(
  title: string,
  book: CardBook,
  cards: Card[],
  other: OtherAnswers,
): { key: string; evidence: JudgeChapterEvidence }[] {
  const byChapter = new Map<number, Card[]>();
  for (const c of cards) byChapter.set(c.chapter, [...(byChapter.get(c.chapter) ?? []), c]);
  return [...byChapter.keys()]
    .sort((a, b) => a - b)
    .map((ch) => {
      const c = book.chapters[ch];
      return {
        key: `jc${ch}`,
        evidence: {
          title,
          chapter: { index: c.index, title: c.title, text: c.text },
          cards: [...byChapter.get(ch)!]
            .sort((x, y) => cmp(x.id, y.id))
            .map((x) => judgeCard(x, other)),
        },
      };
    });
}

export interface Decided {
  kept: Card[];
  leftOut: LeftOut[];
  /** Cards judged again against their chapter, and those it kept. */
  rechecked: number;
  recheckedKept: number;
}

/**
 * Which cards stay. A card stays when the second reader could answer its question from the
 * passages and the judge found its answer the same as the book's, its extras within the book and
 * its question clear with one answer; or when the passages were too narrow and the whole chapter
 * shows all of that.
 */
export function decideCards(
  cards: Card[],
  other: OtherAnswers,
  verdicts: Map<string, JudgeVerdict>,
  chapterVerdicts: Map<string, JudgeVerdict>,
): Decided {
  const out: Decided = { kept: [], leftOut: [], rechecked: 0, recheckedKept: 0 };
  for (const c of cards) {
    const a = other.get(c.id);
    const first = verdicts.get(c.id);
    const drop = (step: LeftOut['step'], why: string) =>
      out.leftOut.push({
        step,
        why,
        text: c.front,
        back: c.back,
        cites: c.cites,
        chapter: c.chapter,
      });
    if (!a) {
      drop('answer', 'the second reader gave no answer');
      continue;
    }
    if (!first) {
      drop('judge', 'the check gave no verdict');
      continue;
    }
    const again = needsChapter(first, a.status);
    const v = again ? chapterVerdicts.get(c.id) : first;
    if (again) out.rechecked++;
    if (!v) {
      drop('judge', "the chapter check gave no verdict (the passages didn't show it all)");
      continue;
    }
    if (v.answer === 'differs') drop('judge', 'the book says otherwise');
    else if (v.answer === 'beyond') drop('judge', 'its answer says more than the book shows');
    else if (v.extras === 'beyond')
      drop('judge', 'its explanation, example or context says more than the book shows');
    else if (v.question === 'unclear')
      drop('judge', "its question can't be understood without the book");
    else if (v.question === 'several') drop('judge', 'its question has several right answers');
    else if (v.question === 'gives_away') drop('judge', 'its question gives the answer away');
    else if (a.status === 'unclear_question')
      drop('answer', "the second reader couldn't understand the question on its own");
    else if (a.status === 'several_answers')
      drop('answer', 'the second reader found several right answers');
    else {
      if (again) out.recheckedKept++;
      out.kept.push(c);
    }
  }
  return out;
}
