/**
 * "What readers say": starts the feature beside the book reviews when the shared AI layer is on
 * (its queue in reviews.db, the feature "reviews"). READERS_SAY=0 turns it off.
 */
import type { AiCore } from '../ai/core';
import { AiRunner } from '../ai/runner';
import { ReadersSay } from './readers-say';
import { READERS_SAY_TASKS } from './readers-say-specs';
import type { BookReviews } from './service';

export function startReadersSay(reviews: BookReviews, core: AiCore): ReadersSay | null {
  if (process.env.READERS_SAY === '0') return null;
  try {
    const tasks = new Set(Object.values(READERS_SAY_TASKS));
    const runner = new AiRunner({
      db: reviews.db,
      core,
      source: 'reviews',
      featureOf: () => 'reviews',
      modelFor: (task) => (tasks.has(task) ? reviews.settings().readersSayModel : ''),
      log: (m) => console.log(`Review summaries: ${m}`),
    });
    const rs = new ReadersSay({
      db: reviews.db,
      main: reviews.mainDb,
      core,
      runner,
      settings: () => reviews.settings(),
      idsOf: (bookId) => reviews.bookIds(bookId),
      reading: (site, id) => reviews.isReading(site, id),
      log: (m) => console.log(m),
    });
    reviews.readersSay = rs;
    reviews.knownModel = (m) => core.settings().models.includes(m);
    reviews.knownModels = () => [...core.settings().models];
    rs.start();
    console.log('Review summaries ("What readers say"): on');
    return rs;
  } catch (err) {
    console.error('Error: review summaries are off:', err);
    return null;
  }
}
