/**
 * Stage 5 (WP20f): the fixed vocabulary of genres, nonfiction subjects, tags and format tags,
 * each with a fixed id and its Japanese and English labels (library-cleanup-plan.md section 7,
 * approved 2026-11-13; スポーツ added after the genre test). Calibre gets the Japanese labels, so
 * switching language later is one rename with no new analysis.
 *
 * Also the RanobeDB mapping (approved with the WP20f plan, 2026-11-21: the genre test's
 * `score_genre.py` is lost), the store-category rules and the tag removals (Appendix A of the
 * plan).
 */
import type { Format } from '../stage4/rules-v3';
import { STARTING_TAGS, type ListEntry, type StartGroup } from './starting-tags';

export interface Term {
  id: string;
  ja: string;
  en: string;
  /** A hint for the models, as the genre test's prompt gave it. */
  hint?: string;
}

const termOf = (e: ListEntry): Term => ({
  id: e.id,
  ja: e.ja,
  en: e.en,
  ...(e.hint ? { hint: e.hint } : {}),
});
const ofGroup = (g: StartGroup): Term[] => STARTING_TAGS.filter((e) => e.group === g).map(termOf);

export const GENRES: readonly Term[] = ofGroup('genre');
export const SUBJECTS: readonly Term[] = ofGroup('subject');
export const TAGS: readonly Term[] = ofGroup('tag');

/** The adaptation tags (from RanobeDB's tie-ins or a description that states it; never guessed). */
export const ADAPTATIONS: readonly Term[] = ofGroup('adaptation');

/** The format tags (decided with the user 2026-11-21). */
export const FORMAT_TAGS: Record<Format, Term> = Object.fromEntries(
  STARTING_TAGS.filter((e) => e.group === 'format' && e.format).map((e) => [e.format, termOf(e)]),
) as Record<Format, Term>;

export type Kind = 'genre' | 'subject' | 'tag' | 'adaptation' | 'format';

const ALL: [Kind, readonly Term[]][] = [
  ['genre', GENRES],
  ['subject', SUBJECTS],
  ['tag', TAGS],
  ['adaptation', ADAPTATIONS],
  ['format', Object.values(FORMAT_TAGS)],
];

/** Every term by its id. */
export const BY_ID: ReadonlyMap<string, Term & { kind: Kind }> = new Map(
  ALL.flatMap(([kind, list]) => list.map((t) => [t.id, { ...t, kind }] as const)),
);

export const GENRE_IDS = new Set(GENRES.map((t) => t.id));
export const SUBJECT_IDS = new Set(SUBJECTS.map((t) => t.id));
export const TAG_IDS = new Set(TAGS.map((t) => t.id));

/** The Japanese label Calibre gets. */
export function label(id: string): string {
  const t = BY_ID.get(id);
  if (!t) throw new Error(`No such genre or tag: ${id}`);
  return t.ja;
}

/**
 * An answer's term as an id: the id itself, or its Japanese label (Luna answered with labels in
 * 174 of 235 books of the genre test; labels are unique), with or without the test prompt's hint
 * in brackets. Unknown = null (dropped and counted).
 */
export function termId(raw: unknown, allowed: ReadonlySet<string>): string | null {
  if (typeof raw !== 'string') return null;
  const s = raw.trim();
  if (allowed.has(s)) return s;
  const bare = s.replace(/\s*[(（][^)）]*[)）]\s*$/, '').trim();
  for (const id of allowed) {
    // A tag added to "Tags you can pick" has its label as its id (matched above).
    const t = BY_ID.get(id);
    if (!t) {
      if (id === bare) return id;
      continue;
    }
    if (t.ja === s || t.ja === bare || t.id === bare.toLowerCase()) return id;
  }
  return null;
}

// ---------------------------------------------------------------------------------------------
// RanobeDB (Appendix B of the WP20f plan; a series' tags are typed genre or tag)

/** A site's names → the ids of the entries that list them (`pick` an entry's names for the site). */
export function siteMap(
  entries: readonly ListEntry[],
  pick: (e: ListEntry) => readonly string[] | undefined,
): Record<string, string[]> {
  const out: Record<string, string[]> = {};
  for (const e of entries) for (const n of pick(e) ?? []) (out[n] ??= []).push(e.id);
  return out;
}

/** RanobeDB genre/tag name → our ids. */
export const RANOBEDB_MAP: Readonly<Record<string, readonly string[]>> = siteMap(
  STARTING_TAGS,
  (e) => e.ranobedb,
);

