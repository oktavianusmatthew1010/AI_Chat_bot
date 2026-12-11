// Time limit + one retry for every OpenAI HTTP call. The calls used to have
// NO timeout: when OpenAI occasionally answered slowly, a single stage sat
// for ~48-50 s and the customer watched the typing dots for close to a
// minute (2026-09-30, BayPH #30711: "how can i make my deposit faster?" took
// 55 s, 49 s of it one stalled call). A stalled request is now abandoned
// after `timeoutMs` and retried once; a retry normally answers in 1-2 s.
// Retried: timeout, network error, 429, 5xx. Not retried: other 4xx (a bad
// request fails the same way twice).
import { logger } from '../lib/logger.js';

export async function fetchWithRetry(
  url: string,
  init: RequestInit,
  opts: { timeoutMs: number; retries?: number; label: string },
): Promise<Response> {
  const retries = opts.retries ?? 1;
  let lastErr: unknown;
  for (let attempt = 0; attempt <= retries; attempt++) {
    const started = Date.now();
    try {
      const res = await fetch(url, { ...init, signal: AbortSignal.timeout(opts.timeoutMs) });
      if ((res.status === 429 || res.status >= 500) && attempt < retries) {
        logger.warn({ label: opts.label, status: res.status, ms: Date.now() - started, attempt }, 'openai call failed; retrying');
        await res.body?.cancel().catch(() => {});
        await new Promise((r) => setTimeout(r, 400));
        continue;
      }
      return res;
    } catch (err) {
      lastErr = err;
      const timedOut = (err as { name?: string })?.name === 'TimeoutError' || (err as { name?: string })?.name === 'AbortError';
      logger.warn({ label: opts.label, timedOut, ms: Date.now() - started, attempt, err: String(err).slice(0, 160) }, 'openai call timed out or errored');
      if (attempt >= retries) break;
    }
  }
  throw lastErr instanceof Error ? lastErr : new Error(`${opts.label} failed`);
}
