import { env } from '../../config/env.js';
import { logger } from '../../lib/logger.js';
import { MockBoAdapter } from './mock.js';
import { PhBoAdapter } from './ph.js';
import type { BOAdapter } from './types.js';

const cache = new Map<string, BOAdapter>();

export function boAdapter(market: string): BOAdapter {
  const key = market.toUpperCase();
  const hit = cache.get(key);
  if (hit) return hit;

  const e = env();
  const useMock = e.NODE_ENV === 'test' || e.BO_MOCK || (key === 'PH' && !e.BO_PH_USERNAME);
  let adapter: BOAdapter;
  if (useMock) {
    adapter = new MockBoAdapter(key);
  } else if (key === 'PH') {
    logger.info('BO adapter: live PH (boc9ph)');
    adapter = new PhBoAdapter();
  } else {
    logger.warn({ market: key }, 'no BO adapter for market; using mock');
    adapter = new MockBoAdapter(key);
  }
  cache.set(key, adapter);
  return adapter;
}

export function _resetBoAdapterForTest(): void {
  cache.clear();
}
