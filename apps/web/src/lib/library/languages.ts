/**
 * @license BSD-3-Clause
 * Copyright (c) 2026, ッツ Reader Authors
 * All rights reserved.
 */

/*
 * Book languages for the Library's `lang:` search (2026-12-07, "One tag across languages, and
 * lang:"). Calibre keeps a book's Languages as ISO 639 three-letter codes (jpn, eng, zho, nld…),
 * which the index copies into books.languages; an upload's EPUB says its own (dc:language, a
 * BCP 47 tag such as "ja" or "en-US"), turned into the same three-letter code here.
 *
 * A search may name a language by either code, in any case: ja = jpn, en = eng, fr = fra = fre.
 * Pure code (no DOM): the server runs it from the query bundle.
 */

/** ISO 639-1 → ISO 639-2/T (the code Calibre stores). */
const TWO_TO_THREE: Readonly<Record<string, string>> = {
  aa: 'aar',
  ab: 'abk',
  ae: 'ave',
  af: 'afr',
  ak: 'aka',
  am: 'amh',
  an: 'arg',
  ar: 'ara',
  as: 'asm',
  av: 'ava',
  ay: 'aym',
  az: 'aze',
  ba: 'bak',
  be: 'bel',
  bg: 'bul',
  bi: 'bis',
  bm: 'bam',
  bn: 'ben',
  bo: 'bod',
  br: 'bre',
  bs: 'bos',
  ca: 'cat',
  ce: 'che',
  ch: 'cha',
  co: 'cos',
  cr: 'cre',
  cs: 'ces',
  cu: 'chu',
  cv: 'chv',
  cy: 'cym',
  da: 'dan',
  de: 'deu',
  dv: 'div',
  dz: 'dzo',
  ee: 'ewe',
  el: 'ell',
  en: 'eng',
  eo: 'epo',
  es: 'spa',
  et: 'est',
  eu: 'eus',
  fa: 'fas',
  ff: 'ful',
  fi: 'fin',
  fj: 'fij',
  fo: 'fao',
  fr: 'fra',
  fy: 'fry',
  ga: 'gle',
  gd: 'gla',
  gl: 'glg',
  gn: 'grn',
  gu: 'guj',
  gv: 'glv',
  ha: 'hau',
  he: 'heb',
  hi: 'hin',
  ho: 'hmo',
  hr: 'hrv',
  ht: 'hat',
  hu: 'hun',
  hy: 'hye',
  hz: 'her',
  ia: 'ina',
  id: 'ind',
  ie: 'ile',
  ig: 'ibo',
  ii: 'iii',
  ik: 'ipk',
  io: 'ido',
  is: 'isl',
  it: 'ita',
  iu: 'iku',
  ja: 'jpn',
  jv: 'jav',
  ka: 'kat',
  kg: 'kon',
  ki: 'kik',
  kj: 'kua',
  kk: 'kaz',
  kl: 'kal',
  km: 'khm',
  kn: 'kan',
  ko: 'kor',
  kr: 'kau',
  ks: 'kas',
  ku: 'kur',
  kv: 'kom',
  kw: 'cor',
  ky: 'kir',
  la: 'lat',
  lb: 'ltz',
  lg: 'lug',
  li: 'lim',
  ln: 'lin',
  lo: 'lao',
  lt: 'lit',
  lu: 'lub',
  lv: 'lav',
  mg: 'mlg',
  mh: 'mah',
  mi: 'mri',
  mk: 'mkd',
  ml: 'mal',
  mn: 'mon',
  mr: 'mar',
  ms: 'msa',
  mt: 'mlt',
  my: 'mya',
  na: 'nau',
  nb: 'nob',
  nd: 'nde',
  ne: 'nep',
  ng: 'ndo',
  nl: 'nld',
  nn: 'nno',
  no: 'nor',
  nr: 'nbl',
  nv: 'nav',
  ny: 'nya',
  oc: 'oci',
  oj: 'oji',
  om: 'orm',
  or: 'ori',
  os: 'oss',
  pa: 'pan',
  pi: 'pli',
  pl: 'pol',
  ps: 'pus',
  pt: 'por',
  qu: 'que',
  rm: 'roh',
  rn: 'run',
  ro: 'ron',
  ru: 'rus',
  rw: 'kin',
  sa: 'san',
  sc: 'srd',
  sd: 'snd',
  se: 'sme',
  sg: 'sag',
  si: 'sin',
  sk: 'slk',
  sl: 'slv',
  sm: 'smo',
  sn: 'sna',
  so: 'som',
  sq: 'sqi',
  sr: 'srp',
  ss: 'ssw',
  st: 'sot',
  su: 'sun',
  sv: 'swe',
  sw: 'swa',
  ta: 'tam',
  te: 'tel',
  tg: 'tgk',
  th: 'tha',
  ti: 'tir',
  tk: 'tuk',
  tl: 'tgl',
  tn: 'tsn',
  to: 'ton',
  tr: 'tur',
  ts: 'tso',
  tt: 'tat',
  tw: 'twi',
  ty: 'tah',
  ug: 'uig',
  uk: 'ukr',
  ur: 'urd',
  uz: 'uzb',
  ve: 'ven',
  vi: 'vie',
  vo: 'vol',
  wa: 'wln',
  wo: 'wol',
  xh: 'xho',
  yi: 'yid',
  yo: 'yor',
  za: 'zha',
  zh: 'zho',
  zu: 'zul'
};

