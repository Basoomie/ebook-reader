/**
 * Anki cards from a book: the code checks between the model steps (pure).
 *
 * 1. Every fact's quote is looked for in this book: a fact whose quote isn't there is left out
 *    and counted; a kept fact carries the book's own text of the quote.
 * 2. Chapters an answer left out are asked again alone.
 * 3. Every fact is checked against its passage by a model that didn't write it (one reader: by
 *    itself). A fact both readers found counts once; when the check refuses the first reader's
 *    wording, the second reader's is checked. (Breath's first run passed facts both had found
 *    unchecked: 5 of its 11 wrong cards came that way.)
 * 4. A written card must cite checked facts. A number in it must stand in the chapters of the
 *    facts it cites, a name in the book (or be its title or author); where that is outside the
 *    cited passages, the place is added to what the checks read.
 * 5. A second reader answers the card's question from the passages alone and the card is judged
 *    against them; a card the passages show only partly is judged again against its chapter.
 * 6. A kept card carries the book's words that show its answer.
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
  CoverEvidence,
  MoreEvidence,
  ReadAgainEvidence,
  ReadAnswer,
  ReadPartEvidence,
  StandEvidence,
  ReadChapterEvidence,
  ReadEvidence,
  SupportChapterEvidence,
  SupportEvidence,
  Verdict,
  WriteAnswer,
  RewordEvidence,
  RewriteEvidence,
  WriteEvidence,
} from './specs';
import type { Remark } from './specs';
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
  /** Characters before and after a name's or number's place outside the cited passages. */
  mentionChars: number;
  /** Facts per support request, cards per answer and judge request. */
  perRequest: number;
  /** Facts per writing request at most (facts of one chapter and topic stay together). */
  factsPerWrite: number;
  /** How often a refused fact is worded again and checked again (0 = left out at once). */
  rewordRounds: number;
  /** Whether the reader looks at each chapter a second time, for what its list misses. */
  readAgain: boolean;
  /** Characters of a chapter the second look goes through per request (0 = the whole chapter at once). */
  readAgainChars: number;
  /** Facts per request of the second check (each request holds the whole chapter). */
  standPerRequest: number;
  /** How often a refused card is written again and checked again (0 = left out at once). */
  rewriteRounds: number;
  /** Stop after this step (the measuring step tries steps alone); null = the whole run. */
  until: 'facts' | 'cards' | null;
  /** Only these chapters (null = the whole book): the measuring step's samples. */
  onlyChapters: number[] | null;
  /** Ideas first: one card per thing worth knowing, a chapter's facts in one request (the setup sets it). */
  ideas: boolean;
  /** What the reader said about earlier cards: the writer, the worth check and the term step get them. */
  remarks: Remark[];
  /** A term is explained when fewer than this many of 100 ordinary adult readers could say what it means. */
  explainBelow: number;
  /**
   * Reader characters counted as one page, for a book whose file carries no printed page numbers:
   * every quote from the book says its page (the user, 2026-12-25).
   */
  pageChars: number;
}
export const DEFAULT_CARD_OPTIONS: CardOptions = {
  pageChars: 1500,
  windowChars: 60_000,
  minQuoteForm: 20,
  passageChars: 1500,
  mentionChars: 300,
  perRequest: 30,
  factsPerWrite: 60,
  rewordRounds: 2,
  readAgain: true,
  readAgainChars: 12_000,
  standPerRequest: 50,
  rewriteRounds: 2,
  until: null,
  onlyChapters: null,
  ideas: false,
  remarks: [],
  explainBelow: 65,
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

export function readAgainEvidence(
  meta: BookMeta,
  book: CardBook,
  chapter: number,
  facts: Fact[],
): ReadAgainEvidence {
  return {
    ...readChapterEvidence(meta, book, chapter),
    listed: facts.filter((f) => f.chapter === chapter).map((f) => f.text),
  };
}

/** A chapter's text in consecutive parts of at most `max` characters, cut at paragraph ends. */
export function chapterParts(text: string, max: number): string[] {
  if (max <= 0 || text.length <= max) return [text];
  const count = Math.ceil(text.length / max);
  const size = Math.ceil(text.length / count);
  const out: string[] = [];
  let from = 0;
  while (from < text.length) {
    let to = Math.min(text.length, from + size);
    if (to < text.length) {
      const cut = text.lastIndexOf('\n', to);
      to = cut > from + size / 2 ? cut + 1 : to;
    }
    out.push(text.slice(from, to));
    from = to;
  }
  return out;
}

/** The second look at each part of a chapter (one request when the chapter is one part). */
export function readPartEvidence(
  meta: BookMeta,
  book: CardBook,
  chapter: number,
  facts: Fact[],
  max: number,
): ReadPartEvidence[] {
  const base = readAgainEvidence(meta, book, chapter, facts);
  const parts = chapterParts(base.chapter.text, max);
  return parts.map((text, i) => ({ ...base, part: { n: i + 1, of: parts.length, text } }));
}

/** The second look's facts beside the first's: their own ids ("<role>:<ch>:b<n>"; Luna dropped the "+" of ":+<n>"), none twice. */
export function addSecondLook(first: ReadCheck, second: ReadCheck): ReadCheck {
  const seen = new Set(first.facts.map((f) => evidenceForm(f.text)));
  const more = second.facts
    // Nothing twice: not what the first reading has, and not what two parts of a chapter both gave.
    .filter((f) => {
      const form = evidenceForm(f.text);
      if (seen.has(form)) return false;
      seen.add(form);
      return true;
    })
    .map((f) => ({ ...f, id: f.id.replace(/:(\d+)$/, ':b$1') }));
  return {
    ...first,
    facts: inBookOrder([...first.facts, ...more]),
    extracted: first.extracted + second.extracted,
    quoteNotFound: first.quoteNotFound + second.quoteNotFound,
    leftOut: [...first.leftOut, ...second.leftOut],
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

/** Chapters no answer covers: neither facts nor a "none" reason (of `given`, else of the book). */
export function missedChapters(book: CardBook, answers: ReadAnswer[], given?: number[]): number[] {
  const seen = new Set<number>();
  for (const a of answers)
    for (const c of a.chapters) if (c.items.length || c.none !== '') seen.add(c.chapter);
  return book.chapters
    .map((c) => c.index)
    .filter((c) => !seen.has(c) && (!given || given.includes(c)));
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
  given?: number[],
): ReadCheck {
  const missed = missedChapters(book, answers, given);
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
  meta: BookMeta,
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
          title: meta.title,
          author: meta.author,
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
  meta: BookMeta,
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
          title: meta.title,
          author: meta.author,
          chapter: { index: c.index, title: c.title, text: c.text },
          claims: [...byChapter.get(ch)!]
            .sort((x, y) => cmp(x.id, y.id))
            .map((x) => ({ id: x.id, text: x.text })),
        },
      };
    });
}

