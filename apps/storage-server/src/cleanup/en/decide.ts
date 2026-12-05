/**
 * English books part C: what an English EPUB says about itself (stage 2 for English).
 *
 * The title in the decided form (Q6 (a)), the authors "First Last", and the series and number
 * the file's title and name give, each from the file's own evidence only: the OPF, the first
 * pages (title page, copyright page) and the source file's name. No online source is read here
 * (part D). Part B's findings decide what is trusted (english-library-b-stop2.md section 2):
 *
 *  - an Anna's Archive title is never taken alone: it is cut short on a third of the books. Its
 *    subtitle is used whole only when the name can't have been cut, and otherwise only as the
 *    start of what the title page prints;
 *  - an Anna ISBN is never written by this stage (wrong on 1 in 7): it is evidence for part D,
 *    which checks it against a record of the same book;
 *  - the OPF's author field sometimes holds the title, a translator or a company: those go to
 *    review, or are left out when the book's own pages say what the person did.
 *
 * Pure functions.
 */
import { cipRecords, type CipRecord } from './cip';
import {
  cipRolesOf,
  creditsOf,
  decidePeople,
  dashParts,
  oneLetterApart,
  pagesName,
  personName,
  printedName,
  samePerson,
  splitPeople,
  type EnCreator,
  type PeopleDecision,
} from './names';
import { normEn, tidySpaces, titleKeyEn } from './text';
import {
  annaName,
  cleanTitleEn,
  isGenreNote,
  isPublisherLine,
  looseKey,
  mainKey,
  omnibusWords,
  pagesPrint,
  printedMain,
  splitSubtitle,
  subtitleStartingWith,
  titleCaseEn,
  titlePageSubtitle,
  type AnnaName,
  type CleanedTitle,
  type SeriesNote,
} from './title-rules';

/** The version of the English reading of a file (a change makes stage 2 read the files again). */
export const EN_FACTS_VERSION = 1;

/** What the English stage 2 reads from an EPUB beside the shared file facts. */
export interface EnFileFacts {
  /** EN_FACTS_VERSION when the file was read (absent in the measurement's inputs). */
  v?: number;
  /** Every dc:title in file order, with its title-type (main, subtitle, edition…) when given. */
  titles: { text: string; type: string | null }[];
  /** The file's own series field (calibre:series, belongs-to-collection). */
  series: { name: string; index: number | null } | null;
  /**
   * The text of the book's front pages, a line per block: the first spine documents and the
   * copyright page wherever it stands (some publishers print it at the back).
   */
  pages: string[];
}

export interface TitleDecision {
  title: string;
  /** How the subtitle was found, when the OPF's main title had none. */
  subtitleFrom: 'opf' | 'name' | 'page' | 'page+name' | 'record' | 'record+name' | null;
  series: SeriesNote | null;
  /** The file's title names several books in one ("Omnibus", "3 Books in 1"). */
  omnibus: string | null;
  editions: string[];
  /** Why the title isn't sure (review), or null. */
  problem: string | null;
  /** The name's title showed a subtitle that was cut short and the pages didn't complete it. */
  cutSubtitle: boolean;
}

const BARE_EDITION_TAIL = /\s+(illustrated|annotated|unabridged|abridged)$/i;

/** Where the pages print the text before and after "..." on one line, the words between. */
function fillElision(pages: readonly string[], title: string): string | null {
  const m = /^(.*\S)\s*(?:\.\.\.|…)\s*(\S.*)$/.exec(title);
  if (!m) return null;
  const head = m[1].split(/\s+/).slice(-4).join(' ');
  const tail = m[2].split(/\s+/).slice(0, 4).join(' ');
  const hk = normEn(head);
  const tk = normEn(tail);
  if (hk === '' || tk === '') return null;
  for (const page of pages.slice(0, 8)) {
    const flat = tidySpaces(page.replace(/\n/g, ' '));
    const words = flat.split(' ');
    const keys = words.map((w) => normEn(w));
    const hw = hk.split(' ');
    const tw = tk.split(' ');
    const flatKeys: { key: string; at: number }[] = [];
    keys.forEach((k, at) =>
      k
        .split(' ')
        .filter((x) => x !== '')
        .forEach((key) => flatKeys.push({ key, at })),
    );
    for (let i = 0; i + hw.length <= flatKeys.length; i++) {
      if (!hw.every((w, k) => flatKeys[i + k].key === w)) continue;
      for (let j = i + hw.length; j < Math.min(flatKeys.length, i + hw.length + 14); j++) {
        if (j + tw.length > flatKeys.length) break;
        if (!tw.every((w, k) => flatKeys[j + k].key === w)) continue;
        const from = flatKeys[i + hw.length - 1].at + 1;
        const to = flatKeys[j].at;
        if (to <= from) continue;
        const between = words.slice(from, to).join(' ');
        return tidySpaces(`${m[1]} ${between} ${m[2]}`);
      }
    }
  }
  return null;
}

