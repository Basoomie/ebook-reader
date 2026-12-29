/**
 * Anki cards from a book, the measuring step's engine: the book's text for English (spaces kept,
 * a quote carried in the book's own words), the code checks (a quote not in the book, a number or
 * a name not in the book where the card cites it, a card citing nothing, the same card twice), and
 * whole runs through the shared AI layer with a stand-in provider: two readers and one, a chapter
 * a reader left out, a wording the check refuses, a card its passages show only partly, a card
 * that drops the book's "some" or names the wrong person, answers cut off, a book with nothing
 * worth a card, and a run started again asking nothing twice.
 */
import { marksIn, placePages, printedPage } from '../src/cards/printed-pages';
import { existsSync, readFileSync, writeFileSync } from 'fs';
import path from 'path';
import { afterEach, describe, expect, it } from 'vitest';
import type { EvidenceLookup } from '../src/cards/evidence';
import type { TermLookup } from '../src/cards/terms';
import type { CallInput, CallResult, ProviderClient } from '../src/ai/providers';
import { AiRunner } from '../src/ai/runner';
import type { BookScript } from '../src/audio/book-script';
import { CardBook, chapterWindows, mergeRanges } from '../src/cards/book';
import { openCardsDb } from '../src/cards/cards-db';
import { compareModels } from '../src/cards/compare';
import {
  CARD_SETUPS,
  finishRun,
  judgeWorth,
  runCards,
  runOnePass,
  type CardBookInput,
} from '../src/cards/engine';
import { checkLines, evidenceFaults } from '../src/cards/evidence';
import {
  chapterParts,
  checkWritten,
  decideCards,
  DEFAULT_CARD_OPTIONS,
  inBooksWords,
  namesIn,
  namesOf,
  notInSource,
  numbersNotIn,
  numbersIn,
  placesOf,
  spelledNumbersIn,
  withShownQuotes,
  writeGroups,
} from '../src/cards/pipeline';
import {
  CARD_MODELS,
  cardModelForTask,
  CARD_SPECS,
  referenceLines,
  type EvidenceVerdict,
  type JudgeVerdict,
  type WorthVerdict,
} from '../src/cards/specs';
import { StepClock } from '../src/cards/step-clock';
import { cardsListing } from '../src/cards/test-run';
import type { Card, CardEvidence, CardTerm, Fact } from '../src/cards/types';
import { healthEvidence, medlinePages, pubmedPages } from '../src/cards/health-sources';
import { entryText, wiktionaryEntry } from '../src/cards/dictionary';
import {
  bookSentence,
  bookSource,
  checkDefined,
  cleanTerms,
  sourceText,
  termCard,
  termQuestion,
  titleNote,
  withPages,
} from '../src/cards/terms';
import { wikipediaLookup } from '../src/cards/wikipedia';
import { planWorth, settleMended } from '../src/cards/worth';
import { byHand, questionFile } from '../src/cards/by-hand';
import { sizeFaults } from '../src/cards/follow-up';
import { isCountedChar } from '../src/summaries/book-text';
import { askedMetrics, Pump } from '../src/summaries/engine';
import { MODELS } from '../src/summaries/specs';
import { makeAiCore } from './helpers/ai-env';
import { makeTempDir } from './helpers/spawn-server';

/** A book script as the reader's import gives it: trimmed pieces, positions in counted characters. */
function scriptOf(chapters: { title: string; paragraphs: string[][] }[]): BookScript {
  let pos = 0;
  const out: BookScript = { version: 3, characters: 0, chapters: [] };
  chapters.forEach((c, i) => {
    const start = pos;
    const sentences = [];
    for (const p of c.paragraphs)
      for (let k = 0; k < p.length; k++) {
        sentences.push({
          text: p[k],
          reading: p[k],
          position: pos,
          paragraphEnd: k === p.length - 1,
        });
        for (const ch of p[k]) if (isCountedChar(ch)) pos++;
      }
    out.chapters.push({
      index: i,
      title: c.title,
      startCharacter: start,
      characters: pos - start,
      sentences,
    });
  });
  out.characters = pos;
  return out;
}

const SCRIPT = scriptOf([
  {
    title: 'One: Nose',
    paragraphs: [
      [
        'Breathing through the nose filters and warms the air!',
        'In the Stanford experiment, the author plugged his nose for ten days. His blood pressure rose by an average of 13 points.',
      ],
      ['Olsson called it “miserable.”'],
    ],
  },
  {
    title: 'Two: Slow',
    paragraphs: [
      ['The perfect breath is 5.5 seconds in and 5.5 seconds out.'],
      [
        'To practice it, sit up straight in a quiet room, every morning?',
        'Then relax the shoulders and let the belly go soft.',
        'Then breathe in softly through the nose, never the mouth.',
      ],
    ],
  },
  { title: 'Acknowledgments', paragraphs: [['Thanks to everyone who held their breath for me.']] },
]);

describe('the book text for the cards', () => {
  const book = new CardBook(SCRIPT, 'en');

  it('keeps the spaces between a paragraph’s pieces, and paragraphs on their own lines', () => {
    expect(book.chapters[0].text).toBe(
      'Breathing through the nose filters and warms the air! In the Stanford experiment, the author plugged his nose for ten days. His blood pressure rose by an average of 13 points.\nOlsson called it “miserable.”',
    );
    // A language written without spaces is joined as it is.
    const ja = new CardBook(
      scriptOf([{ title: 'a', paragraphs: [['一つ目。', '二つ目。']] }]),
      'ja',
    );
    expect(ja.chapters[0].text).toBe('一つ目。二つ目。');
  });

  it('finds a quote whole and gives the book’s own words and reader position for it', () => {
    // The model's typing differs in capitals and punctuation; the card carries the book's.
    const hit = book.find('breathing through the nose filters and warms the air', 20)!;
    expect(hit).toMatchObject({ chapter: 0, start: 0, position: 0 });
    expect(hit.text).toBe('Breathing through the nose filters and warms the air');
    // Across the pieces of a paragraph, at the reader's position of its first character.
    const across = book.find('warms the air. in the stanford experiment', 20)!;
    expect(across.text).toBe('warms the air! In the Stanford experiment');
    expect(across.position).toBe(SCRIPT.chapters[0].sentences[1].position - 'warmstheair'.length);
    // Not in the book; too short to be evidence; never across two chapters.
    expect(book.find('mouthbreathing lowers IQ by twenty points', 20)).toBeNull();
    expect(book.find('the nose', 20)).toBeNull();
    expect(book.find('called it miserable. The perfect breath is 5.5 seconds', 20)).toBeNull();
    // The chapter the model named wins when a quote is in two.
    const twice = new CardBook(
      scriptOf([
        { title: 'a', paragraphs: [['The same words stand here twice.']] },
        { title: 'b', paragraphs: [['The same words stand here twice.']] },
      ]),
      'en',
    );
    expect(twice.find('the same words stand here twice', 20, 1)?.chapter).toBe(1);
    expect(twice.find('the same words stand here twice', 20)?.chapter).toBe(0);
  });

  it('a passage is whole words around the quote; windows hold chapters in order', () => {
    const hit = book.find('His blood pressure rose by an average of 13 points', 20)!;
    const [a, b] = book.passage(0, hit.start, hit.end, 12);
    expect(book.chapters[0].text.slice(a, b)).toBe(
      'for ten days. His blood pressure rose by an average of 13 points.\nOlsson called',
    );
    expect(
      mergeRanges([
        [5, 9],
        [0, 6],
        [20, 30],
      ]),
    ).toEqual([
      [0, 9],
      [20, 30],
    ]);
    expect(chapterWindows(book, 300)).toEqual([[0], [1, 2]]);
    expect(chapterWindows(book, 100_000)).toEqual([[0, 1, 2]]);
  });
});

describe('the wait for half-price answers', () => {
  it('counts from the start of a step, not of the run, and more of the same step is no new start', () => {
    let now = 0;
    const c = new StepClock(30, () => now);
    c.at('reading');
    now = 29;
    expect(c.late()).toBe(false);
    c.at('checking');
    now = 50;
    c.at('checking');
    expect(c.late()).toBe(false);
    now = 59;
    expect(c.late()).toBe(true);
  });
});

describe('numbers and names must stand in the cited passages', () => {
  it('reads numbers and the names capitals show, not a sentence’s first word', () => {
    expect(numbersIn('1,000 people, 5.5 seconds, 13 points, in 1968.')).toEqual([
      '1000',
      '5.5',
      '13',
      '1968',
    ]);
    expect(
      namesIn('According to James Nestor, what did Dr. Kling’s study at Stanford find? I agree.'),
    ).toEqual(['James', 'Nestor', 'Dr', 'Kling', 'Stanford']);
    // A step list: each line starts a sentence, and so does what follows the blank.
    expect(namesIn('The perfect breath:\n1. Sit up straight\n2. […] Then breathe')).toEqual([]);
  });

  it('names what is missing, and nothing when all of it is there', () => {
    const source = 'His blood pressure rose by an average of 13 points at Stanford.\nJames Nestor';
    expect(
      notInSource('According to James Nestor, it rose 13 points at Stanford.', source),
    ).toEqual([]);
    expect(notInSource('It rose 15 points, said Huberman.', source)).toEqual(['15', 'Huberman']);
    // A step list's own numbering is not a number of the book.
    expect(notInSource('The steps:\n1. Breathe\n2) […]', source)).toEqual([]);
  });

  it('a number the book spells out in words is the same number in digits', () => {
    expect(
      spelledNumbersIn(
        'Forty-five percent, a quarter; two hundred and fifty people, four thousand, a hundred, twenty-one, no one. Hundreds came, and nine',
      ),
    ).toEqual(['45', '250', '4000', '100', '21', '1', '9']);
    expect(
      spelledNumbersIn('between a dozen and 20, half a dozen eggs, two dozen men, dozens of them'),
    ).toEqual(['12', '6', '24']);
    const source =
      'Forty-five percent of adults snore occasionally, and a quarter snore constantly.';
    expect(notInSource('What share of adults snore occasionally? 45 percent.', source)).toEqual([]);
    expect(notInSource('What share of adults snore occasionally? 46 percent.', source)).toEqual([
      '46',
    ]);
  });

  it('a name or number outside the passages: found in the book it is shown to the checks, else missing', () => {
    const book = new CardBook(
      scriptOf([
        { title: 'a', paragraphs: [['Anders Olsson swims. In 1968 he began, with 5,000 dives.']] },
        { title: 'b', paragraphs: [['Olsson tested 12 people trained by Hof.']] },
      ]),
      'en',
    );
    const cited = [{ chapter: 1, start: 0 }] as Fact[];
    const at = (tokens: string[], c = cited) => {
      const r = placesOf(book, tokens, c);
      return {
        found: r.places.map((p) => book.chapters[p.chapter].text.slice(p.start, p.end)),
        missing: r.missing,
      };
    };
    // A first name from another chapter; a compound whose name the book has.
    expect(at(['Anders', 'Hof-trained'])).toEqual({ found: ['Anders', 'Hof'], missing: [] });
    // A number of another chapter is another number; part of a word ("swims") is no name.
    expect(at(['1968', 'Swim', 'Huberman-style'])).toEqual({
      found: [],
      missing: ['1968', 'Swim', 'Huberman-style'],
    });
    // In its own chapter a number is found however it is written.
    expect(at(['5000'], [{ chapter: 0, start: 0 }] as Fact[]).found).toEqual(['5,000']);
  });
});

describe('writing requests and the quote on a card', () => {
  const fact = (id: string, chapter: number, topic = '') => ({ id, chapter, topic }) as Fact;

  it('writing requests hold at most so many facts, never split a study, and keep the book’s order', () => {
    const facts = [
      fact('a', 0),
      fact('b', 0, 'the trial'),
      fact('c', 0),
      fact('d', 0, 'The trial'),
      fact('e', 1, 'the trial'),
    ];
    expect(writeGroups(facts, 3).map((g) => g.map((x) => x.id))).toEqual([
      ['a', 'b', 'd'],
      ['c', 'e'],
    ]);
    // A study larger than the limit stands alone, whole.
    expect(writeGroups(facts, 1).map((g) => g.map((x) => x.id))).toEqual([
      ['a'],
      ['b', 'd'],
      ['c'],
      ['e'],
    ]);
    expect(writeGroups([], 3)).toEqual([]);
  });

  it('the card carries the passage the check found the answer in, only when the book has it there', () => {
    const book = new CardBook(SCRIPT, 'en');
    const facts = [fact('f', 0)];
    const card = { id: 'c', cites: ['f'], chapter: 0, quote: 'the writer’s' } as Card;
    const shown = (shows: string) =>
      withShownQuotes(book, [card], facts, () => ({ shows }) as never, 20);
    expect(shown('his blood pressure rose by an average of 13 points')).toMatchObject({
      shown: 1,
      cards: [{ quote: 'His blood pressure rose by an average of 13 points', chapter: 0 }],
    });
    // Invented, or from a chapter the card doesn't rest on: the writer's quote stays.
    for (const q of ['his blood pressure doubled within the ten days', FACTS.perfect.quote, ''])
      expect(shown(q)).toEqual({ shown: 0, cards: [card] });
  });

  it('an example line is the book’s own words or it is not shown; a card off only in its extra lines stays without them', () => {
    const source =
      'they offer a clear reflection of what happens to our own species: after just a few months, faces grew long, slack-jawed, and glazed over.';
    expect(inBooksWords('After just a few months, faces grew long … and glazed over', source)).toBe(
      true,
    );
    // The writer's own sentence says whose faces; the book doesn't.
    expect(inBooksWords('After just a few months, the monkeys’ faces grew long.', source)).toBe(
      false,
    );
    expect(inBooksWords('', source)).toBe(false);

    const book = new CardBook(SCRIPT, 'en');
    const f = {
      ...fact('f', 0),
      start: 0,
      end: 50,
      importance: 2,
      quote: 'q',
      position: 0,
    } as Fact;
    const written = (example: string) =>
      checkWritten(
        [
          {
            cards: [
              {
                kind: 'finding',
                front: 'What does breathing through the nose do to the air?',
                back: 'It filters and warms it.',
                cites: ['f'],
                quote_from: 'f',
                explanation: '',
                example,
                context: '',
              },
            ],
            no_card: [],
          },
        ],
        [f],
        book,
        { title: 'Breath', author: 'James Nestor' } as never,
        DEFAULT_CARD_OPTIONS,
      );
    expect(written('the author plugged his nose for ten days')).toMatchObject({
      examplesCleared: 0,
      cards: [{ example: 'the author plugged his nose for ten days' }],
    });
    // Not the book's words, with a number the book doesn't have: the card stays, the line goes.
    expect(written('The author plugged his own nose for 12 days')).toMatchObject({
      examplesCleared: 1,
      leftOut: [],
      cards: [{ example: '', back: 'It filters and warms it.' }],
    });

    const card = {
      id: 'c',
      front: 'q',
      back: 'a',
      explanation: 'why',
      example: 'ex',
      context: 'whole',
      cites: ['f'],
      chapter: 0,
    } as Card;
    const verdict = (extras: 'ok' | 'beyond'): JudgeVerdict => ({
      id: 'c',
      shows: '',
      wrong: '',
      limits: 'kept',
      said_of: '',
      scope: 'kept',
      speaker: 'kept',
      answer: 'same',
      extras,
      question: 'ok',
    });
    const decide = (chapter: 'ok' | 'beyond', mendExtras = false, clash = '') =>
      decideCards(
        [card],
        new Map([['c', { status: 'answered' as const, answer: 'a' }]]),
        new Map([['c', verdict('beyond')]]),
        new Map([['c', { ...verdict(chapter), clash }]]),
        mendExtras,
      );
    // The passages didn't show the extra lines, the whole chapter does: they stay.
    expect(decide('ok')).toMatchObject({ kept: [card], extrasCleared: 0, refused: [] });
    // The chapter doesn't either: the question and answer are right, the lines go.
    expect(decide('beyond')).toMatchObject({
      kept: [{ id: 'c', front: 'q', back: 'a', explanation: '', example: '', context: '' }],
      extrasCleared: 1,
      refused: [],
      leftOut: [],
    });
    // With a second writing to come, it is written again first, and falls back to those two.
    expect(decide('beyond', true)).toMatchObject({
      kept: [],
      refused: [{ fallback: { id: 'c', back: 'a', context: '' } }],
    });
    // A slip that stands only in the context costs the context, not the card.
    const slip = (where: 'extras' | 'card') =>
      decideCards(
        [card],
        new Map([['c', { status: 'answered' as const, answer: 'a' }]]),
        new Map([['c', { ...verdict('ok'), speaker: 'changed' as const, where }]]),
        new Map([['c', { ...verdict('ok'), speaker: 'changed' as const, where }]]),
      );
    expect(slip('extras')).toMatchObject({ kept: [{ back: 'a', context: '' }], refused: [] });
    expect(slip('card')).toMatchObject({ kept: [], refused: [{ card: { id: 'c' } }] });
    // An answer the book's own sentence takes back is never shown as it is.
    expect(decide('ok', false, 'the book says it does not last')).toMatchObject({
      kept: [],
      refused: [{ off: expect.stringContaining('tell different things') }],
    });
  });
});