/** Facts for the second check, by chapter, at most `standPerRequest` per request. */
export function standParts(
  meta: BookMeta,
  book: CardBook,
  facts: Fact[],
  o: CardOptions,
): { key: string; evidence: StandEvidence }[] {
  const byChapter = new Map<number, Fact[]>();
  for (const x of facts) byChapter.set(x.chapter, [...(byChapter.get(x.chapter) ?? []), x]);
  const out: { key: string; evidence: StandEvidence }[] = [];
  for (const ch of [...byChapter.keys()].sort((a, b) => a - b)) {
    const list = inBookOrder(byChapter.get(ch)!);
    const c = book.chapters[ch];
    const n = Math.ceil(list.length / o.standPerRequest);
    const per = Math.ceil(list.length / n);
    for (let i = 0; i < n; i++)
      out.push({
        key: `s${ch}.${i}`,
        evidence: {
          title: meta.title,
          author: meta.author,
          chapter: { index: c.index, title: c.title, text: c.text },
          claims: list.slice(i * per, (i + 1) * per).map((x) => ({ id: x.id, text: x.text })),
        },
      });
  }
  return out;
}

/** Refused facts to word again, each with its whole chapter, grouped like the check's requests. */
export function rewordParts(
  meta: BookMeta,
  book: CardBook,
  refused: Fact[],
  reasons: Map<string, string>,
  o: CardOptions,
): { key: string; evidence: RewordEvidence }[] {
  const byId = new Map(refused.map((f) => [f.id, f]));
  return supportParts(meta, book, refused, o).map((p) => {
    const facts = p.evidence.claims.map((c) => byId.get(c.id)!);
    const { index, title, text } = book.chapters[facts[0].chapter];
    return {
      key: p.key,
      evidence: {
        title: meta.title,
        author: meta.author,
        chapter: { index, title, text },
        facts: facts.map((f) => ({
          id: f.id,
          text: f.text,
          off: reasons.get(f.id) ?? '',
          quote: f.quote,
        })),
      },
    };
  });
}

