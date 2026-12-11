// Outbound HTTP for marketplace APIs: 20 s timeout, no redirects, up to 3
// retries with backoff on throttling / 5xx / network errors. Tokens and
// secrets in URLs are never logged — errors carry only the API path.
import { MarketplaceError } from './types.js';

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

export async function fetchJson(url: string, init: RequestInit & { label: string; isThrottle?: (j: unknown) => boolean }, retries = 3): Promise<unknown> {
  let lastErr: MarketplaceError | null = null;
  for (let attempt = 0; attempt <= retries; attempt++) {
    if (attempt) await sleep(Math.min(8000, 500 * 2 ** attempt));
    let res: Response;
    try {
      res = await fetch(url, { ...init, redirect: 'error', signal: AbortSignal.timeout(20_000) });
    } catch (err) {
      lastErr = new MarketplaceError(`${init.label}: ${String(err instanceof Error ? err.message : err).slice(0, 120)}`, 'network');
      continue;
    }
    const text = await res.text();
    let j: unknown = null;
    try { j = text ? JSON.parse(text) : null; } catch { /* non-JSON body */ }
    if (res.status === 429 || (j !== null && init.isThrottle?.(j))) { lastErr = new MarketplaceError(`${init.label}: rate limited`, 'throttle'); continue; }
    if (res.status >= 500) { lastErr = new MarketplaceError(`${init.label}: HTTP ${res.status}`, 'api'); continue; }
    if (res.status === 401 || res.status === 403) throw new MarketplaceError(`${init.label}: HTTP ${res.status} ${text.slice(0, 160)}`, 'auth');
    if (!res.ok) throw new MarketplaceError(`${init.label}: HTTP ${res.status} ${text.slice(0, 160)}`, 'api');
    if (j === null) throw new MarketplaceError(`${init.label}: response is not JSON`, 'api');
    return j;
  }
  throw lastErr ?? new MarketplaceError(`${init.label}: failed`, 'network');
}

/** Run fn over items with at most `n` in flight. */
export async function mapLimit<T, R>(items: T[], n: number, fn: (x: T) => Promise<R>): Promise<R[]> {
  const out: R[] = new Array(items.length);
  let i = 0;
  await Promise.all(Array.from({ length: Math.min(n, items.length) }, async () => {
    while (i < items.length) { const k = i++; out[k] = await fn(items[k]!); }
  }));
  return out;
}

export function htmlToText(s: unknown, max = 2000): string | null {
  if (typeof s !== 'string' || !s.trim()) return null;
  const t = s.replace(/<br\s*\/?>|<\/p>|<\/li>/gi, '\n').replace(/<[^>]+>/g, ' ').replace(/&nbsp;/g, ' ').replace(/&amp;/g, '&')
    .replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&#39;/g, "'").replace(/[ \t]+/g, ' ').replace(/\n\s*\n+/g, '\n').trim();
  return t ? t.slice(0, max) : null;
}

export const num = (v: unknown): number | null => {
  if (v === null || v === undefined || v === '') return null;
  const n = Number(v);
  return Number.isFinite(n) ? n : null;
};
