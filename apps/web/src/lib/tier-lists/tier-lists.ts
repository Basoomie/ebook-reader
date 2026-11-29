/**
 * @license BSD-3-Clause
 * Copyright (c) 2026, ッツ Reader Authors
 * All rights reserved.
 */

/**
 * Tier lists (2026-11-28, docs/design/tier-lists.md): pure rules, no storage.
 *
 * One synced record per list (kind "tier-list", id a UUID, last writer wins). A list has
 * 1-8 named ranks of books in order and a shelf of books added but not ranked yet. Items
 * are book ids; in a list of series (`unit` "series") each item is the volume that stands
 * for its series. Every change returns a new list (Svelte compiles `immutable`).
 */

export const TIER_LIST_KIND = 'tier-list';
export const MAX_RANKS = 8;
export const MAX_ITEMS = 500;
export const MAX_LIST_NAME = 80;
export const MAX_RANK_NAME = 12;
export const DEFAULT_LIST_NAME = 'My tier list';

export type TierUnit = 'book' | 'series';

export interface TierRank {
  name: string;
  items: string[];
}

export interface TierList {
  id: string;
  name: string;
  subtitle: string;
  unit: TierUnit;
  ranks: TierRank[];
  shelf: string[];
  updatedAt: number;
}

export type PresetId = 'sabc' | 'banzuke' | 'hyouka' | 'blank';

export const PRESETS: readonly { id: PresetId; label: string; names: readonly string[] }[] = [
  { id: 'sabc', label: 'S A B C D', names: ['S', 'A', 'B', 'C', 'D'] },
  { id: 'banzuke', label: '横綱 … 前頭', names: ['横綱', '大関', '関脇', '小結', '前頭'] },
  { id: 'hyouka', label: '神 … 微妙', names: ['神', '名作', '良作', '普通', '微妙'] },
  { id: 'blank', label: '1 2 3', names: ['1', '2', '3'] }
];

/** Where an item is: a rank's index, or the shelf. */
export type Place = number | 'shelf';

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

/** Characters, not UTF-16 units (a rank name may be 12 kanji). */
function chars(text: string): number {
  return [...text].length;
}

function cut(text: string, max: number): string {
  return [...text].slice(0, max).join('');
}

/** A typed name made safe: trimmed, cut to `max`, the fallback when empty. */
export function cleanName(text: string, max: number, fallback: string): string {
  const t = cut(text.replace(/\s+/g, ' ').trim(), max).trim();
  return t || fallback;
}

export function newList(
  id: string,
  options: { preset?: PresetId; unit?: TierUnit; name?: string; items?: readonly string[] },
  now: number
): TierList {
  const preset = PRESETS.find((p) => p.id === (options.preset ?? 'sabc')) ?? PRESETS[0];
  const list: TierList = {
    id,
    name: cleanName(options.name ?? '', MAX_LIST_NAME, DEFAULT_LIST_NAME),
    subtitle: '',
    unit: options.unit ?? 'book',
    ranks: preset.names.map((name) => ({ name, items: [] })),
    shelf: [],
    updatedAt: now
  };
  return options.items ? addItems(list, options.items).list : list;
}

/** The preset whose names every rank still has (in order), else null. */
export function presetOf(list: TierList): PresetId | null {
  const names = list.ranks.map((r) => r.name).join('\n');
  return PRESETS.find((p) => p.names.join('\n') === names)?.id ?? null;
}

/**
 * Switches to another preset's ranks; only while the ranks are still a preset's (none was
 * renamed, added or removed). Books stay in the rank with the same position, books in
 * ranks the new preset lacks go back to the shelf.
 */
export function applyPreset(list: TierList, preset: PresetId): TierList {
  if (presetOf(list) === null) return list;
  const names = PRESETS.find((p) => p.id === preset)?.names ?? PRESETS[0].names;
  const ranks = names.map((name, i) => ({ name, items: list.ranks[i]?.items ?? [] }));
  const dropped = list.ranks.slice(names.length).flatMap((r) => r.items);
  return { ...list, ranks, shelf: [...dropped, ...list.shelf] };
}

export function allItems(list: TierList): string[] {
  return [...list.ranks.flatMap((r) => r.items), ...list.shelf];
}

export function itemCount(list: TierList): number {
  return list.ranks.reduce((n, r) => n + r.items.length, list.shelf.length);
}

export function rankedCount(list: TierList): number {
  return list.ranks.reduce((n, r) => n + r.items.length, 0);
}

export function placeOf(list: TierList, item: string): { place: Place; index: number } | null {
  for (let i = 0; i < list.ranks.length; i++) {
    const index = list.ranks[i].items.indexOf(item);
    if (index >= 0) return { place: i, index };
  }
  const index = list.shelf.indexOf(item);
  return index >= 0 ? { place: 'shelf', index } : null;
}