/**
 * The statements a refused fact became, as facts: "<id>.<n>", its kind, topic and importance, the
 * book's own words at the new quote. One whose quote isn't in the book is no fact.
 */
export function rewordedFacts(
  book: CardBook,
  from: Fact,
  statements: { quote: string; text: string }[],
  minQuoteForm: number,
): Fact[] {
  return statements.flatMap((s, i) => {
    const hit = book.find(s.quote, minQuoteForm, from.chapter);
    if (!hit) return [];
    return [
      {
        ...from,
        id: `${from.id}.${i + 1}`,
        chapter: hit.chapter,
        text: s.text,
        quote: hit.text,
        position: hit.position,
        start: hit.start,
        end: hit.end,
      },
    ];
  });
}

export const inBookOrder = (facts: Fact[]): Fact[] =>
  [...facts].sort((x, y) => x.chapter - y.chapter || x.position - y.position || cmp(x.id, y.id));

export interface CrossCheck {
  /** The facts the writer gets, in the book's order. */
  facts: Fact[];
  /** The facts a check refused (a verdict was given), each with its line in `leftOut`. */
  refused: { fact: Fact; left: LeftOut }[];
  /** Facts both readers found, and of those: kept in the first reader's wording, in the second's, left out. */
  confirmed: number;
  confirmedFirst: number;
  confirmedSecond: number;
  confirmedOut: number;
  /** Facts one reader found, and what the check said of them. */
  checked: number;
  supported: number;
  partly: number;
  notSupported: number;
  noVerdict: number;
  leftOut: LeftOut[];
}

/** Of the pairs, the second reader's facts whose first wording the check refused: checked next. */
export function secondWordings(
  b: Fact[],
  pairs: { a: string; b: string }[],
  verdicts: Map<string, Verdict>,
): Fact[] {
  const want = new Set(pairs.filter((p) => verdicts.get(p.a) !== 'supported').map((p) => p.b));
  return b.filter((x) => want.has(x.id));
}

/**
 * The facts that pass. Two readers: each pair once (the first reader's wording when the check
 * supports it, else the second's when it supports that one; the higher importance of the two),
 * plus single facts the other reader's check supported. One reader (b and pairs empty): its facts
 * its own check supported.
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
    refused: [],
    confirmed: 0,
    confirmedFirst: 0,
    confirmedSecond: 0,
    confirmedOut: 0,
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
    out.confirmed++;
    const importance = Math.max(x.importance, other.importance) as Importance;
    if (verdicts.get(x.id) === 'supported') {
      out.confirmedFirst++;
      out.facts.push({ ...x, importance });
    } else if (verdicts.get(other.id) === 'supported') {
      out.confirmedSecond++;
      out.facts.push({ ...other, importance });
    } else {
      out.confirmedOut++;
      const left: LeftOut = {
        step: 'cross-check',
        why: "both readers found it, and the check supported neither's wording",
        text: x.text,
        back: x.quote,
        chapter: x.chapter,
      };
      out.leftOut.push(left);
      if (verdicts.has(x.id)) out.refused.push({ fact: x, left });
    }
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
    const left: LeftOut = {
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
    };
    out.leftOut.push(left);
    if (v) out.refused.push({ fact: x, left });
  }
  out.facts = inBookOrder(out.facts);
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

/** Where the book first speaks of each name: in the chapter of the facts, else anywhere. */
function introductions(
  book: CardBook,
  names: string[],
  chapter: number,
): { chapter: number; start: number; end: number }[] {
  const order = [chapter, ...book.chapters.map((c) => c.index).filter((c) => c !== chapter)];
  return [...new Set(names)].flatMap((n) => {
    for (const ch of order) {
      const at = placeIn(book, ch, n, 0);
      if (at) return [at];
    }
    return [];
  });
}

/** The book's lines that introduce whoever the facts name, so a reference can say who they are. */
export function namesOf(meta: BookMeta, book: CardBook, facts: Fact[], around = 160): string[] {
  const own = new Set(namesIn(`. ${meta.title} ${meta.author}`));
  const places = facts.flatMap((f) =>
    introductions(
      book,
      namesIn(f.text).filter((n) => !own.has(n)),
      f.chapter,
    ),
  );
  return passagesOf(book, places, around).map((x) => x.replace(/\s+/g, ' ').trim());
}

/**
 * The facts in writing requests of at most `max` facts, in the book's order. The facts of one
 * chapter and topic (a study, a procedure) are never split; more of them than `max` stand alone.
 */
