/**
 * Edition words a book's title keeps (cleanup leftovers, item 2, 2026-12-08). The decided title
 * form keeps edition markers (特別版, 新装版, 特装, 完全版, 横書き, 合本, 総集編: decisions.md, stage 2's
 * title rules); the models of stage 4 dropped them, and 一般版 with them (裏モノJAPAN 2024年9月号
 * 一般版: the store sells an 一般版 and another edition): 108 titles written without an edition
 * word their own file prints, 19 more in review. The file is the edition the library holds, so a
 * word its own title prints stays. Store notes of the e-book (【電子特別版】, 〈…電子応援店限定版〉,
 * 【電子限定！…特装版】) are not edition words here: the prompt removes them.
 */
import { nfkc } from './ref-text';
import { titleCore } from './record-judge';

/** The edition words, longest first (新装改訂版 before 新装版, 新版). */
const WORDS = [
  '新装改訂版',
  '増補改訂版',
  'フルカラー版',
  '一般版',
  '通常版',
  '特装版',
  '限定版',
  '完全版',
  '新装版',
  '愛蔵版',
  '決定版',
  '改訂版',
  '増補版',
  '文庫版',
  '特別版',
  'カラー版',
  '分冊版',
  '単話版',
  '合本版',
  '総集編',
  '横書き',
  '新版',
];
const WORD = new RegExp(WORDS.join('|'), 'gu');
const OPEN = '(（[［【〔〈<＜';
const CLOSE = ')）]］】〕〉>＞';
/** A store note of the e-book before the word: 電子特別版, 電子限定！…特装版, 【デジタル特装版】. */
const EBOOK_NOTE = /電子|デジタル/u;

export interface EditionMark {
  word: string;
  /** Where it stands in the title: its bracket when it has one of its own, else the word. */
  start: number;
  end: number;
}

/** The edition marks a title prints (positions in the title as given). */
export function editionMarks(title: string): EditionMark[] {
  const out: EditionMark[] = [];
  for (const m of title.matchAll(WORD)) {
    const at = m.index ?? 0;
    let start = at;
    let end = at + m[0].length;
    const before = title.slice(0, at);
    const open = Math.max(...[...OPEN].map((c) => before.lastIndexOf(c)));
    if (open >= 0 && ![...CLOSE].some((c) => before.slice(open + 1).includes(c))) {
      const close = Math.min(...[...CLOSE].map((c) => title.indexOf(c, end)).filter((i) => i >= 0));
      if (Number.isFinite(close)) {
        start = open;
        end = close + 1;
      }
    }
    // The note's own words: inside the bracket, or the few characters before a bare word.
    const note = start === at ? title.slice(Math.max(0, at - 8), at) : title.slice(start, end);
    if (EBOOK_NOTE.test(nfkc(note))) continue;
    // Two words in one bracket count once.
    if (out.some((o) => o.start === start)) continue;
    out.push({ word: m[0], start, end });
  }
  return out;
}

/** The title with its edition marks out. */
export function withoutEditions(title: string): string {
  let out = '';
  let at = 0;
  for (const m of editionMarks(title)) {
    out += title.slice(at, m.start);
    at = m.end;
  }
  return out + title.slice(at);
}

/** The words of `file`'s edition marks `title` lacks. */
export function editionWordsLost(title: string, file: string): string[] {
  const t = nfkc(title);
  return [...new Set(editionMarks(file).map((m) => m.word))].filter((w) => !t.includes(w));
}

/** Two titles the same once edition marks and punctuation are set aside. */
export function sameButEditions(a: string, b: string): boolean {
  const ka = titleCore(withoutEditions(a));
  return ka !== '' && ka === titleCore(withoutEditions(b));
}

/** Punctuation that closes the words before it (「！」, 「）」); never 「:」 or a space. */
const CLOSING = `${CLOSE}!！?？。」』`;

/**
 * `title` with the edition marks of `file` it lacks, each where the file has it: after the same
 * words of the title (「サイレント・ウィッチ VII 特装版 沈黙の魔女の隠しごと」, 「【改訂版】最高上位天使様は…」,
 * 「賢者の書（新装版）」). Only for two titles the same but for edition marks and punctuation
 * (`sameButEditions`); null otherwise or when nothing is lost.
 */
export function putEditionsBack(title: string, file: string): string | null {
  if (!sameButEditions(title, file)) return null;
  const lost = new Set(editionWordsLost(title, file));
  if (!lost.size) return null;
  let out = title;
  // The marks in the file's order; each one's place counted in core characters before it.
  for (const m of editionMarks(file)) {
    if (!lost.has(m.word)) continue;
    lost.delete(m.word);
    const before = titleCore(withoutEditions(file.slice(0, m.start))).length;
    // The place in the title right after that many core characters, past punctuation that
    // closes them (「！」, 「）」), never past a space or an opening bracket.
    let i = 0;
    let n = 0;
    if (before > 0 && before === titleCore(withoutEditions(file)).length) {
      // After every word of the title: at its end, past closing marks the core doesn't count
      // (「…忘れない～【スターツ出版文庫版】」), before what the file still has after the mark.
      const after = withoutEditions(file.slice(m.end)).trim();
      i = after && out.endsWith(after) ? out.length - after.length : out.length;
    } else if (before > 0) {
      for (; i < out.length && n < before; i++) n += titleCore(out[i]).length;
      while (i < out.length && CLOSING.includes(out[i])) i++;
    }
    let text = file.slice(m.start, m.end);
    // A bracket the file opened half-width and closed full-width (「(新装版）」) as one pair.
    const pair = OPEN.indexOf(text[0]);
    const last = CLOSE.indexOf(text[text.length - 1]);
    if (pair >= 0 && last >= 0 && pair !== last) text = `${OPEN[last]}${text.slice(1)}`;
    const bare = !OPEN.includes(text[0]);
    // A space beside a bare word only where the file has one (「6巻通常版」 stays as written),
    // and always after a word that opens the title (「新装版 バイク小説短編集…」).
    const left =
      bare && i > 0 && !/\s/u.test(out[i - 1]) && /\s/u.test(file[m.start - 1] ?? '') ? ' ' : '';
    const right =
      bare && i < out.length && !/\s/u.test(out[i]) && (i === 0 || /\s/u.test(file[m.end] ?? ''))
        ? ' '
        : '';
    out = `${out.slice(0, i)}${left}${text}${right}${out.slice(i)}`;
  }
  return out.replace(/\s{2,}/gu, ' ').trim();
}
