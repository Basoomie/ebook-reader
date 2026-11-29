/**
 * Books from files in the English library (WP22a, english-audiobooks.md rules U1-U6). Pure.
 *
 * The Japanese rule (book-units.ts `folderBooks`) looks at a whole folder: every file full
 * length = one book per file, every file short = one book in parts. English folders often hold
 * many books side by side (Stephen King/: about 60 books, many split as "(1 of 2)" or "(1)"), so
 * the files of a folder are grouped by name first:
 *   U1 Disc/CD/Disk N subfolders belong to their parent (the caller keeps such a folder whole).
 *   U2 files whose names are the same once a part mark is removed are one book in parts, in the
 *      marks' order (GraphicAudio's "Part 1 of 3" too: one book per novel, decided 2026-11-28).
 *   U3 every other file is its own book when the folder holds more than one title, or when it
 *      is full length; a folder of short files of one title (chapter files) is one book in parts.
 *   U4 never parts: files that each carry their own ASIN; two files of one title marked only by
 *      a bare number ("(2)", "- 2", "02 ") whose lengths are within the copies hint: copies, each
 *      its own book (stage 3 compares them). Explicit marks ("1 of 2", Part, Disc, CD) are parts.
 */
import { idsInNamesEn } from './names';

export interface UnitFileIn {
  /** The file name without its extension. */
  name: string;
  seconds: number | null;
  disc: string | null;
}

export interface FileGroup {
  /** Indexes into the files given, in the book's order. */
  files: number[];
  /** single: one file; parts: one book in parts (U2, or U3's short files). */
  kind: 'single' | 'parts';
  /** The book's name: the shared name with the part mark removed (parts), else the file's. */
  title: string;
  /** Why (shown on the page). */
  reason: string;
}

type MarkKind = 'explicit' | 'bare';

interface Mark {
  n: number;
  kind: MarkKind;
  rest: string;
}

