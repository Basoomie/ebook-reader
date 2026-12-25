/**
 * What follows a chapter's ideas (docs/design/anki-cards.md "The rehearsal on an unseen
 * chapter"): the central facts no card rests on, the questions the cards raise, and the actions.
 * These steps only add. Pure; engine.ts asks the models.
 */
import type { CardBook } from './book';
import { passagesOf } from './book';
import { notInSource, type CardOptions } from './pipeline';
import type {
  ActionCheckEvidence,
  ActionLine,
  ActionVerdict,
  DroppedCard,
  FinishedCard,
  OpenQuestion,
  SubjectsAnswer,
} from './specs';
import { wordCount } from './terms';
import type { Card, Fact, LeftOut } from './types';

/** What the writer is told, in words. A card is sent back only when it is clearly over. */
const SIZES = { answer: 35, items: 5, item: 8, context: 40, slack: 1.2 };

/** Which texts of a card are too long to be read in a few seconds ([] = none). */
export function sizeFaults(c: Pick<Card, 'back' | 'context'>): string[] {
  const items = c.back.split('; ').filter(Boolean);
  const over = (text: string, most: number) => wordCount(text) > most * SIZES.slack;
  const list =
    items.length > 2 && items.length <= SIZES.items && !items.some((x) => over(x, SIZES.item));
  return [
    !list && over(c.back, SIZES.answer)
      ? `the answer is too long: at most ${SIZES.answer} words, or ${SIZES.items} items of ${SIZES.item} words`
      : '',
    over(c.context, SIZES.context) ? `the context is too long: at most ${SIZES.context} words` : '',
  ].filter(Boolean);
}

export const asFinished = (cards: Card[]): FinishedCard[] =>
  cards.map(({ id, front, back, context }) => ({ id, front, back, context }));

/** The cards of a chapter the worth check threw out, for the steps that write more. */
export const droppedCards = (out: LeftOut[], chapter: number): DroppedCard[] =>
  out
    .filter((l) => l.step === 'worth' && l.chapter === chapter)
    .map((l) => ({ front: l.text, back: l.back ?? '', why: l.why }));

/** The central facts of the chapter no card rests on. */
export function openFacts(facts: Fact[], cards: Card[]): Fact[] {
  const used = new Set(cards.flatMap((c) => c.cites));
  return facts.filter((f) => f.importance === 3 && !used.has(f.id));
}

/** The questions no card answers: an answer named is one only when that card exists. */
export function openQuestions(asked: SubjectsAnswer['questions'], cards: Card[]): OpenQuestion[] {
  const ids = new Set(cards.map((c) => c.id));
  const seen = new Set<string>();
  return asked
    .filter((q) => !ids.has(q.answered_by))
    .filter((q) => {
      const key = q.question.toLowerCase();
      return !seen.has(key) && !!seen.add(key);
    })
    .map(({ subject, asks, question }) => ({ subject, asks, question }));
}

export interface ActionReport {
  /** Lines given, those whose numbers and names stand in their passages, those the check passed. */
  given: number;
  inBook: number;
  kept: number;
}

/** A refused action line, by its card. */
export interface DroppedLine {
  /** The refused line was the card's caution. */
  warns?: boolean;
  id: string;
  left: LeftOut;
}

/** The program's own check of the action lines: a card and facts that exist, nothing the passages lack. */
export function checkActions(
  title: string,
  book: CardBook,
  lines: ActionLine[],
  cards: Card[],
  facts: Fact[],
  o: CardOptions,
): { lines: ActionLine[]; evidence: ActionCheckEvidence['cards']; dropped: DroppedLine[] } {
  const byId = new Map(cards.map((c) => [c.id, c]));
  const fact = new Map(facts.map((f) => [f.id, f]));
  const out: ReturnType<typeof checkActions> = { lines: [], evidence: [], dropped: [] };
  const seen = new Set<string>();
  for (const l of lines) {
    const c = byId.get(l.id);
    // One action and one caution a card at most.
    if (!c || seen.has(lineKey(l))) continue;
    const cited = [...new Set(l.cites)].flatMap((id) => fact.get(id) ?? []);
    const passages = passagesOf(book, cited, o.passageChars);
    const missing = notInSource(l.action, [...passages, title].join('\n'));
    const why = !cited.length
      ? 'the action cites no checked fact'
      : missing.length
        ? `the action says what its passages don't: ${missing.join(', ')}`
        : '';
    if (why) {
      out.dropped.push({
        id: l.id,
        ...(l.warns ? { warns: true } : {}),
        left: { step: 'action', why, text: c.front, back: l.action, chapter: c.chapter },
      });
      continue;
    }
    seen.add(lineKey(l));
    // What a caution may warn about: this try's action line, else the one the card has.
    const own = lines.find((x) => x.id === l.id && !x.warns)?.action || c.action;
    out.lines.push({ ...l, cites: cited.map((f) => f.id) });
    out.evidence.push({
      id: lineKey(l),
      front: c.front,
      back: c.back,
      context: c.context,
      action: l.action,
      ...(l.warns ? { warns: true } : {}),
      ...(l.warns && own ? { own } : {}),
      passages,
    });
  }
  return out;
}

/** A line's own id: a card may have an action and a caution. */
export const lineKey = (l: { id: string; warns: boolean }): string => (l.warns ? `${l.id}!` : l.id);

/** The cards with the action and caution lines that passed the check. */
export function withActions(
  cards: Card[],
  lines: ActionLine[],
  verdicts: Map<string, ActionVerdict>,
): { cards: Card[]; dropped: DroppedLine[]; kept: number } {
  const good = new Map<string, ActionLine>();
  const dropped: DroppedLine[] = [];
  const byId = new Map(cards.map((c) => [c.id, c]));
  for (const l of lines) {
    const v = verdicts.get(lineKey(l));
    const why = !v
      ? 'no verdict on it'
      : [
          v.wrong,
          v.clash,
          v.serves
            ? ''
            : l.warns
              ? "it warns of something the card doesn't tell the reader to do"
              : "it doesn't serve the card's question",

          v.doable ? '' : "a reader couldn't do it with this line alone",
        ]
          .filter(Boolean)
          .join('; ');
    const c = byId.get(l.id)!;
    if (!why) good.set(lineKey(l), l);
    else
      dropped.push({
        id: l.id,
        ...(l.warns ? { warns: true } : {}),
        left: {
          step: 'action',
          why: `the action failed the check: ${why}`,
          text: c.front,
          back: l.action,
          chapter: c.chapter,
        },
      });
  }
  return {
    cards: cards.map((c) => {
      const act = good.get(c.id);
      const warn = good.get(`${c.id}!`);
      if (!act && !warn) return c;
      return {
        ...c,
        ...(act ? { action: act.action } : {}),
        ...(warn ? { caution: warn.action } : {}),
        cites: [...new Set([...c.cites, ...(act?.cites ?? []), ...(warn?.cites ?? [])])],
      };
    }),
    dropped,
    kept: good.size,
  };
}