// ---------------------------------------------------------------------------------------------
// whole runs with a stand-in provider

interface Log {
  calls: { model: string; schema: string; user: string; shared?: number; answered?: number }[];
  searched?: number;
}

const FACTS = {
  nose: {
    kind: 'finding',
    topic: '',
    importance: 3,
    text: 'Breathing through the nose filters and warms the air.',
    quote: 'breathing through the nose filters and warms the air',
  },
  plugged: {
    kind: 'study',
    topic: 'the Stanford experiment',
    importance: 2,
    text: 'In the Stanford experiment the author plugged his nose for ten days.',
    quote: 'the author plugged his nose for ten days',
  },
  pressure: {
    kind: 'study',
    topic: 'the Stanford experiment',
    importance: 2,
    text: 'In the Stanford experiment the author’s blood pressure rose by an average of 13 points.',
    quote: 'His blood pressure rose by an average of 13 points',
  },
  invented: {
    kind: 'finding',
    topic: '',
    importance: 1,
    text: 'Mouthbreathing lowers IQ.',
    quote: 'Mouthbreathing lowers IQ by twenty points in children',
  },
  perfect: {
    kind: 'finding',
    topic: '',
    importance: 3,
    text: 'The perfect breath is 5.5 seconds in and 5.5 seconds out.',
    quote: 'The perfect breath is 5.5 seconds in and 5.5 seconds out',
  },
  sit: {
    kind: 'step',
    topic: 'practicing the perfect breath',
    importance: 2,
    text: 'Practicing the perfect breath, step 1: sit up straight.',
    quote: 'To practice it, sit up straight in a quiet room',
  },
  relax: {
    kind: 'step',
    topic: 'practicing the perfect breath',
    importance: 2,
    text: 'Practicing the perfect breath, step 2: relax the shoulders.',
    quote: 'Then relax the shoulders and let the belly go soft',
  },
  softly: {
    kind: 'step',
    topic: 'practicing the perfect breath',
    importance: 1,
    text: 'Practicing the perfect breath, step 3: breathe in softly through the mouth.',
    quote: 'Then breathe in softly through the nose, never the mouth',
  },
};

interface StandIn {
  nothing?: boolean;
  /** Sol's reading answer for chapters 1 and 2 together is cut off. */
  cutOff?: boolean;
  /** A writing answer for more than three facts is cut off. */
  writeCutOff?: boolean;
  /** The check refuses Sonnet's wording of the nose fact, which both readers found. */
  badWording?: boolean;
  /** The reader words the refused step 3 again: first still wrong, then right; one quote is made up. */
  rewords?: boolean;
  /** The last of three or more verdicts comes under the first claim's id, and refuses. */
  wrongId?: boolean;
  /** The second look at chapter 1 finds two steps, repeats a listed fact and makes one up. */
  secondLook?: boolean;
  /** The refused "all people" card is written again: first still so, then right. */
  rewrites?: boolean;
  /** A card to be mended comes back taken apart into two. */
  splits?: boolean;
  shortIds?: boolean;
  leavesOut?: boolean;
  /** The second check finds the nose fact and the plugged-nose fact off; only the first is worded right. */
  standing?: boolean;
  /** The cover check finds that no card asks for the exhale. */
  cover?: boolean;
}

