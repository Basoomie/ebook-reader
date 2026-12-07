/**
 * English part H2: stage 8's pairing for the English audiobook library against its Calibre
 * library (english-library). Pure. The Japanese rules (../ebook-pair.ts) are unchanged; this file
 * is the English library's own, measured on every English recording labeled blind against
 * english-library's ebooks (reference-sample/audio-en/ebook-pairs.json).
 *
 * From part H1 (the reader's English audiobook picker, src/audio/match.ts), reused where it fits:
 * whole-word titles (`englishWords`, the main title before its subtitle), the author check
 * (`sameAuthor`: last name and first name or initial, degrees left out), printed volumes
 * (`extractEnglishVolume`), and volumes compared only within a series. Stage 8's own:
 *   title    the same words (the whole title, or the main title before a colon, on either
 *            side; also "<series> <number>: <title>" built from the recording's series, which is
 *            how an ebook prints a volume's subtitle: Reality Transurfing 1: The Space of
 *            Variations); else one title's content words all in the other's, which passes only for
 *            a standalone on both sides whose shorter title begins the longer (a subtitle after
 *            it: Tufti the Priestess / Tufti the Priestess. Live Stroll Through A Movie), else
 *            review
 *   author   one author the same person; none on the recording: review; another author: not
 *            this book unless the whole title is the same (then review)
 *   volume   the numbers each title prints, else a series position in a series both sides name;
 *            two known numbers must agree; a number on one side only passes only with the whole
 *            title the same
 *   edition  never a sample or an omnibus (a box set, "3 Books in 1") on either side, a manga or
 *            an image-only ebook
 *   text     a dramatization or an abridged recording is never paired automatically (Q15b): a
 *            book that passes goes to review
 * Exactly one book passing (or several copies of one book: the same words and author) is a pair;
 * anything else that nearly passes is review. No wrong automatic pair: anything unsure is review.
 */
import { englishWords, extractEnglishVolume, mainWords, sameAuthor } from '../../../audio/match';
import { BY_ID, type Kind } from '../../stage5/vocab';
import { EN_LABEL_IDS } from '../../stage5/en/labels';
import type {
  AudioFacts,
  CandidateVerdict,
  EbookFacts,
  EbookIndex,
  PairClass,
  PairResult,
} from '../ebook-pair';

/** Raised when the English rules change (the English stage 8 decides again). Its own number. */
export const EN_EBOOK_RULES_VERSION = 1;

export interface EnPairSettings {
  /** A title inside another counts only with at least this many content words. */
  minWords: number;
}

/** English facts: the Japanese ones plus stage 5's abridged flag. */
export interface EnAudioFacts extends AudioFacts {
  abridged?: boolean | null;
}

/** Small words left out when one title's words are looked for in another's (H1's list). */
const STOPWORDS = new Set([
  'a',
  'an',
  'and',
  'the',
  'of',
  'in',
  'on',
  'to',
  'for',
  'with',
  'by',
  'at',
  'from',
  'or',
  'as',
  'is',
  'your',
  'you',
  'how',
  'why',
  'what',
]);

const same = (a: string[], b: string[]) =>
  a.length > 0 && a.length === b.length && a.every((w, i) => w === b[i]);

/** The comparison form of a title (whole words joined). */
export function enTitleForm(s: string): string {
  return englishWords(s).join(' ');
}

/** A sample, an excerpt, a preview (never the book). */
const SAMPLE = /\b(?:sample|excerpt|preview|free\s+chapters?)\b/i;
/** Several books in one (never one of them). */
const OMNIBUS =
  /\b(?:box(?:ed)?\s+set|omnibus|collection|complete\s+series|\d+\s+books?\s+(?:in\s+1|set|bundle)|books?\s+\d+\s*[-–]\s*\d+)\b/i;

/** Why a recording is never paired at all (null: it is looked up). */
export function enExcludedWhy(a: EnAudioFacts): string | null {
  if (a.kind === 'ai') return 'An AI book (made from an ebook by the reader): not paired';
  if (a.kind === 'radio') return 'A radio clip: not paired';
  return null;
}

/** Why a recording that matches a book still goes to review (Q15b and its kind). */
function reviewWhy(a: EnAudioFacts): string | null {
  if (a.drama) return 'A dramatization (not the book read as written): never paired automatically';
  if (a.abridged === true) return 'An abridged recording: never paired automatically';
  if (OMNIBUS.test(a.title.normalize('NFKC')))
    return 'Several books in one recording: never paired with one of them automatically';
  return null;
}

