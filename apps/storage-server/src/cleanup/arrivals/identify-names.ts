/**
 * Manga part C: what a converted book's folder or file name says (pure). The names in
 * torrents/manga (listed 2026-11-30) are mostly scanners' forms:
 *   (一般コミック) [竹宮ゆゆこ×絶叫] とらドラ！ 第01巻
 *   【一般コミック】 藤子・F・不二雄 「ドラえもん 第01巻」
 *   [あずまきよひこ] よつばと 第14巻 · かぐや様は告らせたい～天才たちの恋愛頭脳戦～ 第1巻
 *   [渋谷 圭一郎] 瑠璃の宝石 3 (HARTA COMIX) · ジュミドロ（３） · To LOVEる ダークネス [第01巻]
 *   転生大魔女の異世界暮らし～…～@COMIC 第1巻 - 藤田麓 & 灰猫さんきち & Saraki
 *   FAIRYTAIL 41ª · Pandora Hearts 17 · The Promised Neverland v10 · Kobayashi-san Maid Drago v07
 * The title, the printed volume, the credited people and the label; what is Japanese and what
 * isn't (an English or romaji title is looked up by its series: stop 0, answer 3).
 */

export interface NameFacts {
  /** The title without the volume, the people, the label and the scanners' marks. */
  title: string;
  /** The printed volume number (上/中/下 as 1/2/3 with `part`), or null. */
  volume: number | null;
  /** 上, 中 or 下 when the volume is a part mark. */
  part: string | null;
  /** A range of volumes (01-10): several books in one, never one volume. */
  range: [number, number] | null;
  authors: string[];
  /** A label in brackets at the end ((HARTA COMIX), (ジャンプコミックスDIGITAL)). */
  label: string | null;
  /** Edition and bonus marks (【電子限定…】, 【合冊版】, ＜デジタル修正版＞, 特装版, カラー版). */
  marks: string[];
  /** The title holds Japanese (kana or kanji). */
  japanese: boolean;
}

const JAPANESE = /[\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Han}]/u;
const EXT = /\.(zip|rar|7z|cbz|cbr|cb7|epub|azw3?|mobi|pdf)(\.\d{3})?$/i;
/** Scanners' category marks at the start. */
const CATEGORY =
  /^\s*[(（【［[]\s*(一般コミック[^)）】］\]]*|成年コミック|青年コミック|少年コミック|少女コミック|コミック|雑誌|同人誌|画集|イラスト集|Comic|Manga)\s*[)）】］\]]\s*/i;
const SITE =
  /^\s*(?:MANGA-ZIP\.INFO|manga-zip\.info|ZipHot\.Org|zip-manga\S*|DLraw\S*|rawdevart\S*)[_\s-]*/i;
const LABEL_END =
  /\s*[(（]([^()（）]*(?:コミックス?|COMICS?|COMIX|文庫|ノベルス|DIGITAL|Comics|コミック)[^()（）]*)[)）]\s*$/i;
const PEOPLE_SEP = /\s*(?:×|✕|x(?=\s)|&|＆|、|,|，|\/)\s*/;
const KANJI_NUM: Record<string, number> = {
  一: 1,
  二: 2,
  三: 3,
  四: 4,
  五: 5,
  六: 6,
  七: 7,
  八: 8,
  九: 9,
  十: 10,
  壱: 1,
  弐: 2,
  参: 3,
};

function people(s: string): string[] {
  return s
    .split(PEOPLE_SEP)
    .map((x) => x.trim())
    .filter((x) => x && !/^(原作|作画|漫画|著|画|作|イラスト)$/.test(x))
    .map((x) => x.replace(/^(原作|作画|漫画|著|画|作)[:：]\s*/, ''));
}

function kanjiNumber(s: string): number | null {
  if (/^\d+$/.test(s)) return Number(s);
  if (s.length === 1 && KANJI_NUM[s]) return KANJI_NUM[s];
  if (s.length === 2 && s[0] === '十' && KANJI_NUM[s[1]]) return 10 + KANJI_NUM[s[1]];
  if (s.length === 2 && KANJI_NUM[s[0]] && s[1] === '十') return KANJI_NUM[s[0]] * 10;
  return null;
}

/**
 * A Shift_JIS name whose bytes were read one by one as Latin-1 (old/'s Yamada-kun volumes:
 * "[\u008bg\u0089Í…]" holds the bytes of "[吉河美希]"): decoded back when every character is a byte,
 * one is a C1 control (a Shift_JIS lead byte 0x81-0x9F; "Kiss×sis" has none) and the bytes are
 * valid Shift_JIS giving Japanese. Otherwise the name as it is.
 */
