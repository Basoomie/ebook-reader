/**
 * The English library's corrections (WP22b step 1; the list and its evidence approved by the
 * user 2026-11-30: `design/cleanup-reference/wp22b-corrections.md`). Each is written by stage 5
 * as the user's own value (source `user`), only where the book has no user value yet, so no
 * later pass, re-decision or new arrival run overwrites it.
 *
 * Keyed by the recording's torrent file or folder (relative to torrents/audiobooks/english, as
 * the labels name it): most of these books have no store record of their own, so the Japanese
 * list's record key can't name them. A key matches the unit holding that file, or any file
 * under that folder (as the gate finds a label's unit).
 *
 * A narrators correction also sets "multiple narrators" from its length (the setting's minimum).
 */
import type { SeriesEntry } from '../meta-rules';

export type EnglishCorrectionField = 'title' | 'authors' | 'narrators' | 'series';

export interface EnglishCorrection {
  /** The recording's torrent file or folder (relative to the torrents root). */
  torrent: string;
  field: EnglishCorrectionField;
  value: string | string[] | SeriesEntry[];
  /** The label id the evidence is filed under. */
  ref: string;
}

const s = (name: string, position: number): SeriesEntry => ({
  name,
  position,
  label: String(position),
});

const KING = 'Stephen King/Stephen King - ';

