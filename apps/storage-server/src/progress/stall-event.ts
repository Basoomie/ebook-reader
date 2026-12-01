/**
 * The stall alert's events (run-stall-alert.md): a long-running job whose progress hasn't moved
 * for the set minutes (Settings › Notifications, "Wait before an alert"), and the digest line when
 * it moves again. On by default (a stall is something to act on, unlike series_arrival).
 */
import { registerEvent } from '../notifications/events';

export const RUN_STALLED_EVENT = 'run_stalled';
export const RUN_STALLED_CLEARED_EVENT = 'run_stalled_cleared';

registerEvent({
  id: RUN_STALLED_EVENT,
  section: 'data',
  label: 'A long-running job (cleanup, new arrivals, audiobooks) stopped making progress',
  kind: 'now',
});

registerEvent({
  id: RUN_STALLED_CLEARED_EVENT,
  section: 'data',
  label: 'A job that had stopped making progress moved again',
  kind: 'digest',
});
