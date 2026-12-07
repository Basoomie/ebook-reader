/**
 * English books part F: the book's own subjects (the EPUB's dc:subject), read from the file
 * stage 2 read (its stored path). Calibre turns them into tags when a book is added, so they
 * tell which of a book's Calibre tags came from the import (the user's answer (b), 2026-12-07:
 * those are taken off when nobody changed them, recorded first), and they are evidence of the
 * book's subjects.
 */
import { asArray, readFileMetadata, text } from '../../file-metadata';

/** Each dc:subject as written (trimmed, empty ones left out, each once in file order). */
export async function readFileSubjects(file: string): Promise<string[]> {
  let subjects: string[] = [];
  await readFileMetadata(file, {
    text: false,
    cover: false,
    extra: async (opf) => {
      subjects = asArray(opf.metadata['dc:subject'])
        .map((s) => text(s).trim())
        .filter((s) => s !== '');
      return {};
    },
  });
  const seen = new Set<string>();
  return subjects.filter((s) => {
    const k = s.toLowerCase();
    if (seen.has(k)) return false;
    seen.add(k);
    return true;
  });
}

/**
 * The tag forms a dc:subject can take in Calibre: the subject whole, and each comma-separated part
 * (calibre's OPF reader is expected to split a subject at commas; to be checked on the sample
 * against the snapshot's tags before the rules rely on it).
 */
export function subjectTagForms(subjects: readonly string[]): Set<string> {
  const out = new Set<string>();
  for (const s of subjects) {
    out.add(s.toLowerCase());
    for (const p of s.split(',')) if (p.trim()) out.add(p.trim().toLowerCase());
  }
  return out;
}
