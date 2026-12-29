/*
 * GENERATED FILE, DO NOT EDIT. The storage server library search parser, bundled from
 * the web app (apps/web/src/lib/library/query/server-entry.ts).
 * Rebuild with `pnpm build:server-query` in apps/web after changing that code.
 * build: 62630e55fd3a2a55
 */
var __defProp = Object.defineProperty;
var __getOwnPropDesc = Object.getOwnPropertyDescriptor;
var __getOwnPropNames = Object.getOwnPropertyNames;
var __hasOwnProp = Object.prototype.hasOwnProperty;
var __export = (target, all) => {
  for (var name in all)
    __defProp(target, name, { get: all[name], enumerable: true });
};
var __copyProps = (to, from, except, desc) => {
  if (from && typeof from === "object" || typeof from === "function") {
    for (let key of __getOwnPropNames(from))
      if (!__hasOwnProp.call(to, key) && key !== except)
        __defProp(to, key, { get: () => from[key], enumerable: !(desc = __getOwnPropDesc(from, key)) || desc.enumerable });
  }
  return to;
};
var __toCommonJS = (mod) => __copyProps(__defProp({}, "__esModule", { value: true }), mod);

// src/lib/library/query/server-entry.ts
var server_entry_exports = {};
__export(server_entry_exports, {
  AUDIENCE_TERMS: () => AUDIENCE_TERMS,
  DEFAULT_KEPT_RULES: () => DEFAULT_KEPT_RULES,
  DEFAULT_SCORE_PARAMS: () => DEFAULT_SCORE_PARAMS,
  DEFAULT_TAG_LABEL_MODE: () => DEFAULT_TAG_LABEL_MODE,
  FacetIndex: () => FacetIndex,
  QUERY_FIELDS: () => FIELDS,
  QUERY_LIMITS: () => QUERY_LIMITS,
  QUERY_STATUSES: () => QUERY_STATUSES,
  TAG_TERMS: () => TAG_TERMS,
  TERM_SEPARATOR: () => TERM_SEPARATOR,
  USER_TERM_PREFIX: () => USER_TERM_PREFIX,
  answerIs: () => answerIs,
  audienceWord: () => audienceWord,
  bookHasTag: () => bookHasTag,
  bookLanguages: () => bookLanguages,
  bookTags: () => bookTags,
  facetCounts: () => facetCounts,
  facetGroups: () => facetGroups,
  facetTotals: () => facetTotals,
  figureKey: () => figureKey,
  figureMatches: () => figureMatches,
  figureSortValue: () => figureSortValue,
  figureTermValue: () => figureTermValue,
  formerNames: () => formerNames,
  isTagLabelMode: () => isTagLabelMode,
  labelGuard: () => labelGuard,
  labelView: () => labelView,
  languageName: () => languageName,
  languagesMatch: () => languagesMatch,
  lastMonths: () => lastMonths,
  libraryOverview: () => libraryOverview,
  newBits: () => newBits,
  normalizeLangCode: () => normalizeLangCode,
  panelLabel: () => panelLabel,
  panelPicks: () => panelPicks,
  parseQuery: () => parseQuery,
  pickFigure: () => pickFigure,
  queryLabelLang: () => queryLabelLang,
  seriesFigures: () => seriesFigures,
  setBit: () => setBit,
  setUserTerms: () => setUserTerms,
  shortLangCode: () => shortLangCode,
  termGroupName: () => termGroupName,
  termOfGroupName: () => termOfGroupName,
  termOfLabel: () => termOfLabel,
  termRaises: () => termRaises,
  termsVersion: () => termsVersion,
  userTermInputs: () => userTermInputs,
  usesBookState: () => usesBookState,
  usesRegex: () => usesRegex,
  withoutPanel: () => withoutPanel,
  worksFigure: () => worksFigure
});
module.exports = __toCommonJS(server_entry_exports);

// src/lib/library/query/fold.ts
function foldForSearch(text) {
  return text.normalize("NFKC").toLowerCase();
}

// src/lib/library/tag-kinds.ts
var FORMAT_LABELS = [
  "ライトノベル",
  "小説",
  "ノンフィクション",
  "マンガ",
  "画像のみ"
];
var GENRE_LABELS = [
  "ファンタジー",
  "異世界",
  "恋愛",
  "ラブコメ",
  "コメディ",
  "バトル・アクション",
  "冒険",
  "学園",
  "日常",
  "ヒューマンドラマ",
  "青春",
  "ミステリー・サスペンス",
  "ホラー・怪異",
  "SF",
  "歴史・時代",
  "戦記・ミリタリー",
  "百合",
  "ボーイズラブ",
  "ティーンズラブ",
  "お色気",
  "官能",
  "スポーツ"
];
var SUBJECT_LABELS = [
  "ビジネス・経済",
  "自己啓発",
  "心理",
  "恋愛・人間関係",
  "歴史",
  "哲学・思想",
  "宗教",
  "科学・技術",
  "社会",
  "評論・文学研究",
  "エッセイ",
  "暮らし・健康・料理",
  "趣味・実用",
  "学習・資格"
];
var STORY_TAG_LABELS = [
  "男性主人公",
  "女性主人公",
  "転生",
  "ハーレム",
  "魔法",
  "最強主人公",
  "悪役令嬢",
  "乙女ゲーム",
  "ゲーム要素",
  "ダンジョン",
  "剣と魔法",
  "ダーク",
  "現代",
  "貴族",
  "ほのぼの",
  "家族",
  "強いヒロイン",
  "モンスター",
  "復讐",
  "タイムトラベル",
  "サバイバル",
  "魔法学園",
  "性転換",
  "超能力",
  "動物",
  "幼なじみ",
  "ドラゴン",
  "騎士",
  "悪魔・魔族・魔王",
  "商売・経営",
  "料理・グルメ",
  "エルフ",
  "ロボット・メカ",
  "魔女",
  "メイド",
  "姫",
  "結婚",
  "吸血鬼",
  "モンスター娘",
  "スローライフ",
  "犯罪",
  "成長",
  "友情"
];
var ADAPTATION_LABELS = ["アニメ化", "コミカライズ"];
var FORMAT_LABELS_EN = [
  "Light novel",
  "Novel",
  "Nonfiction",
  "Manga",
  "Image-only"
];
var GENRE_LABELS_EN = [
  "Fantasy",
  "Isekai",
  "Romance",
  "Romantic comedy",
  "Comedy",
  "Action",
  "Adventure",
  "School",
  "Slice of life",
  "Drama",
  "Coming of age",
  "Mystery & suspense",
  "Horror & supernatural",
  "Sci-fi",
  "Historical",
  "War & military",
  "Girls' love",
  "Boys' love",
  "Teens' love",
  "Ecchi",
  "Adult",
  "Sports"
];
var SUBJECT_LABELS_EN = [
  "Business & economics",
  "Self-help",
  "Psychology",
  "Love & relationships",
  "History",
  "Philosophy",
  "Religion",
  "Science & technology",
  "Society",
  "Criticism & literary studies",
  "Essays",
  "Health & lifestyle",
  "Hobbies & how-to",
  "Study & qualifications"
];
var STORY_TAG_LABELS_EN = [
  "Male protagonist",
  "Female protagonist",
  "Reincarnation",
  "Harem",
  "Magic",
  "Overpowered protagonist",
  "Villainess",
  "Otome game",
  "Game elements",
  "Dungeon",
  "Sword and sorcery",
  "Dark",
  "Modern day",
  "Nobility",
  "Heartwarming",
  "Family",
  "Strong female lead",
  "Monsters",
  "Revenge",
  "Time travel",
  "Survival",
  "Magic academy",
  "Gender bender",
  "Superpowers",
  "Animals",
  "Childhood friend",
  "Dragons",
  "Knights",
  "Demons and demon lords",
  "Business",
  "Food and cooking",
  "Elves",
  "Mecha",
  "Witches",
  "Maids",
  "Princesses",
  "Marriage",
  "Vampires",
  "Monster girls",
  "Slow life",
  "Crime",
  "Personal growth",
  "Friendship"
];
var ADAPTATION_LABELS_EN = ["Anime adaptation", "Manga adaptation"];
var RANK = new Map(
  [
    [GENRE_LABELS, GENRE_LABELS_EN],
    [SUBJECT_LABELS, SUBJECT_LABELS_EN],
    [STORY_TAG_LABELS, STORY_TAG_LABELS_EN],
    [ADAPTATION_LABELS, ADAPTATION_LABELS_EN]
  ].flatMap(
    (lists, kind) => lists.flatMap((list) => list.map((label, i) => [label, kind * 1e3 + i]))
  )
);
var USER_RANK = /* @__PURE__ */ new Map();
var RANK_KINDS = ["genre", "subject", "story", "adaptation"];
var USER_RANK_FROM = 500;
function setUserRanks(tags) {
  const next = /* @__PURE__ */ new Map();
  tags.forEach((tag, i) => {
    const kind = RANK_KINDS.indexOf(tag.kind);
    if (kind < 0) return;
    for (const name of tag.names) {
      if ((!RANK.has(name) || MOVED.has(name)) && !FORMATS.has(name) && !next.has(name)) {
        next.set(name, kind * 1e3 + USER_RANK_FROM + i / (tags.length + 1) * 499);
      }
    }
  });
  USER_RANK = next;
}
var STARTED_AS = /* @__PURE__ */ new Map();
var MOVED = /* @__PURE__ */ new Set();
function setStartedAs(names, moved) {
  STARTED_AS = names;
  MOVED = moved;
}
var startedAs = (tag) => STARTED_AS.get(tag) ?? tag;
var ALL_FORMATS = [...FORMAT_LABELS, ...FORMAT_LABELS_EN];
var FORMATS = new Set(ALL_FORMATS);
var FORMAT_IDS = [
  "fmt_light_novel",
  "fmt_novel",
  "fmt_nonfiction",
  "fmt_manga",
  "fmt_image_only"
];
var GENRE_IDS = [
  "fantasy",
  "isekai",
  "romance",
  "romcom",
  "comedy",
  "action",
  "adventure",
  "school",
  "slice",
  "drama",
  "youth",
  "mystery",
  "horror",
  "scifi",
  "historical",
  "war",
  "yuri",
  "bl",
  "tl",
  "ecchi",
  "adult",
  "sports"
];
var SUBJECT_IDS = [
  "nf_business",
  "nf_selfhelp",
  "nf_psych",
  "nf_relationships",
  "nf_history",
  "nf_philosophy",
  "nf_religion",
  "nf_science",
  "nf_society",
  "nf_criticism",
  "nf_essay",
  "nf_living",
  "nf_hobby",
  "nf_study"
];
var STORY_TAG_IDS = [
  "male_lead",
  "female_lead",
  "reincarnation",
  "harem",
  "magic",
  "op_lead",
  "villainess",
  "otome_game",
  "game_world",
  "dungeon",
  "sword_sorcery",
  "dark",
  "modern",
  "nobility",
  "heartwarming",
  "family",
  "strong_heroine",
  "monsters",
  "revenge",
  "time_travel",
  "survival",
  "magic_academy",
  "gender_bender",
  "superpowers",
  "animals",
  "childhood_friend",
  "dragons",
  "knights",
  "demons",
  "business",
  "cooking",
  "elf",
  "mecha",
  "witch",
  "maid",
  "princess",
  "marriage",
  "vampire",
  "monster_girls",
  "slow_life",
  "crime",
  "personal_growth",
  "friendship"
];
var ADAPTATION_IDS = ["anime", "manga"];