/** A RanobeDB series' tags as our ids (romance + comedy also make romcom: section 7's table). */
export function fromRanobedb(
  tags: readonly { name?: unknown; type?: unknown }[],
  map: Readonly<Record<string, readonly string[]>> = RANOBEDB_MAP,
): string[] {
  const names = new Set(
    tags.map((t) => (typeof t.name === 'string' ? t.name.trim().toLowerCase() : '')),
  );
  const out = new Set<string>();
  for (const n of names) for (const id of map[n] ?? []) out.add(id);
  if (names.has('romance') && names.has('comedy')) out.add('romcom');
  return [...out].sort();
}

// ---------------------------------------------------------------------------------------------
// Store categories (the identified Amazon record's menu path and ranking categories)

const BL_CATEGORIES =
  /^ボーイズラブ(ノベルス|マンガ|コミックス)?(\s*[(（](Kindleストア|本)[)）])?$/;
const TL_CATEGORIES = /^ティーンズラブ(\s*[(（](Kindleストア|本)[)）])?$/;
const ADULT_CATEGORIES = new Set([
  '二次元ドリーム文庫',
  '美少女文庫',
  'ぷちぱら文庫',
  'オトナ文庫',
  'アダルト',
  'アダルト (Kindleストア)',
  'アダルト小説・サブカルチャー',
]);

/** The genres a store category settles by itself: BL, TL and adult imprints. */
export function fromStoreCategories(categories: readonly string[]): string[] {
  const out = new Set<string>();
  for (const raw of categories) {
    const c = raw.trim();
    if (BL_CATEGORIES.test(c)) out.add('bl');
    if (TL_CATEGORIES.test(c)) out.add('tl');
    if (ADULT_CATEGORIES.has(c)) out.add('adult');
  }
  return [...out].sort();
}

// ---------------------------------------------------------------------------------------------
// Tags removed (Appendix A of the WP20f plan, approved by the user 2026-11-21)

/** The workflow tags (the four Google-run ones are recorded in calibre_marks before removal). */
export const WORKFLOW_TAGS = [
  'not_uploaded',
  'curated',
  'ln',
  'needs-metadata',
  'metadata-processed',
  'metadata-unmatched',
  'missing-metadata',
] as const;

/** The Google-run workflow marks whose books are recorded first (stage 2/4 rules read them). */
export const RECORDED_MARKS = [
  'needs-metadata',
  'metadata-processed',
  'metadata-unmatched',
  'missing-metadata',
] as const;

/**
 * The Google Books run's subject categories (BISAC-style English categories found only on books
 * the run touched; measured 2026-11-21 on the live snapshot, 274 tags on 8,189 books).
 */
