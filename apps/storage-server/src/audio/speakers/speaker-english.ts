/**
 * Who speaks in an English book (docs/design/audiobook-languages.md 7j): the same run as for
 * Japanese (speaker-run.ts), with English prompts and rules for names. Japanese has its own in
 * speaker-run.ts, speaker-merge.ts and speaker-parse.ts, which this file never changes.
 *
 * Names: a title that says which of a family is meant (Mr., Mrs., Miss, Lady…) is part of the
 * name, so Mr. Bennet and Mrs. Bennet are never one person; Dr., Professor and the like are not,
 * nor are the honorifics kept in translations from Japanese (-san, -kun). The model may only
 * join two characters when one's name is part of the other's (Bennet, Elizabeth Bennet) and they
 * aren't of different genders.
 */
import type { MergedCharacter, NameRules } from './speaker-merge';
import type { LlmRequest, RunOptions } from './speaker-run';
import type { SpeakerParagraph } from './speaker-text';

const set = (words: string) => new Set(words.split(/\s+/).filter(Boolean));

/** Titles that say nothing on which of a family is meant. */
const NEUTRAL_TITLES = set(
  `dr doctor prof professor capt captain lt lieutenant sgt sergeant col colonel gen general
   maj major cpl corporal cmdr commander detective inspector officer agent rev reverend father
   brother sister saint st master the`,
);
/** Titles that tell two of a family apart: part of the name. */
const FAMILY_TITLES = set(
  'mr mrs ms miss mister missus lady lord sir madam madame dame king queen prince princess duke duchess count countess baron baroness',
);

const HONORIFIC = /-(?:san|kun|chan|sama|senpai|sempai|sensei|dono|tan|nii|nee)$/;

/** Forms of address that never join two characters. */
const GENERIC = set(
  `he she they him her it man woman boy girl guy lady gentleman kid child baby person stranger
   someone somebody voice father mother dad mom mum daddy mommy mummy papa mama pa ma son daughter
   brother sister uncle aunt auntie grandfather grandmother grandpa grandma husband wife
   sir maam madam miss mister master mistress boss chief captain doctor professor teacher
   king queen prince princess lord majesty highness friend buddy dude dear darling honey sweetheart
   love baby bro sis you soldier guard officer waiter waitress driver nurse servant maid clerk
   old young little big senpai sensei`,
);

const PRONOUNS = set('i me my myself we us our you he she they him her them it');

const NOT_A_NAME = new Set(
  `narrator|the narrator|narration|protagonist|the protagonist|main character|i|me|we|us|you|he|she|they|unknown|unnamed|none|null|n/a|no one|nobody|someone|somebody|everyone|everybody|both|all|crowd|the crowd|author|the author|reader|speaker|unknown speaker|unnamed speaker|listener|the listener`.split(
    '|',
  ),
);

