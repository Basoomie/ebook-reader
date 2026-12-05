/**
 * English books part C: people's names in an English EPUB (stage 2 for English).
 *
 * The decided form (Q6 (a)): "First Last", sorted "Last, First". What part B measured on the
 * labeled books' files (english-library-b-stop2.md section 2): the OPF's creators are often
 * "Last, First", sometimes several people in one field ("A;B;C", "Last, First, Last, First"),
 * sometimes with a degree, a title ("Sir"), a second spelling in brackets, a web address, or a
 * translator or editor with no role. Nothing here knows any one book.
 *
 * Pure functions.
 */
import { cipRecords, type CipRecord, type CipRole } from './cip';
import { nameKeyEn, normEn, tidySpaces } from './text';

/** A degree or post-nominal that is no part of a name. */
const DEGREE = String.raw`(?:M\.?\s?D|Ph\.?\s?D|D\.?\s?Phil|M\.?\s?B\.?\s?A|M\.?\s?A|M\.?\s?Sc?|B\.?\s?A|B\.?\s?Sc?|D\.?\s?D\.?\s?S|R\.?\s?N|J\.?\s?D|Ed\.?\s?D|Psy\.?\s?D|L\.?\s?C\.?\s?S\.?\s?W|C\.?\s?F\.?\s?A|C\.?\s?P\.?\s?A|O\.?\s?B\.?\s?E|M\.?\s?B\.?\s?E|F\.?\s?R\.?\s?S)\.?`;
const DEGREES_END = new RegExp(String.raw`(?:\s*,\s*|\s+)${DEGREE}(?=\s*(?:,|;|$))`, 'gi');
const DEGREE_ONLY = new RegExp(String.raw`^(?:${DEGREE}\s*,?\s*)+$`, 'i');
/** A suffix that belongs to the name ("Frederick P. Brooks Jr."). */
const SUFFIX = /^(?:jr|sr|ii|iii|iv)\.?$/i;
/** A title before a name; never "Mr."/"Mrs." (pen names keep theirs), and never before one word ("Dr. Seuss"). */
const HONORIFIC = /^(?:sir|dame|dr|prof|professor|rev|reverend)\.?\s+(?=\S+\s+\S)/i;
/** A note about what the person did, in brackets after the name. */
const ROLE_NOTE =
  /\s*[([](?:translated|translator|translation|edited|editor|ed\.|foreword|introduction|intro\.|illustrated|illustrator|afterword|preface|contributor|narrator|adapter|compiler)[^)\]]*[)\]]/gi;