export const GOOGLE_CATEGORIES: readonly string[] = [
  'Young Adult Fiction',
  'Light Novel (Ranobe)',
  'General',
  'Comics & Graphic Novels',
  'fiction',
  'Light Novel',
  'Romance',
  'Literary Collections',
  'Japanese',
  'Asian',
  'Manga',
  'Fantasy',
  'Reference',
  'Language Arts & Disciplines',
  'For boys',
  'Gay',
  'Erotica',
  'For men',
  'Encyclopedias',
  'Juvenile Fiction',
  'Mystery & Detective',
  'Library & Information Science',
  'For women',
  'Action & Adventure',
  'Science Fiction',
  'LGBT',
  'Journalism',
  'LGBTQ+',
  'Bibliographies & Indexes',
  'East Asian Style',
  'Drama',
  'Horror',
  'Comedy',
  'Business & Economics',
  'Social Science',
  'Essays',
  'Yaoi',
  'Philosophy',
  'Crafts & Hobbies',
  'Yearbooks & Annuals',
  'Self-Help',
  'Humorous',
  'Classics',
  'History',
  'For girls',
  'Suspense',
  'Occult & Supernatural',
  'Academic & Learning',
  'Biography & Autobiography',
  'Thrillers',
  'Language Study',
  'Cooking',
  "Yaoi (Boys' Love)",
  'Religion',
  'Literary',
  'Computers',
  'Isekai',
  'Education',
  'Cataloging & Classification',
  'Science',
  'Personal & Practical Guides',
  'Archives & Special Libraries',
  'Historical',
  'Health & Fitness',
  'Collections & Anthologies',
  'Buddhism',
  'Administration & Management',
  'Travel',
  'Political Science',
  'Media Tie-In',
  'Information Technology',
  'Foreign Language Study',
  'Family & Relationships',
  'Erotica & Hentai',
  'Asia',
  'Technology & Engineering',
  'Magazines',
  'Literary Criticism',
  'Juvenile Nonfiction',
  'Fashion & Accessories',
  'Everyday life',
  'Design',
  'Chinese',
  'Tie in',
  'Sociology',
  'Personal Growth',
  'Methods',
  'Medical',
  'Japan',
  'House & Home',
  'Ethics & Moral Philosophy',
  'Art',
  'Anthropology',
  'Sports & Recreation',
  'Sports',
  'School & Education',
  'Psychology',
  'Personal Finance',
  'Mysteries & Detective Stories',
  'Music',
  'Management',
  'Food',
  'European',
  'Epic',
  'Diet & Nutrition',
  'Dictionaries',
  'Crime & Mystery',
  'Contemporary',
  'Chemistry',
  'Body; Mind & Spirit',
  'World War II',
  'Study Aids',
  'Study & Teaching',
  'Science & Nature',
  'Regional & Ethnic',
  'Quick & Easy',
  'Public Speaking & Speech Writing',
  'Places',
  'Physics',
  'Miscellaneous',
  'Military',
  'Magical Realism',
  'Love & Romance',
  'Linguistics',
  'International Relations',
  'Humor',
  'Historical Fiction',
  'Health & Healing',
  'Hard Science Fiction',
  'Happiness',
  'Form',
  'Europe',
  'Environmental Science',
  'Cultural & Social',
  'Careers',
  "Yuri (Girls' Love)",
  'Young Adult',
  'World',
  'Wizards & Witches',
  'Witches & Wizards',
  'Witchcraft',
  'Weight Loss',
  'Water Supply',
  'Wars & Conflicts',
  'Vitamins & Supplements',
  'Violence in Society',
  'Video Game Art',
  'Video & Electronic',
  'United States',
  'Training',
  'Trade & Tariffs',
  'Theory',
  'Tests',
  'Telecommunications',
  'Teenagers',
  'Techniques',
  'Success',
  'Subjects & Themes',
  'Stories in Verse',
  'Spreadsheets',
  'Spanish & Portuguese',
  'Software Development & Engineering',
  'Social Themes',
  'Social Psychology',
  'Short Stories (single author)',
  'Security (National & International)',
  'Sea Stories',
  'Science Fiction & Fantasy',
  'School Media',
  'Religious',
  'Religion; Politics & State',
  'Real Estate',
  'Public Policy',
  'Programming',
  'Poverty & Homelessness',
  'Popular Culture',
  'Poetry',
  'Photography',
  'Personal Success',
  'Personal Memoirs',
  'Performing Arts',
  'Outdoor Skills',
  'Occupational & Industrial Medicine',
  'Occultism',
  'Nutrition',
  'Nonfiction',
  'Non-Alcoholic',
  'New Testament',
  'Nature',
  'Native American & Aboriginal',
  'Motivational & Inspirational',
  'Money Management',
  'Medieval',
  'Manufacturing',
  'Magick Studies',
  'Magic',
  'Literary Criticism & Collections',
  'Life Stages',
  'Lgbtq',
  'Legal History',
  'Law',
  'Latin',
  'Languages',
  'Judaism',
  'Investments & Securities',
  'Instruction & Study',
  'Industrial & Technical',
  'Hydrology',
  'Humour',
  'Healthy Living',
  'Health Care Issues',
  'Government & Business',
  'Gothic',
  'Ghost',
  'German',
  'General Epistles',
  'Games & Activities',
  'Friendship',
  'Film',
  'Fashion',
  'Fantasy & Magic',
  'Family',
  'Fairy Tales; Folk Tales; Legends & Mythology',
  'Expert Systems',
  'Environmental Conservation & Protection',
  'Environmental',
  'English; Irish; Scottish; Welsh',
  'English as a Second Language',
  'Engineering (General)',
  'Economic Policy',
  'Economic History',
  'Earth Sciences',
  'Divination',
  'Discrimination',
  'Diplomacy',
  'Diets',
  'Diaries & Journals',
  'Desktop Applications',
  'Databases',
  'Data Science',
  'Data Modeling & Design',
  'Cyberpunk',
  'Curiosities & Wonders',
  'Cultural',
  'Crime',
  'Courses & Dishes',
  'Cooking & Gourmet',
  'Confucianism',
  'Comic Strips & Cartoons',
  'Civil',
  'Christian Theology',
  'China',
  "Children's Books & Fairy Tales",
  'Certification Guides',
  'Cartooning',
  'Cakes',
  'Business Writing',
  'Business Communication',
  'Books & Reading',
  'Book Notes',
  'Body Art & Tattooing',
  'Boarding School & Prep School',
  'Biblical Studies',
  'Biblical Commentary',
  'Beverages',
  'Banks & Banking',
  'Astronomy',
  'Artificial Intelligence',
  'Animals',
  'Ancient & Classical',
  'Ancient',
  'Africa',
  'Adventure',
  '20th Century',
];

const REMOVED = new Set([...WORKFLOW_TAGS, ...GOOGLE_CATEGORIES].map((t) => t.toLowerCase()));

/** Whether stage 5 removes this tag (case-insensitive, as Calibre compares tags). */
export function isRemovedTag(tag: string): boolean {
  return REMOVED.has(tag.trim().toLowerCase());
}