export function writeGroups(facts: Fact[], max: number): Fact[][] {
  const units = new Map<string, Fact[]>();
  facts.forEach((f, i) => {
    const k = f.topic ? `${f.chapter}|${f.topic.toLowerCase()}` : `${f.chapter}#${i}`;
    units.set(k, [...(units.get(k) ?? []), f]);
  });
  const out: Fact[][] = [];
  let cur: Fact[] = [];
  for (const u of units.values()) {
    if (cur.length && cur.length + u.length > max) {
      out.push(cur);
      cur = [];
    }
    cur.push(...u);
  }
  if (cur.length) out.push(cur);
  const order = new Map(facts.map((f, i) => [f.id, i]));
  return out.map((g) => g.sort((x, y) => order.get(x.id)! - order.get(y.id)!));
}

const NUMBER = /\d+(?:[.,]\d+)*/g;
/** "1,000" and "1000" are the same number, and so are "95.0" and "95"; a decimal point stays. */
function numberForm(s: string): string {
  const n = /^\d{1,3}(?:,\d{3})+(?:\.\d+)?$/.test(s) ? s.replace(/,/g, '') : s;
  return n.replace(/[.,]+$/, '').replace(/^(\d+)\.0+$/, '$1');
}
export function numbersIn(text: string): string[] {
  return (text.normalize('NFKC').match(NUMBER) ?? []).map(numberForm);
}

const UNIT_WORDS = [
  'zero',
  'one',
  'two',
  'three',
  'four',
  'five',
  'six',
  'seven',
  'eight',
  'nine',
  'ten',
  'eleven',
  'twelve',
  'thirteen',
  'fourteen',
  'fifteen',
  'sixteen',
  'seventeen',
  'eighteen',
  'nineteen',
];
const TEN_WORDS = ['twenty', 'thirty', 'forty', 'fifty', 'sixty', 'seventy', 'eighty', 'ninety'];
const SCALE_WORDS: Record<string, number> = { thousand: 1000, million: 1_000_000 };

/**
 * The numbers a text spells out in English words, as digits: a book writes "Forty-five percent of
 * adults" and a card "45 percent". Other languages give none.
 */
