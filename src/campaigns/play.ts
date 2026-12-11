// Mini-game page for text channels (owner 2026-12-03): WhatsApp / Telegram /
// LINE can't show an animated wheel inside the chat, so SPIN there answers
// with a one-time link — /play/<token> (server.ts) shows the wheel; the draw
// happens on the SERVER when the customer taps "Putar", with the same engine,
// limits and RG guard as the chat, and the result is posted back into their
// chat on its own channel.
//
// GUARD (rule 4c): a token is 32 random hex, single-use (used_at is set in the
// same UPDATE that claims it) and expires after 30 min. Protects against a
// shared / forwarded link being spun by others or spun twice. False trigger: a
// customer who opens the link after 30 min → "link kedaluwarsa, ketik SPIN
// lagi". Bypass: type SPIN again for a fresh link.
import { randomBytes } from 'node:crypto';
import { db } from '../db/pool.js';
import { logger } from '../lib/logger.js';
import { type CampaignCtx, type Campaign, type TurnResult, campaignEligibility, liveCampaigns, riskBlocked, spinFor, withCampaignLock } from './engine.js';
import type { Lang } from './texts.js';
import { type GameStyle, styleOf } from './rules.js';
import { type CircuitPayload, pickCircuitLevel } from './circuit-levels.js';

const TTL_MIN = 30;

export async function createPlayToken(c: Campaign, ctx: CampaignCtx): Promise<string> {
  const token = randomBytes(16).toString('hex');
  await (await db()).query(
    `INSERT INTO campaign_play_tokens (token, campaign_id, conversation_id, chat_key, market_id, company_id, lang, expires_at)
     VALUES ($1, $2, $3, $4, $5, $6, $7, NOW() + ($8 || ' minutes')::interval)`,
    [token, c.id, ctx.convId, ctx.chatKey, ctx.scope.marketId, ctx.scope.companyId, ctx.lang, String(TTL_MIN)]);
  return token;
}

interface TokenRow { token: string; campaign_id: number; conversation_id: number; chat_key: string; market_id: number; company_id: number | null; lang: string; expired: boolean; used_at: string | null; result: any }
async function tokenRow(token: string): Promise<TokenRow | null> {
  if (!/^[0-9a-f]{32}$/.test(token)) return null;
  return (await (await db()).query<TokenRow>(
    'SELECT token, campaign_id, conversation_id, chat_key, market_id, company_id, lang, (expires_at < NOW()) expired, used_at, result FROM campaign_play_tokens WHERE token = $1', [token])).rows[0] ?? null;
}
async function campaignOf(t: TokenRow): Promise<Campaign | null> {
  return (await liveCampaigns({ marketId: t.market_id, companyId: t.company_id })).find((c) => c.id === t.campaign_id) ?? null;
}

/**
 * "Back to chat" target for the play page (owner 2026-12-03: tap the link in
 * WhatsApp → play in the browser → one tap back into the same WhatsApp chat).
 * WhatsApp: wa.me/<the company number this chat is on>; a legacy key (no
 * number id) uses the company's first linked number. Other channels: null —
 * the page then tells the customer to close the tab (Telegram / LINE return
 * to the app on close). No number known (QR not linked yet) → null as well.
 */
export async function backUrl(chatKey: string): Promise<string | null> {
  const { isWaChat, waCompanyIdOf, waNumberIdOf } = await import('../connectors/whatsapp/normalize.js');
  if (!isWaChat(chatKey)) return null;
  const nid = waNumberIdOf(chatKey), cid = waCompanyIdOf(chatKey);
  const row = (await (await db()).query<{ me: string | null }>(
    nid != null ? 'SELECT me FROM whatsapp_numbers WHERE id = $1' : 'SELECT me FROM whatsapp_numbers WHERE company_id = $1 AND me IS NOT NULL ORDER BY id LIMIT 1',
    [nid ?? cid])).rows[0];
  const digits = (row?.me ?? '').split(' ')[0]!.replace(/\D/g, '');
  return digits.length >= 6 ? `https://wa.me/${digits}` : null;
}