/** A title cut inside its last word: completed from the page that prints it, else null. */
function completeCutTitle(pages: readonly string[], title: string): string | null {
  const words = tidySpaces(title).split(' ');
  if (words.length < 3) return null;
  const keys = normEn(title).split(' ');
  const last = keys[keys.length - 1];
  for (const page of pages.slice(0, 8)) {
    const lines = page.split('\n').map((l) => tidySpaces(l));
    for (let i = 0; i < lines.length; i++) {
      let joined = '';
      for (let j = i; j < Math.min(lines.length, i + 5); j++) {
        joined = tidySpaces(`${joined} ${lines[j]}`);
        const jk = normEn(joined).split(' ');
        if (jk.length < keys.length) continue;
        const same = keys.slice(0, -1).every((w, k) => jk[k] === w);
        if (!same) break;
        const word = jk[keys.length - 1];
        if (word.length > last.length && word.startsWith(last)) {
          // The page's own words for the last word, to the end of that line.
          const pageWords = joined.split(' ');
          let n = 0;
          let at = 0;
          for (; at < pageWords.length && n < keys.length; at++)
            n += normEn(pageWords[at])
              .split(' ')
              .filter((x) => x !== '').length;
          return tidySpaces([...words.slice(0, -1), ...pageWords.slice(at - 1)].join(' '));
        }
        break;
      }
    }
  }
  return null;
}

/** Whether a title's last word is a start of a longer word in the pages' text (and never whole). */
function endsMidWord(pages: readonly string[], title: string): boolean {
  const keys = normEn(title).split(' ');
  const last = keys[keys.length - 1];
  if (!last || last.length < 2 || keys.length < 3) return false;
  const prev = keys[keys.length - 2];
  const text = normEn(pages.slice(0, 8).join('\n'));
  if (new RegExp(`(?:^| )${prev} ${last}(?: |$)`).test(text)) return false;
  return new RegExp(`(?:^| )${prev} ${last}[a-z0-9]`).test(text);
}

/** "Fourth Wing - The Empyrean #1": the title, and the series and number after the dash. */
function seriesAfterDash(title: string): { title: string; name: string; number: number } | null {
  const m = /^(.+?)(?::\s+|\s+[-–—]\s+)(.+?)\s*#\s*(\d+(?:\.\d+)?)\s*$/.exec(title);
  return m ? { title: tidySpaces(m[1]), name: tidySpaces(m[2]), number: Number(m[3]) } : null;
}

/**
 * The subtitle the book's cataloging record gives its title (in title case: the record writes
 * it in catalog case). A record's "with a new introduction…" is an edition's note, not a subtitle.
 */
function recordSubtitle(records: readonly CipRecord[], main: string): string | null {
  for (const r of records) {
    if (!r.subtitle || looseKey(r.title) !== looseKey(main)) continue;
    if (/^with\b/i.test(r.subtitle)) continue;
    return titleCaseEn(r.subtitle);
  }
  return null;
}

