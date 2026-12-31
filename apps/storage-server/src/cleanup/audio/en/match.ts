/**
 * Stage 4's checks for the English library (WP22a, english-audiobooks.md "Lookups and checks").
 * Pure. The same five checks as the Japanese library's (online-match.ts) with English names:
 * title (T1-T6 on both sides, WP21c's short-title guards), author (case, dots, spaces and accents
 * folded), printed number (the name's book number against the record's series numbers), length
 * (whole, or a half or third of a recording in several files), narrator (the tags' against the
 * record's). The result has the Japanese shape, so the walk, the samples, the one-record rule
 * and the gate are shared.
 */
import type { Check, CheckName, Evaluation, MatchSettings, UnitFacts } from '../online-match';
import type { StoreRecord } from '../online-pages';
import {
  authorOf,
  narratorOf,
  personKeyEn,
  productionTitleKey,
  restKeyEn,
  seriesNameEn,
  storeTitleFacts,
  nameFacts,
} from './names';

/** Character-pair share (Dice) of two keys. */
function pairShare(a: string, b: string): number {
  if (a.length < 2 || b.length < 2) return a === b ? 1 : 0;
  const pairs = (s: string) => {
    const m = new Map<string, number>();
    for (let i = 0; i < s.length - 1; i++) {
      const p = s.slice(i, i + 2);
      m.set(p, (m.get(p) ?? 0) + 1);
    }
    return m;
  };
  const pa = pairs(a);
  const pb = pairs(b);
  let both = 0;
  for (const [p, n] of pa) both += Math.min(n, pb.get(p) ?? 0);
  return (2 * both) / (a.length - 1 + (b.length - 1));
}

/** A podcast or one of its episodes: Audible lists them among the audiobooks, but none is one. */
export const isPodcast = (r: { extra?: unknown } | null | undefined): boolean =>
  (r?.extra as { content_type?: unknown } | undefined)?.content_type === 'Podcast';

/** A title's comparison key without a leading article. */
export function titleKey(t: string): string {
  return restKeyEn(t.replace(/^\s*(?:the|a|an)\s+/i, ''));
}

/** The store's titles a file title may agree with: the title, and the title with its subtitle. */
export function storeTitles(r: { title: string; subtitle?: string | null }): string[] {
  const t = storeTitleFacts(r.title).title;
  const out = [t];
  if (r.subtitle) out.push(`${t}: ${storeTitleFacts(r.subtitle).title}`);
  return out;
}

export function titlesAgreeEn(
  file: string[],
  store: string[],
  score: number,
  guard: { minChars: number; minShare: number } | null,
): { ok: boolean; best: number; partial: string | null } {
  let best = 0;
  let partial: string | null = null;
  for (const f of file) {
    const fk = titleKey(nameFacts(f).title || f);
    if (!fk) continue;
    for (const st of store) {
      const sk = titleKey(st);
      if (!sk) continue;
      if (fk === sk) return { ok: true, best: 1, partial: null };
      const short = Math.min(fk.length, sk.length);
      const long = Math.max(fk.length, sk.length);
      const enough = !guard || (short >= guard.minChars && short / long >= guard.minShare);
      const why = `${short} of ${long} characters`;
      if (short >= 2 && (fk.includes(sk) || sk.includes(fk))) {
        if (enough) return { ok: true, best: 1, partial: null };
        partial ??= why;
        continue;
      }
      const s = pairShare(fk, sk);
      if (enough) best = Math.max(best, s);
      else if (s >= score) partial ??= why;
    }
  }
  const ok = best >= score;
  return { ok, best: Math.round(best * 1000) / 1000, partial: ok ? null : partial };
}

/** Some name is the same person on both sides. */
export function peopleAgreeEn(file: string[], store: string[]): boolean {
  const fk = file.map(personKeyEn).filter((x) => x.length >= 2);
  const sk = store.map(personKeyEn).filter((x) => x.length >= 2);
  return fk.some((f) => sk.some((s) => f === s || f.includes(s) || s.includes(f)));
}

