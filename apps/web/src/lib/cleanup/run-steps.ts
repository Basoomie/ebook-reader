/**
 * @license BSD-3-Clause
 * Copyright (c) 2026, ッツ Reader Authors
 * All rights reserved.
 */

/**
 * The cleanup pages' redesign (2026-12-26): the daily run as stages, each a few steps, in the
 * order the run does them. Words and grouping only: which steps a library has comes from what the
 * server says about it (its rules), and where a run is comes from the server's own step name.
 */

export interface StepText {
  /** The step's name on the page. */
  n: string;
  /** What it does, in one or two plain sentences. */
  w: string;
}

/** Every step of the book run and the jobs outside it, as the page names them. */
export const STEP: Record<string, StepText> = {
  scan: {
    n: 'Look through your download folder',
    w: 'Lists every file in the folder and picks out the ones it has not seen. A file is taken once it has stopped changing for a while, so a download still in progress is left for the next run.'
  },
  archives: {
    n: 'Unpack archives',
    w: 'Opens zip and rar files so the books inside can be read. The archives stay as they are.'
  },
  convert: {
    n: 'Turn picture books into EPUBs',
    w: 'Folders of pictures and picture archives become EPUBs the reader can open. Before one is added, the stores are asked which volume it is.'
  },
  identify: {
    n: 'Read the new files',
    w: 'Opens each new file and reads its title, author and text.'
  },
  compare: {
    n: 'Compare with every book you have',
    w: 'A new file that is the same file, or has the same text or pictures, as a book you have is a copy and is not added. A better copy of a book you have replaces it.'
  },
  add: {
    n: 'Add the books',
    w: 'Adds each new book to Calibre and to the reader’s library.'
  },
  language: {
    n: 'Work out each book’s language',
    w: 'Reads the text to tell Japanese from English. The language decides which stores are asked and which library the book belongs in.'
  },
  check: {
    n: 'Read back what was written',
    w: 'Asks Calibre for the new books again and compares with what the run meant to write.'
  },
  s1: {
    n: 'Identical files',
    w: 'Finds files that are exactly the same, byte for byte, and keeps one.'
  },
  s3: {
    n: 'Same text in other files',
    w: 'Finds two different files that hold the same book and keeps the better copy.'
  },
  inherit: {
    n: 'Replaced books keep their details',
    w: 'When a better copy replaces a book, the new copy takes over what the old one had and it lacks: series, store links, publisher, tags, rating. A value the new copy has is never replaced.'
  },
  s2: {
    n: 'Details from the book’s own file',
    w: 'Takes the title, authors, cover, publisher and language from inside each book file.'
  },
  s4: {
    n: 'Details from the stores',
    w: 'Looks each book up in the online stores and fixes its title, authors, series, number and store links. Two AI models check the answers.'
  },
  s5: {
    n: 'Genres and tags',
    w: 'Two AI models read each book; a genre or tag is kept only when both give it. Your own tags stay.'
  },
  mv: {
    n: 'Move manga to the manga library',
    w: 'Books tagged マンガ or 画像のみ move to the manga library with every detail and your reading data.'
  },
  lm: {
    n: 'Move English books to the English library',
    w: 'Reads each book’s text; a book in English moves to the English library with every detail and your reading data.'
  },
  wv: {
    n: 'Ids of another volume',
    w: 'Finds books holding the store id of another volume, another edition or another author’s book, and takes that id off.'
  },
  sid: {
    n: 'Ids on several books',
    w: 'Finds a store id that two or more books hold and works out whose it is.'
  },
  links: {
    n: 'More direct links',
    w: 'Finds store pages the cleanup already holds for a book that has no direct link to them yet.'
  },
  sl: {
    n: 'Store links in a series',
    w: 'A book missing a store link that the other books of its series have gets it looked up.'
  },
  rdb: {
    n: 'Series from RanobeDB',
    w: 'Puts each light novel in the series RanobeDB lists it under.'
  },
  bl: {
    n: 'Bookmeter links',
    w: 'Checks that each saved 読書メーター link is the listing most readers registered for that book.'
  },
  bm: {
    n: 'More Bookmeter matches',
    w: 'Searches 読書メーター again for books that have no listing there yet.'
  },
  sp: {
    n: 'Series under two names',
    w: 'Finds one series stored under two spellings and merges them where the stores agree.'
  },
  fm: {
    n: 'Books without an EPUB',
    w: 'Converts AZW3, MOBI and other formats to EPUB so the reader can open them, and folds copies into the EPUB book.'
  },
  ef: {
    n: 'Converted EPUBs follow Calibre',
    w: 'A converted EPUB still carries the converter’s title and cover inside the file. This writes Calibre’s own values into the file, so the reader shows the right title while reading.'
  },
  ocr: {
    n: 'Text from the pages',
    w: 'Reads the text off the pages of manga and picture books on the PC, so they can be searched and looked up while reading.'
  }
};

export interface RunStage {
  /** The stage's name. */
  n: string;
  /** What the stage is for. */
  d: string;
  /** Its steps (keys of STEP), in the order the run does them. */
  steps: string[];
}

/** What decides which steps a library has (all read from the server's answers). */
export interface LibraryShape {
  /** Stages 2-5 exist for the library's language. */
  stages: number[];
  /** The id and link cards, the moves and Replaced books exist there. */
  passes: boolean;
  /** The primary library: the move to the manga library starts from it. */
  primary: boolean;
  /** A download folder of the library converts picture books. */
  converts: boolean;
  /** The move by language reads this library. */
  langMove: boolean;
}