// src/lib/library/tag-terms.ts
var KINDS = [
  ["genre", GENRE_IDS, GENRE_LABELS, GENRE_LABELS_EN],
  ["subject", SUBJECT_IDS, SUBJECT_LABELS, SUBJECT_LABELS_EN],
  ["story", STORY_TAG_IDS, STORY_TAG_LABELS, STORY_TAG_LABELS_EN],
  ["adaptation", ADAPTATION_IDS, ADAPTATION_LABELS, ADAPTATION_LABELS_EN],
  ["format", FORMAT_IDS, FORMAT_LABELS, FORMAT_LABELS_EN]
];
var BUILT_IN_TERMS = KINDS.flatMap(
  ([kind, ids, ja, en]) => ids.map((id, i) => ({ id, kind, ja: ja[i], en: en[i] }))
);
var TERMS = [...BUILT_IN_TERMS];
var STARTED = new Map(
  BUILT_IN_TERMS.map((t) => [t.id, { ...t }])
);
var FORMER = /* @__PURE__ */ new Map();
function formerNames(term) {
  return FORMER.get(term.id) ?? [];
}
var TAG_TERMS = TERMS;
var labelsOf = (terms) => terms.flatMap((term) => [
  [term.ja, { term, lang: "ja" }],
  [term.en, { term, lang: "en" }]
]);
var BUILT_IN_LABELS = new Map(labelsOf(BUILT_IN_TERMS));
var BY_LABEL = BUILT_IN_LABELS;
var BY_ID = new Map(BUILT_IN_TERMS.map((t) => [t.id, t]));
var USER_TERM_PREFIX = "user:";
var GROUP_KIND = {
  genre: "genre",
  subject: "subject",
  tag: "story",
  adaptation: "adaptation"
};
var userInput = [];
var version = 0;
var listeners = [];
function termsVersion() {
  return version;
}
function onTermsChange(listener) {
  listeners.push(listener);
}
function userTermInputs() {
  return userInput;
}
function cleanInputs(list) {
  const seen = /* @__PURE__ */ new Set();
  const out = [];
  for (const raw of Array.isArray(list) ? list : []) {
    if (!raw || typeof raw.id !== "string" || raw.id === "" || typeof raw.group !== "string") {
      continue;
    }
    const start = raw.start === true && STARTED.has(raw.id);
    if (!start && !GROUP_KIND[raw.group] || seen.has(raw.id)) continue;
    const name = (v) => typeof v === "string" && v.trim() !== "" ? v.trim() : null;
    const ja = name(raw.ja);
    const en = name(raw.en);
    if (ja === null && en === null) continue;
    seen.add(raw.id);
    const names = (v) => Array.isArray(v) ? v.map(name).filter((n) => n !== null) : [];
    const had = { ja: names(raw.former?.ja), en: names(raw.former?.en) };
    out.push({
      id: raw.id,
      group: raw.group,
      ja,
      en,
      ...start ? { start: true } : {},
      ...had.ja.length || had.en.length ? { former: had } : {}
    });
  }
  return out.sort((a, b) => a.id < b.id ? -1 : a.id > b.id ? 1 : 0);
}
function setUserTerms(list) {
  const input = cleanInputs(list);
  if (JSON.stringify(input) === JSON.stringify(userInput)) return false;
  const before = new Map(TERMS.slice(BUILT_IN_TERMS.length).map((t) => [t.id, t]));
  const former = /* @__PURE__ */ new Map();
  const startedAs2 = /* @__PURE__ */ new Map();
  const moved = /* @__PURE__ */ new Set();
  for (const term of BUILT_IN_TERMS) Object.assign(term, STARTED.get(term.id));
  for (const tag of input) {
    const term = tag.start && BUILT_IN_TERMS.find((t) => t.id === tag.id);
    if (!term) continue;
    const start = STARTED.get(term.id);
    term.ja = tag.ja ?? start.ja;
    term.en = tag.en ?? start.en;
    const kind = GROUP_KIND[tag.group];
    if (kind && start.kind !== "format" && kind !== start.kind) {
      term.kind = kind;
      moved.add(start.ja).add(start.en);
    }
    for (const lang of ["ja", "en"]) {
      const had = [.../* @__PURE__ */ new Set([start[lang], ...tag.former?.[lang] ?? []])];
      for (const name of [term[lang], ...had])
        if (name !== start[lang]) startedAs2.set(name, start[lang]);
      const names = had.filter((n) => n !== term[lang]).map((name) => ({ name, lang }));
      if (names.length) former.set(term.id, [...former.get(term.id) ?? [], ...names]);
    }
  }
  const labels = new Map(labelsOf(BUILT_IN_TERMS));
  for (const term of BUILT_IN_TERMS)
    for (const f of former.get(term.id) ?? []) labels.set(f.name, { term, lang: f.lang });
  const taken = new Set([...labels.keys()].map((l) => l.toLowerCase()));
  const terms = [];
  const ranks = [];
  for (const tag of input) {
    const kind = GROUP_KIND[tag.group];
    if (tag.start) {
      const start = STARTED.get(tag.id);
      if (!moved.has(start.ja)) continue;
      const term2 = BY_ID.get(tag.id);
      const names2 = [term2.ja, term2.en, ...(former.get(tag.id) ?? []).map((f) => f.name)];
      ranks.push({ kind, names: names2 });
      continue;
    }
    const had = [...tag.former?.ja ?? [], ...tag.former?.en ?? []];
    const names = [tag.ja, tag.en, ...had].filter((n) => n !== null);
    ranks.push({ kind, names });
    const { ja, en } = tag;
    if (ja === null || en === null || ja === en) continue;
    if (taken.has(ja.toLowerCase()) || taken.has(en.toLowerCase())) continue;
    if (ja.toLowerCase() === en.toLowerCase()) continue;
    const id = `${USER_TERM_PREFIX}${tag.id}`;
    const old = before.get(id);
    const term = old && old.kind === kind && old.ja === ja && old.en === en ? old : { id, kind, ja, en };
    terms.push(term);
    taken.add(ja.toLowerCase());
    taken.add(en.toLowerCase());
    labels.set(ja, { term, lang: "ja" });
    labels.set(en, { term, lang: "en" });
    for (const lang of ["ja", "en"])
      for (const name of tag.former?.[lang] ?? []) {
        if (taken.has(name.toLowerCase())) continue;
        taken.add(name.toLowerCase());
        labels.set(name, { term, lang });
        former.set(id, [...former.get(id) ?? [], { name, lang }]);
      }
  }
  FORMER = former;
  setStartedAs(startedAs2, moved);
  userInput = input;
  TERMS.splice(BUILT_IN_TERMS.length, TERMS.length - BUILT_IN_TERMS.length, ...terms);
  BY_LABEL = labels;
  BY_ID = new Map(TERMS.map((t) => [t.id, t]));
  setUserRanks(ranks);
  version += 1;
  for (const listener of listeners) listener();
  return true;
}
function termOfLabel(name) {
  return BY_LABEL.get(name);
}
var NONFICTION = "fmt_nonfiction";
var FICTION_FORMATS = /* @__PURE__ */ new Set(["fmt_light_novel", "fmt_novel", "fmt_manga"]);
function labelGuard(term, lang) {
  if (lang !== "en") return null;
  const kind = STARTED.get(term.id)?.kind ?? term.kind;
  if (kind === "genre" || kind === "story" || kind === "adaptation") return "nf";
  if (kind === "subject") return "fic";
  return null;
}
function termRaises(term) {
  if (term.id === NONFICTION) return "nf";
  return FICTION_FORMATS.has(term.id) ? "fic" : null;
}
function bookGuards(tags) {
  const out = /* @__PURE__ */ new Set();
  for (const tag of tags) {
    const label = BY_LABEL.get(tag);
    const raised = label ? termRaises(label.term) : null;
    if (raised) out.add(raised);
  }
  return out;
}
function bookTags(tags) {
  let guards = null;
  return tags.map((tag) => {
    const label = BY_LABEL.get(tag);
    if (!label) return { tag, term: null, lang: null, plain: false };
    const guard = labelGuard(label.term, label.lang);
    if (guard && (guards ??= bookGuards(tags)).has(guard)) {
      return { tag, term: null, lang: null, plain: true };
    }
    return { tag, term: label.term, lang: label.lang, plain: false };
  });
}
var TERM_SEPARATOR = " · ";
function termOfGroupName(name) {
  const label = BY_LABEL.get(name);
  if (label) return label.term;
  const parts = name.split(TERM_SEPARATOR);
  if (parts.length !== 2) return void 0;
  const a = BY_LABEL.get(parts[0]);
  const b = BY_LABEL.get(parts[1]);
  return a && b && a.term === b.term && a.lang !== b.lang ? a.term : void 0;
}
function bookHasTag(tags, name) {
  if (tags.includes(name)) return true;
  const term = termOfGroupName(name);
  if (!term) return false;
  return bookTags(tags).some((t) => t.term === term);
}
var TAG_LABEL_MODES = ["both", "used", "most"];
var DEFAULT_TAG_LABEL_MODE = "both";
function isTagLabelMode(value) {
  return typeof value === "string" && TAG_LABEL_MODES.includes(value);
}
function labelView(counts, mode, only = null) {
  return {
    mode,
    mixed: counts.ja > 0 && counts.en > 0,
    majority: counts.en > counts.ja ? "en" : "ja",
    only
  };
}
function termGroupName(term, counts, view) {
  if (view.only) return term[view.only];
  const first = counts.ja === counts.en ? view.majority : counts.ja > counts.en ? "ja" : "en";
  const second = first === "ja" ? "en" : "ja";
  if (!view.mixed) return term[counts[first] > 0 ? first : second];
  switch (view.mode) {
    case "most":
      return term[first];
    case "used":
      return counts.ja > 0 && counts.en > 0 ? `${term[first]}${TERM_SEPARATOR}${term[second]}` : term[counts[first] > 0 ? first : second];
    default:
      return `${term[first]}${TERM_SEPARATOR}${term[second]}`;
  }
}
function queryLabelLang(query) {
  const langs = /* @__PURE__ */ new Set();
  for (const t of query.terms) {
    if (t.type !== "lang" || t.negated || t.none || t.codes.length !== 1) continue;
    if (t.codes[0] === "jpn") langs.add("ja");
    else if (t.codes[0] === "eng") langs.add("en");
  }
  return langs.size === 1 ? [...langs][0] : null;
}

