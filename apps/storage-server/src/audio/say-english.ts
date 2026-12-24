/**
 * How an English sentence is written for the voice (docs/design/audiobook-languages.md section
 * 7b): capitals, brackets, web addresses and money in plain words. In the comparison of voices
 * these were what they garbled most. Only what the PC is given changes; the subtitles, the
 * screen and the cards keep the book's text. Pure code.
 */

/** Short words that are words, not abbreviations, when a line is set in capitals. */
const SHORT = new Set(
  (
    'a i am an as at be by do go he if in is it me my no of oh ok on or so to up us we ' +
    'act add age ago aid air all and any are arm art ask bad bag bar bed big bit box boy but buy ' +
    'can car cat cry cut day did die dog dry due eat egg end eye far few fit fly for fox fun get ' +
    'god got gun guy had has hat her hey him his hit hot how ice ill its joy key kid law lay led ' +
    'leg let lie lip lot low mad man map may men met mix new nor not now odd off old one our out ' +
    'own pay per put ran raw red run sad sat saw say sea see set she sir sit six sky son sun tax ' +
    'tea ten the too top try two use war was way wet who why win won yes yet you'
  ).split(' '),
);
const CURRENCY: Record<string, [one: string, many: string]> = {
  $: ['dollar', 'dollars'],
  '£': ['pound', 'pounds'],
  '€': ['euro', 'euros'],
  '¥': ['yen', 'yen'],
};

function capitals(text: string): string {
  const caps = /^\p{Lu}[\p{Lu}'’]+$/u;
  const words = [...text.matchAll(/[\p{L}\p{N}'’]+/gu)].map((m) => ({
    at: m.index ?? 0,
    word: m[0].replace(/['’]+$/u, ''),
  }));
  let out = '';
  let from = 0;
  words.forEach(({ at, word }, i) => {
    if (!caps.test(word)) return;
    const letters = word.replace(/['’]/gu, '');
    const beside = [words[i - 1]?.word, words[i + 1]?.word].some((w) => w && caps.test(w));
    // NASA and STOP are both said as a word; HTML and FBI letter by letter.
    const said =
      letters.length >= 4 ? /[AEIOUY]/u.test(letters) : beside && SHORT.has(letters.toLowerCase());
    if (!said) return;
    const start = i === 0 || /[.!?…]["”’)]*\s*$/u.test(text.slice(0, at));
    const lower = word.toLowerCase();
    out += text.slice(from, at) + (start || !beside ? word[0] + lower.slice(1) : lower);
    from = at + word.length;
  });
  return out + text.slice(from);
}

function address(url: string): string {
  return url
    .replace(/^[a-z]+:\/\//i, '')
    .replace(/^www\./i, '')
    .replace(/\/$/, '')
    .replace(/\./g, ' dot ')
    .replace(/\//g, ' slash ')
    .replace(/@/g, ' at ')
    .replace(/-/g, ' dash ')
    .replace(/_/g, ' underscore ')
    .replace(/[?=&#%:~+]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

export function sayEnglish(text: string): string {
  let out = text;
  // Web and mail addresses, without the punctuation that ends the sentence.
  out = out.replace(
    /(?:\bhttps?:\/\/|\bwww\.)[^\s<>()“”"]*[^\s<>()“”".,;:!?'’]|\b[\w.+-]+@[\w-]+(?:\.[\w-]+)+|\b[a-z0-9-]+(?:\.[a-z0-9-]+)*\.(?:com|org|net|edu|gov)\b(?:\/[^\s<>()“”"]*[^\s<>()“”".,;:!?'’])?/gi,
    address,
  );
  // Signs the models leave out, or read as something else ("× 4%": "like pi 4 percent").
  out = out
    .replace(/(\d%?)\s*×\s*(?=[\d$£€¥])/g, '$1 times ')
    .replace(/^\s*=\s*(?=[\d$£€¥])/, 'equals ');
  out = out.replace(
    /([$£€¥])\s?(\d[\d,]*)(?:\.(\d+))?(\s(?:hundred|thousand|million|billion|trillion)\b)?/g,
    (_all, sign: string, whole: string, part: string | undefined, big: string | undefined) => {
      const [one, many] = CURRENCY[sign];
      if (big) return `${whole}${part ? `.${part}` : ''}${big} ${many}`;
      const unit = whole === '1' ? one : many;
      if (part?.length === 2)
        return Number(part) ? `${whole} ${unit} ${Number(part)}` : `${whole} ${unit}`;
      return part ? `${whole}.${part} ${many}` : `${whole} ${unit}`;
    },
  );
  // "C’mon" with a curly apostrophe was read "Simon"; with a straight one it is right.
  out = out.replace(/\b(c)’(mon)\b/gi, "$1'$2");
  out = capitals(out);
  // Brackets: a short pause, as a reader makes; none beside other punctuation.
  if (/[()[\]{}]/.test(out)) {
    out = out
      .replace(/\s*[([{]\s*/g, ', ')
      .replace(/\s*[)\]}]/g, ', ')
      .replace(/,\s*(?=[.,;:!?…—”"’])/g, '')
      .replace(/([“‘(—]\s*|^\s*|[.,;:!?…]\s*), /g, '$1')
      .replace(/,\s*$/, '')
      .replace(/[ \t]{2,}/g, ' ');
  }
  return out.trim();
}
