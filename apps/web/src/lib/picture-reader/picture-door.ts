/**
 * @license BSD-3-Clause
 * Copyright (c) 2026, ッツ Reader Authors
 * All rights reserved.
 */

/**
 * Which reader `/b?id=` shows (docs/design/picture-reader.md 3.1, "two readers, one door").
 *
 * The door must not make a text book wait: today's reader has to start in the same instant
 * as before. So the ids of the picture books on this device are also kept in localStorage,
 * which is read without waiting, and the door looks there. The list is only a copy of what
 * the picture store holds (`PictureStore.localIds`): when it is missing (a first visit, or
 * storage the browser cleared) it is made again from the store, once.
 */
export const PICTURE_DOOR_KEY = 'pictureBookLocalIds';

type DoorStorage = Pick<Storage, 'getItem' | 'setItem'> & Partial<Pick<Storage, 'removeItem'>>;

/** The ids kept, or null when the list was never written here. */
export function readDoor(storage: DoorStorage | undefined): Set<number> | null {
  try {
    const raw = storage?.getItem(PICTURE_DOOR_KEY);
    if (raw === null || raw === undefined) return null;
    const ids = JSON.parse(raw) as unknown;
    if (!Array.isArray(ids)) return null;
    return new Set(ids.filter((id): id is number => typeof id === 'number' && Number.isFinite(id)));
  } catch {
    return null;
  }
}

export function writeDoor(storage: DoorStorage | undefined, ids: Iterable<number>): void {
  try {
    storage?.setItem(PICTURE_DOOR_KEY, JSON.stringify([...new Set(ids)].sort((a, b) => a - b)));
  } catch {
    // Storage that can't be written: an older list must not stay (it would send a picture
    // book to today's reader), so it goes and the door asks the store each time instead.
    try {
      storage?.removeItem?.(PICTURE_DOOR_KEY);
    } catch {
      // Nothing more can be done here; the reader itself gives a book back that is not its.
    }
  }
}

/** Adds or removes one book. A list never written is left for `doorIds` to make. */
export function noteDoor(storage: DoorStorage | undefined, localId: number, here: boolean): void {
  const ids = readDoor(storage);
  if (!ids) return;
  if (here) ids.add(localId);
  else ids.delete(localId);
  writeDoor(storage, ids);
}

/**
 * The picture books' ids without waiting when the list is here, else from the store (and
 * kept for the next time). `fromStore` rejecting leaves an empty list, not written.
 */
export function doorIds(
  storage: DoorStorage | undefined,
  fromStore: () => Promise<number[]>
): Set<number> | Promise<Set<number>> {
  const kept = readDoor(storage);
  if (kept) return kept;
  return fromStore().then(
    (ids) => {
      writeDoor(storage, ids);
      return new Set(ids);
    },
    () => new Set<number>()
  );
}