export const EN_CORRECTIONS: readonly EnglishCorrection[] = [
  // Titles
  { ref: 'E030', torrent: 'Discworld/18 - Masquerade', field: 'title', value: 'Maskerade' },
  {
    ref: 'E040',
    torrent: 'Discworld/28 - Amazing Maurice',
    field: 'title',
    value: 'The Amazing Maurice and His Educated Rodents',
  },
  {
    ref: 'E072',
    torrent: 'Joe Dispenza Collection 3 Books Set Becoming Supernatural.m4b',
    field: 'title',
    value: 'Joe Dispenza Collection: 3 Books Set',
  },
  {
    ref: 'E112',
    torrent: `${KING}2000 - On Writing.m4b`,
    field: 'title',
    value: 'On Writing: A Memoir of the Craft',
  },
  { ref: 'E118', torrent: `${KING}2006 - Cell.m4b`, field: 'title', value: 'Cell' },
  {
    ref: 'E012',
    torrent: 'Dark Psychology and Manipulation - William Cure (M4B)',
    field: 'title',
    value: 'Dark Psychology and Manipulation',
  },
  {
    ref: 'E143',
    torrent: 'Adam Eason - Secrets of Self-Hypnosis Masterclass  Full Course',
    field: 'title',
    value: 'Secrets of Self-Hypnosis Masterclass',
  },
  { ref: 'E027', torrent: 'Discworld/15 - Men At Arms', field: 'title', value: 'Men at Arms' },
  {
    ref: 'E044',
    torrent: 'Discworld/32 - A Hat Full Of Sky',
    field: 'title',
    value: 'A Hat Full of Sky',
  },
  { ref: 'E046', torrent: 'Discworld/34 - Thud', field: 'title', value: 'Thud!' },
  {
    ref: 'E056',
    torrent:
      'Discworld/BBC Radio Collection/3 The Amazing Maurice and His Educated Rodents - Terry Pratchett',
    field: 'title',
    value: 'The Amazing Maurice & His Educated Rodents',
  },
  {
    ref: 'E078',
    torrent: `${KING}1975 - Salem's Lot (1 of 2).m4b`,
    field: 'title',
    value: "'Salem's Lot",
  },
  {
    ref: 'E109',
    torrent: `${KING}1998 - Bag Of Bones (1 of 2).m4b`,
    field: 'title',
    value: 'Bag of Bones',
  },
  {
    ref: 'E128',
    torrent: `${KING}DT4 - Wizard & Glass (1 of 3).m4b`,
    field: 'title',
    value: 'Wizard and Glass',
  },
  {
    ref: 'E129',
    torrent: `${KING}DT5 - Wolves Of The Calla (1 of 3).m4b`,
    field: 'title',
    value: 'Wolves of the Calla',
  },

  // Series (in order: the folder follows the first one with a number)
  {
    ref: 'E030',
    torrent: 'Discworld/18 - Masquerade',
    field: 'series',
    value: [s('Discworld', 18), s('Discworld: Witches', 5)],
  },
  {
    ref: 'E040',
    torrent: 'Discworld/28 - Amazing Maurice',
    field: 'series',
    value: [s('Discworld', 28), s('Discworld: For Kids', 1)],
  },
  {
    ref: 'E050',
    torrent: 'Discworld/38 - I Shall Wear Midnight',
    field: 'series',
    value: [s('Discworld', 38), s('Discworld: Tiffany Aching', 4), s('Discworld: For Kids', 5)],
  },
  ...(
    [
      ['E125', 'DT1 - The Gunslinger.m4b', 1],
      ['E126', 'DT2 - The Drawing Of The Three.m4b', 2],
      ['E127', 'DT3 - The Waste Lands (1 of 2).m4b', 3],
      ['E128', 'DT4 - Wizard & Glass (1 of 3).m4b', 4],
      ['E129', 'DT5 - Wolves Of The Calla (1 of 3).m4b', 5],
      ['E130', 'DT6 - Song Of Susannah (1 of 2).m4b', 6],
    ] as const
  ).map(
    ([ref, file, n]): EnglishCorrection => ({
      ref,
      torrent: `${KING}${file}`,
      field: 'series',
      value: [s('The Dark Tower', n)],
    }),
  ),

  // Authors
  {
    ref: 'E050',
    torrent: 'Discworld/38 - I Shall Wear Midnight',
    field: 'authors',
    value: ['Terry Pratchett'],
  },
  {
    ref: 'E037',
    torrent: 'Discworld/25 - The Truth',
    field: 'authors',
    value: ['Terry Pratchett'],
  },
  {
    ref: 'E072',
    torrent: 'Joe Dispenza Collection 3 Books Set Becoming Supernatural.m4b',
    field: 'authors',
    value: ['Joe Dispenza'],
  },

  // Narrators
  { ref: 'E032', torrent: 'Discworld/20 - Hogfather', field: 'narrators', value: ['Nigel Planer'] },
  {
    ref: 'E012',
    torrent: 'Dark Psychology and Manipulation - William Cure (M4B)',
    field: 'narrators',
    value: ['Nicholas Connell'],
  },
  {
    ref: 'E037',
    torrent: 'Discworld/25 - The Truth',
    field: 'narrators',
    value: ['Stephen Briggs'],
  },
  {
    ref: 'E040',
    torrent: 'Discworld/28 - Amazing Maurice',
    field: 'narrators',
    value: ['Stephen Briggs'],
  },
  ...(
    [
      ['E078', "1975 - Salem's Lot (1 of 2).m4b", ['Ron McLarty']],
      ['E109', '1998 - Bag Of Bones (1 of 2).m4b', ['Stephen King']],
      ['E112', '2000 - On Writing.m4b', ['Stephen King']],
      ['E114', '2001 - Dreamcatcher (1 of 2).m4b', ['Jeffrey DeMunn']],
      ['E123', '2010 - Full Dark, No Stars (1).m4b', ['Craig Wasson', 'Jessica Hecht']],
      ['E125', 'DT1 - The Gunslinger.m4b', ['George Guidall']],
      ['E126', 'DT2 - The Drawing Of The Three.m4b', ['Frank Muller']],
      ['E127', 'DT3 - The Waste Lands (1 of 2).m4b', ['Frank Muller']],
      ['E128', 'DT4 - Wizard & Glass (1 of 3).m4b', ['Frank Muller']],
      ['E129', 'DT5 - Wolves Of The Calla (1 of 3).m4b', ['George Guidall']],
      ['E130', 'DT6 - Song Of Susannah (1 of 2).m4b', ['George Guidall']],
    ] as const
  ).map(
    ([ref, file, names]): EnglishCorrection => ({
      ref,
      torrent: `${KING}${file}`,
      field: 'narrators',
      value: [...names],
    }),
  ),
];
