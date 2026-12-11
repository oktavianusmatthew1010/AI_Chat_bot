// Loads + validates config/markets.json and reconciles it with the DB
// (insert missing markets/brands on boot — never mutates existing rows).
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { z } from 'zod';
import { db } from '../db/pool.js';
import { logger } from '../lib/logger.js';

const __dirname = dirname(fileURLToPath(import.meta.url));
const CONFIG_PATH = join(__dirname, '..', '..', 'config', 'markets.json');

const BrandSchema = z.object({
  code: z.string().min(1),
  name: z.string().min(1),
  public_url: z.string().nullable().optional(),
  livechat_group_id: z.number().int().nullable().optional(),
  voice_pack_code: z.string().nullable().optional(),
});

const MarketSchema = z.object({
  code: z.string().min(1),
  name: z.string().min(1),
  default_lang: z.string().min(1),
  livechat_license_id: z.string().nullable().optional(),
  default_group_id: z.number().int().nullable().optional(),
  brands: z.array(BrandSchema).default([]),
  // Deposit/withdrawal methods this market actually supports. Used to tell a
  // customer plainly when they name a method we don't offer ("minimum
  // withdrawal via BCA?") instead of answering about other methods as if it
  // were supported. Omit for a market whose list isn't confirmed yet — the
  // pipeline then adds no note at all.
  payment_methods: z.array(z.object({ name: z.string().min(1), aliases: z.array(z.string()).optional() })).optional(),
  // What a valid customer mobile number looks like in this market, used to
  // check a number READ OFF A SCREENSHOT before looking it up (a misread or
  // mistyped number is told back to the customer instead of silently failing
  // the BO lookup). `pattern` runs on digits only. `hint` is shown to the
  // customer. Omit for a market whose format isn't confirmed — the pipeline
  // then skips the format check and goes straight to the lookup.
  mobile_format: z.object({ pattern: z.string().min(1), hint: z.string().min(1) }).optional(),
  // Other operators' brand names (competitor sites) the bot must not answer
  // about — see stages/other-brand.ts. The operator's OWN other brands come
  // from the brands/companies tables and need no entry here.
  other_brands: z.array(z.string().min(1)).optional(),
});

const FileSchema = z.object({ markets: z.array(MarketSchema) });

export type MarketCfg = z.infer<typeof MarketSchema>;
export type BrandCfg = z.infer<typeof BrandSchema>;

export function loadMarketsConfig(): MarketCfg[] {
  const raw = readFileSync(CONFIG_PATH, 'utf8');
  const parsed = FileSchema.parse(JSON.parse(raw));
  return parsed.markets;
}

export async function reconcileMarketsToDb(): Promise<void> {
  const markets = loadMarketsConfig();
  const conn = await db();
  for (const m of markets) {
    await conn.query(
      `INSERT INTO markets (code, name, default_lang, livechat_license_id, default_group_id)
       VALUES ($1, $2, $3, $4, $5)
       ON CONFLICT (code) DO NOTHING`,
      [m.code, m.name, m.default_lang, m.livechat_license_id ?? null, m.default_group_id ?? null],
    );
    const { rows } = await conn.query<{ id: number }>(
      'SELECT id FROM markets WHERE code = $1',
      [m.code],
    );
    const marketId = rows[0]?.id;
    if (marketId == null) {
      logger.warn({ code: m.code }, 'market id missing after insert');
      continue;
    }
    for (const b of m.brands) {
      await conn.query(
        `INSERT INTO brands (market_id, code, name, public_url, livechat_group_id, voice_pack_code)
         VALUES ($1, $2, $3, $4, $5, $6)
         ON CONFLICT (market_id, code) DO NOTHING`,
        [
          marketId,
          b.code,
          b.name,
          b.public_url ?? null,
          b.livechat_group_id ?? null,
          b.voice_pack_code ?? null,
        ],
      );
    }
  }
  logger.info({ count: markets.length }, 'markets reconciled');
}