/** The numbers the record's series give (Audible's sequence as printed: "1", "3.5"). */
export function storeNumbers(r: StoreRecord): string[] {
  const out = new Set<string>();
  for (const s of r.series) {
    const m = /^\s*(\d+(?:\.\d+)?)/.exec((s.sequence ?? '').normalize('NFKC'));
    if (m) out.add(String(Number(m[1])));
  }
  return [...out];
}

export function evaluateEn(
  unit: UnitFacts,
  r: StoreRecord,
  s: MatchSettings,
  opts: { viaNameAsin?: boolean } = {},
): Evaluation {
  const checks = {} as Record<CheckName, Check>;
  const titles = [unit.title, ...unit.otherTitles];
  const guard = opts.viaNameAsin ? null : { minChars: s.titleMinChars, minShare: s.titleMinShare };
  const st = storeTitles(r);
  let titlePartial = false;
  if (opts.viaNameAsin && !titleKey(unit.title)) {
    checks.title = {
      ok: true,
      unknown: true,
      file: unit.title || null,
      store: r.title,
      detail: 'the file has no title; the ASIN in its name chose the record',
    };
  } else if (foreignLanguage(r)) {
    checks.title = {
      ok: false,
      file: unit.title,
      store: r.title,
      detail: `the record is the ${foreignLanguage(r)} edition`,
    };
  } else {
    const t = titlesAgreeEn(titles, st, s.titleScore, guard);
    titlePartial = !t.ok && t.partial !== null;
    checks.title = {
      ok: t.ok,
      file: unit.title,
      store: st.length > 1 ? st[1] : st[0],
      detail: t.ok
        ? undefined
        : t.partial
          ? `only inside a longer title: ${t.partial}`
          : `score ${t.best}`,
    };
  }

  checks.author =
    unit.authors.length === 0 || r.authors.length === 0
      ? { ok: true, unknown: true, file: unit.authors, store: r.authors }
      : { ok: peopleAgreeEn(unit.authors, r.authors), file: unit.authors, store: r.authors };

  // The book number: only when the name prints one and the record is in a numbered series.
  const nums = storeNumbers(r);
  if (unit.volume === null || nums.length === 0) {
    checks.volume = {
      ok: true,
      unknown: true,
      file: unit.volume,
      store: nums,
      detail: unit.volume !== null ? 'the store gives no series number' : undefined,
    };
  } else {
    const ok = nums.some((n) => Number(n) === Number(unit.volume));
    checks.volume = {
      ok,
      file: unit.volume,
      store: nums,
      detail: ok ? undefined : 'other book of the series',
    };
  }

  let fraction: Evaluation['fraction'] = null;
  if (unit.seconds === null || r.seconds === null) {
    checks.runtime = { ok: false, file: unit.seconds, store: r.seconds, detail: 'length unknown' };
  } else {
    const tol = s.runtimeMinutes * 60;
    const tries: (1 | 2 | 3)[] = unit.files > 1 ? [1, 2, 3] : [1];
    for (const k of tries) {
      if (Math.abs(unit.seconds / k - r.seconds) <= tol) {
        fraction = k;
        break;
      }
    }
    const diffMin = Math.round(((r.seconds - unit.seconds) / 60) * 10) / 10;
    checks.runtime = {
      ok: fraction === 1,
      file: Math.round(unit.seconds),
      store: r.seconds,
      detail:
        fraction === 1
          ? `${diffMin >= 0 ? '+' : ''}${diffMin} min`
          : fraction
            ? `matches 1/${fraction} of the files' total length`
            : `store ${diffMin >= 0 ? '+' : ''}${diffMin} min`,
    };
  }

  const storeNarr = r.narrators.map(narratorOf).filter((x): x is string => !!x);
  checks.narrator =
    unit.narrators.length === 0 || storeNarr.length === 0
      ? { ok: true, unknown: true, file: unit.narrators, store: r.narrators }
      : {
          ok: peopleAgreeEn(unit.narrators, storeNarr),
          file: unit.narrators,
          store: r.narrators,
        };

  const order: CheckName[] = ['title', 'author', 'volume', 'runtime', 'narrator'];
  // A podcast's maker is never the book's author, whatever its title says it reads.
  if (isPodcast(r)) checks.author = { ...checks.author, ok: false };
  const failed = order.filter((c) => !checks[c].ok);
  return { checks, failed, fraction, titlePartial, pass: failed.length === 0 };
}

