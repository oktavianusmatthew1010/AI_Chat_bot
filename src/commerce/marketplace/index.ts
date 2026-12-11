import { shopee } from './shopee.js';
import { tiktok } from './tiktok.js';
import type { MarketplaceAdapter, Platform } from './types.js';

const ADAPTERS: Record<Platform, MarketplaceAdapter> = { shopee, tiktok };
export const adapterFor = (p: Platform): MarketplaceAdapter => ADAPTERS[p];
export const isPlatform = (x: unknown): x is Platform => x === 'shopee' || x === 'tiktok';
