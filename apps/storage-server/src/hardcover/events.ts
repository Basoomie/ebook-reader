/**
 * The Hardcover shelf sync's notifications (2026-12-08, design goodreads-hardcover.md part C):
 * a refused token (once, until a new one is pasted), and a book on Want to Read that arrived in
 * the library (once per book). Registered with the notifications before their defaults are made.
 */
import { registerEvent } from '../notifications/events';

export const HARDCOVER_TOKEN_EVENT = 'hardcover_token';
export const HARDCOVER_ARRIVED_EVENT = 'hardcover_wanted_arrived';

registerEvent({
  id: HARDCOVER_TOKEN_EVENT,
  section: 'data',
  label: 'Hardcover refused the token (a new one is needed)',
  kind: 'now',
});

registerEvent({
  id: HARDCOVER_ARRIVED_EVENT,
  section: 'data',
  label: 'A book on your Hardcover Want to Read arrived in the library',
  kind: 'now',
});