// src/lib/library/audience.ts
var AUDIENCE_TERMS = [
  { id: "audience-male", kind: "audience", word: "male", ja: "男性向け", en: "For male readers" },
  {
    id: "audience-female",
    kind: "audience",
    word: "female",
    ja: "女性向け",
    en: "For female readers"
  },
  { id: "audience-bl", kind: "audience", word: "bl", ja: "BL", en: "Boys’ love" },
  { id: "audience-tl", kind: "audience", word: "tl", ja: "TL", en: "Teens’ love" },
  { id: "audience-unknown", kind: "audience", word: "unknown", ja: "不明", en: "Not known" }
];
var BY_NAME = new Map(
  AUDIENCE_TERMS.flatMap((t) => [
    [t.word, t.word],
    [foldForSearch(t.ja), t.word]
  ])
);
function audienceWord(typed) {
  return BY_NAME.get(foldForSearch(typed));
}
var genre = (ja) => TAG_TERMS.find((t) => t.ja === ja);
var AUDIENCE_GENRES = {
  bl: genre("ボーイズラブ"),
  tl: genre("ティーンズラブ")
};
function answerIs(value, word) {
  switch (word) {
    case "male":
      return value === 1 || value === 3;
    case "female":
      return value === 2 || value === 3;
    case "unknown":
      return value === 4;
    default:
      return false;
  }
}

// src/lib/library/languages.ts
var TWO_TO_THREE = {
  aa: "aar",
  ab: "abk",
  ae: "ave",
  af: "afr",
  ak: "aka",
  am: "amh",
  an: "arg",
  ar: "ara",
  as: "asm",
  av: "ava",
  ay: "aym",
  az: "aze",
  ba: "bak",
  be: "bel",
  bg: "bul",
  bi: "bis",
  bm: "bam",
  bn: "ben",
  bo: "bod",
  br: "bre",
  bs: "bos",
  ca: "cat",
  ce: "che",
  ch: "cha",
  co: "cos",
  cr: "cre",
  cs: "ces",
  cu: "chu",
  cv: "chv",
  cy: "cym",
  da: "dan",
  de: "deu",
  dv: "div",
  dz: "dzo",
  ee: "ewe",
  el: "ell",
  en: "eng",
  eo: "epo",
  es: "spa",
  et: "est",
  eu: "eus",
  fa: "fas",
  ff: "ful",
  fi: "fin",
  fj: "fij",
  fo: "fao",
  fr: "fra",
  fy: "fry",
  ga: "gle",
  gd: "gla",
  gl: "glg",
  gn: "grn",
  gu: "guj",
  gv: "glv",
  ha: "hau",
  he: "heb",
  hi: "hin",
  ho: "hmo",
  hr: "hrv",
  ht: "hat",
  hu: "hun",
  hy: "hye",
  hz: "her",
  ia: "ina",
  id: "ind",
  ie: "ile",
  ig: "ibo",
  ii: "iii",
  ik: "ipk",
  io: "ido",
  is: "isl",
  it: "ita",
  iu: "iku",
  ja: "jpn",
  jv: "jav",
  ka: "kat",
  kg: "kon",
  ki: "kik",
  kj: "kua",
  kk: "kaz",
  kl: "kal",
  km: "khm",
  kn: "kan",
  ko: "kor",
  kr: "kau",
  ks: "kas",
  ku: "kur",
  kv: "kom",
  kw: "cor",
  ky: "kir",
  la: "lat",
  lb: "ltz",
  lg: "lug",
  li: "lim",
  ln: "lin",
  lo: "lao",
  lt: "lit",
  lu: "lub",
  lv: "lav",
  mg: "mlg",
  mh: "mah",
  mi: "mri",
  mk: "mkd",
  ml: "mal",
  mn: "mon",
  mr: "mar",
  ms: "msa",
  mt: "mlt",
  my: "mya",
  na: "nau",
  nb: "nob",
  nd: "nde",
  ne: "nep",
  ng: "ndo",
  nl: "nld",
  nn: "nno",
  no: "nor",
  nr: "nbl",
  nv: "nav",
  ny: "nya",
  oc: "oci",
  oj: "oji",
  om: "orm",
  or: "ori",
  os: "oss",
  pa: "pan",
  pi: "pli",
  pl: "pol",
  ps: "pus",
  pt: "por",
  qu: "que",
  rm: "roh",
  rn: "run",
  ro: "ron",
  ru: "rus",
  rw: "kin",
  sa: "san",
  sc: "srd",
  sd: "snd",
  se: "sme",
  sg: "sag",
  si: "sin",
  sk: "slk",
  sl: "slv",
  sm: "smo",
  sn: "sna",
  so: "som",
  sq: "sqi",
  sr: "srp",
  ss: "ssw",
  st: "sot",
  su: "sun",
  sv: "swe",
  sw: "swa",
  ta: "tam",
  te: "tel",
  tg: "tgk",
  th: "tha",
  ti: "tir",
  tk: "tuk",
  tl: "tgl",
  tn: "tsn",
  to: "ton",
  tr: "tur",
  ts: "tso",
  tt: "tat",
  tw: "twi",
  ty: "tah",
  ug: "uig",
  uk: "ukr",
  ur: "urd",
  uz: "uzb",
  ve: "ven",
  vi: "vie",
  vo: "vol",
  wa: "wln",
  wo: "wol",
  xh: "xho",
  yi: "yid",
  yo: "yor",
  za: "zha",
  zh: "zho",
  zu: "zul"
};
var B_TO_T = {
  alb: "sqi",
  arm: "hye",
  baq: "eus",
  bur: "mya",
  chi: "zho",
  cze: "ces",
  dut: "nld",
  fre: "fra",
  geo: "kat",
  ger: "deu",
  gre: "ell",
  ice: "isl",
  mac: "mkd",
  mao: "mri",
  may: "msa",
  per: "fas",
  rum: "ron",
  slo: "slk",
  tib: "bod",
  wel: "cym"
};
var THREE_TO_TWO = new Map(
  Object.entries(TWO_TO_THREE).map(([two, three]) => [three, two])
);
function normalizeLangCode(code) {
  const primary = code.trim().toLowerCase().split(/[-_]/)[0];
  if (/^[a-z]{2}$/.test(primary)) return TWO_TO_THREE[primary] ?? null;
  if (/^[a-z]{3}$/.test(primary)) return B_TO_T[primary] ?? primary;
  return null;
}
function shortLangCode(code) {
  return THREE_TO_TWO.get(code) ?? code;
}
var NAMES = {
  jpn: "Japanese",
  eng: "English",
  zho: "Chinese",
  kor: "Korean",
  fra: "French",
  deu: "German",
  spa: "Spanish",
  ita: "Italian",
  rus: "Russian",
  nld: "Dutch",
  por: "Portuguese"
};
var displayNames;
function languageName(code) {
  if (displayNames === void 0) {
    try {
      displayNames = typeof Intl !== "undefined" && "DisplayNames" in Intl ? new Intl.DisplayNames(["en"], { type: "language", fallback: "none" }) : null;
    } catch {
      displayNames = null;
    }
  }
  try {
    const name = displayNames?.of(shortLangCode(code));
    if (name) return name;
  } catch {
  }
  return NAMES[code] ?? code;
}
function bookLanguages(codes) {
  const out = [];
  for (const c of codes ?? []) {
    const n = normalizeLangCode(c);
    if (n && !out.includes(n)) out.push(n);
  }
  return out;
}
function languagesMatch(languages, q) {
  const own = bookLanguages(languages);
  if (own.length === 0) return q.none;
  return q.only ? own.every((c) => q.codes.includes(c)) : own.some((c) => q.codes.includes(c));
}