const FORMAT_IDS = new Set([...BY_ID.values()].filter((t) => t.kind === 'format').map((t) => t.id));

/** The term ids of an English book's tags (its English labels; anything else is not ours). */
function termIds(tags: string[]): Set<string> {
  const ids = new Set<string>();
  for (const t of tags) {
    const id = EN_LABEL_IDS.get(t.normalize('NFKC').trim().toLowerCase());
    if (id) ids.add(id);
  }
  return ids;
}

/** Why a Calibre book is never a recording's pair (null: it can be). */
export function enEbookExcludedWhy(e: EbookFacts): string | null {
  const t = e.title.normalize('NFKC');
  const s = SAMPLE.exec(t);
  if (s) return `a sample (${s[0]})`;
  const o = OMNIBUS.exec(t);
  if (o) return `several books in one (${o[0]})`;
  const fmt = new Set([...termIds(e.tags)].filter((id) => FORMAT_IDS.has(id)));
  if (fmt.has('fmt_manga')) return 'a manga';
  if (fmt.has('fmt_image_only')) return 'image-only';
  return null;
}

/**
 * The ebook's genres and tags for Audiobookshelf in their English labels (the same rule as the
 * Japanese stage 8: genres = genres and subjects, tags = story tags, adaptations and format, in
 * the vocabulary's order; tags outside the vocabulary are never taken).
 */
export function enEbookTerms(tags: string[]): { genres: string[]; tags: string[]; ids: string[] } {
  const ids = termIds(tags);
  const genres: string[] = [];
  const out: string[] = [];
  const ordered: string[] = [];
  for (const [id, t] of BY_ID) {
    if (!ids.has(id)) continue;
    ordered.push(id);
    const k: Kind = t.kind;
    if (k === 'genre' || k === 'subject') genres.push(t.en);
    else out.push(t.en);
  }
  return { genres, tags: out, ids: ordered };
}

/** The recording's titles to compare: its own, the store's, and "<series> <n>: <title>". */
function ownTitles(a: EnAudioFacts): string[] {
  const out = [a.title, ...a.otherTitles];
  for (const s of a.series ?? [])
    if (s.position !== null && s.name.trim()) out.push(`${s.name} ${s.position}: ${a.title}`);
  return [...new Set(out.filter((t) => t.trim() !== ''))];
}

type TitleMatch =
  | { how: 'same'; whole: boolean }
  | { how: 'contains'; prefix: boolean; extra: number }
  | { how: 'no'; why: string };

function contentWords(w: string[]): string[] {
  return w.filter((x) => !STOPWORDS.has(x));
}

/** Every content word of `part` in `whole`, with at least `min` of them. */
function within(part: string[], whole: string[], min: number): boolean {
  const c = contentWords(part);
  if (c.length < min) return false;
  const set = new Set(whole);
  return c.every((w) => set.has(w));
}

/** The words up to the title's first sentence stop or colon (`Tufti the Priestess. Live…`). */
function headWords(title: string): string[] {
  const s = title.normalize('NFKC');
  const m = /^(.*?)(?:\.\s|:|\s[-–—]\s)/.exec(s);
  return englishWords(m ? m[1] : s);
}

function titleMatch(own: string[], e: string, st: EnPairSettings): TitleMatch {
  const ew = englishWords(e);
  const em = mainWords(e);
  if (!ew.length) return { how: 'no', why: 'title: none' };
  for (const t of own) if (same(englishWords(t), ew)) return { how: 'same', whole: true };
  for (const t of own) {
    const w = englishWords(t);
    const m = mainWords(t);
    if (same(m, em) || same(m, ew) || same(w, em)) return { how: 'same', whole: false };
  }
  let best: TitleMatch = { how: 'no', why: 'title: different words' };
  for (const t of own) {
    const w = englishWords(t);
    const [short, long] = w.length <= ew.length ? [w, ew] : [ew, w];
    if (!within(short, long, st.minWords)) continue;
    const head = w.length <= ew.length ? headWords(e) : headWords(t);
    const prefix =
      same(short, head) || (short.length < long.length && short.every((x, i) => long[i] === x));
    const extra = contentWords(long).length - contentWords(short).length;
    if (best.how !== 'contains' || (prefix && !best.prefix))
      best = { how: 'contains', prefix, extra };
  }
  return best;
}

