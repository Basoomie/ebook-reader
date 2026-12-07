/**
 * English books part A (english-library-plan.md 1.1, point 5): which language group a library's
 * gate and gate pauses belong to. No imports, so the gate code (stage2-gate.ts, gate-parts.ts)
 * can ask without pulling in the rule sets.
 *
 * The language is never stored in the cleanup: CleanupService registers a resolver that reads
 * the reader's own record of the library (ttsu.db libraries.language) each time it is asked.
 *
 * The Japanese group keeps today's key: '' (a gate pause row with library_id '' holds every
 * Japanese library, as before part A). Any other language with a rule set has its own key,
 * `lang:<code>` (a pause row under that library_id holds only that language's libraries). A
 * library without a language, or without a rule set, falls in the Japanese group: it has no gate
 * of its own (only stage 1 and the safety checks run there), and nothing it held before part A
 * moves.
 */

/** The language code a library's rule set is for ('ja', 'en'), or null when it has none. */
type Resolver = (libraryId: string) => string | null;

let resolver: Resolver | null = null;

/** Registered by CleanupService (and tests); null puts every library in the Japanese group. */
export function setRuleCodeResolver(fn: Resolver | null): void {
  resolver = fn;
}

/** The Japanese group's key (today's '' : "every library"). */
export const JAPANESE_SCOPE = '';

/** The language code of a library's rule set ('ja', 'en'), or null when it has none. */
export function ruleCodeOf(libraryId: string): string | null {
  try {
    return resolver ? resolver(libraryId) : null;
  } catch {
    return null;
  }
}

/** The gate and pause group of a library: '' for Japanese (and libraries without rules). */
export function pauseScopeOf(libraryId: string): string {
  const code = ruleCodeOf(libraryId);
  return code === null || code === 'ja' ? JAPANESE_SCOPE : `lang:${code}`;
}
