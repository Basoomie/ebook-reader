/**
 * English books part C: the cataloging record an English book prints on its own copyright page
 * (Library of Congress or British Library Cataloging-in-Publication data).
 *
 *   Names: Tyson, Neil deGrasse, author. | Gummere, Richard M. (Richard Mott), 1883-1969, translator.
 *   Title: Mind to matter : the astonishing science of how your brain creates material reality /
 *          Dawson Church, Ph.D.
 *
 * and the older form, without the labels:
 *
 *   Hicks, Esther.
 *   Money, and the law of attraction : learning to attract wealth, health, and happiness / Esther
 *   and Jerry Hicks.
 *
 * It is the book's own statement of its title, subtitle and who did what, so the English stage 2
 * reads it as evidence beside the title page. Titles are in catalog case (only the first word
 * capitalized). Pure functions.
 */
import { tidySpaces } from './text';

export type CipRole = 'author' | 'translator' | 'editor' | 'illustrator' | 'other';

export interface CipPerson {
  /** "Last, First Middle" as the record writes it (dates and roles taken off). */
  inverted: string;
  roles: CipRole[];
}

export interface CipRecord {
  /** The title proper, in catalog case. */
  title: string;
  /** The other title information after " : ", in catalog case. */
  subtitle: string | null;
  /** The statement of responsibility after " / ". */
  statement: string | null;
  people: CipPerson[];
}

const CIP_PAGE =
  /catalogu?ing[\s-]+in[\s-]+publication|library of congress|british library|LCCN|\bp\.\s?cm\b/i;
const DATES = /\d{3,4}|approximately|active|century|\bB\.C\b|\bA\.D\b|\bca\.|\bfl\./i;

function roleOf(token: string): CipRole | null {
  const t = token.toLowerCase().replace(/\.$/, '').trim();
  if (/^(?:author|joint author|writer)$/.test(t)) return 'author';
  if (/^translator$/.test(t)) return 'translator';
  if (/^(?:editor|compiler|editor of compilation)$/.test(t)) return 'editor';
  if (/^(?:illustrator|artist|photographer|cartographer)$/.test(t)) return 'illustrator';
  if (
    /^(?:writer of|contributor|narrator|annotator|commentator|book designer|cover designer|honoree)/.test(
      t,
    )
  )
    return 'other';
  return null;
}

/** "Seneca, Lucius Annaeus, approximately 4 B.C.-65 A.D., author." → the person and their roles. */
function parsePerson(raw: string): CipPerson | null {
  const tokens = tidySpaces(raw.replace(/\.\s*$/, ''))
    .split(/\s*,\s*/)
    .map((t) => tidySpaces(t))
    .filter((t) => t !== '');
  if (tokens.length === 0) return null;
  const roles: CipRole[] = [];
  const name: string[] = [];
  for (const t of tokens) {
    const role = roleOf(t);
    if (role) {
      if (!roles.includes(role)) roles.push(role);
      continue;
    }
    if (DATES.test(t)) continue;
    // "Jr." belongs to the name; anything after the given names that isn't one is left out.
    if (name.length < 2 || /^(?:jr|sr|ii|iii|iv)\.?$/i.test(t))
      name.push(t.replace(/\s*\([^)]*\)\s*/g, ' ').trim());
  }
  if (name.length === 0) return null;
  return { inverted: name.join(', '), roles };
}

/** "Main : sub / statement." → its parts; null when the line holds no " / ". */
function parseTitleLine(raw: string): Pick<CipRecord, 'title' | 'subtitle' | 'statement'> | null {
  const line = tidySpaces(raw.replace(/\[(?:electronic resource|text|ebook)\]/gi, ' '));
  const slash = line.indexOf(' / ');
  if (slash <= 0) return null;
  const left = line.slice(0, slash);
  const statement = tidySpaces(
    line
      .slice(slash + 3)
      .replace(/\s*\.\s*[—–-]{1,2}.*$/, '')
      .replace(/\.\s*$/, ''),
  );
  const colon = left.split(/\s+:\s+/);
  const title = tidySpaces(colon[0]);
  if (title === '') return null;
  const sub = colon.length > 1 ? tidySpaces(colon.slice(1).join(': ')) : null;
  return {
    title,
    subtitle: sub && sub !== '' ? sub : null,
    statement: statement === '' ? null : statement,
  };
}

/** Every cataloging record the pages print (a book usually prints one). */
export function cipRecords(pages: readonly string[]): CipRecord[] {
  const out: CipRecord[] = [];
  for (const page of pages) {
    if (!CIP_PAGE.test(page)) continue;
    const lines = page.split('\n').map((l) => tidySpaces(l));
    for (let i = 0; i < lines.length; i++) {
      const line = lines[i];
      const labeled = /^Title:\s*(.+)$/i.exec(line);
      let parsed: ReturnType<typeof parseTitleLine> = null;
      const people: CipPerson[] = [];
      if (labeled) {
        parsed = parseTitleLine(labeled[1]) ?? {
          title: tidySpaces(labeled[1].replace(/\.\s*$/, '')),
          subtitle: null,
          statement: null,
        };
        // "Names:" stands on a line shortly before "Title:".
        for (let k = i - 1; k >= Math.max(0, i - 3); k--) {
          const names = /^Names?:\s*(.+)$/i.exec(lines[k]);
          if (!names) continue;
          for (const part of names[1].split(/\s*\|\s*/)) {
            const p = parsePerson(part);
            if (p) people.push(p);
          }
          break;
        }
      } else if (
        / \/ /.test(line) &&
        !/^https?:|^Description:|^Subjects:|^Classification:|^Identifiers:/i.test(line)
      ) {
        // The older form: the main entry ("Hicks, Esther.") on the line before.
        const prev = i > 0 ? lines[i - 1] : '';
        if (!/^\p{Lu}[^,]{1,40},\s+\S.*\.$/u.test(prev) && !/cataloging|catalogue/i.test(prev))
          continue;
        parsed = parseTitleLine(line);
        const p = /^\p{Lu}[^,]{1,40},\s+\S/u.test(prev) ? parsePerson(prev) : null;
        if (p) people.push({ ...p, roles: p.roles.length > 0 ? p.roles : ['author'] });
      }
      if (parsed) out.push({ ...parsed, people });
    }
  }
  return out;
}
