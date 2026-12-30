/**
 * A manga's own terms with what its work's catalog lookup states, for the library's stage 5
 * (step.ts) and a new-arrivals run (arrivals/stage5-pass.ts): one place, so a run decides its new
 * manga as the library does.
 */
import { catalogTerms, type CatalogNames } from './catalogs/rules';
import type { CatalogResult } from './catalogs/lookup';
import { mangaOwn, type OwnTerms } from './decide';
import { adaptationText, type Stage5Item } from './evidence';

export function mangaTerms(
  own: OwnTerms,
  ev: Stage5Item,
  found: CatalogResult | undefined,
  format: string | null,
  /** The tags both models gave in the user's own question (your-tags.ts); the manga library's only. */
  list?: ReadonlySet<string>,
  /** The sites' names for the tags, where the list changed them (tag-list.ts `siteMaps`). */
  names?: CatalogNames,
  /** `own` holds the stronger pair's agreement (rules 19); the manga library's only. */
  models = false,
): OwnTerms {
  return mangaOwn(
    own,
    catalogTerms(
      {
        categories: ev.amazon_categories,
        description: ev.description,
        wikiGenre: found?.wiki?.genre ?? null,
        mal: found?.mal ?? null,
        ani: found?.ani ?? null,
      },
      names,
    ),
    {
      title: ev.title,
      adaptationText: adaptationText(ev),
      categories: ev.amazon_categories,
      format,
      list,
      models,
    },
  );
}