export function spelledNumbersIn(text: string): string[] {
  const out: string[] = [];
  let total = 0;
  let cur = 0;
  let last: 'none' | 'unit' | 'ten' | 'hundred' | 'scale' | 'and' = 'none';
  const close = () => {
    if (last !== 'none') out.push(String(total + cur));
    total = 0;
    cur = 0;
    last = 'none';
  };
  // Punctuation ends a number ("a hundred, twenty of them"); a hyphen doesn't ("forty-five").
  const words =
    text
      .normalize('NFKC')
      .toLowerCase()
      .match(/[a-z]+|[.,;:!?()]/g) ?? [];
  words.forEach((w, i) => {
    const unit = UNIT_WORDS.indexOf(w);
    const ten = TEN_WORDS.indexOf(w);
    if (unit >= 0) {
      const joins =
        (last === 'ten' && unit > 0 && unit < 10) ||
        last === 'hundred' ||
        last === 'scale' ||
        last === 'and';
      if (!joins) close();
      cur += unit;
      last = 'unit';
    } else if (ten >= 0) {
      if (!(last === 'hundred' || last === 'scale' || last === 'and')) close();
      cur += (ten + 2) * 10;
      last = 'ten';
    } else if (w === 'hundred') {
      if ((last === 'unit' || last === 'ten') && cur > 0 && cur < 100) cur *= 100;
      else {
        close();
        if (words[i - 1] !== 'a') return;
        cur = 100;
      }
      last = 'hundred';
    } else if (w === 'dozen') {
      // "a dozen", "half a dozen", "two dozen"
      const half = words[i - 1] === 'half' || (words[i - 1] === 'a' && words[i - 2] === 'half');
      if (last === 'unit' && cur > 0) cur *= 12;
      else {
        close();
        if (!half && words[i - 1] !== 'a') return;
        cur = half ? 6 : 12;
      }
      last = 'unit';
      close();
    } else if (w in SCALE_WORDS) {
      if (last !== 'none' && last !== 'and' && cur > 0) {
        total += cur * SCALE_WORDS[w];
        cur = 0;
      } else {
        close();
        if (words[i - 1] !== 'a') return;
        total = SCALE_WORDS[w];
      }
      last = 'scale';
    } else if (w === 'and' && (last === 'hundred' || last === 'scale')) {
      last = 'and';
    } else close();
  });
  close();
  return out;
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

/** A word that says the number behind it is rounded. */
const ABOUT =
  /(?:about|around|nearly|almost|over|roughly|some|approximately|more than|close to|just under|up to)\s+$/i;
/**
 * Whether a number of the text is one of the source's, rounded and said to be ("about 320,000"
 * for 322,558): within 5 % of it, and with fewer digits that count.
 */
export function roundedFrom(text: string, number: string, source: string): boolean {
  const digits = (n: string) => n.replace(/\D/g, '').replace(/^0+|0+$/g, '').length;
  const value = Number(number.replace(',', '.'));
  const said = [...text.normalize('NFKC').matchAll(NUMBER)].filter(
    (m) => numberForm(m[0]) === number,
  );
  return (
    value > 0 &&
    said.length > 0 &&
    said.every((m) => ABOUT.test(text.normalize('NFKC').slice(0, m.index))) &&
    numbersIn(source).some((n) => {
      const x = Number(n.replace(',', '.'));
      return digits(number) < digits(n) && Math.abs(x - value) <= 0.05 * x;
    })
  );
}
/** The numbers of a text its source doesn't have, not even rounded. */
export const numbersNotIn = (text: string, source: string): string[] => {
  // A digit inside a name ("PCSK9", "HbA1c", "B12") is no figure the source must hold.
  const plain = text.normalize('NFKC').replace(NAME_WITH_DIGITS, ' ');
  return notInSource(plain, source).filter((x) => /^\d/.test(x) && !roundedFrom(plain, x, source));
};
const NAME_WITH_DIGITS = /\p{L}+\d+[\p{L}\d]*/gu;

/**
 * The numbers and names of `text` that are not in the source (the passages of the cited facts,
 * plus the book's title and author).
 */
export function notInSource(text: string, source: string): string[] {
  const form = evidenceForm(source);
  const numbers = new Set([...numbersIn(source), ...spelledNumbersIn(source)]);
  const missing = new Set<string>();
  for (const n of numbersIn(text.replace(LIST_NUMBER, ''))) if (!numbers.has(n)) missing.add(n);
  for (const w of namesIn(text)) if (!form.includes(evidenceForm(w))) missing.add(w);
  return [...missing];
}

/**
 * Whether a line is the book's own words: each of its parts (an "…" joins parts) stands whole in
 * the source, punctuation and case aside. An example in the writer's words can settle what the
 * book leaves open ("the monkeys' faces grew long" for the book's "faces grew long").
 */
export function inBooksWords(text: string, source: string): boolean {
  const form = evidenceForm(source);
  const parts = text
    .split(/…|\.{3}/)
    .map(evidenceForm)
    .filter(Boolean);
  return parts.length > 0 && parts.every((p) => form.includes(p));
}

const esc = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

/** Where a word or number stands whole in a chapter, nearest to `near`; null when it doesn't. */
function placeIn(
  book: CardBook,
  chapter: number,
  token: string,
  near: number,
): { chapter: number; start: number; end: number } | null {
  const text = book.chapters[chapter].text;
  let best: { chapter: number; start: number; end: number } | null = null;
  const take = (start: number, end: number) => {
    if (!best || Math.abs(start - near) < Math.abs(best.start - near))
      best = { chapter, start, end };
  };
  if (/^\d/.test(token)) {
    for (const m of text.matchAll(NUMBER))
      if (numberForm(m[0].normalize('NFKC')) === token) take(m.index, m.index + m[0].length);
    return best;
  }
  const word = esc(token).replace(/['’]/g, "['’]");
  for (const m of text.matchAll(new RegExp(`(?<![\\p{L}\\p{N}])${word}(?![\\p{L}\\p{N}])`, 'gu')))
    take(m.index, m.index + m[0].length);
  return best;
}

/**
 * Where the numbers and names that the cited passages don't hold stand in the book: a number only
 * in the cited facts' chapters (elsewhere the same digits are another number), a name there, else
 * in the nearest chapter that has it. A compound with a hyphen ("Hof-trained") is found when each
 * of its capitalised parts is. `missing` = what the book doesn't have.
 */
export function placesOf(
  book: CardBook,
  tokens: string[],
  cited: Fact[],
): { places: { chapter: number; start: number; end: number }[]; missing: string[] } {
  const places: { chapter: number; start: number; end: number }[] = [];
  const missing: string[] = [];
  const own = [...new Set(cited.map((f) => f.chapter))];
  const others = book.chapters
    .map((c) => c.index)
    .filter((c) => !own.includes(c))
    .sort((a, b) => Math.abs(a - own[0]) - Math.abs(b - own[0]) || a - b);
  const find = (token: string) => {
    const number = /^\d/.test(token);
    for (const ch of number ? own : [...own, ...others]) {
      const near = cited.find((f) => f.chapter === ch)?.start ?? 0;
      const at = placeIn(book, ch, token, near);
      if (at) return at;
    }
    return null;
  };
  for (const token of tokens) {
    const whole = find(token);
    if (whole) {
      places.push(whole);
      continue;
    }
    const parts = token.includes('-') ? token.split('-').filter((x) => /^\p{Lu}/u.test(x)) : [];
    const found = parts.map(find);
    if (parts.length && found.every((x) => x !== null)) places.push(...found);
    else missing.push(token);
  }
  return { places, missing };
}

/** The name a card can also ask for from its description; '' when the description says it. */
export function reverseName(name: string, back: string): string {
  const form = evidenceForm(name);
  return form && name.split(/\s+/).length <= 6 && !evidenceForm(back).includes(form) ? name : '';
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
  /** Cards whose example line was not the book's own words: kept without it. */
  examplesCleared: number;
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
  const out: WrittenCheck = {
    cards: [],
    written: 0,
    noCard: 0,
    unused: [],
    examplesCleared: 0,
    leftOut: [],
  };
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
      // An example is the book's own words or it is not shown.
      const example = inBooksWords(w.example, source) ? w.example : '';
      const { places, missing } = placesOf(
        book,
        notInSource(
          [
            w.front,
            w.back,
            w.explanation,
            example,
            w.context,
            ...(o.ideas ? [w.references ?? ''] : []),
          ].join('\n'),
          source,
        ),
        cited,
      );
      if (missing.length) {
        drop(`not in the book where it cites it: ${missing.join(', ')}`);
        continue;
      }
      const key = evidenceForm(`${w.front}|${w.back}`);
      if (seen.has(key)) {
        drop('the same card twice');
        continue;
      }
      seen.add(key);
      if (w.example && !example) out.examplesCleared++;
      const from = cites.includes(w.quote_from) ? byId.get(w.quote_from)! : cited[0];
      const topics = [...new Set(cited.map((f) => f.topic).filter(Boolean))];
      out.cards.push({
        id: cardId(cites, w.front, w.back),
        kind: w.kind,
        front: w.front,
        back: w.back,
        explanation: w.explanation,
        example,
        // A card of facts without a topic has no shared whole to describe.
        context: topics.length || o.ideas ? w.context : '',
        ...(o.ideas
          ? {
              terms: '',
              glossary: [],
              // Written last, for the whole set (follow-up.ts).
              action: '',
              references: w.references ?? '',
              reverse: reverseName(w.reverse ?? '', w.back),
            }
          : {}),
        cites,
        // The check also reads where the book says who somebody under the references is.
        mentions: o.ideas
          ? [...places, ...introductions(book, namesIn(w.references ?? ''), from.chapter)]
          : places,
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

function cardPassages(book: CardBook, c: Card, byId: Map<string, Fact>, o: CardOptions): string[] {
  return passagesOf(
    book,
    [
      ...c.cites.map((id) => {
        const { chapter, start, end } = byId.get(id)!;
        return { chapter, start, end };
      }),
      ...c.mentions.map((m) => ({ ...m, chars: o.mentionChars })),
    ],
    o.passageChars,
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
        passages: cardPassages(book, c, byId, o),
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
    ...(c.action ? { action: c.action } : {}),
    ...(c.references ? { references: c.references } : {}),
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
        passages: cardPassages(book, c, byId, o),
      })),
    },
  }));
}