/** The library's stages; a stage with no step of the library is left out. */
export function stagesOf(s: LibraryShape): RunStage[] {
  const has = (n: number) => s.stages.includes(n);
  const all: RunStage[] = [
    {
      n: 'Find new files',
      d: 'Looks through your download folder for files it has not seen, and reads them.',
      steps: ['scan', 'archives', ...(s.converts ? ['convert'] : []), 'identify']
    },
    {
      n: 'Set copies aside',
      d: 'A file that is a book you already have is not added.',
      steps: ['compare']
    },
    {
      n: 'Add to Calibre',
      d: 'Adds the new books, then clears out any old copy a better one replaced.',
      steps: ['add', 's1', ...(has(3) ? ['s3'] : []), ...(s.passes ? ['inherit'] : [])]
    },
    {
      n: 'Fill in details',
      d: 'Title, authors, cover, series, store links, genres: first from the book’s own file, then from the stores.',
      steps: has(2)
        ? ['language', 's2', ...(has(4) ? ['s4'] : []), ...(has(5) ? ['s5'] : []), 'check']
        : []
    },
    {
      n: 'Move to its library',
      d:
        s.passes && s.primary
          ? 'Manga and English books go to their own library.'
          : 'English books go to their own library.',
      steps: [...(s.passes && s.primary ? ['mv'] : []), ...(s.passes && s.langMove ? ['lm'] : [])]
    },
    {
      n: 'Check store links',
      d: 'Makes sure each book’s store ids are its own and adds the links its series has.',
      steps: s.passes ? ['wv', 'sid', 'links', 'sl', 'rdb', 'bl', 'bm'] : []
    }
  ];
  return all.filter((g) => g.steps.length > 0);
}

/**
 * The run's own steps (the server's names, in its order) and the row of the page each belongs
 * to, with what the row is doing meanwhile. The `ids` step works through seven rows; `report`
 * belongs to no row.
 */
export const RUN_STEPS: [phase: string, row: string | null, part: string][] = [
  ['scan', 'scan', ''],
  ['archives', 'archives', ''],
  ['convert', 'convert', ''],
  ['identify', 'identify', ''],
  ['compare', 'compare', ''],
  ['confirm', 'add', 'asking the stores which volume each converted book is'],
  ['plan', 'add', 'listing the books to add'],
  ['add', 'add', 'adding them to Calibre'],
  ['index', 'add', 'waiting for the reader to take them in'],
  ['stage1', 's1', ''],
  ['stage3', 's3', ''],
  ['removals', 's3', 'removing the copies these two steps found'],
  ['inherit', 'inherit', ''],
  ['language', 'language', ''],
  ['stage2', 's2', 'reading the files'],
  ['write2', 's2', 'writing the changes'],
  ['stage4', 's4', 'looking the books up'],
  ['ai', 's4', 'the AI models check the answers'],
  ['write4', 's4', 'writing the changes'],
  ['stage5', 's5', 'the AI models read each book'],
  ['write5', 's5', 'writing the tags'],
  ['check', 'check', ''],
  ['move', 'mv', ''],
  ['langmove', 'lm', ''],
  ['ids', 'wv', ''],
  ['report', null, '']
];

/** The id and link rows the run's `ids` step works through, in its order. */
export const ID_ROWS = ['wv', 'sid', 'links', 'sl', 'rdb', 'bl', 'bm'];

export interface RunPosition {
  /** Index of the stage the run is in. */
  stage: number;
  /** Index of the row inside that stage. */
  row: number;
  /** What the row is doing ('' when the row's name says it). */
  part: string;
}

/**
 * Where a running run is on the page. A step the library has no row for (the run passes it at
 * once) shows as the nearest row before it, so the mark never goes backwards. `idsDone`: how many
 * of the id rows the `ids` step has finished.
 */
export function runPosition(stages: RunStage[], phase: string, idsDone = 0): RunPosition {
  const at = new Map<string, [number, number]>();
  stages.forEach((g, i) => g.steps.forEach((id, j) => at.set(id, [i, j])));
  const last: RunPosition = {
    stage: Math.max(0, stages.length - 1),
    row: Math.max(0, (stages[stages.length - 1]?.steps.length ?? 1) - 1),
    part: ''
  };
  if (phase === 'done' || phase === 'report') return last;
  const index = RUN_STEPS.findIndex(([p]) => p === phase);
  if (index < 0) return { stage: 0, row: 0, part: '' };
  if (phase === 'ids') {
    const rows = ID_ROWS.filter((id) => at.has(id));
    if (rows.length) {
      const [stage, row] = at.get(rows[Math.min(Math.max(0, idsDone), rows.length - 1)])!;
      return { stage, row, part: '' };
    }
  }
  for (let i = index; i >= 0; i--) {
    const [, row, part] = RUN_STEPS[i];
    const pos = row ? at.get(row) : undefined;
    if (pos) return { stage: pos[0], row: pos[1], part: i === index ? part : '' };
  }
  return { stage: 0, row: 0, part: '' };
}

/** The run's own steps that count towards a row's time (a row can span several). */
export function phasesOfRow(row: string): string[] {
  if (ID_ROWS.includes(row)) return row === 'wv' ? ['ids'] : [];
  return RUN_STEPS.filter(([, r]) => r === row).map(([p]) => p);
}

/** "45 s", "9 min", "1 h 52 min"; '' for nothing measured. */
export function tookText(ms: number): string {
  if (!Number.isFinite(ms) || ms < 1000) return '';
  const s = Math.round(ms / 1000);
  if (s < 90) return `${s} s`;
  const m = Math.round(s / 60);
  if (m < 60) return `${m} min`;
  return m % 60 ? `${Math.floor(m / 60)} h ${m % 60} min` : `${m / 60} h`;
}
