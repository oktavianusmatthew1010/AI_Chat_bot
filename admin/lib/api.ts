'use client';
import './report-tz';

// The console's active market (owner request 2026-10-20: switch market at the
// top → dashboard, traffic, archive, reports all follow). A live ES binding:
// every api call below reads it at call time, so setActiveMarket() redirects
// them all; page.tsx remounts the views (key={market}) so each refetches.
// DEFAULT_MARKET = the market this server answers chats for.
// Campaign menu (owner 2026-12-03) — src/admin/campaigns-api.ts
export type CampaignType = 'claim' | 'spin' | 'checkin' | 'quiz';
export type GameStyle = 'wheel' | 'slot' | 'box' | 'scratch' | 'angpao' | 'circuit' | 'fishing';
export type CircuitDifficulty = 'mudah' | 'sedang' | 'sulit';
export interface SpinPrize { key: string; label: string; weight: number; stock: number | null; points: number; reward: 'voucher' | 'manual' | 'none' }
export interface CheckinDay { day: number; label: string; points: number; reward: 'voucher' | 'manual' | 'none' }
export interface QuizQuestion { q: string; options: string[]; answer: number }
export interface CampaignConfig { game?: GameStyle; difficulty?: CircuitDifficulty; prizes?: SpinPrize[]; streakDays?: number; days?: CheckinDay[]; questions?: QuizQuestion[]; passScore?: number; pointsPerCorrect?: number }
export interface Campaign {
  id: number; companyId: number | null; company?: string | null; name: string; type: CampaignType; keyword: string | null; description: string; terms: string;
  startsAt: string | null; endsAt: string | null; status: 'draft' | 'active' | 'paused' | 'ended'; rewardMode: 'voucher' | 'manual' | 'none'; rewardLabel: string;
  perCustomerLimit: number; limitPeriod: 'once' | 'day' | 'week'; totalQuota: number | null; requireUsername: boolean; points: number; config: CampaignConfig;
  offerInChat: boolean; timezone: string; voucherAuto?: boolean; voucherPrefix?: string | null; voucherValidDays?: number; claims?: number; pending?: number; players?: number; vouchersFree?: number; vouchersTotal?: number;
}
export interface CampaignClaim { id: number; campaignId: number; campaign: string; conversationId: number | null; customerKey: string; channel: string | null; username: string | null; prizeLabel: string | null; voucherCode: string | null; points: number; status: string; reviewedBy: string | null; reviewNote: string | null; createdAt: string; reviewedAt: string | null }
export interface CampaignPlayer { customerKey: string; displayName: string | null; points: number; level: string; streak: number; bestStreak: number; lastCheckin: string | null; claims: number; optOut: boolean; rgOverride: boolean; conversationId: number | null }
export interface CampaignCustomer { links?: Array<{ contact: string; method: string }>; customerKey: string; contact: string; channels: string[]; displayName: string | null; username: string | null; campaigns: string[]; plays: number; wins: number; pending: number; lost: number; prizes: string[]; points: number; level: string; optOut: boolean; firstAt: string; lastAt: string; conversationId: number | null }
export type CustomerFilter = { campaignId?: number; channel?: string; q?: string; result?: string; sort?: string };
export type BroadcastSenderPick = { channel: 'whatsapp'; numberId: number } | { channel: 'telegram'; brandId: number };
export interface VoucherInfo { id: number; code: string; state: 'aktif' | 'dipakai' | 'kedaluwarsa' | 'belum dibagikan'; source: string; prize: string | null; auto: boolean; campaignId: number | null; rewardId: number | null; customerKey: string | null; conversationId: number | null; issuedAt: string | null; expiresAt: string | null; usedAt: string | null; usedBy: string | null; usedNote: string | null }
export interface PointReward { id: number; companyId: number | null; name: string; description: string; cost: number; rewardMode: 'voucher' | 'manual'; stock: number | null; voucherPrefix: string | null; voucherValidDays: number; active: boolean; sort: number; redeemed?: number; pending?: number }
export interface PointRedemption { id: number; reward: string; rewardMode: string; customerKey: string; conversationId: number | null; cost: number; voucherCode: string | null; status: string; reviewedBy: string | null; reviewNote: string | null; createdAt: string }
export interface CampaignBroadcast { id: number; campaignId: number | null; campaign: string | null; channel: 'whatsapp' | 'telegram'; numberId: number | null; brandId: number | null; company: string | null; numberLabel: string | null; me: string | null; message: string; audienceDays: number; status: string; total: number; sent: number; failed: number; skipped: number; lastError: string | null; createdBy: string | null; createdAt: string; finishedAt: string | null }
export interface WhatsAppNumber { id: number; label: string | null; enabled: boolean; status: string | null; me: string | null; error?: string }
export interface CompanyWhatsApp { id: number; name: string; numbers: WhatsAppNumber[] }
export const DEFAULT_MARKET = 'PH';
export let MARKET = DEFAULT_MARKET;
const ACTIVE_KEY = 'aics.activeMarket';
export function setActiveMarket(code: string): void {
  MARKET = code;
  try { localStorage.setItem(ACTIVE_KEY, code); } catch { /* storage blocked */ }
}
export function savedActiveMarket(): string | null {
  try { return localStorage.getItem(ACTIVE_KEY); } catch { return null; }
}

async function jget<T>(path: string): Promise<T> {
  const r = await fetch(path, { cache: 'no-store' });
  // JavaFX QA ADM-032: keep the server's own reason (e.g. "no agent profile
  // in this market") instead of only "<path> 403" — screens show err.message.
  if (!r.ok) {
    const reason = await r.json().then((b: { reason?: unknown }) => (typeof b?.reason === 'string' ? b.reason : null)).catch(() => null);
    throw new Error(reason ?? `${path} ${r.status}`);
  }
  return r.json() as Promise<T>;
}
// Same GET already in flight → share it. One live push makes the Traffic
// list, the waiting chime and the new-chat alerts all refetch /traffic at
// the same moment; this keeps that to one request per tab.
const inflight = new Map<string, Promise<unknown>>();
function jgetShared<T>(path: string): Promise<T> {
  let p = inflight.get(path) as Promise<T> | undefined;
  if (!p) {
    p = jget<T>(path).finally(() => inflight.delete(path));
    inflight.set(path, p);
  }
  return p;
}
async function jsend<T>(path: string, method: string, body?: unknown): Promise<T> {
  // Fastify's default JSON parser rejects a request that carries a
  // content-type: application/json header but no body at all (400
  // FST_ERR_CTP_EMPTY_JSON_BODY) — so only send that header when there's
  // actually a JSON body to go with it.
  const r = await fetch(path, body !== undefined
    ? { method, headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) }
    : { method });
  return r.json() as Promise<T>;
}

export interface KnowledgeReviewVersion {
  kind: string; title: string; answer: string; number: number; status: string; actor: string; at: string;
}
export interface KnowledgeReviewItem {
  id: string; revision: number;
  document: { current: KnowledgeReviewVersion; published: KnowledgeReviewVersion | null; history: KnowledgeReviewVersion[];
    events: Array<{ action: string; actor: string; at: string }> };
}