/**
 * The record's language when Audible names one that isn't English (an English library never
 * takes a translation: The Stand's German edition matched the English uncut reading's length
 * within a minute; stop 1). Null when English or not given.
 */
export function foreignLanguage(r: StoreRecord): string | null {
  const l = String((r.extra as { language?: unknown }).language ?? '')
    .trim()
    .toLowerCase();
  return l && l !== 'english' && l !== 'en' && !l.startsWith('en-') && !l.startsWith('en_')
    ? l
    : null;
}

/** Pre-check of a search hit: title and length (as the Japanese `hitWorthReading`). */
export function hitWorthReadingEn(
  unit: UnitFacts,
  hit: { title: string; seconds: number | null; record?: StoreRecord },
  s: MatchSettings,
): boolean {
  if (hit.record && foreignLanguage(hit.record)) return false;
  const st = hit.record ? storeTitles(hit.record) : [storeTitleFacts(hit.title).title];
  const guard = { minChars: s.titleMinChars, minShare: s.titleMinShare };
  if (!titlesAgreeEn([unit.title, ...unit.otherTitles], st, s.titleScore, guard).ok) return false;
  if (hit.seconds === null || unit.seconds === null) return true;
  const tol = s.runtimeMinutes * 60;
  const tries = unit.files > 1 ? [1, 2, 3] : [1];
  return tries.some((k) => Math.abs(unit.seconds! / k - hit.seconds!) <= tol);
}

/**
 * US and UK records of one production: the same narrators, lengths within `toleranceSeconds`
 * (the length check's 2 minutes: stop 1 found the US and UK records of one production 2 min
 * apart, Lady of the Lake 1,218 / 1,216 and Judgment Day 737 / 735) and one title in common,
 * title or subtitle, a leading article aside (US "Judgment Day: Science of Discworld IV", UK
 * "The Science of Discworld IV: Judgement Day"). Another product of the same reading with its
 * own title ("The Lady of the Lake: Booktrack Edition", music added) is not the same
 * production. They are one edition, not two (the record whose ASIN is in the name, else US, is
 * kept).
 */
export function sameProduction(a: StoreRecord, b: StoreRecord, toleranceSeconds = 120): boolean {
  if (
    a.seconds === null ||
    b.seconds === null ||
    Math.abs(a.seconds - b.seconds) > toleranceSeconds
  )
    return false;
  const na = a.narrators.map(personKeyEn).sort().join('|');
  const nb = b.narrators.map(personKeyEn).sort().join('|');
  if (na === '' || na !== nb) return false;
  const keys = (r: StoreRecord) =>
    [r.title, r.subtitle]
      .filter((t): t is string => !!t)
      .map(productionTitleKey)
      .filter(Boolean);
  const kb = keys(b);
  return keys(a).some((k) => kb.includes(k));
}

/** The exact-title tie-break of the one-record rule, English names. */
export function exactTitleEn(unit: UnitFacts, store: StoreRecord): boolean {
  const f = titleKey(unit.fullTitle ?? unit.title);
  return f !== '' && storeTitles(store).some((t) => titleKey(t) === f);
}

/**
 * WP22a (the user, stop 1): a recording with no store record of its own borrows its SERIES from
 * a record of another edition of the same book (a Nigel Planer reading from the Stephen Briggs
 * edition, a GraphicAudio or BBC Radio dramatization from the novel's reading). Only the series:
 * every other field stays the recording's own. Guards:
 * - the record is English, unabridged, and lists a series;
 * - its title (or subtitle) is one of the file's titles, a leading article aside;
 * - its first author agrees with one the names give; with no author in the names, one of its
 *   series names is a folder's or the names' series ("Discworld");
 * - a number the names print ("05 - Sourcery") agrees with one of its series numbers; a title
 *   of 4 characters or fewer ("It", "Mort", "Eric") needs that number or the author;
 * - every passing record agrees on the series (names and numbers), else nothing is borrowed.
 * US records are preferred when any passes (the one-production convention).
 */
