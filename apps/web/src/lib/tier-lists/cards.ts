/**
 * @license BSD-3-Clause
 * Copyright (c) 2026, ッツ Reader Authors
 * All rights reserved.
 */

/**
 * Tier lists: the cards. In a book list a card is a book; in a series list it is a series,
 * stood for by one of its volumes (its cover and the series name are shown). A book with
 * no series is its own card in both.
 */

import type { CatalogBook } from '$lib/library/types';
import type { TierUnit } from './tier-lists';

export interface PickCard {
  /** The book id stored in the list. */
  id: string;
  /** One card per key: `b:<book id>`, or `s:<series name>` in a series list. */
  key: string;
  title: string;
  thumb: string;
}

export function cardKey(unit: TierUnit, book: Pick<CatalogBook, 'id' | 'series'>): string {
  return unit === 'series' && book.series?.name ? `s:${book.series.name}` : `b:${book.id}`;
}

/** The name a card shows. */
export function cardTitle(unit: TierUnit, book: Pick<CatalogBook, 'title' | 'series'>): string {
  return unit === 'series' && book.series?.name ? book.series.name : book.title;
}

/**
 * A series list's cards from a list of books: one per series, stood for by its volume with
 * the lowest number among these books, at the place of the series' first book.
 */
export function seriesCards(
  books: readonly Pick<CatalogBook, 'id' | 'series'>[],
  cards: readonly PickCard[]
): PickCard[] {
  const best = new Map<string, { index: number; at: number }>();
  const order: string[] = [];
  books.forEach((b, at) => {
    const key = cardKey('series', b);
    const index = b.series?.index ?? Number.POSITIVE_INFINITY;
    const now = best.get(key);
    if (!now) order.push(key);
    if (!now || index < now.index) best.set(key, { index, at });
  });
  return order.map((key) => cards[best.get(key)!.at]);
}