function itemsAt(list: TierList, place: Place): string[] {
  return place === 'shelf' ? list.shelf : (list.ranks[place]?.items ?? []);
}

function withItems(list: TierList, place: Place, items: string[]): TierList {
  if (place === 'shelf') return { ...list, shelf: items };
  return {
    ...list,
    ranks: list.ranks.map((r, i) => (i === place ? { ...r, items } : r))
  };
}

/**
 * Adds books to the end of the shelf. Books already in the list are skipped, and nothing
 * past MAX_ITEMS is added (`overCap` counts those).
 */
export function addItems(
  list: TierList,
  items: readonly string[]
): { list: TierList; added: number; overCap: number } {
  const present = new Set(allItems(list));
  const room = MAX_ITEMS - present.size;
  const fresh: string[] = [];
  let overCap = 0;
  for (const item of items) {
    if (present.has(item) || !UUID_RE.test(item)) continue;
    present.add(item);
    if (fresh.length < room) fresh.push(item);
    else overCap++;
  }
  if (!fresh.length) return { list, added: 0, overCap };
  return { list: { ...list, shelf: [...list.shelf, ...fresh] }, added: fresh.length, overCap };
}

export function removeItems(list: TierList, items: readonly string[]): TierList {
  const gone = new Set(items);
  if (!allItems(list).some((i) => gone.has(i))) return list;
  return {
    ...list,
    ranks: list.ranks.map((r) => ({ ...r, items: r.items.filter((i) => !gone.has(i)) })),
    shelf: list.shelf.filter((i) => !gone.has(i))
  };
}

/** Moves an item to `place` at `index` (the end when missing or past it). */
export function moveItem(list: TierList, item: string, place: Place, index?: number): TierList {
  const from = placeOf(list, item);
  if (!from) return list;
  if (place !== 'shelf' && (place < 0 || place >= list.ranks.length)) return list;
  const without = withItems(
    list,
    from.place,
    itemsAt(list, from.place).filter((i) => i !== item)
  );
  const target = [...itemsAt(without, place)];
  const at = index === undefined ? target.length : Math.max(0, Math.min(target.length, index));
  target.splice(at, 0, item);
  return withItems(without, place, target);
}

/** ←/→: one step within its rank or the shelf. */
export function moveWithin(list: TierList, item: string, delta: -1 | 1): TierList {
  const from = placeOf(list, item);
  if (!from) return list;
  const to = from.index + delta;
  if (to < 0 || to >= itemsAt(list, from.place).length) return list;
  return moveItem(list, item, from.place, to);
}

/** ↑/↓: to the rank above or below (at the end); from the shelf ↑ goes to the last rank. */
export function moveAcross(list: TierList, item: string, delta: -1 | 1): TierList {
  const from = placeOf(list, item);
  if (!from) return list;
  if (from.place === 'shelf') {
    return delta === -1 ? moveItem(list, item, list.ranks.length - 1) : list;
  }
  const to = from.place + delta;
  if (to < 0) return list;
  return moveItem(list, item, to >= list.ranks.length ? 'shelf' : to);
}

export function renameList(list: TierList, name: string): TierList {
  return { ...list, name: cleanName(name, MAX_LIST_NAME, list.name || DEFAULT_LIST_NAME) };
}

export function setSubtitle(list: TierList, subtitle: string): TierList {
  return { ...list, subtitle: cleanName(subtitle, MAX_LIST_NAME, '') };
}

export function renameRank(list: TierList, index: number, name: string): TierList {
  const rank = list.ranks[index];
  if (!rank) return list;
  const next = cleanName(name, MAX_RANK_NAME, rank.name);
  if (next === rank.name) return list;
  return { ...list, ranks: list.ranks.map((r, i) => (i === index ? { ...r, name: next } : r)) };
}

/** A name for a new rank: the next blank number not used yet. */
function freshRankName(list: TierList): string {
  const used = new Set(list.ranks.map((r) => r.name));
  for (let n = list.ranks.length + 1; ; n++) if (!used.has(String(n))) return String(n);
}

export function addRank(list: TierList, name?: string): TierList {
  if (list.ranks.length >= MAX_RANKS) return list;
  const rankName = cleanName(name ?? '', MAX_RANK_NAME, freshRankName(list));
  return { ...list, ranks: [...list.ranks, { name: rankName, items: [] }] };
}

/** Deletes a rank (never the last one); its books go to the front of the shelf. */
export function deleteRank(list: TierList, index: number): TierList {
  const rank = list.ranks[index];
  if (!rank || list.ranks.length <= 1) return list;
  return {
    ...list,
    ranks: list.ranks.filter((_, i) => i !== index),
    shelf: [...rank.items, ...list.shelf]
  };
}