/** "(1 of 2)", "(Part 2 of 3)", "Part 1 of 3", "1 of 2", "[2/3]", "pt 1 of 2". */
const OF_MARK =
  /[\s_\-.]*[(（[［【]?\s*(?:part|pt\.?|disc|disk|cd)?\s*(?<!(?:book|vol\.?|volume|#)\s*)0*([0-9]{1,3})\s*(?:of|\/|／)\s*0*([0-9]{1,3})\s*[)）\]］】]?/i;
/** "Part 2", "Pt. 2", "Disc 2", "CD2", "Track 3" (book/volume numbers are not file marks). */
const NAMED_MARK =
  /(?:^|[\s_\-.(（[［【])(?:part|pt\.?|disc|disk|cd|track)[\s_\-.]*0*([0-9]{1,3})(?=$|[\s_\-.)）\]］】])/i;
/** A trailing "(2)". */
const PAREN_MARK = /\s*[(（]\s*0*([0-9]{1,2})\s*[)）]\s*$/;
/** A trailing " - 2". */
const DASH_MARK = /\s+[-–]\s+0*([0-9]{1,3})\s*$/;
/** A leading "02 " / "02 - " / "02_". */
const LEAD_MARK = /^0*([0-9]{1,3})(?:\s*[-–._]\s*|\s+)(?=\S)/;

/** The comparison form of a name: NFKC, lower case, no spaces, punctuation or symbols. */
export function restKey(s: string): string {
  return s
    .normalize('NFKC')
    .toLowerCase()
    .replace(/[\s\p{P}\p{S}]/gu, '');
}

function cut(name: string, m: RegExpExecArray): string {
  return (name.slice(0, m.index) + ' ' + name.slice(m.index + m[0].length))
    .replace(/\s+/g, ' ')
    .trim();
}

/** The part mark a file name carries, the first kind that matches. */
export function partMark(name: string): Mark | null {
  const of = OF_MARK.exec(name);
  if (of && Number(of[1]) >= 1 && Number(of[1]) <= Number(of[2]) && Number(of[2]) >= 2)
    return { n: Number(of[1]), kind: 'explicit', rest: cut(name, of) };
  const named = NAMED_MARK.exec(name);
  if (named) return { n: Number(named[1]), kind: 'explicit', rest: cut(name, named) };
  const paren = PAREN_MARK.exec(name);
  if (paren) return { n: Number(paren[1]), kind: 'bare', rest: cut(name, paren) };
  const dash = DASH_MARK.exec(name);
  if (dash) return { n: Number(dash[1]), kind: 'bare', rest: cut(name, dash) };
  const lead = LEAD_MARK.exec(name);
  if (lead) return { n: Number(lead[1]), kind: 'bare', rest: cut(name, lead) };
  return null;
}

/**
 * The books one folder's files make. `fullMinutes` is the full-length line (settings
 * fullBookMinutes, 120); `copyMinutes`/`copyPercent` the copies hint (60 min, 3 %).
 */
export function englishFolderGroups(
  files: UnitFileIn[],
  fullMinutes: number,
  copyMinutes: number,
  copyPercent: number,
): FileGroup[] {
  const all = files.map((_, i) => i);
  if (files.length <= 1) {
    return [{ files: all, kind: 'single', title: files[0]?.name ?? '', reason: 'One audio file' }];
  }
  // U1: disc folders keep the folder one book.
  if (files.some((f) => f.disc !== null)) {
    return [{ files: all, kind: 'parts', title: '', reason: 'Disc or CD folders of one book' }];
  }
  const full = fullMinutes * 60;
  // U3: a folder of short files is one book in parts (chapter files), as in the Japanese library.
  if (files.every((f) => typeof f.seconds === 'number' && f.seconds < full)) {
    return [
      {
        files: all,
        kind: 'parts',
        title: '',
        reason: `${files.length} files, each shorter than ${fullMinutes} min: one book in parts`,
      },
    ];
  }
  // U2: group by the name with its part mark removed.
  const marks = files.map((f) => partMark(f.name));
  const byKey = new Map<string, number[]>();
  files.forEach((f, i) => {
    const m = marks[i];
    const key = restKey(m ? m.rest : f.name) || restKey(f.name) || `#${i}`;
    byKey.set(key, [...(byKey.get(key) ?? []), i]);
  });
  const out: FileGroup[] = [];
  const single = (i: number, reason: string): FileGroup => ({
    files: [i],
    kind: 'single',
    title: files[i].name,
    reason,
  });
  for (const idx of byKey.values()) {
    if (idx.length === 1) {
      out.push(single(idx[0], 'Its own book (the folder holds other titles)'));
      continue;
    }
    const ms = idx.map((i) => marks[i]);
    const nums = ms.map((m) => m?.n ?? -1);
    const marked = ms.every((m) => m !== null) && new Set(nums).size === nums.length;
    const ownIds = idx.every((i) => idsInNamesEn([files[i].name]).asins.length > 0);
    if (!marked || ownIds) {
      // Same name without distinct marks (copies, another format) or each with its own ASIN.
      const why = ownIds
        ? 'Each file names its own ASIN: separate books'
        : 'Files of the same name: copies, each its own book (stage 3 compares them)';
      for (const i of idx) out.push(single(i, why));
      continue;
    }
    const explicit = ms.every((m) => m!.kind === 'explicit');
    if (!explicit && idx.length === 2) {
      const [a, b] = idx.map((i) => files[i].seconds);
      if (typeof a === 'number' && typeof b === 'number') {
        const longest = Math.max(a, b);
        const similar = longest - Math.min(a, b) <= (longest * copyPercent) / 100;
        if (similar && Math.min(a, b) >= copyMinutes * 60) {
          for (const i of idx)
            out.push(
              single(
                i,
                'Two files of one title of the same length, numbered only: copies, each its own book (stage 3 compares them)',
              ),
            );
          continue;
        }
      }
    }
    const ordered = [...idx].sort((x, y) => marks[x]!.n - marks[y]!.n);
    out.push({
      files: ordered,
      kind: 'parts',
      title: marks[ordered[0]]!.rest,
      reason: `${idx.length} files named as parts of one book (${explicit ? 'part marks' : 'numbered'})`,
    });
  }
  return out;
}
