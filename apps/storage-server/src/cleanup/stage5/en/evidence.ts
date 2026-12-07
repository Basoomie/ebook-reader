/**
 * English books part F: stage 5's evidence for one English book, from what is stored (nothing is
 * fetched): Calibre's title, authors and description, the format part E's AI check kept
 * (en4_books.ai_json.kept.format), the categories and subjects of the records part D judged to be
 * the book (Amazon US's breadcrumbs, Goodreads' genres, Google Books' subjects, Open Library's
 * subjects), the file's own subjects (dc:subject) and the book's front pages.
 */
import type { EnHeard } from '../../stage4/en/rules';
import type { Format } from '../../stage4/rules-v3';
import { STAGE5_EN_EVIDENCE_VERSION, type Stage5EnEvidence } from './prompt';
import { htmlText, type En5SourceText } from './sources';

/** Caps on what the models are shown (each source's list, the description, the pages). */
export const EN5_LIMITS = {
  descriptionChars: 2500,
  pagesChars: 2500,
  perSource: 12,
} as const;

const FORMATS: readonly Format[] = ['light novel', 'novel', 'nonfiction', 'manga', 'image-only'];

/** Part E's kept format as stage 5's format (null when part E kept none). */
export function keptFormat(aiJson: string | null): Format | null {
  if (!aiJson) return null;
  try {
    const f = (JSON.parse(aiJson) as { kept?: { format?: unknown } }).kept?.format;
    return typeof f === 'string' && (FORMATS as readonly string[]).includes(f)
      ? (f as Format)
      : null;
  } catch {
    return null;
  }
}

const cut = (s: string, n: number) => {
  const a = Array.from(s);
  return a.length > n ? `${a.slice(0, n).join('')}…` : s;
};

const once = (l: readonly string[]) => {
  const seen = new Set<string>();
  return l
    .map((s) => s.trim())
    .filter((s) => {
      const k = s.toLowerCase();
      if (!k || seen.has(k)) return false;
      seen.add(k);
      return true;
    });
};

export interface En5EvidenceInputs {
  title: string;
  authors: readonly string[];
  /** Calibre's description (HTML) now, or null. */
  comments: string | null;
  format: Format | null;
  heard: readonly EnHeard[];
  sources: En5SourceText;
  /** The file's own dc:subject values. */
  fileSubjects: readonly string[];
  /** The book's front and copyright pages (part D's facts.pages). */
  pages: readonly string[];
}

/** Which description the models see: Calibre's, else Amazon's, Goodreads', Google's. */
export function chooseEnDescription(i: En5EvidenceInputs): {
  text: string | null;
  from: 'calibre' | 'amazon' | 'goodreads' | 'google' | null;
} {
  const own = i.comments ? htmlText(i.comments) : '';
  if (own.length >= 40) return { text: own, from: 'calibre' };
  for (const k of ['amazon', 'goodreads', 'google'] as const) {
    const t = i.sources.descriptions[k];
    if (t && t.length >= 40) return { text: t, from: k };
  }
  return own ? { text: own, from: 'calibre' } : { text: null, from: null };
}

/** The categories the models see, each line named after its source. */
export function enCategories(i: En5EvidenceInputs): string[] {
  const out: string[] = [];
  const per = EN5_LIMITS.perSource;
  const amazon = i.heard.filter((h) => h.record.source === 'amazon-dp');
  for (const path of once(
    amazon.map((h) => (h.record.categories ?? []).filter((c) => c !== 'Books').join(' > ')),
  ).slice(0, 2))
    out.push(`Amazon: ${path}`);
  const goodreads = once(
    i.heard
      .filter((h) => h.record.source === 'goodreads')
      .flatMap((h) => h.record.categories ?? []),
  ).slice(0, per);
  if (goodreads.length) out.push(`Goodreads: ${goodreads.join(', ')}`);
  for (const s of once(i.sources.google).slice(0, per)) out.push(`Google Books: ${s}`);
  const ol = once(i.sources.openlibrary).slice(0, per);
  if (ol.length) out.push(`Open Library: ${ol.join('; ')}`);
  const file = once(i.fileSubjects).slice(0, per);
  if (file.length) out.push(`The book's own subjects: ${file.join('; ')}`);
  return out;
}

export function en5Evidence(i: En5EvidenceInputs): Stage5EnEvidence {
  const d = chooseEnDescription(i);
  const pages = i.pages.join('\n').trim();
  return {
    v: STAGE5_EN_EVIDENCE_VERSION,
    title: i.title,
    authors: [...i.authors],
    format: i.format,
    description: d.text ? cut(d.text, EN5_LIMITS.descriptionChars) : null,
    categories: enCategories(i),
    pages: pages ? cut(pages, EN5_LIMITS.pagesChars) : null,
  };
}

/** Where an adaptation statement must be: the description and the categories. */
export function enAdaptationText(e: Stage5EnEvidence): string {
  return [e.description ?? '', ...e.categories].join('\n');
}