// src/lib/library/query/parse.ts
var QUERY_LIMITS = {
  /** Characters in the whole query. */
  maxLength: 500,
  /** Terms after parsing (empty terms don't count). */
  maxTerms: 16,
  /** Regular expressions in one query (each one costs a scan). */
  maxRegexes: 3,
  /** Characters in one regular expression body. */
  maxRegexLength: 200
};
var QUERY_STATUSES = ["unread", "reading", "completed", "dropped", "next"];
var QUERY_BOOKMETER_LISTS = ["read", "reading", "stacked", "wish"];
var QUERY_HARDCOVER_LISTS = ["read", "reading", "wish", "paused", "dnf"];
var QueryError = class extends Error {
  constructor(message, start, end) {
    super(message);
    this.start = start;
    this.end = end;
  }
};
var FIELDS = [
  "title",
  "author",
  "illustrator",
  "series",
  "tag",
  "chars",
  "words",
  "level",
  "rating",
  "ratings",
  "readers",
  "kept",
  "myrating",
  "status",
  "favorite",
  "on",
  "bookmeter",
  "hardcover",
  "added",
  "lang",
  "audience"
];
var FIELD_RE = /^(title|author|illustrator|series|tag|chars|words|level|ratings|rating|readers|kept|myrating|status|favorite|on|bookmeter|hardcover|added|lang|audience)[:：]/i;
var FIELD_LOOKAHEAD = Math.max(...FIELDS.map((f) => f.length)) + 1;
function isSpace(ch) {
  return ch !== void 0 && /\s/.test(ch);
}
function checkRegex(source, ignoreCase, start, end) {
  if (source.length > QUERY_LIMITS.maxRegexLength) {
    throw new QueryError(
      `A pattern can be at most ${QUERY_LIMITS.maxRegexLength} characters long.`,
      start,
      end
    );
  }
  try {
    new RegExp(source, ignoreCase ? "iu" : "u");
  } catch (error) {
    const detail = error instanceof Error ? error.message.replace(/^Invalid regular expression: /, "") : "";
    throw new QueryError(`That pattern isn't valid${detail ? `: ${detail}` : ""}.`, start, end);
  }
  return { kind: "regex", source, ignoreCase };
}
var Scanner = class {
  constructor(text) {
    this.text = text;
  }
  pos = 0;
  regexCount = 0;
  get done() {
    return this.pos >= this.text.length;
  }
  peek(offset = 0) {
    return this.text[this.pos + offset];
  }
  skipSpace() {
    while (!this.done && isSpace(this.peek())) this.pos += 1;
  }
  /** Reads until whitespace (or, with `stopAtComma`, a comma). */
  readBare(stopAtComma) {
    const from = this.pos;
    while (!this.done && !isSpace(this.peek()) && !(stopAtComma && this.peek() === ",")) {
      this.pos += 1;
    }
    return this.text.slice(from, this.pos);
  }
  /** At a '"': reads to the closing quote or the end of the query. */
  readQuoted() {
    this.pos += 1;
    const from = this.pos;
    while (!this.done && this.peek() !== '"') this.pos += 1;
    const value = this.text.slice(from, this.pos);
    if (!this.done) this.pos += 1;
    return value;
  }
  /**
   * At a '/': reads /body/flags when it is a complete pattern; otherwise returns null and
   * leaves the position unchanged (then it is plain text). `stopAtComma` ends the flags
   * at a comma (field value lists).
   */
  tryReadRegex(stopAtComma) {
    const start = this.pos;
    let i = this.pos + 1;
    let inClass = false;
    while (i < this.text.length) {
      const ch = this.text[i];
      if (ch === "\\") {
        i += 2;
        continue;
      }
      if (ch === "[") inClass = true;
      else if (ch === "]") inClass = false;
      else if (ch === "/" && !inClass) break;
      i += 1;
    }
    if (i >= this.text.length) return null;
    const source = this.text.slice(start + 1, i);
    let j = i + 1;
    while (j < this.text.length && !isSpace(this.text[j]) && !(stopAtComma && this.text[j] === ",")) {
      j += 1;
    }
    const flags = this.text.slice(i + 1, j);
    if (source === "") {
      if (flags !== "") return null;
      this.pos = j;
      return { kind: "text", value: "", exact: false };
    }
    if (flags !== "" && flags !== "i" && flags !== "I") {
      throw new QueryError(
        "Only the i flag (ignore case) can follow a /pattern/. To search for a slash, put the text in quotes.",
        start,
        j
      );
    }
    this.regexCount += 1;
    if (this.regexCount > QUERY_LIMITS.maxRegexes) {
      throw new QueryError(
        `A search can use at most ${QUERY_LIMITS.maxRegexes} patterns.`,
        start,
        j
      );
    }
    this.pos = j;
    return checkRegex(source, flags !== "", start, j);
  }
};
function parseCharsNumber(raw) {
  const thousands = /^(\d+(?:\.\d+)?)k$/i.exec(raw);
  if (thousands) return Math.round(Number(thousands[1]) * 1e3);
  if (!/^\d[\d,_]*$/.test(raw)) return null;
  const value = Number(raw.replace(/[,_]/g, ""));
  return Number.isSafeInteger(value) ? value : null;
}
var CHARS_HELP = "Use chars:<150000, chars:>=50k or chars:50000-150000.";
var WORDS_HELP = "Use words:<80000, words:>=50k or words:50000-100000.";
var LEVEL_HELP = "Use level:<25, level:>=30 or level:20-29.";
function parseLevelNumber(raw) {
  if (!/^\d+$/.test(raw)) return null;
  const value = Number(raw);
  return Number.isSafeInteger(value) ? value : null;
}
function parseRange(raw, start, end, field = "chars") {
  const HELP = field === "chars" ? CHARS_HELP : field === "words" ? WORDS_HELP : LEVEL_HELP;
  const parseNumber = field === "level" ? parseLevelNumber : parseCharsNumber;
  if (raw === "") throw new QueryError(`${field}: needs a number. ${HELP}`, start, end);
  const range = /^([^-]+)-([^-]+)$/.exec(raw);
  if (range) {
    const low = parseNumber(range[1]);
    const high = parseNumber(range[2]);
    if (low === null || high === null) {
      throw new QueryError(`"${raw}" isn't a number range. ${HELP}`, start, end);
    }
    if (low > high) {
      throw new QueryError("The first number of a range must be the smaller one.", start, end);
    }
    return { min: low, max: high };
  }
  const compare = /^(<=|>=|<|>|=)?(.*)$/.exec(raw);
  const op = compare[1] ?? "=";
  const value = parseNumber(compare[2]);
  if (value === null) throw new QueryError(`"${raw}" isn't a number. ${HELP}`, start, end);
  switch (op) {
    case "<":
      return { min: null, max: value - 1 };
    case "<=":
      return { min: null, max: value };
    case ">":
      return { min: value + 1, max: null };
    case ">=":
      return { min: value, max: null };
    default:
      return { min: value, max: value };
  }
}
var STARS_HELP = (f) => `Use ${f}:>=4, ${f}:<3.5 or ${f}:4-4.5.`;
var COUNT_HELP = (f) => `Use ${f}:>=100, ${f}:<50 or ${f}:1k-5k.`;
function parseStarsNumber(raw) {
  const m = /^(\d)(?:\.(\d))?$/.exec(raw);
  if (!m) return null;
  const v = Number(m[1]) * 10 + Number(m[2] ?? 0);
  return v <= 50 ? v : null;
}
function parseStarsRange(raw, start, end, field) {
  const HELP = STARS_HELP(field);
  if (raw === "") throw new QueryError(`${field}: needs a number of stars. ${HELP}`, start, end);
  const range = /^([^-]+)-([^-]+)$/.exec(raw);
  if (range) {
    const low = parseStarsNumber(range[1]);
    const high = parseStarsNumber(range[2]);
    if (low === null || high === null) {
      throw new QueryError(`"${raw}" isn't a range of stars (0 to 5). ${HELP}`, start, end);
    }
    if (low > high) {
      throw new QueryError("The first number of a range must be the smaller one.", start, end);
    }
    return { min: low, max: high };
  }
  const compare = /^(<=|>=|<|>|=)?(.*)$/.exec(raw);
  const value = parseStarsNumber(compare[2]);
  if (value === null)
    throw new QueryError(`"${raw}" isn't a number of stars (0 to 5). ${HELP}`, start, end);
  switch (compare[1]) {
    case "<":
      return { min: null, max: value - 1 };
    case "<=":
      return { min: null, max: value };
    case ">":
      return { min: value + 1, max: null };
    case ">=":
      return { min: value, max: null };
    case "=":
      return { min: value, max: value };
    default:
      return compare[2].includes(".") ? { min: value, max: value } : { min: value, max: Math.min(50, value + 9) };
  }
}
function parseCountRange(raw, start, end, field) {
  try {
    return parseRange(raw, start, end, "chars");
  } catch (err) {
    if (!(err instanceof QueryError)) throw err;
    const reason = raw === "" ? `${field}: needs a number.` : `"${raw}" isn't a number.`;
    throw new QueryError(
      err.message.startsWith("The first number") ? err.message : `${reason} ${COUNT_HELP(field)}`,
      start,
      end
    );
  }
}
var KEPT_HELP = "Use kept:>=70, kept:<50 or kept:50-80 (percent).";
function parseKeptRange(raw, start, end) {
  const pct = (v) => {
    const m = /^(\d{1,3})[%％]?$/.exec(v);
    if (!m) return null;
    const n = Number(m[1]);
    return n <= 100 ? n : null;
  };
  if (raw === "") throw new QueryError(`kept: needs a percent. ${KEPT_HELP}`, start, end);
  const range = /^([^-]+)-([^-]+)$/.exec(raw);
  if (range) {
    const low = pct(range[1]);
    const high = pct(range[2]);
    if (low === null || high === null) {
      throw new QueryError(
        `"${raw}" isn't a range of percents (0 to 100). ${KEPT_HELP}`,
        start,
        end
      );
    }
    if (low > high) {
      throw new QueryError("The first number of a range must be the smaller one.", start, end);
    }
    return { min: low, max: high };
  }
  const compare = /^(<=|>=|<|>|=)?(.*)$/.exec(raw);
  const value = pct(compare[2]);
  if (value === null)
    throw new QueryError(`"${raw}" isn't a percent (0 to 100). ${KEPT_HELP}`, start, end);
  switch (compare[1]) {
    case "<":
      return { min: null, max: value - 1 };
    case "<=":
      return { min: null, max: value };
    case ">":
      return { min: value + 1, max: null };
    case ">=":
      return { min: value, max: null };
    default:
      return { min: value, max: value };
  }
}
var ADDED_HELP = "Use added:2026-11, added:2026, added:>=2026-09 or added:2026-09..2026-11.";
function daysInMonth(year, month) {
  return new Date(Date.UTC(year, month, 0)).getUTCDate();
}
var pad2 = (n) => String(n).padStart(2, "0");
function dateBounds(raw) {
  const m = /^(\d{4})(?:-(\d{1,2})(?:-(\d{1,2}))?)?$/.exec(raw);
  if (!m) return null;
  const year = Number(m[1]);
  if (m[2] === void 0) return [`${m[1]}-01-01`, `${m[1]}-12-31`];
  const month = Number(m[2]);
  if (month < 1 || month > 12) return null;
  const ym = `${m[1]}-${pad2(month)}`;
  if (m[3] === void 0) return [`${ym}-01`, `${ym}-${pad2(daysInMonth(year, month))}`];
  const day = Number(m[3]);
  if (day < 1 || day > daysInMonth(year, month)) return null;
  return [`${ym}-${pad2(day)}`, `${ym}-${pad2(day)}`];
}
function prevDay(day) {
  const d = /* @__PURE__ */ new Date(`${day}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() - 1);
  return d.toISOString().slice(0, 10);
}
function nextDay(day) {
  const d = /* @__PURE__ */ new Date(`${day}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() + 1);
  return d.toISOString().slice(0, 10);
}
function parseAddedRange(raw, start, end) {
  if (raw === "") throw new QueryError(`added: needs a date. ${ADDED_HELP}`, start, end);
  const range = /^(.+)\.\.(.+)$/.exec(raw);
  if (range) {
    const low = dateBounds(range[1]);
    const high = dateBounds(range[2]);
    if (!low || !high)
      throw new QueryError(`"${raw}" isn't a date range. ${ADDED_HELP}`, start, end);
    if (low[0] > high[1]) {
      throw new QueryError("The first date of a range must be the earlier one.", start, end);
    }
    return { min: low[0], max: high[1] };
  }
  const compare = /^(<=|>=|<|>|=)?(.*)$/.exec(raw);
  const bounds = dateBounds(compare[2]);
  if (!bounds) throw new QueryError(`"${raw}" isn't a date. ${ADDED_HELP}`, start, end);
  switch (compare[1]) {
    case "<":
      return { min: null, max: prevDay(bounds[0]) };
    case "<=":
      return { min: null, max: bounds[1] };
    case ">":
      return { min: nextDay(bounds[1]), max: null };
    case ">=":
      return { min: bounds[0], max: null };
    default:
      return { min: bounds[0], max: bounds[1] };
  }
}
var LANG_HELP = "Use a language code such as ja, en or jpn, or none.";
function parseLangs(raw, start, end) {
  const only = raw.startsWith("=");
  const words = parseWordList(only ? raw.slice(1) : raw);
  if (words.length === 0) throw new QueryError(`lang: needs a language. ${LANG_HELP}`, start, end);
  const codes = [];
  let none = false;
  for (const w of words) {
    if (w === "none") {
      none = true;
      continue;
    }
    const code = normalizeLangCode(w);
    if (!code || w.includes("-")) {
      throw new QueryError(`"${w}" isn't a language code. ${LANG_HELP}`, start, end);
    }
    if (!codes.includes(code)) codes.push(code);
  }
  return { codes, none, only };
}
var AUDIENCE_HELP = "male, female, bl, tl or unknown.";
function parseAudience(raw, start, end) {
  const typed = raw.replace(/^=/, "").split(",").map((w) => w.trim().replace(/^"(.*)"$/, "$1")).filter(Boolean);
  if (typed.length === 0)
    throw new QueryError(`audience: needs a value: ${AUDIENCE_HELP}`, start, end);
  const values = [];
  for (const w of typed) {
    const word = audienceWord(w);
    if (!word) throw new QueryError(`“${w}” isn't an audience. Use ${AUDIENCE_HELP}`, start, end);
    if (!values.includes(word)) values.push(word);
  }
  return values;
}
function parseWordList(raw) {
  return raw.split(",").map((w) => w.trim().toLowerCase()).filter((w) => w !== "");
}
function parseField(s, field, negated, start) {
  const valueStart = s.pos;
  if (field === "chars" || field === "words" || field === "level" || field === "rating" || field === "ratings" || field === "readers" || field === "kept" || field === "myrating" || field === "status" || field === "favorite" || field === "on" || field === "bookmeter" || field === "hardcover" || field === "added" || field === "audience" || field === "lang") {
    const raw = s.readBare(false);
    const end = s.pos;
    if (field === "lang")
      return { type: "lang", negated, start, end, ...parseLangs(raw, start, end) };
    if (field === "audience")
      return { type: "audience", negated, start, end, values: parseAudience(raw, start, end) };
    if (field === "chars")
      return { type: "chars", negated, start, end, ...parseRange(raw, start, end) };
    if (field === "words")
      return { type: "words", negated, start, end, ...parseRange(raw, start, end, "words") };
    if (field === "level")
      return { type: "level", negated, start, end, ...parseRange(raw, start, end, "level") };
    if (field === "rating" || field === "myrating")
      return { type: field, negated, start, end, ...parseStarsRange(raw, start, end, field) };
    if (field === "ratings" || field === "readers")
      return { type: field, negated, start, end, ...parseCountRange(raw, start, end, field) };
    if (field === "kept")
      return { type: "kept", negated, start, end, ...parseKeptRange(raw, start, end) };
    if (field === "added")
      return { type: "added", negated, start, end, ...parseAddedRange(raw, start, end) };
    const words = parseWordList(raw);
    if (field === "on") {
      if (words.length === 1 && words[0] === "device") {
        return { type: "device", negated, start, end };
      }
      if (words.length === 1 && words[0] === "audio") {
        return { type: "deviceAudio", negated, start, end };
      }
      throw new QueryError(
        "Use on:device (the books on this device) or on:audio (their audio is on this device).",
        start,
        end
      );
    }
    if (field === "bookmeter") {
      const lists = QUERY_BOOKMETER_LISTS.join(", ");
      if (words.length === 0)
        throw new QueryError(`bookmeter: needs a list: ${lists}.`, start, end);
      const values = [];
      for (const w of words) {
        if (!QUERY_BOOKMETER_LISTS.includes(w)) {
          throw new QueryError(`"${w}" isn't a 読書メーター list. Use ${lists}.`, start, end);
        }
        if (!values.includes(w)) values.push(w);
      }
      return { type: "bookmeter", negated, start, end, values };
    }
    if (field === "hardcover") {
      const lists = QUERY_HARDCOVER_LISTS.join(", ");
      if (words.length === 0)
        throw new QueryError(`hardcover: needs a shelf: ${lists}.`, start, end);
      const values = [];
      for (const w of words) {
        if (!QUERY_HARDCOVER_LISTS.includes(w)) {
          throw new QueryError(`"${w}" isn't a Hardcover shelf. Use ${lists}.`, start, end);
        }
        if (!values.includes(w)) values.push(w);
      }
      return { type: "hardcover", negated, start, end, values };
    }
    if (field === "status") {
      if (words.length === 0) {
        throw new QueryError(`status: needs a value: ${QUERY_STATUSES.join(", ")}.`, start, end);
      }
      const values = [];
      for (const w of words) {
        if (!QUERY_STATUSES.includes(w)) {
          throw new QueryError(
            `"${w}" isn't a status. Use ${QUERY_STATUSES.join(", ")}.`,
            start,
            end
          );
        }
        if (!values.includes(w)) values.push(w);
      }
      return { type: "status", negated, start, end, values };
    }
    if (words.length !== 1 || words[0] !== "yes" && words[0] !== "no") {
      throw new QueryError("Use favorite:yes or favorite:no.", start, end);
    }
    return { type: "favorite", negated, start, end, value: words[0] === "yes" };
  }
  let exact = false;
  if (s.peek() === "=") {
    exact = true;
    s.pos += 1;
  }
  const matchers = [];
  for (; ; ) {
    if (s.done || isSpace(s.peek())) break;
    if (s.peek() === ",") {
      s.pos += 1;
      continue;
    }
    if (s.peek() === '"') {
      const value2 = s.readQuoted();
      if (value2 !== "") matchers.push({ kind: "text", value: value2, exact });
      continue;
    }
    if (s.peek() === "/") {
      const regex = s.tryReadRegex(true);
      if (regex) {
        if (regex.kind === "regex") matchers.push(regex);
        continue;
      }
    }
    const value = s.readBare(true);
    if (value !== "") matchers.push({ kind: "text", value, exact });
  }
  if (matchers.length === 0) {
    throw new QueryError(
      `${field}: needs a value, e.g. ${field}:"name".`,
      start,
      Math.max(s.pos, valueStart)
    );
  }
  return { type: "field", field, negated, start, end: s.pos, matchers };
}
function parseTerm(s) {
  const start = s.pos;
  let negated = false;
  if (s.peek() === "-") {
    negated = true;
    s.pos += 1;
    if (s.done || isSpace(s.peek())) return null;
  }
  const fieldMatch = FIELD_RE.exec(s.text.slice(s.pos, s.pos + FIELD_LOOKAHEAD));
  if (fieldMatch) {
    s.pos += fieldMatch[0].length;
    return parseField(s, fieldMatch[1].toLowerCase(), negated, start);
  }
  if (s.peek() === '"') {
    const value2 = s.readQuoted();
    if (value2 === "") return null;
    return {
      type: "any",
      negated,
      start,
      end: s.pos,
      matcher: { kind: "text", value: value2, exact: false }
    };
  }
  if (s.peek() === "/") {
    const regex = s.tryReadRegex(false);
    if (regex) {
      if (regex.kind === "text") return null;
      return { type: "any", negated, start, end: s.pos, matcher: regex };
    }
  }
  const value = s.readBare(false);
  if (value === "") return null;
  return {
    type: "any",
    negated,
    start,
    end: s.pos,
    matcher: { kind: "text", value, exact: false }
  };
}
function parseQuery(text) {
  try {
    if (text.length > QUERY_LIMITS.maxLength) {
      throw new QueryError(
        `A search can be at most ${QUERY_LIMITS.maxLength} characters long.`,
        QUERY_LIMITS.maxLength,
        text.length
      );
    }
    const s = new Scanner(text);
    const terms = [];
    for (; ; ) {
      s.skipSpace();
      if (s.done) break;
      const before = s.pos;
      const term = parseTerm(s);
      if (s.pos === before) s.pos += 1;
      if (!term) continue;
      terms.push(term);
      if (terms.length > QUERY_LIMITS.maxTerms) {
        throw new QueryError(
          `A search can have at most ${QUERY_LIMITS.maxTerms} parts.`,
          term.start,
          term.end
        );
      }
    }
    return { ok: true, query: { terms } };
  } catch (error) {
    if (error instanceof QueryError) {
      return { ok: false, error: { message: error.message, start: error.start, end: error.end } };
    }
    throw error;
  }
}
function usesBookState(query) {
  return query.terms.some(
    (t) => t.type === "status" || t.type === "favorite" || t.type === "device" || t.type === "deviceAudio"
  );
}
function usesRegex(query) {
  return query.terms.some(
    (t) => t.type === "any" ? t.matcher.kind === "regex" : t.type === "field" && t.matchers.some((m) => m.kind === "regex")
  );
}

