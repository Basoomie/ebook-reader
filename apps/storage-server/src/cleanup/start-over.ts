/**
 * What starting a card over would lose (the user, 2026-12-25: "ask first and say how many would be
 * lost"): "Look again from the start", "Select again" and "Read again" delete the card's
 * spot-check marks and its open proposals. The page asks this when the button is pressed, before
 * it sends the POST: one count of the card's few marks and one of the kept counts, never polled.
 */
import type Database from 'better-sqlite3';
import { FORMATS_STAGE, MOVE_STAGE } from './field-stages';
import { langMoveAnalysisId } from './move/lang-state';
import { moveAnalysisId } from './move/state';
import { seriesPairsAnalysisId } from './series-pairs/pass';

export interface StartOverLoss {
  /** Spot-check marks (Right or Wrong). */
  marks: number;
  right: number;
  wrong: number;
  /** Proposed changes not written yet; the new look lists those that still hold. */
  open: number;
  /** Of the rows that go, the ones a person decided (move it, leave it, convert it). */
  choices: number;
}

interface Card {
  /** The spot check's table; null for a card without one. */
  spot: string | null;
  /** Starting over clears the marks of every library (the two moves have one card for all). */
  everyLibrary?: boolean;
  /** Which proposals `again()` deletes, beside the library, `batch_id IS NULL` and the stage. */
  stage: number;
  field?: string;
  states: readonly string[];
  /** The card's analysis ids: every one with this start, or the current run's own; else any. */
  prefix?: string;
  run?: (run: number) => string;
}

const ids = (table: string, prefix: string): Card => ({
  spot: table,
  stage: 4,
  field: 'identifiers',
  states: ['proposed'],
  prefix,
});

/** By the card's path (POST /cleanup/<path>/again). Each says what that `again()` deletes. */
export const START_OVER_CARDS: Readonly<Record<string, Card>> = {
  formats: {
    spot: 'calibre_formats_spot',
    stage: FORMATS_STAGE,
    states: ['proposed', 'skipped', 'kept'],
  },
  move: {
    spot: 'calibre_move_spot',
    everyLibrary: true,
    stage: MOVE_STAGE,
    states: ['proposed', 'skipped'],
    run: moveAnalysisId,
  },
  'lang-move': {
    spot: 'calibre_lang_move_spot',
    everyLibrary: true,
    stage: MOVE_STAGE,
    states: ['proposed', 'skipped'],
    run: langMoveAnalysisId,
  },
  'series-pairs': { spot: null, stage: 4, states: ['proposed'], run: seriesPairsAnalysisId },
  'rdb-series': { ...ids('rdb_series_spot', 'rdb-series:'), field: 'series' },
  'series-links': ids('series_links_spot', 'series-links:'),
  'shared-ids': ids('shared_ids_spot', 'shared-ids:'),
  'wrong-volume': ids('wrong_volume_spot', 'wrong-volume:'),
  bookmeter: ids('bookmeter_more_spot', 'bookmeter-more:'),
  'bookmeter-links': ids('bookmeter_listing_spot', 'bookmeter-listing:'),
  links: ids('link_discovery_spot', 'link-discovery:'),
};

/**
 * `library`: the card's library; null for the language move, whose proposals span the libraries.
 * `run`: the card's current run (used only where `again()` deletes that run's proposals).
 */
export function startOverLoss(
  db: Database.Database,
  card: Card,
  library: string | null,
  run: number,
): StartOverLoss {
  const spot = card.spot
    ? (db
        .prepare(
          `SELECT COALESCE(SUM(verdict = 'right'), 0) AS r, COALESCE(SUM(verdict = 'wrong'), 0) AS w
           FROM ${card.spot} ${card.everyLibrary ? '' : 'WHERE library_id = ?'}`,
        )
        .get(...(card.everyLibrary ? [] : [library])) as { r: number; w: number })
    : { r: 0, w: 0 };
  const where = ['stage = ?', `state IN (${card.states.map(() => '?').join(', ')})`];
  const args: unknown[] = [card.stage, ...card.states];
  const and = (sql: string, ...values: unknown[]) => {
    where.push(sql);
    args.push(...values);
  };
  if (library !== null) and('library_id = ?', library);
  if (card.field) and('field = ?', card.field);
  if (card.run) and('analysis_id = ?', card.run(run));
  if (card.prefix) and('substr(analysis_id, 1, ?) = ?', card.prefix.length, card.prefix);
  const gone = db
    .prepare(
      `SELECT COALESCE(SUM(state = 'proposed'), 0) AS open,
              COALESCE(SUM(decided_by IN ('you', 'user')), 0) AS choices
       FROM proposed_changes WHERE ${where.join(' AND ')} AND batch_id IS NULL`,
    )
    .get(...args) as { open: number; choices: number };
  return { marks: spot.r + spot.w, right: spot.r, wrong: spot.w, ...gone };
}