export async function getMarketByCode(code: string): Promise<{ id: number; default_group_id: number | null; default_lang: string } | null> {
  const conn = await db();
  const { rows } = await conn.query<{ id: number; default_group_id: number | null; default_lang: string }>(
    'SELECT id, default_group_id, default_lang FROM markets WHERE code = $1',
    [code],
  );
  return rows[0] ?? null;
}

export type BrandStatus = 'active' | 'inactive' | 'disabled';

// Read by brand NAME (matches the `company` string threaded through the
// pipeline, e.g. runPipeline's `company` param) rather than brands.code — the
// pipeline has never carried a brand's short code, only its display name.
// Returns null when the brand isn't found (unknown company, or company not
// wired in for this channel yet) — callers treat that as "no gate to apply".
// The brand row is read in the COMPANY's own market (a BDT / MYR company is
// answered by this server's AI, but its Team > Chatbots status is saved under
// its own market), case-insensitively ("LuckPH" / "LUCKPH"). If that market
// holds the brand twice (a Codary copy and the company's own row), any one set
// to inactive / disabled turns the AI off — the owner switched it off on the
// Team page, whichever row they clicked (staging 2026-11-16: BDJOY / ACE33 set
// inactive kept answering; only the PH copy was read).
export async function getBrandStatusByName(marketId: number, company: string): Promise<BrandStatus | null> {
  const conn = await db();
  const rows = (await conn.query<{ status: BrandStatus }>(
    `WITH own AS (
       SELECT COALESCE(
         (SELECT c.market_id FROM companies c JOIN markets m ON m.id = c.market_id
           WHERE lower(c.name) = lower($2)
             AND (c.market_id = $1 OR upper(COALESCE(m.ai_market, '')) = (SELECT upper(code) FROM markets WHERE id = $1))
           ORDER BY (c.market_id = $1) DESC, c.id LIMIT 1),
         $1) AS mid)
     SELECT b.status FROM brands b, own WHERE b.market_id = own.mid AND lower(b.name) = lower($2)`,
    [marketId, company],
  )).rows;
  if (!rows.length) return null;
  return rows.find((r) => r.status === 'disabled')?.status ?? rows.find((r) => r.status === 'inactive')?.status ?? 'active';
}

// Competitor brand names for a market (config/markets.json other_brands),
// cached after the first read like payment methods below.
let otherBrandsCache: Map<string, string[]> | null = null;
export function getMarketOtherBrands(code: string): string[] {
  if (!otherBrandsCache) {
    otherBrandsCache = new Map();
    try {
      for (const m of loadMarketsConfig()) otherBrandsCache.set(m.code.toUpperCase(), m.other_brands ?? []);
    } catch (err) {
      logger.warn({ err: String(err) }, 'markets config unreadable; no competitor-brand list');
    }
  }
  return otherBrandsCache.get(code.toUpperCase()) ?? [];
}

// Supported payment methods for a market (config/markets.json), cached after
// the first read — the file only changes with a deploy.
let paymentMethodsCache: Map<string, Array<{ name: string; aliases?: string[] }>> | null = null;
export function getMarketPaymentMethods(code: string): Array<{ name: string; aliases?: string[] }> {
  if (!paymentMethodsCache) {
    paymentMethodsCache = new Map();
    try {
      for (const m of loadMarketsConfig()) paymentMethodsCache.set(m.code.toUpperCase(), m.payment_methods ?? []);
    } catch (err) {
      logger.warn({ err: String(err) }, 'markets config unreadable; no payment-method notes');
    }
  }
  return paymentMethodsCache.get(code.toUpperCase()) ?? [];
}

let mobileFormatCache: Map<string, { re: RegExp; hint: string } | null> | null = null;

export function getMarketMobileFormat(code: string): { re: RegExp; hint: string } | null {
  if (!mobileFormatCache) {
    mobileFormatCache = new Map();
    try {
      for (const m of loadMarketsConfig()) {
        mobileFormatCache.set(m.code.toUpperCase(), m.mobile_format ? { re: new RegExp(m.mobile_format.pattern), hint: m.mobile_format.hint } : null);
      }
    } catch (err) {
      logger.warn({ err: String(err) }, 'markets config unreadable; no mobile-format check');
    }
  }
  return mobileFormatCache.get(code.toUpperCase()) ?? null;
}