/** The volumes a recording carries in a series the ebook also names (by its series or title). */
function seriesVolumes(a: EnAudioFacts, e: EbookFacts): number[] {
  const eSeries = e.series ? englishWords(e.series).join(' ') : null;
  // The ebook's title before its printed number names a series too (Reality Transurfing 1: …).
  const ev = extractEnglishVolume(e.title);
  const em = mainWords(e.title);
  const titleSeries =
    ev !== null && em.length > 1 && em[em.length - 1] === String(ev)
      ? em.slice(0, -1).join(' ')
      : null;
  const out = new Set<number>();
  for (const s of a.series ?? []) {
    if (s.position === null) continue;
    const k = englishWords(s.name).join(' ');
    if (k && (k === eSeries || k === titleSeries)) out.add(s.position);
  }
  return [...out];
}

export function enJudge(a: EnAudioFacts, e: EbookFacts, st: EnPairSettings): CandidateVerdict {
  const v = (outcome: CandidateVerdict['outcome'], why: string, exactTitle = false) =>
    ({ id: e.id, title: e.title, outcome, exactTitle, split: false, why }) as CandidateVerdict;
  const own = ownTitles(a);
  const t = titleMatch(own, e.title, st);
  if (t.how === 'no') return v('fail', t.why);
  const whole = t.how === 'same' && t.whole;
  let near: string | null = null;
  if (SAMPLE.test(a.title.normalize('NFKC')) && !SAMPLE.test(e.title.normalize('NFKC')))
    return v(whole ? 'near' : 'fail', 'the recording is a sample');
  // The volume.
  const aPrinted = [
    ...new Set(
      [a.title, ...a.otherTitles]
        .map((x) => extractEnglishVolume(x))
        .filter((n): n is number => n !== null),
    ),
  ];
  const aSeries = seriesVolumes(a, e);
  const aVol = aPrinted.length ? aPrinted : aSeries;
  const ePrinted = extractEnglishVolume(e.title);
  const eVol =
    ePrinted !== null
      ? [ePrinted]
      : e.series !== null && e.index !== null && aSeries.length
        ? [e.index]
        : [];
  const volText = `${aVol.join('/') || '-'} / ${eVol.join('/') || '-'}`;
  if (aVol.length && eVol.length) {
    if (!aVol.some((n) => eVol.includes(n))) return v('fail', `volume: ${volText}`);
  } else if ((aVol.length || eVol.length) && !whole)
    near = `a volume number on one side only (${volText})`;
  // The title, when it only partly agrees.
  if (t.how === 'contains') {
    const standalone = !(a.series ?? []).length && !e.series;
    if (!standalone || !t.prefix)
      near ??= `one title's words are inside the other's${t.prefix ? '' : ' (not as its beginning)'}${standalone ? '' : ' and a series is named'}`;
  }
  // The author.
  if (!a.authors.length) near ??= 'the recording has no author to compare';
  else if (!a.authors.some((x) => e.authors.some((y) => sameAuthor(x, y)))) {
    if (!whole) return v('fail', `author: ${e.authors.join(', ') || 'none'}`);
    near ??= `another author: ${e.authors.join(', ') || 'none'}`;
  }
  const notThis = enEbookExcludedWhy(e);
  if (notThis)
    return whole
      ? v('near', `the ebook is ${notThis}`, whole)
      : v('fail', `the ebook is ${notThis}`);
  if (near) return v('near', near, whole);
  return v(
    'pass',
    `title ${whole ? 'the same' : t.how === 'same' ? 'the same main title' : 'begins the other'}, volume ${volText}`,
    whole,
  );
}

