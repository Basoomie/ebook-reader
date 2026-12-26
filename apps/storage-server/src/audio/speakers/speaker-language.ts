/**
 * What who-speaks needs to know of a book's language. Japanese: speaker-merge.ts; English:
 * speaker-english.ts. A new language adds its own here (docs/design/adding-an-audiobook-language.md).
 */
import { englishNameIsIn } from './speaker-english';
import { normalizeName } from './speaker-merge';

/** The marks dialogue stands in, as the app names them. */
export const quoteMarks = (language: string) => (language === 'ja' ? '「」' : '“ ”');

/** Whether one of a character's names is in `text` (the narration around a quote). */
export function nameIsIn(language: string, text: string, names: string[]): boolean {
  if (language === 'en') return englishNameIsIn(text, names);
  const squeezed = text.replace(/[\s・]/gu, '');
  return names
    .map((n) => normalizeName(n))
    .filter((n) => Array.from(n).length >= 2)
    .some((n) => squeezed.includes(n));
}