/** A name's words as compared: no case, accents, dots, possessive or honorific. */
function words(name: string): string[] {
  return name
    .normalize('NFKD')
    .replace(/\p{M}/gu, '')
    .replace(/[’‘`]/g, "'")
    .toLowerCase()
    .split(/[\s·・]+/)
    .map((w) =>
      w
        .replace(HONORIFIC, '')
        .replace(/^[^\p{L}\p{N}]+|[^\p{L}\p{N}]+$/gu, '')
        .replace(/'s$/, '')
        .replace(/[.']/g, ''),
    )
    .filter(Boolean);
}

function normalizeName(name: string): string {
  let w = words(name);
  while (w.length > 1 && NEUTRAL_TITLES.has(w[0])) w = w.slice(1);
  return w.join(' ');
}

const isPronoun = (name: string) => {
  const w = words(name);
  return w.length === 1 && PRONOUNS.has(w[0]);
};

/** "the old man", "her mother": only generic words. */
const isGeneric = (name: string) =>
  words(name).every(
    (w) =>
      GENERIC.has(w) || NEUTRAL_TITLES.has(w) || PRONOUNS.has(w) || /^(?:a|an|his|their)$/.test(w),
  );

const nameWords = (c: { name: string; aliases: string[] }) =>
  [c.name, ...c.aliases].filter((n) => !isGeneric(n)).map((n) => normalizeName(n).split(' '));

const NAMES: NameRules = {
  normalizeName,
  sameNameKey: (name) => (isPronoun(name) ? '' : normalizeName(name)),
  isJoiningName: (name) => !!normalizeName(name) && !isGeneric(name),
  isPronoun,
  mayJoin(a, b) {
    if (a.gender && b.gender && a.gender !== b.gender && a.gender !== '不明' && b.gender !== '不明')
      return false;
    // One name's words all inside the other's: "Bennet" is no proof for two titled Bennets.
    const inside = (x: string[], y: string[]) =>
      x.some((w) => w.length > 1 && !FAMILY_TITLES.has(w)) && x.every((w) => y.includes(w));
    const other = nameWords(b);
    return nameWords(a).some((x) => other.some((y) => inside(x, y) || inside(y, x)));
  },
};

/** Whether a character is named in `text`: a whole name, or a word of it that is only a name. */
export function englishNameIsIn(text: string, names: string[]): boolean {
  const around = ` ${words(text).join(' ')} `;
  return names.some((n) => {
    const key = normalizeName(n);
    if (!key) return false;
    if (around.includes(` ${key} `)) return true;
    return key
      .split(' ')
      .some(
        (w) =>
          w.length > 2 &&
          !FAMILY_TITLES.has(w) &&
          !GENERIC.has(w) &&
          !PRONOUNS.has(w) &&
          around.includes(` ${w} `),
      );
  });
}

/** "Unknown interlocutor", "listener": the model couldn't name them, so nobody new. */
const NOBODY_NEW = /^(?:the |an? )?(?:(?:unknown|unnamed) )?(?:interlocutor|listener|speaker)$/i;

/** Any wording for the narrator: "I", "the narrator", "Unnamed Narrator". */
export const isNarrator = (name: string) => /^\s*I\s*$|\bnarrator\b/i.test(name);

/** A paragraph's narration: its text outside the quotes. */
function narrationOf(p: SpeakerParagraph): string {
  let out = '';
  let at = 0;
  for (const q of p.quotes) {
    out += p.text.slice(at, q.start) + ' ';
    at = q.end;
  }
  return out + p.text.slice(at);
}

const I_WORD = /(?:^|[\s—–(])I(?=[\s,'’—–]|$)/u;

/** Whether the narration says "I". */
export function saysI(paragraphs: SpeakerParagraph[]): boolean {
  return paragraphs.some((p) => I_WORD.test(narrationOf(p)));
}

/**
 * Whether `name` can't be the "I" of these paragraphs: a narrator hardly ever calls themself by
 * name, so "I looked at Ishmael" is told by someone else. Measured on six novels (2026-12-25):
 * Ishmael is named in 38 of 366 such paragraphs, the real narrator Hikigaya in 3 of 820.
 */
export function isToldOf(paragraphs: SpeakerParagraph[], name: string): boolean {
  const key = normalizeName(name);
  const first = key.split(' ').find((w) => !FAMILY_TITLES.has(w) && !GENERIC.has(w));
  if (!first) return false;
  let says = 0;
  let named = 0;
  for (const p of paragraphs) {
    const text = narrationOf(p);
    if (!I_WORD.test(text)) continue;
    says++;
    if (words(text).includes(first)) named++;
  }
  return named >= 3 && named >= says * 0.05;
}

/** A name as the model wrote it, without a note in brackets or after a comma. */
function cleanName(raw: string): string | null {
  const s = raw
    .replace(/[\u200B-\u200D\u2060\uFEFF]/gu, '')
    .split(/[([{<※,;:|\n]/u)[0]
    .replace(/^["'“‘\s]+|["'”’\s]+$/gu, '')
    .replace(/\s+/gu, ' ')
    .trim();
  // "Unnamed Narrator", "Ishmael's Narrator": the narrator is one character, not one per wording.
  if (
    !s ||
    NOT_A_NAME.has(s.toLowerCase()) ||
    NOBODY_NEW.test(s) ||
    isNarrator(s) ||
    !/[\p{L}\p{N}]/u.test(s)
  )
    return null;
  return s;
}

const SYSTEM =
  'You read English novels closely and are an expert at telling the characters apart and finding who says each line of dialogue.';

const messages = (lines: string[]): LlmRequest['messages'] => [
  { role: 'system', content: SYSTEM },
  { role: 'user', content: lines.join('\n') },
];

const GENDER_WORD = { 男: 'male', 女: 'female', 不明: '' } as const;

function characterLine(c: MergedCharacter, note = ''): string {
  const aliases = c.aliases.slice(0, 6);
  return (
    `C${c.id} ${c.name}` +
    (aliases.length ? ` (also: ${aliases.join(', ')})` : '') +
    (GENDER_WORD[c.gender] ? `, ${GENDER_WORD[c.gender]}` : '') +
    note
  );
}

/** A paragraph with its quotes marked (`[Q12] “…”`) or labelled (`“…” [C3]`). */
function marked(p: SpeakerParagraph, label?: (quote: number) => string): string {
  let out = '';
  let at = 0;
  for (const q of p.quotes) {
    out += p.text.slice(at, q.start);
    if (label) out += p.text.slice(q.start, q.end) + ` [${label(q.quote)}]`;
    else out += `[Q${q.quote}] ` + p.text.slice(q.start, q.end);
    at = q.end;
  }
  return (out + p.text.slice(at)).trim();
}

const NAME = { type: 'string', minLength: 1, maxLength: 40 };

const CHARACTER_SCHEMA = {
  type: 'object',
  properties: {
    characters: {
      type: 'array',
      maxItems: 40,
      items: {
        type: 'object',
        properties: {
          name: NAME,
          aliases: { type: 'array', maxItems: 8, items: NAME },
          gender: { enum: ['male', 'female', 'unknown'] },
        },
        required: ['name', 'aliases', 'gender'],
      },
    },
    narrator: {
      type: 'object',
      properties: {
        firstPerson: { type: 'boolean' },
        name: { anyOf: [NAME, { type: 'null' }] },
      },
      required: ['firstPerson', 'name'],
    },
  },
  required: ['characters', 'narrator'],
};

export const ENGLISH_SPEAKERS = {
  /** Raised when the prompts or the windows below change; apart from Japanese's numbers. */
  version: 103,
  /** A letter says less than a kana: longer windows, about as many tokens. */
  options: { charWindow: 20000, speakerWindow: 6000, contextChars: 3000 } as Partial<RunOptions>,
  nameLength: 40,
  /** The character of a first-person narrator without a name. */
  unnamedNarrator: 'Narrator',
  names: NAMES,
  cleanName,
  marked,

  characterRequest(seq: number, window: number, known: string[], text: string): LlmRequest {
    return {
      seq,
      stage: 'characters',
      window,
      messages: messages([
        'Below is part of a novel. List every character who speaks a line of dialogue in this part, and every character who is spoken to.',
        '- name: the name the text uses most for them. Keep Mr., Mrs., Miss, Lady and the like when the text always uses them.',
        '- aliases: other names in the text that mean only this character (full name, surname, nickname, false name). No descriptions such as "the girl", and nothing that could also mean someone else.',
        '- gender: male / female / unknown',
        'Give a character without a name a role, such as "Receptionist", "Old man" or "Soldier".',
        'narrator: whose thoughts and senses the narration (the text outside the dialogue) follows. name is that character\'s name, or null when it isn\'t clear. firstPerson is true when the narration itself says "I", false when it is in the third person.',
        ...(known.length
          ? [
              `Characters known already (use the same name for the same character): ${known.join(', ')}`,
            ]
          : []),
        '',
        'Text:',
        text,
      ]),
      jsonSchema: CHARACTER_SCHEMA,
      nPredict: 3000,
      nProbs: 0,
    };
  },

  groupRequest(seq: number, list: MergedCharacter[]): LlmRequest {
    const ids = list.map((c) => `C${c.id}`);
    return {
      seq,
      stage: 'groups',
      window: 0,
      messages: messages([
        'Below is the list of characters of a novel. If the same character is listed more than once under different names, give each such group of ids.',
        'Common cases: only a first name or only a surname, and the full name (Holmes and Sherlock Holmes); a real name and a nickname or false name.',
        'Do not group different people: brothers and sisters, parents and children, husband and wife, or others with the same surname. If nobody is listed twice, give an empty list.',
        '',
        ...list.map((c) => characterLine(c, c.narrator ? ' (the narrator, "I")' : '')),
      ]),
      jsonSchema: {
        type: 'object',
        properties: {
          same: {
            type: 'array',
            maxItems: 30,
            items: {
              type: 'array',
              minItems: 2,
              maxItems: 6,
              items: ids.length ? { enum: ids } : { type: 'string' },
            },
          },
        },
        required: ['same'],
      },
      nPredict: 1000,
      nProbs: 0,
    };
  },

  speakerMessages(
    listed: MergedCharacter[],
    narrator: number | null,
    before: string[],
    text: string[],
  ): LlmRequest['messages'] {
    return messages([
      'Read this part of a novel and say who speaks each quote marked [Q number].',
      '',
      'Characters:',
      ...listed.map((c) => characterLine(c)),
      ...(narrator !== null
        ? ['', `The narration is in the first person: "I" is C${narrator}.`]
        : []),
      '',
      'How to answer: one line per quote, "Qnumber=character id". For a character who isn\'t in the list, "Qnumber=+name". When it can\'t be told, several people speak at once, or it is a crowd or an animal, "Qnumber=?".',
      'Decide from the narration around the quote ("she said", "asked Tom"), who is addressed by name, the way they talk, and the turns of the conversation. Two quotes in one paragraph usually have the same speaker. A name inside a quote is usually the person spoken to, not the speaker.',
      ...(before.length
        ? [
            '',
            'The text just before (for reference; the speaker follows each quote in brackets):',
            ...before,
          ]
        : []),
      '',
      'Text:',
      ...text,
    ]);
  },
};
