import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { z } from 'zod';
import type { Tier } from '../kyc/tier.js';
import { marketConfigPath } from './market-file.js';

const __dirname = dirname(fileURLToPath(import.meta.url));
const Schema = z.object({ tones: z.record(z.string()) });
const cache = new Map<string, Record<string, string>>();

export function deescalationTone(market: string, tier: Tier): string {
  const key = market.toLowerCase();
  let tones = cache.get(key);
  if (!tones) {
    const path = marketConfigPath('deescalation', key);
    tones = Schema.parse(JSON.parse(readFileSync(path, 'utf8'))).tones;
    cache.set(key, tones);
  }
  return tones[tier] ?? tones['default'] ?? '';
}
