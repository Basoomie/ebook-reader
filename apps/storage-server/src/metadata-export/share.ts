/**
 * "Copy to share" (the user, 2026-12-25: "a sharable copy, that way I dont have to delete the
 * columns each time"): what a table made for someone else may hold. Everything is a list of
 * what goes in, never of what stays out: a tag, an ID or a custom column nobody thought of
 * (a collection's name, "my_rip", "10_ToRead") is left out by itself.
 *
 * Left out besides: the rating, the formats, both dates, the library, Calibre's id and uuid,
 * and when the server read it (`headerOf`).
 */
import { canonicalTag } from '../cleanup/stage5/tag-names';
import { BY_ID, GOOGLE_CATEGORIES } from '../cleanup/stage5/vocab';

const TAGS = new Set(
  [...[...BY_ID.values()].flatMap((t) => [t.ja, t.en]), ...GOOGLE_CATEGORIES].map((t) =>
    t.toLowerCase(),
  ),
);

/** A genre or subject of the cleanup's list, or one of Google Books' categories. */
export const sharedTag = (tag: string): boolean =>
  // A tag the user renamed is still the app's own tag.
  TAGS.has(canonicalTag(tag.trim()).toLowerCase());

/** Custom columns about the book itself, by lookup name. */
const CUSTOM = new Set(['illustrator', 'illustrators']);
export const sharedColumn = (label: string): boolean => CUSTOM.has(label);

const ANY = /^[\w./:%-]+$/;
/** Without `asin` and `mobi-asin`: Calibre reads those from inside a book's file. */
const PUBLIC_IDS: [type: RegExp, value: RegExp][] = [
  [/^(isbn|ean)$/, /^[\d-]{9,17}[\dx]$/i],
  [/^amazon(_[a-z]{2,3})?$/, /^[A-Z0-9]{10}$/],
  [/^goodreads$/, /^\d+/],
  [
    /^(bookmeter|bookwalker|ebookjapan|unext|honto|ranobedb|google|natively|rakuten|cmoa|kobo|barnesnoble)$/,
    ANY,
  ],
];

/** An ID type that names a book in a public shop or book site. */
export const sharedIdType = (type: string): boolean => PUBLIC_IDS.some(([t]) => t.test(type));

/** Whether this value is really such an ID: some files carry a random code as their "ISBN". */
export const sharedId = (type: string, value: string): boolean =>
  PUBLIC_IDS.some(([t, v]) => t.test(type) && v.test(value.trim()));

/** What a download site adds to a title: " (z-library.sk, 1lib.sk, z-lib.sk)". */
const SITE_NOTE = /\s*[([][^()[\]]*\b(?:z-?lib(?:rary)?|1lib|libgen)\.[a-z]+[^()[\]]*[)\]]/gi;
/** The line of someone who reworked the file: "Jun 2023 - epub format revised … by …". */
const FILE_NOTE = /^.*\b(?:epub|mobi|azw3?|pdf) (?:format|version) (?:revised|verified)\b.*$/gim;

/** A title or description without notes about the file it came in. */
export function sharedText(text: string): string {
  const out = text.replace(SITE_NOTE, '').replace(FILE_NOTE, '');
  return out === text ? text : out.trim();
}
