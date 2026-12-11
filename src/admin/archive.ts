// Archive page (owner request 2026-10-03): chats moved out of Traffic —
// automatically once they ended before today, or by hand — with filters by
// company, date, category and channel. The archive rule itself (archived_at >=
// last activity) lives with runAutoArchive / setArchived in ./traffic.ts.
import { chatEndLine, END_COLS, idleMinutes, type EndRow } from './chat-end.js';
import { db } from '../db/pool.js';
import { agentTeamScopeSql } from './team.js';
import { searchSql, likeParam } from './contacts.js';
import { clientLabel, type ClientInfo } from '../lib/user-agent.js';
import { reportTz } from '../lib/report-tz.js';

// Category = the chat's topic, from the intent the pipeline records on each
// customer message (messages.intent). A chat with several topics matches each.
export const ARCHIVE_CATEGORIES: Record<string, { label: string; intents: string[] }> = {
  deposit: { label: 'Deposit', intents: ['deposit_not_credited'] },
  withdrawal: { label: 'Withdrawal', intents: ['withdrawal_delayed'] },
  account: { label: 'Account & login', intents: ['account_locked', 'kyc_verification', 'password_reset', 'otp_not_received', 'change_contact', 'account_deletion'] },
  promotion: { label: 'Promotions & bonus', intents: ['promotion_claim_specific', 'prize_claim_general', 'promo_tnc', 'promotion_tnc', 'bonus_not_credited', 'spin_wheel_pending', 'secret_code_redemption', 'bonus_rollover', 'free_spins_not_credited'] },
  balance: { label: 'Balance & transactions', intents: ['transaction_inquiry', 'balance_inquiry', 'balance_discrepancy'] },
  games: { label: 'Games', intents: ['game_access_issue'] },
  howto: { label: 'How-to / FAQ', intents: ['faq_how_to'] },
  complaint: { label: 'Complaint', intents: ['complaint'] },
};
export function categoriesForIntents(intents: string[]): string[] {
  return Object.entries(ARCHIVE_CATEGORIES).filter(([, c]) => c.intents.some((i) => intents.includes(i))).map(([k]) => k);
}

// Channel filter values. Web chat with no device recorded counts as desktop
// (owner decision 2026-10-03, same as the Daily summary).
export const ARCHIVE_CHANNELS = ['web-desktop', 'web-mobile', 'web-tablet', 'telegram', 'line', 'whatsapp', 'livechat'] as const;
export type ArchiveChannel = typeof ARCHIVE_CHANNELS[number];
const CHANNEL_SQL: Record<ArchiveChannel, string> = {
  'web-desktop': `c.livechat_chat_id LIKE '__sandbox__:%' AND COALESCE(c.client_info->>'device', 'desktop') = 'desktop'`,
  'web-mobile': `c.livechat_chat_id LIKE '__sandbox__:%' AND c.client_info->>'device' = 'mobile'`,
  'web-tablet': `c.livechat_chat_id LIKE '__sandbox__:%' AND c.client_info->>'device' = 'tablet'`,
  telegram: `c.channel = 'telegram'`,
  line: `c.channel = 'line'`,
  whatsapp: `c.channel = 'whatsapp'`,
  livechat: `c.livechat_chat_id NOT LIKE '__sandbox__:%' AND COALESCE(c.channel, 'livechat') = 'livechat'`,
};

export interface ArchiveFilters {
  company?: string; from?: string; to?: string; category?: string; channel?: string; q?: string;
  /** Agents: own + teammates' + team brands' chats (agentTeamScopeSql). */ agentId?: number | null;
  /** The Agent filter (owner 2026-10-26): chats this agent handled — assigned
   *  to them, or with a reply they sent (replies carry the profile name or the
   *  login name: Angel's are signed "Aniya"). */ agent?: number | null;
  /** AI CS review mark (owner 2026-10-23): error / not_error / unreviewed. */ aiReview?: string;
  offset?: number;
}
export interface ArchiveRow {
  conversationId: number; customer: string; brand: string | null; channel: string; device: string | null;
  categories: string[]; startedAt: string; endedAt: string; lastText: string | null; agentName: string | null;
  handedOff: boolean; archivedBy: string | null;
  aiReview: 'error' | 'not_error' | null;
}
const DAY = /^\d{4}-\d{2}-\d{2}$/;
export const ARCHIVE_PAGE = 50;

