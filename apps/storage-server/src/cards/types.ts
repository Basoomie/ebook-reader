/**
 * Anki cards from a book (the measuring step; docs/design/anki-cards.md): the shapes the steps
 * pass along. Test-only for now: nothing here runs in the server (`cli cards test-run`).
 */

/** What a fact is; each kind has its own card shape (the writer's instructions, specs.ts). */
export type FactKind =
  | 'concept'
  | 'finding'
  | 'study'
  | 'mechanism'
  | 'comparison'
  | 'step'
  | 'action'
  | 'model';
export const FACT_KINDS: FactKind[] = [
  'concept',
  'finding',
  'study',
  'mechanism',
  'comparison',
  'step',
  'action',
  'model',
];

/** 3 = central to the book, 2 = supports a main idea, 1 = a detail worth keeping. */
export type Importance = 1 | 2 | 3;

/** One thing the book says, after the quote check. */
export interface Fact {
  /** "<role>:<chapter>:<n>", stable for the same answer. */
  id: string;
  model: string;
  chapter: number;
  kind: FactKind;
  /** The study, procedure, comparison or model it belongs to ('' = stands alone). */
  topic: string;
  importance: Importance;
  text: string;
  /** The book's own text at the place the model's quote was found (never the model's typing). */
  quote: string;
  /** Reader position of the quote's first character (`/open?book=…&pos=…`). */
  position: number;
  /** Where the quote is in its chapter's text (UTF-16 offsets). */
  start: number;
  end: number;
}

/** A card as the writer gave it, before the checks. */
export interface RawCard {
  kind: FactKind;
  front: string;
  back: string;
  cites: string[];
  quote_from: string;
  explanation: string;
  example: string;
  context: string;
  terms?: string;
  action?: string;
  references?: string;
  reverse?: string;
}

/** What a term means, from a source outside the book, with the source's sentence it rests on. */
export interface CardTerm {
  term: string;
  /** Other words the cards use for the very same thing. */
  also?: string[];
  meaning: string;
  /** The question of the term's own card. */
  question: string;
  quote: string;
  source: string;
  sourceTitle: string;
  url: string;
  /** For a quote from the book: its page. */
  page?: number | string;
  /** Further sentences it rests on: the normal values, what sets it apart, the side the book speaks of. */
  more?: {
    quote: string;
    source: string;
    sourceTitle: string;
    url: string;
    page?: number | string;
  }[];
}

/** What official guidance or a review of many studies says about what a card teaches: never the book's. */
export interface CardEvidence {
  text: string;
  /** Next to what the card says: more than it, the same, or against it. */
  stance: 'adds' | 'agrees' | 'disagrees';
  quote: string;
  source: string;
  kind: string;
  sourceTitle: string;
  year: string;
  url: string;
}

/**
 * A line a rerun would add to a card the reader kept, which their note didn't ask for: it waits
 * beside the card until they accept it, and never travels into Anki before that.
 */
export interface CardSuggestion {
  /** 'card': a card of its own for a question the reader's note asked. */
  field: 'action' | 'caution' | 'terms' | 'evidence' | 'card';
  text: string;
  /** The line it would take the place of. */
  replaces?: string;
  term?: CardTerm;
  evidence?: CardEvidence;
  card?: { front: string; back: string; quote: string };
}

/** A card that passed the code checks, with what travels into Anki. */
export interface Card {
  /** Stable for the same facts and wording: a hash of the cited ids, front and back. */
  id: string;
  kind: FactKind;
  front: string;
  back: string;
  explanation: string;
  example: string;
  context: string;
  /** Ideas-first cards only: the terms the card uses, each with what it means. */
  terms?: string;
  /** The terms line's meanings, each with its source. */
  glossary?: CardTerm[];
  /** How to apply the idea, from the book. */
  action?: string;
  /** A warning from the book about what the card tells the reader to do. */
  caution?: string;
  /** What evidence outside the book says, labelled as that. */
  evidence?: CardEvidence[];
  /** What to look up, a line each: "who or what: what it is and which part of the card is its". */
  references?: string;
  /** The name this card can also be asked for from its answer ('' = one direction only). */
  reverse?: string;
  /** Lines the reader didn't ask for, waiting for their yes: no part of the card. */
  suggestions?: CardSuggestion[];
  /** Made at the reader's wish from a question on another card (that card's question): the last steps leave it as it is. */
  from?: string;
  /** A term's own card: its answer comes from this source, not from the book. */
  outside?: CardTerm;
  cites: string[];
  /** Where names and numbers on the card stand that its cited passages don't hold: the checks read these places too. */
  mentions: { chapter: number; start: number; end: number }[];
  /** The book's words that show the answer: the judge's passage when it is in the book, else the writer's fact's. */
  quote: string;
  chapter: number;
  chapterTitle: string;
  position: number;
  /**
   * The page the quote stands on: the printed page when the file carries page marks (a range
   * where a mark could not be placed), else counted from its position (`CardOptions.pageChars`).
   */
  page?: number | string;
  /** The page the example sentence (the book's own words) stands on. */
  examplePage?: number | string;
  importance: Importance;
  topic: string;
}

/** A card or fact that was left out, with the reason (nothing disappears silently). */
export interface LeftOut {
  step:
    | 'quote'
    | 'cross-check'
    | 'writer'
    | 'code'
    | 'answer'
    | 'judge'
    | 'worth'
    | 'action'
    | 'term'
    | 'evidence';
  why: string;
  /** What was left out: a fact's text, or a card's front and back. */
  text: string;
  back?: string;
  cites?: string[];
  chapter?: number;
}
