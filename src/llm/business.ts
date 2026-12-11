// Per-market business context for LLM prompts (owner 2026-11-17, optimark).
//
// Most stage prompts were written for the PH casino ("a customer of an online
// casino", "a Philippines iGaming brand"). For a market that is a different
// business (RRFX: an Indonesian futures & forex broker) those words made the
// answer-check judge reject correct answers ("What is RRFX?" → a broker
// description → "different subject than asked") and colour every other stage.
//
// A market sets config `business_description` (a noun phrase, e.g.
// "RRFX (PT RRFX Investasi Berjangka), an Indonesian futures and forex
// brokerage"). While a turn runs inside runWithBusiness(), every system prompt
// that goes through llm() has those casino phrases replaced by it. No
// description (every existing market) → prompts are untouched.
// False trigger: a prompt that must talk about casinos on purpose — none today;
// such a prompt would need to avoid the phrases below.
import { AsyncLocalStorage } from 'node:async_hooks';
import { getConfig } from '../config/store.js';
import { db } from '../db/pool.js';

const als = new AsyncLocalStorage<{ desc: string }>();

export async function businessDescription(market: string): Promise<string | null> {
  const v = await getConfig<unknown>(market, 'business_description').catch(() => null);
  return typeof v === 'string' && v.trim() ? v.trim().slice(0, 200) : null;
}

// The widget sends this server's market for EVERY company (a JavaFX chat
// arrives as "PH"), so a chat's business is its company's own market first,
// then the market it came in on.
async function companyMarket(company: string, market: string): Promise<string | null> {
  const r = (await (await db()).query<{ code: string }>(
    `SELECT m.code FROM companies c JOIN markets m ON m.id = c.market_id
      WHERE lower(c.name) = lower($1)
      ORDER BY (upper(m.code) = upper($2)) DESC, (upper(COALESCE(m.ai_market, '')) = upper($2)) DESC, c.id LIMIT 1`,
    [company, market],
  ).catch(() => ({ rows: [] as Array<{ code: string }> }))).rows[0];
  return r?.code ?? null;
}

/** Run `fn` with the chat's business description applied to every LLM prompt. */
export async function runWithBusiness<T>(market: string, fn: () => Promise<T>, company?: string | null): Promise<T> {
  const own = company ? await companyMarket(company, market) : null;
  const desc = (own ? await businessDescription(own) : null) ?? (own && own.toUpperCase() !== market.toUpperCase() ? null : await businessDescription(market));
  return desc ? als.run({ desc }, fn) : fn();
}

// "a Philippines iGaming brand", "an online casino", "an online gaming/betting
// brand", "a Philippines online-gaming support desk", "an iGaming platform"…
const ARTICLE_PHRASE = /\b(?:a|an)\s+(?:Filipino\s+|Philippines?\s+)?(?:online[- ]gaming\/betting|online[- ]gaming|iGaming|online casino)(?:\s+brand)?\b/gi;
const BARE_IGAMING = /\biGaming\b/g; // "a friendly iGaming support agent"

export function rewriteForBusiness(text: string, desc: string): string {
  return text.replace(ARTICLE_PHRASE, desc).replace(BARE_IGAMING, 'customer');
}

/** The current turn's rewrite (identity outside runWithBusiness). */
export function applyBusiness(text: string): string {
  const s = als.getStore();
  return s && text ? rewriteForBusiness(text, s.desc) : text;
}

/** This turn's company is NOT an online casino (its market set a business
 *  description). The casino account flows (username / receipt asks, BO checks)
 *  don't apply to it — see the gate at pipeline step 4b. */
export function isNonCasinoChat(): boolean {
  return !!als.getStore();
}