/** A creator that is no person: a degree alone, a web address, "Unknown". */
export function notAPerson(name: string): boolean {
  const n = tidySpaces(name);
  if (n === '') return true;
  if (DEGREE_ONLY.test(n)) return true;
  if (/^(?:unknown|unknown author|anonymous author|various|n\/?a|none|author)$/i.test(n))
    return true;
  if (/^\S+\.(?:com|net|org|info|cn|ru|io|co|me|us|uk)$/i.test(n)) return true;
  if (/^https?:\/\//i.test(n)) return true;
  return false;
}

/** A company or seller rather than a person ("OverDrive, Inc"). */
export function looksLikeCompanyEn(name: string): boolean {
  return /\b(?:inc|llc|ltd|gmbh|corp|corporation|company|publishing|publishers|publications|press|books|media|library|editions|verlag|group|foundation|institute|university|society|association|staff|editors)\.?$/i.test(
    tidySpaces(name),
  );
}

const SMALL = new Set(
  'de del della der den di da dos das du la le van von y e bin ibn al ter ten zu'.split(' '),
);

/** "SØREN KIERKEGAARD" → "Søren Kierkegaard" (only a name written wholly in capitals). */
function unshout(name: string): string {
  const letters = name.replace(/[^\p{L}]/gu, '');
  if (letters.length < 4 || name !== name.toUpperCase() || name === name.toLowerCase()) return name;
  return name
    .split(' ')
    .map((w, i) => {
      // Initials and Roman numerals stay ("J.R.R.", "III").
      if (/^(?:\p{Lu}\.)+$/u.test(w) || /^(?:II|III|IV)$/.test(w)) return w;
      const low = w.toLowerCase();
      if (i > 0 && SMALL.has(low)) return low;
      return low.replace(/(^|[-'’.])(\p{L})/gu, (_m, a: string, b: string) => a + b.toUpperCase());
    })
    .join(' ');
}

/**
 * One person's name in the decided form. "Currey, Mason" → "Mason Currey"; "Ian Kerner, Ph.D." →
 * "Ian Kerner"; "Sir Richard Branson" → "Richard Branson"; "Simon Sinek [Sinek, Simon]" → "Simon
 * Sinek". A name that isn't inverted is kept as written (the file's order is the only evidence:
 * "Natsume Soseki" stays).
 */
export function personName(raw: string | null | undefined): string {
  let s = tidySpaces(raw);
  // A second spelling or the sort form in brackets after the name.
  s = s.replace(/\s*\[[^\]]*\]\s*$/g, '').replace(/\s*\[[^\]]*$/g, '');
  s = s.replace(ROLE_NOTE, '');
  s = s.replace(DEGREES_END, '');
  s = tidySpaces(s.replace(/^[,;\s]+|[,;\s]+$/g, ''));
  while (HONORIFIC.test(s)) s = s.replace(HONORIFIC, '');
  const parts = s.split(',').map((x) => tidySpaces(x));
  if (parts.length === 2 && parts[0] !== '' && parts[1] !== '' && !SUFFIX.test(parts[1])) {
    s = `${parts[1]} ${parts[0]}`;
  } else if (parts.length === 3 && SUFFIX.test(parts[2]) && parts[0] !== '' && parts[1] !== '') {
    // "Brooks, Frederick P., Jr."
    s = `${parts[1]} ${parts[0]} ${parts[2]}`;
  } else if (parts.length === 2 && SUFFIX.test(parts[1])) {
    s = `${parts[0]} ${parts[1]}`;
  }
  s = tidySpaces(s.replace(/\(\s*\)/g, ''));
  s = s.replace(/\s+\.$/, '');
  return unshout(s);
}

/** "First Last" → "Last, First" (a single name stays; "Jr." after the given names). */
export function sortNameEn(name: string): string {
  const n = tidySpaces(name);
  const words = n.split(' ');
  if (words.length < 2) return n;
  let suffix = '';
  if (SUFFIX.test(words[words.length - 1]) && words.length > 2) suffix = ` ${words.pop()!}`;
  let last = words.pop()!;
  // A particle written in lower case stays with the surname ("von Neumann, John").
  while (words.length > 1 && SMALL.has(words[words.length - 1])) last = `${words.pop()!} ${last}`;
  return `${last}, ${words.join(' ')}${suffix}`;
}

/**
 * What a bracketed note after a name says the person did ("(FRW)", "(ed.)", "(Translator)"):
 * MARC relator codes and the usual words. Null for a note that is no role.
 */
function noteCredit(note: string): Credit | null {
  const k = normEn(note);
  if (/^(?:aut|author)$/.test(k)) return 'author';
  if (/^(?:trl|tr|trans|translated|translator|translation)\b/.test(k)) return 'translator';
  if (/^(?:edt|ed|eds|edited|editor|editors)\b/.test(k)) return 'editor';
  if (/^(?:ill|illus|illustrated|illustrator|illustrations)\b/.test(k)) return 'illustrator';
  if (
    /^(?:frw|aui|aft|ctb|nrt|com|pref|intro|foreword|introduction|afterword|preface|contributor|narrator|adapter|compiler)\b/.test(
      k,
    )
  )
    return 'other';
  return null;
}

/** A role note in brackets after a name, kept as a mark through the split ("⟦editor⟧"). */
const NOTE_IN_BRACKETS = /\s*[([]([^()[\]]{1,40})[)\]]/g;
const NOTE_MARK = /\s*⟦(\w+)⟧/;

/**
 * The people one creator field names (a field may hold several), each with the role a note
 * after the name gives it ("Hof, Wim; Epel, Elissa (FRW)": Elissa Epel wrote the foreword).
 */
export function splitPeopleWithRoles(
  raw: string | null | undefined,
): { name: string; note: Credit | null }[] {
  let s = tidySpaces(raw);
  if (s === '') return [];
  s = s.replace(/\s*\[[^\]]*\]/g, '');
  s = s.replace(NOTE_IN_BRACKETS, (m: string, inner: string) => {
    const credit = noteCredit(inner);
    return credit ? ` ⟦${credit}⟧` : m;
  });
  s = s.replace(ROLE_NOTE, '');
  const out: { name: string; note: Credit | null }[] = [];
  for (const chunk of s.split(/\s*(?:;|&|\/|\band\b|\bwith\b)\s*/i)) {
    const mark = NOTE_MARK.exec(chunk);
    const note = mark ? (mark[1] as Credit) : null;
    const plain = mark ? chunk.replace(NOTE_MARK, '') : chunk;
    for (const name of splitChunk(plain)) out.push({ name, note });
  }
  return out;
}

/** The people one creator field names (a field may hold several). */
export function splitPeople(raw: string | null | undefined): string[] {
  return splitPeopleWithRoles(raw).map((p) => p.name);
}

/** The people of one part of a creator field (between ";", "&", "and"…). */
function splitChunk(chunk: string): string[] {
  const out: string[] = [];
  const part = tidySpaces(chunk.replace(DEGREES_END, '').replace(/^[,\s]+|[,\s]+$/g, ''));
  if (part !== '') {
    const pieces = part
      .split(',')
      .map((x) => tidySpaces(x))
      .filter((x) => x !== '');
    const suffixes = pieces.filter((x) => SUFFIX.test(x)).length;
    // "Campbell II, Thomas M." is one person written surname first.
    const suffixedSurname = pieces.some(
      (x) => SUFFIX.test(x.split(' ').pop()!) && x.split(' ').length >= 2,
    );
    if (
      pieces.length > 1 &&
      suffixes === 0 &&
      !suffixedSurname &&
      pieces.every((x) => x.split(' ').length >= 2)
    ) {
      // "Taylor Larimore, Mel Lindauer, Michael LeBoeuf"
      out.push(...pieces);
    } else if (pieces.length > 2 && pieces.length % 2 === 0 && suffixes === 0) {
      // "Bogle, John C., Larimore, Taylor"
      for (let k = 0; k < pieces.length; k += 2) out.push(`${pieces[k]}, ${pieces[k + 1]}`);
    } else out.push(part);
  }
  return out;
}

export interface EnCreator {
  name: string;
  /** MARC relator code, or null when the file gives none. */
  role: string | null;
  fileAs?: string | null;
}

/** What a book's own front pages say a person did. */
export type Credit = 'author' | 'translator' | 'editor' | 'illustrator' | 'other';

/** Credit words, as they stand in the compared text (accents and case off, punctuation spaces). */
const CREDIT_WORDS: [Credit, RegExp][] = [
  ['translator', /^(?:translat\w+)$/],
  ['illustrator', /^(?:illustrat\w+|artwork|artist|art|drawings|pictures|photographs)$/],
  ['editor', /^(?:edited|editor|editors|editorial|compiled|selected|abridged|adapted|revised)$/],
  [
    'other',
    /^(?:introduc\w+|foreword|preface|afterword|narrated|narrator|designed|design|lettering|typeset\w*|proofread\w*|contribut\w+|commentary|annotat\w+|notes|guide)$/,
  ],
  ['author', /^(?:written|author|authors|story)$/],
];
/** Words that may stand between a credit word and "by" ("Translated with an Introduction by"). */
const FILLER = new Set(
  'and with an a the new by introduction notes note foreword commentary afterword preface from into of in for on english japanese german greek latin french russian chinese spanish italian original cover study copyright c material text'.split(
    ' ',
  ),
);

function escapeRe(s: string): string {
  return s.replace(/[.*+?^$()|[\]\\{}]/g, '\\$&');
}

/** A pattern that matches the name however its spaces, dots and accents are written. */
function namePattern(name: string): RegExp | null {
  const words = normEn(name)
    .split(' ')
    .filter((w) => w !== '');
  if (words.length === 0) return null;
  return new RegExp(`(?:^| )${words.map(escapeRe).join(' ?')}(?= |$)`);
}

/** The credits the words before a name give it: the run of credit and filler words that ends there. */
function creditsBefore(before: string): Set<Credit> | null {
  const words = before.split(' ').filter((w) => w !== '');
  const out = new Set<Credit>();
  let i = words.length - 1;
  // "Illustrator: Nokito" has no "by"; every other form ends in it.
  const byForm = words[i] === 'by';
  for (; i >= 0 && words.length - 1 - i < 12; i--) {
    const w = words[i];
    const credit = CREDIT_WORDS.find(([, re]) => re.test(w))?.[0];
    if (credit) out.add(credit);
    else if (!FILLER.has(w)) break;
    if (!byForm && credit) break;
  }
  return out.size > 0 ? out : null;
}

/** A credit stands on a short line (a title page, a copyright page): running text only mentions people. */
const CREDIT_LINE_WORDS = 30;
/** Words after a name that leave the line the name's own ("Ian Kerner, Ph.D."). */
const AFTER_BARE = new Set([
  'jr',
  'sr',
  'ii',
  'iii',
  'iv',
  'phd',
  'ph',
  'd',
  'md',
  'm',
  'mba',
  'ma',
  'ms',
]);

/**
 * What the book's front pages credit the person with ("Translated by Robin Hard", "Illustrator:
 * Nokito", "Edited and with an introduction by …"; the name may stand on the line after the
 * credit). The text is compared with accents and case off. "by NAME" is an author's credit only
 * where it stands alone ("by", "written by") or after the book's own title; the name on a line of
 * its own is "bare" (a title page). A copyright line credits nobody: translators and editors
 * hold the copyright of their own editions.
 */
export function creditsOf(
  pages: readonly string[],
  name: string,
  titleKey = '',
): Set<Credit | 'bare'> {
  const out = new Set<Credit | 'bare'>();
  const pat = namePattern(name);
  if (!pat) return out;
  for (const page of pages) {
    const lines = page.split('\n').map((l) => normEn(l));
    for (let i = 0; i < lines.length; i++) {
      const line = lines[i];
      const m = pat.exec(line);
      if (!m) continue;
      if (line.split(' ').length > CREDIT_LINE_WORDS) continue;
      // A cataloging record's "Names:" line is read apart (cipRolesOf).
      if (/^names? /.test(line)) continue;
      const before = line.slice(0, m.index).trim();
      const after = line.slice(m.index + m[0].length).trim();
      if (before === '') {
        // The credit may be the line before ("TRANSLATED BY" / "ROBERT FAGLES").
        let k = i - 1;
        while (k >= 0 && lines[k] === '') k--;
        const prev = k >= 0 ? lines[k] : '';
        const c = creditsBefore(prev);
        if (c && (/(?:^| )by$/.test(prev) || prev.split(' ').length <= 3)) {
          for (const x of c) out.add(x);
        } else if (after.split(' ').every((w) => w === '' || AFTER_BARE.has(w))) out.add('bare');
        continue;
      }
      const c = creditsBefore(before);
      if (c) for (const x of c) out.add(x);
      else if (
        /^(?:(?:written|text|story|words|a novel|novel|stories|poems|essays) )?by$/.test(before)
      )
        out.add('author');
      else if (titleKey !== '' && before.endsWith(`${titleKey} by`)) out.add('author');
    }
  }
  return out;
}

// ------------------------------------------------------------ the name as the book prints it

interface Token {
  raw: string;
  key: string;
}

/** A line's words with their compare keys ("Kübler-Ross," → "kublerross"). */
function tokensOf(line: string): Token[] {
  return tidySpaces(line)
    .split(' ')
    .map((raw) => ({ raw, key: normEn(raw).replace(/ /g, '') }))
    .filter((t) => t.key !== '');
}

const SUFFIX_KEYS = new Set(['jr', 'sr']);
const AFTER_NAME = new Set([
  'jr',
  'sr',
  'ii',
  'iii',
  'iv',
  'phd',
  'ph',
  'd',
  'md',
  'm',
  'mba',
  'ma',
  'ms',
]);

/** One letter added, lost or changed, or two neighbours swapped. */
function editDistanceOne(a: string, b: string): boolean {
  if (a === b || Math.abs(a.length - b.length) > 1) return false;
  let i = 0;
  while (i < a.length && i < b.length && a[i] === b[i]) i++;
  let x = a.length - 1;
  let y = b.length - 1;
  while (x >= i && y >= i && a[x] === b[y]) {
    x--;
    y--;
  }
  if (x - i + 1 <= 1 && y - i + 1 <= 1) return true;
  // Two neighbouring letters swapped ("Kenworhty").
  return x === y && x - i === 1 && a[i] === b[i + 1] && a[i + 1] === b[i];
}

const cleanToken = (raw: string, last: boolean) =>
  raw.replace(/^[[("“‘'*]+/, '').replace(last ? /[\])"”’'*,;:.]+$/ : /[\])"”’'*,;:]+$/, '');

export interface PrintedName {
  name: string;
  /** How the pages print it: on a line of its own, or after "by". */
  how: 'bare' | 'by';
}

/**
 * How the book's own title page prints a person's name, when it prints it fuller than the file
 * does ("John Sonmez" in the file, "John Z. Sonmez" on the title page), joined ("Turtle Me" →
 * "TurtleMe") or with one letter the file lost ("George Orwel" → "George Orwell"). Only a line
 * that is the name alone counts: a copyright line or a "by …" credit gives the legal name
 * ("© 2018 by Dave L. Ramsey III"), not the name the author writes under. With `shorter`, a
 * form without the middle names is taken too (for a name that comes from the source file's
 * name, never the file's own). Null when the pages print the name as the file has it, or not
 * at all.
 */
export function printedName(
  pages: readonly string[],
  name: string,
  shorter = false,
): PrintedName | null {
  const want = tokensOf(name);
  if (want.length === 0) return null;
  const wantKey = want.map((t) => t.key).join(' ');
  const first = want[0].key;
  const last = want[want.length - 1].key;
  const middles = want.slice(1, -1).map((t) => t.key);
  let typo: PrintedName | null = null;
  // The joined form ("TurtleMe") only for a name the pages never print as the file has it: a
  // web address's handle ("MJDeMarco" beside "by MJ DeMarco") is no spelling of the name.
  const joinedOk = want.length >= 2 && !pagesName(pages, name);
  for (const page of pages) {
    for (const line of page.split('\n')) {
      const toks = tokensOf(line);
      if (toks.length === 0) continue;
      // The joined form on a line of its own.
      if (joinedOk && toks.length <= 2) {
        const hit = toks.find((t) => t.key === want.map((w) => w.key).join(''));
        if (hit && toks.every((t) => t.key === hit.key))
          return { name: unshout(cleanToken(hit.raw, true)), how: 'bare' };
      }
      for (let i = 0; i < toks.length; i++) {
        if (toks[i].key !== first) continue;
        for (let j = want.length === 1 ? i : i + 1; j <= Math.min(toks.length - 1, i + 3); j++) {
          if (toks[j].key !== last) continue;
          const mid = toks.slice(i + 1, j);
          if (!mid.every((t) => /^\p{Lu}/u.test(cleanToken(t.raw, false)))) continue;
          const after = toks.slice(j + 1);
          const bare = i === 0 && after.length <= 3 && after.every((t) => AFTER_NAME.has(t.key));
          if (!bare) continue;
          const formKey = toks
            .slice(i, j + 1)
            .map((t) => t.key)
            .join(' ');
          if (formKey === wantKey) {
            // Printed as the file has it on a line of its own: that settles it.
            return null;
          }
          const midKeys = mid.map((t) => t.key);
          const fuller =
            middles.every((m) => midKeys.some((k) => k[0] === m[0])) &&
            midKeys.length > middles.length;
          const less = shorter && midKeys.length === 0 && middles.length > 0;
          if (!fuller && !less) continue;
          const form: PrintedName = {
            name: unshout(
              toks
                .slice(i, j + 1)
                .map((t, k) => cleanToken(t.raw, k === j - i && !/^\p{Lu}\.$/u.test(t.raw)))
                .join(' '),
            ),
            how: 'bare',
          };
          return form;
        }
      }
      // One letter off, on a line that is a name alone.
      if (want.length >= 2 && toks.length === want.length && !typo) {
        let off = 0;
        let ok = true;
        toks.forEach((t, k) => {
          if (t.key === want[k].key) return;
          if (t.key.length >= 5 && editDistanceOne(t.key, want[k].key)) off++;
          else ok = false;
        });
        if (ok && off === 1)
          typo = {
            name: unshout(toks.map((t, k) => cleanToken(t.raw, k === toks.length - 1)).join(' ')),
            how: 'bare',
          };
      }
    }
  }
  // A lost letter only when the pages never print the name as the file has it.
  return pagesName(pages, name) ? null : typo;
}

/** "Jr." or "Sr." where the pages print it after the name and the file left it out. */
export function printedSuffix(pages: readonly string[], name: string): string | null {
  const want = tokensOf(name);
  if (want.length < 2 || SUFFIX_KEYS.has(want[want.length - 1].key)) return null;
  const key = want.map((t) => t.key).join(' ');
  for (const page of pages) {
    for (const line of page.split('\n')) {
      const text = tokensOf(line)
        .map((t) => t.key)
        .join(' ');
      const at = text.indexOf(`${key} `);
      if (at < 0 || (at > 0 && text[at - 1] !== ' ')) continue;
      const next = text.slice(at + key.length + 1).split(' ')[0];
      if (SUFFIX_KEYS.has(next)) return next === 'jr' ? 'Jr.' : 'Sr.';
    }
  }
  return null;
}

/** A name with a letter lost in conversion ("Edwin Lef?vre"): the word as the pages print it. */
export function repairGarbled(pages: readonly string[], name: string): string {
  if (!/[?\uFFFD]/.test(name)) return name;
  return name
    .split(' ')
    .map((word) => {
      if (!/[?\uFFFD]/.test(word)) return word;
      const core = word.replace(/^[^\p{L}?\uFFFD]+|[^\p{L}?\uFFFD]+$/gu, '');
      if (core.replace(/[?\uFFFD]/g, '').length < 3) return word;
      const re = new RegExp(
        `^${core
          .split(/[?\uFFFD]/)
          .map(escapeRe)
          .join('\\p{L}')}$`,
        'iu',
      );
      for (const page of pages) {
        for (const tok of page.split(/[\s,;:()[\]"“”]+/)) {
          const t = tok.replace(/^[^\p{L}]+|[^\p{L}]+$/gu, '');
          if (re.test(t))
            return word.replace(
              core,
              unshout(t) === t ? t : t.charAt(0) + t.slice(1).toLowerCase(),
            );
        }
      }
      return word;
    })
    .join(' ');
}

/** Whether two names are one person's: the same first and last word (middle names aside). */
/** Two names of the same shape that differ by one letter in one word ("Kenworhty", "Kenworthy"). */
export function oneLetterApart(a: string, b: string): boolean {
  const x = tokensOf(a);
  const y = tokensOf(b);
  if (x.length !== y.length || x.length < 2) return false;
  let off = 0;
  for (let k = 0; k < x.length; k++) {
    if (x[k].key === y[k].key) continue;
    if (x[k].key.length < 5 || !editDistanceOne(x[k].key, y[k].key)) return false;
    off++;
  }
  return off === 1;
}

export function samePerson(a: string, b: string): boolean {
  const x = tokensOf(a);
  const y = tokensOf(b);
  if (x.length === 0 || y.length === 0) return false;
  if (nameKeyEn(a) === nameKeyEn(b)) return true;
  if (x.length < 2 || y.length < 2) return false;
  return x[0].key === y[0].key && x[x.length - 1].key === y[y.length - 1].key;
}

/** What the book's cataloging record says the person did. */
export function cipRolesOf(records: readonly CipRecord[], name: string): CipRole[] {
  const out: CipRole[] = [];
  for (const r of records) {
    for (const p of r.people) {
      if (!samePerson(personName(p.inverted), name)) continue;
      for (const role of p.roles) if (!out.includes(role)) out.push(role);
    }
  }
  return out;
}

/** Whether the pages name the person anywhere (first and last name together on a line). */
export function pagesName(pages: readonly string[], name: string): boolean {
  const want = tokensOf(name);
  if (want.length === 0) return false;
  const first = want[0].key;
  const last = want[want.length - 1].key;
  for (const page of pages) {
    for (const line of page.split('\n')) {
      const keys = tokensOf(line).map((t) => t.key);
      for (let i = 0; i < keys.length; i++) {
        if (keys[i] !== first) continue;
        if (want.length === 1) return true;
        for (let j = i + 1; j <= Math.min(keys.length - 1, i + 3); j++)
          if (keys[j] === last) return true;
      }
      // "Last, First" (a cataloging record).
      for (let i = 0; i + 1 < keys.length; i++)
        if (keys[i] === last && keys[i + 1] === first) return true;
    }
  }
  return false;
}

export interface PeopleDecision {
  authors: string[];
  illustrators: string[];
  /** People the file lists whom the book's own pages credit with something else. */
  dropped: { name: string; credit: Credit }[];
  /** Why the result isn't sure (review), or null. */
  problem: string | null;
}

/** The parts of a title written "A - B" ("1954 Ray Bradbury - Fahrenheit 451"). */
export function dashParts(title: string | null | undefined): string[] {
  return tidySpaces(title)
    .split(/\s+[-–—]\s+/)
    .map((x) => tidySpaces(x))
    .filter((x) => x !== '');
}

/**
 * The authors of a book from its file's creators and its front pages.
 *
 * Every creator with the author's role (or none) is split into people and written "First Last".
 * A person is left out only on the book's own words: its front pages credit them as translator,
 * editor, illustrator or the writer of a foreword, and nowhere as the author. Where the pages
 * say both, or the author field holds the title, the result is not sure (review).
 */
export function decidePeople(
  creators: readonly EnCreator[],
  pages: readonly string[],
  title: string | null,
): PeopleDecision {
  const authors: string[] = [];
  const illustrators: string[] = [];
  const dropped: PeopleDecision['dropped'] = [];
  let problem: string | null = null;
  const seen = new Set<string>();
  const add = (list: string[], name: string) => {
    const k = `${list === authors ? 'a' : 'i'}:${nameKeyEn(name)}`;
    if (k.length === 2 || seen.has(k)) return;
    seen.add(k);
    list.push(name);
  };
  const parts = dashParts(title).map((p) => normEn(p));
  const titleKey = normEn(title);
  const records = cipRecords(pages);
  const mainTitleKey = normEn(tidySpaces(title).split(/:\s|\s[-–—]\s|\s*[([]/)[0]).replace(
    /^(?:the|a|an) /,
    '',
  );
  for (const c of creators) {
    const role = c.role ? c.role.toLowerCase() : null;
    if (role === 'ill') {
      for (const p of splitPeople(c.name)) {
        const n = personName(p);
        if (!notAPerson(n)) add(illustrators, n);
      }
      continue;
    }
    if (role !== null && role !== 'aut') continue;
    // The author field holds the book's title (part B: 4 % of the files).
    const whole = normEn(c.name);
    if (whole !== '' && (whole === titleKey || (parts.length > 1 && parts.includes(whole)))) {
      problem = problem ?? "The file's author field holds the title";
      continue;
    }
    for (const { name: p, note } of splitPeopleWithRoles(c.name)) {
      if (notAPerson(p)) continue;
      let n = repairGarbled(pages, personName(p));
      if (notAPerson(n)) continue;
      // The file's own note says what the person did ("Epel, Elissa (FRW)"), as a role would.
      if (note === 'illustrator') {
        add(illustrators, n);
        continue;
      }
      if (note && note !== 'author') {
        dropped.push({ name: n, credit: note });
        continue;
      }
      // The name as the book itself prints it (a middle initial, "Jr.", a lost letter).
      n = printedName(pages, n)?.name ?? n;
      const suffix = printedSuffix(pages, n);
      if (suffix) n = `${n} ${suffix}`;
      const credits = creditsOf(pages, n, mainTitleKey);
      for (const role of cipRolesOf(records, n)) credits.add(role);
      const other = (['translator', 'editor', 'other'] as const).find((x) => credits.has(x));
      if (credits.has('illustrator')) add(illustrators, n);
      if (credits.has('author')) {
        add(authors, n);
        continue;
      }
      if (other || credits.has('illustrator')) {
        if (credits.has('bare')) {
          // Named on a line of its own too: not proven either way.
          problem =
            problem ??
            `The book's pages credit ${n} as ${other === 'other' ? 'a contributor' : (other ?? 'illustrator')}, and name them alone too`;
          add(authors, n);
        } else dropped.push({ name: n, credit: other ?? 'illustrator' });
        continue;
      }
      add(authors, n);
    }
  }
  if (authors.length === 0 && dropped.length > 0) {
    problem =
      problem ?? 'The file names only a translator, an editor or an illustrator as its author';
  }
  for (const a of authors) {
    if (looksLikeCompanyEn(a)) problem = problem ?? "The file's author looks like a company";
  }
  return { authors, illustrators, dropped, problem };
}
