/** Series names wrapped whole in 「」 or 『』 (stage 4 rules 23). No imports: rules-v3 uses it. */

/**
 * A series name wrapped whole in one pair of 「」 or 『』, nothing outside them and no bracket of
 * those kinds inside, without the brackets (rules 23, 2026-12-03: Amazon's 「六とん」シリーズ gave
 * 「六とん」 beside 六とん, 196 books in 39 series held such a name). 「館」シリーズ and
 * 「物語」シリーズ, where the brackets don't wrap the whole name, stay as they are.
 */
export function unwrapSeries(name: string): string {
  const t = name.trim();
  const m = /^「([^「」『』]+)」$/u.exec(t) ?? /^『([^「」『』]+)』$/u.exec(t);
  const inner = m ? m[1].trim() : '';
  return inner ? inner : name;
}

/** Whether a series name is wrapped whole in 「」 or 『』. */
export function wrappedSeries(name: string): boolean {
  return unwrapSeries(name) !== name;
}
