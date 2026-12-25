/** Who speaks in an English book (docs/design/audiobook-languages.md 7j). */
import { describe, expect, it } from 'vitest';
import { ENGLISH_SPEAKERS, englishNameIsIn } from '../src/audio/speakers/speaker-english';
import { CharacterMerger, type Gender } from '../src/audio/speakers/speaker-merge';
import { SpeakerRun, type LlmAnswer } from '../src/audio/speakers/speaker-run';
import { speakerBook } from '../src/audio/speakers/speaker-text';
import type { BookScript } from '../src/audio/book-script';

const merger = () => new CharacterMerger([], ENGLISH_SPEAKERS.names);
const found = (name: string, gender: Gender = '不明', aliases: string[] = []) => ({
  name,
  aliases,
  firstPerson: [],
  gender,
  window: 0,
});

describe('names in English', () => {
  it('keeps a family apart and joins one person’s names', () => {
    const m = merger();
    const mr = m.add(found('Mr. Bennet', '男'));
    const mrs = m.add(found('Mrs. Bennet', '女'));
    const jane = m.add(found('Jane Bennet', '女'));
    const lizzy = m.add(found('Elizabeth Bennet', '女', ['Lizzy']));
    expect(new Set([mr, mrs, jane, lizzy]).size).toBe(4);
    expect(m.add(found('Lizzy'))).toBe(lizzy);
    expect(m.add(found('ELIZABETH BENNET'))).toBe(lizzy);
    // The model's groups: never husband and wife, or two sisters.
    m.applyGroups([[mr!, mrs!, jane!, lizzy!]]);
    expect(m.characters()).toHaveLength(4);
  });

  it('joins a first name with the full name when the model says so', () => {
    const m = merger();
    const a = m.add(found('Holmes', '男'));
    const b = m.add(found('Sherlock Holmes', '男'));
    expect(a).not.toBe(b);
    m.applyGroups([[a!, b!]]);
    expect(m.characters()).toHaveLength(1);
  });

  it('reads Dr. and -san as no part of the name', () => {
    const m = merger();
    expect(m.add(found('Dr. Watson'))).toBe(m.add(found('Watson')));
    expect(m.add(found('Yukinoshita-san'))).toBe(m.add(found('Yukinoshita')));
    expect(m.add(found('Jūkichi'))).toBe(m.add(found('Jukichi')));
  });

  it('cleans what the model writes, keeping the title’s dot', () => {
    expect(ENGLISH_SPEAKERS.cleanName('Mrs. Bennet (his wife)')).toBe('Mrs. Bennet');
    expect(ENGLISH_SPEAKERS.cleanName('O’Brien, the captain')).toBe('O’Brien');
    for (const s of ['the narrator', 'I', 'Everyone', ' '])
      expect(ENGLISH_SPEAKERS.cleanName(s)).toBeNull();
  });

  it('finds a name near a quote by whole words', () => {
    expect(englishNameIsIn('said Elizabeth, laughing', ['Elizabeth Bennet'])).toBe(true);
    expect(englishNameIsIn('Mr. Bennet’s reply', ['Mr. Bennet'])).toBe(true);
    expect(englishNameIsIn('the art of war', ['Art Leywin'])).toBe(true);
    expect(englishNameIsIn('she started', ['Art'])).toBe(false);
    expect(englishNameIsIn('said the old man', ['Mr. Man'])).toBe(false);
  });
});

/** Two sentences, two quotes; `I` tells it. */
const script = {
  version: 1,
  characters: 60,
  chapters: [
    {
      index: 0,
      title: 'One',
      startCharacter: 0,
      characters: 60,
      sentences: [
        { text: 'I looked up.', position: 0, paragraphEnd: false },
        {
          text: '“Who is it?” I asked.',
          position: 10,
          paragraphEnd: true,
          parts: [{ start: 0, end: 12, quote: 1 }],
        },
        {
          text: '“Only me,” said Ishmael.',
          position: 30,
          paragraphEnd: true,
          parts: [{ start: 0, end: 10, quote: 2 }],
        },
      ],
    },
  ],
} as unknown as BookScript;

describe('a run over an English book', () => {
  it('puts a space between sentences', () => {
    const [p] = speakerBook(script, 'en').paragraphs;
    expect(p.text).toBe('I looked up. “Who is it?” I asked.');
    expect(p.text.slice(p.quotes[0].start, p.quotes[0].end)).toBe('“Who is it?”');
    expect(speakerBook(script).paragraphs[0].text).toBe('I looked up.“Who is it?” I asked.');
  });

  it('gives an "I" the book never names their own quotes', () => {
    const run = new SpeakerRun(speakerBook(script, 'en'), [], {}, 'en');
    const answers = new Map<number, LlmAnswer>();
    const reply = [
      JSON.stringify({
        characters: [{ name: 'Ishmael', aliases: [], gender: 'male' }],
        narrator: { firstPerson: true, name: null },
      }),
      JSON.stringify({ same: [] }),
    ];
    for (const [seq, content] of reply.entries()) {
      expect(run.next(answers).request!.seq).toBe(seq);
      answers.set(seq, { content });
    }
    const ask = run.next(answers).request!;
    const text = ask.messages[1].content;
    expect(text).toContain('C2 Narrator');
    expect(text).toContain('"I" is C2');
    expect(text).not.toMatch(/[\u3040-\u30ff\u4e00-\u9fff]/);
    answers.set(2, { content: 'Q1=C2\nQ2=C1\n' });
    const r = run.result(answers);
    const name = (id: number | null) => r.characters.find((c) => c.id === id)?.name;
    expect(r.quotes.map((q) => name(q.character))).toEqual(['Narrator', 'Ishmael']);
    expect(r.characters.find((c) => c.narrator)?.name).toBe('Narrator');
  });
});
