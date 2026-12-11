// "Create ticket" from a chat (owner request 2026-10-12): an agent raises a
// ticket in the ticketing system without leaving AICS. Pre-filled from the
// chat (username, brand, the customer's images); stored in wd_tickets with
// raised_by = the AICS user, so it shows on the Ticket Number page, opens in
// the ticket detail panel and the member is told when it closes
// (sweepTicketClosures). Docs: docs/ticketing-integration.md §6d.
//
// Every SELECT value offered here was seen on real tickets or confirmed by a
// probe — the API refuses the WHOLE ticket on an unknown SELECT value, so the
// server re-checks each one rather than trusting the form.
import { db } from '../db/pool.js';
import { logger } from '../lib/logger.js';
import { TICKET_BRANDS, ticketBrand } from '../pipeline/stages/withdrawal-check.js';

export const DEPARTMENTS: Array<{ code: string; name: string }> = [
  { code: 'PYM_MYR', name: 'PAYMENT MYR/PHP/PKR' },
  { code: 'PYM', name: 'Payment' },
  { code: 'CMP', name: 'Compliance' },
];
// Query types on the real tickets (2026-10-12, 300 latest) and the department
// each one goes to today — the form's default, the agent can change it.
export const QUERY_TYPES: Array<{ key: string; label: string; dept: string }> = [
  { key: 'wd_delay', label: 'WD DELAY', dept: 'PYM_MYR' },
  { key: 'missing_wd', label: 'MISSING WD', dept: 'PYM_MYR' },
  { key: 'pym_wd_pending_invalid_acc', label: 'WD PENDING — INVALID ACCOUNT', dept: 'PYM' },
  { key: 'pym_wd_pending_exceeds_limit', label: 'WD PENDING — EXCEEDS LIMIT', dept: 'PYM_MYR' },
  { key: 'dp_not_credited', label: 'DP NOT CREDITED', dept: 'PYM_MYR' },
  { key: 'dp_slip_verification', label: 'DP SLIP VERIFICATION', dept: 'PYM_MYR' },
  { key: 'cancel_deposit', label: 'CANCEL DEPOSIT', dept: 'PYM_MYR' },
  { key: 'adjustment_purpose_compliance', label: 'ADJUSTMENT (COMPLIANCE)', dept: 'PYM_MYR' },
  { key: 'kyc_chg_acc_name', label: 'KYC — CHANGE ACCOUNT NAME', dept: 'CMP' },
  { key: 'duplicated_account', label: 'DUPLICATED ACCOUNT', dept: 'CMP' },
  { key: 'birthday_bonus', label: 'BIRTHDAY BONUS', dept: 'CMP' },
  { key: 'vvip_top_p_l_bonus', label: 'VVIP TOP P&L BONUS', dept: 'PYM_MYR' },
  { key: 'vvip_ltv_70_bonus', label: 'VVIP LTV 70 BONUS', dept: 'PYM_MYR' },
  { key: 'vvip_complain_players', label: 'VVIP COMPLAINT', dept: 'PYM_MYR' },
  { key: 'others_for_pym', label: 'OTHERS (PAYMENT)', dept: 'PYM_MYR' },
  { key: 'others_for_cs_cbd', label: 'OTHERS (CS / CBD)', dept: 'CMP' },
];
export const GATEWAYS = ['apollo_pay', 'paygrid', 'jayapay', 'mm_pay', 'rm_pay', 'sg_pay', 'kaazpay', 'epicpay', 'xxxpay', 'onepay', 'directpay', 'dgpay', 'gmpay', 'seapay', 'dumpling_pay_dpp', 'superpay', 'novapay', 'cancel_withdrawal', 'cancel_deposit', 'not_belong_to_any_pgs'];
export const LEVELS = ['ftd', 'std', 'f_6td', 'f_10td', 'vip', 'sapphire', 'nar', '0_3', '4_8', 'vvip'];

export interface TicketFormPrefill {
  username: string | null; brand: string | null; brands: string[]; lang: string; channel: string | null; chatOpen: boolean;
  queryTypes: typeof QUERY_TYPES; departments: typeof DEPARTMENTS; gateways: string[]; levels: string[];
  images: Array<{ messageId: number; index: number; filename: string; at: string; preview: string | null }>;
  existing: Array<{ ticketRef: string; queryType: string }>;
}