/** A refused card, its line in `leftOut`, and what was off in full (the other reader's answers too). */
export interface RefusedCard {
  card: Card;
  left: LeftOut;
  off: string;
  /** What stays when writing it again fails: the card without the lines that were off. */
  fallback?: Card;
  /** How many separate ideas it asks, when it is to be split (else one card stays one card). */
  ideas?: number;
}

const factOf = (f: Fact): WriteEvidence['facts'][number] => ({
  id: f.id,
  chapter: f.chapter,
  kind: f.kind,
  topic: f.topic,
  importance: f.importance,
  text: f.text,
  quote: f.quote,
});

/** Every fact that has a card, with its cards, for the cover check. */
export function coverParts(
  title: string,
  cards: Card[],
  facts: Fact[],
  o: CardOptions,
): { key: string; evidence: CoverEvidence }[] {
  const withCards = facts
    .map((f) => ({ f, cards: cards.filter((c) => c.cites.includes(f.id)) }))
    .filter((x) => x.cards.length);
  return batches(withCards, o.perRequest).map((part, i) => ({
    key: `v${i}`,
    evidence: {
      title,
      facts: part.map(({ f, cards: own }) => ({
        id: f.id,
        text: f.text,
        cards: own.map((c) => ({ front: c.front, back: c.back })),
      })),
    },
  }));
}