export function decideTitleEn(
  rawTitle: string | null,
  en: EnFileFacts,
  sourceName: string | null,
  authors: readonly string[],
  creators: readonly EnCreator[] = [],
): TitleDecision {
  const raw = tidySpaces(rawTitle);
  const none: TitleDecision = {
    title: '',
    subtitleFrom: null,
    series: null,
    omnibus: null,
    editions: [],
    problem: 'The file has no title',
    cutSubtitle: false,
  };
  if (raw === '') return none;
  let problem: string | null = null;

  // "1954 Ray Bradbury - Fahrenheit 451" with the title in the author field: the part that is
  // the author field is the title (reviewed: the file's fields are mixed up).
  let base = raw;
  const parts = dashParts(raw);
  if (parts.length > 1) {
    const creatorKeys = creators
      .filter((c) => !c.role || c.role === 'aut')
      .map((c) => normEn(c.name));
    const hit = parts.find((p) => creatorKeys.includes(normEn(p)));
    if (hit) {
      base = hit;
      // Sure when the book prints that part as its title; else the fields are only mixed up.
      if (!pagesPrint(en.pages, hit)) problem = "The file's author field holds the title";
    }
  }

  let c: CleanedTitle = cleanTitleEn(base, authors);
  let title = c.title;
  if (title === '') return none;

  if (/\.\.\.|…/.test(title)) {
    const filled = fillElision(en.pages, title);
    if (filled) title = cleanTitleEn(filled, authors).title;
    else problem = problem ?? 'The file\'s title is shortened ("...")';
  } else if (endsMidWord(en.pages, title)) {
    const whole = completeCutTitle(en.pages, title);
    if (whole) title = cleanTitleEn(whole, authors).title;
    else problem = problem ?? "The file's title is cut short";
  }

  let { main, sub } = splitSubtitle(title);
  let subtitleFrom: TitleDecision['subtitleFrom'] = null;
  let cutSubtitle = false;

  // A second dc:title that is the subtitle (EPUB 3 writes it apart).
  if (!sub) {
    for (const t of en.titles) {
      const text = tidySpaces(t.text);
      if (
        text === '' ||
        titleKeyEn(text) === titleKeyEn(base) ||
        titleKeyEn(text) === titleKeyEn(raw)
      )
        continue;
      if (t.type && !['subtitle', 'short', 'expanded', 'extended'].includes(t.type)) continue;
      // A document's file name is no title of the book's.
      if (DOCUMENT_NAME.test(text)) continue;
      const ct = cleanTitleEn(text, authors);
      // A second title that is the edition ("50th Anniversary Edition") is no subtitle.
      if (ct.title === '' || ct.editions.length > 0) continue;
      const k = mainKey(ct.title);
      if (t.type === 'expanded' || t.type === 'extended' || k.startsWith(`${mainKey(main)} `)) {
        const s = splitSubtitle(ct.title);
        if (mainKey(s.main) === mainKey(main) && s.sub) {
          sub = s.sub;
          subtitleFrom = 'opf';
          break;
        }
        continue;
      }
      if (t.type === 'short') continue;
      sub = ct.title;
      subtitleFrom = 'opf';
      break;
    }
  }

  const an: AnnaName | null = annaName(sourceName);
  const records = cipRecords(en.pages);

  // The main title as the book prints it, where the file's differs only by its article or a
  // number written as a word.
  const printed = printedMain(en.pages, main);
  if (printed && looseKey(printed) === looseKey(main)) main = printed;

  // The file's title has a subtitle and the book's own title page prints another one (the file
  // describes another edition): the printed one is proposed, for review.
  if (sub && subtitleFrom === null) {
    const pageSub = titlePageSubtitle(en.pages, main, authors);
    if (pageSub) {
      const a = titleKeyEn(sub);
      const b = titleKeyEn(pageSub);
      if (a !== b && !a.startsWith(`${b} `) && !b.startsWith(`${a} `)) {
        sub = pageSub;
        subtitleFrom = 'page';
        problem = problem ?? "The file's title has another subtitle than the book's title page";
      }
    }
  }

  if (!sub) {
    let nameSub: string | null = null;
    if (an) {
      const ct = cleanTitleEn(an.title, authors);
      const s = splitSubtitle(ct.title);
      // "Fourth Wing - The Empyrean #1": a series note, never a subtitle.
      if (looseKey(s.main) === looseKey(main) && s.sub && !seriesAfterDash(an.title))
        nameSub = s.sub;
    }
    const recordSub = recordSubtitle(records, main);
    if (nameSub) {
      // The name shows a subtitle's start (never taken alone: cut short on a third of the
      // books); the book's own pages or its cataloging record give the whole of it.
      const nk = titleKeyEn(nameSub);
      const starts = (x: string | null): x is string => {
        const k = titleKeyEn(x);
        return k !== '' && (k === nk || k.startsWith(`${nk} `));
      };
      const pageSub = titlePageSubtitle(en.pages, main, authors, true);
      const completed = subtitleStartingWith(en.pages, nameSub);
      if (completed && recordSub && titleKeyEn(completed.text) === titleKeyEn(recordSub)) {
        sub = completed.text;
        subtitleFrom = 'page+name';
      } else if (completed?.oneLine) {
        sub = completed.text;
        subtitleFrom = 'page+name';
      } else if (starts(pageSub)) {
        sub = pageSub;
        subtitleFrom = 'page+name';
      } else if (starts(recordSub)) {
        sub = recordSub;
        subtitleFrom = 'record+name';
      } else if (completed) {
        sub = completed.text;
        subtitleFrom = 'page+name';
      } else cutSubtitle = true;
    } else {
      const pageSub = titlePageSubtitle(en.pages, main, authors);
      if (pageSub) {
        sub = pageSub;
        subtitleFrom = 'page';
      } else if (recordSub) {
        sub = recordSub;
        subtitleFrom = 'record';
      }
    }
    // "A Novel" under a title says what kind of book it is.
    if (sub && isGenreNote(sub)) {
      sub = null;
      subtitleFrom = null;
    }
  }

  // "… Illustrated" with no punctuation: an edition word only when the book prints the title
  // without it (a title may end in the word: never cut on the word alone).
  if (!sub) {
    const m = BARE_EDITION_TAIL.exec(main);
    if (m) {
      const shorter = tidySpaces(main.slice(0, m.index));
      const printsShorter =
        pagesPrint(en.pages, shorter) ||
        records.some((r) => titleKeyEn(r.title) === titleKeyEn(shorter));
      if (shorter.split(' ').length >= 2 && printsShorter && !pagesPrint(en.pages, main)) {
        main = shorter;
        c = { ...c, editions: [...c.editions, m[1]] };
      }
    }
  }

  // A subtitle set in brackets ("(The Art of Realizing Your Desires)") is written without them.
  if (sub) {
    const wrapped = /^\(([^()]+)\)$/.exec(tidySpaces(sub));
    if (wrapped) sub = tidySpaces(wrapped[1]);
  }
  title = sub ? `${main}: ${sub}` : main;

  // The series: the title's own words or its bracket, else the name's, else the file's field
  // (a publisher's line is never a series).
  let series: SeriesNote | null = c.series;
  if (!series && an) {
    // "Fourth Wing - The Empyrean #1", "The maze runner The Maze Runner Series, Book 1"
    const m = seriesAfterDash(an.title);
    if (m && mainKey(m.title) === mainKey(main))
      series = { name: m.name, number: m.number, from: 'name' };
    else {
      const ct = cleanTitleEn(an.title, authors);
      if (ct.series) {
        // The name may say the title first, with nothing between it and the series.
        const mk = mainKey(main);
        const words = ct.series.name.split(' ');
        let name = ct.series.name;
        for (let k = 1; k < words.length; k++) {
          if (mainKey(words.slice(0, k).join(' ')) !== mk) continue;
          name = tidySpaces(
            words
              .slice(k)
              .join(' ')
              .replace(/^[\s:–—-]+/, ''),
          );
          break;
        }
        if (name !== '') series = { ...ct.series, name, from: 'name' };
      }
    }
  }
  if (
    !series &&
    en.series &&
    tidySpaces(en.series.name) !== '' &&
    !isPublisherLine(en.series.name)
  ) {
    series = { name: tidySpaces(en.series.name), number: en.series.index, from: 'opf' };
  }

  return {
    title,
    subtitleFrom,
    series,
    omnibus: omnibusWords(raw) ?? (an ? omnibusWords(an.title) : null),
    editions: c.editions,
    problem,
    cutSubtitle,
  };
}

