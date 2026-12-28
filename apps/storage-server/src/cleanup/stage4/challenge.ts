/**
 * What a site's answer means for the queue (WP20d). A challenge or a "too busy" page is never
 * answered or worked around: the site's queue backs off and asks again later.
 *
 * Seen in the reference run (source-probe/out3/raw, checked 2026-11-17):
 * - Amazon's not-found page: HTTP 404, 2.6 KB, "ページが見つかりません". It carries
 *   api-services-support@amazon.com in a comment, which made ref4 count 33 of them as challenges.
 * - Amazon's bot check: HTTP 200, 2-5 KB, Akamai's interstitial (bm-verify, /_sec/verify,
 *   triggerInterstitialChallenge). The classic captcha page (/errors/validateCaptcha) is matched
 *   too.
 * - Amazon's HTTP 503 (a 320-byte page) or 429: seen live 2026-11-17 for 64 of 381 Amazon
 *   requests at the 8 s pace while one-off requests got the page. Treated like the bot check
 *   (decided by the user): the same doubling back-off and the automatic slow-down.
 * Bookmeter's search page always carries a congestion notice in its template, so it says
 * nothing; Bookmeter's busy answers are its HTTP statuses (403/429/503).
 */
export type ResponseClass = 'ok' | 'gone' | 'challenge' | 'busy' | 'error';

/**
 * English books part D (part B's report 4.3): amazon.com's "continue shopping" check posts to
 * /errors_page/validateCaptcha, which amazon.co.jp's pattern above misses (an amazon.com fetcher
 * would have stored that page as an answer). Matched for Amazon US's queues only, so amazon.co.jp
 * is classified exactly as before.
 */
const AMAZON_US_CHALLENGE = /\/errors_page\/validateCaptcha/;
const isAmazonUs = (site: string) => site.startsWith('amazon-us');
/**
 * Goodreads (part B's 3-hour run): refusals are AWS WAF's JavaScript challenge (HTTP 202, never
 * answered) and 503s, in stretches of minutes. Each is a refusal: waited out with the challenge
 * back-off (60 s doubling), never counted toward giving up a request.
 */
const isGoodreads = (site: string) => site === 'goodreads';

/**
 * BookLive (2026-12-28): a search that finds nothing is a 404 page that says so. Any other 404, a
 * page too small to be the site's, or its "too busy" page is no answer: asked again later, so a
 * refusal never reads as "BookLive doesn't have it". A 403 is a refusal of us: the whole site waits,
 * and is paused after a few in a row, instead of every waiting book being refused in turn.
 */
const BOOKLIVE_MIN_CHARS = 20_000;
function classifyBooklive(status: number, body: Buffer | null): ResponseClass {
  const html = body?.toString('utf8') ?? '';
  if (status === 403) return 'challenge';
  const none = status === 404 && html.includes('見つかりませんでした');
  if (status !== 200 && !none) return status >= 500 && status !== 503 ? 'error' : 'busy';
  const text = html.replace(/<script[\s\S]*?<\/script>/g, '');
  if (html.length < BOOKLIVE_MIN_CHARS || /captcha|アクセスが集中/i.test(text)) return 'busy';
  return none ? 'gone' : 'ok';
}

const AMAZON_CHALLENGE =
  /bm-verify=|\/_sec\/verify|triggerInterstitialChallenge|\/errors\/validateCaptcha|opfcaptcha|name="amzn-captcha/;
/** Largest Amazon answer that can be a challenge page (real product pages are > 300 KB). */
const CHALLENGE_MAX_BYTES = 20_000;

export function classifyResponse(
  site: string,
  status: number | null,
  body: Buffer | null,
): ResponseClass {
  if (status === null) return 'error';
  if (site === 'booklive') return classifyBooklive(status, body);
  if (status === 404 || status === 410) return 'gone';
  if (isGoodreads(site) && (status === 202 || status === 403 || status === 429 || status === 503))
    return 'challenge';
  if (status === 429 || status === 503) return site.startsWith('amazon') ? 'challenge' : 'busy';
  if (status === 403)
    return site.startsWith('amazon') && looksLikeAmazonCheck(body, isAmazonUs(site))
      ? 'challenge'
      : 'busy';
  if (status < 200 || status >= 300) return 'error';
  if (site.startsWith('amazon') && looksLikeAmazonCheck(body, isAmazonUs(site))) return 'challenge';
  return 'ok';
}

function looksLikeAmazonCheck(body: Buffer | null, us = false): boolean {
  if (!body || body.length > CHALLENGE_MAX_BYTES) return false;
  const text = body.toString('latin1');
  return AMAZON_CHALLENGE.test(text) || (us && AMAZON_US_CHALLENGE.test(text));
}
