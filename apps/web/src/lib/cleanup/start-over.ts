/**
 * @license BSD-3-Clause
 * Copyright (c) 2026, ッツ Reader Authors
 * All rights reserved.
 */

import type { CleanupApi } from '$lib/cleanup/cleanup-api';
import { confirmDestructive } from '$lib/confirm/confirm';
import { cardStartOverCopy } from '$lib/confirm/confirm-copy';

/** The cards whose "start over" deletes the spot check's marks, by the path of its POST. */
export type StartOverCard =
  | 'formats'
  | 'move'
  | 'lang-move'
  | 'rdb-series'
  | 'series-links'
  | 'shared-ids'
  | 'wrong-volume'
  | 'bookmeter'
  | 'bookmeter-links'
  | 'links'
  | 'series-pairs';

/** What starting a card over deletes (GET /cleanup/start-over/<card>). */
export interface StartOverLoss {
  marks: number;
  right: number;
  wrong: number;
  /** Suggestions not written yet; the new look lists the ones that still hold. */
  open: number;
  /** Of what goes, the ones a person decided. */
  choices: number;
}

/**
 * Asks before a card starts over, with how much would be lost (the user, 2026-12-25). True: go on.
 * Nothing to lose: it doesn't ask. A count that can't be read throws: the card shows the error
 * and nothing is deleted. `button`: the words on the button that was pressed.
 */
export async function confirmStartOver(
  api: Pick<CleanupApi, 'startOverLoss'>,
  card: StartOverCard,
  button: string
): Promise<boolean> {
  const loss = await api.startOverLoss(card);
  if (loss.marks + loss.open + loss.choices === 0) return true;
  return confirmDestructive({
    ...cardStartOverCopy(button, loss),
    testid: 'cleanup-start-over-confirm',
    confirmTestid: 'cleanup-start-over-yes'
  });
}