// src/lib/library/series-figures.ts
var DEFAULT_KEPT_RULES = {
  minReaders: 50,
  neighbourPercent: 70,
  maxPercent: 120,
  minMonths: 6
};
var DEFAULT_SCORE_PARAMS = { m: 4.1, c: 20 };
var MONTH = 30 * 24 * 60 * 60 * 1e3;
function figureKey(library, series) {
  return `${library}:${series}`;
}
function isVolume(index, n) {
  return Math.abs(index - n) < 1e-9;
}
function maxOf(a, b) {
  if (a === null) return b;
  if (b === null) return a;
  return Math.max(a, b);
}
function seriesFigures(volumes, rules, now) {
  const by = /* @__PURE__ */ new Map();
  for (const v of volumes) {
    let n;
    if (isVolume(v.index, 1)) n = 1;
    else if (isVolume(v.index, 2)) n = 2;
    else if (isVolume(v.index, 3)) n = 3;
    else continue;
    const key = figureKey(v.library, v.series);
    let c = by.get(key);
    if (!c) {
      c = { stars: null, r1: null, r2: null, r3: null, pub2: null };
      by.set(key, c);
    }
    if (n === 1) {
      c.r1 = maxOf(c.r1, v.readers);
      if (v.ratingCount !== null && v.ratingX10 !== null && v.ratingScore !== null) {
        const s = c.stars;
        if (!s || v.ratingCount > (s.ratingCount ?? 0) || v.ratingCount === s.ratingCount && v.id < s.id) {
          c.stars = v;
        }
      }
    } else if (n === 2) {
      c.r2 = maxOf(c.r2, v.readers);
      c.pub2 = maxOf(c.pub2, v.publishedAt);
    } else {
      c.r3 = maxOf(c.r3, v.readers);
    }
  }
  const out = /* @__PURE__ */ new Map();
  for (const [key, c] of by) {
    const s = c.stars;
    out.set(key, {
      rating: s && s.ratingX10 !== null && s.ratingCount !== null && s.ratingScore !== null ? { avg: s.ratingX10 / 10, count: s.ratingCount, score: s.ratingScore } : null,
      readers: c.r1,
      kept: keptOf(c, rules, now)
    });
  }
  return out;
}
function keptOf(c, rules, now) {
  if (c.r1 === null || c.r2 === null || c.r1 <= 0 || c.r1 < rules.minReaders) return null;
  if (c.pub2 !== null && c.pub2 > now - rules.minMonths * MONTH) return null;
  if (c.r3 !== null && c.r3 > 0 && c.r2 * 100 < rules.neighbourPercent * c.r3) return null;
  const percent = c.r2 * 100 / c.r1;
  if (percent > rules.maxPercent) return null;
  return Math.min(100, Math.round(percent));
}
function pickFigure(figures) {
  let best = null;
  for (const f of figures) {
    if (!f) continue;
    if (!best || (f.readers ?? -1) > (best.readers ?? -1) || (f.readers ?? -1) === (best.readers ?? -1) && (f.rating?.count ?? -1) > (best.rating?.count ?? -1)) {
      best = f;
    }
  }
  return best;
}
function worksFigure(works, params) {
  let count = 0;
  let weighted = 0;
  let readers = null;
  for (const w of works) {
    if (w.rating && w.rating.count > 0) {
      count += w.rating.count;
      weighted += w.rating.avg * w.rating.count;
    }
    if (w.readers !== null) readers = (readers ?? 0) + w.readers;
  }
  const rating = count > 0 ? {
    avg: Math.round(weighted * 10 / count) / 10,
    count,
    score: Math.round(1e3 * (params.c * params.m + weighted) / (params.c + count))
  } : null;
  return { rating, readers, kept: null };
}
function figureSortValue(f, key) {
  if (!f) return null;
  if (key === "rating") return f.rating?.score ?? null;
  if (key === "ratings") return f.rating?.count ?? null;
  if (key === "readers") return f.readers;
  return f.kept;
}
function figureTermValue(f, key) {
  if (!f) return null;
  if (key === "rating") return f.rating ? Math.round(f.rating.avg * 10) : null;
  return figureSortValue(f, key);
}
function figureMatches(value, min, max, negated) {
  if (value === null) return false;
  const inside = (min === null || value >= min) && (max === null || value <= max);
  return negated ? !inside : inside;
}