export interface EnDecision {
  title: TitleDecision;
  people: PeopleDecision;
}

/** Everything the English stage 2 decides from one file. */
/**
 * A title that is a document's file name ("Microsoft Word - Getty.doc"): the file's title and
 * author fields were filled by a word processor, not the book.
 */
const DOCUMENT_NAME =
  /^microsoft (?:word|powerpoint|excel)\b|\.(?:docx?|rtf|odt|pdf|pages|wpd|indd|qxd|txt)$/i;

export function decideEn(
  fileTitle: string | null,
  fileCreators: readonly EnCreator[],
  en: EnFileFacts,
  sourceName: string | null,
): EnDecision {
  const an = annaName(sourceName);
  let rawTitle = fileTitle;
  let creators = fileCreators;
  let documentProblem: string | null = null;
  if (DOCUMENT_NAME.test(tidySpaces(fileTitle))) {
    // The source file's name gives the title, sure where the book prints it; the author the
    // word processor wrote is nobody's (the name's authors are taken below where the pages
    // name them as the author).
    const nameMain = an ? splitSubtitle(cleanTitleEn(an.title).title).main : '';
    if (an && nameMain !== '' && pagesPrint(en.pages, nameMain)) rawTitle = an.title;
    else documentProblem = "The file's title is a document's file name";
    if (an) creators = [];
  }
  let people = decidePeople(creators, en.pages, rawTitle);
  const records = cipRecords(en.pages);
  const mainTitleKey = mainKey(splitSubtitle(cleanTitleEn(rawTitle).title).main);
  const nameAuthors = an
    ? splitPeople(an.authors)
        .map((p) => personName(p))
        .filter((p) => p !== '')
    : [];
  /** The name as the book prints it, and whether its pages name the person as an author. */
  const asAuthor = (name: string): string | null => {
    const n = printedName(en.pages, name, true)?.name ?? name;
    const credits = creditsOf(en.pages, n, mainTitleKey);
    for (const role of cipRolesOf(records, n)) credits.add(role);
    if (credits.has('translator') || credits.has('editor') || credits.has('other')) return null;
    return credits.has('author') || credits.has('bare') ? n : null;
  };

  // The author field held the title: the other part of "Author - Title" is the author, sure
  // when the book's pages name them as the author.
  if (people.problem === "The file's author field holds the title" && people.authors.length === 0) {
    const titleKeys = creators.map((c) => normEn(c.name));
    const other = dashParts(rawTitle)
      .filter((p) => !titleKeys.includes(normEn(p)))
      .map((p) => tidySpaces(p.replace(/^(?:1[5-9]|20)\d\d\s+/, '')))
      .filter((p) => p !== '');
    if (other.length === 1) {
      const found = splitPeople(other[0]).map((p) => personName(p));
      if (found.length > 0) {
        const proven = found.map((n) => asAuthor(n));
        people = proven.every((n) => n !== null)
          ? { ...people, authors: proven as string[], problem: null }
          : { ...people, authors: found };
      }
    }
  }

  // The file names no author, or only a translator or an editor: the author is who the source
  // file's name gives and the book's own pages name as the author.
  if (people.authors.length === 0 && nameAuthors.length > 0) {
    const found: string[] = [];
    for (const n of nameAuthors) {
      if (people.dropped.some((d) => samePerson(d.name, n))) continue;
      const a = asAuthor(n);
      if (a && !found.some((x) => samePerson(x, a))) found.push(a);
    }
    if (found.length > 0) people = { ...people, authors: found, problem: null };
  }

  // The file's author is named nowhere in the book, and the book's cataloging record names its
  // author: sure when the source file's name gives the same person, else review.
  if (
    people.authors.length > 0 &&
    people.problem === null &&
    !people.authors.some((a) => pagesName(en.pages, a))
  ) {
    const recordAuthors = records
      .flatMap((r) => r.people)
      .filter((p) => p.roles.includes('author'))
      .map((p) => personName(p.inverted))
      .filter((p, i, all) => p !== '' && all.findIndex((x) => samePerson(x, p)) === i);
    if (
      recordAuthors.length > 0 &&
      !recordAuthors.some((r) => people.authors.some((a) => samePerson(a, r)))
    ) {
      // One letter lost in the file's field ("Kenworhty"): the record's spelling.
      const respelled = people.authors.map(
        (a) => recordAuthors.find((r) => oneLetterApart(a, r)) ?? null,
      );
      if (respelled.every((r) => r !== null))
        people = { ...people, authors: respelled as string[] };
      else if (recordAuthors.every((r) => nameAuthors.some((n) => samePerson(n, r))))
        people = { ...people, authors: recordAuthors };
      else
        people = {
          ...people,
          problem: "The book's cataloging record names another author than the file",
        };
    }
  }
  // A document's author left with nobody the book names: shown for review.
  if (creators !== fileCreators && people.authors.length === 0)
    people = {
      ...people,
      problem: people.problem ?? "The file's author is a word processor's user",
    };
  const names = [...people.authors, ...people.dropped.map((d) => d.name)];
  // A document's title page closes at the name's author too (its own author is nobody's).
  if (creators !== fileCreators) names.push(...nameAuthors);
  let title = decideTitleEn(rawTitle, en, sourceName, names, creators);
  if (documentProblem) title = { ...title, problem: title.problem ?? documentProblem };
  return { title, people };
}
