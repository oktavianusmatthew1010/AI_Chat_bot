// Ticket Number page (owner request 2026-10-07): every ticket the AI raised,
// linked to its chat, with the ticket's live status from the ticketing system
// (status, department, assignee, latest comment) for follow-up.
import { db } from '../db/pool.js';
import { getTicketLive, ticketWebUrl, showMockTickets, isMockTicketRef, type TicketLive } from '../connectors/ticketing/client.js';
import { reportTz } from '../lib/report-tz.js';

export interface AiTicketRow {
  ticketRef: string; url: string; createdAt: string; conversationId: number | null; customer: string | null;
  username: string | null; brand: string | null; channel: string | null; transactionId: string | null;
  reused: boolean; chatState: string | null; live: TicketLive | null;
  // Missing WD (2026-10-07): query type + the 5-minute hold / receipt outcome.
  queryType: string; mwdState: string | null; amount: number | null; receiptAmount: number | null; mwdNote: string | null;
  // Ticket closed → member notice (2026-10-12): wd_tickets.close_notify.
  closeNotify: string | null;
  // Raised from a chat by an AICS user (2026-10-12); null = by the AI.
  raisedBy: string | null;
  // Staging mock ticket (TKMOCK…, TICKETING_MOCK=true) — not in the ticketing app.
  test: boolean;
}

export async function listAiTickets(market: string, opts: { from: string; to: string; q?: string }): Promise<AiTicketRow[]> {
  const q = (opts.q ?? '').trim();
  const rows = (await (await db()).query<{ ticket_ref: string; order_ref: string; created_at: Date; conversation_id: number | null; member_username: string | null; reused: boolean; customer: string | null; brand: string | null; channel: string | null; state: string | null; query_type: string; mwd_state: string | null; amount: string | null; receipt_amount: string | null; mwd_note: string | null; close_notify: string | null; raised_by: string | null }>(
    `SELECT t.ticket_ref, t.order_ref, t.created_at, t.conversation_id, t.member_username, t.reused,
            t.query_type, t.mwd_state, t.amount, t.receipt_amount, t.mwd_note, t.close_notify, t.raised_by,
            conv_customer_name(c.member_username, c.stated_username, conv_brand(c.brand_id, c.livechat_chat_id)) customer,
            COALESCE(conv_brand(c.brand_id, c.livechat_chat_id), split_part(regexp_replace(t.order_ref, '^mwd:', ''), ':', 2)) brand,
            CASE WHEN c.livechat_chat_id LIKE '__sandbox__:%' THEN 'web chat' ELSE c.channel END channel, c.state
       FROM wd_tickets t
       LEFT JOIN conversations c ON c.id = t.conversation_id
       LEFT JOIN markets m ON m.id = c.market_id
      WHERE (m.code IS NULL OR m.code = $1)
        AND ($5 OR t.ticket_ref NOT LIKE 'TKMOCK%')
        AND t.created_at >= ($2::date)::timestamp AT TIME ZONE '${reportTz()}'
        AND t.created_at < ($3::date + 1)::timestamp AT TIME ZONE '${reportTz()}'
        AND ($4 = '' OR t.ticket_ref ILIKE '%' || $4 || '%' OR t.order_ref ILIKE '%' || $4 || '%'
             OR t.member_username ILIKE '%' || $4 || '%' OR t.conversation_id::text = $4)
      ORDER BY t.created_at DESC LIMIT 300`,
    [market.toUpperCase(), opts.from, opts.to, q, showMockTickets()],
  )).rows;
  // Live status, 4 at a time (cached 60 s in the client).
  const live: Array<TicketLive | null> = new Array(rows.length).fill(null);
  let i = 0;
  const worker = async () => { while (i < rows.length) { const k = i++; live[k] = await getTicketLive(rows[k]!.ticket_ref); } };
  await Promise.all([worker(), worker(), worker(), worker()]);
  return rows.map((r, k) => ({
    ticketRef: r.ticket_ref, url: isMockTicketRef(r.ticket_ref) ? '' : ticketWebUrl(r.ticket_ref), createdAt: new Date(r.created_at).toISOString(),
    conversationId: r.conversation_id, customer: r.customer, username: r.member_username, brand: r.brand,
    channel: r.channel, transactionId: (() => { const o = r.order_ref.replace(/^mwd:/, ''); return o.startsWith('user:') ? null : o; })(), reused: r.reused,
    chatState: r.state, live: live[k] ?? null,
    queryType: r.query_type, mwdState: r.mwd_state, amount: r.amount != null ? Number(r.amount) : null,
    receiptAmount: r.receipt_amount != null ? Number(r.receipt_amount) : null, mwdNote: r.mwd_note,
    closeNotify: r.close_notify, raisedBy: r.raised_by, test: isMockTicketRef(r.ticket_ref),
  }));
}

/** Tickets of one chat (for the chat's details panel). */
export async function ticketsForConversation(conversationId: number): Promise<Array<{ ticketRef: string; url: string; createdAt: string; status: string | null; test: boolean }>> {
  const rows = (await (await db()).query<{ ticket_ref: string; created_at: Date }>(
    `SELECT ticket_ref, created_at FROM wd_tickets WHERE conversation_id = $1 AND ($2 OR ticket_ref NOT LIKE 'TKMOCK%') ORDER BY created_at DESC LIMIT 5`, [conversationId, showMockTickets()],
  )).rows;
  return Promise.all(rows.map(async (r) => {
    const test = isMockTicketRef(r.ticket_ref);
    return { ticketRef: r.ticket_ref, url: test ? '' : ticketWebUrl(r.ticket_ref), createdAt: new Date(r.created_at).toISOString(), status: (await getTicketLive(r.ticket_ref))?.status ?? null, test };
  }));
}

/** Staging only: set a TEST ticket's status (the ticket-close sweep and the
 *  ticket-status answer read it through getTicketLive). */
export const TEST_TICKET_STATUSES = ['OPEN', 'IN_PROGRESS', 'SOLVED', 'PYM_SOLVED', 'CLOSED', 'UNSOLVED_TICKET', 'X_VOID_TICKET'];
export async function setTestTicketStatus(ref: string, status: string): Promise<{ ok: true } | { ok: false; reason: string }> {
  if (!showMockTickets()) return { ok: false, reason: 'Test ticket status can only be set on staging (TICKETING_MOCK=true).' };
  if (!isMockTicketRef(ref)) return { ok: false, reason: 'Only TEST tickets (TKMOCK…) can be changed here.' };
  if (!TEST_TICKET_STATUSES.includes(status)) return { ok: false, reason: `Unknown status "${status}".` };
  const r = await (await db()).query('UPDATE wd_tickets SET test_status = $2, close_checked_at = NULL WHERE ticket_ref = $1', [ref, status === 'OPEN' ? null : status]);
  return r.rowCount ? { ok: true } : { ok: false, reason: 'Ticket not found.' };
}