// src/lib/library/overview.ts
var OVERVIEW_LEVEL_BANDS = [
  { from: null, to: 10, label: "10 or below" },
  { from: 11, to: 15, label: "11–15" },
  { from: 16, to: 20, label: "16–20" },
  { from: 21, to: 25, label: "21–25" },
  { from: 26, to: 30, label: "26–30" },
  { from: 31, to: 35, label: "31–35" },
  { from: 36, to: null, label: "36 and up" }
];
var OVERVIEW_LENGTH_BANDS = [
  { from: null, to: 49999, label: "under 5万" },
  { from: 5e4, to: 99999, label: "5万–10万" },
  { from: 1e5, to: 149999, label: "10万–15万" },
  { from: 15e4, to: 199999, label: "15万–20万" },
  { from: 2e5, to: 299999, label: "20万–30万" },
  { from: 3e5, to: null, label: "30万 and up" }
];
var PICTURE_FORMATS = ["マンガ", "画像のみ"];
var FORMAT_TERMS = FORMAT_IDS.map(
  (id) => TAG_TERMS.find((t) => t.id === id)
);
var genreTerms = () => TAG_TERMS.filter((t) => t.kind === "genre");
var UNKNOWN_AUTHOR = "Unknown";
var TOP = 10;
var PARTWAY = 5;
var MIN_LEVEL_BOOKS = 5;
function rangeQuery(field, from, to) {
  if (from === null) return `${field}:<=${to}`;
  if (to === null) return `${field}:>=${from}`;
  return `${field}:${from}-${to}`;
}
function exactQuery(field, name) {
  return `${field}:="${name.replace(/"/g, "")}"`;
}
function bandOf(bands, value) {
  return bands.findIndex(
    (b) => (b.from === null || value >= b.from) && (b.to === null || value <= b.to)
  );
}
function isMainVolume(index) {
  const frac = Math.round((index - Math.trunc(index)) * 1e3) / 1e3;
  return frac !== 0.1 && frac !== 0.9;
}
function readingFacts(state) {
  if (!state)
    return { finished: false, started: false, reading: false, finishedOn: "", lastDay: "" };
  let finishedOn = "";
  let lastDay = "";
  let finishedRead = false;
  const status = state.status ?? "unread";
  for (const rt of state.readThroughs) {
    if (rt.finished) {
      finishedRead = true;
      if (rt.finishedOn && rt.finishedOn > finishedOn) finishedOn = rt.finishedOn;
    }
    if (status === "unread" && !rt.finished) continue;
    for (const d of [rt.finishedOn, rt.startedOn]) if (d && d > lastDay) lastDay = d;
  }
  return {
    finished: status === "completed" || finishedRead,
    // Unread with only an open read-through is not started: setting a book back to Unread
    // starts an empty read-through ("Start over", lib/sync/book-state.ts planStartOver).
    started: status !== "unread" || finishedRead,
    reading: status === "reading",
    finishedOn,
    lastDay
  };
}
function median(values) {
  const s = [...values].sort((a, b) => a - b);
  const mid = s.length >> 1;
  return s.length % 2 ? s[mid] : (s[mid - 1] + s[mid]) / 2;
}
function lastMonths(now, dayKey) {
  const current = dayKey(now).slice(0, 7);
  let y = Number(current.slice(0, 4));
  let m = Number(current.slice(5, 7));
  const out = [];
  for (let i = 0; i < 12; i++) {
    out.unshift(`${y}-${String(m).padStart(2, "0")}`);
    m -= 1;
    if (m === 0) {
      m = 12;
      y -= 1;
    }
  }
  return out;
}
var byRow = (a, b) => b.books - a.books || b.finished - a.finished || (a.label < b.label ? -1 : 1);
function libraryOverview(books, states, opts) {
  let noFormat = 0;
  const seriesSet = /* @__PURE__ */ new Set();
  const authorSet = /* @__PURE__ */ new Set();
  let counted = 0;
  let chars = 0;
  let finished = 0;
  let reading = 0;
  let levelKnown = 0;
  const tally = () => ({ books: 0, finished: 0, finishedIds: [] });
  const count = (t, id, done) => {
    t.books += 1;
    if (done) {
      t.finished += 1;
      t.finishedIds.push(id);
    }
  };
  const levels = OVERVIEW_LEVEL_BANDS.map(tally);
  const lengths = OVERVIEW_LENGTH_BANDS.map(tally);
  const genres = /* @__PURE__ */ new Map();
  const authors = /* @__PURE__ */ new Map();
  const finishedDays = {};
  const monthKeys = lastMonths(opts.now, opts.dayKey);
  const months = new Map(
    monthKeys.map((k) => [k, { added: 0, opened: 0, openedIds: [] }])
  );
  const bookStates = {};
  const lastDays = {};
  const finishedLevels = [];
  const series = /* @__PURE__ */ new Map();
  const unfinished = [];
  const labelCounts = /* @__PURE__ */ new Map();
  const formatCountOf = /* @__PURE__ */ new Map();
  for (const book of books) {
    const state = states.get(book.id);
    const facts = readingFacts(state);
    if (facts.started) {
      const status = state?.status ?? "unread";
      bookStates[book.id] = facts.finished ? { state: "finished", day: facts.finishedOn } : status === "reading" || status === "dropped" ? { state: status, day: facts.lastDay } : { state: "started", day: facts.lastDay };
      lastDays[book.id] = facts.lastDay;
    }
    if (facts.finished) {
      finished += 1;
      finishedDays[book.id] = facts.finishedOn;
    } else unfinished.push(book);
    if (facts.reading) reading += 1;
    const terms = /* @__PURE__ */ new Map();
    for (const t of bookTags(book.tags)) {
      if (!t.term || !t.lang) continue;
      const langs = terms.get(t.term) ?? /* @__PURE__ */ new Set();
      langs.add(t.lang);
      terms.set(t.term, langs);
    }
    for (const [term, langs] of terms) {
      const c = labelCounts.get(term) ?? { ja: 0, en: 0 };
      for (const lang of langs) c[lang] += 1;
      labelCounts.set(term, c);
    }
    const format = FORMAT_TERMS.find((f) => terms.has(f));
    if (format) formatCountOf.set(format, (formatCountOf.get(format) ?? 0) + 1);
    else noFormat += 1;
    if (book.chars !== null && book.chars > 0) {
      counted += 1;
      chars += book.chars;
      const band = bandOf(OVERVIEW_LENGTH_BANDS, book.chars);
      if (band >= 0) count(lengths[band], book.id, facts.finished);
    }
    if (book.level !== null) {
      levelKnown += 1;
      const band = bandOf(OVERVIEW_LEVEL_BANDS, book.level);
      if (band >= 0) count(levels[band], book.id, facts.finished);
      if (facts.finished) finishedLevels.push({ level: book.level, on: facts.finishedOn });
    }
    for (const term of terms.keys()) {
      if (term.kind !== "genre") continue;
      const g = genres.get(term.id) ?? tally();
      count(g, book.id, facts.finished);
      genres.set(term.id, g);
    }
    for (const name of new Set(book.authors)) {
      authorSet.add(name);
      if (name === UNKNOWN_AUTHOR) continue;
      const a = authors.get(name) ?? tally();
      count(a, book.id, facts.finished);
      authors.set(name, a);
    }
    const month = months.get(opts.dayKey(book.added).slice(0, 7));
    if (month) {
      month.added += 1;
      if (facts.started) {
        month.opened += 1;
        month.openedIds.push(book.id);
      }
    }
    if (book.series) {
      const key = `${book.library}\0${book.series.normalize("NFKC").toLowerCase()}`;
      seriesSet.add(key);
      let s = series.get(key);
      if (!s) {
        s = {
          name: book.series,
          library: book.library,
          started: false,
          lastDay: "",
          main: [],
          all: [],
          names: /* @__PURE__ */ new Map()
        };
        series.set(key, s);
      }
      s.names.set(book.series, (s.names.get(book.series) ?? 0) + 1);
      if (facts.started) s.started = true;
      if (facts.lastDay > s.lastDay) s.lastDay = facts.lastDay;
      s.all.push({ id: book.id, index: book.index, added: book.added });
      if (book.index === null || isMainVolume(book.index))
        s.main.push({ index: book.index, finished: facts.finished });
    }
  }
  authorSet.delete(UNKNOWN_AUTHOR);
  const newestFirst = (a, b) => {
    const da = finishedDays[a];
    const db = finishedDays[b];
    return da === db ? a < b ? -1 : 1 : da > db ? -1 : 1;
  };
  for (const t of [...levels, ...lengths, ...genres.values(), ...authors.values()])
    t.finishedIds.sort(newestFirst);
  const lastReadFirst = (a, b) => {
    const da = lastDays[a] ?? "";
    const db = lastDays[b] ?? "";
    return da === db ? a < b ? -1 : 1 : da > db ? -1 : 1;
  };
  for (const m of months.values()) m.openedIds.sort(lastReadFirst);
  finishedLevels.sort((a, b) => a.on === b.on ? 0 : a.on > b.on ? -1 : 1);
  const recent = finishedLevels.slice(0, Math.max(1, opts.levelBooks));
  const yourLevel = recent.length >= MIN_LEVEL_BOOKS ? Math.round(median(recent.map((r) => r.level))) : null;
  const yourBand = yourLevel === null ? null : bandOf(OVERVIEW_LEVEL_BANDS, yourLevel);
  let unreadChars = 0;
  let unreadCharsAtLevel = 0;
  for (const b of unfinished) {
    if (b.chars === null || b.chars <= 0) continue;
    unreadChars += b.chars;
    if (yourBand !== null && b.level !== null && bandOf(OVERVIEW_LEVEL_BANDS, b.level) === yourBand)
      unreadCharsAtLevel += b.chars;
  }
  let seriesStarted = 0;
  let seriesCaughtUp = 0;
  const startedList = [];
  for (const s of series.values()) {
    if (!s.started) continue;
    seriesStarted += 1;
    const caughtUp = s.main.length > 0 && s.main.every((v) => v.finished);
    if (caughtUp) seriesCaughtUp += 1;
    const name = [...s.names].sort((a, b) => b[1] - a[1] || (a[0] < b[0] ? -1 : 1))[0][0];
    startedList.push({
      name,
      library: s.library,
      finished: s.main.filter((v) => v.finished).length,
      total: s.main.length,
      query: exactQuery("series", name),
      bookIds: [...s.all].sort(
        (a, b) => (a.index ?? Infinity) - (b.index ?? Infinity) || a.added - b.added || (a.id < b.id ? -1 : 1)
      ).map((v) => v.id),
      caughtUp,
      lastDay: s.lastDay
    });
  }
  startedList.sort(
    (a, b) => a.lastDay === b.lastDay ? a.name < b.name ? -1 : 1 : a.lastDay > b.lastDay ? -1 : 1
  );
  const total = { ja: 0, en: 0 };
  for (const c of labelCounts.values()) {
    total.ja += c.ja;
    total.en += c.en;
  }
  const view = labelView(total, opts.tagLabels ?? DEFAULT_TAG_LABEL_MODE);
  const nameOf = (term) => termGroupName(term, labelCounts.get(term) ?? { ja: 0, en: 0 }, view);
  const queryOf = (term) => {
    const c = labelCounts.get(term) ?? { ja: 0, en: 0 };
    return exactQuery("tag", c.en > c.ja ? term.en : term.ja);
  };
  const formatRow = (term) => ({
    label: nameOf(term),
    books: formatCountOf.get(term),
    query: queryOf(term)
  });
  const textFormats = FORMAT_TERMS.filter(
    (f) => !PICTURE_FORMATS.includes(startedAs(f.ja))
  ).filter((f) => (formatCountOf.get(f) ?? 0) > 0).map(formatRow);
  if (noFormat > 0) textFormats.push({ label: "", books: noFormat, query: "" });
  const pictureFormats = FORMAT_TERMS.filter(
    (f) => PICTURE_FORMATS.includes(startedAs(f.ja))
  ).filter((f) => (formatCountOf.get(f) ?? 0) > 0).map(formatRow);
  const authorRows = [...authors].map(([name, a]) => ({
    label: name,
    books: a.books,
    finished: a.finished,
    finishedIds: a.finishedIds,
    query: exactQuery("author", name)
  }));
  return {
    books: books.length,
    textFormats,
    pictureFormats,
    series: seriesSet.size,
    authors: authorSet.size,
    counted,
    chars,
    finished,
    reading,
    levelKnown,
    levels: OVERVIEW_LEVEL_BANDS.map((b, i) => ({
      label: b.label,
      ...levels[i],
      query: rangeQuery("level", b.from, b.to)
    })),
    yourLevel,
    yourBand: yourBand !== null && yourBand >= 0 ? yourBand : null,
    lengths: OVERVIEW_LENGTH_BANDS.map((b, i) => ({
      label: b.label,
      ...lengths[i],
      query: rangeQuery("chars", b.from, b.to)
    })),
    genres: genreTerms().filter((g) => genres.has(g.id)).map((g) => ({
      label: nameOf(g),
      ...genres.get(g.id),
      query: queryOf(g)
    })),
    seriesStarted,
    seriesPartway: seriesStarted - seriesCaughtUp,
    seriesCaughtUp,
    partway: startedList.filter((p) => !p.caughtUp).slice(0, PARTWAY).map(({ lastDay: _lastDay, ...p }) => p),
    startedSeries: startedList.map(({ lastDay: _lastDay, ...p }) => p),
    bookStates,
    months: monthKeys.map((key) => ({ key, ...months.get(key), query: `added:${key}` })),
    authorsByBooks: [...authorRows].sort(byRow).slice(0, TOP),
    authorsByFinished: authorRows.filter((a) => a.finished > 0).sort((a, b) => b.finished - a.finished || byRow(a, b)).slice(0, TOP),
    unreadChars,
    unreadCharsAtLevel,
    finishedDays
  };
}