/** What the form starts with, from the chat. */
export async function ticketFormPrefill(market: string, convId: number): Promise<TicketFormPrefill | null> {
  const conn = await db();
  const c = (await conn.query<{ username: string | null; company: string | null; reply_lang: string | null; channel: string | null; chat: string; state: string }>(
    `SELECT COALESCE(c.member_username, c.stated_username) username, conv_brand(c.brand_id, c.livechat_chat_id) company, c.reply_lang,
            CASE WHEN c.livechat_chat_id LIKE '__sandbox__:%' THEN 'web chat' ELSE c.channel END channel, c.livechat_chat_id chat, c.state
       FROM conversations c JOIN markets m ON m.id = c.market_id WHERE c.id = $1 AND m.code = $2`, [convId, market.toUpperCase()],
  )).rows[0];
  if (!c) return null;
  const imgs = (await conn.query<{ id: number; meta: Array<{ type?: string; url?: string; filename?: string }>; created_at: Date }>(
    `SELECT id, attachment_meta meta, created_at FROM messages WHERE conversation_id = $1 AND role = 'customer' AND attachment_meta IS NOT NULL ORDER BY id DESC LIMIT 20`, [convId],
  )).rows;
  const images: TicketFormPrefill['images'] = [];
  for (const m of imgs) {
    (Array.isArray(m.meta) ? m.meta : []).forEach((a, index) => {
      if (!/^image\//i.test(String(a?.type ?? '')) && !/\.(png|jpe?g|webp|gif)$/i.test(String(a?.filename ?? ''))) return;
      // Preview only from a data: URI the dashboard can show directly; the
      // CDN/Telegram URL is fetched server-side on create, never handed out.
      const url = String(a?.url ?? '');
      images.push({ messageId: m.id, index, filename: String(a?.filename ?? 'image'), at: new Date(m.created_at).toISOString(), preview: url.startsWith('data:image/') && url.length < 2_000_000 ? url : null });
    });
  }
  const existing = (await conn.query<{ ticket_ref: string; query_type: string }>(
    `SELECT ticket_ref, query_type FROM wd_tickets WHERE conversation_id = $1 ORDER BY created_at DESC`, [convId],
  )).rows.map((r) => ({ ticketRef: r.ticket_ref, queryType: r.query_type }));
  return {
    username: c.username, brand: ticketBrand(c.company), brands: [...TICKET_BRANDS], lang: c.reply_lang ?? 'en', channel: c.channel, chatOpen: c.state === 'open',
    queryTypes: QUERY_TYPES, departments: DEPARTMENTS, gateways: GATEWAYS, levels: LEVELS, images: images.slice(0, 12), existing,
  };
}

export interface AgentTicketInput {
  queryType: string; department: string; username: string; brand: string; transactionId?: string; amount?: string | number | null;
  gateway?: string; level?: string; remarks: string; chatImages?: Array<{ messageId: number; index: number }>; notifyMember?: boolean; force?: boolean;
}
export type AgentTicketResult =
  | { ok: true; ref: string; notified: boolean; notifyError?: string }
  | { ok: false; code: number; reason: string; existing?: string };

/** The ticket's fields — the same labels the AI's tickets use. */
export function agentTicketFields(i: AgentTicketInput, p: { conversationId: number; byUser: string; channel: string | null }): Record<string, string | number | null> {
  const amount = i.amount === '' || i.amount == null ? null : Number(i.amount);
  return {
    toDepartment: i.department,
    'Market': 'PHP',
    'Query type': i.queryType,
    'Member / User ID': i.username.trim(),
    'Brand': i.brand,
    'Transaction ID': i.transactionId?.trim() || null,
    'Payment Gateway': i.gateway || null,
    'Amount': amount,
    'member_level': i.level || null,
    'Remarks': `${i.remarks.trim()}\n\nRaised by ${p.byUser} from AICS chat #${p.conversationId}.`,
    'Bot Notes': `AICS · ${p.byUser} · chat #${p.conversationId}${p.channel ? ` · ${p.channel}` : ''}`,
  };
}

/** Problems with the form, or null. */
export function validateAgentTicket(i: AgentTicketInput): string | null {
  if (!QUERY_TYPES.some((q) => q.key === i.queryType)) return 'Pick a query type.';
  if (!DEPARTMENTS.some((d) => d.code === i.department)) return 'Pick a department.';
  if (!/^[\p{L}\p{N}@._-]{2,60}$/u.test((i.username ?? '').trim())) return 'Enter the member\'s username.';
  if (!TICKET_BRANDS.has(i.brand)) return 'Pick the brand.';
  if (i.gateway && !GATEWAYS.includes(i.gateway)) return 'Unknown payment gateway.';
  if (i.level && !LEVELS.includes(i.level)) return 'Unknown level.';
  if (i.transactionId && i.transactionId.trim().length > 80) return 'Transaction ID is too long.';
  if (i.amount !== undefined && i.amount !== null && i.amount !== '' && !(Number(i.amount) > 0 && Number(i.amount) < 1e9)) return 'Amount must be a number above 0.';
  if (!(i.remarks ?? '').trim()) return 'Write the remarks for the team.';
  if (i.remarks.length > 4000) return 'Remarks are too long (max 4000 characters).';
  return null;
}

/** The message that gives the member the ticket number. */
export function ticketNumberMessage(lang: string, ref: string): string {
  if (lang === 'tl') return `Na-raise na po namin ang ticket para sa inyong concern. Narito po ang inyong ticket number: ${ref}\nAabisuhan po namin kayo kapag na-resolve na ito. 🙏`;
  return `We have raised a ticket for your concern. Your ticket number is ${ref}.\nWe'll let you know once it has been resolved. 🙏`;
}

export async function createAgentTicket(
  market: string, convId: number, i: AgentTicketInput, uploads: Array<{ bytes: Buffer; mime: string; name: string }>, byUser: string,
): Promise<AgentTicketResult> {
  const bad = validateAgentTicket(i);
  if (bad) return { ok: false, code: 400, reason: bad };
  // DP / WD tickets: the Transaction ID must be one of the member's BO
  // transactions (owner 2026-10-20) — the form offers them; anything else is
  // refused. Amount / gateway / level are filled from that BO row when empty.
  const { txnKindFor, boTransactions, findTxn } = await import('./ticket-bo.js');
  const kind = txnKindFor(i.queryType);
  let boCheck = '';
  if (kind) {
    const bt = await boTransactions(market, i.brand, i.username, kind);
    if (!bt.ok && bt.reason === 'not_found') return { ok: false, code: 400, reason: `${bt.message} Check the username.` };
    if (bt.ok) {
      const tid = (i.transactionId ?? '').trim();
      const hit = tid ? findTxn(bt.rows, tid) : null;
      if (tid && !hit) return { ok: false, code: 400, reason: `Transaction ID "${tid}" is not one of ${bt.username}'s recent ${kind === 'deposit' ? 'deposits' : 'withdrawals'} in the BO — pick it from the list.` };
      if (!tid && bt.rows.length) return { ok: false, code: 400, reason: `Pick the Transaction ID from ${bt.username}'s ${kind === 'deposit' ? 'deposits' : 'withdrawals'} in the BO.` };
      if (hit) {
        i = { ...i, transactionId: hit.orderRef, amount: i.amount === '' || i.amount == null ? hit.amount : i.amount, gateway: i.gateway || hit.gateway || undefined, level: i.level || bt.level || undefined };
        const at = new Date(Date.parse(hit.requestedAt) + 8 * 3_600_000).toISOString().slice(0, 16).replace('T', ' ');
        boCheck = `BO cross-check: ${hit.orderRef} — ${kind === 'deposit' ? 'deposit' : 'withdrawal'} ${hit.status.toUpperCase()}, ${hit.amount ?? '?'}, requested ${at} (Manila)${hit.provider ? `, ${hit.provider}` : ''}.`;
      } else {
        i = { ...i, level: i.level || bt.level || undefined };
        boCheck = `BO cross-check: no ${kind === 'deposit' ? 'deposit' : 'withdrawal'} on record for ${bt.username}.`;
      }
    } else boCheck = `BO cross-check not possible (${bt.message}) — Transaction ID not verified.`;
    if (boCheck) i = { ...i, remarks: `${i.remarks.trim()}\n\n${boCheck}` };
  }
  const conn = await db();
  const c = (await conn.query<{ channel: string | null; chat: string; reply_lang: string | null; company: string | null }>(
    `SELECT CASE WHEN c.livechat_chat_id LIKE '__sandbox__:%' THEN 'web chat' ELSE c.channel END channel, c.livechat_chat_id chat, c.reply_lang,
            conv_brand(c.brand_id, c.livechat_chat_id) company
       FROM conversations c JOIN markets m ON m.id = c.market_id WHERE c.id = $1 AND m.code = $2`, [convId, market.toUpperCase()],
  )).rows[0];
  if (!c) return { ok: false, code: 404, reason: 'Chat not found.' };
  if (!i.force) {
    const dup = (await conn.query<{ ticket_ref: string }>(
      'SELECT ticket_ref FROM wd_tickets WHERE conversation_id = $1 AND query_type = $2 ORDER BY created_at DESC LIMIT 1', [convId, i.queryType],
    )).rows[0];
    if (dup) return { ok: false, code: 409, reason: `This chat already has a ${i.queryType} ticket: ${dup.ticket_ref}.`, existing: dup.ticket_ref };
  }

  // Files: the agent's uploads + the customer's images picked from this chat
  // (read server-side from the stored message — never a URL from the browser).
  const { toTicketImage, fetchImageBytes } = await import('../lib/ticket-image.js');
  const files: Array<{ bytes: Buffer; mime: string; name: string }> = [];
  for (const pick of (i.chatImages ?? []).slice(0, 4)) {
    const meta = (await conn.query<{ meta: Array<{ type?: string; url?: string; filename?: string }> }>(
      `SELECT attachment_meta meta FROM messages WHERE id = $1 AND conversation_id = $2 AND role = 'customer'`, [pick.messageId, convId],
    )).rows[0]?.meta;
    const a = Array.isArray(meta) ? meta[pick.index] : undefined;
    const raw = await fetchImageBytes(a?.url);
    const img = raw ? await toTicketImage(raw, String(a?.filename ?? `chat-${pick.messageId}.jpg`)) : null;
    if (!img) return { ok: false, code: 400, reason: `The chat image "${a?.filename ?? pick.messageId}" could not be read — upload it instead.` };
    files.push(img);
  }
  files.push(...uploads);
  if (files.length > 4) return { ok: false, code: 400, reason: 'At most 4 files per ticket.' };

  const { createTicket } = await import('../connectors/ticketing/client.js');
  const res = await createTicket(agentTicketFields(i, { conversationId: convId, byUser, channel: c.channel }), files);
  if (!res.ok) return { ok: false, code: res.status >= 400 && res.status < 500 ? 400 : 502, reason: `The ticketing system refused it: ${res.error}` };
  await conn.query(
    `INSERT INTO wd_tickets (order_ref, ticket_ref, conversation_id, member_username, query_type, amount, company, lang, raised_by)
     VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9) ON CONFLICT (order_ref) DO NOTHING`,
    [`agent:${res.ref}`, res.ref, convId, i.username.trim(), i.queryType, i.amount === '' || i.amount == null ? null : Number(i.amount), c.company, c.reply_lang, byUser],
  );
  logger.info({ ref: res.ref, conversationId: convId, by: byUser, queryType: i.queryType, files: files.length }, 'ticket raised from AICS chat');

  if (!i.notifyMember) return { ok: true, ref: res.ref, notified: false };
  const lang = c.reply_lang ?? 'en';
  let text = ticketNumberMessage(lang === 'tl' ? 'tl' : 'en', res.ref);
  if (lang !== 'en' && lang !== 'tl') {
    const { renderInLang } = await import('../pipeline/index.js');
    text = await renderInLang(convId, text, lang).catch(() => text);
  }
  const { sendAgentReplyToConversation } = await import('./conversation-reply.js');
  const sent = await sendAgentReplyToConversation(market, convId, text, byUser).catch((err) => ({ ok: false, reason: String(err) }));
  return sent.ok ? { ok: true, ref: res.ref, notified: true } : { ok: true, ref: res.ref, notified: false, notifyError: sent.reason ?? 'could not send' };
}
