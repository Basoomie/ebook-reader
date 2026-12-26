/**
 * An answer the speaker model was writing when the PC needed the room: what it had written is kept
 * and the next start goes on from there, so stepping aside on a busy PC costs seconds, not the
 * whole request. The model chooses the likeliest token each time (temperature 0), so going on
 * gives what one run would have given.
 *
 * llama.cpp can't start in the middle of a grammar, so the answer is cut where a line or a list
 * item ends and the grammar is made for the rest only:
 * - "Q12=C3" lines (also after the model's thinking): the lines still missing;
 * - JSON (the characters, the groups): the items of its first list still possible, then the rest.
 *   The rules are the ones llama.cpp makes from a JSON schema (json-schema-to-grammar.cpp).
 */
import type { SpeakerRequest } from './api';

/** One token as llama.cpp streamed it. */
export interface Written {
  text: string;
  /** Its entries of `completion_probabilities`. */
  probs: unknown[];
}

export interface Resume {
  kept: Written[];
  /** The grammar of the rest of the answer. */
  grammar: string;
}

const LINE = /"Q\d+=" speaker "\\n"\??/g;
const THINK = /^root ::= \[\^<\]\* ("(?:[^"\\]|\\.)*") \[ \\n\]\* answers\n/;

/** The grammar after `text`, or null when `text` doesn't end where a line ends. */
function restOfLines(grammar: string, text: string): string | null {
  const think = THINK.exec(grammar);
  let answers = text;
  if (think) {
    const end = JSON.parse(think[1]) as string;
    const at = text.indexOf(end);
    // Still thinking: the same grammar goes on, but never from the middle of the end mark.
    if (at < 0) return text && !text.includes('<') ? grammar : null;
    answers = text.slice(at + end.length).trimStart();
  }
  const lines = grammar.match(LINE) ?? [];
  const done = answers.split('\n').length - 1;
  if (!answers.endsWith('\n') || done >= lines.length) return null;
  const rules = grammar.split('\n').filter((l) => /^(speaker|name) ::= /.test(l));
  return [`root ::= ${lines.slice(done).join(' ')}`, ...rules, ''].join('\n');
}

type Schema = {
  type?: string;
  properties?: Record<string, Schema>;
  items?: Schema;
  enum?: string[];
  anyOf?: Schema[];
  minItems?: number;
  maxItems?: number;
  minLength?: number;
  maxLength?: number;
};

const JSON_RULES = [
  'space ::= | " " | "\\n"{1,2} [ \\t]{0,20}',
  'char ::= [^"\\\\\\x7F\\x00-\\x1F] | [\\\\] (["\\\\bfnrt] | "u" [0-9a-fA-F]{4})',
];
const quoted = (s: string) => JSON.stringify(JSON.stringify(s));

/** A schema's value in GBNF. Only what the reader's schemas use; anything else throws. */
function value(s: Schema): string {
  if (s.anyOf) return `(${s.anyOf.map(value).join(' | ')})`;
  if (s.enum) return `(${s.enum.map(quoted).join(' | ')}) space`;
  if (s.type === 'null') return '"null" space';
  if (s.type === 'boolean') return '("true" | "false") space';
  if (s.type === 'string')
    return `"\\"" char{${s.minLength ?? 0},${s.maxLength ?? ''}} "\\"" space`;
  if (s.type === 'array' && s.items) {
    const min = s.minItems ?? 0;
    const item = value(s.items);
    const more = `${item} ("," space ${item}){${Math.max(0, min - 1)},${s.maxItems ? s.maxItems - 1 : ''}}`;
    return `"[" space ${min ? more : `(${more})?`} "]" space`;
  }
  if (s.type === 'object' && s.properties) {
    return `"{" space ${Object.entries(s.properties).map(pair).join(' "," space ')} "}" space`;
  }
  throw new Error('A schema this program does not know');
}
const pair = ([k, v]: [string, Schema]) => `${quoted(k)} space ":" space ${value(v)}`;

/** The grammar after `text`, or null when `text` doesn't end after an item of the first list. */
function restOfJson(schema: Schema, text: string): string | null {
  const [first, ...others] = Object.entries(schema.properties ?? {});
  if (!first || first[1].type !== 'array' || !first[1].items) return null;
  const [name, list] = first;
  const head = /^\s*\{\s*"((?:[^"\\]|\\.)*)"\s*:\s*\[/.exec(text);
  if (!head || head[1] !== name) return null;
  let depth = 0;
  let inString = false;
  let items = 0;
  /** What came last outside an item: its end, or the comma after it. */
  let last = '';
  for (let i = head[0].length; i < text.length; i++) {
    const c = text[i];
    if (inString) {
      if (c === '\\') i++;
      else if (c === '"') inString = false;
    } else if (c === '"') inString = true;
    else if (c === '{' || c === '[') depth++;
    else if (c === '}' || c === ']') {
      if (--depth < 0) return null; // the list is finished
      if (depth === 0) {
        items++;
        last = 'item';
      }
    } else if (c === ',' && depth === 0) last = ',';
  }
  if (depth > 0 || inString || !items) return null;
  const left = (list.maxItems ?? 1000) - items;
  const rules = [`item ::= ${value(list.items!)}`, ...JSON_RULES, ''];
  const end = `"]" space ${others.map((o) => `"," space ${pair(o)} `).join('')}"}" space`;
  const space = /\s$/.test(text) ? '' : 'space ';
  if (last === ',') {
    if (left < 1) return null;
    return [`root ::= ${space}item ("," space item){0,${left - 1}} ${end}`, ...rules].join('\n');
  }
  const more = left > 0 ? `("," space item){0,${left}} ` : '';
  return [`root ::= ${space}${more}${end}`, ...rules].join('\n');
}

/** The longest part of an unfinished answer that can be kept; null: ask from the start. */
export function resumeFrom(r: SpeakerRequest, written: Written[]): Resume | null {
  let text = written.map((w) => w.text).join('');
  for (let n = written.length; n > 0; n--) {
    let grammar: string | null = null;
    try {
      grammar = r.grammar
        ? restOfLines(r.grammar, text)
        : restOfJson((r.jsonSchema ?? {}) as Schema, text);
    } catch {
      return null;
    }
    if (grammar) return { kept: written.slice(0, n), grammar };
    text = text.slice(0, text.length - written[n - 1].text.length);
  }
  return null;
}