/** The facts with something no card asks, for the writer. */
export function moreParts(
  meta: BookMeta,
  missing: Map<string, string[]>,
  cards: Card[],
  facts: Fact[],
  o: CardOptions,
): { key: string; evidence: MoreEvidence }[] {
  return batches(
    facts.filter((f) => missing.get(f.id)?.length),
    o.perRequest,
  ).map((part, i) => ({
    key: `m${i}`,
    evidence: {
      title: meta.title,
      author: meta.author,
      facts: part.map((f) => ({
        fact: factOf(f),
        asked: cards
          .filter((c) => c.cites.includes(f.id))
          .map((c) => ({ front: c.front, back: c.back })),
        missing: missing.get(f.id)!,
      })),
    },
  }));
}

/** Refused cards to write again, with the facts they rest on and the other cards of those facts. */
export function rewriteParts(
  meta: BookMeta,
  book: CardBook,
  refused: RefusedCard[],
  facts: Fact[],
  o: CardOptions,
  existing: Card[] = [],
): { key: string; evidence: RewriteEvidence }[] {
  const byId = new Map(facts.map((f) => [f.id, f]));
  return batches(refused, o.perRequest).map((part, i) => ({
    key: `c${i}`,
    evidence: {
      title: meta.title,
      author: meta.author,
      ...(o.ideas
        ? {
            names: namesOf(
              meta,
              book,
              part.flatMap(({ card: c }) => c.cites.map((id) => byId.get(id)!)),
            ),
          }
        : {}),
      cards: part.map(({ card: c, off, ideas }) => ({
        id: c.id,
        front: c.front,
        back: c.back,
        explanation: c.explanation,
        example: c.example,
        context: c.context,
        ...(o.ideas && c.references ? { references: c.references } : {}),
        off,
        ...(o.ideas ? { most: ideas ?? 1 } : {}),
        facts: c.cites.map((id) => factOf(byId.get(id)!)),
        asked: existing
          .filter((x) => x.id !== c.id && x.cites.some((id) => c.cites.includes(id)))
          .map((x) => ({ front: x.front, back: x.back })),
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
  if (v.limits === 'changed' || v.scope === 'changed' || v.speaker === 'changed') return false;
  return v.answer === 'beyond' || v.extras === 'beyond' || status === 'not_in_passage';
}

export function judgeChapterParts(
  title: string,
  book: CardBook,
  cards: Card[],
  other: OtherAnswers,
  facts: Fact[] = [],
): { key: string; evidence: JudgeChapterEvidence }[] {
  const byId = new Map(facts.map((f) => [f.id, f]));
  // A card may also rest on another chapter (how to apply the idea): those passages come along.
  const elsewhere = (ch: number): string => {
    const cited = [...new Set(cards.filter((c) => c.chapter === ch).flatMap((c) => c.cites))]
      .flatMap((id) => byId.get(id) ?? [])
      .filter((f) => f.chapter !== ch);
    const texts = passagesOf(book, cited, DEFAULT_CARD_OPTIONS.passageChars);
    return texts.length
      ? `\n\nPASSAGES FROM OTHER CHAPTERS OF THE BOOK:\n${texts.join('\n\n')}`
      : '';
  };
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
          chapter: { index: c.index, title: c.title, text: `${c.text}${elsewhere(ch)}` },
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
  refused: RefusedCard[];
  /** Cards judged again against their chapter, and those it kept. */
  rechecked: number;
  recheckedKept: number;
  /** Cards right in question and answer whose extra lines said more than the book: kept without them. */
  extrasCleared: number;
}

/**
 * The kept cards with the book's words that show their answer: the passage the judge copied, when
 * it is in the book in a chapter the card rests on; else the quote of the fact the writer named.
 */
export function withShownQuotes(
  book: CardBook,
  cards: Card[],
  facts: Fact[],
  verdictOf: (id: string) => JudgeVerdict | undefined,
  minQuoteForm: number,
): { cards: Card[]; shown: number } {
  const byId = new Map(facts.map((f) => [f.id, f]));
  let shown = 0;
  const out = cards.map((c) => {
    const quote = verdictOf(c.id)?.shows ?? '';
    const hit = quote ? book.find(quote, minQuoteForm, c.chapter) : null;
    if (!hit || !c.cites.some((id) => byId.get(id)?.chapter === hit.chapter)) return c;
    shown++;
    return {
      ...c,
      quote: hit.text,
      chapter: hit.chapter,
      chapterTitle: book.chapters[hit.chapter].title,
      position: hit.position,
    };
  });
  return { cards: out, shown };
}

/**
 * Which cards stay. A card stays when the second reader could answer its question from the
 * passages and the judge found its answer the same as the book's, its extras within the book and
 * its question clear with one answer; or when the passages were too narrow and the whole chapter
 * shows all of that. A card that changes how far a claim goes, or whose it is, never stays. A card
 * whose only fault is in its explanation, example or context stays without those lines: its
 * question and answer are the book's, and everything worth remembering has a card of its own.
 */
export function decideCards(
  cards: Card[],
  other: OtherAnswers,
  verdicts: Map<string, JudgeVerdict>,
  chapterVerdicts: Map<string, JudgeVerdict>,
  /** A card off only in its extra lines is written again first, and stays without them when that fails. */
  mendExtras = false,
): Decided {
  const out: Decided = {
    kept: [],
    leftOut: [],
    refused: [],
    rechecked: 0,
    recheckedKept: 0,
    extrasCleared: 0,
  };
  for (const c of cards) {
    const a = other.get(c.id);
    const first = verdicts.get(c.id);
    const drop = (step: LeftOut['step'], why: string) => {
      const left: LeftOut = {
        step,
        why,
        text: c.front,
        back: c.back,
        cites: c.cites,
        chapter: c.chapter,
      };
      out.leftOut.push(left);
      const read = a?.answer ? `; another reader answered it from the book: ${a.answer}` : '';
      out.refused.push({ card: c, left, off: `${why}${read}` });
    };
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
    const what = v.wrong ? `: ${v.wrong}` : '';
    // A slip in an extra line never costs a card whose question and answer are right. A context
    // that takes the answer back is no slip: without it the answer would stand alone.
    const inExtras = v.where === 'extras' && v.answer === 'same' && v.question === 'ok' && !v.clash;
    const slip = v.limits === 'changed' || v.scope === 'changed' || v.speaker === 'changed';
    if (v.answer === 'differs') drop('judge', `the book says otherwise${what}`);
    else if (v.clash) drop('judge', `its texts tell different things: ${v.clash}`);
    else if (!inExtras && v.limits === 'changed')
      drop('judge', `it goes further than the book${what}`);
    else if (!inExtras && v.scope === 'changed')
      drop(
        'judge',
        `it says of one case what the book says of another or of more (the book: ${v.said_of || '?'})${what}`,
      );
    else if (!inExtras && v.speaker === 'changed')
      drop('judge', `it names the wrong person${what}`);
    else if (v.answer === 'beyond')
      drop('judge', `its answer says more than the book shows${what}`);
    else if (v.question === 'unclear')
      drop('judge', `its question can't be understood without the book${what}`);
    else if (v.question === 'several')
      drop('judge', `its question has several right answers${what}`);
    else if (v.question === 'gives_away')
      drop('judge', `its question gives the answer away${what}`);
    else if (a.status === 'unclear_question')
      drop('answer', "the second reader couldn't understand the question on its own");
    else if (a.status === 'several_answers')
      drop('answer', 'the second reader found several right answers');
    else {
      if (again) out.recheckedKept++;
      if (v.extras === 'beyond' || (inExtras && slip)) {
        const bare: Card = {
          ...c,
          explanation: '',
          example: '',
          context: '',
          ...(c.action === undefined ? {} : { action: '', references: '' }),
        };
        if (mendExtras) {
          drop('judge', `only its context or another extra line is off${what}`);
          out.refused.at(-1)!.fallback = bare;
        } else {
          out.extrasCleared++;
          out.kept.push(bare);
        }
      } else out.kept.push(c);
    }
  }
  return out;
}