export function repairName(name: string): string {
  const chars = [...name];
  if (!chars.every((c) => c.charCodeAt(0) <= 0xff)) return name;
  if (!chars.some((c) => c.charCodeAt(0) >= 0x80 && c.charCodeAt(0) <= 0x9f)) return name;
  try {
    const s = new TextDecoder('shift_jis', { fatal: true }).decode(
      Uint8Array.from(chars.map((c) => c.charCodeAt(0))),
    );
    return JAPANESE.test(s) ? s : name;
  } catch {
    return name;
  }
}

/** Latin-1 letters and no Japanese, not repairable: a Japanese name read with the wrong code page. */
export function garbledName(name: string): boolean {
  const n = repairName(name);
  return n === name && /[À-ÿ€¤¦¨¬]/.test(name.replace(/ª/g, '')) && !JAPANESE.test(name);
}

/** The facts one name gives (the folder or file name closest to the pages). */
export function parseName(raw: string): NameFacts {
  // ª is what is left of 巻 when a Shift_JIS name was read as Latin-1 (FAIRYTAIL 41ª).
  let s = repairName(raw)
    .replace(/ª/g, '巻')
    .normalize('NFKC')
    .replace(EXT, '')
    .replace(/[_]+/g, ' ')
    .trim();
  const marks: string[] = [];
  let authors: string[] = [];
  let label: string | null = null;
  s = s.replace(SITE, '');
  for (let i = 0; i < 2; i++) s = s.replace(CATEGORY, '');
  s = s
    .replace(/\s+-\s+selected\s*$/i, '')
    .replace(/\s*\[(?:Lord Karasuma|[A-Za-z0-9 ._-]+raws?)\]\s*$/i, '');
  // Scanners' notes on the pages ([単ページ], [見開き結合], [単ページ+見開き結合], (+color)) and words that only
  // say what the files are (Manga, raw).
  s = s.replace(
    /\s*[[(（]\s*\+?\s*(?:[^\])）]*(?:ページ|見開き)[^\])）]*|color|カラー)\s*[\])）]/gi,
    (m) => {
      marks.push(m.trim().replace(/^[[(（]\s*|\s*[\])）]$/g, ''));
      return ' ';
    },
  );
  if (!JAPANESE.test(s)) s = s.replace(/\b(manga|raws?)\b/gi, ' ');
  // "… - 作者 & 作者" at the end (a store's own file name).
  const tail = /\s+-\s+([^-]{1,80})$/.exec(s);
  if (tail && !/\d+\s*$/.test(tail[1]) && !/[巻話]/.test(tail[1])) {
    authors = people(tail[1]);
    s = s.slice(0, tail.index);
  }
  // "[作者]" or "[原作×作画]" at the start.
  const lead = /^\s*\[([^\]]{1,80})\]\s*/.exec(s);
  if (lead && !/^第?\s*\d+\s*巻?$/.test(lead[1])) {
    if (!authors.length) authors = people(lead[1]);
    s = s.slice(lead[0].length);
  }
  // "藤子・F・不二雄 「ドラえもん 第01巻」": a name before a bracketed title.
  const quoted = /^\s*([^「『]{1,40})\s*[「『](.+)[」』]\s*$/.exec(s);
  if (quoted) {
    if (!authors.length) authors = people(quoted[1]);
    s = quoted[2];
  }
  s = s.replace(/\s*[(（]完(?:結)?[)）]/g, () => {
    marks.push('完');
    return ' ';
  });
  // A label: a bracket at the end naming コミックス/COMICS/文庫…, or a Latin name after a
  // Japanese title ((Puffs)).
  const lab =
    LABEL_END.exec(s) ??
    (JAPANESE.test(s) ? /\s*[(（]([A-Za-z][A-Za-z .&'!-]{1,40})[)）]\s*$/.exec(s) : null);
  if (lab) {
    label = lab[1].trim();
    s = s.slice(0, lab.index);
  }
  // Edition and bonus marks in 【】, ＜＞, <> (kept as marks, not title).
  s = s.replace(/[【<＜]([^】>＞]{1,40})[】>＞]/g, (_m, x: string) => {
    if (/^第?\s*\d+\s*巻$/.test(x.trim())) return ` ${x} `;
    marks.push(x.trim());
    return ' ';
  });
  for (const m of s.matchAll(
    /(特装版|限定版|新装版|完全版|愛蔵版|カラー版|フルカラー|合冊版|分冊版|単話版?|小冊子)/g,
  ))
    if (!marks.includes(m[1])) marks.push(m[1]);
  // The volume: a range first, then the forms of one number.
  let volume: number | null = null;
  let part: string | null = null;
  let range: [number, number] | null = null;
  // (Plan K: 「v01-05」 too; its 「v01」 had been read as volume 1, leaving 「-05」 in the title.)
  const rg = /\b(?:vol\.?\s*|v)?(\d{1,3})\s*[-~〜～]\s*(\d{1,3})(?:\s*(?:巻|\+.*))?\s*$/i.exec(s);
  if (rg && Number(rg[2]) > Number(rg[1])) {
    range = [Number(rg[1]), Number(rg[2])];
    s = s.slice(0, rg.index);
  } else {
    const forms: RegExp[] = [
      /[[［]\s*第\s*(\d{1,4})\s*巻\s*[\]］]/,
      /第\s*([0-9]{1,4}|[一二三四五六七八九十壱弐参]{1,2})\s*巻/,
      /(?<![0-9])([0-9]{1,4})\s*巻/,
      /\b(?:vol(?:ume)?\.?\s*|v)(\d{1,4})[a-z]?\b/i,
      /[(（]\s*(\d{1,4})\s*[)）]\s*$/,
      /(?<![0-9A-Za-z.])(\d{1,4})r?\s*$/,
      /(?<=[^\s0-9])(\d{1,3})(?=\s*$)/,
    ];
    for (const re of forms) {
      const m = re.exec(s);
      if (!m) continue;
      const n = kanjiNumber(m[1]);
      if (n === null) continue;
      volume = n;
      s = (s.slice(0, m.index) + ' ' + s.slice(m.index + m[0].length)).trim();
      break;
    }
    if (volume === null) {
      const pm = /([上中下])\s*巻?\s*$/.exec(s);
      if (pm) {
        // 上/中/下: a part mark; its series number is stage 4's (two parts or three).
        part = pm[1];
        s = s.slice(0, pm.index);
      }
    }
  }
  const title = s
    .replace(/[「『」』]/g, ' ')
    // Brackets the volume was taken out of (「SPECIAL BOOK(第02巻)」).
    .replace(/[(（[［]\s*[)）\]］]/g, ' ')
    .replace(/\s+/g, ' ')
    .replace(/^[\s\-:：・,、]+|[\s\-:：・,、]+$/g, '')
    // A closing ~ stays when the title opened one (かぐや様は告らせたい～天才たちの恋愛頭脳戦～).
    .replace(/[~〜～]+$/, (m: string, at: number, all: string) =>
      /[~〜～]/.test(all.slice(0, at)) ? m : '',
    )
    .trim();
  return {
    title,
    volume,
    part,
    range,
    authors: authors.filter((a) => a.length <= 40),
    label,
    marks,
    japanese: JAPANESE.test(title),
  };
}

/**
 * The facts a book's names give together: its own name first; a name that is only a volume
 * (上巻, v01, 第1巻) takes its title from the folder above; the series folder's name is kept for
 * the series lookup when the title isn't Japanese (old/: English series folders).
 */
export function bookNames(chain: string[]): NameFacts & { series: string | null } {
  const names = chain.filter(Boolean);
  const last = names[names.length - 1] ?? '';
  const own = parseName(last);
  const parent = names.length > 1 ? names[names.length - 2] : null;
  // A name decoded with the wrong code page ("[gÏüö] Rc ñ€7Ï æ01ª"): only its volume is used.
  const garbled = garbledName(last);
  if ((own.title === '' || garbled) && parent) {
    if (garbled) {
      own.authors = [];
      own.label = null;
    }
    const p = parseName(parent);
    return {
      ...own,
      title: p.title,
      authors: own.authors.length ? own.authors : p.authors,
      japanese: p.japanese,
      series: parent,
    };
  }
  // An English or romaji volume folder inside a Japanese one of the same volume
  // (「約束のネバーランド 第06巻/The Promised Neverland v06b」, stop 1's sample): the Japanese names.
  if (!own.japanese && parent) {
    const p = parseName(parent);
    if (p.japanese && p.title && (own.volume === null || p.volume === own.volume))
      return {
        ...p,
        volume: p.volume ?? own.volume,
        marks: [...p.marks, ...own.marks.filter((m) => !p.marks.includes(m))],
        series: names.length > 2 ? names[names.length - 3] : null,
      };
  }
  return { ...own, series: parent };
}