/** Answers each step from the prompt, as a careful model would, with the slips the checks catch. */
function standIn(log: Log, o: StandIn = {}): (p: 'anthropic' | 'openai') => ProviderClient {
  const solFacts: Record<number, unknown[]> = {
    0: [FACTS.nose, FACTS.pressure],
    1: [FACTS.perfect, FACTS.sit, FACTS.relax, FACTS.softly],
  };
  const answer = (input: CallInput): unknown => {
    const name = input.schema?.name ?? '';
    const u = input.user;
    const sol = input.model === MODELS.sol;
    if (name === 'chapter_cards') {
      const card = (front: string, back: string, cites: string[], action = '') => ({
        kind: 'finding',
        front,
        back,
        cites,
        quote_from: cites[0],
        explanation: '',
        example: '',
        context: '',
        references: [],
        reverse: '',
        action,
        caution: '',
      });
      return {
        facts: [
          { from: 'Breathing through the nose filters', to: 'and warms the air' },
          { from: 'this sentence is nowhere in the book', to: 'at all' },
          { from: 'In the Stanford experiment, the author', to: 'by an average of 13 points.' },
          { from: 'Olsson called it “miserable.”', to: '' },
        ],
        cards: [
          card('What does breathing through the nose do to the air?', 'It filters and warms it.', [
            'f1',
          ]),
          card('What filters the air we breathe?', 'Breathing through the mouth.', ['f1']),
          card('What does a made-up passage say?', 'Something made up.', ['f2']),
          card(
            'What happened to the blood pressure of a man who plugged his nose for ten days?',
            'It rose by an average of 13 points.',
            ['f3'],
            'Keep the nose free.',
          ),
          card('What did Olsson call it?', '“Miserable.”', ['f4'], 'Breathe through the mouth.'),
        ],
        no_card: [{ id: 'what Olsson called it', reason: 'story' }],
      };
    }
    if (name === 'chapter_facts' && u.includes('READ THIS:')) {
      // A chapter asked alone. Sol's are the chapters of its cut-off answer.
      const ch = Number(/^=== Chapter (\d+):/m.exec(u)?.[1]);
      return sol && solFacts[ch]
        ? { none: '', items: solFacts[ch] }
        : { none: 'not_content', items: [] };
    }
    if (name === 'chapter_facts') {
      const given = [...u.matchAll(/^=== Chapter (\d+):/gm)].map((m) => Number(m[1]));
      if (o.nothing)
        return {
          chapters: given.map((chapter) => ({
            chapter,
            none: chapter === 2 ? 'not_content' : 'nothing_worth_remembering',
            items: [],
          })),
        };
      const per: Record<number, unknown[]> = sol
        ? solFacts
        : { 0: [FACTS.nose, FACTS.plugged, FACTS.pressure, FACTS.invented], 1: [FACTS.perfect] };
      // Sol covers the acknowledgments; Sonnet (and Opus) leave them out and are asked again.
      return {
        chapters: given
          .filter((ch) => per[ch] || sol)
          .map((ch) => ({ chapter: ch, none: per[ch] ? '' : 'not_content', items: per[ch] ?? [] })),
      };
    }
    if (name === 'missed_facts') {
      const items =
        o.secondLook && u.includes('=== Chapter 1:')
          ? [FACTS.perfect, FACTS.sit, FACTS.invented, FACTS.relax]
          : [];
      return { none: items.length ? '' : 'nothing_worth_remembering', items };
    }
    if (name === 'rewritten_cards')
      return {
        cards: [...u.matchAll(/^REFUSED (\S+)\nQUESTION: (.*)\n[^]*?^FACTS:\n(\S+) /gm)].map(
          (m) => {
            if (m[2].includes('the book say'))
              return {
                id: m[1],
                cards: [
                  {
                    kind: 'finding',
                    front: 'What does breathing through the nose do to the air?',
                    back: 'It filters and warms it.',
                    cites: [m[3]],
                    quote_from: m[3],
                    explanation: '',
                    example: '',
                    context: '',
                    action: '',
                    references: '',
                    reverse: '',
                  },
                ].flatMap((c) =>
                  o.splits ? [c, { ...c, front: 'What does breathing do to the air?' }] : [c],
                ),
              };
            const again = m[2].includes('once more');
            const front = again
              ? 'In the Stanford experiment, by what average did blood pressure rise?'
              : 'What did all people in the experiment do, once more?';
            return {
              id: m[1],
              cards:
                o.rewrites && m[2].includes('all people')
                  ? [
                      {
                        kind: 'finding',
                        front,
                        back: again ? '13 points.' : 'Plug the nose.',
                        cites: [m[3]],
                        quote_from: m[3],
                        explanation: '',
                        example: '',
                        context: '',
                      },
                    ]
                  : [],
            };
          },
        ),
      };
    if (name === 'pairs') {
      const list = (s: string) => [...s.matchAll(/^(\S+) \[ch \d+\] (.*)$/gm)];
      const [a, b] = u.split('LIST B:').map(list);
      return {
        pairs: a.flatMap((x) => {
          const y = b.find((z) => z[2] === x[2]);
          return y ? [{ a: x[1], b: y[1] }] : [];
        }),
      };
    }
    if (name === 'verdicts') {
      const whole = u.includes('\nCLAIMS:\n');
      const claims = [...u.matchAll(/^CLAIM (\S+): (.*)$/gm)];
      return {
        // Luna answered "11:30" for "claude-opus-5-5:11:30"; a model can also leave claims out.
        verdicts: claims.slice(o.leavesOut && claims.length > 1 ? 1 : 0).map((m, i) => ({
          id:
            o.wrongId && i > 1 && i === claims.length - 1
              ? claims[0][1]
              : o.shortIds
                ? m[1].slice(m[1].indexOf(':') + 1)
                : m[1],
          differs: '',
          verdict:
            (o.wrongId && i > 1 && i === claims.length - 1) ||
            m[2].includes('through the mouth') ||
            (o.badWording && sol && m[2] === FACTS.nose.text)
              ? 'not_supported'
              : m[2].includes('plugged his nose') && !whole
                ? 'partly'
                : 'supported',
        })),
      };
    }
    if (name === 'standing')
      return {
        verdicts: [...u.matchAll(/^STATEMENT (\S+): (.*)$/gm)].map((m) => {
          const held = o.standing && m[2] === FACTS.nose.text;
          const all = o.standing && m[2].includes('plugged his nose');
          return {
            id: m[1],
            voice: held ? 'held' : 'book',
            later: held ? 'Olsson called it “miserable.”' : '',
            link: 'none',
            // The form decides: a clause that names nobody where two fit is off, with off left empty.
            whose: all
              ? [
                  {
                    thing: 'plugged his nose',
                    says: 'every volunteer',
                    words: 'plugged his nose',
                    named: '',
                    others: ['Olsson', 'the volunteers'],
                    open: true,
                  },
                ]
              : [],
            off: held ? 'It gives as true what was only held.' : '',
          };
        }),
      };
    if (name === 'cover')
      return {
        facts: [...u.matchAll(/^STATEMENT (\S+): (.*)$/gm)].map((m) => ({
          id: m[1],
          parts: [],
          missing:
            o.cover && m[2].includes('5.5 seconds out')
              ? ['The perfect breath is 5.5 seconds out.']
              : [],
        })),
      };
    if (name === 'more_cards')
      return {
        cards: [...u.matchAll(/^(\S+) \[ch \d+\] \[\w+\]/gm)].map((m) => ({
          id: m[1],
          cards: ['inhale', 'exhale'].map((which) => ({
            kind: 'finding',
            front: `According to James Nestor, how long is the ${which} of the perfect breath?`,
            back: '5.5 seconds.',
            cites: ['made:up:9'],
            quote_from: '',
            explanation: '',
            example: '',
            context: '',
          })),
        })),
      };
    if (name === 'reworded_facts' && o.standing) {
      const list = [...u.matchAll(/^STATEMENT (\S+): (.*)\nOFF: (.*)$/gm)];
      return {
        facts: list.map((m) => ({
          id: m[1],
          statements: m[3].includes('only held')
            ? [
                {
                  quote: FACTS.nose.quote,
                  text: 'It was held that breathing through the nose filters and warms the air.',
                },
              ]
            : [{ quote: FACTS.plugged.quote, text: 'Everyone plugged his nose for ten days.' }],
        })),
      };
    }
    if (name === 'reworded_facts') {
      const list = [...u.matchAll(/^STATEMENT (\S+): (.*)\nOFF: (.*)$/gm)];
      return {
        facts: list.map((m) => ({
          id: m[1],
          statements:
            !o.rewords || !m[2].includes('through the mouth')
              ? []
              : m[2].includes('worded again')
                ? [
                    {
                      quote: FACTS.softly.quote,
                      text: 'Practicing the perfect breath, step 3: breathe in softly through the nose.',
                    },
                  ]
                : [
                    {
                      quote: FACTS.softly.quote,
                      text: 'Practicing the perfect breath, worded again: softly through the mouth.',
                    },
                    { quote: 'breathe softly for at least an hour a day', text: 'An hour a day.' },
                  ],
        })),
      };
    }
    if (name === 'cards') {
      const ids = [...u.matchAll(/^(\S+) \[ch \d+\] \[\w+\].*\nFACT: (.*)$/gm)];
      const id = (part: string) => ids.find((m) => m[2].includes(part))?.[1] ?? 'none';
      const card = (front: string, back: string, cites: string[], extra: object = {}) => ({
        kind: 'finding',
        front,
        back,
        cites,
        quote_from: cites[0],
        explanation: '',
        example: '',
        context: '',
        ...extra,
      });
      const cards = [];
      if (id('filters') !== 'none') {
        const nose = card(
          'According to James Nestor, what does breathing through the nose do to the air?',
          'It filters and warms it.',
          [id('filters')],
        );
        cards.push(
          nose,
          card(
            'In the Stanford experiment, by how much did the author’s blood pressure rise after he plugged his nose?',
            'By an average of 13 points.',
            [id('13 points'), id('plugged')].filter((x) => x !== 'none'),
            { kind: 'study', context: 'The author plugged his nose for ten days.' },
          ),
          card(
            'In the Stanford experiment, by how much did blood pressure rise?',
            'By 15 points.',
            [id('13 points')],
          ),
          card('What did Huberman say about the Stanford experiment?', 'Nothing.', [
            id('13 points'),
          ]),
          card('A card that rests on nothing?', 'Yes.', ['made:up:1']),
          nose,
          card('What did he call it?', 'Miserable.', [id('13 points')]),
          card('What did all people in the experiment do?', 'Plug the nose.', [id('13 points')]),
          card('According to Olsson, what happened to blood pressure?', 'It rose.', [
            id('13 points'),
          ]),
        );
      }
      if (id('5.5') !== 'none')
        cards.push(
          card(
            'According to James Nestor, how long is the inhale of the perfect breath?',
            '5.5 seconds.',
            [id('5.5')],
          ),
        );
      if (id('step 2') !== 'none')
        cards.push(
          card(
            'Practicing the perfect breath:\n1. Sit up straight\n2. […]',
            'Relax the shoulders.',
            [id('step 2'), id('step 1')],
            { kind: 'step' },
          ),
        );
      return { cards, no_card: [] };
    }
    if (name === 'answers')
      return {
        answers: [...u.matchAll(/^QUESTION (\S+): (.*)$/gm)].map((m) => ({
          id: m[1],
          status: m[2].includes('What did he call')
            ? 'unclear_question'
            : m[2].startsWith('Practicing')
              ? 'not_in_passage'
              : 'answered',
          answer: m[2].startsWith('Practicing') ? '' : 'an answer',
        })),
      };
    if (name === 'card_verdicts') {
      const whole = u.includes('\nCARDS:\n');
      return {
        verdicts: [...u.matchAll(/^CARD (\S+)\nQUESTION: (.*)$/gm)].map((m) => ({
          id: m[1],
          shows: m[2].includes('by how much') ? 'an average of 13 points' : '',
          wrong: m[2].includes('all people') ? '"all people": the author' : '',
          limits: m[2].includes('all people') ? 'changed' : 'kept',
          said_of: 'of the author',
          scope: m[2].includes('Why does plugging') ? 'changed' : 'kept',
          speaker: m[2].includes('According to Olsson') ? 'changed' : 'kept',
          answer: m[2].includes('inhale of the perfect breath') && !whole ? 'differs' : 'same',
          extras: 'ok',
          question: m[2].includes('What did he call') ? 'unclear' : 'ok',
        })),
      };
    }
    if (name === 'apply_facts')
      return {
        chapters: [{ chapter: 1, none: '', items: [FACTS.sit, FACTS.softly, FACTS.invented] }],
      };
    if (name === 'idea_cards') {
      const ids = [...u.matchAll(/^(\S+) \[ch \d+\] \[\w+\].*\nFACT: (.*)$/gm)];
      const id = (part: string) => ids.find((m) => m[2].includes(part))?.[1] ?? 'none';
      const extra = {
        kind: 'finding',
        explanation: '',
        example: '',
        context: '',
        references: [] as { name: string; about: string }[],
        reverse: '',
      };
      return {
        cards: [
          {
            ...extra,
            front: u.includes('BOOK: Mending')
              ? 'What does the book say breathing through the nose does to the air?'
              : 'What does breathing through the nose do to the air?',
            back: 'It filters and warms it.',
            cites: [id('filters')],
            quote_from: id('filters'),
            references: [
              { name: 'Olsson', about: 'the other man in the experiment' },
              { name: 'Stanford', about: '' },
            ],
            // The words the stand-in's terms stand on.
            context:
              'It passes the sinus and the turbinate of the nasal cavity: no miasma reaches the lungs.',
            reverse: 'nasal breathing',
          },
          ...(u.includes('BOOK: Twins')
            ? ['Why breathe through the nose?', 'Which air is filtered and warmed?'].map(
                (front) => ({
                  ...extra,
                  front,
                  back: 'It filters and warms the air.',
                  cites: [id('filters')],
                  quote_from: id('filters'),
                }),
              )
            : []),
          {
            ...extra,
            front: 'Why does plugging the nose raise blood pressure?',
            back: 'narrowed: because the experiment lasted.',
            cites: [id('13 points')],
            quote_from: id('13 points'),
          },
        ],
        no_card: [],
      };
    }
    if (name === 'point_cards') return { cards: [], no_card: [] };
    if (name === 'open_questions') {
      const id = /^CARD (\S+): /m.exec(u)![1];
      const q = (question: string, answered_by: string) => ({
        subject: 'nose breathing',
        asks: 'reach',
        question,
        answered_by,
      });
      return {
        questions: [
          q('What does the nose do?', id),
          q('How is the perfect breath practiced?', ''),
          q('How is the perfect breath practiced?', 'made up'),
        ],
      };
    }
    if (name === 'answer_cards') {
      const step = /^(apply\S+) \[ch/m.exec(u)?.[1];
      const card = (front: string, back: string) => ({
        kind: 'action',
        front,
        back,
        cites: [step ?? 'none'],
        quote_from: step ?? 'none',
        explanation: '',
        example: '',
        context: '',
        references: [],
        reverse: '',
      });
      return {
        cards: [
          card('How is the perfect breath practiced?', 'Sit up straight in a quiet room.'),
          card('How long is the perfect breath practiced?', 'For 40 minutes.'),
        ],
        no_card: [],
      };
    }
    if (name === 'note_asks')
      return {
        cards: [...u.matchAll(/^CARD (\S+).*\n[^]*?^THE READER: (.*)$/gm)].map((m) => ({
          id: m[1],
          asks: [
            ...(m[2].includes('needs an action')
              ? [{ kind: 'action', term: '', what: 'say what to do' }]
              : []),
            ...(m[2].includes('context')
              ? [{ kind: 'wording', term: '', what: 'mend the context' }]
              : []),
            ...[...m[2].matchAll(/(\w+) needs a card/g)].map((x) => ({
              kind: 'term',
              term: x[1],
              what: `explain ${x[1]}`,
            })),
            ...(m[2].includes('why')
              ? [{ kind: 'question', term: '', what: 'Why is it useful?' }]
              : []),
            ...(m[2].includes('picture')
              ? [{ kind: 'card-type', term: '', what: 'add a picture' }]
              : []),
          ],
        })),
      };
    if (name === 'note_answers')
      return {
        answers: [...u.matchAll(/^CARD (\S+)\nQUESTION: What is an? (\w+)\?/gm)].map((m) => ({
          id: m[1],
          context: m[2] === 'ghost' ? 'It haunts.' : 'It warms the air.',
          // Not in the texts given: nobody's answer.
          quote: m[2] === 'ghost' ? 'It haunts the house.' : 'It warms the air.',
          front: `Why is a ${m[2]} useful?`,
          back: m[2] === 'lung' ? 'UNSURE' : 'It warms the air.',
        })),
      };
    if (name === 'note_answer_verdicts')
      return {
        verdicts: [...u.matchAll(/^CARD (\S+)\n[^]*?^OWN CARD: (.*)$/gm)].map((m) => ({
          id: m[1],
          wrong: m[2].includes('UNSURE') ? 'the texts do not say so' : '',
        })),
      };
    if (name === 'card_actions') {
      const ids = [...u.matchAll(/^CARD (\S+): /gm)].map((m) => m[1]);
      const step = /^(apply\S+) \[ch/m.exec(u)?.[1] ?? 'none';
      // The terms' own cards get no line here.
      if (u.includes('LINES ONLY FOR:')) return { actions: [] };
      // The refused line for the second card is put right, as a caution.
      if (u.includes('REFUSED:'))
        return {
          actions: [
            {
              id: ids[1],
              action: 'Only sit up straight, in a quiet room.',
              warns: true,
              cites: [step],
            },
          ],
        };
      return {
        actions: [
          { id: ids[0], action: 'Breathe like this for 40 minutes.', cites: [step] },
          { id: ids[0], action: 'Sit up straight in a quiet room.', cites: [step] },
          { id: ids[1], action: 'Tape the mouth in a quiet room.', cites: [step] },
          { id: 'made up', action: 'Sit.', cites: [step] },
        ],
      };
    }
    if (name === 'action_verdicts')
      return {
        verdicts: [...u.matchAll(/^CARD (\S+)\n[\s\S]*?^(?:ACTION|CAUTION): (.*)$/gm)].map((m) => ({
          id: m[1],
          wrong: m[2].includes('Tape') ? 'the book has no tape here' : '',
          clash: '',
          serves: true,
          doable: true,
        })),
      };
    if (name === 'card_terms') {
      const ids = [...u.matchAll(/^CARD (\S+)$/gm)].map((m) => m[1]);
      if (u.includes('Definitions'))
        return {
          terms: [
            {
              term: 'nasal breathing',
              also: [],
              could_say: 20,
              asked: false,
              titles: ['Nasal breathing'],
              cards: [ids[0]],
              taught: ids[0],
            },
          ],
        };
      if (u.includes('BOOK: Alike'))
        return {
          terms: ['box breathing', 'overheating', 'heat stroke', 'sunburn', 'fever'].map(
            (t, i) => ({
              term: t,
              also: [],
              could_say: 20,
              asked: false,
              titles: [t],
              cards: ids,
              // The terms step may name a word's own old card as the one that teaches it.
              taught: i
                ? t === 'fever'
                  ? (/^CARD (\S+)\nQUESTION: What is a fever\?/m.exec(u)?.[1] ?? '')
                  : ''
                : ids[0],
            }),
          ),
        };
      const term = (t: string, titles: string[], could_say = 20, asked = false) => ({
        term: t,
        also: [],
        could_say,
        asked,
        titles,
        cards: [ids[0], 'made up'],
        taught: '',
      });
      return {
        terms: [
          term('nasal cavity', ['Nasal cavity']),
          term('Nasal cavity', ['Nose']),
          term('miasma', ['Miasma']),
          term('turbinate', ['Turbinate']),
          // Known to most, but asked for by the reader.
          term('sinus', ['Sinus'], 80, true),
          term('lungs', ['Lung'], 95),
        ],
      };
    }
    if (name === 'term_meanings') {
      const list = [...u.matchAll(/^TERM (\S+): (.*)$/gm)];
      return {
        terms: list.map((m) => ({
          id: m[1],
          page:
            {
              'nasal cavity': 'Nasal cavity',
              'nasal breathing': 'Nasal breathing',
              turbinate: 'Turbinate',
              sinus: u.includes('"Paranasal') ? 'Paranasal sinuses' : 'Sinus',
              overheating: 'overheating',
              'heat stroke': 'heat stroke',
              sunburn: 'sunburn',
              fever: 'fever',
            }[m[2]] ?? '',
          quote:
            m[2] === 'turbinate'
              ? 'a sentence the article does not have'
              : 'is an air-filled space',
          meaning: u.includes('the reader removed this term’s card'.replace('’', "'"))
            ? `A ${m[2]}, said as the reader asked.`
            : m[2] === 'fever' && u.includes('ARTICLE "Body temperature"')
              ? 'What a fever is, and what is normal.'
              : `What a ${m[2]} is, in plain words.`,
          look_up: m[2] === 'fever' ? ['Body temperature'] : [],
          question: `What is a ${m[2]}?`,
        })),
      };
    }
    if (name === 'term_verdicts' && u.includes('MEANING: It filters and warms it.'))
      return {
        verdicts: [
          {
            id: 't0',
            wrong: 'that is what it does',
            sense: 'same',
            tells: 'x',
            like: '',
            verdict: 'wrong',
          },
        ],
      };
    if (name === 'term_verdicts')
      return {
        verdicts: [...u.matchAll(/^TERM (\S+): (.*)$/gm)].map((m) => ({
          id: m[1],
          wrong: m[2] === 'sinus' && !u.includes('"Paranasal') ? 'that is another thing' : '',
          sense: 'same',
          tells: m[2] === 'sunburn' ? '' : 'what it is',
          // Nobody could tell these two apart, whatever the wording.
          like:
            { overheating: 'heat stroke', 'heat stroke': 'overheating' }[m[2]]?.replace(
              /.*/s,
              (x) => new RegExp(`^(?:TERM )?(\\S+?):? ${x}\\b`, 'm').exec(u)?.[1] ?? '',
            ) ?? '',
          verdict: m[2] === 'sinus' && !u.includes('"Paranasal') ? 'wrong' : 'right',
        })),
      };
    if (name === 'evidence_topics') {
      const id = /^CARD (\S+)$/m.exec(u)![1];
      const topic = (t: string, words: string) => ({
        topic: t,
        cards: [id, 'made up'],
        guidance: [words],
        reviews: [words],
      });
      return { topics: [topic('how to snore less', 'snoring'), topic('nothing on it', 'mewing')] };
    }
    if (name === 'evidence_lines' && u.includes('REFUSED:'))
      return {
        lines: [
          {
            card: /^CARD (\S+)$/m.exec(u)![1],
            source: 's0',
            quote: 'may lower snoring in some adults',
            text: 'It may lower snoring in some adults.',
            stance: 'adds',
          },
        ],
      };
    if (name === 'evidence_lines') {
      const line = (text: string, quote = 'Do not sleep flat on your back') => ({
        card: /^CARD (\S+)$/m.exec(u)![1],
        source: 's0',
        quote,
        text,
        stance: 'adds',
      });
      return {
        lines: [
          line('Sleep on your side.'),
          line('Sleep on your side, said again.'),
          line('It helps 80 percent of people.'),
          line('Tape the mouth shut.', 'Taping the mouth is best'),
          line('It cures snoring.', 'may lower snoring in some adults'),
          line('It says nothing new.', 'may lower snoring in some adults'),
          { ...line('A line for no card.'), card: 'made up' },
        ],
      };
    }
    if (name === 'evidence_verdicts')
      return {
        verdicts: [...u.matchAll(/^LINE (\S+): (.*)$/gm)].map((m) => ({
          id: m[1],
          wrong: '',
          strength: m[2].includes('cures') ? 'changed' : 'same',
          people: 'same',
          stance: 'right',
          asks: '',
          tells: '',
          fits: true,
          expert: false,
          use: m[2].includes('nothing new') ? '' : 'something to do',
        })),
      };
    if (name === 'repeat_cards')
      return {
        pairs: [...u.matchAll(/^PAIR (\S+)\nFIRST: (.*)$/gm)].map((m) => ({
          id: m[1],
          needs: '',
          from_other: '',
          lost: m[2].startsWith('Why') ? 'the purpose' : '',
        })),
      };
    // A model whose answer is cut off for length: no verdicts for more than two cards at once.
    if (
      name === 'card_worth' &&
      u.includes('BOOK: Cut off') &&
      (u.match(/^CARD /gm) ?? []).length > 2
    )
      return { verdicts: [] };
    if (name === 'card_worth')
      return {
        verdicts: [...u.matchAll(/^CARD (\S+)\nQUESTION: (.*)$/gm)].map((m) => ({
          id: m[1],
          about: 'general',
          stranger: '',
          names: m[2].includes('the book say') ? 'the book' : '',
          vague: '',
          missing: '',
          ideas: ['one'],
          learns: 'something',
          gaps: '',
          context: 'none',
          same_as:
            u.includes('BOOK: Twins') && !m[2].startsWith('What does breathing')
              ? /^CARD (\S+)\nQUESTION: What does breathing/m.exec(u)![1]
              : '',
          obvious: false,
          keep: true,
          reason: '',
        })),
      };
    throw new Error(`unexpected ${name}`);
  };
  return (provider) => ({
    provider,
    listModels: async () => CARD_MODELS,
    call: async (input): Promise<CallResult> => {
      log.calls.push({
        model: input.model,
        schema: input.schema?.name ?? '',
        user: input.user,
        shared: input.sharedStartChars,
        // How many whole-book searches were answered before this one was sent.
        answered: log.searched ?? 0,
      });
      if (input.schema?.name === 'apply_facts') {
        await new Promise((r) => setTimeout(r, 30));
        log.searched = (log.searched ?? 0) + 1;
      }
      // Sol's answer for chapters 1 and 2 together is too long: cut off at the length limit.
      if (
        o.cutOff &&
        input.model === MODELS.sol &&
        input.schema?.name === 'chapter_facts' &&
        input.user.includes('=== Chapter 1:') &&
        !input.user.includes('READ THIS:')
      )
        return {
          kind: 'invalid',
          detail: 'length limit reached',
          text: '{"chapters":[',
          usage: { input: 2000, output: 64000, cacheRead: 0, cacheWrite: 0 },
        };
      if (
        o.writeCutOff &&
        input.schema?.name === 'cards' &&
        [...input.user.matchAll(/^FACT: /gm)].length > 3
      )
        return {
          kind: 'invalid',
          detail: 'length limit reached',
          text: '{"cards":[',
          usage: { input: 2000, output: 64000, cacheRead: 0, cacheWrite: 0 },
        };
      const json = answer(input);
      return {
        kind: 'answered',
        text: JSON.stringify(json),
        json,
        usage: { input: 2000, output: 500, cacheRead: 0, cacheWrite: 0 },
      };
    },
    submitBatch: async () => {
      throw new Error('no batches');
    },
    batchStatus: async () => {
      throw new Error('no batches');
    },
    batchResults: async () => [],
    cancelBatch: async () => {},
  });
}

function env(log: Log, o: StandIn = {}) {
  const { core } = makeAiCore({ keys: { read: () => 'key' }, providers: standIn(log, o) });
  core.registerFeature('cards', 'Anki cards');
  core.updateSettings({
    spendLimitUsd: 30,
    modes: Object.fromEntries(CARD_MODELS.map((m) => [m, 'direct'])),
  });
  const db = openCardsDb(path.join(makeTempDir('cards-db'), 'cards.db'));
  const runner = new AiRunner({
    db,
    core,
    source: 'cards',
    featureOf: () => 'cards',
    modelFor: cardModelForTask,
    sleep: async () => {},
  });
  return { db, runner };
}

const INPUT: CardBookInput = {
  key: 'breath',
  title: 'Breath',
  author: 'James Nestor',
  lang: 'en',
  script: SCRIPT,
};
// Two reading requests per reader: chapter 0, then chapters 1 and 2.
// The second look and the rewriting of refused cards have tests of their own.
const OPTIONS = { windowChars: 300, minQuoteForm: 15, readAgain: false, rewriteRounds: 0 };

let pumps: Pump[] = [];
afterEach(() => {
  for (const p of pumps) p.stop();
  pumps = [];
});
function pumpOf(runner: AiRunner) {
  const p = new Pump(runner, 'r1', CARD_SPECS, 5);
  pumps.push(p);
  p.start();
  return p;
}

describe('a run through the shared layer', () => {
  it('ideas first: how-to facts from the whole book, the narrowing check, and terms only from their article', async () => {
    const log: Log = { calls: [] };
    const { runner } = env(log);
    const page = (title: string) => ({
      site: 'Wikipedia',
      title,
      url: `https://en.wikipedia.org/wiki/${title}`,
      text: `The ${title} is an air-filled space.\n\n== More ==\nOther text.`,
    });
    const asked: string[][] = [];
    const looked: string[] = [];
    const termLookup: TermLookup = {
      pages: async (titles) => {
        asked.push(titles);
        return new Map(titles.map((t) => [t, t === 'Miasma' ? null : page(t)]));
      },
      search: async (t) => (t === 'sinus' ? ['Paranasal sinuses'] : []),
      entry: async (t) => {
        looked.push(t);
        return null;
      },
    };
    const evidenceLookup: EvidenceLookup = {
      guidance: async (w) =>
        w === 'snoring'
          ? [
              {
                site: 'MedlinePlus',
                kind: 'official health guidance',
                title: 'Snoring',
                year: '',
                url: 'https://medlineplus.gov/snoring.html',
                text: 'To reduce snoring: Do not sleep flat on your back. This may lower snoring in some adults.',
              },
            ]
          : [],
      reviews: async () => [],
    };
    const run = await runCards(
      { runner, pump: pumpOf(runner), runId: 'r1' },
      INPUT,
      { ...CARD_SETUPS.ideas, factChecker: 'opus' },
      'ideas',
      { ...OPTIONS, rewriteRounds: 2, onlyChapters: [0] },
      () => {},
      termLookup,
      evidenceLookup,
    );
    // A made-up quote and a wrong step never reach the writer; the right step does.
    expect(run.report.apply).toEqual({ given: 3, quoted: 2, kept: 1 });
    // The question no card asks is looked for in the whole book and gets its card; the one a card
    // asks, the same one twice and an answer with a number the book lacks get none.
    expect(run.cards.map((c) => c.front)).toEqual([
      'What does breathing through the nose do to the air?',
      'How is the perfect breath practiced?',
      'What is a nasal cavity?',
      'What is a sinus?',
    ]);
    const search = log.calls.find((c) => c.schema === 'apply_facts')!.user;
    expect(search.split('QUESTIONS:\n')[1]).toBe('- How is the perfect breath practiced?');
    expect(run.report.more).toEqual({
      open: 0,
      points: 0,
      questions: 3,
      unanswered: ['How is the perfect breath practiced?'],
      answers: 1,
      kept: 1,
    });
    // An action with a number its passages lack, and one the check refuses, are not shown.
    // The refused one is put right once, and is then the card's caution, not its action.
    expect(run.report.actions).toEqual({ given: 4, inBook: 2, kept: 2 });
    expect(run.leftOut.filter((l) => l.step === 'action').map((l) => l.why)).toEqual([
      "the action says what its passages don't: 40; it could not be put right",
    ]);
    const [idea, answer, own] = run.cards;
    expect(answer.caution).toBe('Only sit up straight, in a quiet room.');
    expect(answer.action ?? '').toBe('');
    expect(idea).toMatchObject({
      action: 'Sit up straight in a quiet room.',
      references: 'Olsson: the other man in the experiment',
      reverse: 'nasal breathing',
      terms:
        'nasal cavity: What a nasal cavity is, in plain words; sinus: What a sinus is, in plain words',
    });
    expect(idea.outside).toBeUndefined();
    // Evidence: once per sentence of a source, never with a made-up sentence or number, never
    // surer than the source; it stays apart from the book's own Action.
    expect(idea.evidence?.map((x) => [x.text, x.source])).toEqual([
      ['Sleep on your side.', 'MedlinePlus'],
      ['It may lower snoring in some adults.', 'MedlinePlus'],
    ]);
    expect(run.report.evidence).toEqual({
      topics: 2,
      sourced: 1,
      given: 7,
      quoted: 4,
      right: 3,
      cards: 1,
    });
    expect(run.leftOut.filter((l) => l.step === 'evidence').map((l) => l.why)).toEqual([
      'no guidance or review found on it',
      'it names a card that was not given',
      'the evidence line failed the check: it changes nothing for the reader',
    ]);
    // Three were refused for their words, and are worded again with what was off.
    const again = log.calls.filter((c) => c.schema === 'evidence_lines')[1].user;
    expect([...again.matchAll(/^ {2}OFF: (.*)$/gm)].map((m) => m[1])).toEqual([
      'numbers not in the source: 80',
      "the sentence it rests on isn't in the source",
      'the evidence line failed the check: surer or less sure than its source',
    ]);
    // A card the reader kept without a note gains the evidence it never had, and nothing else on
    // it changes; evidence it has stays as it is.
    const mine = [{ text: 'As the reader kept it.' }] as Card['evidence'];
    const rerun = await finishRun(
      { runner, pump: pumpOf(runner), runId: 'r1' },
      INPUT,
      { ...CARD_SETUPS.ideas, factChecker: 'opus' },
      'ideas',
      {
        ...run,
        cards: run.cards.map((c) =>
          c === idea ? { ...c, evidence: undefined } : c === answer ? { ...c, evidence: mine } : c,
        ),
      },
      {
        ...OPTIONS,
        remarks: run.cards.map((c) => ({ front: c.front, back: c.back, kept: true, remark: '' })),
      },
      () => {},
      {
        ...termLookup,
        // Not counted with the first run's lookups.
        pages: async (titles) => new Map(titles.map((t) => [t, t === 'Miasma' ? null : page(t)])),
        entry: async () => null,
      },
      evidenceLookup,
    );
    expect(rerun.cards.find((c) => c.id === idea.id)).toEqual(idea);
    expect(rerun.cards.find((c) => c.id === answer.id)).toEqual({ ...answer, evidence: mine });
    // A kept card with a note: what the note asks for is done, any other new line only waits
    // beside the card until the reader takes it.
    const noted = (note: string, from = run.cards, accepted?: string[]) =>
      finishRun(
        { runner, pump: pumpOf(runner), runId: 'r1' },
        INPUT,
        { ...CARD_SETUPS.ideas, factChecker: 'opus' },
        'ideas',
        { ...run, cards: from.map((c) => (c.id === idea.id ? { ...c, action: '' } : c)) },
        {
          ...OPTIONS,
          remarks: from.map((c) => ({
            front: c.front,
            back: c.back,
            kept: true,
            remark: c.outside ? '' : c.id === idea.id ? note : 'Fine.',
            ...(c.id === idea.id && accepted ? { accepted } : {}),
          })),
        },
        () => {},
        { ...termLookup, pages: async (t) => new Map(t.map((x) => [x, page(x)])) },
        evidenceLookup,
      );
    const line = { field: 'action', text: 'Sit up straight in a quiet room.' };
    const unasked = await noted('Nice card.');
    expect(unasked.cards.find((c) => c.id === idea.id)).toEqual({
      ...idea,
      action: '',
      suggestions: [line],
    });
    expect(unasked.cards.find((c) => c.id === answer.id)).toEqual(answer);
    expect(unasked.report.notes).toEqual([]);
    const wanted = await noted('This needs an action, and a picture.');
    expect(wanted.cards.find((c) => c.id === idea.id)).toEqual(idea);
    expect(wanted.report.notes!.map((n) => [n.kind, n.done])).toEqual([
      ['action', true],
      ['card-type', false],
    ]);
    // Taken: it is the card's line, and the card is frozen like any kept one.
    const took = await noted('', unasked.cards, [line.text]);
    expect(took.cards.find((c) => c.id === idea.id)).toEqual(idea);
    // The term's own card says where its answer comes from; its answer names it, so no reverse.
    expect(own).toMatchObject({
      back: 'What a nasal cavity is, in plain words.',
      reverse: '',
      outside: { source: 'Wikipedia', url: 'https://en.wikipedia.org/wiki/Nasal cavity' },
    });
    // The narrowed card is out, and written again before it is.
    expect(run.leftOut.find((l) => l.text.startsWith('Why does plugging'))?.why).toContain(
      'it says of one case what the book says of another or of more',
    );
    expect(log.calls.some((c) => c.schema === 'rewritten_cards')).toBe(true);
    // No article, a sentence not in the article, a refused meaning: none is shown, each is named.
    // What is left is tried three times more, with what a search finds and the reason it failed.
    expect(asked).toEqual([
      ['Nasal cavity', 'Nose', 'Miasma', 'Turbinate', 'Sinus'],
      ['Miasma', 'Turbinate', 'Sinus', 'Paranasal sinuses'],
      ['Miasma', 'Turbinate'],
      ['Miasma', 'Turbinate'],
    ]);
    expect(log.calls.filter((c) => c.schema === 'term_meanings')[1].user).toContain(
      'OFF: its meaning failed the check: that is another thing',
    );
    // The checker of the new wording is told what was wrong with the first.
    const checks = log.calls.filter((c) => c.schema === 'term_verdicts').map((c) => c.user);
    expect(checks[0]).not.toContain('An earlier wording was refused');
    expect(checks[1]).toContain('free of it: its meaning failed the check: that is another thing');
    expect(run.report.terms).toEqual({
      listed: 4,
      taught: 0,
      explained: 2,
      same: 0,
      cards: 2,
      missing: ['miasma', 'turbinate'],
      common: ['lungs (95)'],
    });
    // The dictionary is asked first, and the term's card carries the book's own sentence.
    expect([...new Set(looked)]).toEqual(['nasal cavity', 'miasma', 'turbinate', 'sinus']);
  });

  it('one pass: a chapter is read and carded in one request; a passage not in the book and a card that says more than the book are left out', async () => {
    const log: Log = { calls: [] };
    const { runner } = env(log);
    const run = await runOnePass(
      { runner, pump: pumpOf(runner), runId: 'r1' },
      { ...INPUT, key: 'one', title: 'One pass' },
      { ...CARD_SETUPS.one, factChecker: 'opus', terms: undefined, evidence: undefined },
      'one',
      { ...OPTIONS, onlyChapters: [0] },
    );
    expect(run.cards.map((c) => [c.front, c.action])).toEqual([
      ['What does breathing through the nose do to the air?', ''],
      [
        'What happened to the blood pressure of a man who plugged his nose for ten days?',
        'Keep the nose free.',
      ],
      // An action the book doesn't give costs the action, not the card.
      ['What did Olsson call it?', ''],
    ]);
    expect(run.cards[1].quote).toContain('plugged his nose for ten days');
    expect(run.cards[1].quote).toContain('13 points');
    expect(run.leftOut.map((l) => [l.step, l.text])).toEqual(
      expect.arrayContaining([
        ['quote', 'this sentence is nowhere in the book … at all'],
        ['action', 'What did Olsson call it?'],
        ['judge', 'What filters the air we breathe?'],
        ['writer', 'what Olsson called it'],
      ]),
    );
    expect(log.calls.filter((c) => c.schema === 'chapter_cards')).toHaveLength(1);
  });

  it('a definition the book gives that the article calls wrong gives way to the standard one', async () => {
    const { runner } = env({ calls: [] });
    const run = await runCards(
      { runner, pump: pumpOf(runner), runId: 'r1' },
      { ...INPUT, key: 'defs', title: 'Definitions' },
      { ...CARD_SETUPS.ideas, factChecker: 'opus', apply: undefined },
      'ideas',
      { ...OPTIONS, onlyChapters: [0] },
      () => {},
      {
        pages: async (titles) =>
          new Map(
            titles.map((t) => [
              t,
              { site: 'Wikipedia', title: t, url: t, text: `The ${t} is an air-filled space.` },
            ]),
          ),
        search: async () => [],
        entry: async () => null,
      },
      { guidance: async () => [], reviews: async () => [] },
    );
    expect(run.cards.map((c) => [c.front, c.back])).toEqual([
      ['What is a nasal breathing?', 'What a nasal breathing is, in plain words.'],
    ]);
    expect(run.leftOut.find((l) => l.step === 'term')).toMatchObject({
      text: 'What does breathing through the nose do to the air?',
      why: expect.stringContaining('that is what it does'),
    });
  });

  it('a question that leans on a source is asked again as the thing itself, and judged again', async () => {
    const { runner } = env({ calls: [] });
    const run = await runCards(
      { runner, pump: pumpOf(runner), runId: 'r1' },
      { ...INPUT, key: 'mend', title: 'Mending' },
      { ...CARD_SETUPS.ideas, factChecker: 'opus', apply: undefined, terms: undefined },
      'ideas',
      { ...OPTIONS, rewriteRounds: 2, onlyChapters: [0] },
      () => {},
      null,
      { guidance: async () => [], reviews: async () => [] },
    );
    expect(run.cards.map((c) => c.front)).toEqual([
      'What does breathing through the nose do to the air?',
    ]);
    expect(run.report.worth).toMatchObject({ judged: 2, faulted: 1, mended: 1, removed: 0 });
  });

  it('a card that comes back in pieces stays as it was', async () => {
    const log: Log = { calls: [] };
    const { runner } = env(log, { splits: true });
    const run = await runCards(
      { runner, pump: pumpOf(runner), runId: 'r1' },
      { ...INPUT, key: 'mend', title: 'Mending' },
      { ...CARD_SETUPS.ideas, factChecker: 'opus', apply: undefined, terms: undefined },
      'ideas',
      { ...OPTIONS, rewriteRounds: 2, onlyChapters: [0] },
      () => {},
      null,
      { guidance: async () => [], reviews: async () => [] },
    );
    expect(log.calls.find((c) => c.schema === 'rewritten_cards')!.user).toContain(
      'MAY BECOME: one card',
    );
    expect(run.cards).toHaveLength(1);
    expect(run.cards[0].front).toContain('the book say');
    expect(run.report.worth).toMatchObject({ faulted: 1, mended: 0, removed: 0 });
  });

  it('a card called a repeat is dropped only when a second look finds nothing lost with it', async () => {
    const { runner } = env({ calls: [] });
    const run = await runCards(
      { runner, pump: pumpOf(runner), runId: 'r1' },
      { ...INPUT, key: 'twins', title: 'Twins' },
      { ...CARD_SETUPS.ideas, factChecker: 'opus', apply: undefined, terms: undefined },
      'ideas',
      { ...OPTIONS, onlyChapters: [0] },
      () => {},
      null,
      { guidance: async () => [], reviews: async () => [] },
    );
    expect(run.cards.map((c) => c.front)).toEqual([
      'What does breathing through the nose do to the air?',
      'Why breathe through the nose?',
    ]);
    expect(run.report.worth).toMatchObject({ repeats: 1, notRepeats: 1 });
  });

  it('the last steps run again on finished cards, and change no question or answer', async () => {
    const { runner } = env({ calls: [] });
    const deps = { runner, pump: pumpOf(runner), runId: 'r1' };
    const none = { guidance: async () => [], reviews: async () => [] };
    const conf = { ...CARD_SETUPS.ideas, factChecker: 'opus' as const };
    const first = await runCards(
      deps,
      INPUT,
      { ...conf, terms: undefined },
      'ideas',
      { ...OPTIONS, onlyChapters: [0] },
      () => {},
      null,
      none,
    );
    const article = async (titles: string[]) =>
      new Map(
        titles.map((t) => [
          t,
          { site: 'Wikipedia', title: t, url: t, text: `The ${t} is an air-filled space.` },
        ]),
      );
    const again = await finishRun(
      deps,
      INPUT,
      conf,
      'ideas',
      first,
      OPTIONS,
      () => {},
      { pages: article, search: async () => [], entry: async () => null },
      none,
    );
    const texts = (cards: Card[]) => cards.map((c) => [c.id, c.front, c.back]);
    expect(texts(again.cards.filter((c) => !c.outside))).toEqual(texts(first.cards));
    expect(first.cards.some((c) => c.terms)).toBe(false);
    expect(again.cards[0].terms).toContain('nasal cavity');
    expect(again.cards.some((c) => c.outside)).toBe(true);

    // A term's card the reader kept comes out word for word, and gives its meaning to the other
    // cards; one they removed is worded again.
    const own = again.cards.find((c) => c.outside)!;
    const mine: Card = {
      ...own,
      back: 'My words.',
      outside: { ...own.outside!, meaning: 'My words.' },
    };
    const marked = (kept: boolean) =>
      finishRun(
        deps,
        INPUT,
        conf,
        'ideas',
        { ...again, cards: [...again.cards.filter((c) => c !== own), mine] },
        { ...OPTIONS, remarks: [{ front: mine.front, back: mine.back, kept, remark: '' }] },
        () => {},
        { pages: article, search: async () => [], entry: async () => null },
        none,
      );
    const kept = await marked(true);
    expect(kept.cards.filter((c) => c.front === mine.front)).toEqual([mine]);
    expect(kept.cards[0].terms).toContain(`${mine.outside!.term}: My words`);
    const removed = await marked(false);
    expect(removed.cards.filter((c) => c.front === mine.front).map((c) => c.back)).toEqual([
      own.back,
    ]);
    expect(removed.cards[0].terms).not.toContain('My words');
  });

  it('terms: a card’s own answer explains it elsewhere, one card for two alike, none that says itself', async () => {
    const { runner } = env({ calls: [] });
    const card = (id: string, front: string, back: string) =>
      ({
        id,
        front,
        back,
        context: '',
        cites: [],
        quote: '',
        chapter: 0,
        position: 0,
      }) as unknown as Card;
    const cards = [
      card('a', 'What is box breathing?', 'Breathing in four equal parts.'),
      card('b', 'When never?', 'In box breathing: overheating, heat stroke, sunburn, fever.'),
    ];
    const run = await finishRun(
      { runner, pump: pumpOf(runner), runId: 'r1' },
      { ...INPUT, key: 'alike', title: 'Alike' },
      { ...CARD_SETUPS.ideas, evidence: undefined },
      'ideas',
      { cards, facts: [], leftOut: [], rewordings: [], rewrites: [], report: {} as never },
      OPTIONS,
      () => {},
      {
        pages: async (titles) =>
          new Map(
            titles.map((t) => [
              t,
              { site: 'Wikipedia', title: t, url: t, text: `The ${t} is an air-filled space.` },
            ]),
          ),
        search: async () => [],
        entry: async () => null,
      },
      null,
    );
    expect(run.cards[1].terms).toBe(
      'fever: What a fever is, and what is normal; overheating: What a overheating is, in plain words; heat stroke: What a heat stroke is, in plain words; box breathing: Breathing in four equal parts',
    );
    expect(run.cards[0].terms).toBe('');
    // The article the definer missed is fetched, and the meaning is worded again with it.
    expect(run.cards.slice(2).map((c) => c.front)).toEqual([
      'What is a fever?',
      'What is a overheating?',
    ]);
    expect(run.report.terms).toMatchObject({ taught: 1, same: 1, cards: 2, missing: ['sunburn'] });
    expect(run.leftOut.find((l) => l.text === 'sunburn')?.why).toContain(
      'only says the word again',
    );
    // With the reader's marks: a removed card is gone, a kept one comes out as it was, and a kept
    // one with a note gets its lines again.
    const still = { ...cards[1], id: 'c', front: 'When not?', terms: 'as the reader kept it' };
    const mark = (c: Card, kept: boolean, remark: string) => ({
      front: c.front,
      back: c.back,
      kept,
      remark,
    });
    const marked = await finishRun(
      { runner, pump: pumpOf(runner), runId: 'r1' },
      { ...INPUT, key: 'alike', title: 'Alike' },
      { ...CARD_SETUPS.ideas, evidence: undefined },
      'ideas',
      {
        cards: [...cards, still],
        facts: [],
        leftOut: [],
        rewordings: [],
        rewrites: [],
        report: {} as never,
      },
      {
        ...OPTIONS,
        remarks: [
          mark(cards[0], false, ''),
          mark(cards[1], true, 'fever needs a card; the context is off'),
          mark(still, true, ''),
        ],
      },
      () => {},
      {
        pages: async (titles) =>
          new Map(
            titles.map((t) => [
              t,
              { site: 'Wikipedia', title: t, url: t, text: `The ${t} is an air-filled space.` },
            ]),
          ),
        search: async () => [],
        entry: async () => null,
      },
      null,
    );
    const out = new Map(marked.cards.map((c) => [c.id, c]));
    expect(out.has('a')).toBe(false);
    // Only the word the note asks for is on the card; the others wait as suggestions.
    expect(out.get('b')!.terms).toBe('fever: What a fever is, and what is normal');
    expect(out.get('b')!.suggestions!.map((x) => [x.field, x.term!.term])).toEqual([
      ['terms', 'overheating'],
      ['terms', 'heat stroke'],
    ]);
    expect(marked.report.notes!.map((n) => [n.kind, n.term, n.done])).toEqual([
      ['wording', '', false],
      ['term', 'fever', true],
    ]);
    expect(out.get('c')!.terms).toBe('as the reader kept it');
    // A card kept without a note stays without new words, so those words get no card either.
    const frozen = await finishRun(
      { runner, pump: pumpOf(runner), runId: 'r1' },
      { ...INPUT, key: 'alike', title: 'Alike' },
      { ...CARD_SETUPS.ideas, evidence: undefined },
      'ideas',
      { cards: [still], facts: [], leftOut: [], rewordings: [], rewrites: [], report: {} as never },
      { ...OPTIONS, remarks: [mark(still, true, '')] },
      () => {},
      {
        pages: async (titles) =>
          new Map(
            titles.map((x) => [
              x,
              { site: 'Wikipedia', title: x, url: x, text: `The ${x} is an air-filled space.` },
            ]),
          ),
        search: async () => [],
        entry: async () => null,
      },
      null,
    );
    expect(frozen.cards.map((c) => [c.front, c.terms])).toEqual([
      ['When not?', 'as the reader kept it'],
    ]);
    expect(
      frozen.leftOut.filter((l) => l.why.startsWith('no card explains')).length,
    ).toBeGreaterThan(0);
    // A word's card removed with a note that says what is wrong is worded again with that note;
    // one removed without such a note gets no card again.
    const words = run.cards.slice(2);
    const again = await finishRun(
      { runner, pump: pumpOf(runner), runId: 'r1' },
      { ...INPUT, key: 'alike', title: 'Alike' },
      { ...CARD_SETUPS.ideas, evidence: undefined },
      'ideas',
      {
        cards: run.cards,
        facts: [],
        leftOut: [],
        rewordings: [],
        rewrites: [],
        report: {} as never,
      },
      {
        ...OPTIONS,
        remarks: [
          mark(words[0], false, 'the context is off; sunburn needs a card'),
          mark(words[1], false, 'a common word'),
        ],
      },
      () => {},
      {
        pages: async (titles) =>
          new Map(
            titles.map((t) => [
              t,
              { site: 'Wikipedia', title: t, url: t, text: `The ${t} is an air-filled space.` },
            ]),
          ),
        search: async () => [],
        entry: async () => null,
      },
      null,
    );
    expect(again.cards.filter((c) => c.outside).map((c) => [c.front, c.back])).toEqual([
      ['What is a fever?', 'A fever, said as the reader asked.'],
    ]);
    expect(again.report.notes!.map((n) => [n.kind, n.term, n.done])).toEqual([
      ['removed', 'fever', true],
    ]);
    // The removed cards stay with the run. Once the reader kept the new card, a later run reads
    // the old note and leaves the word alone.
    expect(again.removed!.map((c) => c.id)).toEqual(words.slice(0, 2).map((c) => c.id));
    const fresh = again.cards.find((c) => c.outside)!;
    const later = await finishRun(
      { runner, pump: pumpOf(runner), runId: 'r1' },
      { ...INPUT, key: 'alike', title: 'Alike' },
      { ...CARD_SETUPS.ideas, evidence: undefined },
      'ideas',
      { ...again, report: {} as never },
      {
        ...OPTIONS,
        remarks: [
          mark(words[0], false, 'the context is off; sunburn needs a card'),
          mark(words[1], false, 'a common word'),
          mark(fresh, true, ''),
        ],
      },
      () => {},
      null,
      null,
    );
    expect(later.cards.filter((c) => c.outside).map((c) => [c.front, c.back])).toEqual([
      [fresh.front, fresh.back],
    ]);
    expect(later.report.notes).toEqual([]);
    expect(later.removed!.map((c) => c.id)).toEqual(words.slice(0, 2).map((c) => c.id));
  });

  it('a note that asks for what the card’s own facts don’t hold: looked for in the whole book, then mended', async () => {
    const log = { calls: [] as { schema: string; user: string }[] };
    const { runner } = env(log);
    const card = {
      id: 'd',
      kind: 'finding',
      front: 'What does the book say of the air?',
      back: 'It is filtered.',
      explanation: '',
      example: '',
      context: '',
      cites: [],
      mentions: [],
      quote: '',
      chapter: 0,
      chapterTitle: '',
      position: 0,
      importance: 1,
      topic: '',
    } as unknown as Card;
    const run = await finishRun(
      { runner, pump: pumpOf(runner), runId: 'r1' },
      { ...INPUT, key: 'elsewhere', title: 'Elsewhere' },
      { ...CARD_SETUPS.ideas, evidence: undefined },
      'ideas',
      { cards: [card], facts: [], leftOut: [], rewordings: [], rewrites: [], report: {} as never },
      {
        ...OPTIONS,
        remarks: [{ front: card.front, back: card.back, kept: true, remark: 'the context is off' }],
      },
      () => {},
      null,
      null,
    );
    // The first mend had no fact to write from; the search of the whole book was asked the note.
    const search = log.calls.find((c) => c.schema === 'apply_facts')!.user;
    expect(search).toContain('mend the context');
    expect(search).toContain(card.front);
    const [mended] = run.cards;
    expect(mended.front).toBe('What does breathing through the nose do to the air?');
    // The card rests on the fact found for the note, and the run keeps that fact.
    expect(mended.cites.every((id) => id.startsWith('note0:'))).toBe(true);
    expect(run.facts.map((f) => f.id)).toEqual(mended.cites);
    expect(run.report.notes!.map((n) => [n.kind, n.done, n.why])).toEqual([['wording', true, '']]);
  });

  it('a question on a word card: answered as context, a card of its own only at the reader’s yes', async () => {
    const { runner } = env({ calls: [] });
    const word = (term: string): Card =>
      ({
        id: term,
        kind: 'concept',
        front: `What is a ${term}?`,
        back: 'An air-filled space.',
        explanation: '',
        example: '',
        context: '',
        cites: [],
        mentions: [],
        quote: '',
        chapter: 0,
        chapterTitle: '',
        position: 0,
        importance: 1,
        topic: '',
        outside: {
          term,
          meaning: 'An air-filled space.',
          question: `What is a ${term}?`,
          quote: '',
          source: 'Wikipedia',
          sourceTitle: term,
          url: term,
        },
      }) as Card;
    const cards = [word('sinus'), word('ghost'), word('lung'), word('still')];
    const go = (from: Card[], remarks: (typeof OPTIONS)['remarks']) =>
      finishRun(
        { runner, pump: pumpOf(runner), runId: 'r1' },
        { ...INPUT, key: 'asked', title: 'Asked' },
        { ...CARD_SETUPS.ideas, evidence: undefined },
        'ideas',
        { cards: from, facts: [], leftOut: [], rewordings: [], rewrites: [], report: {} as never },
        { ...OPTIONS, remarks },
        () => {},
        {
          pages: async (titles) =>
            new Map(
              titles.map((t) => [
                t,
                {
                  site: 'Wikipedia',
                  title: t,
                  url: t,
                  text: `A ${t} is a space. It warms the air.`,
                },
              ]),
            ),
          search: async () => [],
          entry: async () => null,
        },
        null,
      );
    const marks = cards.map((c) => ({
      front: c.front,
      back: c.back,
      kept: true,
      remark: c.id === 'still' ? '' : 'why is it useful?',
    }));
    const first = await go(cards, marks);
    const by = new Map(first.cards.map((c) => [c.id, c]));
    // The answer never changes; the context holds the answer to the question.
    expect([by.get('sinus')!.back, by.get('sinus')!.context]).toEqual([
      'An air-filled space.',
      'It warms the air.',
    ]);
    expect(by.get('sinus')!.suggestions!.map((x) => [x.field, x.text])).toEqual([
      ['card', 'Why is a sinus useful? / It warms the air.'],
    ]);
    // A quote the texts don't hold, and an answer the check refuses: the card stays as it was.
    for (const id of ['ghost', 'lung', 'still'])
      expect([by.get(id)!.context, by.get(id)!.suggestions]).toEqual(['', undefined]);
    expect(first.cards).toHaveLength(4);
    expect(first.report.notes!.map((n) => [n.front, n.kind, n.done])).toEqual([
      ['What is a sinus?', 'question', true],
      ['What is a ghost?', 'question', false],
      ['What is a lung?', 'question', false],
    ]);
    // The reader's yes makes the card, right behind the one the question stood on; a no makes none.
    const yes = await go(
      first.cards,
      first.cards.map((c) => ({
        front: c.front,
        back: c.back,
        kept: true,
        remark: '',
        accepted: c.id === 'sinus' ? ['Why is a sinus useful? / It warms the air.'] : [],
      })),
    );
    expect(yes.cards.map((c) => [c.front, c.back, c.from])).toEqual([
      ['What is a sinus?', 'An air-filled space.', undefined],
      ['Why is a sinus useful?', 'It warms the air.', 'What is a sinus?'],
      ['What is a ghost?', 'An air-filled space.', undefined],
      ['What is a lung?', 'An air-filled space.', undefined],
      ['What is a still?', 'An air-filled space.', undefined],
    ]);
    expect(yes.cards[0].suggestions).toBeUndefined();
    // It passes a later run as it is.
    const again = await go(yes.cards, []);
    expect(again.cards.filter((c) => c.from).map((c) => c.front)).toEqual([
      'Why is a sinus useful?',
    ]);
    const no = await go(
      first.cards,
      first.cards.map((c) => ({
        front: c.front,
        back: c.back,
        kept: true,
        remark: '',
        dismissed: ['Why is a sinus useful? / It warms the air.'],
      })),
    );
    expect(no.cards.map((c) => c.front)).toHaveLength(4);
    expect(no.cards[0].suggestions).toBeUndefined();
  });

  it('the worth check: what stays, what is mended, what goes', () => {
    const card = (id: string, context = '') => ({ id, front: id, back: id, context }) as Card;
    const fine: WorthVerdict = {
      id: '',
      about: 'general',
      stranger: '',
      names: '',
      vague: '',
      missing: '',
      ideas: ['one'],
      learns: 'something',
      gaps: '',
      context: 'none',
      same_as: '',
      obvious: false,
      keep: true,
      reason: '',
    };
    const said: Record<string, Partial<WorthVerdict>> = {
      beside: { context: 'beside' },
      // Each names the other: one of the two stays.
      twinA: { same_as: 'twinB' },
      twinB: { same_as: 'twinA' },
      two: { ideas: ['one', 'two'] },
      // Worth keeping, but better when the book says it: it is never lost to that.
      vague: { vague: 'properly' },
      time: { missing: 'over what time' },
      gap: { keep: false, gaps: 'how much?' },
      dull: { keep: false, learns: '', reason: 'nothing to learn' },
      known: { same_as: 'standing' },
    };
    const cards = [
      card('beside', 'x'),
      ...Object.keys(said)
        .slice(1)
        .map((id) => card(id)),
    ];
    const plan = planWorth(
      [...cards, card('silent')],
      new Map(Object.entries(said).map(([id, v]) => [id, { ...fine, id, ...v }])),
      [card('standing')],
    );
    expect(plan.stay.map((c) => [c.id, c.context])).toEqual([
      ['beside', ''],
      ['twinB', ''],
    ]);
    expect(plan.mend.map((m) => [m.card.id, m.worthy, m.ideas])).toEqual([
      ['two', true, 2],
      ['vague', true, 1],
      ['time', true, 1],
      ['gap', false, 1],
    ]);
    expect(plan.out.map((l) => l.text)).toEqual(['twinA', 'dull', 'known', 'silent']);

    const wrote = (id: string, ...to: string[]) => ({
      id,
      round: 1,
      front: '',
      back: '',
      off: '',
      became: to.map((x) => ({ id: x, front: '', back: '', kept: true, why: '' })),
    });
    const settle = (good: string[], repeats: string[] = []) => {
      const r = settleMended(
        plan.mend,
        [wrote('two', 'two1', 'two2'), wrote('two2', 'two2b'), wrote('gap', 'gap1')],
        good.map((id) => card(id)),
        new Set(repeats),
      );
      return [r.cards.map((c) => c.id), r.out.length];
    };
    // One half refused: the card that was worth keeping stays. A second try counts for its card.
    expect(settle(['two1'])).toEqual([['two', 'vague', 'time'], 1]);
    expect(settle(['two1', 'two2b', 'gap1'])).toEqual([
      ['two1', 'two2b', 'vague', 'time', 'gap1'],
      0,
    ]);
    // The other half is on another card already.
    expect(settle(['two1'], ['two2'])).toEqual([['two1', 'vague', 'time'], 1]);
  });

  it('the worth check: the story of one case that carries a general lesson is asked again as the lesson, not dropped', () => {
    const card = (id: string): Card => ({
      ...({} as Card),
      id,
      front: id,
      back: 'b',
      cites: [],
      chapter: 1,
    });
    const v = (id: string, learns: string): WorthVerdict => ({
      id,
      about: 'episode',
      stranger: '',
      names: '',
      vague: '',
      missing: '',
      ideas: ['one'],
      learns,
      gaps: '',
      context: 'none',
      same_as: '',
      obvious: false,
      keep: false,
      reason: 'the story of one company',
    });
    const plan = planWorth(
      [card('lesson'), card('none')],
      new Map([
        ['lesson', v('lesson', 'Hiding a cost only moves it to later.')],
        ['none', v('none', '')],
      ]),
    );
    expect(plan.mend.map((m) => [m.card.id, m.worthy])).toEqual([['lesson', false]]);
    expect(plan.mend[0].off).toContain('Hiding a cost only moves it to later.');
    expect(plan.out.map((l) => l.text)).toEqual(['none']);
  });

  it('the dictionary: numbered senses, a pointer to another entry is no meaning, a missing word is none', async () => {
    const sense = (definition: string) => ({ definition });
    expect(
      entryText([
        {
          partOfSpeech: 'Noun',
          definitions: [
            sense('<span></span> An <a href="/x">antidiuretic</a> hormone &amp; more.'),
            sense('Alternative form of <b>vasotocin</b>'),
            sense(''),
          ],
        },
      ]),
    ).toBe('1. (noun) An antidiuretic hormone & more.');
    const entry = wiktionaryEntry('en', path.join(makeTempDir('dictionary'), 'd.json'), {
      pauseMs: 0,
      fetchImpl: (async () => new Response('', { status: 404 })) as unknown as typeof fetch,
    });
    expect(await entry('blood oxygen')).toBeNull();
  });

  it('a term gets the book’s own sentence as its example, from its own chapter first', () => {
    const book = new CardBook(SCRIPT, 'en');
    expect(bookSentence(book, 'blood pressure', 0)).toMatch(/blood pressure rose/);
    expect(bookSentence(book, 'ressure', 0)).toBe('');
    // Too short to show anything: a sentence of a good length further on is better, if there is one.
    expect(bookSentence(book, 'miserable', 0)).toBe('Olsson called it “miserable.”');
    expect(bookSentence(book, 'breath', 2)).toBe(
      'Thanks to everyone who held their breath for me.',
    );
  });

  it('a term is explained only on the cards that use the word', () => {
    const card = (id: string, back: string) =>
      ({ id, front: 'Why?', back, context: '', action: '' }) as unknown as Card;
    const found = {
      term: 'dental arch',
      also: [],
      could_say: 20,
      asked: false,
      titles: [],
      cards: ['says', 'plural', 'not'],
      taught: '',
    };
    const cards = [
      card('says', 'The dental arch widens.'),
      card('plural', 'Both arches widen.'),
      card('not', 'The mouth widens.'),
    ];
    expect(cleanTerms([found], cards, 65).terms.map((t) => t.cards)).toEqual([['says', 'plural']]);
    expect(cleanTerms([{ ...found, cards: ['not'] }], cards, 65).terms).toEqual([]);
    // A thing a longer phrase rests on counts as used where the phrase stands, as a term of its own.
    const base = { ...found, term: 'zzbase', also: [], cards: ['says'], within: found.term };
    expect(cleanTerms([found, base], cards, 65).terms.map((t) => t.term)).toEqual([
      found.term,
      'zzbase',
    ]);
    expect(cleanTerms([{ ...base, within: '' }], cards, 65).terms).toEqual([]);
  });

  it('a card whose answer is only the name of a term does not count as explaining it', () => {
    const card = (id: string, front: string, back: string) =>
      ({ id, front, back, context: '', action: '' }) as unknown as Card;
    const found = {
      term: 'crop rotation',
      also: [],
      could_say: 20,
      asked: false,
      titles: [],
      cards: ['names', 'says', 'uses'],
      taught: 'names',
    };
    const cards = [
      card('names', 'What is the name for growing a different crop each year?', 'Crop rotation.'),
      card(
        'says',
        'What is crop rotation?',
        'Growing a different crop on the same field each year.',
      ),
      card('uses', 'Why does crop rotation help the soil?', 'Each crop takes other nutrients.'),
    ];
    // Its answer would stand on the other cards as the meaning: "crop rotation: Crop rotation."
    expect(cleanTerms([found], cards, 65).terms[0].taught).toBe('');
    expect(cleanTerms([{ ...found, taught: 'says' }], cards, 65).terms[0].taught).toBe('says');
  });

  it('two words for one thing are one term', () => {
    const card = { id: 'c', front: 'Why?', back: 'A heart attack, or infarction.', context: '' };
    const found = (term: string, also: string[]) => ({
      term,
      also,
      could_say: 20,
      asked: false,
      titles: [],
      cards: ['c'],
      taught: '',
    });
    const { terms } = cleanTerms(
      [found('heart attack', ['infarction']), found('infarction', [])],
      [card as unknown as Card],
      65,
    );
    expect(terms.map((t) => [t.term, t.also])).toEqual([['heart attack', ['infarction']]]);
  });

  it('a meaning may rest on a second sentence, for what is normal; both stand in their source', () => {
    const page = (title: string, text: string) => ({ site: 'Wikipedia', title, url: title, text });
    const pages = [
      page('fever (dictionary)', '1. (noun) Raised heat.'),
      page('Body temperature', 'The normal range is 36.5 to 37.5 °C in most adults, never 40.0.'),
    ];
    const check = (more_quote: string, meaning: string) =>
      checkDefined(
        {
          title: '',
          // The second article was fetched for a neighbouring term.
          terms: [
            { id: 't0', term: 'fever', uses: [], book: [], sources: [pages[0]] },
            { id: 't1', term: 'chill', uses: [], book: [], sources: [pages[1]] },
          ],
        },
        [
          {
            id: 't0',
            here: '',
            page: 'fever (dictionary)',
            quote: 'Raised heat.',
            more_page: 'Body temperature',
            more_quote,
            meaning,
            look_up: [],
            question: 'What is a fever?',
          },
        ],
        pages,
        20,
      );
    const normal = 'The normal range is 36.5 to 37.5 °C';
    expect(
      check(normal, 'A body hotter than the normal 36.5 to 37.5 °C, never 40.').terms.get('t0'),
    ).toMatchObject({
      sourceTitle: 'fever (dictionary)',
      more: [{ sourceTitle: 'Body temperature', quote: normal }],
    });
    expect(check(normal, 'A body hotter than 38 °C.').dropped.get('t0')).toContain('38');
    expect(check('The normal range is 40', 'A hot body.').dropped.get('t0')).toContain(
      "second sentence its meaning rests on isn't",
    );
  });

  it('what is normal for two measures may rest on another article given for the term', () => {
    const page = (title: string, text: string) => ({ site: 'Wikipedia', title, url: title, text });
    const pages = [
      page('Panting', 'Panting is quick, deep breathing.'),
      page('Pulse', 'The pulse is felt at the wrist. It is 60 to 100 at rest.'),
      page('Step rate', 'A walker takes 110 steps a minute.'),
    ];
    const check = (meaning: string) =>
      checkDefined(
        {
          title: '',
          // The last article was given for another term: a number found there proves nothing.
          terms: [
            { id: 't0', term: 'panting', uses: [], book: [], sources: pages.slice(0, 2) },
            { id: 't1', term: 'walking', uses: [], book: [], sources: pages.slice(2) },
          ],
        },
        [
          {
            id: 't0',
            here: '',
            page: 'Panting',
            quote: 'Panting is quick, deep breathing.',
            more_page: '',
            more_quote: '',
            meaning,
            look_up: [],
            question: 'What is panting?',
          },
        ],
        pages,
        20,
      );
    expect(check('Quick breathing; 60 to 100 is normal.').terms.get('t0')?.more).toMatchObject([
      { sourceTitle: 'Pulse', quote: 'It is 60 to 100 at rest.' },
    ]);
    expect(check('Quick breathing; 110 is normal.').dropped.get('t0')).toContain('110');
  });

  it('what is normal further down an article is read too', () => {
    const text =
      'Fever is a sign.\n\n== Range ==\nNormal values are 36.5 to 37.5 °C.\nThe word is old.\n';
    const read = sourceText({ site: '', title: 'Fever', url: '', text }, 'pyrexia');
    expect(read).toContain('36.5');
    expect(read).not.toContain('old');
  });

  it('a term’s own card asks what the thing is, never what it does', () => {
    const of = (term: string, question: string, also: string[] = []) =>
      termQuestion({ term, question, also } as unknown as CardTerm);
    expect(of('vagus nerve', 'What is the vagus nerve?')).toBe('What is the vagus nerve?');
    expect(of('insolvent', 'What does insolvent mean?')).toBe('What does insolvent mean?');
    expect(
      of('heart attack', 'What is a heart attack, also called infarction?', ['infarction']),
    ).toBe('What is a heart attack, also called infarction?');
    // A second question, or part of the answer in brackets, is not the term's question.
    expect(
      of('drift', 'In Slow Roads, what is a drift, and where do all drifts end (the long drift)?'),
    ).toBe('What does “drift” mean?');
    expect(of('drift', 'In Slow Roads, what is a drift?')).toBe('In Slow Roads, what is a drift?');
    // A word with several everyday meanings keeps the field its question names.
    expect(of('seal', 'What is a seal in zoology?')).toBe('What is a seal in zoology?');
    expect(of('seal', 'What is a seal in the place where two pipes meet and why?')).toBe(
      'What does “seal” mean?',
    );
    expect(of('vagus nerve', 'What does the vagus nerve control?')).toBe(
      'What does “vagus nerve” mean?',
    );
  });

  it('a term the book uses in its own sense is asked as the book’s; its words may stand apart in the book', () => {
    const on = { chapter: 0, chapterTitle: '', position: 0 } as Card;
    const term = (t: string, sourceTitle: string) =>
      ({ term: t, question: `What is ${t}?`, meaning: 'x', url: '', sourceTitle }) as CardTerm;
    const title = 'Slow Roads 2: A Guide (new edition)';
    expect(termCard(term('drift', 'THE BOOK'), on, '', title).front).toBe(
      'In Slow Roads, what is drift?',
    );
    // A reference work's meaning is the usual one; the book's own name needs no book named.
    expect(termCard(term('drift', 'Drift'), on, '', title).front).toBe('What is drift?');
    expect(termCard(term('slow roads', 'THE BOOK'), on, '', title).front).toBe(
      'What is slow roads?',
    );
    expect(termCard(term('drift', 'THE BOOK'), on, '').front).toBe('What is drift?');
    const book = new CardBook(
      scriptOf([{ title: 'One', paragraphs: [['Drop the inner and outer weight first.']] }]),
      'en',
    );
    expect(bookSource(book, 'inner weight', 0)?.text).toContain('inner and outer weight');
    expect(bookSource(book, 'upper weight', 0)).toBeNull();
  });

  it('every quote from the book says its page; an article’s quote has none', () => {
    const long = 'x'.repeat(40);
    const book = new CardBook(
      scriptOf([
        { title: 'One', paragraphs: [[`${long} first words here.`]] },
        { title: 'Two', paragraphs: [[`${long} the drift is a slow turn.`]] },
      ]),
      'en',
    );
    const at = book.find('the drift is a slow turn', 1)!;
    const idea = {
      quote: 'the drift is a slow turn',
      position: at.position,
      chapter: 1,
      glossary: [{ quote: 'first words here', sourceTitle: 'THE BOOK' }],
      // The example stands in another chapter than the card.
      example: 'first words here.',
    } as unknown as Card;
    const word = (sourceTitle: string) =>
      ({
        quote: '',
        position: 0,
        chapter: 0,
        outside: {
          quote: 'the drift is a slow turn',
          sourceTitle,
          more: [{ quote: 'first words here', sourceTitle: 'THE BOOK' }],
        },
      }) as unknown as Card;
    const [a, b, c] = withPages(book, [idea, word('THE BOOK'), word('Drift')], 30);
    const page = Math.floor(at.position / 30) + 1;
    expect(page).toBeGreaterThan(2);
    expect([a.page, a.glossary![0].page, a.examplePage]).toEqual([page, 2, 2]);
    expect(b.examplePage).toBeUndefined();
    expect([b.page, b.outside!.page, b.outside!.more![0].page]).toEqual([page, page, 2]);
    expect([c.page, c.outside!.page, c.outside!.more![0].page]).toEqual([undefined, undefined, 2]);
  });

  it('a file’s own page marks give the printed page; a mark that can’t be placed makes a range', () => {
    const named = new Map([
      ['p1', 'i'],
      ['p2', '1'],
      ['p4', '3'],
    ]);
    const marks = marksIn(
      [
        '<html><head><title>page marks here</title></head><body>',
        '<p><a id="p1"/>The first page opens with these words, and goes on.</p>',
        '<p>More of it. <span id="p2"></span>The second page starts in the middle &amp; runs on for a while.</p>',
        // A mark with its own number inside, and nothing of the reader’s text after it.
        '<p><span epub:type="pagebreak" id="p3" title="2">2</span></p>',
        '<p id="other">Not a mark.</p>',
        '<p><a id="p4"></a>The fourth one has <i>its</i> own first words too, as the others.</p>',
        '</body></html>',
      ].join(''),
      named,
    );
    expect(marks.map((m) => [m.label, m.after.slice(0, 24)])).toEqual([
      ['i', 'The first page opens wit'],
      ['1', 'The second page starts i'],
      ['2', 'Not a mark. The fourth o'],
      ['3', 'The fourth one has its o'],
    ]);
    const book = new CardBook(
      scriptOf([
        {
          title: 'One',
          paragraphs: [
            ['Before any mark.'],
            ['The first page opens with these words, and goes on.'],
            ['More of it.', 'The second page starts in the middle & runs on for a while.'],
          ],
        },
        // The words after mark 2 are not the reader’s (another chapter starts between them).
        { title: 'Two', paragraphs: [['Not a mark, said otherwise.']] },
        {
          title: 'Three',
          paragraphs: [['The fourth one has its own first words too, as the others.']],
        },
      ]),
      'en',
    );
    const placed = placePages(book, marks);
    expect(placed.map((p) => [p.label, p.to])).toEqual([
      ['i', undefined],
      ['1', '2'],
      ['3', undefined],
    ]);
    const at = (s: string) => printedPage(placed, book.find(s, 1)!.position);
    expect([
      at('Before any mark'),
      at('goes on'),
      at('More of it'),
      at('runs on'),
      at('as the others'),
    ]).toEqual([undefined, 'i', 'i', '1–2', '3']);
    // A card’s lines take the printed page; without marks they are counted as before.
    const card = {
      quote: 'runs on for a while',
      position: book.find('runs on for a while', 1)!.position,
      chapter: 0,
      example: 'as the others.',
    } as unknown as Card;
    const [p] = withPages(book, [card], 30, placed);
    expect([p.page, p.examplePage]).toEqual(['1–2', '3']);
    expect(typeof withPages(book, [card], 30, [])[0].page).toBe('number');
  });

  it('a rounded number that says "about" is its source’s number', () => {
    const source = 'In all, 322,558 people in 18 studies took part.';
    expect(numbersNotIn('Seen in about 320,000 people.', source)).toEqual([]);
    expect(numbersNotIn('Seen in 320,000 people.', source)).toEqual(['320000']);
    expect(numbersNotIn('Seen in about 400,000 people.', source)).toEqual(['400000']);
    expect(numbersNotIn('Seen in about 19 studies.', source)).toEqual(['19']);
    // A digit inside a name is no figure.
    expect(numbersNotIn('The B12 and HbA1c groups, 19 in all.', source)).toEqual(['19']);
  });

  it('an evidence line beside the card’s answer, or that only names a doctor, is not worded again', () => {
    const line = { stance: 'adds' } as CardEvidence;
    const v = {
      id: 'l0',
      wrong: '',
      strength: 'same',
      people: 'same',
      stance: 'right',
      asks: 'when not to do it',
      tells: 'what to do after a fall',
      fits: true,
      expert: false,
      use: 'a step',
    } as EvidenceVerdict;
    expect(evidenceFaults(line, v)).toEqual({ why: '', mendable: true });
    expect(evidenceFaults(line, { ...v, wrong: 'too sure' }).mendable).toBe(true);
    expect(evidenceFaults(line, { ...v, fits: false })).toMatchObject({
      why: expect.stringContaining('what to do after a fall'),
      mendable: false,
    });
    expect(evidenceFaults(line, { ...v, expert: true }).mendable).toBe(false);
    // What speaks against the book's advice stays, also when the reader can do nothing with it.
    expect(evidenceFaults({ ...line, stance: 'disagrees' }, { ...v, use: '' }).why).toBe('');
  });

  it('the writer is given the lines that say who the people in the facts are', () => {
    const book = new CardBook(SCRIPT, 'en');
    const fact = { ...FACTS.nose, id: 'f', chapter: 1, text: 'It was rough, said Olsson.' };
    expect(namesOf(INPUT, book, [fact as unknown as Fact], 20)).toEqual([
      expect.stringContaining('Olsson called it'),
    ]);
  });

  it('a card too long to be read in a few seconds is named, a short list is not', () => {
    const words = (n: number) => Array(n).fill('word').join(' ');
    expect(sizeFaults({ back: words(35), context: words(40) })).toEqual([]);
    expect(sizeFaults({ back: Array(5).fill(words(9)).join('; '), context: '' })).toEqual([]);
    expect(sizeFaults({ back: Array(6).fill(words(9)).join('; '), context: '' })).toHaveLength(1);
    expect(sizeFaults({ back: words(50), context: words(60) })).toHaveLength(2);
  });

  it('a reference says who somebody is, or it is not shown', () => {
    expect(
      referenceLines([{ name: 'Dr. X', about: 'a surgeon; the first cause' }, { name: 'Dr. Y' }]),
    ).toBe('Dr. X: a surgeon; the first cause');
  });

  it('a rehearsal: the question is a file, a broken answer is waited for again', async () => {
    const dir = makeTempDir('by-hand');
    const client = byHand(dir, CARD_MODELS, { everyMs: 5 })('anthropic');
    const input = {
      model: CARD_MODELS[0],
      system: 'Say yes.',
      user: 'Yes?',
      schema: { name: 'yes', schema: {} },
      maxTokens: 1,
    };
    const base = questionFile(dir, input);
    writeFileSync(`${base}.out.json`, '{"yes": tr');
    const answer = client.call(input, 1000);
    while (!existsSync(`${base}.out.json.bad`)) await new Promise((r) => setTimeout(r, 5));
    expect(readFileSync(`${base}.txt`, 'utf8')).toMatch(/^Say yes\.[\s\S]*=====\n\nYes\?\n$/);
    writeFileSync(`${base}.out.json`, '{"yes": true}');
    expect(await answer).toMatchObject({ kind: 'answered', json: { yes: true } });
  });

  it('the checker is told when an article is not titled like the term', () => {
    const page = (title: string, text: string) => ({ site: 'Wikipedia', title, url: '', text });
    expect(titleNote('sleep apnea', page('Sleep apnea', ''))).toBe('');
    expect(titleNote('molars', page('Molar (tooth)', ''))).toBe('');
    expect(titleNote('steroid', page('Corticosteroid', 'a class of steroid hormones'))).toContain(
      'wider or narrower',
    );
    expect(titleNote('Friedman scale', page('Mallampati score', 'a score'))).toContain(
      'never uses',
    );
  });

  it('health sources: a summary and an abstract as plain text, only guidelines and reviews', () => {
    const medline = medlinePages(
      '<list><document rank="0" url="https://medlineplus.gov/snoring.html"><content name="title">&lt;span class="qt0"&gt;Snoring&lt;/span&gt;</content><content name="FullSummary">&lt;p&gt;It&amp;#39;s common.&lt;/p&gt;&lt;ul&gt;&lt;li&gt;Lose weight&lt;/li&gt;&lt;li&gt;Avoid alcohol&lt;/li&gt;&lt;/ul&gt;</content></document></list>',
    );
    expect(medline).toMatchObject([
      { title: 'Snoring', text: "It's common. Lose weight Avoid alcohol" },
    ]);
    const record = (id: number, types: string[]) =>
      `<PubmedArticle><PMID Version="1">${id}</PMID><PubDate><Year>2025</Year></PubDate><ArticleTitle>Mouth <i>taping</i>.</ArticleTitle><Abstract><AbstractText Label="RESULTS">AHI &lt; 5 in 10 studies.</AbstractText><AbstractText>More.</AbstractText></Abstract>${types.map((t) => `<PublicationType UI="D1">${t}</PublicationType>`).join('')}</PubmedArticle>`;
    expect(
      pubmedPages(
        [
          record(1, ['Journal Article', 'Systematic Review']),
          record(2, ['Journal Article']),
          record(3, ['Meta-Analysis', 'Retracted Publication']),
        ].join('\n'),
      ),
    ).toEqual([
      {
        site: 'PubMed',
        kind: 'systematic review',
        title: 'Mouth taping',
        year: '2025',
        url: 'https://pubmed.ncbi.nlm.nih.gov/1/',
        text: 'RESULTS: AHI < 5 in 10 studies.\nMore.',
      },
    ]);
  });

  it('health sources: a search with a word PubMed does not know finds nothing', async () => {
    const asked: string[] = [];
    const look = healthEvidence(path.join(makeTempDir('evidence'), 'evidence.json'), {
      pauseMs: 0,
      fetchImpl: (async (url: string) => {
        asked.push(String(url));
        return Response.json({
          esearchresult: { idlist: ['1'], errorlist: { phrasesnotfound: ['zzqx'] } },
        });
      }) as typeof fetch,
    });
    expect(await look.reviews('nonsense zzqx')).toEqual([]);
    expect(await look.reviews('nonsense zzqx')).toEqual([]);
    expect(asked).toHaveLength(1);
  });

  it('an evidence line may name the year of its source, which stands beside the source', () => {
    const text = 'Slow stretching may ease stiff backs.';
    const page = { site: 'PubMed', kind: 'meta-analysis', title: 'Backs', year: '2022', url: 'u' };
    const line = (words: string) =>
      ({ card: 'c', source: 's0', quote: text, text: words, stance: 'adds' }) as const;
    const got = checkLines(
      {
        title: 'A book',
        topic: 'stretching',
        cards: [{ id: 'c', front: '', back: '', context: '', action: '' }],
        sources: [{ id: 's0', about: 'PubMed, meta-analysis, 2022', title: 'Backs', text }],
      },
      [{ ...page, text }],
      [line('A 2022 review: it may ease stiff backs.'), line('A 2021 review: it may ease them.')],
      10,
    );
    expect(got.lines.map((l) => l.line.text)).toEqual(['A 2022 review: it may ease stiff backs.']);
    expect(got.dropped.map((d) => d.why)).toEqual(['numbers not in the source: 2021']);
  });

  it('health sources: a method named after a person is looked for in titles, after what the plain search finds', async () => {
    const terms: string[] = [];
    const lists = [['7'], ['8', '7']];
    const look = healthEvidence(path.join(makeTempDir('evidence'), 'evidence.json'), {
      pauseMs: 0,
      fetchImpl: (async (url: string) => {
        const q = new URL(url).searchParams;
        if (!q.get('term')) return new Response(`<ids>${terms.push(q.get('id')!)}</ids>`);
        terms.push(q.get('term')!.split(' AND (systematic')[0]);
        return Response.json({ esearchresult: { idlist: lists.shift() } });
      }) as typeof fetch,
    });
    await look.reviews('Pilates for pain');
    expect(terms).toEqual(['(Pilates for pain)', '(Pilates[tiab] AND pain[tiab])', '7,8']);
  });

  it('a term lookup that is refused is asked again, and is never "no such article"', async () => {
    const file = path.join(makeTempDir('articles'), 'articles.json');
    let n = 0;
    const answers = [
      () => new Response('too many requests', { status: 429 }),
      () => Response.json({ query: { pages: [{ title: 'Sleep apnea', extract: 'A disorder.' }] } }),
      () =>
        Response.json({
          query: { pages: [{ title: 'Rhesus', extract: 'x', pageprops: { disambiguation: '' } }] },
        }),
    ];
    const fetchImpl = (async () => (answers[n++] ?? answers[0])()) as unknown as typeof fetch;
    const look = wikipediaLookup('en', file, { pauseMs: 0, tries: 2, fetchImpl });
    const got = await look.pages(['Sleep apnea', 'Rhesus']);
    expect(got.get('Sleep apnea')).toMatchObject({
      url: 'https://en.wikipedia.org/wiki/Sleep_apnea',
      text: 'A disorder.',
    });
    expect(got.get('Rhesus')).toBeNull();
    // Kept: nothing is asked twice. Refused to the end: an error, not a missing article.
    await wikipediaLookup('en', file, { pauseMs: 0, tries: 2, fetchImpl }).pages(['Sleep apnea']);
    expect(n).toBe(3);
    await expect(look.pages(['Dental arch'])).rejects.toThrow('did not answer');
  });

  it('two readers: only what the book says, checked twice, becomes a card; the rest is left out with its reason', async () => {
    const log: Log = { calls: [] };
    const { db, runner } = env(log);
    const run = await runCards(
      { runner, pump: pumpOf(runner), runId: 'r1' },
      INPUT,
      CARD_SETUPS.two,
      'two',
      OPTIONS,
    );
    const r = run.report;
    expect(r.windows).toBe(2);
    // Sonnet's invented quote is gone; it left the acknowledgments out and was asked again.
    expect(r.read.sonnet).toMatchObject({
      extracted: 5,
      quoteNotFound: 1,
      facts: 4,
      missedChapters: [2],
      notContent: [2],
    });
    expect(r.read.sol).toMatchObject({
      extracted: 6,
      facts: 6,
      missedChapters: [],
      notContent: [2],
    });
    // Three facts both found, each checked too; four only one found: the plugged nose (its passage shows it partly,
    // its chapter whole), two steps supported, and the step that says "mouth" where the book
    // says "nose".
    expect(r.cross).toMatchObject({
      confirmed: 3,
      confirmedFirst: 3,
      confirmedSecond: 0,
      confirmedOut: 0,
      checked: 4,
      supported: 3,
      notSupported: 1,
      facts: 6,
    });
    expect(run.facts.map((f) => f.text)).not.toContain(FACTS.softly.text);
    // A fact carries the book's own words, not the model's typing of them.
    expect(run.facts[0].quote).toBe('Breathing through the nose filters and warms the air');
    expect(r.written).toMatchObject({ requests: 1, unusable: 0, cards: 11, passedCode: 7 });
    expect(r.checked).toMatchObject({ answered: 7, judged: 7, rechecked: 1, recheckedKept: 1 });
    expect(r.quotesShown).toBe(1);
    expect(run.cards.map((c) => c.back)).toEqual([
      'It filters and warms it.',
      'By an average of 13 points.',
      'Relax the shoulders.',
    ]);
    const study = run.cards[1];
    expect(study).toMatchObject({
      kind: 'study',
      chapter: 0,
      chapterTitle: 'One: Nose',
      importance: 2,
      topic: 'the Stanford experiment',
      context: 'The author plugged his nose for ten days.',
      quote: 'an average of 13 points',
    });
    expect(study.position).toBe(new CardBook(SCRIPT, 'en').find(study.quote, 15)!.position);
    expect(run.leftOut.map((l) => `${l.step}: ${l.why}`).sort()).toEqual([
      'code: it cites no checked fact',
      'code: not in the book where it cites it: 15',
      'code: not in the book where it cites it: Huberman',
      'code: the same card twice',
      "cross-check: the check found the book doesn't say it",
      'judge: it goes further than the book: "all people": the author',
      'judge: it names the wrong person',
      "judge: its question can't be understood without the book",
      'judge: the book says otherwise',
      "quote: its quote isn't in the book",
    ]);
    expect(r.kept + r.leftOut).toBe(13);
    // The writer is Sonnet, the cards' checker Sol; costs come from the stored requests.
    expect(
      log.calls.filter((c) => c.schema === 'cards').every((c) => c.model === MODELS.sonnet),
    ).toBe(true);
    expect(
      log.calls.filter((c) => c.schema === 'answers').every((c) => c.model === MODELS.sol),
    ).toBe(true);
    const costs = askedMetrics(db, run.asked);
    expect(costs.requests).toBe(log.calls.length);
    expect(cardsListing('Breath', 'two', run, costs)).toContain(
      '**A:** By an average of 13 points.',
    );

    // Started again: the same cards, and no model is asked anything.
    const calls = log.calls.length;
    const again = await runCards(
      { runner, pump: pumpOf(runner), runId: 'r1' },
      INPUT,
      CARD_SETUPS.two,
      'two',
      OPTIONS,
    );
    expect(log.calls.length).toBe(calls);
    expect(again.cards).toEqual(run.cards);
  });

  it('a fact both readers found, in a wording the check refuses: the other wording is checked and used', async () => {
    const log: Log = { calls: [] };
    const { runner } = env(log, { badWording: true });
    const run = await runCards(
      { runner, pump: pumpOf(runner), runId: 'r1' },
      INPUT,
      CARD_SETUPS.two,
      'two',
      OPTIONS,
    );
    expect(run.report.cross).toMatchObject({
      confirmed: 3,
      confirmedFirst: 2,
      confirmedSecond: 1,
      confirmedOut: 0,
      facts: 6,
    });
    expect(run.facts.find((f) => f.text === FACTS.nose.text)?.id).toBe('sol:0:0');
  });

  it('a writing answer cut off at the length limit is asked again in halves, and the cards are the same', async () => {
    const whole = env({ calls: [] });
    const expected = await runCards(
      { runner: whole.runner, pump: pumpOf(whole.runner), runId: 'r1' },
      INPUT,
      CARD_SETUPS.two,
      'two',
      OPTIONS,
    );
    const log: Log = { calls: [] };
    const { runner } = env(log, { writeCutOff: true });
    const run = await runCards(
      { runner, pump: pumpOf(runner), runId: 'r1' },
      INPUT,
      CARD_SETUPS.two,
      'two',
      OPTIONS,
    );
    expect(run.report.written).toMatchObject({ requests: 3, unusable: 1 });
    expect(run.cards).toEqual(expected.cards);
  });

  it('comparing models: each is asked the same job through the engine’s own steps, on the given chapters only', async () => {
    const log: Log = { calls: [] };
    const { runner } = env(log);
    const deps = { runner, pump: pumpOf(runner), runId: 'r1' };
    const o = { ...DEFAULT_CARD_OPTIONS, ...OPTIONS };
    const models = [MODELS.sonnet, MODELS.sol];
    const read = await compareModels(deps, INPUT, 'read', models, { chapters: [0] }, o);
    expect(read.map((r) => [r.model, (r.result as { facts: Fact[] }).facts.length])).toEqual([
      [MODELS.sonnet, 3],
      [MODELS.sol, 2],
    ]);
    // Chapter 0 only: the others are neither sent nor counted as left out.
    expect(log.calls.length).toBe(2);
    expect(log.calls[0].user).not.toContain('=== Chapter 1:');
    const { facts } = read[0].result as { facts: Fact[] };
    const written = await compareModels(deps, INPUT, 'write', models, { facts }, o);
    const { cards } = written[0].result as { cards: Card[] };
    expect(cards.length).toBeGreaterThan(0);
    const [a, b] = await compareModels(deps, INPUT, 'check', models, { facts, cards }, o);
    expect(a.result).toEqual(b.result);
    expect((a.result as { kept: string[] }).kept.length).toBe(2);
    expect(a.asked.every((x) => x.model === MODELS.sonnet)).toBe(true);
    const verdicts = await compareModels(deps, INPUT, 'facts', models, { facts }, o);
    expect(Object.values(verdicts[1].result as object)).toEqual(facts.map(() => 'supported'));
  });

  it('comparing models on the jobs of the ideas setup: each job asks the compared model alone, with the same input', async () => {
    const log: Log = { calls: [] };
    const { runner } = env(log);
    const deps = { runner, pump: pumpOf(runner), runId: 'r1' };
    const o = { ...DEFAULT_CARD_OPTIONS, ...OPTIONS };
    const models = [MODELS.sonnet, MODELS.sol];
    const { facts } = (
      await compareModels(deps, INPUT, 'read', [MODELS.opus], { chapters: [0] }, o)
    )[0].result as { facts: Fact[] };
    const only = (r: { model: string; asked: { model: string }[] }) =>
      r.asked.length > 0 && r.asked.every((x) => x.model === r.model);
    const stood = await compareModels(deps, INPUT, 'stand', models, { facts }, o);
    expect(stood.map(only)).toEqual([true, true]);
    expect(stood.map((r) => r.result)).toEqual(
      models.map(() => ({ checked: facts.map((f) => f.id), off: {} })),
    );
    const ideas = await compareModels(deps, INPUT, 'ideas', models, { facts }, o);
    expect(ideas.map(only)).toEqual([true, true]);
    const { cards } = ideas[0].result as { cards: Card[] };
    expect(cards.length).toBeGreaterThan(0);
    const brief = cards.map((c) => ({
      id: c.id,
      front: c.front,
      back: c.back,
      explanation: '',
      example: '',
      context: '',
      terms: '',
    }));
    const worth = await compareModels(
      deps,
      INPUT,
      'worth',
      models,
      { groups: [{ name: 'a', cards: brief, remarks: [] }] },
      o,
    );
    expect(worth.map(only)).toEqual([true, true]);
    expect(worth.map((r) => (r.result as unknown[]).length)).toEqual(
      models.map(() => cards.length),
    );
    const notes = await compareModels(
      deps,
      INPUT,
      'notes',
      models,
      { notes: [{ card: cards[0], note: 'Say what is normal.' }] },
      o,
    );
    expect(notes.map(only)).toEqual([true, true]);
  });

  it('the worth check: cards that come back without a verdict are asked again in smaller requests, none is lost', async () => {
    const log: Log = { calls: [] };
    const { runner } = env(log);
    const deps = { runner, pump: pumpOf(runner), runId: 'r1' };
    const cards = [1, 2, 3, 4, 5].map((n) => ({
      id: `c${n}`,
      front: `What is thing ${n}?`,
      back: `Thing ${n}.`,
      explanation: '',
      example: '',
      context: '',
      terms: '',
    }));
    const refusals: { stage: string; model: string }[] = [];
    const verdicts = await judgeWorth(
      deps,
      { ...INPUT, title: 'Cut off' },
      cards,
      'opus',
      'cut',
      { ...DEFAULT_CARD_OPTIONS, ...OPTIONS, perRequest: 5 },
      refusals,
      () => undefined,
    );
    expect([...verdicts.keys()].sort()).toEqual(cards.map((c) => c.id));
    expect(refusals).toEqual([]);
  });

  it("the whole-book search: every chapter's request starts with the same book, marked to be reused, and the first is answered before the others are sent", async () => {
    const log: Log = { calls: [] };
    const { runner } = env(log);
    const deps = { runner, pump: pumpOf(runner), runId: 'r1' };
    const o = { ...DEFAULT_CARD_OPTIONS, ...OPTIONS };
    const q = [{ question: 'What else?', card: 'c1' }];
    await compareModels(
      deps,
      INPUT,
      'apply',
      [MODELS.opus],
      { facts: [], questions: { 0: q, 1: q, 2: q } } as never,
      o,
    );
    const calls = log.calls.filter((c) => c.schema === 'apply_facts');
    expect(calls.length).toBe(3);
    const book = calls[0].user.slice(0, calls[0].shared);
    expect(book).toContain('=== Chapter 2:');
    expect(book).not.toContain('QUESTIONS:');
    for (const c of calls) expect(c.user.slice(0, c.shared)).toBe(book);
    expect(calls.map((c) => c.answered)).toEqual([0, 1, 1]);
    // One chapter alone: nothing would reuse the book, so it is not marked (keeping costs double).
    log.calls.length = 0;
    await compareModels(
      deps,
      INPUT,
      'apply',
      [MODELS.sonnet],
      { facts: [], questions: { 1: q } } as never,
      o,
    );
    expect(log.calls.map((c) => [c.schema, c.shared])).toEqual([['apply_facts', undefined]]);
  });

  it('a setup may give the whole-book search, the second fact check and the meanings a model of their own', async () => {
    // The mix of the comparison of 2026-12-26 names its models; today's setup is unchanged.
    expect(CARD_SETUPS.mix).toMatchObject({
      read: ['claude-opus-5-6'],
      standing: 'claude-sonnet-5-6',
      search: 'claude-sonnet-5-6',
      apply: 'claude-opus-5-6',
      terms: { definer: 'gpt-6.1-terra', checker: 'sol' },
    });
    expect(CARD_SETUPS.ideas).toMatchObject({ standing: 'opus', apply: 'opus' });
    expect(CARD_SETUPS.ideas.search).toBeUndefined();
    const log: Log = { calls: [] };
    const { runner } = env(log);
    await runCards(
      { runner, pump: pumpOf(runner), runId: 'r1' },
      INPUT,
      {
        ...CARD_SETUPS.ideas,
        factChecker: 'opus',
        evidence: undefined,
        terms: undefined,
        search: 'sonnet',
        standing: 'sol',
      },
      'ideas',
      { ...OPTIONS, rewriteRounds: 2, onlyChapters: [0] },
    );
    const by = (schema: string) => [
      ...new Set(log.calls.filter((c) => c.schema === schema).map((c) => c.model)),
    ];
    expect(by('apply_facts')).toEqual([MODELS.sonnet]);
    expect(by('standing')).toEqual([MODELS.sol]);
    expect(by('idea_cards')).toEqual([MODELS.opus]);
  });

  it('one reader checks every one of its own facts', async () => {
    const log: Log = { calls: [] };
    const { runner } = env(log);
    const run = await runCards(
      { runner, pump: pumpOf(runner), runId: 'r1' },
      INPUT,
      CARD_SETUPS.opus,
      'opus',
      OPTIONS,
    );
    expect(run.report.cross).toMatchObject({ confirmed: 0, checked: 4, supported: 4, facts: 4 });
    expect(new Set(log.calls.map((c) => c.model))).toEqual(new Set([MODELS.opus]));
    expect(run.cards.map((c) => c.back)).toEqual([
      'It filters and warms it.',
      'By an average of 13 points.',
    ]);
  });

  it('verdicts under shortened ids count, and facts an answer leaves out are asked again: no fact is lost', async () => {
    const cards = async (o: Parameters<typeof env>[1]) => {
      const log: Log = { calls: [] };
      const { runner } = env(log, o);
      const run = await runCards(
        { runner, pump: pumpOf(runner), runId: 'r1' },
        INPUT,
        CARD_SETUPS.opus,
        'opus',
        OPTIONS,
      );
      return run.cards.map((c) => c.back);
    };
    const expected = await cards({});
    expect(expected).toHaveLength(2);
    expect(await cards({ shortIds: true })).toEqual(expected);
    expect(await cards({ leavesOut: true })).toEqual(expected);
  });

  it('a verdict under another claim’s id counts for neither: both are asked again', async () => {
    const run = async (wrongId: boolean) => {
      const { runner } = env({ calls: [] }, { wrongId, secondLook: true });
      return runCards(
        { runner, pump: pumpOf(runner), runId: 'r1' },
        INPUT,
        CARD_SETUPS.opus,
        'opus',
        { ...OPTIONS, readAgain: true },
      );
    };
    const right = await run(false);
    expect(right.facts.filter((f) => f.chapter === 1)).toHaveLength(3);
    expect((await run(true)).facts).toEqual(right.facts);
  });

  it('a refused fact is worded again and used only once the check supports it; a made-up quote never is', async () => {
    const logs: Log[] = [];
    const run = async (rewords: boolean, rewordRounds: number, onlyChapters: number[] | null) => {
      const log: Log = { calls: [] };
      logs.push(log);
      const { runner } = env(log, { rewords });
      return runCards(
        { runner, pump: pumpOf(runner), runId: 'r1' },
        INPUT,
        CARD_SETUPS.two,
        'two',
        { ...OPTIONS, rewordRounds, onlyChapters },
      );
    };
    const mouth = (r: { leftOut: { text: string }[] }) =>
      r.leftOut.filter((l) => l.text.includes('through the mouth')).length;
    const none = await run(false, 2, null);
    expect(mouth(none)).toBe(1);
    // One round: still refused, so still left out.
    const once = await run(true, 1, null);
    expect(once.facts).toEqual(none.facts);
    expect(mouth(once)).toBe(1);
    const twice = await run(true, 2, null);
    // It is worded from its whole chapter: a later page may take back what this one says.
    const words = logs.at(-1)!.calls.filter((c) => c.schema === 'reworded_facts');
    expect(words.length).toBeGreaterThan(0);
    for (const c of words) expect(c.user).toContain('=== Chapter 1: Two: Slow ===');
    expect(
      twice.facts.map((f) => f.text).filter((t) => !none.facts.some((f) => f.text === t)),
    ).toEqual(['Practicing the perfect breath, step 3: breathe in softly through the nose.']);
    expect(mouth(twice)).toBe(0);
    expect(JSON.stringify(twice.facts)).not.toContain('An hour a day');
    expect(twice.report.reworded).toMatchObject({ saved: 1, supported: 1 });
    // Only the first chapter: nothing of the others is read.
    const first = await run(false, 2, [0]);
    expect(new Set(first.facts.map((f) => f.chapter))).toEqual(new Set([0]));
  });

  it('a second look adds what the first list missed, with a quote from the book and nothing twice', async () => {
    const log: Log = { calls: [] };
    const { runner } = env(log, { secondLook: true });
    const run = await runCards(
      { runner, pump: pumpOf(runner), runId: 'r1' },
      INPUT,
      CARD_SETUPS.opus,
      'opus',
      { ...OPTIONS, readAgain: true },
    );
    const texts = run.facts.filter((f) => f.chapter === 1).map((f) => f.text);
    expect(texts).toEqual([FACTS.perfect.text, FACTS.sit.text, FACTS.relax.text]);
    expect(new Set(run.facts.map((f) => f.id)).size).toBe(run.facts.length);
    expect(run.report.read.opus.secondLook).toBe(2);
    expect(run.cards.map((c) => c.back)).toContain('Relax the shoulders.');
    // It is told what is listed; a chapter that isn't the book's content isn't read again.
    const looks = log.calls.filter((c) => c.schema === 'missed_facts');
    expect(looks).toHaveLength(2);
    expect(looks.some((c) => c.user.includes(`- ${FACTS.perfect.text}`))).toBe(true);
  });

  it('the second look goes through a long chapter part by part, with the whole chapter beside each part', async () => {
    const text = 'One line of a paragraph.\n'.repeat(9);
    const parts = chapterParts(text, 60);
    expect(parts.join('')).toBe(text);
    expect(parts.length).toBeGreaterThan(3);
    expect(parts.every((p) => p.endsWith('\n') && p.length <= 75)).toBe(true);
    expect(chapterParts(text, 0)).toEqual([text]);

    const log: Log = { calls: [] };
    const { runner } = env(log, { secondLook: true });
    const run = await runCards(
      { runner, pump: pumpOf(runner), runId: 'r1' },
      INPUT,
      CARD_SETUPS.opus,
      'opus',
      { ...OPTIONS, readAgain: true, readAgainChars: 120 },
    );
    const looks = log.calls.filter(
      (c) => c.schema === 'missed_facts' && c.user.includes('=== Chapter 1:'),
    );
    expect(looks.length).toBeGreaterThan(1);
    for (const c of looks) {
      expect(c.user).toContain('THE PART TO LOOK AT NOW (part ');
      expect(c.user).toContain('The perfect breath is 5.5 seconds in and 5.5 seconds out.');
    }
    // Every part gave the same two steps: each is a fact once.
    const texts = run.facts.filter((f) => f.chapter === 1).map((f) => f.text);
    expect(texts).toEqual([FACTS.perfect.text, FACTS.sit.text, FACTS.relax.text]);
  });

  it('the second check: a fact found off is worded again and kept only when both checks pass it', async () => {
    const log: Log = { calls: [] };
    const { runner } = env(log, { standing: true });
    const run = await runCards(
      { runner, pump: pumpOf(runner), runId: 'r1' },
      INPUT,
      { ...CARD_SETUPS.opus, standing: 'opus' },
      'opus',
      OPTIONS,
    );
    const texts = run.facts.map((f) => f.text);
    expect(texts).toContain(
      'It was held that breathing through the nose filters and warms the air.',
    );
    expect(texts).not.toContain(FACTS.nose.text);
    // The plugged-nose fact was worded again, and the second check found the new wording off too.
    expect(texts.some((t) => t.includes('plugged his nose'))).toBe(false);
    expect(run.report.standing).toEqual({
      checked: 4,
      off: 2,
      statements: 2,
      kept: 1,
      saved: 1,
      unnamed: 1,
    });
    const left = run.leftOut.filter((l) => l.why.includes('second check'));
    expect(left.map((l) => l.text)).toEqual([FACTS.plugged.text]);
    // The chapter's own words that take the point back go to the rewording.
    const reword = log.calls.find((c) => c.schema === 'reworded_facts')!;
    expect(reword.user).toContain('Elsewhere the chapter says: "Olsson called it “miserable.”"');
    // The new wording is checked against the whole chapter, and by the second check again.
    expect(log.calls.filter((c) => c.schema === 'standing')).toHaveLength(3);
    expect(run.cards.map((c) => c.back)).toContain('It filters and warms it.');
  });

  it('the cover check: what a fact says that no card asks gets a card, and nothing is asked twice', async () => {
    const log: Log = { calls: [] };
    const { runner } = env(log, { cover: true });
    const run = await runCards(
      { runner, pump: pumpOf(runner), runId: 'r1' },
      INPUT,
      { ...CARD_SETUPS.opus, cover: 'opus' },
      'opus',
      OPTIONS,
    );
    expect(run.report.cover).toMatchObject({ missing: 1, cards: 1 });
    const more = log.calls.find((c) => c.schema === 'more_cards')!;
    expect(more.user).toContain(
      'ALREADY ASKED:\n- According to James Nestor, how long is the inhale',
    );
    expect(more.user).toContain('NOT ASKED:\n- The perfect breath is 5.5 seconds out.');
    const exhale = run.cards.filter((c) => c.front.includes('exhale'));
    expect(exhale).toHaveLength(1);
    // The new card rests on the fact it was written for, whatever the writer cited.
    expect(run.facts.find((f) => f.id === exhale[0].cites[0])?.text).toBe(FACTS.perfect.text);
  });

  it('a refused card written again is told which cards exist for the same fact', async () => {
    const log: Log = { calls: [] };
    const { runner } = env(log, { rewrites: true });
    await runCards({ runner, pump: pumpOf(runner), runId: 'r1' }, INPUT, CARD_SETUPS.two, 'two', {
      ...OPTIONS,
      rewriteRounds: 1,
    });
    const again = log.calls.find((c) => c.schema === 'rewritten_cards')!;
    expect(again.user).toContain(
      'ALREADY ASKED:\n- In the Stanford experiment, by how much did the author’s blood pressure rise after he plugged his nose? → By an average of 13 points.',
    );
  });

  it('a refused card is written again and kept only once the whole check passes it', async () => {
    const run = async (rewrites: boolean, rewriteRounds: number) => {
      const { runner } = env({ calls: [] }, { rewrites });
      return runCards(
        { runner, pump: pumpOf(runner), runId: 'r1' },
        INPUT,
        CARD_SETUPS.two,
        'two',
        { ...OPTIONS, rewriteRounds },
      );
    };
    const all = (r: { leftOut: { text: string }[] }) =>
      r.leftOut.filter((l) => l.text.includes('all people')).map((l) => l.text);
    const none = await run(false, 2);
    expect(all(none)).toEqual(['What did all people in the experiment do?']);
    // One round: still refused, so nothing new is kept and the card stays left out.
    const once = await run(true, 1);
    expect(once.cards).toEqual(none.cards);
    expect(all(once)).toEqual(all(none));
    const twice = await run(true, 2);
    const added = twice.cards.filter((c) => !none.cards.some((x) => x.id === c.id));
    expect(added.map((c) => c.back)).toEqual(['13 points.']);
    expect(all(twice)).toEqual([]);
    expect(twice.report.rewritten).toMatchObject({ kept: 1, saved: 1 });
    expect(twice.report.kept).toBe(twice.cards.length);
  });

  it('a run stopped after a step asks nothing further, and goes on from the stored answers', async () => {
    const log: Log = { calls: [] };
    const { runner } = env(log);
    const run = (until: 'facts' | 'cards' | null) =>
      runCards({ runner, pump: pumpOf(runner), runId: 'r1' }, INPUT, CARD_SETUPS.opus, 'opus', {
        ...OPTIONS,
        until,
      });
    const asked = () => new Set(log.calls.map((c) => c.schema));
    const facts = await run('facts');
    expect(facts.facts).toHaveLength(4);
    expect(asked().has('cards')).toBe(false);
    const cards = await run('cards');
    expect(cards.cards.length).toBeGreaterThan(2);
    expect(asked().has('answers')).toBe(false);
    const before = log.calls.length;
    await run(null);
    // Only the two card checks (and the chapter check) are new.
    expect(log.calls.slice(before).map((c) => c.schema)).toEqual(
      expect.arrayContaining(['answers', 'card_verdicts']),
    );
    expect(log.calls.slice(before).some((c) => c.schema === 'cards')).toBe(false);
  });

  it('a book with nothing worth a card gives none, says so per chapter, and writes nothing', async () => {
    const log: Log = { calls: [] };
    const { runner } = env(log, { nothing: true });
    const run = await runCards(
      { runner, pump: pumpOf(runner), runId: 'r1' },
      INPUT,
      CARD_SETUPS.two,
      'two',
      OPTIONS,
    );
    expect(run.cards).toEqual([]);
    expect(run.report.read.sonnet).toMatchObject({
      extracted: 0,
      nothing: [0, 1],
      notContent: [2],
    });
    expect(log.calls.every((c) => c.schema === 'chapter_facts')).toBe(true);
  });

  it('a reading answer cut off at the length limit: its chapters are read alone, and the cards are the same', async () => {
    const whole = env({ calls: [] });
    const expected = await runCards(
      { runner: whole.runner, pump: pumpOf(whole.runner), runId: 'r1' },
      INPUT,
      CARD_SETUPS.two,
      'two',
      OPTIONS,
    );
    const log: Log = { calls: [] };
    const { runner } = env(log, { cutOff: true });
    const run = await runCards(
      { runner, pump: pumpOf(runner), runId: 'r1' },
      INPUT,
      CARD_SETUPS.two,
      'two',
      OPTIONS,
    );
    expect(run.report.read.sol).toMatchObject({
      extracted: 6,
      facts: 6,
      missedChapters: [1, 2],
      windowsUnusable: 1,
      notContent: [2],
    });
    expect(run.report.read.sonnet).toMatchObject({ missedChapters: [2], windowsUnusable: 0 });
    expect(run.facts).toEqual(expected.facts);
    expect(run.cards).toEqual(expected.cards);
    // The cut-off answer was asked once; Sol then read chapters 1 and 2 alone.
    const sol = log.calls.filter((c) => c.model === MODELS.sol && c.schema === 'chapter_facts');
    expect(sol.filter((c) => c.user.includes('READ THIS:')).length).toBe(2);
    expect(sol.length).toBe(4);
  });
});