/** ISO 639-2/B codes that differ from their /T code. */
const B_TO_T: Readonly<Record<string, string>> = {
  alb: 'sqi',
  arm: 'hye',
  baq: 'eus',
  bur: 'mya',
  chi: 'zho',
  cze: 'ces',
  dut: 'nld',
  fre: 'fra',
  geo: 'kat',
  ger: 'deu',
  gre: 'ell',
  ice: 'isl',
  mac: 'mkd',
  mao: 'mri',
  may: 'msa',
  per: 'fas',
  rum: 'ron',
  slo: 'slk',
  tib: 'bod',
  wel: 'cym'
};

const THREE_TO_TWO: ReadonlyMap<string, string> = new Map(
  Object.entries(TWO_TO_THREE).map(([two, three]) => [three, two])
);

/**
 * The three-letter code (ISO 639-2/T, as Calibre stores it) of a language code or tag: "ja",
 * "JPN", "en-US", "fre" → "jpn", "jpn", "eng", "fra". A three-letter code not in the tables
 * (another ISO 639-3 language, "grc") stays as it is. Null when it is no language code.
 */
export function normalizeLangCode(code: string): string | null {
  const primary = code.trim().toLowerCase().split(/[-_]/)[0];
  if (/^[a-z]{2}$/.test(primary)) return TWO_TO_THREE[primary] ?? null;
  if (/^[a-z]{3}$/.test(primary)) return B_TO_T[primary] ?? primary;
  return null;
}

/** The two-letter code of a three-letter one, when it has one ("jpn" → "ja"). */
export function shortLangCode(code: string): string {
  return THREE_TO_TWO.get(code) ?? code;
}

/** Every language with a two-letter code, by its English name. */
export function languageChoices(): { id: string; label: string }[] {
  return (
    Object.entries(TWO_TO_THREE)
      .map(([id, code]) => ({ id, label: languageName(code) }))
      .filter(({ id, label }) => label !== TWO_TO_THREE[id])
      // The browser gives two codes one name (Twi is "Akan" too): it is offered once.
      .filter(({ label }, i, all) => all.findIndex((l) => l.label === label) === i)
      .sort((a, b) => a.label.localeCompare(b.label))
  );
}

const NAMES: Readonly<Record<string, string>> = {
  jpn: 'Japanese',
  eng: 'English',
  zho: 'Chinese',
  kor: 'Korean',
  fra: 'French',
  deu: 'German',
  spa: 'Spanish',
  ita: 'Italian',
  rus: 'Russian',
  nld: 'Dutch',
  por: 'Portuguese'
};

let displayNames: { of(code: string): string | undefined } | null | undefined;

/**
 * A language's English name ("jpn" → "Japanese"): the browser's or Node's own list when it has
 * one (Intl.DisplayNames, feature-detected), else a short built-in list, else the code.
 */
export function languageName(code: string): string {
  if (displayNames === undefined) {
    try {
      displayNames =
        typeof Intl !== 'undefined' && 'DisplayNames' in Intl
          ? new Intl.DisplayNames(['en'], { type: 'language', fallback: 'none' })
          : null;
    } catch {
      displayNames = null;
    }
  }
  try {
    const name = displayNames?.of(shortLangCode(code));
    if (name) return name;
  } catch {
    // An unknown code: the fallbacks below.
  }
  return NAMES[code] ?? code;
}

/**
 * A book's languages as stored (Calibre's three-letter codes), cleaned: each one normalized, the
 * unreadable ones dropped, no repeats, in order.
 */
export function bookLanguages(codes: readonly string[] | null | undefined): string[] {
  const out: string[] = [];
  for (const c of codes ?? []) {
    const n = normalizeLangCode(c);
    if (n && !out.includes(n)) out.push(n);
  }
  return out;
}

/** A `lang:` search term's values (parse.ts): three-letter codes, `none`, `only`. */
export interface LangQuery {
  codes: readonly string[];
  none: boolean;
  only: boolean;
}

/**
 * Whether a book's languages match a `lang:` term (the server's SQL does the same, search-sql.ts):
 * a book without a language matches only `none`; otherwise any of its languages is one asked
 * for, or with `only` (lang:=ja) every one of them is.
 */
export function languagesMatch(
  languages: readonly string[] | null | undefined,
  q: LangQuery
): boolean {
  const own = bookLanguages(languages);
  if (own.length === 0) return q.none;
  return q.only ? own.every((c) => q.codes.includes(c)) : own.some((c) => q.codes.includes(c));
}