export function pickLender(
  facts: UnitFacts,
  names: { series: { name: string | null; number: string } | null } | null,
  pool: StoreRecord[],
): { rec: StoreRecord | null; note: string | null } {
  // Each name also by its part after the last " - " ("1 Mistborn - The Final Empire").
  const fileTitles = [facts.title, ...facts.otherTitles];
  const fileKeys = new Set(
    [...fileTitles, ...fileTitles.map((t) => t.split(/\s+[-–]\s+/).pop() ?? '')]
      .map(titleKey)
      .filter(Boolean),
  );
  // Folder and series names, and each name's part before its first " - " without a leading
  // number ("1 Mistborn - The Final Empire" → "Mistborn").
  const seriesHints = new Set(
    [
      ...facts.otherTitles,
      ...(facts.seriesTitles ?? []),
      names?.series?.name ?? '',
      ...fileTitles.map((t) =>
        t.includes(' - ') ? t.split(/\s+[-–]\s+/)[0].replace(/^\s*\d+\s+/, '') : '',
      ),
    ]
      .map(titleKey)
      .filter(Boolean),
  );
  // People only: "GraphicAudio" in an artist tag is no author.
  const authorKeys = facts.authors
    .map(authorOf)
    .filter((a): a is string => !!a)
    .map(personKeyEn)
    .filter(Boolean);
  const num = names?.series?.number ?? facts.volume ?? null;
  const n = num !== null && /^\d+(?:\.\d+)?$/.test(num) ? Number(num) : null;
  const ok = (r: StoreRecord): boolean => {
    if (foreignLanguage(r) || !r.series.length) return false;
    const format = String((r.extra as { format_type?: unknown }).format_type ?? '').toLowerCase();
    if (format && format !== 'unabridged') return false;
    const titles = [r.title, r.subtitle].filter((t): t is string => !!t).map(titleKey);
    if (!titles.some((t) => fileKeys.has(t))) return false;
    const first = r.authors.map(authorOf).find((a): a is string => !!a);
    const authorOk =
      !!first &&
      authorKeys.some((k) => k === personKeyEn(first) || k.startsWith(personKeyEn(first)));
    // A folder's series name inside the store's or the other way ("Mistborn" / "The Mistborn
    // Saga"), five characters at least.
    const seriesOk = r.series.some((s) => {
      const k = titleKey(seriesNameEn(s.name));
      return [...seriesHints].some(
        (h) => h.length >= 5 && k.length >= 5 && (k.includes(h) || h.includes(k)),
      );
    });
    const numbers = r.series
      .map((s) => Number((s.sequence ?? '').trim()))
      .filter((x) => Number.isFinite(x) && x > 0);
    if (n !== null && numbers.length && !numbers.includes(n)) return false;
    // A narrator in the artist tag ("Nigel Planer") reads as an author: the folder's series
    // with the same printed number proves the book as well as the author would.
    const seriesAndNumber = seriesOk && n !== null && numbers.includes(n);
    if (authorKeys.length ? !authorOk && !seriesAndNumber : !seriesOk) return false;
    if (titleKey(facts.title).length <= 4 && n === null && !authorOk) return false;
    return true;
  };
  const seen = new Set<string>();
  const passing = pool.filter((r) => {
    const k = `${r.source}:${r.id}`;
    if (seen.has(k)) return false;
    seen.add(k);
    return ok(r);
  });
  if (!passing.length) return { rec: null, note: null };
  const us = passing.filter((r) => r.source === 'audible-us');
  const use = us.length ? us : passing;
  // Editions agree when one's series hold every other's (stop 1: the 2023 Penguin editions of
  // Discworld list only "Discworld 33", the Stephen Briggs edition "Discworld 33" with its
  // sub-series): the fullest lends. Two lists neither of which holds the other disagree.
  const keys = (r: StoreRecord) =>
    new Set(r.series.map((s) => `${titleKey(seriesNameEn(s.name))}#${(s.sequence ?? '').trim()}`));
  const fullest = [...use].sort((a, b) => keys(b).size - keys(a).size)[0];
  const top = keys(fullest);
  if (use.some((r) => [...keys(r)].some((k) => !top.has(k))))
    return {
      rec: null,
      note: `editions disagree on the series: ${use.map((r) => `${r.source}:${r.id}`).join(', ')}`,
    };
  return { rec: fullest, note: null };
}
