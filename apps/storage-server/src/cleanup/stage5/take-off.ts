/**
 * The marks other tools left in Calibre that stage 5 takes off (Settings › Library cleanup,
 * `takeOffTags`). Set where the settings are read (settings.ts), as the tag names are.
 */
let current: ReadonlySet<string> = new Set();
let from: readonly string[] = [];

export function useTakeOffTags(tags: readonly string[]): void {
  if (tags.length === from.length && tags.every((t, i) => t === from[i])) return;
  from = [...tags];
  current = new Set(tags.map((t) => t.trim().toLowerCase()));
}

export const isTakeOffTag = (tag: string): boolean => current.has(tag.trim().toLowerCase());