export function clearRank(list: TierList, index: number): TierList {
  const rank = list.ranks[index];
  if (!rank || !rank.items.length) return list;
  return withItems({ ...list, shelf: [...rank.items, ...list.shelf] }, index, []);
}

export function moveRank(list: TierList, index: number, delta: -1 | 1): TierList {
  const to = index + delta;
  if (!list.ranks[index] || to < 0 || to >= list.ranks.length) return list;
  const ranks = [...list.ranks];
  [ranks[index], ranks[to]] = [ranks[to], ranks[index]];
  return { ...list, ranks };
}

/** Start over: every book back to the shelf, ranked books first in rank order. */
export function startOver(list: TierList): TierList {
  if (!rankedCount(list)) return list;
  return {
    ...list,
    ranks: list.ranks.map((r) => ({ ...r, items: [] })),
    shelf: [...list.ranks.flatMap((r) => r.items), ...list.shelf]
  };
}

/**
 * Place by my rating: each shelf book with a Calibre rating (1-10 half stars) goes into a
 * rank, 5★ the top one and one rank lower per whole star (4½★ counts as 4★), never past
 * the last rank. Unrated books stay on the shelf. Ranked books are left where they are.
 */
export function placeByRating(
  list: TierList,
  ratingOf: (item: string) => number | null | undefined
): { list: TierList; placed: number } {
  let next = list;
  let placed = 0;
  for (const item of list.shelf) {
    const rating = ratingOf(item);
    if (typeof rating !== 'number' || !Number.isFinite(rating) || rating <= 0) continue;
    const stars = Math.floor(Math.min(10, rating) / 2);
    const rank = Math.min(list.ranks.length - 1, 5 - stars);
    next = moveItem(next, item, rank);
    placed++;
  }
  return { list: next, placed };
}

export function duplicateList(list: TierList, id: string, now: number): TierList {
  return {
    ...list,
    id,
    name: cleanName(`${list.name} (copy)`, MAX_LIST_NAME, DEFAULT_LIST_NAME),
    ranks: list.ranks.map((r) => ({ ...r, items: [...r.items] })),
    shelf: [...list.shelf],
    updatedAt: now
  };
}

/** The record's data (what the server stores). */
export function recordData(list: TierList): Record<string, unknown> {
  return {
    name: list.name,
    subtitle: list.subtitle,
    unit: list.unit,
    ranks: list.ranks.map((r) => ({ name: r.name, items: r.items })),
    shelf: list.shelf,
    updatedAt: list.updatedAt
  };
}

function strings(value: unknown): string[] {
  return Array.isArray(value) ? value.filter((v): v is string => typeof v === 'string') : [];
}

/** A stored record as a list, or null when it is deleted or not usable. */
export function listOf(record: {
  id: string;
  deletedAt: number | null;
  data: Record<string, unknown>;
}): TierList | null {
  if (record.deletedAt !== null) return null;
  const d = record.data ?? {};
  if (typeof d.name !== 'string' || !Array.isArray(d.ranks) || !d.ranks.length) return null;
  const seen = new Set<string>();
  const unique = (items: string[]) =>
    items.filter((i) => UUID_RE.test(i) && !seen.has(i) && (seen.add(i), true));
  const ranks = d.ranks.slice(0, MAX_RANKS).map((r, i) => {
    const rank = (r ?? {}) as Record<string, unknown>;
    return {
      name: cleanName(typeof rank.name === 'string' ? rank.name : '', MAX_RANK_NAME, String(i + 1)),
      items: unique(strings(rank.items))
    };
  });
  return {
    id: record.id,
    name: cleanName(d.name, MAX_LIST_NAME, DEFAULT_LIST_NAME),
    subtitle: typeof d.subtitle === 'string' ? cut(d.subtitle, MAX_LIST_NAME) : '',
    unit: d.unit === 'series' ? 'series' : 'book',
    ranks,
    shelf: unique(strings(d.shelf)),
    updatedAt: typeof d.updatedAt === 'number' ? d.updatedAt : 0
  };
}

/** Lists, last edited first. */
export function sortLists(lists: readonly TierList[]): TierList[] {
  return [...lists].sort((a, b) => b.updatedAt - a.updatedAt || a.name.localeCompare(b.name));
}

/** Whether a rank's name is drawn as a stacked column (CJK, at most 2 per line × 2 lines). */
export function stackedRankName(name: string): boolean {
  const n = chars(name);
  return (
    n >= 2 && n <= 4 && /^[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}ー]+$/u.test(name)
  );
}
