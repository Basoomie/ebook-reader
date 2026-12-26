/**
 * @license BSD-3-Clause
 * Copyright (c) 2026, ッツ Reader Authors
 * All rights reserved.
 */

import { formatWhen } from '$lib/notes/notes-format';
import type { CleanupCheck } from './cleanup-api';

/** The safety checks by name, in the page's words (the server's label for one not listed). */
export const CHECK_NAMES: Record<string, string> = {
  sidecar_online: 'The helper that writes to Calibre is running',
  calibre_settings: 'Calibre’s address, user and password are set',
  content_server: 'Calibre can be reached',
  login: 'The login works',
  library_found: 'The library is found in Calibre',
  versions_match: 'The helper and Calibre are the same version',
  illustrator_column: 'The Illustrator column exists in Calibre',
  quarantine_writable: 'The cleanup’s safety folder can be written, with free space',
  trash_restore: 'Undo can bring books back from Calibre’s trash',
  target_library: 'A library to clean is chosen',
  reference_labels: 'The labeled books are found',
  library_indexed: 'The reader’s index of the library is ready',
  move_target: 'The manga library is set up the same way',
  lang_move_target: 'The library that books are moved to by language is set up the same way'
};
/** A check's note or an unlisted label: dates as the page writes them, the server's terms in plain words. */
export function checkNote(text: string): string {
  return text
    .replace(/\d{4}-\d\d-\d\dT\d\d:\d\d(?::\d\d(?:\.\d+)?)?Z/g, (iso) => {
      const at = formatWhen(Date.parse(iso));
      return at || iso;
    })
    .replace(/the stage 2 gate/gi, 'the check on the labeled books')
    .replace(/stage 2 gate/gi, 'the check on the labeled books')
    .replace(/the quarantine folder/gi, 'the cleanup’s safety folder')
    .replace(/quarantine folder/gi, 'the cleanup’s safety folder')
    .replace(/the content server/gi, 'Calibre’s server')
    .replace(/content server/gi, 'Calibre’s server')
    .replace(
      /the apply sidecar|apply sidecar|the sidecar|sidecar/gi,
      'the helper that writes to Calibre'
    );
}
/** A waiting line of the server about the helper that deletes on the disk, in the page's words. */
export function plainWait(text: string): string {
  return text.replace(
    /Waiting for the linking sidecar \(it is offline\)/g,
    'Waiting: the helper that deletes files on the disk is not running'
  );
}

/** A check's name as the page says it. */
export const checkName = (c: CleanupCheck) => CHECK_NAMES[c.name] ?? checkNote(c.label);

/** A line of the server that names checks by its own labels, in the page's names. */
export function plainChecks(text: string, checks: CleanupCheck[]): string {
  let out = text;
  for (const c of checks) out = out.split(c.label).join(checkName(c));
  return out;
}
