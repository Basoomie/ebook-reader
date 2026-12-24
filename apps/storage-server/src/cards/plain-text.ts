/** Text out of the small pieces of HTML and XML the reference sites answer with. */
const NAMED: Record<string, string> = {
  amp: '&',
  lt: '<',
  gt: '>',
  quot: '"',
  apos: "'",
  nbsp: ' ',
};

export function decoded(s: string): string {
  return s.replace(/&(#x[0-9a-f]+|#\d+|\w+);/gi, (all, e: string) =>
    e[0] === '#'
      ? String.fromCodePoint(/^#x/i.test(e) ? parseInt(e.slice(2), 16) : Number(e.slice(1)))
      : (NAMED[e] ?? all),
  );
}

/** Text without its tags; blocks and list items stay apart. */
export const plain = (s: string) =>
  s
    .replace(/<\/?(p|li|ul|ol|br|h\d|div)\b[^>]*>/gi, ' ')
    .replace(/<[^>]+>/g, '')
    .replace(/\s+/g, ' ')
    .trim();