// src/lib/library/query/filter-panel.ts
var ROWS = [...TAG_TERMS, ...AUDIENCE_TERMS];
var PANEL_TERMS = ROWS;
var foldsOf = (terms) => terms.flatMap((term) => [
  ...["ja", "en"].map((lang) => [
    foldForSearch(term[lang]),
    { term, lang }
  ]),
  ...formerNames(term).map((f) => [
    foldForSearch(f.name),
    { term, lang: f.lang }
  ])
]);
var BUILT_IN = TAG_TERMS.length;
var BUILT_IN_FOLDS = new Map(foldsOf(TAG_TERMS));
var BY_FOLD = BUILT_IN_FOLDS;
onTermsChange(() => {
  ROWS.splice(0, ROWS.length, ...TAG_TERMS, ...AUDIENCE_TERMS);
  const folds = new Map(foldsOf(TAG_TERMS.slice(0, BUILT_IN)));
  for (const [fold, value] of foldsOf(TAG_TERMS.slice(BUILT_IN))) {
    if (!folds.has(fold)) folds.set(fold, value);
  }
  BY_FOLD = folds;
});
function panelLabel(name) {
  return BY_FOLD.get(foldForSearch(name));
}
function valuesOf(term) {
  if (term.type === "audience") {
    return AUDIENCE_TERMS.filter((t) => term.values.includes(t.word)).map((t) => ({
      term: t,
      lang: "ja"
    }));
  }
  if (term.type !== "field" || term.field !== "tag") return null;
  const out = [];
  for (const m of term.matchers) {
    const value = m.kind === "text" && m.exact ? panelLabel(m.value) : void 0;
    if (!value || out.length > 0 && value.term.kind !== out[0].term.kind) return null;
    if (!out.some((v) => v.term === value.term)) out.push(value);
  }
  return out.length > 0 ? out : null;
}
function merge(lists) {
  const out = [];
  for (const v of lists.flat()) if (!out.some((x) => x.term === v.term)) out.push(v);
  return out;
}
function panelPicks(query) {
  const found = /* @__PURE__ */ new Map();
  for (const term of query.terms) {
    const values = valuesOf(term);
    if (!values) continue;
    const kind = values[0].term.kind;
    let entry = found.get(kind);
    if (!entry) found.set(kind, entry = { on: [], off: [] });
    entry[term.negated ? "off" : "on"].push([term, values]);
  }
  const picks = /* @__PURE__ */ new Map();
  for (const [kind, { on, off }] of found) {
    const single = on.every(([, values]) => values.length === 1);
    const shown = single ? on : on.slice(-1);
    const include = merge(shown.map(([, v]) => v));
    picks.set(kind, {
      include,
      exclude: merge(off.map(([, v]) => v)),
      all: single && include.length > 1,
      owned: [...shown, ...off].map(([t]) => t)
    });
  }
  return picks;
}
function withoutPanel(query, picks = panelPicks(query)) {
  const owned = new Set([...picks.values()].flatMap((p) => p.owned));
  return { terms: query.terms.filter((t) => !owned.has(t)) };
}

