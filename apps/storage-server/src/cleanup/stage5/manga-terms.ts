/**
 * A manga's own terms with what its work's catalog lookup states, for the library's stage 5
 * (step.ts) and a new-arrivals run (arrivals/stage5-pass.ts): one place, so a run decides its new
 * manga as the library does.
 */
import { catalogTerms } from './catalogs/rules';
import type { CatalogResult } from './catalogs/lookup';
import { mangaOwn, type OwnTerms } from './decide';
import { adaptationText, type Stage5Item } from './evidence';

export function mangaTerms(
  own: OwnTerms,
  ev: Stage5Item,
  found: CatalogResult | undefined,
  format: string | null,
  /** What the stronger pair agreed on (rules 17); only for a book of the manga library. */
  pair?: ReadonlySet<string>,
  /** The measured tags of "Tags you can pick" the pair agreed on; the manga library's too. */
  list?: ReadonlySet<string>,
): OwnTerms {
  return mangaOwn(
    own,
    catalogTerms({
      categories: ev.amazon_categories,
      description: ev.description,
      wikiGenre: found?.wiki?.genre ?? null,
      mal: found?.mal ?? null,
      ani: found?.ani ?? null,
    }),
    {
      title: ev.title,
      adaptationText: adaptationText(ev),
      categories: ev.amazon_categories,
      format,
      pair,
      list,
    },
  );
}
