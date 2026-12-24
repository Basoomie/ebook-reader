/**
 * The Evidence line of a card (docs/design/anki-cards.md "The Evidence line"): what official
 * guidance or a review of many studies says about what the card teaches, apart from the book's
 * own text and labelled as not from it. Like a term's meaning it is never a model's memory: it
 * rests on a sentence the program finds in the source, and a second model checks it.
 */
import { evidenceForm } from '../ai/evidence-check';
import { notInSource } from './pipeline';
import type { EvidenceEvidence, EvidenceLine, FoundTopic } from './specs';
import type { Card, CardEvidence } from './types';

export interface EvidencePage {
  site: string;
  /** What kind of source it is, as the card says it. */
  kind: string;
  title: string;
  year: string;
  url: string;
  text: string;
}
export interface EvidenceLookup {
  /** Official health guidance on a topic. */
  guidance(words: string): Promise<EvidencePage[]>;
  /** Guidelines and reviews of many studies. */
  reviews(words: string): Promise<EvidencePage[]>;
}

/** At most this many lines on one card. */
export const EVIDENCE_PER_CARD = 2;
/** A paper's conclusion stands at its abstract's end (Cochrane's run to 7,000): never cut one. */
const SOURCE_CHARS = 15000;

/** Topics with cards that exist and something to search for. */
export function cleanTopics(found: FoundTopic[], cards: Card[]): FoundTopic[] {
  const ids = new Set(cards.map((c) => c.id));
  return found
    .map((t) => ({ ...t, cards: [...new Set(t.cards)].filter((c) => ids.has(c)) }))
    .filter((t) => t.cards.length && (t.guidance.length || t.reviews.length));
}

/** The topic's sources, each once, guidance first. */
export async function topicPages(t: FoundTopic, lookup: EvidenceLookup): Promise<EvidencePage[]> {
  const out = new Map<string, EvidencePage>();
  for (const w of t.guidance) for (const p of await lookup.guidance(w)) out.set(p.url, p);
  for (const w of t.reviews) for (const p of await lookup.reviews(w)) out.set(p.url, p);
  return [...out.values()];
}

export function evidenceOf(
  title: string,
  t: FoundTopic,
  cards: Card[],
  pages: EvidencePage[],
): EvidenceEvidence {
  const byId = new Map(cards.map((c) => [c.id, c]));
  return {
    title,
    topic: t.topic,
    cards: t.cards.map((id) => {
      const c = byId.get(id)!;
      return { id, front: c.front, back: c.back, context: c.context, action: c.action ?? '' };
    }),
    sources: pages.map((p, i) => ({
      id: `s${i}`,
      about: [p.site, p.kind, p.year].filter(Boolean).join(', '),
      title: p.title,
      text: p.text.slice(0, SOURCE_CHARS),
    })),
  };
}

export interface CheckedLine {
  card: string;
  line: CardEvidence;
  /** The source the line rests on, as the writer read it. */
  source: EvidenceEvidence['sources'][number];
}

/** The program's own check: the card and source exist, the sentence and the numbers are in it. */
export function checkLines(
  e: EvidenceEvidence,
  pages: EvidencePage[],
  lines: EvidenceLine[],
  minForm: number,
): { lines: CheckedLine[]; dropped: { text: string; card: string; why: string }[] } {
  const out: CheckedLine[] = [];
  const dropped: { text: string; card: string; why: string }[] = [];
  for (const l of lines) {
    const at = e.sources.findIndex((s) => s.id === l.source);
    const source = e.sources[at];
    const quote = evidenceForm(l.quote);
    const numbers = source ? notInSource(l.text, source.text).filter((x) => /^\d/.test(x)) : [];
    const why = !e.cards.some((c) => c.id === l.card)
      ? 'it names a card that was not given'
      : !source
        ? 'it names a source that was not given'
        : quote.length < minForm || !evidenceForm(source.text).includes(quote)
          ? "the sentence it rests on isn't in the source"
          : numbers.length
            ? `numbers not in the source: ${numbers.join(', ')}`
            : '';
    if (why) {
      dropped.push({ text: l.text, card: l.card, why });
      continue;
    }
    const p = pages[at];
    out.push({
      card: l.card,
      source,
      line: {
        text: l.text,
        stance: l.stance,
        quote: l.quote,
        source: p.site,
        kind: p.kind,
        sourceTitle: p.title,
        year: p.year,
        url: p.url,
      },
    });
  }
  return { lines: out, dropped };
}

/** The lines on their cards: nothing twice in the whole set, at most two on a card. */
export function withEvidence(cards: Card[], lines: CheckedLine[]): Card[] {
  const seen = new Set<string>();
  const by = new Map<string, CardEvidence[]>();
  for (const { card, line } of lines) {
    const key = `${line.url}|${evidenceForm(line.quote)}`;
    const on = by.get(card) ?? [];
    if (seen.has(key) || on.length >= EVIDENCE_PER_CARD) continue;
    seen.add(key);
    by.set(card, [...on, line]);
  }
  return cards.map((c) => (by.has(c.id) ? { ...c, evidence: by.get(c.id) } : c));
}