// src/lib/library/facets.ts
var termAt = new Map(PANEL_TERMS.map((t, i) => [t, i]));
var termAtVersion = termsVersion();
var TERM_AT = {
  get(term) {
    if (termAtVersion !== termsVersion()) {
      termAt = new Map(PANEL_TERMS.map((t, i) => [t, i]));
      termAtVersion = termsVersion();
    }
    return termAt.get(term);
  }
};
function newBits(size) {
  return new Uint32Array(size + 31 >>> 5);
}
function setBit(bits, i) {
  bits[i >>> 5] |= 1 << (i & 31);
}
function popcount(v) {
  let x = v - (v >>> 1 & 1431655765);
  x = (x & 858993459) + (x >>> 2 & 858993459);
  return Math.imul(x + (x >>> 4) & 252645135, 16843009) >>> 24;
}
function countBits(bits) {
  let n = 0;
  for (let i = 0; i < bits.length; i++) n += popcount(bits[i]);
  return n;
}
var FacetIndex = class {
  constructor(size) {
    this.size = size;
    this.found = PANEL_TERMS.map(() => ({ ja: newBits(size), en: newBits(size) }));
    for (const t of AUDIENCE_TERMS) {
      const genre2 = AUDIENCE_GENRES[t.word];
      if (!genre2) continue;
      const { ja } = this.found[TERM_AT.get(genre2)];
      this.found[TERM_AT.get(t)] = { ja, en: ja };
    }
  }
  found;
  /** Whom the books are for is known: the Audience rows get their numbers. */
  hasAudience = false;
  /** The book carries the term: both labels find it. */
  addTerm(book, term) {
    setBit(this.found[term].ja, book);
    setBit(this.found[term].en, book);
  }
  /** Only this label finds the book (a guarded label, a tag spelled in another width or case). */
  addLabel(book, term, lang) {
    setBit(this.found[term][lang], book);
  }
  /** Every book's audience anew (book number, answer), or null: not known on this server. */
  setAudience(answers) {
    const rows = AUDIENCE_TERMS.filter((t) => !AUDIENCE_GENRES[t.word]);
    this.hasAudience = answers !== null;
    const bits = rows.map((t) => {
      const b = newBits(this.size);
      this.found[TERM_AT.get(t)] = { ja: b, en: b };
      return b;
    });
    for (const [book, value] of answers ?? [])
      rows.forEach((t, i) => answerIs(value, t.word) && setBit(bits[i], book));
  }
  /** The rows with numbers. */
  terms() {
    return this.hasAudience ? PANEL_TERMS : PANEL_TERMS.filter((t) => t.kind !== "audience");
  }
  of(term, lang) {
    return this.found[TERM_AT.get(term)][lang];
  }
};
function facetGroups(size, pairs, count) {
  const starts = new Int32Array(size + 1);
  for (const [book] of pairs) starts[book + 1] += 1;
  for (let i = 0; i < size; i++) starts[i + 1] += starts[i];
  const next = starts.slice();
  const ids = new Int32Array(pairs.length);
  for (const [book, group] of pairs) ids[next[book]++] = group;
  return { starts, ids, count };
}
function counter(groups) {
  if (!groups) return countBits;
  const seen = new Int32Array(groups.count);
  let turn = 0;
  return (bits) => {
    turn += 1;
    let n = 0;
    for (let w = 0; w < bits.length; w++) {
      for (let v = bits[w]; v !== 0; v &= v - 1) {
        const book = (w << 5) + 31 - Math.clz32(v & -v);
        for (let k = groups.starts[book]; k < groups.starts[book + 1]; k++) {
          if (seen[groups.ids[k]] !== turn) {
            seen[groups.ids[k]] = turn;
            n += 1;
          }
        }
      }
    }
    return n;
  };
}
function narrow(target, by) {
  for (let i = 0; i < target.length; i++) target[i] &= by[i];
}
function without(target, by) {
  for (let i = 0; i < target.length; i++) target[i] &= ~by[i];
}
function included(index, pick) {
  if (pick.include.length === 0) return null;
  const out = index.of(pick.include[0].term, pick.include[0].lang).slice();
  for (const v of pick.include.slice(1)) {
    const bits = index.of(v.term, v.lang);
    for (let i = 0; i < out.length; i++) out[i] = pick.all ? out[i] & bits[i] : out[i] | bits[i];
  }
  return out;
}
function facetCounts(index, rest, picks, lang, groups = null) {
  const count = counter(groups);
  const kinds = new Set(index.terms().map((t) => t.kind));
  const inOf = new Map([...picks].map(([kind, pick]) => [kind, included(index, pick)]));
  const list = rest.slice();
  for (const [kind, pick] of picks) {
    const inc = inOf.get(kind);
    if (inc) narrow(list, inc);
    for (const v of pick.exclude) without(list, index.of(v.term, v.lang));
  }
  const out = {};
  for (const kind of kinds) {
    const others = rest.slice();
    for (const [k, pick] of picks) {
      if (k === kind) continue;
      const inc2 = inOf.get(k);
      if (inc2) narrow(others, inc2);
      for (const v of pick.exclude) without(others, index.of(v.term, v.lang));
    }
    const own = picks.get(kind);
    const inc = inOf.get(kind) ?? null;
    for (const term of PANEL_TERMS) {
      if (term.kind !== kind) continue;
      const on = own?.include.find((v) => v.term === term);
      const off = own?.exclude.find((v) => v.term === term);
      const books = others.slice();
      for (const v of own?.exclude ?? []) if (v !== off) without(books, index.of(v.term, v.lang));
      if (inc && (own?.all || off)) narrow(books, inc);
      narrow(books, index.of(term, on?.lang ?? off?.lang ?? lang));
      out[term.id] = count(books);
    }
  }
  return { total: count(list), counts: out };
}
function facetTotals(index) {
  return Object.fromEntries(index.terms().map((t) => [t.id, countBits(index.of(t, "ja"))]));
}
// Annotate the CommonJS export names for ESM import in node:
0 && (module.exports = {
  AUDIENCE_TERMS,
  DEFAULT_KEPT_RULES,
  DEFAULT_SCORE_PARAMS,
  DEFAULT_TAG_LABEL_MODE,
  FacetIndex,
  QUERY_FIELDS,
  QUERY_LIMITS,
  QUERY_STATUSES,
  TAG_TERMS,
  TERM_SEPARATOR,
  USER_TERM_PREFIX,
  answerIs,
  audienceWord,
  bookHasTag,
  bookLanguages,
  bookTags,
  facetCounts,
  facetGroups,
  facetTotals,
  figureKey,
  figureMatches,
  figureSortValue,
  figureTermValue,
  formerNames,
  isTagLabelMode,
  labelGuard,
  labelView,
  languageName,
  languagesMatch,
  lastMonths,
  libraryOverview,
  newBits,
  normalizeLangCode,
  panelLabel,
  panelPicks,
  parseQuery,
  pickFigure,
  queryLabelLang,
  seriesFigures,
  setBit,
  setUserTerms,
  shortLangCode,
  termGroupName,
  termOfGroupName,
  termOfLabel,
  termRaises,
  termsVersion,
  userTermInputs,
  usesBookState,
  usesRegex,
  withoutPanel,
  worksFigure
});
/**
 * @license BSD-3-Clause
 * Copyright (c) 2026, ッツ Reader Authors
 * All rights reserved.
 */
