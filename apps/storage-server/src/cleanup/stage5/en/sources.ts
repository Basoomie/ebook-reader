/**
 * English books part F: what stage 5 reads from part D's stored answers beside the records part D
 * kept (stage4/en/parse.ts is unchanged: its records stay as part D decided them). Only the pages
 * of records part D judged to be the book are read (`pageStep`), never a search's other results.
 *
 *   description  Amazon US's book description, Goodreads' (the Book record's own, not its
 *                author's), Google Books' synopsis
 *   subjects     Google Books' subjects (BISAC paths), Open Library's edition subjects and its
 *                search document's subjects (the work part D matched)
 *
 * Pure functions: an answer's text in, plain text out. Nothing here fetches.
 */
import type { EnHeard } from '../../stage4/en/rules';
import { unescapeHtml } from '../../stage4/en/parse';

/** HTML to plain text: blocks and line breaks as new lines, entities decoded, spaces folded. */
export function htmlText(html: string): string {
  return unescapeHtml(
    html
      .replace(/<\s*br\s*\/?>/gi, '\n')
      .replace(/<\/\s*(p|div|li|h\d)\s*>/gi, '\n')
      .replace(/<[^>]+>/g, ' '),
  )
    .replace(/[ \t\u00a0]+/g, ' ')
    .replace(/ *\n */g, '\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
}

/** Amazon US's product page: the book description (the expander's text). */
export function amazonDescription(body: string): string {
  const i = body.indexOf('id="bookDescription_feature_div"');
  if (i < 0) return '';
  const m = /a-expander-content[^>]*>([\s\S]*?)<\/div>/.exec(body.slice(i, i + 200_000));
  return m ? htmlText(m[1]) : '';
}

/** Goodreads' book page: the Book record's own description (the author's is left out). */
export function goodreadsDescription(body: string): string {
  const m = /<script id="__NEXT_DATA__"[^>]*>([\s\S]*?)<\/script>/.exec(body);
  if (!m) return '';
  try {
    const nd = JSON.parse(m[1]) as {
      props?: { pageProps?: { apolloState?: Record<string, Record<string, unknown>> } };
    };
    const ap = nd.props?.pageProps?.apolloState ?? {};
    for (const [k, v] of Object.entries(ap)) {
      if (!k.startsWith('Book:') || !v || typeof v !== 'object' || !v.details) continue;
      const d = v.description ?? v['description({"stripped":true})'];
      if (typeof d === 'string') return htmlText(d);
    }
  } catch {
    return '';
  }
  return '';
}

/** Google Books' page: the synopsis. */
export function googleDescription(body: string): string {
  const m = /id=["']?synopsistext["']?[^>]*>([\s\S]*?)<\/div>/.exec(body);
  return m ? htmlText(m[1]) : '';
}

/** Google Books' page: the subjects (BISAC paths "Philosophy / Buddhist"). */
export function googleSubjects(body: string): string[] {
  const i = body.indexOf('>Subjects</span>');
  if (i < 0) return [];
  const end = body.indexOf('</td></tr>', i);
  const seg = body.slice(i, end < 0 ? i + 20_000 : end);
  const out: string[] = [];
  for (const m of seg.matchAll(
    /<a class="primary"[^>]*gbs_metadata_r[^>]*><span dir=ltr>([^<]+)<\/span>/g,
  ))
    out.push(unescapeHtml(m[1]).trim());
  return out.filter((s) => s !== '');
}

/** Open Library's edition record (ol-isbn): its subjects. */
export function openLibrarySubjects(body: string): string[] {
  try {
    const v = JSON.parse(body) as { subjects?: unknown };
    return Array.isArray(v.subjects)
      ? v.subjects.filter((s): s is string => typeof s === 'string' && s.trim() !== '')
      : [];
  } catch {
    return [];
  }
}

/** Open Library's search (ol-s): the subjects of the documents of the given works. */
export function openLibrarySearchSubjects(body: string, works: ReadonlySet<string>): string[] {
  try {
    const v = JSON.parse(body) as { docs?: { key?: unknown; subject?: unknown }[] };
    const out: string[] = [];
    for (const d of v.docs ?? [])
      if (typeof d.key === 'string' && works.has(d.key) && Array.isArray(d.subject))
        out.push(...d.subject.filter((s): s is string => typeof s === 'string'));
    return out;
  } catch {
    return [];
  }
}

/**
 * The step whose stored answer is a kept record's own page (part D's step names,
 * stage4/en/analysis.ts STEP), or null when the record came from a search's list.
 */
export function pageStep(h: EnHeard): string | null {
  const k = h.key;
  switch (h.record.source) {
    case 'amazon-dp':
      return k ? `amz-dp:${k}` : null;
    case 'goodreads':
      return k ? `${h.via === 'id' ? 'gr-id' : 'gr-isbn'}:${k}` : null;
    case 'google':
      return k ? `gb-isbn:${k}` : null;
    case 'openlibrary':
      return k ? `ol-isbn:${k}` : null;
    case 'openlibrary-search':
      return 'ol-s';
    default:
      return null;
  }
}

/** What stage 5 reads of one book's kept records' pages. */
export interface En5SourceText {
  /** Source name → its description (first non-empty one per source). */
  descriptions: Partial<Record<'amazon' | 'goodreads' | 'google', string>>;
  google: string[];
  openlibrary: string[];
}

/**
 * Reads the kept records' pages. `body(step)` gives a step's stored answer (null when it has
 * none). Each source's lists keep their order, each entry once.
 */
export async function readSourceText(
  heard: readonly EnHeard[],
  body: (step: string) => Promise<string | null>,
): Promise<En5SourceText> {
  const out: En5SourceText = { descriptions: {}, google: [], openlibrary: [] };
  const works = new Set(
    heard
      .filter((h) => h.record.source === 'openlibrary-search' && h.record.workKey)
      .map((h) => h.record.workKey as string),
  );
  const done = new Set<string>();
  for (const h of heard) {
    const step = pageStep(h);
    if (!step || done.has(step)) continue;
    done.add(step);
    const t = await body(step);
    if (!t) continue;
    switch (h.record.source) {
      case 'amazon-dp':
        out.descriptions.amazon ||= amazonDescription(t) || undefined;
        break;
      case 'goodreads':
        out.descriptions.goodreads ||= goodreadsDescription(t) || undefined;
        break;
      case 'google':
        out.descriptions.google ||= googleDescription(t) || undefined;
        out.google.push(...googleSubjects(t));
        break;
      case 'openlibrary':
        out.openlibrary.push(...openLibrarySubjects(t));
        break;
      case 'openlibrary-search':
        out.openlibrary.push(...openLibrarySearchSubjects(t, works));
        break;
    }
  }
  const once = (l: string[]) => {
    const seen = new Set<string>();
    return l.filter((s) => {
      const k = s.trim().toLowerCase();
      if (!k || seen.has(k)) return false;
      seen.add(k);
      return true;
    });
  };
  out.google = once(out.google);
  out.openlibrary = once(out.openlibrary);
  return out;
}