export function enPairRecording(
  a: EnAudioFacts,
  candidates: EbookFacts[],
  st: EnPairSettings,
): PairResult {
  const ex = enExcludedWhy(a);
  if (ex) return { class: 'excluded', calibreId: null, reason: ex, volume: null, candidates: [] };
  const verdicts = candidates.map((e) => enJudge(a, e, st));
  const byId = new Map(candidates.map((e) => [e.id, e]));
  const pass = verdicts.filter((x) => x.outcome === 'pass');
  const near = verdicts.filter((x) => x.outcome === 'near');
  const shown = [...pass, ...near, ...verdicts.filter((x) => x.outcome === 'fail')].slice(0, 8);
  const done = (cls: PairClass, id: number | null, reason: string): PairResult => ({
    class: cls,
    calibreId: id,
    reason,
    volume: null,
    candidates: shown,
  });
  if (pass.length === 0) {
    if (near.length) return done('review', near[0].id, `Nearly: ${near[0].why}`);
    return done(
      'none',
      null,
      candidates.length
        ? 'No Calibre book passes the checks'
        : 'No Calibre book by this author or with this title',
    );
  }
  const exact = pass.filter((x) => x.exactTitle);
  const chosen = exact.length >= 1 && exact.length < pass.length ? exact : pass;
  let result: PairResult;
  if (chosen.length === 1) {
    result =
      near.some((x) => x.exactTitle) && !chosen[0].exactTitle
        ? done(
            'review',
            chosen[0].id,
            `Another book with the same title nearly passes: ${near.find((x) => x.exactTitle)!.why}`,
          )
        : done('auto', chosen[0].id, chosen[0].why);
  } else {
    // Copies of one book in Calibre: the same words and an author in common.
    const books = chosen.map((x) => byId.get(x.id)!);
    const k0 = enTitleForm(books[0].title);
    const copies = books.every(
      (e) =>
        enTitleForm(e.title) === k0 &&
        e.authors.some((x) => books[0].authors.some((y) => sameAuthor(x, y))),
    );
    if (copies) {
      const best = [...books].sort(
        (p, q) =>
          Number(q.series !== null) - Number(p.series !== null) ||
          enEbookTerms(q.tags).ids.length - enEbookTerms(p.tags).ids.length ||
          p.id - q.id,
      )[0];
      result = done(
        'auto',
        best.id,
        `${books.length} copies of this book in Calibre (${books.map((e) => e.id).join(', ')}): the one with its series and the most genres and tags`,
      );
    } else
      result = done(
        'review',
        chosen[0].id,
        `${chosen.length} Calibre books pass: ${chosen.map((x) => x.id).join(', ')}`,
      );
  }
  // Q15b and several books in one: a book that passes is only offered.
  const rw = reviewWhy(a);
  if (rw && result.class === 'auto') return { ...result, class: 'review', reason: rw };
  return result;
}

// ---------------------------------------------------------------------------------------------
// The index: books by each author's last name, and by their whole title and main title.

const lastName = (n: string): string => {
  const w = englishWords(n.replace(/\bph\.?\s*d\b\.?/gi, ' ')).filter(
    (x) => !['phd', 'md', 'dr', 'jr', 'sr', 'mr', 'mrs', 'ms', 'prof'].includes(x),
  );
  return w[w.length - 1] ?? '';
};

export function enAddToIndex(idx: EbookIndex, books: Iterable<EbookFacts>): EbookIndex {
  const add = (m: Map<string, EbookFacts[]>, k: string, e: EbookFacts) => {
    if (!k) return;
    const l = m.get(k);
    if (l) l.push(e);
    else m.set(k, [e]);
  };
  for (const e of books) {
    // Any author word: "Liu Cixin" and "Cixin Liu" are one person (sameAuthor decides).
    for (const a of new Set(e.authors.flatMap((n) => englishWords(n)))) add(idx.byAuthor, a, e);
    const keys = new Set([enTitleForm(e.title), mainWords(e.title).join(' ')]);
    for (const k of keys) add(idx.byTitle, k, e);
  }
  return idx;
}

export function enCandidatesOf(a: AudioFacts, idx: EbookIndex): EbookFacts[] {
  const out = new Map<number, EbookFacts>();
  for (const name of a.authors) {
    const k = lastName(name);
    if (!k) continue;
    for (const e of idx.byAuthor.get(k) ?? []) out.set(e.id, e);
  }
  for (const t of [a.title, ...a.otherTitles])
    for (const k of new Set([enTitleForm(t), mainWords(t).join(' ')]))
      for (const e of idx.byTitle.get(k) ?? []) out.set(e.id, e);
  return [...out.values()].sort((x, y) => x.id - y.id);
}

/** The recording's title names the series (whole words), as the Japanese rule asks. */
export function enTitleNamesSeries(title: string, series: string): boolean {
  const s = englishWords(series).filter((w) => w !== 'series');
  if (!s.length) return false;
  const t = englishWords(title);
  for (let i = 0; i + s.length <= t.length; i++) if (s.every((w, j) => t[i + j] === w)) return true;
  return false;
}