export type Role = 'owner' | 'manager' | 'viewer' | 'agent';
export interface TicketForm {
  username: string | null; brand: string | null; brands: string[]; lang: string; channel: string | null; chatOpen: boolean;
  queryTypes: Array<{ key: string; label: string; dept: string }>; departments: Array<{ code: string; name: string }>; gateways: string[]; levels: string[];
  images: Array<{ messageId: number; index: number; filename: string; at: string; preview: string | null }>;
  existing: Array<{ ticketRef: string; queryType: string }>;
}
export type SupportTicketStatus = 'open' | 'in_progress' | 'resolved' | 'closed';
export type SupportTicketPriority = 'low' | 'normal' | 'high' | 'urgent';
export type BusinessDay = 'mon' | 'tue' | 'wed' | 'thu' | 'fri' | 'sat' | 'sun';
export interface BusinessHours {
  holidays?: string[];
  aiOutsideHours?: boolean;
  enabled: boolean; timezone: string;
  days: Partial<Record<BusinessDay, { open: string; close: string } | null>>;
  message?: string | null;
}
export interface SupportTicketMeta {
  local: boolean;
  sla: Record<SupportTicketPriority, number>;
  groups: Array<{ id: number; name: string }>;
  agents: Array<{ id: number; name: string; groupIds: number[] }>;
  categories: string[]; priorities: SupportTicketPriority[]; statuses: SupportTicketStatus[];
}
export interface SupportTicketRow {
  id: number; ref: string; conversationId: number | null; title: string; category: string; priority: SupportTicketPriority;
  description: string; customer: string | null; groupId: number | null; groupName: string | null;
  assigneeId: number | null; assigneeName: string | null; status: SupportTicketStatus; createdBy: string;
  createdAt: string; updatedAt: string; resolvedAt: string | null; fileCount: number;
  dueAt: string | null; overdue: boolean; notifyCustomer: boolean; commentCount: number;
}
export interface SupportTicketDetail extends SupportTicketRow {
  canChange: boolean;
  canComment: boolean;
  files: Array<{ id: number; name: string; mime: string; size: number }>;
  comments: Array<{ id: number; author: string; body: string; createdAt: string; files: Array<{ id: number; name: string; mime: string; size: number }> }>;
  events: Array<{ actor: string; kind: string; from: string | null; to: string | null; at: string }>;
}
export interface KnowledgeChunk {
  id: number;
  heading: string | null;
  text: string;
  category: string | null;
  company: string | null;
  createdAt: string;
}
export const api = {
  me: () => jget<{ ok: boolean; user?: string; role?: Role; roleName?: string; menus?: Record<MenuId, AccessLevel>; actions?: Record<ActionId, boolean>; agent?: TeamAgent | null; canReviewAi?: boolean; markets?: string[] | null; agentMarkets?: string[] }>('/admin/api/me'),
  // RBAC (owner 2026-12-05): roles with per-menu access + per-user overrides.
  roles: () => jget<{ ok: boolean; roles: AdminRole[]; menus: Array<{ id: MenuId; label: string; group: string }>; actions: Array<{ id: ActionId; label: string }>; system: Record<Role, { menus: Record<MenuId, AccessLevel>; actions: Record<ActionId, boolean> }> }>('/admin/api/roles'),
  saveRole: (r: { id?: number; name: string; baseRole: Role; menus: Record<string, AccessLevel>; actions: Record<string, boolean> }) =>
    jsend<{ ok: boolean; reason?: string; id?: number }>(r.id ? `/admin/api/roles/${r.id}` : '/admin/api/roles', r.id ? 'PUT' : 'POST', r),
  deleteRole: (id: number) => jsend<{ ok: boolean; reason?: string }>(`/admin/api/roles/${id}`, 'DELETE'),
  // AI CS error review (owner 2026-10-23): Leader and above mark a chat's AI handling.
  setAiReview: (id: number, body: { verdict: 'error' | 'not_error'; category?: string | null; note?: string | null; issue?: string | null; improvement?: string | null }) =>
    jsend<{ ok: boolean; reason?: string; review?: AiReview }>(`/admin/api/markets/${MARKET}/conversation/${id}/ai-review`, 'PUT', body),
  aiReviewQueue: (from: string, to: string, after?: number) =>
    jget<{ ok: boolean; reason?: string; from: string; to: string; samplePct?: number; pending: number; next: { conversationId: number; brand: string | null; customer: string; closedAt: string } | null; daily?: AiReviewDay[] }>(
      `/admin/api/markets/${MARKET}/ai-review/queue?from=${from}&to=${to}${after ? `&after=${after}` : ''}`),
  clearAiReview: (id: number) => jsend<{ ok: boolean; reason?: string }>(`/admin/api/markets/${MARKET}/conversation/${id}/ai-review`, 'DELETE'),
  aiErrorRate: (range: string, f: { from?: string; to?: string; company?: string } = {}) =>
    jget<{ ok: boolean; totals: AiErrorTotals }>(`/admin/api/markets/${MARKET}/reports/ai-error-rate?${new URLSearchParams({ range, ...Object.fromEntries(Object.entries(f).filter(([, v]) => v)) as Record<string, string> }).toString()}`),
  login: (user: string, password: string) => jsend<{ ok: boolean; role?: Role }>('/admin/api/login', 'POST', { user, password }),
  logout: () => jsend('/admin/api/logout', 'POST'),
  config: () => jget<{ config: Array<{ key: string; value: unknown }> }>(`/admin/api/markets/${MARKET}/config`),
  setConfig: (key: string, value: unknown) => jsend(`/admin/api/markets/${MARKET}/config/${key}`, 'PUT', { value }),
  feedbackSurvey: () => jget<{ ok: boolean; card: SurveyCard; default: SurveyCard; custom: boolean; lang: 'en' | 'id'; kind: string }>(`/admin/api/markets/${MARKET}/feedback-survey`),
  saveFeedbackSurvey: (card: SurveyCard | null) => jsend<{ ok: boolean; reason?: string; card?: SurveyCard; custom?: boolean }>(`/admin/api/markets/${MARKET}/feedback-survey`, 'PUT', card ? { card } : { reset: true }),
  reports: (range: string, f: { from?: string; to?: string; brand?: string } = {}, market = MARKET) => jget<{ ok?: boolean; reason?: string; report: any }>(`/admin/api/markets/${market}/reports?${new URLSearchParams({ range, ...Object.fromEntries(Object.entries(f).filter(([, v]) => v)) }).toString()}`),
  reportBrands: () => jget<{ ok: boolean; brands: string[] }>(`/admin/api/markets/${MARKET}/reports/brands`),
  dailySummary: (date?: string, includeTests = false, market = MARKET) => jget<{ ok: boolean; daily: DailySummary }>(`/admin/api/markets/${market}/reports/daily?${date ? `date=${date}&` : ''}includeTests=${includeTests ? 1 : 0}`),
  conversationVolume: (range: string, from?: string, to?: string, market = MARKET) =>
    jget<{ ok: boolean; data: { bucket: 'hour' | 'day'; series: Array<{ t: string; inbound: number; aiReplies: number; systemReplies: number }>; todayVsYesterday: { today: number; yesterday: number; pctChange: number | null } } }>(
      `/admin/api/markets/${market}/conversation-volume?range=${range}${range === 'custom' && from && to ? `&from=${from}&to=${to}` : ''}`,
    ),
  conversation: (id: number) => jget<{ ok: boolean; conversation: any }>(`/admin/api/markets/${MARKET}/conversation/${id}`),
  handoffs: () => jgetShared<{ ok: boolean; handoffs: HandoffRow[] }>(`/admin/api/markets/${MARKET}/handoffs`),
  sendConversationReply: (id: number, text: string) =>
    jsend<{ ok: boolean; reason?: string }>(`/admin/api/markets/${MARKET}/conversation/${id}/reply`, 'POST', { text }),
  sendConversationAttachment: async (id: number, file: File, caption?: string): Promise<{ ok: boolean; reason?: string }> => {
    const fd = new FormData();
    // Fields before the file: the server reads multipart parts in order.
    if (caption?.trim()) fd.append('caption', caption.trim());
    fd.append('file', file, file.name || 'image');
    const r = await fetch(`/admin/api/markets/${MARKET}/conversation/${id}/reply-attachment`, { method: 'POST', body: fd });
    try { return await r.json(); } catch { return { ok: false, reason: r.status === 413 ? 'file too large (max 10 MB)' : `upload failed (${r.status})` }; }
  },
  claimConversation: (id: number) =>
    jsend<{ ok: boolean; reason?: string }>(`/admin/api/markets/${MARKET}/conversation/${id}/claim`, 'POST'),
  // "✨ Saran AI" (owner 2026-12-07): a KB-grounded draft for the agent — never sent by itself.
  suggestReply: async (id: number) => {
    const r = await fetch(`/admin/api/markets/${MARKET}/conversation/${id}/suggest-reply`, { method: 'POST' });
    const j = await r.json().catch(() => ({ ok: false, reason: `HTTP ${r.status}` }));
    return j as { ok: boolean; reason?: string; suggestion?: string | null; sources?: string[] };
  },
  translateReply: (id: number, text: string, target: 'tl' | 'en' = 'tl') =>
    jsend<{ ok: boolean; reason?: string; text?: string | null }>(`/admin/api/markets/${MARKET}/conversation/${id}/translate-reply`, 'POST', { text, target }),
  translateMessages: (id: number, messageIds: number[], mode: 'en' | 'tl' | 'auto') =>
    jsend<{ ok: boolean; reason?: string; translations?: Array<{ id: number; sourceLang: string; targetLang: string | null; text: string | null }> }>(`/admin/api/markets/${MARKET}/conversation/${id}/translate`, 'POST', { messageIds, mode }),
  closeConversation: (id: number) =>
    jsend<{ ok: boolean; reason?: string }>(`/admin/api/markets/${MARKET}/conversation/${id}/close`, 'POST'),
  resumeBot: (id: number) =>
    jsend<{ ok: boolean; reason?: string }>(`/admin/api/markets/${MARKET}/conversation/${id}/resume-bot`, 'POST'),
  health: (market = MARKET) => jget<{ health: any }>(`/admin/api/markets/${market}/health`),
  traffic: (q?: string, archived = false, from?: string, to?: string) => {
    const p = new URLSearchParams();
    if (q?.trim()) p.set('q', q.trim());
    if (archived) p.set('archived', '1');
    if (from) p.set('from', from);
    if (to) p.set('to', to);
    const qs = p.toString();
    return jgetShared<{ ok: boolean; traffic: TrafficRow[] }>(`/admin/api/markets/${MARKET}/traffic${qs ? `?${qs}` : ''}`);
  },
  archive: (f: ArchiveQuery) => {
    const p = new URLSearchParams();
    for (const [k, v] of Object.entries(f)) if (v !== undefined && v !== '' && v !== null) p.set(k, String(v));
    return jget<{ ok: boolean; rows: ArchiveRow[]; total: number; pageSize: number; categories: Array<{ id: string; label: string }>; agents?: Array<{ id: number; name: string }> }>(`/admin/api/markets/${MARKET}/archive?${p.toString()}`);
  },
  // Reopen an ended chat for follow-up (owner request 2026-10-07).
  reopenConversation: (id: number) => jsend<{ ok: boolean; reason?: string }>(`/admin/api/markets/${MARKET}/conversation/${id}/reopen`, 'POST', {}),
  archiveConversation: (id: number, archived: boolean) =>
    jsend<{ ok: boolean; reason?: string }>(`/admin/api/markets/${MARKET}/conversation/${id}/archive`, 'POST', { archived }),
  setVisitorDetails: (id: number, d: { name: string; email: string; accountNo: string }) => jsend<{ ok: boolean; reason?: string }>(`/admin/api/markets/${MARKET}/conversation/${id}/visitor`, 'PUT', d),
  changeOwnPassword: (current: string, next: string) => jsend<{ ok: boolean; reason?: string }>('/admin/api/me/password', 'POST', { current, next }),
  setMemberUsername: (id: number, username: string) => jsend<{ ok: boolean; reason?: string; username?: string | null }>(`/admin/api/markets/${MARKET}/conversation/${id}/member-username`, 'PUT', { username }),
  // Leads (owner 2026-11-17, src/admin/leads.ts).
  leads: (opts: { status?: string; q?: string; conversationId?: number } = {}) => {
    const qs = new URLSearchParams();
    if (opts.status) qs.set('status', opts.status);
    if (opts.q?.trim()) qs.set('q', opts.q.trim());
    if (opts.conversationId) qs.set('conversationId', String(opts.conversationId));
    return jget<{ ok: boolean; leads: Lead[] }>(`/admin/api/markets/${MARKET}/leads${qs.toString() ? `?${qs}` : ''}`);
  },
  leadsCsvUrl: (opts: { status?: string; q?: string } = {}) => {
    const qs = new URLSearchParams();
    if (opts.status) qs.set('status', opts.status);
    if (opts.q?.trim()) qs.set('q', opts.q.trim());
    return `/admin/api/markets/${MARKET}/leads.csv${qs.toString() ? `?${qs}` : ''}`;
  },
  createLead: (body: Partial<Pick<Lead, 'name' | 'phone' | 'email' | 'interest' | 'notes' | 'status'>> & { conversationId?: number }) =>
    jsend<{ ok: boolean; reason?: string; lead?: Lead }>(`/admin/api/markets/${MARKET}/leads`, 'POST', body),
  updateLead: (id: number, patch: Partial<Pick<Lead, 'name' | 'phone' | 'email' | 'interest' | 'notes' | 'status'>>) =>
    jsend<{ ok: boolean; reason?: string; lead?: Lead }>(`/admin/api/markets/${MARKET}/leads/${id}`, 'PATCH', patch),
  leadSuggest: (convId: number) =>
    jget<{ ok: boolean; suggestion: { name: string | null; phone: string | null; email: string | null; company: string | null; notes?: string | null } }>(`/admin/api/markets/${MARKET}/conversations/${convId}/lead-suggest`),
  contacts: (q?: string) => jget<{ ok: boolean; contacts: Array<{ username: string; brands: string[]; chats: number; lastAt: string; lastConversationId: number; recorded: boolean }> }>(`/admin/api/markets/${MARKET}/contacts${q?.trim() ? `?q=${encodeURIComponent(q.trim())}` : ''}`),
  contactChats: (username: string) => jget<{ ok: boolean; chats: Array<{ conversationId: number; brand: string | null; channel: string; startedAt: string; closed: boolean; lastText: string | null; agentName: string | null }> }>(`/admin/api/markets/${MARKET}/contacts/${encodeURIComponent(username)}/chats`),
  sneakPeek: (id: number) => jget<{ ok: boolean; draft: { text: string; at: string } | null; lastCustomerAt?: string | null }>(`/admin/api/markets/${MARKET}/conversation/${id}/sneak-peek`),
  agentsOnline: () => jget<{ ok: boolean; online: number; accepting: number; notAccepting: number; freeSlots: number; total: number; agents: Array<{ id: number; name: string; status: string; openChats: number; cap: number; groups: string[]; avatarUrl: string | null }> }>(`/admin/api/markets/${MARKET}/team/online`),
  aiTickets: (p: { from: string; to: string; q?: string }) => jget<{ ok: boolean; reason?: string; from: string; to: string; tickets: Array<{ ticketRef: string; url: string; createdAt: string; conversationId: number | null; customer: string | null; username: string | null; brand: string | null; channel: string | null; transactionId: string | null; reused: boolean; chatState: string | null; queryType: string; mwdState: string | null; amount: number | null; receiptAmount: number | null; mwdNote: string | null; closeNotify: string | null; raisedBy: string | null; test?: boolean; live: { status: string | null; department: string | null; departmentName: string | null; assignees: string[]; updatedAt: string | null; commentCount: number; lastComment: { author: string; body: string; at: string } | null } | null }> }>(`/admin/api/markets/${MARKET}/tickets?${new URLSearchParams(Object.entries(p).filter(([, v]) => v) as [string, string][]).toString()}`),
  // Staging: set a TEST ticket's status (owner 2026-10-13).
  setTestTicketStatus: async (ref: string, status: string) => {
    const r = await fetch(`/admin/api/markets/${MARKET}/tickets/${encodeURIComponent(ref)}/test-status`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ status }) });
    return r.json().catch(() => ({ ok: false, reason: `HTTP ${r.status}` })) as Promise<{ ok: boolean; reason?: string }>;
  },
  // Ticket detail + comments inside AICS (owner request 2026-10-07).
  ticketDetail: async (ref: string) => {
    const r = await fetch(`/admin/api/markets/${MARKET}/tickets/${encodeURIComponent(ref)}`, { cache: 'no-store' });
    return r.json() as Promise<{ ok: boolean; reason?: string; url?: string; conversationId?: number | null; queryType?: string; canComment?: boolean; ticket?: TicketFull }>;
  },
  ticketFileUrl: (ref: string, path: string) => `/admin/api/markets/${MARKET}/tickets/${encodeURIComponent(ref)}/file?path=${encodeURIComponent(path)}`,
  ticketComment: async (ref: string, body: string, parentId: number | null, files: File[]) => {
    const fd = new FormData();
    fd.append('body', body);
    if (parentId) fd.append('parentId', String(parentId));
    files.forEach((f) => fd.append('file', f, f.name));
    const r = await fetch(`/admin/api/markets/${MARKET}/tickets/${encodeURIComponent(ref)}/comments`, { method: 'POST', body: fd });
    return r.json().catch(() => ({ ok: false, reason: `HTTP ${r.status}` })) as Promise<{ ok: boolean; reason?: string }>;
  },
  // "Create ticket" from a chat (2026-10-12, ticketing-integration.md §6d).
  ticketForm: async (id: number) => {
    const r = await fetch(`/admin/api/markets/${MARKET}/conversation/${id}/ticket-form`);
    const j = await r.json().catch(() => ({ ok: false }));
    return { status: r.status, ...j } as { status: number; ok: boolean; reason?: string; form?: TicketForm };
  },
  // The member's BO deposits / withdrawals for a DP / WD ticket (owner 2026-10-20).
  ticketBo: (id: number, p: { username: string; brand: string; queryType: string }) =>
    jget<{ ok: boolean; kind: 'deposit' | 'withdraw' | null; rows: Array<{ orderRef: string; status: string; amount: number | null; requestedAt: string; gateway: string | null; provider: string | null; method: string | null }>; suggested: string | null; level?: string | null; message?: string; notFound?: boolean }>(
      `/admin/api/markets/${MARKET}/conversation/${id}/ticket-bo?${new URLSearchParams(p).toString()}`),
  createChatTicket: async (id: number, ticket: Record<string, unknown>, files: File[]) => {
    const fd = new FormData();
    fd.append('ticket', JSON.stringify(ticket));
    files.forEach((f) => fd.append('file', f, f.name));
    const r = await fetch(`/admin/api/markets/${MARKET}/conversation/${id}/tickets`, { method: 'POST', body: fd });
    return r.json().catch(() => ({ ok: false, reason: `HTTP ${r.status}` })) as Promise<{ ok: boolean; reason?: string; existing?: string; ref?: string; notified?: boolean; notifyError?: string }>;
  },
  // Local support tickets (owner 2026-12-06) — src/admin/support-tickets-api.ts.
  supportTicketMeta: () => jget<SupportTicketMeta & { ok: boolean }>(`/admin/api/markets/${MARKET}/support-tickets/meta`),
  supportTicketPrefill: async (conversationId: number) => {
    const r = await fetch(`/admin/api/markets/${MARKET}/support-tickets/prefill/${conversationId}`, { cache: 'no-store' });
    return r.json() as Promise<{ ok: boolean; reason?: string; customer?: string | null; images?: TicketForm['images'] }>;
  },
  supportTickets: (p: { status?: string; groupId?: number; mine?: boolean; q?: string; conversationId?: number; overdue?: boolean } = {}) => {
    const qs = new URLSearchParams();
    if (p.overdue) qs.set('overdue', '1');
    if (p.status) qs.set('status', p.status);
    if (p.groupId) qs.set('groupId', String(p.groupId));
    if (p.mine) qs.set('mine', '1');
    if (p.q) qs.set('q', p.q);
    if (p.conversationId) qs.set('conversationId', String(p.conversationId));
    return jget<{ ok: boolean; tickets: SupportTicketRow[] }>(`/admin/api/markets/${MARKET}/support-tickets?${qs.toString()}`);
  },
  supportTicket: async (ref: string) => {
    const r = await fetch(`/admin/api/markets/${MARKET}/support-tickets/${encodeURIComponent(ref)}`, { cache: 'no-store' });
    return r.json() as Promise<{ ok: boolean; reason?: string; ticket?: SupportTicketDetail }>;
  },
  supportTicketFileUrl: (ref: string, fileId: number) => `/admin/api/markets/${MARKET}/support-tickets/${encodeURIComponent(ref)}/files/${fileId}`,
  createSupportTicket: async (ticket: Record<string, unknown>, files: File[]) => {
    const fd = new FormData();
    fd.append('ticket', JSON.stringify(ticket));
    for (const f of files) fd.append('file', f, f.name);
    const r = await fetch(`/admin/api/markets/${MARKET}/support-tickets`, { method: 'POST', body: fd });
    return r.json() as Promise<{ ok: boolean; reason?: string; ref?: string; notified?: boolean; notifyError?: string }>;
  },
  supportTicketComment: async (ref: string, body: string, files: File[]) => {
    const fd = new FormData();
    fd.append('comment', JSON.stringify({ body }));
    for (const f of files) fd.append('file', f, f.name);
    const r = await fetch(`/admin/api/markets/${MARKET}/support-tickets/${encodeURIComponent(ref)}/comments`, { method: 'POST', body: fd });
    return r.json() as Promise<{ ok: boolean; reason?: string }>;
  },
  saveSupportTicketSla: async (sla: Record<SupportTicketPriority, number>) => {
    const r = await fetch(`/admin/api/markets/${MARKET}/support-tickets/sla`, { method: 'PUT', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(sla) });
    return r.json() as Promise<{ ok: boolean; reason?: string; sla?: Record<SupportTicketPriority, number> }>;
  },
  // Business hours (owner 2026-12-07) — market schedule and a brand's own.
  businessHours: () => jget<{ ok: boolean; hours: BusinessHours | null; openNow: boolean; summary: string | null }>(`/admin/api/markets/${MARKET}/business-hours`),
  saveBusinessHours: async (hours: BusinessHours) => {
    const r = await fetch(`/admin/api/markets/${MARKET}/business-hours`, { method: 'PUT', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(hours) });
    return r.json() as Promise<{ ok: boolean; reason?: string; hours?: BusinessHours; openNow?: boolean; summary?: string }>;
  },
  companyBusinessHours: (name: string) => jget<{ ok: boolean; inherit: boolean; hours: BusinessHours | null }>(`/admin/api/markets/${MARKET}/companies/${encodeURIComponent(name)}/business-hours`),
  saveCompanyBusinessHours: async (name: string, body: { inherit: true } | { hours: BusinessHours }) => {
    const r = await fetch(`/admin/api/markets/${MARKET}/companies/${encodeURIComponent(name)}/business-hours`, { method: 'PUT', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
    return r.json() as Promise<{ ok: boolean; reason?: string }>;
  },
  updateSupportTicket: async (ref: string, body: { status?: string; assigneeId?: number | null; groupId?: number; priority?: string }) => {
    const r = await fetch(`/admin/api/markets/${MARKET}/support-tickets/${encodeURIComponent(ref)}`, { method: 'PATCH', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
    return r.json() as Promise<{ ok: boolean; reason?: string; notified?: boolean; notifyError?: string }>;
  },
  conversationTickets: (id: number) => jget<{ ok: boolean; tickets: Array<{ ticketRef: string; url: string; createdAt: string; status: string | null; test?: boolean }> }>(`/admin/api/markets/${MARKET}/conversation/${id}/tickets`),
  agentHeartbeat: (visible: boolean, lastInputAt: string, source: 'system' | 'page' = 'page', detect?: 'granted' | 'prompt' | 'denied' | 'unsupported') => jsend<{ ok: boolean }>(`/admin/api/markets/${MARKET}/agent/heartbeat`, 'POST', { visible, lastInputAt, source, detect }),
  agentLogBoard: () => jget<{ ok: boolean; thresholdMin: number; alertsEnabled: boolean; agents: Array<{ agentId: number; name: string; login: string | null; avatarUrl: string | null; loggedIn: boolean; online: boolean; pageVisible: boolean | null; lastActiveAt: string | null; idleMinutes: number | null; idle: boolean; idlePaused: boolean; activitySource: 'system' | 'page' | null; detectState: 'granted' | 'prompt' | 'denied' | 'unsupported' | null; status: string; openChats: number; cap: number; lastEventAt: string | null }> }>(`/admin/api/markets/${MARKET}/agent-log/board`),
  agentLogEvents: (p: { from: string; to: string; agentId?: number | null; event?: string | null }) => jget<{ ok: boolean; reason?: string; events: Array<{ id: string; at: string; agentId: number; agent: string; event: string; detail: Record<string, any> }> }>(`/admin/api/markets/${MARKET}/agent-log/events?${new URLSearchParams(Object.entries({ from: p.from, to: p.to, agentId: p.agentId ? String(p.agentId) : '', event: p.event ?? '' }).filter(([, v]) => v)).toString()}`),
  handoverAlerts: (sinceId: number) => jget<{ ok: boolean; lastId: number; alerts: Array<{ id: number; conversationId: number | null; from: string; to: string | null; at: string }> }>(`/admin/api/markets/${MARKET}/agent-log/handover-alerts?sinceId=${sinceId}`),
  teamChanges: () => jget<{ ok: boolean; reason?: string; changes: Array<{ id: number; at: string; actor: string; action: string; target: string; detail: string | null }> }>(`/admin/api/markets/${MARKET}/agent-log/team-changes`),
  agentLogAlerts: (sinceId: number) => jget<{ ok: boolean; lastId: number; alerts: Array<{ id: number; agent: string; at: string; idleMinutes: number; status: string }> }>(`/admin/api/markets/${MARKET}/agent-log/alerts?sinceId=${sinceId}`),
  // ReqAI TKT-0913: the logged-in CS agent's own response times.
  myResponseTimes: (from: string, to: string) => jget<{ ok: boolean; reason?: string; report: any }>(`/admin/api/markets/${MARKET}/my-response-times?from=${from}&to=${to}`),
  agentReport: (kind: 'response-times' | 'slow-chats' | 'hourly-chats' | 'hour-chats' | 'concurrency' | 'heatmap' | 'activity' | 'performance', p: { from?: string; to?: string; date?: string; who?: string; over?: string; filter?: string; hour?: string; agent?: string }) => jget<{ ok: boolean; reason?: string; report: any }>(`/admin/api/markets/${MARKET}/reports/agents/${kind}?${new URLSearchParams(Object.entries(p).filter(([, v]) => v) as [string, string][]).toString()}`),
  intentChats: (range: string, intent: string) => jget<{ ok: boolean; reason?: string; report: { range: string; intent: string; chats: Array<{ conversationId: number; firstAt: string; customer: string; brand: string | null; escalated: boolean; reason: string | null; agent: string | null; lastText: string | null }> } }>(`/admin/api/markets/${MARKET}/reports/intent-chats?${new URLSearchParams({ range, intent }).toString()}`),
  chatsReport: (from: string, to: string, q?: string) => jget<{ ok: boolean; reason?: string; report: any }>(`/admin/api/markets/${MARKET}/reports/chats?from=${from}&to=${to}${q?.trim() ? `&q=${encodeURIComponent(q.trim())}` : ''}`),
  agentEventsUrl: () => `/admin/api/markets/${MARKET}/agent-events`,
  reviewedKnowledge: () => jget<{ ok: boolean; items: KnowledgeReviewItem[] }>(`/admin/api/markets/${MARKET}/knowledge/review`),
  changeReviewedKnowledge: (body: object) => jsend<{ ok: boolean; id?: string; reason?: string; scopeWarning?: boolean }>(`/admin/api/markets/${MARKET}/knowledge/review`, 'POST', body),
  feedback: (days?: number, company?: string, rating?: string, resolved?: boolean, dates?: { from: string; to: string }) => {
    const params = new URLSearchParams();
    if (days != null) params.set('days', String(days));
    if (company) params.set('company', company);
    if (rating) params.set('rating', rating);
    if (resolved != null) params.set('resolved', String(resolved));
    if (dates) { params.set('from', dates.from); params.set('to', dates.to); }
    params.set('limit', '200');
    const qs = params.toString();
    return jget<{ ok: boolean; feedback: FeedbackRow[] }>(`/admin/api/markets/${MARKET}/feedback${qs ? `?${qs}` : ''}`);
  },
  feedbackSummary: (days?: number, dates?: { from: string; to: string }) => {
    const params = new URLSearchParams();
    if (dates) { params.set('from', dates.from); params.set('to', dates.to); }
    if (days != null) params.set('days', String(days));
    return jget<{ ok: boolean; summary: FeedbackSummary; byHandler: Record<'all' | 'cs' | 'bot', FeedbackSummary> }>(`/admin/api/markets/${MARKET}/feedback/summary?${params}`);
  },
  users: () => jget<{ users: any[] }>('/admin/api/users'),
  createUser: (username: string, password: string, role: Role, markets: string[] = [], roleId: number | null = null) => jsend<{ ok: boolean; reason?: string }>('/admin/api/users', 'POST', { username, password, role, markets, roleId }),
  updateUser: (id: number, patch: object) => jsend('/admin/api/users/' + id, 'PUT', patch),
  deleteUser: (id: number) => jsend('/admin/api/users/' + id, 'DELETE'),
  personaPreview: () => jget<{ ok: boolean; persona: string; settingsName: string; companies: Array<{ company: string; ownName: string | null; shownName: string | null; greeting: string; status?: string }> }>(`/admin/api/markets/${MARKET}/persona-preview`),
  companies: (market = MARKET) => jget<{ ok: boolean; companies: CompanyRow[] }>(`/admin/api/markets/${market}/companies`),
  brandColors: (market = MARKET) => jget<{ ok: boolean; colors: Record<string, string> }>(`/admin/api/markets/${market}/brand-colors`),
  companyBranding: (name: string, patch: { welcomeMessage?: string | null; chatAvatar?: string | null; aiName?: string | null; badgeColor?: string | null }, market = MARKET) =>
    jsend<{ ok: boolean; reason?: string }>(`/admin/api/markets/${market}/companies/${encodeURIComponent(name)}/branding`, 'PUT', patch),
  addCompany: (name: string, sourceCompany?: string, market = MARKET) =>
    jsend<{ ok: boolean; reason?: string }>(`/admin/api/markets/${market}/companies`, 'POST', { name, sourceCompany }),
  deleteCompany: (name: string, market = MARKET) => jsend<{ ok: boolean }>(`/admin/api/markets/${market}/companies/${encodeURIComponent(name)}`, 'DELETE'),
  // Market menu: list / add / rename markets (add + rename are owner-only).
  markets: () => jget<{ ok: boolean; markets: MarketRow[] }>('/admin/api/markets'),
  addMarket: (m: { code: string; name: string; defaultLang: string; businessDescription?: string; starterPack?: string }) => jsend<{ ok: boolean; reason?: string; starter?: StarterResult | null }>('/admin/api/markets', 'POST', m),
  companyWidget: (market: string, company: string) => jget<{ ok: boolean; theme: WidgetTheme; defaults: WidgetTheme; fonts: string[]; keys: ApiKeyRow[] }>(`/admin/api/markets/${market}/companies/${encodeURIComponent(company)}/widget`),
  saveCompanyWidget: (market: string, company: string, theme: WidgetTheme) => jsend<{ ok: boolean; reason?: string; theme?: WidgetTheme }>(`/admin/api/markets/${market}/companies/${encodeURIComponent(company)}/widget`, 'PUT', theme),
  createApiKey: (market: string, company: string, name: string) => jsend<{ ok: boolean; reason?: string; key?: string; row?: ApiKeyRow }>(`/admin/api/markets/${market}/companies/${encodeURIComponent(company)}/api-keys`, 'POST', { name }),
  revokeApiKey: (market: string, company: string, id: number) => jsend<{ ok: boolean; reason?: string }>(`/admin/api/markets/${market}/companies/${encodeURIComponent(company)}/api-keys/${id}`, 'DELETE'),
  shopCompanies: () => jget<{ ok: boolean; allowed?: boolean; companies: Array<{ name: string; enabled: boolean; products: number; openOrders: number }> }>(`/admin/api/markets/${MARKET}/shop`),
  shop: (company: string) => jget<{ ok: boolean; reason?: string; settings: ShopSettings; products: ShopProduct[] }>(`/admin/api/markets/${MARKET}/companies/${encodeURIComponent(company)}/shop`),
  saveShop: (company: string, patch: Partial<Omit<ShopSettings, 'sync'>> & { sync?: unknown }) => jsend<{ ok: boolean; reason?: string; settings?: ShopSettings }>(`/admin/api/markets/${MARKET}/companies/${encodeURIComponent(company)}/shop`, 'PUT', patch),
  saveProduct: (company: string, id: number | null, p: Partial<ShopProduct> & { confirmDuplicate?: boolean }) => jsend<{ ok: boolean; reason?: string; product?: ShopProduct; duplicate?: boolean; matches?: ProductMatch[] }>(`/admin/api/markets/${MARKET}/companies/${encodeURIComponent(company)}/products${id ? `/${id}` : ''}`, id ? 'PUT' : 'POST', p),
  deleteProduct: (company: string, id: number) => jsend<{ ok: boolean }>(`/admin/api/markets/${MARKET}/companies/${encodeURIComponent(company)}/products/${id}`, 'DELETE'),
  // preview → the plan only; decisions (row → 'new' | 'skip' | 'update:<id>') after the user reviewed it.
  // Fields go BEFORE the file so the server sees them with req.file().
  importProducts: async (company: string, file: File, opts: { preview?: boolean; decisions?: Record<string, ImportDecision> } = {}) => {
    const fd = new FormData();
    if (opts.preview) fd.append('preview', '1');
    if (opts.decisions) fd.append('decisions', JSON.stringify(opts.decisions));
    fd.append('file', file);
    const r = await fetch(`/admin/api/markets/${MARKET}/companies/${encodeURIComponent(company)}/products/import`, { method: 'POST', body: fd });
    return r.json() as Promise<{ ok: boolean; reason?: string; created?: number; updated?: number; skipped?: number; errors?: string[]; preview?: boolean; needsConfirm?: boolean; plan?: ImportPlanRow[] }>;
  },
  syncProducts: (company: string) => jsend<{ ok: boolean; reason?: string; created?: number; updated?: number; deactivated?: number }>(`/admin/api/markets/${MARKET}/companies/${encodeURIComponent(company)}/products/sync`, 'POST'),
  // Marketplace connectors (Shopee / Tokopedia via TikTok Shop), read-only (2026-12-09).
  marketplaceSaveCreds: (company: string, platform: string, values: Record<string, string>) => jsend<{ ok: boolean; reason?: string }>(`/admin/api/markets/${MARKET}/companies/${encodeURIComponent(company)}/marketplace/${platform}/credentials`, 'PUT', values),
  marketplaceDeleteCreds: (company: string, platform: string) => jsend<{ ok: boolean; reason?: string }>(`/admin/api/markets/${MARKET}/companies/${encodeURIComponent(company)}/marketplace/${platform}/credentials`, 'DELETE'),
  marketplaces: (company: string) => jget<{ ok: boolean; reason?: string; market?: string; platforms: MarketplacePlatform[]; connections: MarketplaceConnection[] }>(`/admin/api/markets/${MARKET}/companies/${encodeURIComponent(company)}/marketplace`),
  marketplaceConnect: (company: string, platform: string) => jsend<{ ok: boolean; reason?: string; url?: string }>(`/admin/api/markets/${MARKET}/companies/${encodeURIComponent(company)}/marketplace/${platform}/connect`, 'POST'),
  marketplaceSync: (company: string, id: number, force = false) => jsend<{ ok: boolean; reason?: string; result?: MarketplaceSyncResult }>(`/admin/api/markets/${MARKET}/companies/${encodeURIComponent(company)}/marketplace/${id}/sync`, 'POST', { force }),
  marketplaceDisconnect: (company: string, id: number) => jsend<{ ok: boolean; reason?: string }>(`/admin/api/markets/${MARKET}/companies/${encodeURIComponent(company)}/marketplace/${id}/disconnect`, 'POST'),
  orders: (status?: string, company?: string) => jget<{ ok: boolean; orders: ShopOrder[] }>(`/admin/api/markets/${MARKET}/orders?status=${encodeURIComponent(status ?? '')}&company=${encodeURIComponent(company ?? '')}`),
  setOrderStatus: (id: number, status: OrderStatus, staffNote?: string) => jsend<{ ok: boolean; reason?: string; order?: ShopOrder }>(`/admin/api/markets/${MARKET}/orders/${id}`, 'PATCH', { status, staffNote }),
  orderProofUrl: (id: number) => `/admin/api/markets/${MARKET}/orders/${id}/proof`,
  starterPacks: () => jget<{ ok: boolean; packs: Array<{ type: string; title: string; questions: number; categories: string[] }> }>('/admin/api/starter-packs'),
  applyStarterPack: (code: string, type: string) => jsend<StarterResult>(`/admin/api/markets/${code}/starter-pack`, 'POST', { type }),
  updateMarket: (code: string, patch: { name?: string; defaultLang?: string; aiMarket?: string | null; businessDescription?: string }) => jsend<{ ok: boolean; reason?: string }>(`/admin/api/markets/${code}`, 'PATCH', patch),
  // Codary browser (read-only view onto Codary's own CMS)
  codarySync: (mode: 'preview' | 'apply', ids?: number[]) => jsend<{ ok: boolean; reason?: string; result?: any }>(`/admin/api/markets/${MARKET}/knowledge/codary-sync/${mode}`, 'POST', { ids: ids ?? [] }),
  codaryStatus: () => jget<{ ok: boolean; configured: boolean; inactiveCategoryIds?: number[] }>('/admin/api/codary/status'),
  // Codary content of the selected market's team only (owner 2026-11-03).
  codaryCategories: () => jget<{ ok: boolean; categories: Array<{ id: number; name: string }>; reason?: string }>(`/admin/api/codary/categories?market=${MARKET}`),
  codaryPages: (categoryId: number) => jget<{ ok: boolean; pages: Array<{ id: number; name: string }>; reason?: string }>(`/admin/api/codary/pages?category_id=${categoryId}`),
  codaryBrands: () => jget<{ ok: boolean; brands: Array<{ id: number; team_id: number; name: string }>; reason?: string }>(`/admin/api/codary/brands?market=${MARKET}`),
  codaryPageContent: (pageId: number) =>
    jget<{
      ok: boolean;
      sections: Array<{ id: number; page_id: number; name: string }>;
      subtabs: Array<{ id: number; section_id: number; name: string }>;
      variants: Array<{ id?: number; section_id: number; subtab_id: number | null; brand_id: number | null; language: string; body: string; image_path: string | null; image_url: string | null; hidden?: boolean | null }>;
      reason?: string;
    }>(`/admin/api/codary/page-content?page_id=${pageId}`),
  codarySearch: (q: string) =>
    jget<{
      ok: boolean;
      pageMatches: Array<{ id: number; name: string; category_id: number }>;
      contentMatches: Array<CodaryResponse>;
      reason?: string;
    }>(`/admin/api/codary/search?q=${encodeURIComponent(q)}&market=${MARKET}`),
  codaryFavourites: () => jget<{ ok: boolean; ids?: number[]; favourites: CodaryResponse[]; reason?: string }>(`/admin/api/codary/favourites?market=${MARKET}`),
  codaryFavourite: (variantId: number, on: boolean) => jsend<{ ok: boolean; ids?: number[]; reason?: string }>(`/admin/api/codary/favourites/${variantId}`, 'POST', { on }),
  // Knowledge upload
  knowledge: (market = MARKET) => jget<{ sources: Array<{ source: string; category: string | null; companies: string[]; chunks: number; updatedAt: string }> }>(`/admin/api/markets/${market}/knowledge`),
  knowledgeDetail: (source: string) =>
    jget<{ ok: boolean; source: string; chunks: KnowledgeChunk[] }>(`/admin/api/markets/${MARKET}/knowledge/detail?source=${encodeURIComponent(source)}`),
  webSites: () => jget<{ ok: boolean; sites: WebSite[] }>(`/admin/api/markets/${MARKET}/knowledge/web`),
  addWebSite: (b: { url: string; maxPages: number; category: string; autoRefresh: 'off' | 'weekly' }) => jsend<{ ok: boolean; reason?: string; site?: WebSite }>(`/admin/api/markets/${MARKET}/knowledge/web`, 'POST', b),
  updateWebSite: (id: number, b: { maxPages: number; category: string; autoRefresh: 'off' | 'weekly' }) => jsend<{ ok: boolean; reason?: string }>(`/admin/api/markets/${MARKET}/knowledge/web/${id}`, 'PUT', b),
  recrawlWebSite: (id: number) => jsend<{ ok: boolean; started?: boolean; reason?: string }>(`/admin/api/markets/${MARKET}/knowledge/web/${id}/crawl`, 'POST', {}),
  deleteWebSite: (id: number) => jsend<{ ok: boolean; reason?: string }>(`/admin/api/markets/${MARKET}/knowledge/web/${id}`, 'DELETE'),
  webPages: (id: number) => jget<{ ok: boolean; pages: WebPage[] }>(`/admin/api/markets/${MARKET}/knowledge/web/${id}/pages`),
  // 409 { duplicate, report } when the content already exists / the name replaces
  // a source (src/ingest/kb-dedupe.ts); re-send with confirmDuplicate after the user agrees.
  // send: true = upload anyway; { variant } = save as an answer variant next to the existing answer.
  uploadKnowledgeText: (category: string, source: string, text: string, send: KbSend = false) =>
    jsend<{ ok: boolean; ingested?: number; skipped?: number; reason?: string; duplicate?: boolean; report?: KbDupReport; source?: string }>(`/admin/api/markets/${MARKET}/knowledge`, 'POST',
      { category, source, text, confirmDuplicate: send !== false, ...(typeof send === 'object' ? { variant: send.variant } : {}) }),
  uploadKnowledgeFile: async (category: string, source: string, file: File, send: KbSend = false) => {
    const fd = new FormData();
    if (send !== false) fd.append('confirmDuplicate', '1');
    if (typeof send === 'object') { fd.append('variantLabel', send.variant.label); fd.append('variantWhen', send.variant.when ?? ''); }
    fd.append('category', category);
    fd.append('source', source || file.name);
    fd.append('file', file);
    const r = await fetch(`/admin/api/markets/${MARKET}/knowledge/upload`, { method: 'POST', body: fd });
    const raw = await r.text();
    let body: { ok?: boolean; ingested?: number; skipped?: number; source?: string; reason?: string; duplicate?: boolean; report?: KbDupReport } = {};
    try {
      body = raw ? JSON.parse(raw) : {};
    } catch {
      body = { reason: raw.slice(0, 200) || `upload failed (${r.status})` };
    }
    if (!r.ok && body.ok !== false) body.ok = false;
    if (!r.ok && !body.reason) body.reason = `upload failed (${r.status})`;
    return body as { ok: boolean; ingested?: number; skipped?: number; source?: string; reason?: string; duplicate?: boolean; report?: KbDupReport };
  },
  // Search every uploaded knowledge file of this market + duplicate groups (src/ingest/kb-search.ts).
  knowledgeSearch: (q: string) => jget<{ ok: boolean; result: KbSearchResult }>(`/admin/api/markets/${MARKET}/knowledge/search?q=${encodeURIComponent(q)}`),
  knowledgeQuestions: (source: string) => jsend<{ ok: boolean; reason?: string; questions?: Array<{ question: string; category: string | null; answer: string; chunks: number; faq: boolean }> }>(`/admin/api/markets/${MARKET}/knowledge/questions`, 'POST', { source }),
  deleteKnowledgeQuestion: (source: string, question: string) => jsend<{ ok: boolean; reason?: string; faq?: number; chunks?: number }>(`/admin/api/markets/${MARKET}/knowledge/questions/delete`, 'POST', { source, question }),
  deleteKnowledge: (source: string) => jsend<{ ok: boolean; removed?: number }>(`/admin/api/markets/${MARKET}/knowledge/delete`, 'POST', { source }),
  // Self-learning loop
  alertTest: () => jsend<{ ok: boolean; results?: Array<{ name: string; ok: boolean; error?: string }>; reason?: string }>(`/admin/api/markets/${MARKET}/alert-test`, 'POST'),
  gaps: () => jget<{ gaps: Array<{ key: string; question: string; count: number; samples: string[]; intent: string | null }> }>(`/admin/api/markets/${MARKET}/gaps`),
  kbHealth: (days = 30) =>
    jget<{ ok: boolean; health: { coveragePct: number; questionsAnswered: number; noAnswerQuestions: number; lowConfidenceAnswers: number; topMissing: Array<{ label: string; count: number }> } }>(
      `/admin/api/markets/${MARKET}/kb-health?days=${days}`,
    ),
  draftGap: (question: string, samples: string[]) => jsend<{ ok: boolean; draft?: { heading: string; answer: string }; reason?: string }>(`/admin/api/markets/${MARKET}/gaps/draft`, 'POST', { question, samples }),
  // Corrections / training loop — review AI auto-replies, teach it when one wasn't ideal
  correctionCandidates: (days: number, onlyLow: boolean, limit = 40) =>
    jget<{ ok: boolean; candidates: CorrectionCandidate[] }>(`/admin/api/markets/${MARKET}/corrections/candidates?days=${days}&low=${onlyLow ? 1 : 0}&limit=${limit}`),
  applyCorrection: (input: ApplyCorrectionInput) =>
    jsend<{ ok: boolean; applied?: string; reason?: string }>(`/admin/api/markets/${MARKET}/corrections/apply`, 'POST', input),
  corrections: () =>
    jget<{ ok: boolean; corrections: Array<{ kind: string; heading: string | null; correction: string | null; by: string | null; at: string }> }>(`/admin/api/markets/${MARKET}/corrections`),
  // AI test console — dry-run a reply (sends nothing to any customer). sessionId
  // scopes this to one browser tab's test thread, so concurrent tests don't share
  // one sandbox conversation.
  simulate: (text: string, lang: 'auto' | 'en' | 'tl', sessionId: string) =>
    jsend<{ ok: boolean; result?: SimulateResult; reason?: string }>(`/admin/api/markets/${MARKET}/simulate`, 'POST', { text, lang, sessionId }),
  clearSandbox: (sessionId: string) =>
    jsend<{ ok: boolean }>(`/admin/api/markets/${MARKET}/simulate/clear`, 'POST', { sessionId }),
  // Canned responses — searched/inserted from the reply box's "#" icon
  cannedResponses: (q: string, company?: string) =>
    jget<{ ok: boolean; responses: CannedResponse[]; companies: string[] }>(
      `/admin/api/markets/${MARKET}/canned-responses?q=${encodeURIComponent(q)}${company ? `&company=${encodeURIComponent(company)}` : ''}`,
    ),
  // Canned Responses page: every entry (capped at 1000 server-side).
  allCannedResponses: (q = '', company?: string) =>
    jget<{ ok: boolean; responses: CannedResponse[]; companies: string[] }>(
      `/admin/api/markets/${MARKET}/canned-responses?limit=1000&q=${encodeURIComponent(q)}${company ? `&company=${encodeURIComponent(company)}` : ''}`,
    ),
  createCannedResponse: (input: CannedResponseInput) =>
    jsend<{ ok: boolean; response?: CannedResponse; reason?: string }>(`/admin/api/markets/${MARKET}/canned-responses`, 'POST', input),
  updateCannedResponse: (id: number, patch: Partial<CannedResponseInput>) =>
    jsend<{ ok: boolean; response?: CannedResponse; reason?: string }>(`/admin/api/markets/${MARKET}/canned-responses/${id}`, 'PUT', patch),
  mergeCannedResponse: (intoId: number, fromId: number) =>
    jsend<{ ok: boolean; response?: CannedResponse; reason?: string }>(`/admin/api/markets/${MARKET}/canned-responses/${intoId}/merge`, 'POST', { fromId }),
  deleteCannedResponse: (id: number) =>
    jsend<{ ok: boolean; reason?: string }>(`/admin/api/markets/${MARKET}/canned-responses/${id}`, 'DELETE'),
  // Team > Suggested Services — topic menu per market / per brand (owner 2026-11-16)
  quickMenu: (company?: string | null) =>
    jget<{ ok: boolean; reason?: string } & Partial<QuickMenuConfig>>(`/admin/api/markets/${MARKET}/quick-menu${company ? `?company=${encodeURIComponent(company)}` : ''}`),
  saveQuickMenu: (company: string | null, tree: QuickMenuNode[]) =>
    jsend<{ ok: boolean; reason?: string }>(`/admin/api/markets/${MARKET}/quick-menu`, 'PUT', { company, tree }),
  resetQuickMenu: (company: string | null) =>
    jsend<{ ok: boolean; removed?: boolean; reason?: string }>(`/admin/api/markets/${MARKET}/quick-menu${company ? `?company=${encodeURIComponent(company)}` : ''}`, 'DELETE'),
  // Team > Chatbots — per-brand Active/Inactive/Disabled status
  teamChatbots: () => jget<{ ok: boolean; brands: TeamBrand[] }>(`/admin/api/markets/${MARKET}/team/chatbots`),
  updateTeamChatbot: (id: number, patch: { status?: BrandStatus; assignedGroupId?: number | null; telegramBotToken?: string | null; telegramWebhookUrl?: string; telegramEnabled?: boolean; force?: boolean }) =>
    jsend<{ ok: boolean; brand?: TeamBrand; reason?: string; needsConfirm?: boolean; bot?: string | null; webhookHost?: string; telegram?: { bot: string | null; replaced: string | null } }>(`/admin/api/markets/${MARKET}/team/chatbots/${id}`, 'PUT', patch),
  // Team > WhatsApp — each company's own number via WAHA (owner 2026-12-02)
  teamWhatsApp: () => jget<{ ok: boolean; wa?: { market: string; max: number; used: number; companies: CompanyWhatsApp[] }; reason?: string }>(`/admin/api/markets/${MARKET}/team/whatsapp`),
  addWhatsAppNumber: (companyId: number, label: string) => jsend<{ ok: boolean; number?: WhatsAppNumber; reason?: string }>(`/admin/api/markets/${MARKET}/team/whatsapp/companies/${companyId}/numbers`, 'POST', { label }),
  whatsAppNumber: (id: number) => jget<{ ok: boolean; number?: WhatsAppNumber }>(`/admin/api/markets/${MARKET}/team/whatsapp/numbers/${id}`),
  connectWhatsApp: (id: number) => jsend<{ ok: boolean; number?: WhatsAppNumber; reason?: string }>(`/admin/api/markets/${MARKET}/team/whatsapp/numbers/${id}/connect`, 'POST', {}),
  updateWhatsAppNumber: (id: number, patch: { enabled?: boolean; label?: string | null }) => jsend<{ ok: boolean; reason?: string }>(`/admin/api/markets/${MARKET}/team/whatsapp/numbers/${id}`, 'PUT', patch),
  removeWhatsAppNumber: (id: number) => jsend<{ ok: boolean; reason?: string }>(`/admin/api/markets/${MARKET}/team/whatsapp/numbers/${id}`, 'DELETE'),
  whatsAppQrUrl: (id: number) => `/admin/api/markets/${MARKET}/team/whatsapp/numbers/${id}/qr?t=${Date.now()}`,
  // Campaign
  campaigns: () => jget<{ ok: boolean; campaigns?: Campaign[] }>(`/admin/api/markets/${MARKET}/campaigns`),
  saveCampaign: (id: number | null, c: Partial<Campaign>) => jsend<{ ok: boolean; campaign?: Campaign; reason?: string }>(`/admin/api/markets/${MARKET}/campaigns${id ? `/${id}` : ''}`, id ? 'PUT' : 'POST', c),
  setCampaignStatus: (id: number, status: string) => jsend<{ ok: boolean; reason?: string }>(`/admin/api/markets/${MARKET}/campaigns/${id}/status`, 'POST', { status }),
  deleteCampaign: (id: number) => jsend<{ ok: boolean; ended?: boolean }>(`/admin/api/markets/${MARKET}/campaigns/${id}`, 'DELETE'),
  addCampaignVouchers: (id: number, codes: string, prizeKey: string | null) => jsend<{ ok: boolean; added?: number; duplicates?: number; reason?: string }>(`/admin/api/markets/${MARKET}/campaigns/${id}/vouchers`, 'POST', { codes, prizeKey }),
  campaignShare: (id: number) => jget<{ ok: boolean; share?: { trigger: string; whatsapp: Array<{ label: string; url: string }>; text: string } }>(`/admin/api/markets/${MARKET}/campaigns/${id}/share`),
  campaignClaims: (f: { campaignId?: number; status?: string; q?: string }) => jget<{ ok: boolean; claims: CampaignClaim[] }>(`/admin/api/markets/${MARKET}/campaigns-claims?${new URLSearchParams(Object.entries(f).filter(([, v]) => v != null && v !== '').map(([k, v]) => [k, String(v)])).toString()}`),
  campaignClaimsCsvUrl: (f: { campaignId?: number; status?: string }) => `/admin/api/markets/${MARKET}/campaigns-claims?format=csv&${new URLSearchParams(Object.entries(f).filter(([, v]) => v != null && v !== '').map(([k, v]) => [k, String(v)])).toString()}`,
  reviewCampaignClaim: (id: number, approve: boolean, note: string) => jsend<{ ok: boolean; notified?: boolean; reason?: string }>(`/admin/api/markets/${MARKET}/campaigns-claims/${id}/review`, 'POST', { approve, note }),
  campaignCustomers: (f: CustomerFilter) => jget<{ ok: boolean; customers: CampaignCustomer[] }>(`/admin/api/markets/${MARKET}/campaigns-customers?${new URLSearchParams(Object.entries(f).filter(([, v]) => v != null && v !== '').map(([k, v]) => [k, String(v)])).toString()}`),
  campaignCustomersCsvUrl: (f: CustomerFilter) => `/admin/api/markets/${MARKET}/campaigns-customers?format=csv&${new URLSearchParams(Object.entries(f).filter(([, v]) => v != null && v !== '').map(([k, v]) => [k, String(v)])).toString()}`,
  voucherLookup: (code: string) => jget<{ ok: boolean; vouchers: VoucherInfo[] }>(`/admin/api/markets/${MARKET}/campaigns-vouchers?code=${encodeURIComponent(code)}`),
  vouchers: (f: { campaignId?: number; state?: string; q?: string }) => jget<{ ok: boolean; vouchers: VoucherInfo[] }>(`/admin/api/markets/${MARKET}/campaigns-vouchers?${new URLSearchParams(Object.entries(f).filter(([, v]) => v != null && v !== '').map(([k, v]) => [k, String(v)])).toString()}`),
  vouchersCsvUrl: (f: { campaignId?: number; state?: string }) => `/admin/api/markets/${MARKET}/campaigns-vouchers?format=csv&${new URLSearchParams(Object.entries(f).filter(([, v]) => v != null && v !== '').map(([k, v]) => [k, String(v)])).toString()}`,
  redeemVoucher: (code: string, note: string | null, force = false) => jsend<{ ok: boolean; reason?: string; voucher?: VoucherInfo }>(`/admin/api/markets/${MARKET}/campaigns-vouchers/redeem`, 'POST', { code, note, force }),
  pointRewards: () => jget<{ ok: boolean; rewards: PointReward[] }>(`/admin/api/markets/${MARKET}/campaigns-rewards`),
  savePointReward: (id: number | null, r: Partial<PointReward>) => jsend<{ ok: boolean; reason?: string }>(`/admin/api/markets/${MARKET}/campaigns-rewards${id ? `/${id}` : ''}`, id ? 'PUT' : 'POST', r),
  deletePointReward: (id: number) => jsend<{ ok: boolean; deactivated?: boolean }>(`/admin/api/markets/${MARKET}/campaigns-rewards/${id}`, 'DELETE'),
  pointRedemptions: (status: string) => jget<{ ok: boolean; redemptions: PointRedemption[] }>(`/admin/api/markets/${MARKET}/campaigns-redemptions?status=${encodeURIComponent(status)}`),
  reviewRedemption: (id: number, approve: boolean, note: string) => jsend<{ ok: boolean; notified?: boolean; reason?: string }>(`/admin/api/markets/${MARKET}/campaigns-redemptions/${id}/review`, 'POST', { approve, note }),
  mergeCustomer: (from: string, to: string) => jsend<{ ok: boolean; moved?: number; total?: number; reason?: string }>(`/admin/api/markets/${MARKET}/campaigns-customers/merge`, 'POST', { from, to }),
  campaignPlayers: (q: string) => jget<{ ok: boolean; players: CampaignPlayer[] }>(`/admin/api/markets/${MARKET}/campaigns-players?q=${encodeURIComponent(q)}`),
  setCampaignPlayer: (customerKey: string, f: { rgOverride?: boolean; optOut?: boolean }) => jsend<{ ok: boolean }>(`/admin/api/markets/${MARKET}/campaigns-players`, 'PUT', { customerKey, ...f }),
  campaignBroadcasts: () => jget<{ ok: boolean; broadcasts: CampaignBroadcast[] }>(`/admin/api/markets/${MARKET}/campaigns-broadcasts`),
  broadcastSenders: () => jget<{ ok: boolean; telegram: Array<{ id: number; name: string; enabled: boolean }> }>(`/admin/api/markets/${MARKET}/campaigns-broadcast-senders`),
  previewBroadcast: (t: BroadcastSenderPick, days: number) => jsend<{ ok: boolean; count?: number; perDay?: number; reason?: string }>(`/admin/api/markets/${MARKET}/campaigns-broadcasts/preview`, 'POST', { ...t, days }),
  startBroadcast: (b: BroadcastSenderPick & { campaignId: number | null; days: number; message: string; confirmCount: number }) => jsend<{ ok: boolean; id?: number; total?: number; reason?: string }>(`/admin/api/markets/${MARKET}/campaigns-broadcasts`, 'POST', b),
  setBroadcastStatus: (id: number, status: 'stopped' | 'paused' | 'running') => jsend<{ ok: boolean }>(`/admin/api/markets/${MARKET}/campaigns-broadcasts/${id}/status`, 'POST', { status }),
  // Team > LINE — the market's one LINE Official Account (owner 2026-11-11)
  teamLine: () => jget<{ ok: boolean; line?: TeamLine; reason?: string }>(`/admin/api/markets/${MARKET}/team/line`),
  lineChatsEnabled: () => jget<{ ok: boolean; enabled: boolean }>(`/admin/api/markets/${MARKET}/line-chats/enabled`),
  lineChats: (f: { q?: string; company?: string; status?: string }) => {
    const p = new URLSearchParams();
    for (const [k, v] of Object.entries(f)) if (v) p.set(k, v);
    return jget<{ ok: boolean; rows: LineChatRow[]; total: number; companies: string[] }>(`/admin/api/markets/${MARKET}/line-chats?${p.toString()}`);
  },
  lineOaLink: (convId: number) => jget<{ ok: boolean; link: OaChatLink }>(`/admin/api/markets/${MARKET}/conversation/${convId}/line-oa`),
  saveLineOaLink: (convId: number, link: string | null) => jsend<{ ok: boolean; link?: OaChatLink; reason?: string }>(`/admin/api/markets/${MARKET}/conversation/${convId}/line-oa`, 'PUT', { link }),
  saveTeamLine: (companyId: number, patch: { secret?: string | null; token?: string | null; enabled?: boolean; forwardUrl?: string | null; endpointUrl?: string; oaEnabled?: boolean; oaBotId?: string | null; oaCookie?: string | null }) =>
    jsend<{ ok: boolean; line?: TeamLine; reason?: string }>(`/admin/api/markets/${MARKET}/team/line/${companyId}`, 'PUT', patch),
  // Team > Groups — local brand-based groupings
  teamGroups: () => jget<{ ok: boolean; groups: TeamGroup[] }>(`/admin/api/markets/${MARKET}/team/groups`),
  createTeamGroup: (name: string, brandIds: number[]) =>
    jsend<{ ok: boolean; group?: TeamGroup; reason?: string }>(`/admin/api/markets/${MARKET}/team/groups`, 'POST', { name, brandIds }),
  updateTeamGroup: (id: number, patch: { name?: string; brandIds?: number[] }) =>
    jsend<{ ok: boolean; group?: TeamGroup; reason?: string }>(`/admin/api/markets/${MARKET}/team/groups/${id}`, 'PUT', patch),
  deleteTeamGroup: (id: number) =>
    jsend<{ ok: boolean; reason?: string }>(`/admin/api/markets/${MARKET}/team/groups/${id}`, 'DELETE'),
  // Team > Agents — on-duty status, group assignment, chat concurrency
  teamAgents: () => jget<{ ok: boolean; agents: TeamAgent[] }>(`/admin/api/markets/${MARKET}/team/agents`),
  agentLogins: () => jget<{ ok: boolean; logins: Array<{ id: number; username: string; active: boolean; linkedAgentId: number | null; linkedAgentName: string | null }> }>(`/admin/api/markets/${MARKET}/team/agent-logins`),
  teamAgentLogin: (agentId: number, action: 'reset-password' | 'disable' | 'enable') => jsend<{ ok: boolean; reason?: string; username?: string; tempPassword?: string; active?: boolean }>(`/admin/api/markets/${MARKET}/team/agents/${agentId}/login`, 'POST', { action }),
  createTeamAgent: (input: TeamAgentInput) =>
    jsend<{ ok: boolean; agent?: TeamAgent; reason?: string }>(`/admin/api/markets/${MARKET}/team/agents`, 'POST', input),
  updateTeamAgent: (id: number, patch: Partial<TeamAgentInput>) =>
    jsend<{ ok: boolean; agent?: TeamAgent; reason?: string }>(`/admin/api/markets/${MARKET}/team/agents/${id}`, 'PUT', patch),
  bulkSetMaxConcurrent: (ids: number[], maxConcurrentChats: number) =>
    jsend<{ ok: boolean; updated?: number; reason?: string }>(`/admin/api/markets/${MARKET}/team/agents/bulk-max-concurrent`, 'POST', { ids, maxConcurrentChats }),
  deleteTeamAgent: (id: number) =>
    jsend<{ ok: boolean; reason?: string }>(`/admin/api/markets/${MARKET}/team/agents/${id}`, 'DELETE'),
  agentProfile: () => jget<{ ok: boolean; agent: TeamAgent }>(`/admin/api/markets/${MARKET}/agent/profile`),
  agentCard: (id: number) => jget<{ ok: boolean; agent: { id: number; name: string; status: AgentStatus; avatarUrl: string | null; groupName: string | null; openChats: number; maxConcurrentChats: number; login: string | null } }>(`/admin/api/markets/${MARKET}/team/agents/${id}/card`),
  superviseConversation: (id: number) => jsend<{ ok: boolean; reason?: string }>(`/admin/api/markets/${MARKET}/conversation/${id}/supervise`, 'POST'),
  stopSupervising: (id: number) => jsend<{ ok: boolean; reason?: string }>(`/admin/api/markets/${MARKET}/conversation/${id}/supervise`, 'DELETE'),
  transferTargets: (id: number) => jget<{ ok: boolean; agents: Array<{ id: number; name: string; status: string; openChats: number; cap: number; sameTeam: boolean }> }>(`/admin/api/markets/${MARKET}/conversation/${id}/transfer-targets`),
  moveToSameMemberAgent: (id: number, otherId: number) => jsend<{ ok: boolean; reason?: string; from?: string | null; to?: string }>(`/admin/api/markets/${MARKET}/conversation/${id}/same-member-move`, 'POST', { otherId }),
  handOverConversation: (id: number, agentId: number) => jsend<{ ok: boolean; reason?: string; from?: string | null; to?: string }>(`/admin/api/markets/${MARKET}/conversation/${id}/handover`, 'POST', { agentId }),
  autoAssignConversation: (id: number) => jsend<{ ok: boolean; reason?: string; agentId?: number; agentName?: string | null }>(`/admin/api/markets/${MARKET}/conversation/${id}/auto-assign`, 'POST'),
  takeOverConversation: (id: number, force = false) => jsend<{ ok: boolean; reason?: string; takenOverFrom?: string | null; by?: string; alreadyTakenBy?: string; canForce?: boolean }>(`/admin/api/markets/${MARKET}/conversation/${id}/takeover`, 'POST', force ? { force: true } : {}),
  addConversationNote: (id: number, text: string) => jsend<{ ok: boolean; reason?: string }>(`/admin/api/markets/${MARKET}/conversation/${id}/notes`, 'POST', { text }),
  agentMissed: () => jget<{ ok: boolean; missedAt: string | null; conversationId: number | null; afterSec: number | null }>(`/admin/api/markets/${MARKET}/agent/missed`),
  updateAgentProfile: (patch: { name?: string; avatarUrl?: string | null; status?: AgentStatus; statusReason?: AgentStatusReason }) =>
    jsend<{ ok: boolean; agent?: TeamAgent; reason?: string }>(`/admin/api/markets/${MARKET}/agent/profile`, 'PUT', patch),
};

export interface HandoffRow {
  id: number;
  customerName: string;
  brand: string | null;
  channel: string;
  chatId: string | null;
  reason: string;
  handoffAt: string;
  lastRole: string;
  lastText: string;
  lastAt: string;
  closed: boolean;
  awaitingReply: boolean;
  isSandbox: boolean;
  unassigned?: boolean;
}

export type TrafficStatus = 'chatbot' | 'waiting' | 'human' | 'left';
export interface TrafficRow {
  conversationId: number;
  customer: string;
  customerRef?: string;
  returning?: boolean;
  chatId: string;
  channel: string;
  /** Web chat only: "Mobile · Android · Chrome"; null when unknown. */
  device?: string | null;
  deviceType?: string | null;
  /** Archive tab only: 'auto' (ended before today) or who archived it. */
  archivedBy?: string | null;
  /** How the chat ended (Member left chat / Agent closed chat / Chat archived); null while open. */
  ended?: ChatEnded | null;
  brand: string | null;
  isSandbox: boolean;
  status: TrafficStatus;
  lastRole: string | null;
  lastText: string | null;
  lastAt: string;
  latestCustomerAt: string | null;
  startedAt: string; endedAt?: string | null; waitingSince?: string | null; humanEngaged?: boolean;
  agentName: string | null;
  agentId: number | null;
  supervisors: string[];
  supervisedByMe: boolean;
  alertsMe: boolean;
  /** Assigned to me ("My chats" tab). */
  mine?: boolean;
  /** Assigned to a teammate ("My team chats" tab). */
  teamChat?: boolean;
  username: string | null;
}

export interface FeedbackRow {
  id: number;
  conversationId: number;
  company: string | null;
  overallRating: string;
  resolved: boolean | null;
  featureEnjoyed: string | null;
  positiveReason: string | null;
  submittedAt: string;
  handledBy: 'cs' | 'bot';
  agentName: string | null;
}
export interface FeedbackSummary {
  count: number;
  ratings: Record<string, number>;
  avgRating: number | null;
  resolvedPct: number | null;
  topFeature: string | null;
  topPositiveReason: string | null;
}

export interface CorrectionCandidate {
  conversationId: number;
  botEventId: string;
  customerText: string | null;
  aiReply: string;
  cxScore: number | null;
  createdAt: string;
}
export interface ApplyCorrectionInput {
  conversationId?: number;
  botEventId?: string;
  customerText?: string;
  aiReply?: string;
  kind: 'knowledge' | 'memory' | 'dismiss';
  heading?: string;
  correction?: string;
}

export interface SimulateResult {
  conversationId: number;
  lang: string;
  englishText: string;
  intent: string;
  accountSpecific: boolean;
  risk: { category: string; source: string; severity?: string } | null;
  action: 'auto_send' | 'handoff';
  reason?: string;
  confidence: number | null; // null = scripted reply, not model-scored
  grounded: boolean;
  source: 'codary' | 'non';
  reply: string;
  screenshots: Array<{ caption: string | null; dataUri: string }> | null;
  hits: Array<{ heading: string | null; source: string | null; category: string | null; score: number }>;
  visionDescription?: string | null;
  quickReplies?: string[] | null;
  humanShortcutTitle?: string | null;
  humanShortcutClose?: string | null;
  humanShortcut?: string | null;
}

// One canned response can hold an English and a Tagalog wording (like
// LiveChat). variants is never empty; body mirrors the primary (EN) text.
export type CannedLang = 'en' | 'tl';
export interface CannedVariant {
  lang: CannedLang;
  text: string;
}
export interface CannedResponse {
  id: number;
  company: string | null;
  title: string;
  body: string;
  variants: CannedVariant[];
  /** Fast Reply: offered above the reply box on these events (empty = off). */
  fastReplyEvents: FastReplyEvent[];
  /** Only its creator (the viewer) sees it — LiveChat's "Private". */
  private: boolean;
  createdBy: string | null;
  createdAt: string;
  updatedAt: string;
}
export interface CannedResponseInput {
  title: string;
  variants: CannedVariant[];
  company?: string | null;
  fastReplyEvents?: FastReplyEvent[];
  private?: boolean;
}
export type FastReplyEvent = 'handoff' | 'transfer';
/** A Fast Reply offered in a chat right now (conversation.fastReplies). */
export interface FastReply { id: number; title: string; variants: CannedVariant[] }

export type BrandStatus = 'active' | 'inactive' | 'disabled';
/** Team > LINE: one LINE account per company. Secret / token are never returned, only whether they are set. */
export interface CompanyLine {
  id: number; name: string; hasSecret: boolean; hasToken: boolean; enabled: boolean; endpointPath: string; forwardUrl: string | null;
  bot: { displayName?: string; basicId?: string } | null; lineWebhook: { endpoint?: string; active?: boolean } | null; error?: string;
  /** Free replies through chat.line.biz; the cookie is never returned, only whether one is saved. */
  oa?: { enabled: boolean; botId: string | null; hasCookie: boolean; okAt: string | null; failedAt: string | null; error: string | null; linkedChats: number };
}
/** LINE Chat menu: one row per LINE user (chat key) with their latest chat. */
export interface LineChatRow {
  chatKey: string; name: string; pictureUrl: string | null; brand: string | null; following: boolean; firstSeenAt: string; lastSeenAt: string;
  conversationId: number | null; chats: number; status: 'ai' | 'waiting' | 'agent' | 'closed' | 'none'; agentName: string | null; username: string | null;
  lastText: string | null; lastAt: string | null; lastRole: string | null;
}
export interface OaChatLink { available: boolean; enabled: boolean; oaChatId: string | null; linkedBy: string | null; linkedAt: string | null; botId: string | null }
export interface TeamLine { market: string; companies: CompanyLine[] }
export interface QuickMenuNode { label: string; text?: string; icon?: string; subs?: QuickMenuNode[] }
export interface QuickMenuConfig {
  tree: QuickMenuNode[];
  /** brand = this brand's own copy; market = the market menu; builtin = the default tree; none = no menu */
  source: 'brand' | 'market' | 'builtin' | 'none';
  updatedBy: string | null; updatedAt: string | null;
  customised: string[];
}

export interface TeamBrand {
  id: number;
  code: string;
  name: string;
  status: BrandStatus;
  assignedGroupId: number | null;
  telegramConfigured: boolean;
  telegramWebhookPath: string;
  telegramEnabled?: boolean;
  /** Live from Telegram: which bot, and whether it reaches AICS. */
  telegram?: { bot: string | null; connected: boolean; webhookHost: string | null; pending: number; lastError: string | null } | null;
}

export interface TeamGroup {
  id: number;
  name: string;
  brandIds: number[];
  createdAt: string;
}

export type AgentStatus = 'accepting' | 'not_accepting' | 'off_duty';
/** Why "not accepting" (ReqAI TKT-0764). The agent picks one; missed_chat / logged_in are set by the system. */
export type AgentStatusReason = 'personal_break' | 'scheduled_break' | 'meeting';
export const AGENT_REASON_LABELS: Record<string, string> = {
  personal_break: 'Personal Break', scheduled_break: 'Scheduled Break', meeting: 'In a Meeting',
  missed_chat: 'Missed chat (auto)', logged_in: 'Just logged in',
};
/** Agent level (owner 2026-10-20), highest first — a tracking label, not a permission. */
export const AGENT_LEVELS = [
  { key: 'admin', label: 'Admin' }, { key: 'manager', label: 'Manager' }, { key: 'spv', label: 'SPV' },
  { key: 'leader', label: 'Leader' }, { key: 'senior', label: 'Senior' }, { key: 'cs', label: 'CS' },
] as const;
export type AgentLevel = (typeof AGENT_LEVELS)[number]['key'];
export interface TeamAgent {
  id: number;
  name: string;
  level?: AgentLevel;
  adminUserId: number | null;
  groupId: number | null;
  status: AgentStatus;
  statusReason?: string | null;
  maxConcurrentChats: number | null;
  avatarUrl: string | null;
  createdAt: string;
  updatedAt: string;
  groupIds?: number[];
}
export interface TeamAgentInput {
  name: string;
  adminUserId?: number | null;
  groupId?: number | null;
  groupIds?: number[];
  status?: AgentStatus;
  maxConcurrentChats?: number | null;
  avatarUrl?: string | null;
  level?: AgentLevel;
  username?: string;
  password?: string;
}

export interface DailySummaryRow { key: string; chats: number; escalated: number; aiSettled: number }
export interface DailySummary {
  date: string; timezone: string; includeTests: boolean;
  chats: number; escalated: number; aiSettled: number; aiSettledPct: number; escalatedPct: number;
  byBrand: DailySummaryRow[]; byChannel: DailySummaryRow[];
  list?: DailySummaryChat[];
  ticketsRaised?: number;
}
export interface DailySummaryChat {
  conversationId: number; customer: string; brand: string; channel: string; escalated: boolean;
  firstAt: string; reason: string | null; agent: string | null; lastText: string | null;
}

export interface MarketRow {
  code: string;
  name: string;
  defaultLang: string;
  companies: number;
  conversations: number;
  /** This server answers this market's chats (MARKET_CODE); others are admin records only. */
  live: boolean;
  /** Market whose AI answers this market's chats (null = none). */
  aiMarket: string | null;
  /** This server answers chats for this market's companies (live, or using this server's AI) → chat URLs work. */
  servedHere: boolean;
  /** Company type for the AI ('' = online casino). */
  businessDescription: string;
  createdAt: string;
}

export interface CompanyRow {
  name: string;
  sourceCompany: string | null;
  createdAt: string;
  /** Custom opening welcome message; null = the built-in greeting. */
  welcomeMessage: string | null;
  /** Cache-buster of the chat profile image; null = none (🤖). */
  avatarVersion: string | null;
  /** The company's own AI agent name; null = the Settings name. */
  aiName?: string | null;
  /** Company name badge colour, #rrggbb (default black). */
  badgeColor?: string;
}

export interface ArchiveQuery { company?: string; from?: string; to?: string; category?: string; channel?: string; q?: string; offset?: number; aiReview?: string; agent?: string }
export interface AiReview { verdict: 'error' | 'not_error'; category: string | null; note: string | null; issue: string | null; improvement: string | null; markedBy: string; atIso: string; reqaiStatus: 'sent' | 'failed' | 'off' | null;
  /** TKT-1023: the ReqAI ticket created from this mark. */
  reqaiTicket?: { status: 'created' | 'failed' | 'off'; code: string | null; url: string | null; error: string | null } | null }
/** The ReqAI report text (owner format 2026-10-23) for "📋 Copy" — same layout
 *  as src/admin/ai-review.ts reqAiReportText, which ReqAI receives. */
export function reqAiReportText(r: { conversationId: number; brand: string | null; category: string | null; issue: string | null; improvement: string | null; note: string | null }): string {
  const issue = r.issue || (r.category ? AI_ERROR_CATEGORIES.find((c) => c.id === r.category)?.label ?? r.category : '');
  const expected = (r.note ?? '').trim();
  const quoted = !expected || /^["“].*["”]$/s.test(expected) ? expected : `"${expected}"`;
  return [
    `Chat ID: #${r.conversationId}`,
    `Brand: ${(r.brand ?? 'no brand').toUpperCase()}`,
    '',
    'Issue Identified:',
    issue || '—',
    ...(r.improvement ? ['', 'Requested Improvement:', r.improvement] : []),
    '',
    'Expected Result (English):',
    '',
    quoted || '—',
  ].join('\n');
}
/** Clipboard write with a fallback for browsers that block the async API. */
export async function copyText(text: string): Promise<boolean> {
  try { await navigator.clipboard.writeText(text); return true; } catch { /* fall back */ }
  try {
    const ta = document.createElement('textarea'); ta.value = text; ta.style.position = 'fixed'; ta.style.opacity = '0';
    document.body.appendChild(ta); ta.select(); const ok = document.execCommand('copy'); ta.remove(); return ok;
  } catch { return false; }
}
export interface AiErrorTotals { aiConversations: number; reviewed: number; errors: number; notErrors: number; errorRatePct: number; reviewedPct: number; inReview?: number; samplePct?: number; estErrorRatePct?: number | null }
export const AI_ERROR_CATEGORIES: Array<{ id: string; label: string }> = [
  { id: 'wrong_answer', label: 'Wrong / inaccurate answer' }, { id: 'misread', label: 'Misread the request' },
  { id: 'wrong_flow', label: 'Wrong handling / flow' }, { id: 'missed_handoff', label: 'Should have gone to a human' },
  { id: 'language', label: 'Wrong language' }, { id: 'tone', label: 'Tone / wording' }, { id: 'other', label: 'Other' },
];
export interface ArchiveRow {
  conversationId: number; customer: string; brand: string | null; channel: string; device: string | null;
  categories: string[]; startedAt: string; endedAt: string; lastText: string | null; agentName: string | null;
  handedOff: boolean; archivedBy: string | null; ended: ChatEnded | null;
  aiReview?: 'error' | 'not_error' | null;
}

export interface TicketAttachment { path: string; name: string; mime: string; size: number }
export interface TicketCommentT { id: number; author: string; body: string | null; createdAt: string; deleted: boolean; attachments: TicketAttachment[]; replies: TicketCommentT[] }
export interface TicketFull {
  ref: string; createdAt: string | null; updatedAt: string | null; createdBy: string | null;
  department: string | null; departmentName: string | null; market: string | null; assignees: string[];
  fields: Array<{ key: string; label: string; type: string; value: unknown }>;
  comments: TicketCommentT[];
}

/** How a chat ended — src/admin/chat-end.ts. */
export interface ChatEnded { status: 'member_left' | 'agent_closed' | 'archived'; label: string; detail: string | null; atIso: string | null }

/** One Codary response with where it lives (search hits, favourites — Codary side panel, ReqAI TKT-0490). */
export type CodaryResponse = {
  section_id: number; section_name: string; page_id: number; page_name: string; category_id: number;
  subtab_id: number | null; brand_id: number | null; language: string; body: string;
  variant_id?: number | null; image_url?: string | null; hidden?: boolean | null;
};

/** One closed date on the AI CS Review page's daily progress table (TKT-0555 follow-up). */
export type AiReviewDay = { date: string; total: number; inReview: number; reviewedIn?: number; reviewed: number; errors: number; notErrors: number; pending: number; reviewedPct: number; reviewers: string[] };

export type LeadInterest = 'demo_account' | 'live_account' | 'deposit' | 'other';
export type LeadStatus = 'new' | 'contacted' | 'interested' | 'won' | 'lost';
export interface Lead {
  id: number; conversationId: number | null; company: string | null;
  name: string | null; phone: string | null; email: string | null;
  interest: LeadInterest; notes: string | null; status: LeadStatus;
  createdBy: string | null; updatedBy: string | null; createdAt: string; updatedAt: string;
}

export type StarterResult = { ok: true; source: string; chunks: number; faq: number; menu: boolean } | { ok: false; reason: string };

// Plugin & API per company (owner 2026-11-23).
export type WidgetTheme = { primaryColor: string; headerStyle: 'brand' | 'light'; position: 'right' | 'left'; radius: number; launcherText: string; title: string; subtitle: string; font: string; prechatForm: boolean; playStoreUrl?: string; appStoreUrl?: string };
export type ApiKeyRow = { id: number; name: string; prefix: string; createdBy: string | null; createdAt: string; lastUsedAt: string | null; revokedAt: string | null };

// Katalog & Order (owner 2026-11-27).
export type ShopProduct = { id: number; sku: string | null; name: string; description: string | null; category: string | null; price: number; image: string | null; stock: number | null; active: boolean; sort: number; source: string; updatedAt: string; marketplaceUrl?: string | null };
export type MarketplaceCredField = { key: string; label: string; secret: boolean; placeholder: string; options: string[] | null; hint: string };
export type MarketplacePlatform = { platform: 'shopee' | 'tiktok'; configured: boolean; capabilities: { products: boolean; orders: boolean }; callbackUrl: string;
  fields: MarketplaceCredField[]; creds: { configured: boolean; values: Record<string, string>; saved: Record<string, boolean>; updatedBy: string | null; updatedAt: string | null } };
export type MarketplaceSyncResult = { ok: boolean; created: number; updated: number; deactivated: number; fetched: number; invalid: number; invalidSamples: string[]; heldDeactivation: number; reason?: string; at: string };
export type MarketplaceConnection = { id: number; platform: 'shopee' | 'tiktok'; shopId: string; shopName: string | null; status: string; statusReason: string | null;
  accessExpiresAt: string | null; refreshExpiresAt: string | null; lastSyncAt: string | null; lastResult: MarketplaceSyncResult | null; connectedBy: string | null; createdAt: string };
export type BankAccount = { bank: string; number: string; holder: string };
export type SyncMap = { id: string; name: string; price: string; image: string; description: string; category: string; stock: string; sku: string };
export type ShopSettings = { enabled: boolean; currency: string; bankAccounts: BankAccount[]; qrisImage: string | null; paymentNote: string; requireAddress: boolean;
  sync: { url: string; itemsPath: string; authHeader: string; hasAuthValue: boolean; map: SyncMap; lastSyncAt?: string | null; lastResult?: string | null } | null;
  design: CatalogDesign };
export interface KbVariant { label: string; when?: string }
/** false = check first; true = upload anyway; { variant } = save as an answer variant (src/ingest/kb-dedupe.ts). */
export type KbSend = boolean | { variant: KbVariant };
/** Knowledge upload duplicate report (src/ingest/kb-dedupe.ts KbDupReport). */
export type KbDupReport = {
  parts: number; same: number; similar: number;
  bySource: Array<{ source: string; category: string | null; same: number; similar: number }>;
  matches: Array<{ index: number; newHeading: string | null; newPreview: string; source: string; category: string | null; heading: string | null; preview: string; chunkId: number; kind: 'same' | 'similar'; score: number }>;
  replaces: { source: string; chunks: number } | null;
};
/** A same / look-alike product found by the duplicate check (src/commerce/dedupe.ts). */
export type ProductMatch = { id: number; name: string; sku: string | null; price?: number; kind: 'same' | 'similar'; score: number; by: 'sku' | 'name' };
export type ImportDecision = 'new' | 'skip' | `update:${number}`;
export type ImportPlanRow = { row: number; name: string; sku: string | null; price: number; action: 'create' | 'update' | 'confirm' | 'error'; error?: string;
  matches: ProductMatch[]; inFile?: { row: number; name: string; kind: 'same' | 'similar'; score: number }; suggested: ImportDecision };
/** How the catalog looks in the chat widget (src/commerce/store.ts CatalogDesign). */
export type CatalogDesign = { style: 'showcase' | 'compact'; columns: 1 | 2; buttonColor: string; addedColor: string; imageBg: string; radius: number; addLabel: string; addedLabel: string; showDescription: boolean };
export type OrderStatus = 'pending_payment' | 'payment_review' | 'paid' | 'shipped' | 'completed' | 'cancelled';
export type ShopOrder = { id: number; code: string; company: string; conversationId: number | null; customerName: string; phone: string; address: string | null; note: string | null;
  items: Array<{ productId: number; name: string; price: number; qty: number }>; total: number; currency: string; status: OrderStatus; hasProof: boolean; paymentProofAt: string | null;
  staffNote: string | null; updatedBy: string | null; createdAt: string; updatedAt: string };

// Post-chat rating form per market (src/feedback/survey.ts).
export interface SurveyOption { value: string; icon: string; label: string }
export interface SurveyCard {
  titles: { rating: string; resolved: string; feature: string; positive: string }; submit: string; thanks: string;
  ratingOptions: SurveyOption[]; resolvedOptions: SurveyOption[]; featureOptions: SurveyOption[]; positiveOptions: SurveyOption[];
}

// Knowledge from a website (src/ingest/web-crawl.ts).
export interface WebSite {
  id: number; url: string; maxPages: number; category: string; autoRefresh: 'off' | 'weekly'; status: 'idle' | 'running' | 'done' | 'failed';
  lastCrawledAt: string | null; lastError: string | null; pages: number; chunks: number; createdBy: string | null;
  stats: { found?: number; done?: number; added?: number; updated?: number; unchanged?: number; empty?: number; failed?: number; removed?: number; translated?: number };
}
export interface WebPage { url: string; title: string | null; status: 'ok' | 'empty' | 'blocked' | 'error'; chunks: number; note: string | null; fetchedAt: string }

// ── RBAC (owner 2026-12-05) ──
export type MenuId = 'overview' | 'traffic' | 'archive' | 'lineChat' | 'conversations' | 'feedback' | 'supportTickets' | 'reports' | 'health' | 'agentLog' | 'knowledgeBase' | 'canned' | 'team' | 'settings' | 'markets' | 'contacts' | 'leads' | 'shop' | 'campaigns' | 'users';
export type ActionId = 'reply_chat' | 'review_claims' | 'handle_orders' | 'broadcast' | 'export';
export type AccessLevel = 'none' | 'view' | 'edit';
export interface AdminRole { id: number; name: string; baseRole: Role; system: boolean; menus: Record<MenuId, AccessLevel>; actions: Record<ActionId, boolean>; users: number }

export interface KbSearchResult {
  query: string; total: number; truncated: boolean;
  items: Array<{ id: string; source: string; category: string | null; company: string | null; title: string | null; snippet: string; dup: number | null }>;
  sources: Array<{ source: string; category: string | null; hits: number }>;
  groups: Array<{ id: number; kind: 'same' | 'similar'; items: string[]; sources: string[] }>;
}