export async function listArchive(market: string, f: ArchiveFilters): Promise<{ rows: ArchiveRow[]; total: number; agents: Array<{ id: number; name: string }> }> {
  const conn = await db();
  const vals: unknown[] = [market.toUpperCase()];
  const where: string[] = [];
  const p = (v: unknown) => { vals.push(v); return `$${vals.length}`; };

  // Dates are whole Asia/Manila days on when the chat started — the list is in
  // start-time order (owner 2026-10-25: end-time order looked shuffled).
  if (f.from && DAY.test(f.from)) where.push(`c.created_at >= (${p(f.from)}::date)::timestamp AT TIME ZONE '${reportTz()}'`);
  if (f.to && DAY.test(f.to)) where.push(`c.created_at < (${p(f.to)}::date + 1)::timestamp AT TIME ZONE '${reportTz()}'`);
  if (f.company?.trim()) where.push(`lower(conv_brand(c.brand_id, c.livechat_chat_id)) = lower(${p(f.company.trim())})`);
  const cat = f.category ? ARCHIVE_CATEGORIES[f.category] : undefined;
  if (cat) where.push(`EXISTS (SELECT 1 FROM messages im WHERE im.conversation_id = c.id AND im.role = 'customer' AND im.intent = ANY(${p(cat.intents)}::text[]))`);
  if (f.channel && f.channel in CHANNEL_SQL) where.push(`(${CHANNEL_SQL[f.channel as ArchiveChannel]})`);
  if (f.q?.trim()) where.push(searchSql(p(likeParam(f.q))));
  // Agents: their own, their teammates' and their team's brands' chats (team.ts).
  if (f.agentId != null) where.push(agentTeamScopeSql('c', p(f.agentId)));
  if (f.agent != null && Number.isInteger(f.agent) && f.agent > 0) {
    const a = p(f.agent);
    where.push(`(c.assigned_agent_id = ${a} OR EXISTS (SELECT 1 FROM messages am WHERE am.conversation_id = c.id AND am.role = 'agent'
                 AND am.author_name IN (SELECT ta.name FROM team_agents ta WHERE ta.id = ${a}
                                        UNION SELECT u.username FROM team_agents ta JOIN admin_users u ON u.id = ta.admin_user_id WHERE ta.id = ${a})))`);
  }
  if (f.aiReview === 'error' || f.aiReview === 'not_error') where.push(`EXISTS (SELECT 1 FROM ai_reviews ar WHERE ar.conversation_id = c.id AND ar.verdict = ${p(f.aiReview)})`);
  else if (f.aiReview === 'unreviewed') where.push(`NOT EXISTS (SELECT 1 FROM ai_reviews ar WHERE ar.conversation_id = c.id)`);

  const base = `
      FROM conversations c
      CROSS JOIN LATERAL (SELECT COALESCE((SELECT max(m.created_at) FROM messages m WHERE m.conversation_id = c.id), c.created_at) AS at) la
     WHERE c.market_id = (SELECT id FROM markets WHERE code = $1)
       -- A search also finds chats not archived yet (JavaFX QA ADM-007, 2026-12-08:
       -- today's chat was not found by the customer's name / email).
       AND (${f.q?.trim() ? 'TRUE' : 'c.archived_at IS NOT NULL AND c.archived_at >= la.at'})
       ${where.map((w) => `AND ${w}`).join('\n       ')}`;
  const total = (await conn.query<{ n: number }>(`SELECT count(*)::int n ${base}`, vals)).rows[0]?.n ?? 0;
  const offset = Math.max(0, Math.floor(f.offset ?? 0));
  const { rows } = await conn.query<{
    id: number; customer: string; brand: string | null; chat_id: string; channel: string; client_info: ClientInfo | null;
    intents: string[] | null; started_at: string; ended_at: string; last_text: string | null; agent_name: string | null;
    handed_off: boolean; archived_by: string | null; state: string; ai_review: 'error' | 'not_error' | null;
  } & EndRow>(
    `SELECT c.id, conv_customer_name(c.member_username, c.stated_username, conv_brand(c.brand_id, c.livechat_chat_id)) customer,
            conv_brand(c.brand_id, c.livechat_chat_id) brand, c.livechat_chat_id chat_id, COALESCE(c.channel, 'livechat') channel, c.client_info,
            (SELECT array_agg(DISTINCT im.intent) FROM messages im WHERE im.conversation_id = c.id AND im.role = 'customer' AND im.intent IS NOT NULL) intents,
            to_char(c.created_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS"Z"') started_at,
            to_char(COALESCE(c.closed_at, la.at) AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS"Z"') ended_at,
            (SELECT m.text FROM messages m WHERE m.conversation_id = c.id ORDER BY m.created_at DESC, m.id DESC LIMIT 1) last_text,
            COALESCE((SELECT ta.name FROM team_agents ta WHERE ta.id = c.assigned_agent_id),
                     (SELECT am.author_name FROM messages am WHERE am.conversation_id = c.id AND am.role = 'agent' AND am.author_name IS NOT NULL ORDER BY am.id DESC LIMIT 1)) agent_name,
            EXISTS (SELECT 1 FROM handoff_audit h WHERE h.conversation_id = c.id) handed_off,
            (SELECT ar.verdict FROM ai_reviews ar WHERE ar.conversation_id = c.id) ai_review,
            c.state, ${END_COLS}
     ${base}
     ORDER BY c.created_at DESC, c.id DESC
     LIMIT ${ARCHIVE_PAGE} OFFSET ${offset}`,
    vals,
  );
  const idle = await idleMinutes(market);
  // The Agent filter's choices: the market's agents, by name.
  const agents = (await conn.query<{ id: number; name: string }>(
    'SELECT id, name FROM team_agents WHERE market_id = (SELECT id FROM markets WHERE code = $1) ORDER BY lower(name)', [market.toUpperCase()])).rows;
  return {
    total, agents,
    rows: rows.map((r) => {
      const web = r.chat_id.startsWith('__sandbox__:');
      return {
        conversationId: r.id, customer: r.customer, brand: r.brand,
        channel: web ? 'web chat' : r.channel === 'telegram' ? 'Telegram' : r.channel === 'line' ? 'LINE' : r.channel === 'whatsapp' ? 'WhatsApp' : 'LiveChat',
        device: web ? (clientLabel(r.client_info) ?? 'Desktop') : null,
        categories: categoriesForIntents(r.intents ?? []),
        startedAt: r.started_at, endedAt: r.ended_at, lastText: r.last_text, agentName: r.agent_name,
        handedOff: r.handed_off, archivedBy: r.archived_by, aiReview: r.ai_review,
        // Archive rows are ended by definition, even if state was never closed.
        ended: chatEndLine({ ...r, closed: true }, idle),
      };
    }),
  };
}