export interface PlayInfo { ok: true; back: string | null; channel: 'whatsapp' | 'other'; title: string; description: string; segments: string[]; style: GameStyle; lang: Lang; state: 'ready' | 'used' | 'expired' | 'ended'; level?: CircuitPayload; result?: { win: number; won: boolean; text: string } }
export async function playInfo(token: string): Promise<PlayInfo | null> {
  const t = await tokenRow(token);
  if (!t) return null;
  const c = await campaignOf(t);
  const lang: Lang = t.lang === 'en' ? 'en' : 'id';
  const back = await backUrl(t.chat_key).catch(() => null);
  const base = { ok: true as const, back, channel: t.chat_key.startsWith('wa:') ? 'whatsapp' as const : 'other' as const, title: c?.name ?? '', description: c?.description ?? '', segments: (c?.config.prizes ?? []).map((p) => p.label), style: c ? styleOf(c) : 'wheel' as GameStyle, lang };
  if (t.used_at) return { ...base, state: 'used', result: t.result ?? undefined };
  if (!c) return { ...base, state: 'ended' };
  if (t.expired) return { ...base, state: 'expired' };
  // Puzzle Sirkuit: the page shows this level first; solving it is what calls /spin.
  return { ...base, state: 'ready', ...(base.style === 'circuit' ? { level: pickCircuitLevel(c.config.difficulty) } : {}) };
}

/** "Putar!": claims the token, draws, posts the result into the customer's chat. */
export async function playSpin(token: string): Promise<{ ok: true; win: number; won: boolean; text: string; segments: string[]; game?: unknown } | { ok: false; reason: string; state?: string }> {
  const t = await tokenRow(token);
  if (!t) return { ok: false, reason: 'not found' };
  const lang: Lang = t.lang === 'en' ? 'en' : 'id';
  const c = await campaignOf(t);
  if (!c || c.type !== 'spin') return { ok: false, reason: lang === 'en' ? 'This event has ended.' : 'Event ini sudah berakhir.', state: 'ended' };
  const conn = await db();
  // Claim the token first (single-use even under double taps).
  const claimed = (await conn.query('UPDATE campaign_play_tokens SET used_at = NOW() WHERE token = $1 AND used_at IS NULL AND expires_at > NOW() RETURNING token', [token])).rowCount > 0;
  if (!claimed) {
    const again = await tokenRow(token);
    if (again?.used_at && again.result) return { ok: true, ...again.result, segments: (c.config.prizes ?? []).map((p) => p.label) };
    // A double tap while the first request is still drawing: not "expired".
    if (again?.used_at) return { ok: false, reason: lang === 'en' ? 'Spinning… the result will appear in your chat.' : 'Sedang diputar… hasilnya akan muncul di chat Anda.', state: 'busy' };
    const { triggerOf } = await import('./texts.js');
    const w = triggerOf(c);
    return { ok: false, reason: lang === 'en' ? `This link has expired — type ${w} in the chat for a new one.` : `Link sudah kedaluwarsa — ketik ${w} di chat untuk link baru.`, state: 'expired' };
  }
  const ctx: CampaignCtx = { scope: { marketId: t.market_id, companyId: t.company_id }, convId: t.conversation_id, chatKey: t.chat_key, lang, username: null, name: null, now: new Date() };
  let r: TurnResult;
  if (await riskBlocked(t.market_id, t.chat_key)) {
    const { T } = await import('./texts.js');
    r = { text: T.notAvailable[lang], kind: 'rg-blocked' };
  } else {
    r = await withCampaignLock(c.id, async () => {
      const ref = await campaignEligibility(c, ctx);
      return ref ? { text: ref.refused, kind: 'refused' } : spinFor(c, ctx);
    });
  }
  const g = r.game?.kind === 'spin' ? r.game : null;
  const result = { win: g?.win ?? -1, won: g?.won ?? false, text: r.text, ...(g ? { game: g } : {}) };
  await conn.query('UPDATE campaign_play_tokens SET result = $2 WHERE token = $1', [token, JSON.stringify(result)]);
  // The result also goes into the chat, on the customer's own channel.
  try {
    const { pushBotReply } = await import('../pipeline/index.js');
    await pushBotReply(t.conversation_id, r.text);
  } catch (err) { logger.warn({ err: String(err), conv: t.conversation_id }, 'campaign mini-game: chat push failed'); }
  return { ok: true, ...result, segments: (c.config.prizes ?? []).map((p) => p.label) };
}
