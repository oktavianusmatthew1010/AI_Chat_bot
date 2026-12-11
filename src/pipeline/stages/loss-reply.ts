// Reply to a loss complaint ("i lose", "i keep losing", "puro talo") from
// Codary's owner-maintained "SPAM LOSE - OFFERING SOLUTIONS" section (page
// SPAM LOSE, category COMPLAINT), read live so edits in Codary apply without a
// deploy (owner request 2026-09-30; replaces the fixed 2026-09-26 English line,
// which stays as the fallback).
// - Language: the English / Tagalog variants by the reply language.
// - Rotation: a customer who keeps complaining never gets the same variant
//   twice in a row; variants are cycled by how many were already sent here.
// - Slothack: two variants point to "the Slothack menu under the Prize page";
//   they are skipped for a brand with no Slothack content (e.g. C9).
// Protects against: a stale hardcoded reply after the owner updated Codary,
// and Tagalog customers getting a generated reply instead of owner wording.
// False trigger: none new — the caller still decides WHEN it is a loss vent
// (isLossComplaint). Bypass: if Codary is unreachable or the section is empty,
// the caller's fallback is used.
import { db } from '../../db/pool.js';
import { listVariants } from '../../connectors/codary/client.js';
import { resolveContentCompany } from '../../retrieval/company-alias.js';
import { logger } from '../../lib/logger.js';

export const SPAM_LOSE_SECTION_ID = 3396;
const CACHE_MS = 10 * 60_000;
let cache: { at: number; en: string[]; tl: string[] } | null = null;

async function variants(): Promise<{ en: string[]; tl: string[] } | null> {
  if (cache && Date.now() - cache.at < CACHE_MS) return cache;
  try {
    const rows = await listVariants([SPAM_LOSE_SECTION_ID]);
    const clean = (b: unknown) => String(b ?? '').replace(/\r/g, '').replace(/[ \t]+\n/g, '\n').trim();
    const en = rows.filter((v) => /^eng/i.test(String(v.language))).map((v) => clean(v.body)).filter(Boolean);
    const tl = rows.filter((v) => /^tag|^fil/i.test(String(v.language))).map((v) => clean(v.body)).filter(Boolean);
    cache = { at: Date.now(), en, tl };
    return cache;
  } catch (err) {
    logger.warn({ err: String(err) }, 'Codary SPAM LOSE variants unavailable; using fallback');
    return cache; // last good copy, if any
  }
}

export async function brandHasSlothack(marketId: number, company?: string | null): Promise<boolean> {
  if (!company) return false;
  const content = (await resolveContentCompany(company)) ?? company;
  const { rows } = await (await db()).query<{ n: number }>(
    // Case-insensitive: the chat's brand is "BAYPH", the content row's "BayPH" (ReqAI TKT-1102: the Slothack part was always dropped).
    `SELECT count(*)::int AS n FROM sop_chunks WHERE market_id = $1 AND lower(company) = lower($2) AND heading ILIKE '%slothack%'`,
    [marketId, content],
  );
  return (rows[0]?.n ?? 0) > 0;
}

/** The Codary loss reply for this turn, or null when none is available. */
export async function codaryLossReply(convId: number, marketId: number, lang: string, company: string | null | undefined, lastBot: string): Promise<string | null> {
  const v = await variants();
  if (!v) return null;
  let list = lang === 'tl' ? v.tl : v.en;
  if (!list.length) return null;
  if (!(await brandHasSlothack(marketId, company))) list = list.filter((t) => !/slothack/i.test(t));
  if (!list.length) return null;
  // The Slothack recommendation opens the rotation where the brand has it
  // (owner 2026-10-23, #60227: "remain the Slothack recommendation"), then the
  // owner's earlier reference wording (the Popular Games page), then the rest
  // in Codary's order.
  const rank = (t: string) => (/slothack/i.test(t) ? 0 : /popular\s+games/i.test(t) ? 1 : 2);
  list = [...list].sort((a, b) => rank(a) - rank(b));
  const norm = (t: string) => t.replace(/\s+/g, ' ').trim().toLowerCase();
  const { rows } = await (await db()).query<{ text: string }>(
    `SELECT text FROM messages WHERE conversation_id = $1 AND role = 'bot' ORDER BY id DESC LIMIT 50`, [convId],
  );
  // A sent copy may carry an empathy opener in front (sendReply), so a
  // variant counts as sent when a bot message CONTAINS it (owner 2026-10-23,
  // #59840: exact matching never saw it, and the same variant went out again).
  const sent = rows.map((r) => norm(r.text));
  const wasSent = (t: string) => sent.some((x) => x.includes(norm(t)));
  const unsent = list.filter((t) => !wasSent(t));
  const pool = unsent.length ? unsent : list;
  let pick = pool[0]!;
  if (norm(lastBot).includes(norm(pick)) && pool.length > 1) pick = pool[1]!;
  else if (norm(lastBot).includes(norm(pick)) && list.length > 1) pick = list.find((t) => !norm(lastBot).includes(norm(t)))!;
  return pick;
}
