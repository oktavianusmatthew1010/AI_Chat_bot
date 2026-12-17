// Admin API (under /admin/api/*). DB-backed login + RBAC, config CRUD,
// reports, health, users. No secret values are ever returned.
import { registerCampaignRoutes } from './campaigns-api.js';
import { registerGamificationRoutes } from './gamification-api.js';
import { registerSupportTicketRoutes } from './support-tickets-api.js';
import { registerBusinessHoursRoutes } from './business-hours-api.js';
import { parseByteRange } from '../lib/video.js';
import { db } from '../db/pool.js';
import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import { COOKIE_NAME, issueToken, parseCookie, verifyToken, type Session } from './auth.js';
import { canEditConfig, canEditCannedResponses, canManageUsers, createUser, deleteUser, listUsers, updateUser, verifyLogin, allowedMarkets, customRoleBase, wouldRemoveLastOwner, type Role } from './users.js';
import { accessForUser, routeRule, satisfies, MENUS, ACTIONS, listRoles, saveRole, deleteRole, normalizeAccess, systemAccess, MENU_IDS, ACTION_IDS } from './rbac.js';
import { listCompanies, createCompany, deleteCompany, updateCompanyBranding, brandColors } from './companies.js';
import { listMarkets, createMarket, updateMarket } from './markets.js';
import { getConfig, listConfig, setConfig } from '../config/store.js';
import { marketMetrics } from './metrics.js';
import { buildReport, buildConversationVolume, conversationDetail, attachmentBytes, attachmentRendersInline, listHandoffs, closeConversation, resumeBot, type Range, dailySummary, intentChats } from './reports.js';
import { sendAgentReplyToConversation, sendAgentAttachmentToConversation } from './conversation-reply.js';
import { buildHealth } from './health.js';
import { ingestKnowledge, ingestCards, knowledgeParts, cardParts, listKnowledge, knowledgeSourceDetail, deleteKnowledgeSource, previewKnowledge, REVIEWED_KNOWLEDGE_PREFIX, KNOWLEDGE_CATEGORIES, type KnowledgeCategory } from '../ingest/knowledge.js';
import { diagnoseRetrieval } from '../pipeline/stages/retrieve.js';
import { parseFileToText } from '../ingest/parse-file.js';
import { findKnowledgeGaps, draftAnswer } from './gaps.js';
import { getKnowledgeHealth } from './kb-health.js';
import { listCorrectionCandidates, applyCorrection, listAppliedCorrections, type ApplyCorrectionInput } from './corrections.js';
import { listCannedResponses, listCannedResponseCompanies, createCannedResponse, updateCannedResponse, deleteCannedResponse, mergeCannedResponses, isOwnPrivateCannedResponse, type CannedResponseInput, type CannedViewer } from './canned-responses.js';
import { listBrands, updateBrandChatbot, registerBrandTelegramWebhook, type BrandStatus } from './brands.js';
import { beginAgentSend } from '../lib/agent-inflight.js';
// The agent missed the chat and it went to someone else (#72459).
const missedReason = (to: string) => to
  ? `This chat was reassigned to ${to} because you didn't reply in time — only ${to} can reply now.`
  : "This chat was reassigned because you didn't reply in time — it is back in the queue for the next agent.";
import { listGroups, createGroup, updateGroup, deleteGroup, listAgents, createAgent, updateAgent, setAgentsMaxConcurrentChats, deleteAgent, agentForUser, assignAvailableAgent, agentMarketsForUser, AGENT_LEVELS, agentOwnsConversation, claimConversationForAgent, missedAndReassigned, agentMayReview, sameMemberOpenChats, seesWholeArchive, seesAllTraffic, agentMayViewTraffic, reopenConversation, type TeamAgentInput, type AgentStatus, MIN_CONCURRENT_CHATS } from './team.js';
import { logTeamChange, logAgentDiff, listTeamChanges } from './team-log.js';
import { listTraffic, setArchived } from './traffic.js';
import { listArchive, ARCHIVE_CATEGORIES, ARCHIVE_PAGE } from './archive.js';
import { subscribe as subscribeAgentEvents, subscribeTraffic } from './agent-events.js';
import { listFeedback, feedbackDates, feedbackSummary } from './feedback.js';
import { sendTestAlert, validateAlertValue } from '../lib/alerts.js';
import { logger } from '../lib/logger.js';
import { instanceMarket, env } from '../config/env.js';
import { isCodaryConfigured, listCategories as codaryCategories, listPages as codaryPages, listSections as codarySections, listSubtabs as codarySubtabs, listVariants as codaryVariants, listBrands as codaryBrands, resolveCodaryImageUrl, searchPages as codarySearchPages, searchVariants as codarySearchVariants, getSectionsByIds as codaryGetSectionsByIds, getPagesByIds as codaryGetPagesByIds, getVariantsByIds as codaryGetVariantsByIds, listTeams as codaryTeams, INACTIVE_CODARY_CATEGORY_IDS } from '../connectors/codary/client.js';
import { codaryTeamFor } from '../retrieval/codary-market.js';
import { favouriteUserKey, listCodaryFavourites, setCodaryFavourite } from './codary-favourites.js';
import { reportToday, setReportTz } from '../lib/report-tz.js';

// Live support off keeps AGENTS off an AI-handled chat; an owner / manager may
// always step in (JAVA QA ADM-050: the manager's Take over button was gone).
async function canTakeOverWithLiveSupport(market: string, conversationId: number, role?: string): Promise<boolean> {
  if (role === 'owner' || role === 'manager') return true;
  if ((await getConfig<boolean>(market, 'live_support_enabled')) !== false) return true;
  const row = (await (await db()).query<{ allowed: boolean }>(
    `SELECT ai_paused OR EXISTS (SELECT 1 FROM handoff_audit h WHERE h.conversation_id = c.id AND h.risk_category IS NOT NULL) AS allowed
     FROM conversations c JOIN markets m ON m.id = c.market_id WHERE c.id = $1 AND m.code = $2`,
    [conversationId, market.toUpperCase()])).rows[0];
  return row?.allowed ?? false;
}

function session(req: FastifyRequest): Session {
  return verifyToken(parseCookie(req.headers.cookie, COOKIE_NAME));
}

export function registerAdminApi(app: FastifyInstance): void {
  // Report time zone for THIS request (ReqAI TKT-0959): GMT+8 (default) or GMT+7.
  app.addHook('onRequest', async (req) => {
    if (!req.url.startsWith('/admin/api/')) return;
    const h = req.headers['x-report-tz'];
    const q = (req.query as { tz?: string } | undefined)?.tz;
    setReportTz(Array.isArray(h) ? h[0] : (h ?? q));
  });
  app.post<{ Body: { user?: string; password?: string } }>('/admin/api/login', async (req, reply) => {
    const { user = '', password = '' } = req.body ?? {};
    const u = await verifyLogin(user, password);
    if (!u) return reply.code(401).send({ ok: false });
    const token = issueToken(u.id, u.username, u.role);
    reply.header('set-cookie', `${COOKIE_NAME}=${encodeURIComponent(token)}; HttpOnly; SameSite=Lax; Path=/; Max-Age=86400`);
    // An agent who logs in starts as NOT accepting (owner 2026-10-30, ReqAI
    // TKT-0475 — replaces the 2026-10-01 "accepting on login"): agents switch
    // to Accepting themselves when ready, so no chat lands on someone still
    // setting up. Not "off_duty" — Reports read that as logged out. The missed
    // banner state is still cleared on login.
    if (u.role === 'agent') {
      await (await db()).query(`UPDATE team_agents SET status='not_accepting', status_reason='logged_in', missed_at=NULL, missed_conversation_id=NULL, last_active_at=NOW(), idle_since=NULL, updated_at=NOW() WHERE admin_user_id=$1`, [u.id]);
      const { logAgentEventForUser } = await import('./agent-activity.js');
      await logAgentEventForUser(u.id, 'login');
    }
    return { ok: true, user: u.username, role: u.role };
  });

  app.get('/admin/api/me', async (req, reply) => {
    const s = session(req);
    if (!s.ok) return reply.code(401).send({ ok: false });
    const agent = s.role === 'agent' && s.userId ? await agentForUser(s.userId) : null;
    const agentMarkets = s.role === 'agent' && s.userId ? await agentMarketsForUser(s.userId) : [];
    const { canReviewAi } = await import('./ai-review.js');
    // Menus / actions this user has (RBAC 2026-12-05) — the dashboard builds its sidebar and edit rights from these.
    const acc = s.userId ? await accessForUser(s.userId) : null;
    const access = acc?.access ?? systemAccess(s.role ?? 'viewer');
    return { ok: true, user: s.user, role: s.role, roleName: acc?.roleName ?? s.role, menus: access.menus, actions: access.actions, agent, canReviewAi: canReviewAi(s.role, agent), markets: await allowedMarkets(s.userId, s.role), agentMarkets };
  });

  // Change your own password (JAVA QA ADM-013). The current password is
  // required, so an unlocked screen alone is not enough. Never logged.
  app.post<{ Body: { current?: string; next?: string } }>('/admin/api/me/password', async (req, reply) => {
    const s = session(req);
    if (!s.ok || !s.userId) return reply.code(401).send({ ok: false, reason: 'unauthorized' });
    const { current, next } = req.body ?? {};
    if (typeof current !== 'string' || typeof next !== 'string') return reply.code(400).send({ ok: false, reason: 'Isi password lama dan password baru.' });
    if (next.length < 8 || Buffer.byteLength(next) > 72) return reply.code(400).send({ ok: false, reason: 'Password baru harus 8–72 karakter.' });
    if (next === current) return reply.code(400).send({ ok: false, reason: 'Password baru harus berbeda dari password lama.' });
    const { changeOwnPassword } = await import('./users.js');
    const r = await changeOwnPassword(s.userId, current, next);
    if (r !== 'ok') return reply.code(r === 'wrong-current' ? 400 : 404).send({ ok: false, reason: r === 'wrong-current' ? 'Password lama salah.' : 'User tidak ditemukan.' });
    req.log.info({ user: s.user }, 'own password changed');
    return { ok: true };
  });

  app.post('/admin/api/logout', async (req, reply) => {
    // Logging out takes an agent off duty: no more auto-assigned chats.
    const s0 = session(req);
    if (s0.ok && s0.role === 'agent' && s0.userId) {
      await (await db()).query(`UPDATE team_agents SET status='off_duty', idle_since=NULL, updated_at=NOW() WHERE admin_user_id=$1`, [s0.userId]);
      const { logAgentEventForUser } = await import('./agent-activity.js');
      await logAgentEventForUser(s0.userId, 'logout');
    }
    reply.header('set-cookie', `${COOKIE_NAME}=; HttpOnly; SameSite=Lax; Path=/; Max-Age=0`);
    return { ok: true };
  });

  // ── guards ──
  const requireAuth = (req: FastifyRequest, reply: FastifyReply): Session | null => {
    const s = session(req);
    if (!s.ok) { reply.code(401).send({ ok: false, reason: 'unauthorized' }); return null; }
    return s;
  };
  const requireRole = (req: FastifyRequest, reply: FastifyReply, check: (r: Role) => boolean): Session | null => {
    const s = requireAuth(req, reply);
    if (!s) return null;
    // RBAC: a menu permission the owner granted (preHandler below) passes the
    // old role check — e.g. a Viewer-type role with Campaign › Edit. Never for
    // user management (owner only).
    const granted = (req as FastifyRequest & { rbacGrant?: boolean }).rbacGrant && check !== canManageUsers;
    if (!granted && !check(s.role!)) { reply.code(403).send({ ok: false, reason: 'forbidden' }); return null; }
    return s;
  };

  // RBAC (owner 2026-12-05) — menu access on the server. Guard context: see
  // src/admin/rbac.ts header (protects / false trigger / bypass). Also makes a
  // disabled user or a changed base role effective within 30 s instead of at
  // the next login (the role in the 24 h cookie is checked against the DB).
  app.addHook('preHandler', async (req, reply) => {
    if (!req.url.startsWith('/admin/api/') || req.url.startsWith('/admin/api/login') || req.url.startsWith('/admin/api/logout')) return;
    const s = session(req);
    if (!s.ok || !s.userId) return;
    const acc = await accessForUser(s.userId);
    if (!acc || !acc.active || acc.role !== s.role) {
      reply.header('set-cookie', `${COOKIE_NAME}=; HttpOnly; SameSite=Lax; Path=/; Max-Age=0`);
      return reply.code(401).send({ ok: false, reason: 'session ended — sign in again' });
    }
    const [path, query = ''] = req.url.split('?');
    const rule = routeRule(req.method, path!, query);
    if (!rule) return;
    if (!satisfies(acc.access, rule)) {
      const menu = MENUS.find((m) => m.id === rule.menus[0])?.label;
      const act = rule.action ? ACTIONS.find((a) => a.id === rule.action)?.label : null;
      return reply.code(403).send({ ok: false, reason: act && (!menu || satisfiesMenuOnly(acc.access, rule)) ? `Tidak punya akses: ${act}.` : `Tidak punya akses ${rule.need === 'edit' ? 'ubah' : 'lihat'} menu ${menu}.` });
    }
    (req as FastifyRequest & { rbacGrant?: boolean }).rbacGrant = true;
  });
  const satisfiesMenuOnly = (a: Parameters<typeof satisfies>[0], rule: NonNullable<ReturnType<typeof routeRule>>) => satisfies(a, { ...rule, action: undefined });

  // A manager assigned to markets (owner 2026-11-09) reaches only those
  // markets' data: every per-market endpoint lives under
  // /admin/api/markets/:market/…, so one check here covers them all.
  // Guard context: protects market A's chats / settings from market B's
  // manager. False trigger: a manager whose markets were changed while signed
  // in sees 403 on the old market for up to 30 s (cache). Bypass: none needed —
  // the owner (or an unassigned manager) sees every market.
  app.addHook('preHandler', async (req, reply) => {
    const mm = /^\/admin\/api\/markets\/([A-Za-z]{2,5})(?:\/|$|\?)/.exec(req.url);
    if (!mm) return;
    const s = session(req);
    if (!s.ok) return;
    const allowed = await allowedMarkets(s.userId, s.role);
    if (allowed && !allowed.includes(mm[1]!.toUpperCase())) return reply.code(403).send({ ok: false, reason: 'market not assigned to you' });
  });

  // ── markets (Market menu, owner request 2026-10-20) ──
  // Any signed-in role reads the list (the dashboard's market filter); only the
  // owner adds or renames a market. Companies inside a market stay canEditConfig.
  app.get('/admin/api/markets', async (req, reply) => {
    const s = requireAuth(req, reply);
    if (!s) return;
    const allowed = await allowedMarkets(s.userId, s.role);
    const all = await listMarkets();
    return { ok: true, markets: allowed ? all.filter((m) => allowed.includes(m.code.toUpperCase())) : all };
  });
  app.post<{ Body: { code?: string; name?: string; defaultLang?: string; businessDescription?: string; starterPack?: string } }>('/admin/api/markets', async (req, reply) => {
    const s = requireRole(req, reply, canManageUsers);
    if (!s) return;
    const r = await createMarket(req.body ?? {}, s.user ?? 'owner');
    if (!r.ok) return reply.code(400).send(r);
    logger.info({ market: r.market.code, by: s.user }, 'market created');
    // Company type with a default knowledge pack (owner 2026-11-17): the new
    // market's AI can answer general questions from the first chat. A pack
    // failure (e.g. embeddings down) keeps the market — install it later.
    let starter: unknown = null;
    if (req.body?.starterPack) {
      const { applyStarterPack } = await import('../kb/apply-starter.js');
      starter = await applyStarterPack(r.market.code, req.body.starterPack, s.user ?? 'owner')
        .catch((err) => ({ ok: false, reason: `Default knowledge not installed: ${String(err instanceof Error ? err.message : err)}` }));
    }
    return { ...r, starter };
  });
  // Default knowledge per company type (src/kb/starter-packs.ts).
  app.get('/admin/api/starter-packs', async (req, reply) => {
    if (!requireAuth(req, reply)) return;
    const { STARTER_PACKS } = await import('../kb/starter-packs.js');
    return { ok: true, packs: Object.entries(STARTER_PACKS).map(([type, p]) => ({ type, title: p.title, questions: p.categories.reduce((n, c) => n + c.items.length, 0), categories: p.categories.map((c) => c.name) })) };
  });
  app.post<{ Params: { market: string }; Body: { type?: string } }>('/admin/api/markets/:market/starter-pack', async (req, reply) => {
    const s = requireRole(req, reply, canManageUsers);
    if (!s) return;
    const { applyStarterPack } = await import('../kb/apply-starter.js');
    const r = await applyStarterPack(req.params.market, String(req.body?.type ?? ''), s.user ?? 'owner');
    if (!r.ok) return reply.code(400).send(r);
    return r;
  });
  app.patch<{ Params: { market: string }; Body: { name?: string; defaultLang?: string; aiMarket?: string | null; businessDescription?: string } }>('/admin/api/markets/:market', async (req, reply) => {
    const s = requireRole(req, reply, canManageUsers);
    if (!s) return;
    const r = await updateMarket(req.params.market, req.body ?? {}, s.user ?? 'owner');
    if (!r.ok) return reply.code(400).send(r);
    logger.info({ market: req.params.market, by: s.user }, 'market updated');
    return r;
  });

  // ── ReqAI auto-fix queue (docs/reqai-auto-fix.md, owner 2026-10-30) ──
  app.get('/admin/api/reqai/queue', async (req, reply) => {
    if (!requireRole(req, reply, (r) => r === 'owner' || r === 'manager')) return;
    const { reqAiQueue, reqAiPaused } = await import('./reqai-sync.js');
    const { reqAiCapabilities } = await import('../connectors/reqai/client.js');
    return { ok: true, paused: await reqAiPaused(), capabilities: reqAiCapabilities(), tickets: await reqAiQueue() };
  });
  app.post<{ Body: { paused?: boolean } }>('/admin/api/reqai/pause', async (req, reply) => {
    const s = requireRole(req, reply, (r) => r === 'owner'); if (!s) return;
    const { setReqAiPaused } = await import('./reqai-sync.js');
    await setReqAiPaused(req.body?.paused !== false, s.user ?? 'owner');
    return { ok: true, paused: req.body?.paused !== false };
  });

  // ── config ──
  app.get<{ Params: { market: string } }>('/admin/api/markets/:market/config', async (req, reply) => {
    if (!requireAuth(req, reply)) return;
    return { ok: true, config: await listConfig(req.params.market) };
  });

  app.put<{ Params: { market: string; key: string }; Body: { value: unknown } }>(
    '/admin/api/markets/:market/config/:key', async (req, reply) => {
      const s = requireRole(req, reply, canEditConfig);
      if (!s) return;
      const bad = validateAlertValue(req.params.key, req.body?.value); // RRFX QA TC-SET-007
      if (bad) return reply.code(400).send({ ok: false, reason: bad });
      await setConfig(req.params.market, req.params.key, req.body?.value, s.user ?? 'unknown');
      logger.info({ market: req.params.market, key: req.params.key, by: s.user }, 'config override set');
      return { ok: true, value: await getConfig(req.params.market, req.params.key) };
    });

  // ── post-chat rating form per market (src/feedback/survey.ts, owner 2026-12-05) ──
  app.get<{ Params: { market: string } }>('/admin/api/markets/:market/feedback-survey', async (req, reply) => {
    if (!requireAuth(req, reply)) return;
    const { marketSurveyByCode } = await import('../feedback/survey.js');
    const r = await marketSurveyByCode(req.params.market);
    return { ok: true, card: r.card, default: r.base, custom: r.custom, lang: r.lang, kind: r.kind };
  });
  app.put<{ Params: { market: string }; Body: { card?: unknown; reset?: boolean } }>('/admin/api/markets/:market/feedback-survey', async (req, reply) => {
    const s = requireRole(req, reply, canEditConfig);
    if (!s) return;
    const { marketSurveyByCode, sanitizeSurvey } = await import('../feedback/survey.js');
    if (req.body?.reset) {
      await setConfig(req.params.market, 'feedback_survey', null, s.user ?? 'unknown');
    } else {
      const cur = await marketSurveyByCode(req.params.market);
      const v = sanitizeSurvey(req.body?.card, cur.base);
      if (!v.ok) return reply.code(400).send({ ok: false, reason: v.reason });
      await setConfig(req.params.market, 'feedback_survey', v.card, s.user ?? 'unknown');
    }
    logger.info({ market: req.params.market, by: s.user, reset: !!req.body?.reset }, 'feedback survey form saved');
    const r = await marketSurveyByCode(req.params.market);
    return { ok: true, card: r.card, default: r.base, custom: r.custom };
  });

  // ── reports / health / metrics (any authed role) ──
  app.get<{ Params: { market: string } }>('/admin/api/markets/:market/metrics', async (req, reply) => {
    if (!requireAuth(req, reply)) return;
    return { ok: true, metrics: await marketMetrics(req.params.market) };
  });

  // range 24h/7d/30d, or custom from/to (YYYY-MM-DD, max 92 days); brand = one
  // company — resolved to the canonical brands.name here (never raw input into SQL).
  app.get<{ Params: { market: string }; Querystring: { range?: string; from?: string; to?: string; brand?: string } }>(
    '/admin/api/markets/:market/reports', async (req, reply) => {
      if (!requireAuth(req, reply)) return;
      const range = (['24h', '7d', '30d', 'custom'].includes(req.query.range ?? '') ? req.query.range : '7d') as Range;
      const ymd = (v?: string) => (v && /^\d{4}-\d{2}-\d{2}$/.test(v) && !Number.isNaN(Date.parse(v)) ? v : undefined);
      const from = ymd(req.query.from), to = ymd(req.query.to);
      if (range === 'custom') {
        if (!from || !to) return reply.code(400).send({ ok: false, reason: 'Pick a From and To date.' });
        if (from > to) return reply.code(400).send({ ok: false, reason: '"From" must be before "To".' });
        if ((Date.parse(to) - Date.parse(from)) / 86_400_000 >= 92) return reply.code(400).send({ ok: false, reason: 'Pick at most 92 days.' });
      }
      let brand: string | null = null;
      if (req.query.brand?.trim()) {
        const b = (await (await db()).query<{ name: string }>(
          `SELECT b.name FROM brands b JOIN markets mk ON mk.id = b.market_id WHERE mk.code = $1 AND lower(b.name) = lower($2) ORDER BY (b.name = $2) DESC LIMIT 1`,
          [req.params.market.toUpperCase(), req.query.brand.trim()],
        )).rows[0];
        if (!b) return reply.code(400).send({ ok: false, reason: `Unknown company "${req.query.brand.slice(0, 40)}".` });
        brand = b.name;
      }
      return { ok: true, report: await buildReport(req.params.market, range, { from, to, brand }) };
    });

  // Overview → Top User Intents → the chats behind one row (owner 2026-10-29).
  app.get<{ Params: { market: string }; Querystring: { range?: string; intent?: string } }>(
    '/admin/api/markets/:market/reports/intent-chats', async (req, reply) => {
      if (!requireAuth(req, reply)) return;
      const range = (['24h', '7d', '30d'].includes(req.query.range ?? '') ? req.query.range : '7d') as '24h' | '7d' | '30d';
      const intent = (req.query.intent ?? '').trim();
      if (!/^[a-z0-9_]{1,64}$/.test(intent)) return reply.code(400).send({ ok: false, reason: 'Pick an intent.' });
      return { ok: true, report: await intentChats(req.params.market, range, intent) };
    });

  // Companies for report filters: brand names of this market.
  app.get<{ Params: { market: string } }>('/admin/api/markets/:market/reports/brands', async (req, reply) => {
    if (!requireAuth(req, reply)) return;
    const rows = (await (await db()).query<{ name: string }>(
      `SELECT DISTINCT ON (lower(b.name)) b.name FROM brands b JOIN markets mk ON mk.id = b.market_id WHERE mk.code = $1 AND b.name NOT ILIKE '%placeholder%' ORDER BY lower(b.name), b.id`,
      [req.params.market.toUpperCase()],
    )).rows;
    return { ok: true, brands: rows.map((r) => r.name) };
  });

  // MTD Chat Report (owner 2026-10-21): range (default month to date) vs the
  // period before, shifts, topics, brands, channels; same filters → Excel.
  type MtdQ = { from?: string; to?: string; company?: string; channel?: string; shift?: string; handled?: string; includeTests?: string };
  const mtdFilters = (q: MtdQ) => ({ from: q.from, to: q.to, company: q.company, channel: q.channel, shift: q.shift as 'all', handled: q.handled as 'all', includeTests: q.includeTests === '1' });
  app.get<{ Params: { market: string }; Querystring: MtdQ }>('/admin/api/markets/:market/reports/mtd-chats', async (req, reply) => {
    if (!requireAuth(req, reply)) return;
    const { mtdChatReport } = await import('./mtd-report.js');
    return { ok: true, report: await mtdChatReport(req.params.market, mtdFilters(req.query)) };
  });
  app.get<{ Params: { market: string }; Querystring: MtdQ }>('/admin/api/markets/:market/reports/mtd-chats.xlsx', async (req, reply) => {
    if (!requireAuth(req, reply)) return;
    const { mtdChatReport, mtdChatReportXlsx } = await import('./mtd-report.js');
    const report = await mtdChatReport(req.params.market, mtdFilters(req.query));
    const buf = await mtdChatReportXlsx(report, req.params.market);
    return reply.header('Content-Type', 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet')
      .header('Content-Disposition', `attachment; filename="mtd-chat-report-${req.params.market.toUpperCase()}-${report.from}_${report.to}.xlsx"`)
      .send(buf);
  });
  // AI CS error review (owner request 2026-10-23, ai-review.ts): Leader and
  // above + owner/manager mark a chat's AI handling as an error or not; an
  // error is reported to ReqAI. Error rate on Overview, list in Reports.
  app.put<{ Params: { market: string; id: string }; Body: { verdict?: string; category?: string | null; note?: string | null; issue?: string | null; improvement?: string | null } }>(
    '/admin/api/markets/:market/conversation/:id/ai-review', async (req, reply) => {
      const s = requireAuth(req, reply); if (!s || !s.userId) return;
      const { canReviewAi, setAiReview } = await import('./ai-review.js');
      const agent = s.role === 'agent' ? await agentForUser(s.userId, req.params.market) : null;
      if (!canReviewAi(s.role, agent)) return reply.code(403).send({ ok: false, reason: 'Only Leader level and above can mark AI errors.' });
      const verdict = req.body?.verdict;
      if (verdict !== 'error' && verdict !== 'not_error') return reply.code(400).send({ ok: false, reason: 'verdict must be error or not_error' });
      for (const k of ['note', 'issue', 'improvement'] as const) if (req.body?.[k] != null && typeof req.body[k] !== 'string') return reply.code(400).send({ ok: false, reason: `bad ${k}` });
      if (verdict === 'error' && !(req.body?.issue ?? '').trim()) return reply.code(400).send({ ok: false, reason: 'Write the issue identified — what the AI did wrong.' });
      if (verdict === 'error' && !(req.body?.note ?? '').trim()) return reply.code(400).send({ ok: false, reason: 'Write the expected result — what the AI should have done.' });
      const host = (req.headers['x-forwarded-host'] as string | undefined)?.split(',')[0]?.trim() || req.headers.host;
      const link = host ? `https://${host}/?chat=${Number(req.params.id)}` : null;
      const review = await setAiReview(req.params.market, Number(req.params.id), { verdict, category: req.body?.category ?? null, note: req.body?.note ?? null, issue: req.body?.issue ?? null, improvement: req.body?.improvement ?? null },
        { userId: s.userId, name: agent?.name ?? s.user ?? 'unknown' }, link);
      if (!review) return reply.code(404).send({ ok: false, reason: 'not found' });
      return { ok: true, review };
    });
  // AI CS Review page (ReqAI TKT-0555): the pending count + the oldest
  // unreviewed AI chat closed in the dates. Leader level and above + owner/manager.
  app.get<{ Params: { market: string }; Querystring: { from?: string; to?: string; after?: string } }>('/admin/api/markets/:market/ai-review/queue', async (req, reply) => {
    const s = requireAuth(req, reply); if (!s || !s.userId) return;
    const { canReviewAi, aiReviewQueue } = await import('./ai-review.js');
    const agent = s.role === 'agent' ? await agentForUser(s.userId, req.params.market) : null;
    if (!canReviewAi(s.role, agent)) return reply.code(403).send({ ok: false, reason: 'Only Leader level and above can review AI conversations.' });
    return { ok: true, ...(await aiReviewQueue(req.params.market, { from: req.query.from, to: req.query.to, after: req.query.after ? Number(req.query.after) : undefined })) };
  });

  app.delete<{ Params: { market: string; id: string } }>('/admin/api/markets/:market/conversation/:id/ai-review', async (req, reply) => {
    const s = requireAuth(req, reply); if (!s || !s.userId) return;
    const { canReviewAi, clearAiReview } = await import('./ai-review.js');
    const agent = s.role === 'agent' ? await agentForUser(s.userId, req.params.market) : null;
    if (!canReviewAi(s.role, agent)) return reply.code(403).send({ ok: false, reason: 'Only Leader level and above can mark AI errors.' });
    await clearAiReview(Number(req.params.id));
    return { ok: true };
  });
  app.get<{ Params: { market: string }; Querystring: { range?: string; from?: string; to?: string; company?: string } }>('/admin/api/markets/:market/reports/ai-error-rate', async (req, reply) => {
    if (!requireAuth(req, reply)) return;
    const { aiErrorTotals } = await import('./ai-review.js');
    const company = req.query.company?.trim() || undefined;
    // 'custom' = whole Manila days from/to (Report → Summary's Custom range).
    if (req.query.range === 'custom') return { ok: true, range: 'custom', totals: await aiErrorTotals(req.params.market, { from: req.query.from, to: req.query.to, company }) };
    const range = ['24h', '7d', '30d'].includes(req.query.range ?? '') ? req.query.range : '7d';
    return { ok: true, range, totals: await aiErrorTotals(req.params.market, { range, company }) };
  });
  app.get<{ Params: { market: string }; Querystring: { from?: string; to?: string; company?: string; verdict?: string } }>('/admin/api/markets/:market/reports/ai-errors', async (req, reply) => {
    if (!requireAuth(req, reply)) return;
    const { aiErrorReport, AI_ERROR_CATEGORIES } = await import('./ai-review.js');
    return { ok: true, categories: AI_ERROR_CATEGORIES, report: await aiErrorReport(req.params.market, req.query) };
  });
  // Likes & dislikes from the web chat (owner request 2026-10-23, chat-ratings.ts).
  app.get<{ Params: { market: string }; Querystring: { from?: string; to?: string; company?: string; rating?: string; handled?: string; includeTests?: string } }>(
    '/admin/api/markets/:market/reports/chat-ratings', async (req, reply) => {
      const session = requireAuth(req, reply);
      if (!session) return;
      const own = session.role === 'agent' && session.userId ? await agentForUser(session.userId, req.params.market) : null;
      if (session.role === 'agent' && !own) return reply.code(403).send({ ok: false, reason: 'agent profile is not linked' });
      const { chatRatingsReport } = await import('./chat-ratings.js');
      const q = req.query;
      return { ok: true, report: await chatRatingsReport(req.params.market, {
        from: q.from, to: q.to, company: q.company || undefined,
        rating: q.rating === 'like' || q.rating === 'dislike' ? q.rating : 'all',
        handled: q.handled === 'chatbot' || q.handled === 'human' ? q.handled : 'all',
        includeTests: q.includeTests === '1',
      }, own?.id) };
    });
  // Daily summary: chats / escalated to human / settled by AI for one day.
  app.get<{ Params: { market: string }; Querystring: { date?: string; includeTests?: string } }>(
    '/admin/api/markets/:market/reports/daily', async (req, reply) => {
      if (!requireAuth(req, reply)) return;
      return { ok: true, daily: await dailySummary(req.params.market, req.query.date, req.query.includeTests === '1') };
    });

  app.get<{ Params: { market: string }; Querystring: { range?: string; from?: string; to?: string } }>(
    '/admin/api/markets/:market/conversation-volume', async (req, reply) => {
      if (!requireAuth(req, reply)) return;
      const q = req.query;
      const range = (['24h', '7d', '30d', 'custom'].includes(q.range ?? '') ? q.range : '7d') as Range;
      const dateRe = /^\d{4}-\d{2}-\d{2}$/;
      if (range === 'custom' && (!dateRe.test(q.from ?? '') || !dateRe.test(q.to ?? ''))) {
        return reply.code(400).send({ ok: false, reason: 'from/to must be YYYY-MM-DD for a custom range' });
      }
      const data = await buildConversationVolume(req.params.market, range, q.from, q.to);
      return { ok: true, data };
    });

  app.get<{ Params: { market: string } }>('/admin/api/markets/:market/health', async (req, reply) => {
    if (!requireAuth(req, reply)) return;
    return { ok: true, health: await buildHealth(req.params.market) };
  });

  app.get<{ Params: { market: string }; Querystring: { q?: string; archived?: string; from?: string; to?: string } }>('/admin/api/markets/:market/traffic', async (req, reply) => {
    const s = requireAuth(req, reply); if (!s) return;
    const DAYT = /^\d{4}-\d{2}-\d{2}$/;
    const from = req.query.from && DAYT.test(req.query.from) ? req.query.from : null;
    const to = req.query.to && DAYT.test(req.query.to) ? req.query.to : null;
    if (from && to && from > to) return reply.code(400).send({ ok: false, reason: 'Tanggal "Dari" harus sebelum "Sampai".' });
    const agent = s.role === 'agent' && s.userId ? await agentForUser(s.userId, req.params.market) : null;
    if (s.role === 'agent' && !agent) return reply.code(403).send({ ok: false, reason: 'agent profile is not linked' });
    // Agents see ONLY the chats handed off to them (owner decision
    // 2026-10-01; before, their team's still-on-bot chats were listed too).
    // Owners/managers/viewers see all traffic. Message content stays visible
    // (owner decision 2026-09-24).
    // By Level (owner rule 2026-10-22): CS → the chats of their team's brands;
    // Senior and above → every brand.
    const scope = agent ? (seesAllTraffic(agent) ? 'all' : 'brands') : 'own';
    return { ok: true, traffic: await listTraffic(req.params.market, agent?.id, false, null, s.userId ?? null, (req.query.q ?? '').slice(0, 100), req.query.archived === '1', scope, { from, to }) };
  });
  // Archive page: archived chats with filters (company, date, category, channel, search).
  app.get<{ Params: { market: string }; Querystring: { company?: string; from?: string; to?: string; category?: string; channel?: string; q?: string; offset?: string; aiReview?: string; agent?: string } }>(
    '/admin/api/markets/:market/archive', async (req, reply) => {
      const s = requireAuth(req, reply); if (!s) return;
      const agent = s.role === 'agent' && s.userId ? await agentForUser(s.userId, req.params.market) : null;
      if (s.role === 'agent' && !agent) return reply.code(403).send({ ok: false, reason: 'agent profile is not linked' });
      const { company, from, to, category, channel, q, offset, aiReview, agent: agentFilter } = req.query;
      // A reversed range is refused instead of an empty list (JavaFX QA ADM-007).
      if (from && to && /^\d{4}-\d{2}-\d{2}$/.test(from) && /^\d{4}-\d{2}-\d{2}$/.test(to) && from > to) return reply.code(400).send({ ok: false, reason: 'Tanggal "Dari" harus sebelum "Sampai".' });
      // Senior and above: the whole market's Archive (owner 2026-10-21; Senior 2026-10-27).
      const r = await listArchive(req.params.market, { company, from, to, category, channel, q: (q ?? '').slice(0, 100), offset: Number(offset) || 0, agentId: agent && !seesWholeArchive(agent) ? agent.id : null, aiReview, agent: Number(agentFilter) || null });
      return { ok: true, ...r, pageSize: ARCHIVE_PAGE, categories: Object.entries(ARCHIVE_CATEGORIES).map(([id, c]) => ({ id, label: c.label })) };
    });
  // An agent may not message an ENDED chat that isn't theirs without
  // reopening it (owner request 2026-10-07: past chats are reviewable by the
  // team; reopening is the deliberate step that makes it theirs).
  const endedNotMine = async (convId: number, agentId: number): Promise<boolean> =>
    !!(await (await db()).query<{ x: boolean }>(
      `SELECT true x FROM conversations WHERE id = $1 AND (state = 'closed' OR archived_at IS NOT NULL) AND assigned_agent_id IS DISTINCT FROM $2`, [convId, agentId],
    )).rows[0]?.x;

  // Reopen an ended (closed / archived) chat for follow-up — owner request
  // 2026-10-07. Owners/managers any chat; an agent any chat in their team
  // scope (agentMayReview), which then becomes theirs.
  app.post<{ Params: { market: string; id: string } }>(
    '/admin/api/markets/:market/conversation/:id/reopen', async (req, reply) => {
      const s = requireAuth(req, reply); if (!s) return;
      const convId = Number(req.params.id);
      let agentId: number | null = null;
      if (s.role === 'agent') {
        const agent = s.userId ? await agentForUser(s.userId, req.params.market) : null;
        if (!agent || !(await agentMayReview(s.userId!, req.params.market, convId))) return reply.code(403).send({ ok: false, reason: 'You can reopen only a past chat of your team.' });
        agentId = agent.id;
      } else if (!canEditConfig(s.role!)) return reply.code(403).send({ ok: false, reason: 'forbidden' });
      const ok = await reopenConversation(req.params.market, convId, agentId);
      if (!ok) return reply.code(404).send({ ok: false, reason: 'not found' });
      logger.info({ conv: convId, by: s.user, agentId }, 'conversation reopened for follow-up');
      return { ok: true };
    });

  // Move a chat into / out of the Traffic archive. Same permission as closing a
  // chat: owners/managers any chat, an agent only a chat assigned to them.
  app.post<{ Params: { market: string; id: string }; Body: { archived?: boolean } }>(
    '/admin/api/markets/:market/conversation/:id/archive', async (req, reply) => {
      const s = requireAuth(req, reply); if (!s) return;
      if (s.role !== 'agent' && !canEditConfig(s.role!)) return reply.code(403).send({ ok: false, reason: 'forbidden' });
      if (s.role === 'agent' && !(await agentOwnsConversation(s.userId!, req.params.market, Number(req.params.id)))) {
        return reply.code(403).send({ ok: false, reason: 'not assigned to this agent' });
      }
      const ok = await setArchived(req.params.market, Number(req.params.id), req.body?.archived !== false, s.user ?? 'console');
      if (!ok) return reply.code(404).send({ ok: false, reason: 'not found' });
      return { ok: true };
    });

  // Operator queue: conversations handed off from the AI to a human, so an
  // operator can find and work them without digging through Reports.
  app.get<{ Params: { market: string } }>('/admin/api/markets/:market/handoffs', async (req, reply) => {
    const s = requireAuth(req, reply); if (!s) return;
    const agent = s.role === 'agent' && s.userId ? await agentForUser(s.userId, req.params.market) : null;
    if (s.role === 'agent' && !agent) return reply.code(403).send({ ok: false, reason: 'agent profile is not linked' });
    return { ok: true, handoffs: await listHandoffs(req.params.market, agent?.id, agent?.groupId) };
  });

  // Customer Feedback: the rich post-chat survey (own widget only, distinct
  // from the free-text CSAT surfaced in Reports "customers" stars).
  app.get<{ Params: { market: string }; Querystring: { days?: string; from?: string; to?: string; company?: string; rating?: string; resolved?: string; limit?: string } }>(
    '/admin/api/markets/:market/feedback', async (req, reply) => {
      const s = requireAuth(req, reply); if (!s) return;
      const agent = s.role === 'agent' && s.userId ? await agentForUser(s.userId, req.params.market) : null;
      if (s.role === 'agent' && !agent) return reply.code(403).send({ ok: false, reason: 'agent profile is not linked' });
      const q = req.query;
      const dates = feedbackDates(q.from, q.to);
      if ((q.from != null || q.to != null) && !dates) return reply.code(400).send({ ok: false, reason: 'Invalid feedback date range.' });
      const feedback = await listFeedback(req.params.market, {
        dates: dates ?? undefined,
        days: q.days ? Number(q.days) : undefined,
        company: q.company,
        rating: q.rating,
        resolved: q.resolved === 'true' ? true : q.resolved === 'false' ? false : undefined,
        // An agent shouldn't see feedback for chats they personally handled —
        // it reads as grading their own work. Owner/manager/viewer see everything.
        excludeAgentId: agent?.id,
        limit: q.limit ? Number(q.limit) : undefined,
      });
      return { ok: true, feedback };
    });

  app.get<{ Params: { market: string }; Querystring: { days?: string; from?: string; to?: string } }>(
    '/admin/api/markets/:market/feedback/summary', async (req, reply) => {
      const s = requireAuth(req, reply); if (!s) return;
      const agent = s.role === 'agent' && s.userId ? await agentForUser(s.userId, req.params.market) : null;
      if (s.role === 'agent' && !agent) return reply.code(403).send({ ok: false, reason: 'agent profile is not linked' });
      const { from, to, days } = req.query;
      const dates = feedbackDates(from, to);
      if ((from != null || to != null) && !dates) return reply.code(400).send({ ok: false, reason: 'Invalid feedback date range.' });
      const byHandler = await feedbackSummary(req.params.market, days ? Number(days) : undefined, agent?.id, dates ?? undefined);
      return { ok: true, summary: byHandler.all, byHandler };
    });

  // Drill into one conversation (slowest-reply click-through).
  // Sneak Peek: the member's unsent draft (memory only, src/lib/sneak-peek.ts).
  // Same access as the conversation itself; polled while a chat is open.
  app.get<{ Params: { market: string; id: string } }>('/admin/api/markets/:market/conversation/:id/sneak-peek', async (req, reply) => {
    const s = requireAuth(req, reply); if (!s) return;
    const convId = Number(req.params.id);
    if (s.role === 'agent') {
      const sup = await import('./supervise.js');
      const ok = !!s.userId && ((await agentOwnsConversation(s.userId, req.params.market, convId)) || (await sup.isSupervising(convId, s.userId)) || (await sup.agentMaySupervise(s.userId, req.params.market, convId)) || (await agentMayViewTraffic(s.userId, req.params.market, convId)));
      if (!ok) return reply.code(403).send({ ok: false, reason: 'not assigned to this agent' });
    }
    const row = (await (await db()).query<{ key: string; state: string; last_at: Date | null }>(
      `SELECT c.livechat_chat_id key, c.state,
              (SELECT max(m.created_at) FROM messages m WHERE m.conversation_id = c.id AND m.role = 'customer') last_at
         FROM conversations c JOIN markets mk ON mk.id = c.market_id WHERE c.id = $1 AND mk.code = $2`,
      [convId, req.params.market.toUpperCase()],
    )).rows[0];
    if (!row) return reply.code(404).send({ ok: false, reason: 'not found' });
    const peek = await import('../lib/sneak-peek.js');
    if (row.state !== 'open') { peek.clearDraft(row.key); return { ok: true, draft: null }; }
    const d = peek.getDraft(row.key);
    // A draft older than the member's latest message was that message — it's sent now.
    if (d && row.last_at && new Date(row.last_at).getTime() >= d.at) { peek.clearDraft(row.key); return { ok: true, draft: null }; }
    return { ok: true, draft: d ? { text: d.text, at: new Date(d.at).toISOString() } : null, lastCustomerAt: row.last_at ? new Date(row.last_at).toISOString() : null };
  });

  // Console translator (owner request 2026-10-14): Tagalog ⇄ English for the
  // transcript — the toggle and a message's hover button (mode 'en' / 'tl',
  // or 'auto'). Same access bar as opening the
  // chat; internal only, nothing is sent to the customer.
  app.post<{ Params: { market: string; id: string }; Body: { messageIds?: unknown; mode?: unknown } }>(
    '/admin/api/markets/:market/conversation/:id/translate', async (req, reply) => {
      const s = requireAuth(req, reply); if (!s) return;
      const convId = Number(req.params.id);
      if (s.role === 'agent') {
        const sup = await import('./supervise.js');
        const ok = !!s.userId && ((await agentOwnsConversation(s.userId, req.params.market, convId)) || (await sup.isSupervising(convId, s.userId))
          || (await sup.agentMaySupervise(s.userId, req.params.market, convId)) || (await agentMayReview(s.userId, req.params.market, convId)) || (await agentMayViewTraffic(s.userId, req.params.market, convId)));
        if (!ok) return reply.code(403).send({ ok: false, reason: 'not assigned to this agent' });
      }
      const inMarket = (await (await db()).query('SELECT 1 FROM conversations c JOIN markets m ON m.id = c.market_id WHERE c.id = $1 AND m.code = $2', [convId, req.params.market.toUpperCase()])).rowCount;
      if (!inMarket) return reply.code(404).send({ ok: false, reason: 'not found' });
      const ids = Array.isArray(req.body?.messageIds) ? req.body.messageIds.map(Number) : [];
      const mode = req.body?.mode === 'auto' || req.body?.mode === 'tl' ? req.body.mode : 'en';
      const { translateMessages } = await import('./translate.js');
      try {
        return { ok: true, translations: await translateMessages(convId, ids, mode) };
      } catch (err) {
        req.log.warn({ err: String(err), convId }, 'console translate failed');
        return reply.code(502).send({ ok: false, reason: 'translation failed — try again' });
      }
    });

  // Agent reply → Tagalog before it is sent (owner request 2026-10-17): the
  // console calls this on Send when the "Translate to English" toggle is on.
  // Returns the text only — the reply itself still goes through /reply. Same
  // access bar as the transcript translate route above.
  app.post<{ Params: { market: string; id: string }; Body: { text?: unknown; target?: unknown } }>(
    '/admin/api/markets/:market/conversation/:id/translate-reply', async (req, reply) => {
      const s = requireAuth(req, reply); if (!s) return;
      const convId = Number(req.params.id);
      if (s.role === 'agent') {
        const sup = await import('./supervise.js');
        const ok = !!s.userId && ((await agentOwnsConversation(s.userId, req.params.market, convId)) || (await sup.isSupervising(convId, s.userId))
          || (await sup.agentMaySupervise(s.userId, req.params.market, convId)) || (await agentMayReview(s.userId, req.params.market, convId)) || (await agentMayViewTraffic(s.userId, req.params.market, convId)));
        if (!ok) return reply.code(403).send({ ok: false, reason: 'not assigned to this agent' });
      }
      const inMarket = (await (await db()).query('SELECT 1 FROM conversations c JOIN markets m ON m.id = c.market_id WHERE c.id = $1 AND m.code = $2', [convId, req.params.market.toUpperCase()])).rowCount;
      if (!inMarket) return reply.code(404).send({ ok: false, reason: 'not found' });
      const { translateReply, MAX_REPLY_CHARS } = await import('./translate.js');
      const target = req.body?.target === 'en' ? 'en' : 'tl'; // older console builds send none → Tagalog
      const text = typeof req.body?.text === 'string' ? req.body.text : '';
      if (!text.trim()) return reply.code(400).send({ ok: false, reason: 'empty reply' });
      if (text.length > MAX_REPLY_CHARS) return reply.code(400).send({ ok: false, reason: `reply too long to translate (max ${MAX_REPLY_CHARS} characters)` });
      try {
        return { ok: true, text: await translateReply(convId, text, target) };
      } catch (err) {
        req.log.warn({ err: String(err), convId }, 'console reply translate failed');
        return reply.code(502).send({ ok: false, reason: 'translation failed' });
      }
    });

  app.get<{ Params: { market: string; id: string } }>('/admin/api/markets/:market/conversation/:id', async (req, reply) => {
    const s = requireAuth(req, reply); if (!s) return;
    const convId = Number(req.params.id);
    const sup = await import('./supervise.js');
    // An agent may open a chat they own, OR one they supervise / may supervise
    // (a teammate's chat) — read-only + internal notes for those.
    const supervising = !!s.userId && await sup.isSupervising(convId, s.userId);
    if (s.role === 'agent') {
      const ok = !!s.userId && ((await agentOwnsConversation(s.userId, req.params.market, convId)) || supervising || (await sup.agentMaySupervise(s.userId, req.params.market, convId))
        || (await agentMayReview(s.userId, req.params.market, convId)) || (await agentMayViewTraffic(s.userId, req.params.market, convId)));
      if (!ok) return reply.code(403).send({ ok: false, reason: 'not assigned to this agent' });
    }
    const detail = await conversationDetail(req.params.market, convId);
    if (!detail) return reply.code(404).send({ ok: false, reason: 'not found' });
    // canClaim: an agent looking at a still-unassigned chat of their team can
    // "Take this chat" (claim route below).
    // Not for the agent who missed it (#72459): it went on to someone else.
    const myAgentC = s.role === 'agent' && s.userId ? await agentForUser(s.userId, req.params.market) : null;
    const canClaim = s.role === 'agent' && detail.assignedAgentId === null && !detail.closed
      && !(myAgentC && (await missedAndReassigned(myAgentC.id, convId)) != null);
    const myAgent = s.role === 'agent' && s.userId ? await agentForUser(s.userId, req.params.market) : null;
    const isHandler = !!myAgent && detail.assignedAgentId === myAgent.id;
    // Supervise is offered on a human-handled open chat that isn't your own.
    const canSupervise = !detail.closed && detail.assignedAgentId != null && !isHandler
      && (s.role === 'owner' || s.role === 'manager' || (s.role === 'agent' && !!s.userId && await sup.agentMaySupervise(s.userId, req.params.market, convId)));
    // Also on a chat the AI is still handling (JavaFX QA ADM-033, 2026-12-08).
    const canTakeOver = !detail.closed && !isHandler && await canTakeOverWithLiveSupport(req.params.market, convId, s.role)
      && !!s.userId && await sup.mayTakeOver(s.role ?? '', s.userId, req.params.market, convId);
    const canHandOver = !detail.closed && !!s.userId && await mayHandOver(s.role ?? '', s.userId, convId);
    // Past chats (owner request 2026-10-07): an agent reviewing a teammate's
    // ended chat reads it only; "Reopen for follow-up" takes it back.
    const ended = detail.closed
      || !!(await (await db()).query<{ a: boolean }>('SELECT archived_at IS NOT NULL a FROM conversations WHERE id = $1', [convId])).rows[0]?.a;
    const canReopen = ended && (s.role === 'owner' || s.role === 'manager' || (s.role === 'agent' && !!s.userId && await agentMayReview(s.userId, req.params.market, convId)));
    // Read-only for an agent: someone else's chat they may only review, or an
    // ENDED chat not assigned to them (reply needs "Reopen for follow-up").
    const reviewOnly = s.role === 'agent' && !isHandler && !supervising && !!s.userId
      && (ended || !(await agentOwnsConversation(s.userId, req.params.market, convId)));
    // The same member's open chat with ANOTHER agent (TKT-0625) → a console
    // banner; the handler (or a supervisor / manager) may move this chat there.
    const sameMemberOpen = detail.closed || detail.assignedAgentId == null ? []
      : (await sameMemberOpenChats(convId)).filter((x) => x.agentId !== detail.assignedAgentId);
    const canMoveToSameMember = sameMemberOpen.length > 0 && (isHandler || supervising || s.role === 'owner' || s.role === 'manager');
    const { conversationLocalLang } = await import('./translate.js');
    const localLang = await conversationLocalLang(convId);
    return { ok: true, conversation: {
      ...detail, localLang, canClaim, isHandler, supervising, canSupervise, canTakeOver, canHandOver, canReopen, reviewOnly, sameMemberOpen, canMoveToSameMember,
      notes: await sup.notesOf(convId), supervisors: (await sup.supervisorsOf(convId)).map((x) => x.name),
      // Fast Reply (canned-responses.ts): only for someone who can reply here.
      fastReplies: ended || reviewOnly || (supervising && !isHandler) ? { event: null, replies: [] }
        : await (await import('./canned-responses.js')).fastRepliesFor(req.params.market, convId, { id: s.userId ?? null, user: s.user ?? '' }).catch(() => ({ event: null, replies: [] })),
    } };
  });

  // Supervise a chat another agent is handling, and stop.
  app.post<{ Params: { market: string; id: string } }>('/admin/api/markets/:market/conversation/:id/supervise', async (req, reply) => {
    const s = requireAuth(req, reply); if (!s || !s.userId) return;
    const convId = Number(req.params.id);
    const sup = await import('./supervise.js');
    const allowed = s.role === 'owner' || s.role === 'manager' || (s.role === 'agent' && await sup.agentMaySupervise(s.userId, req.params.market, convId));
    if (!allowed) return reply.code(403).send({ ok: false, reason: 'You can only supervise a chat a teammate is handling.' });
    await sup.startSupervise(convId, s.userId, s.user ?? 'supervisor');
    return { ok: true };
  });
  app.delete<{ Params: { market: string; id: string } }>('/admin/api/markets/:market/conversation/:id/supervise', async (req, reply) => {
    const s = requireAuth(req, reply); if (!s || !s.userId) return;
    const { stopSupervise } = await import('./supervise.js');
    await stopSupervise(Number(req.params.id), s.userId);
    return { ok: true };
  });

  // Take over: a supervisor / teammate becomes the handling agent. The
  // customer keeps seeing the original agent's name (see supervise.takeOver).
  app.post<{ Params: { market: string; id: string }; Body: { force?: boolean } }>('/admin/api/markets/:market/conversation/:id/takeover', async (req, reply) => {
    const s = requireAuth(req, reply); if (!s || !s.userId) return;
    const convId = Number(req.params.id);
    if (!(await canTakeOverWithLiveSupport(req.params.market, convId, s.role))) return reply.code(409).send({ ok: false, reason: 'Live support tidak aktif.' });
    const sup = await import('./supervise.js');
    if (!(await sup.mayTakeOver(s.role ?? '', s.userId, req.params.market, convId))) return reply.code(403).send({ ok: false, reason: 'You can only take over a chat you supervise or a teammate is handling.' });
    // force = the owner / manager bypass of the one-take-over-at-a-time guard (supervise.ts).
    const canForce = s.role === 'owner' || s.role === 'manager';
    const r = await sup.takeOver(convId, s.userId, s.user ?? 'agent', canForce && req.body?.force === true);
    if (!r) return reply.code(409).send({ ok: false, reason: 'This chat is closed.' });
    if ('alreadyTakenBy' in r) {
      return reply.code(409).send({ ok: false, alreadyTakenBy: r.alreadyTakenBy, canForce,
        reason: `${r.alreadyTakenBy} has already taken over this chat — only one agent can handle it.${canForce ? '' : ' Ask a manager to hand it over if you need it.'}` });
    }
    return { ok: true, takenOverFrom: r.previous, by: r.taker };
  });

  // Hand over a chat to another agent: owner/manager, or an agent supervising it.
  const mayHandOver = async (role: string, userId: number, convId: number) => {
    if (role === 'owner' || role === 'manager') return true;
    const { isSupervising } = await import('./supervise.js');
    return role === 'agent' && await isSupervising(convId, userId);
  };
  app.get<{ Params: { market: string; id: string } }>('/admin/api/markets/:market/conversation/:id/transfer-targets', async (req, reply) => {
    const s = requireAuth(req, reply); if (!s || !s.userId) return;
    if (!(await mayHandOver(s.role ?? '', s.userId, Number(req.params.id)))) return reply.code(403).send({ ok: false, reason: 'Only a supervisor or manager can hand over a chat.' });
    const { transferTargets } = await import('./supervise.js');
    return { ok: true, agents: await transferTargets(Number(req.params.id)) };
  });
  app.post<{ Params: { market: string; id: string }; Body: { agentId?: number } }>('/admin/api/markets/:market/conversation/:id/handover', async (req, reply) => {
    const s = requireAuth(req, reply); if (!s || !s.userId) return;
    const convId = Number(req.params.id);
    if (!(await mayHandOver(s.role ?? '', s.userId, convId))) return reply.code(403).send({ ok: false, reason: 'Only a supervisor or manager can hand over a chat.' });
    const agentId = Number(req.body?.agentId);
    if (!Number.isInteger(agentId) || agentId <= 0) return reply.code(400).send({ ok: false, reason: 'Pick an agent.' });
    const { handOver } = await import('./supervise.js');
    const r = await handOver(convId, agentId);
    if (!r) return reply.code(409).send({ ok: false, reason: 'This chat is closed or the agent was not found.' });
    if ('unavailable' in r) return reply.code(409).send({ ok: false, reason: `${r.unavailable} is unavailable for handover.` });
    const { publish } = await import('./agent-events.js');
    publish(agentId, { type: 'assigned', conversationId: convId, chatId: r.chatId });
    return { ok: true, from: r.previous, to: r.to };
  });

  // Auto-assign (JavaFX QA ADM-019): the system picks the agent — same rule as
  // a handoff (assignAvailableAgent: online + accepting, on the brand's team,
  // under their chat cap, fewest open chats first). Supervisors / managers only
  // (the hand-over bar). The AI stops on the chat; the picked agent gets the
  // live "assigned" alert and, like any auto-assignment, the missed-chat timer.
  app.post<{ Params: { market: string; id: string } }>('/admin/api/markets/:market/conversation/:id/auto-assign', async (req, reply) => {
    const s = requireAuth(req, reply); if (!s || !s.userId) return;
    const convId = Number(req.params.id);
    if (!(await canTakeOverWithLiveSupport(req.params.market, convId))) return reply.code(409).send({ ok: false, reason: 'Live support tidak aktif.' });
    if (!(await mayHandOver(s.role ?? '', s.userId, convId))) return reply.code(403).send({ ok: false, reason: 'Hanya supervisor / manager yang bisa auto-assign chat.' });
    const conn = await db();
    const cur = (await conn.query<{ state: string; agent: string | null; code: string }>(
      `SELECT c.state, ta.name agent, m.code FROM conversations c JOIN markets m ON m.id = c.market_id LEFT JOIN team_agents ta ON ta.id = c.assigned_agent_id WHERE c.id = $1`, [convId])).rows[0];
    if (!cur || cur.code !== req.params.market.toUpperCase()) return reply.code(404).send({ ok: false, reason: 'not found' });
    if (cur.state !== 'open') return reply.code(409).send({ ok: false, reason: 'Chat ini sudah ditutup.' });
    if (cur.agent) return reply.code(409).send({ ok: false, reason: `Chat ini sudah ditangani ${cur.agent}.` });
    const agentId = await assignAvailableAgent(convId);
    if (agentId == null) return reply.code(409).send({ ok: false, reason: 'Tidak ada CS yang online, Accepting dan masih punya slot di tim brand ini. Cek status agen dan Team › Groups (brand harus punya grup).' });
    const { nameFollowsHandler } = await import('./supervise.js');
    const name = (await conn.query<{ name: string }>('SELECT name FROM team_agents WHERE id = $1', [agentId])).rows[0]?.name ?? null;
    await conn.query(
      `UPDATE conversations SET ai_paused = TRUE, customer_agent_name = CASE WHEN $3::boolean THEN $2 ELSE COALESCE(customer_agent_name, $2) END WHERE id = $1`,
      [convId, name, await nameFollowsHandler(convId)]);
    const chat = (await conn.query<{ chat: string }>('SELECT livechat_chat_id chat FROM conversations WHERE id = $1', [convId])).rows[0]?.chat ?? '';
    const { publish } = await import('./agent-events.js');
    publish(agentId, { type: 'assigned', conversationId: convId, chatId: chat });
    req.log.info({ convId, agentId, by: s.user }, 'chat auto-assigned');
    return { ok: true, agentId, agentName: name };
  });

  // Move this chat to the agent who has the same member's other open chat
  // (TKT-0625). Only to THAT agent — not a general hand-over — so the
  // handling agent may do it too, not just a supervisor / manager.
  app.post<{ Params: { market: string; id: string }; Body: { otherId?: number } }>('/admin/api/markets/:market/conversation/:id/same-member-move', async (req, reply) => {
    const s = requireAuth(req, reply); if (!s || !s.userId) return;
    const convId = Number(req.params.id);
    const sup = await import('./supervise.js');
    const me = s.role === 'agent' ? await agentForUser(s.userId, req.params.market) : null;
    const cur = (await (await db()).query<{ a: number | null }>('SELECT assigned_agent_id a FROM conversations WHERE id = $1', [convId])).rows[0];
    const allowed = s.role === 'owner' || s.role === 'manager' || (s.role === 'agent' && ((!!me && cur?.a === me.id) || (await sup.isSupervising(convId, s.userId))));
    if (!allowed) return reply.code(403).send({ ok: false, reason: 'Only the handling agent, a supervisor or a manager can move this chat.' });
    const other = (await sameMemberOpenChats(convId)).find((x) => x.id === Number(req.body?.otherId));
    if (!other || other.agentId === cur?.a) return reply.code(409).send({ ok: false, reason: 'That chat is no longer open with another agent.' });
    const r = await sup.handOver(convId, other.agentId);
    if (!r) return reply.code(409).send({ ok: false, reason: 'This chat is closed.' });
    if ('unavailable' in r) return reply.code(409).send({ ok: false, reason: `${r.unavailable} is unavailable for handover.` });
    const { publish } = await import('./agent-events.js');
    publish(other.agentId, { type: 'assigned', conversationId: convId, chatId: r.chatId });
    return { ok: true, from: r.previous, to: r.to };
  });

  // CRM username recorded by CS on a chat (owner request 2026-10-02).
  app.put<{ Params: { market: string; id: string }; Body: { username?: string | null } }>('/admin/api/markets/:market/conversation/:id/member-username', async (req, reply) => {
    const s = requireAuth(req, reply); if (!s || !s.userId) return;
    if (s.role === 'viewer') return reply.code(403).send({ ok: false, reason: 'forbidden' });
    const convId = Number(req.params.id);
    if (s.role === 'agent') {
      const sup = await import('./supervise.js');
      const ok = (await agentOwnsConversation(s.userId, req.params.market, convId)) || (await sup.isSupervising(convId, s.userId));
      if (!ok) return reply.code(403).send({ ok: false, reason: 'not your chat' });
    }
    const u = (req.body?.username ?? '').trim();
    if (u.length > 60 || (u && !/^[\w.@+-]{2,60}$/.test(u))) return reply.code(400).send({ ok: false, reason: 'Username can only have letters, numbers and . _ @ + -' });
    const { setMemberUsername } = await import('./contacts.js');
    if (!(await setMemberUsername(req.params.market, convId, u || null))) return reply.code(404).send({ ok: false, reason: 'not found' });
    return { ok: true, username: u || null };
  });

  // Name / Email / Account no. on a chat, corrected by CS (JAVA QA ADMWA-026). Same access as the username above.
  app.put<{ Params: { market: string; id: string }; Body: { name?: string; email?: string; accountNo?: string } }>('/admin/api/markets/:market/conversation/:id/visitor', async (req, reply) => {
    const s = requireAuth(req, reply); if (!s || !s.userId) return;
    if (s.role === 'viewer') return reply.code(403).send({ ok: false, reason: 'forbidden' });
    const convId = Number(req.params.id);
    if (s.role === 'agent') {
      const sup = await import('./supervise.js');
      if (!(await agentOwnsConversation(s.userId, req.params.market, convId)) && !(await sup.isSupervising(convId, s.userId))) return reply.code(403).send({ ok: false, reason: 'not your chat' });
    }
    const str = (v: unknown) => (typeof v === 'string' ? v.replace(/\s+/g, ' ').trim() : '');
    const d = { name: str(req.body?.name), email: str(req.body?.email), accountNo: str(req.body?.accountNo) };
    if (d.name.length > 80) return reply.code(400).send({ ok: false, reason: 'Nama maksimal 80 karakter.' });
    if (d.email && (d.email.length > 120 || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(d.email))) return reply.code(400).send({ ok: false, reason: 'Format email tidak valid.' });
    if (d.accountNo && !/^[\w-]{3,30}$/.test(d.accountNo)) return reply.code(400).send({ ok: false, reason: 'No. akun hanya boleh huruf, angka, dan tanda hubung (3–30).' });
    const { setVisitorDetails } = await import('./contacts.js');
    if (!(await setVisitorDetails(req.params.market, convId, d))) return reply.code(404).send({ ok: false, reason: 'not found' });
    return { ok: true };
  });

  // Leads (owner 2026-11-17, src/admin/leads.ts): any signed-in role creates
  // and works leads; the CSV export is owner / manager.
  app.get<{ Params: { market: string }; Querystring: { status?: string; q?: string; conversationId?: string } }>('/admin/api/markets/:market/leads', async (req, reply) => {
    const s = requireAuth(req, reply); if (!s) return;
    const { listLeads } = await import('./leads.js');
    return { ok: true, leads: await listLeads(req.params.market, { status: req.query.status, q: (req.query.q ?? '').slice(0, 100), conversationId: Number(req.query.conversationId) || undefined }) };
  });
  app.get<{ Params: { market: string }; Querystring: { status?: string; q?: string } }>('/admin/api/markets/:market/leads.csv', async (req, reply) => {
    const s = requireRole(req, reply, canEditConfig); if (!s) return;
    const { listLeads, leadsCsv } = await import('./leads.js');
    const csv = leadsCsv(await listLeads(req.params.market, { status: req.query.status, q: (req.query.q ?? '').slice(0, 100) }));
    reply.header('content-type', 'text/csv; charset=utf-8').header('content-disposition', `attachment; filename="leads-${req.params.market.toLowerCase()}-${new Date().toISOString().slice(0, 10)}.csv"`);
    return csv;
  });
  app.post<{ Params: { market: string }; Body: Record<string, unknown> }>('/admin/api/markets/:market/leads', async (req, reply) => {
    const s = requireAuth(req, reply); if (!s) return;
    const { createLead } = await import('./leads.js');
    const r = await createLead(req.params.market, req.body ?? {}, s.user ?? 'unknown');
    if (!r.ok) return reply.code(400).send(r);
    logger.info({ market: req.params.market, lead: r.lead.id, conv: r.lead.conversationId, by: s.user }, 'lead created');
    return r;
  });
  app.patch<{ Params: { market: string; id: string }; Body: Record<string, unknown> }>('/admin/api/markets/:market/leads/:id', async (req, reply) => {
    const s = requireAuth(req, reply); if (!s) return;
    const { updateLead } = await import('./leads.js');
    const r = await updateLead(req.params.market, Number(req.params.id), req.body ?? {}, s.user ?? 'unknown');
    if (!r.ok) return reply.code(r.notFound ? 404 : 400).send({ ok: false, reason: r.reason });
    return r;
  });
  app.get<{ Params: { market: string; id: string } }>('/admin/api/markets/:market/conversations/:id/lead-suggest', async (req, reply) => {
    const s = requireAuth(req, reply); if (!s) return;
    const { suggestLead } = await import('./leads.js');
    const r = await suggestLead(Number(req.params.id));
    if (!r) return reply.code(404).send({ ok: false, reason: 'not found' });
    return { ok: true, suggestion: r };
  });

  // Contact List: one row per member username, and that member's chats.
  app.get<{ Params: { market: string }; Querystring: { q?: string } }>('/admin/api/markets/:market/contacts', async (req, reply) => {
    const s = requireAuth(req, reply); if (!s) return;
    if (s.role === 'agent') return reply.code(403).send({ ok: false, reason: 'forbidden' });
    const { listContacts } = await import('./contacts.js');
    return { ok: true, contacts: await listContacts(req.params.market, (req.query.q ?? '').slice(0, 100)) };
  });
  app.get<{ Params: { market: string; username: string } }>('/admin/api/markets/:market/contacts/:username/chats', async (req, reply) => {
    const s = requireAuth(req, reply); if (!s) return;
    if (s.role === 'agent') return reply.code(403).send({ ok: false, reason: 'forbidden' });
    const { contactChats } = await import('./contacts.js');
    return { ok: true, chats: await contactChats(req.params.market, req.params.username) };
  });

  // Reports → Chats with a date range + search.
  app.get<{ Params: { market: string }; Querystring: { from?: string; to?: string; q?: string } }>('/admin/api/markets/:market/reports/chats', async (req, reply) => {
    if (!requireAuth(req, reply)) return;
    const d = (v?: string) => (v && /^\d{4}-\d{2}-\d{2}$/.test(v) ? v : null);
    const today = reportToday();
    const to = d(req.query.to) ?? today;
    const from = d(req.query.from) ?? new Date(new Date(to).getTime() - 6 * 86_400_000).toISOString().slice(0, 10);
    if (from > to) return reply.code(400).send({ ok: false, reason: '"From" must be before "To".' });
    const { chatsReport } = await import('./contacts.js');
    return { ok: true, report: await chatsReport(req.params.market, from, to, (req.query.q ?? '').slice(0, 100)) };
  });

  // Agent / workload reports (response times, hourly concurrency, activity, heatmap).
  const ymd = (v?: string) => (v && /^\d{4}-\d{2}-\d{2}$/.test(v) ? v : null);
  const manilaToday = () => reportToday();
  const range = (q: { from?: string; to?: string }, maxDays = 92) => {
    const to = ymd(q.to) ?? manilaToday();
    const from = ymd(q.from) ?? new Date(new Date(to).getTime() - 6 * 86_400_000).toISOString().slice(0, 10);
    if (from > to) return { err: '"From" must be before "To".' } as const;
    if ((new Date(to).getTime() - new Date(from).getTime()) / 86_400_000 >= maxDays) return { err: `Pick at most ${maxDays} days.` } as const;
    return { from, to } as const;
  };
  // My response times (ReqAI TKT-0913): any agent, ONLY their own numbers.
  app.get<{ Params: { market: string }; Querystring: { from?: string; to?: string } }>('/admin/api/markets/:market/my-response-times', async (req, reply) => {
    const sess = requireAuth(req, reply); if (!sess) return;
    // JavaFX QA ADM-032: reasons the screen now shows as-is (was "Could not load").
    if (sess.role !== 'agent' || !sess.userId) return reply.code(403).send({ ok: false, reason: `"My response times" hanya untuk login CS (role agent) — login ${sess.user ?? 'ini'} adalah ${sess.role}. Lihat Reports › Agents untuk waktu respons semua CS.` });
    const ag = await agentForUser(sess.userId, req.params.market);
    if (!ag) return reply.code(404).send({ ok: false, reason: `Login ${sess.user ?? 'ini'} belum terhubung ke profil CS di market ${req.params.market.toUpperCase()} — minta admin menautkannya di Team › Agents (kolom Login user).` });
    const rg = range(req.query, 31);
    if ('err' in rg) return reply.code(400).send({ ok: false, reason: rg.err });
    const r = await import('./agent-reports.js');
    return { ok: true, report: await r.myResponseTimes(req.params.market, { id: ag.id, name: ag.name }, rg.from, rg.to) };
  });
  app.get<{ Params: { market: string; kind: string }; Querystring: { from?: string; to?: string; date?: string; who?: string; over?: string; filter?: string; hour?: string; agent?: string } }>('/admin/api/markets/:market/reports/agents/:kind', async (req, reply) => {
    const sess = requireAuth(req, reply); if (!sess) return;
    const kind = req.params.kind;
    // Agents: only Leader level and above — every report since owner
    // 2026-10-27 (was Chat response times only, 2026-10-26).
    let ownPerformanceId: number | undefined;
    if (sess.role === 'agent') {
      const { canReviewAi } = await import('./ai-review.js');
      const ag = sess.userId ? await agentForUser(sess.userId, req.params.market) : null;
      if (kind === 'performance' && ['JAVA', 'JAVAFX'].includes(req.params.market.toUpperCase()) && ag) ownPerformanceId = ag.id;
      else if (!canReviewAi(sess.role, ag)) return reply.code(403).send({ ok: false, reason: 'forbidden' });
    }
    const r = await import('./agent-reports.js');
    if (kind === 'activity') return { ok: true, report: await r.agentActivity(req.params.market, ymd(req.query.date) ?? manilaToday()) };
    const rg = range(req.query, kind === 'concurrency' || kind === 'performance' ? 31 : 92);
    if ('err' in rg) return reply.code(400).send({ ok: false, reason: rg.err });
    if (kind === 'response-times') return { ok: true, report: await r.responseTimes(req.params.market, rg.from, rg.to) };
    if (kind === 'slow-chats') {
      const over = Math.min(3600, Math.max(1, Number(req.query.over) || 10));
      return { ok: true, report: await r.slowResponseChats(req.params.market, rg.from, rg.to, req.query.who === 'ai' ? 'bot' : 'agent', over) };
    }
    if (kind === 'hour-chats') {
      // No hour → the whole period (the "by CS" tables, TKT-0481).
      const hour = req.query.hour == null || req.query.hour === '' ? null : Number(req.query.hour);
      const issue = req.query.filter === 'missed' ? 'missed' : req.query.filter === 'all' ? 'all' : 'frt';
      if (hour != null && (!Number.isInteger(hour) || hour < 0 || hour > 23)) return reply.code(400).send({ ok: false, reason: 'hour must be 0–23' });
      return { ok: true, report: await r.hourChatList(req.params.market, rg.from, rg.to, hour, issue, (req.query.agent ?? '').slice(0, 80) || null) };
    }
    if (kind === 'hourly-chats') {
      const f = req.query.filter === 'frt' || req.query.filter === 'missed' ? req.query.filter : 'all';
      return { ok: true, report: await r.hourlyChats(req.params.market, rg.from, rg.to, f) };
    }
    if (kind === 'concurrency') return { ok: true, report: await r.concurrency(req.params.market, rg.from, rg.to) };
    if (kind === 'heatmap') return { ok: true, report: await r.chatsHeatmap(req.params.market, rg.from, rg.to) };
    if (kind === 'performance') return { ok: true, report: await r.agentPerformance(req.params.market, rg.from, rg.to, ownPerformanceId) };
    return reply.code(404).send({ ok: false, reason: 'Unknown report.' });
  });

  // Internal note (supervisor ↔ handling agent). Never sent to the customer.
  app.post<{ Params: { market: string; id: string }; Body: { text?: string } }>('/admin/api/markets/:market/conversation/:id/notes', async (req, reply) => {
    const s = requireAuth(req, reply); if (!s || !s.userId) return;
    const convId = Number(req.params.id);
    const text = (req.body?.text ?? '').trim();
    if (!text) return reply.code(400).send({ ok: false, reason: 'Write a note first.' });
    if (text.length > 4000) return reply.code(400).send({ ok: false, reason: 'Note is too long.' });
    const sup = await import('./supervise.js');
    // Only a supervisor writes notes (owner 2026-10-20); the supervised agent
    // reads them. Owners/managers too (they supervise from anywhere).
    const allowed = s.role === 'owner' || s.role === 'manager'
      || (s.role === 'agent' && (await sup.isSupervising(convId, s.userId)));
    if (!allowed) return reply.code(403).send({ ok: false, reason: 'Only a supervisor can write internal notes.' });
    return { ok: true, note: await sup.addNote(convId, s.userId, s.user ?? 'agent', text) };
  });

  // "Take this chat": an agent claims a still-unassigned chat of their team
  // (a waiting handoff, or a still-on-bot chat they want to take over).
  // claimConversationForAgent only claims when nobody owns it, so when two
  // agents press at once exactly one wins; the other gets 409. Taking a chat
  // pauses the AI, the same as an agent reply does.
  app.post<{ Params: { market: string; id: string } }>(
    '/admin/api/markets/:market/conversation/:id/claim', async (req, reply) => {
      const s = requireAuth(req, reply); if (!s) return;
      if (s.role !== 'agent' || !s.userId) return reply.code(403).send({ ok: false, reason: 'agent login required' });
      const convId = Number(req.params.id);
      if (!(await canTakeOverWithLiveSupport(req.params.market, convId))) return reply.code(409).send({ ok: false, reason: 'Live support tidak aktif.' });
      const agent = await agentForUser(s.userId, req.params.market);
      if (!agent || !(await agentOwnsConversation(s.userId, req.params.market, convId))) return reply.code(403).send({ ok: false, reason: 'not your team\'s chat' });
      const gone = await missedAndReassigned(agent.id, convId);
      if (gone != null) return reply.code(409).send({ ok: false, reason: missedReason(gone) });
      await claimConversationForAgent(agent.id, convId);
      const conn = await db();
      const row = (await conn.query<{ assigned_agent_id: number | null }>(`SELECT assigned_agent_id FROM conversations WHERE id=$1`, [convId])).rows[0];
      if (row?.assigned_agent_id !== agent.id) return reply.code(409).send({ ok: false, reason: 'already taken by another agent' });
      await conn.query(`UPDATE conversations SET ai_paused = TRUE WHERE id=$1`, [convId]);
      return { ok: true };
    });

  // One attachment of a conversation message (see consoleAttachments in
  // reports.ts). Same access rule as the conversation detail route above —
  // it used to be owner-only, so an agent supervising a teammate's chat saw
  // the text but every image 403'd (owner report 2026-10-16; admins unaffected).
  app.get<{ Params: { market: string; id: string; messageId: string; index: string } }>(
    '/admin/api/markets/:market/conversation/:id/attachment/:messageId/:index', async (req, reply) => {
      const s = requireAuth(req, reply); if (!s) return;
      const convId = Number(req.params.id);
      if (s.role === 'agent') {
        const sup = await import('./supervise.js');
        const ok = !!s.userId && ((await agentOwnsConversation(s.userId, req.params.market, convId)) || (await sup.isSupervising(convId, s.userId))
          || (await sup.agentMaySupervise(s.userId, req.params.market, convId)) || (await agentMayReview(s.userId, req.params.market, convId)) || (await agentMayViewTraffic(s.userId, req.params.market, convId)));
        if (!ok) return reply.code(403).send({ ok: false, reason: 'not assigned to this agent' });
      }
      const file = await attachmentBytes(convId, Number(req.params.messageId), Number(req.params.index));
      if (!file) return reply.code(404).send({ ok: false, reason: 'not found' });
      const inline = attachmentRendersInline(file.mime, file.bytes);
      // A member video plays in the console's <video>: browsers ask for byte
      // ranges (Safari requires them, Chrome uses them to seek), so a Range
      // request gets 206 + that slice (ReqAI TKT-0752 follow-up).
      const size = file.bytes.length;
      const range = inline && /^video\//i.test(file.mime) ? parseByteRange(req.headers.range, size) : null;
      if (range === 'unsatisfiable') return reply.code(416).header('Content-Range', `bytes */${size}`).send();
      if (range) {
        const { start, end } = range;
        return reply.code(206)
          .header('Content-Type', file.mime)
          .header('Content-Range', `bytes ${start}-${end}/${size}`)
          .header('Accept-Ranges', 'bytes')
          .header('Content-Disposition', 'inline')
          .header('X-Content-Type-Options', 'nosniff')
          .header('Cache-Control', 'private, max-age=3600')
          .send(file.bytes.subarray(start, end + 1));
      }
      return reply
        .header('Content-Type', inline ? file.mime : 'application/octet-stream')
        .header('Content-Disposition', inline ? 'inline' : 'attachment')
        .header('X-Content-Type-Options', 'nosniff')
        .header('Cache-Control', 'private, max-age=3600')
        .header('Accept-Ranges', inline && /^video\//i.test(file.mime) ? 'bytes' : 'none')
        .send(file.bytes);
    });

  // Human reply into a handed-off conversation (LiveChat or Telegram) — see
  // conversation-reply.ts for the per-channel send path. Gated at
  // owner/manager, same bar as a config write: sending a real message to a
  // real customer is at least as consequential.
  app.post<{ Params: { market: string; id: string }; Body: { text?: string } }>(
    '/admin/api/markets/:market/conversation/:id/reply', async (req, reply) => {
      const s = requireAuth(req, reply); if (!s) return;
      if (s.role !== 'agent' && !canEditConfig(s.role!)) return reply.code(403).send({ ok: false, reason: 'forbidden' });
      // JavaFX QA ADM-023 (2026-12-08): no reply into a chat the AI is handling — take it over first.
      if (await aiHoldsChat(Number(req.params.id))) return reply.code(409).send({ ok: false, reason: 'AI sedang menangani chat ini — klik Take over dulu untuk membalas.' });
      if (s.role === 'agent') {
        const agent = s.userId ? await agentForUser(s.userId, req.params.market) : null;
        if (!agent || !(await agentOwnsConversation(s.userId!, req.params.market, Number(req.params.id)))) return reply.code(403).send({ ok: false, reason: 'not assigned to this agent' });
        if (await endedNotMine(Number(req.params.id), agent.id)) return reply.code(409).send({ ok: false, reason: 'This chat has ended — use “Reopen for follow-up” first.' });
        const gone = await missedAndReassigned(agent.id, Number(req.params.id));
        if (gone != null) return reply.code(409).send({ ok: false, reason: missedReason(gone) });
        await claimConversationForAgent(agent.id, Number(req.params.id));
      }
      const text = (req.body?.text ?? '').trim();
      if (!text) return reply.code(400).send({ ok: false, reason: 'text is required' });
      // The assigned agent's reply is in flight: the missed-chat sweep leaves
      // this chat alone until it lands (src/lib/agent-inflight.ts, #72459).
      const done = s.role === 'agent' ? beginAgentSend(Number(req.params.id)) : () => {};
      try {
        const result = await sendAgentReplyToConversation(req.params.market, Number(req.params.id), text, s.user ?? 'unknown');
        if (!result.ok) return reply.code(result.code ?? 400).send(result);
        return { ok: true };
      } finally { done(); }
    });

  // Agent → customer image (multipart, one "file" part). Same auth as the
  // text reply above; type/size guard lives in sendAgentAttachmentToConversation.
  app.post<{ Params: { market: string; id: string } }>(
    '/admin/api/markets/:market/conversation/:id/reply-attachment', async (req, reply) => {
      const s = requireAuth(req, reply); if (!s) return;
      if (s.role !== 'agent' && !canEditConfig(s.role!)) return reply.code(403).send({ ok: false, reason: 'forbidden' });
      // JavaFX QA ADM-023 (2026-12-08): no reply into a chat the AI is handling — take it over first.
      if (await aiHoldsChat(Number(req.params.id))) return reply.code(409).send({ ok: false, reason: 'AI sedang menangani chat ini — klik Take over dulu untuk membalas.' });
      if (s.role === 'agent') {
        const agent = s.userId ? await agentForUser(s.userId, req.params.market) : null;
        if (!agent || !(await agentOwnsConversation(s.userId!, req.params.market, Number(req.params.id)))) return reply.code(403).send({ ok: false, reason: 'not assigned to this agent' });
        if (await endedNotMine(Number(req.params.id), agent.id)) return reply.code(409).send({ ok: false, reason: 'This chat has ended — use “Reopen for follow-up” first.' });
        const gone = await missedAndReassigned(agent.id, Number(req.params.id));
        if (gone != null) return reply.code(409).send({ ok: false, reason: missedReason(gone) });
        await claimConversationForAgent(agent.id, Number(req.params.id));
      }
      let file: { bytes: Buffer; mime: string; filename: string } | undefined;
      let caption: string | undefined;
      try {
        for await (const part of (req as any).parts()) {
          if (part.type === 'file') file = { bytes: await part.toBuffer(), mime: String(part.mimetype || ''), filename: String(part.filename || 'image') };
          else if (part.fieldname === 'caption' && typeof part.value === 'string') caption = part.value;
        }
      } catch (err) {
        return reply.code(400).send({ ok: false, reason: /too large|limit/i.test(String(err)) ? 'file too large (max 10 MB)' : 'upload read failed' });
      }
      if (!file) return reply.code(400).send({ ok: false, reason: 'no file uploaded' });
      const result = await sendAgentAttachmentToConversation(req.params.market, Number(req.params.id), file, s.user ?? 'unknown', caption);
      if (!result.ok) return reply.code(result.code ?? 400).send(result);
      return { ok: true };
    });

  // Operator manually closes a handed-off conversation once the chat session
  // has already ended — this just moves it out of the operator queue into the
  // Closed tab right away instead of waiting on the idle-sweep timer. Closing
  // does NOT resume the bot (ai_paused stays TRUE); use resume-bot for that.
  // Same auth bar as sending a reply.
  app.post<{ Params: { market: string; id: string } }>(
    '/admin/api/markets/:market/conversation/:id/close', async (req, reply) => {
      const s = requireAuth(req, reply); if (!s) return;
      if (s.role !== 'agent' && !canEditConfig(s.role!)) return reply.code(403).send({ ok: false, reason: 'forbidden' });
      if (s.role === 'agent') {
        const agent = s.userId ? await agentForUser(s.userId, req.params.market) : null;
        if (!agent || !(await agentOwnsConversation(s.userId!, req.params.market, Number(req.params.id)))) return reply.code(403).send({ ok: false, reason: 'not assigned to this agent' });
        await claimConversationForAgent(agent.id, Number(req.params.id));
      }
      const closed = await closeConversation(req.params.market, Number(req.params.id), s.user);
      if (!closed) return reply.code(404).send({ ok: false, reason: 'not found or already closed' });
      // WhatsApp: the post-chat feedback question (ADMWA-015) — no-op elsewhere / when off.
      void import('../connectors/whatsapp/wa-survey.js').then((m) => m.startWaSurvey(Number(req.params.id)));
      return { ok: true };
    });

  // Operator hands a conversation back to the AI — the bot otherwise stays
  // silent on it forever once handed off (see runPipeline's ai_paused guard
  // in src/pipeline/index.ts). Same auth bar as reply/close.
  app.post<{ Params: { market: string; id: string } }>(
    '/admin/api/markets/:market/conversation/:id/resume-bot', async (req, reply) => {
      const s = requireAuth(req, reply); if (!s) return;
      if (s.role !== 'agent' && !canEditConfig(s.role!)) return reply.code(403).send({ ok: false, reason: 'forbidden' });
      if (s.role === 'agent') {
        const agent = s.userId ? await agentForUser(s.userId, req.params.market) : null;
        if (!agent || !(await agentOwnsConversation(s.userId!, req.params.market, Number(req.params.id)))) return reply.code(403).send({ ok: false, reason: 'not assigned to this agent' });
        await claimConversationForAgent(agent.id, Number(req.params.id));
      }
      const resumed = await resumeBot(req.params.market, Number(req.params.id));
      if (!resumed) return reply.code(404).send({ ok: false, reason: 'not found or not currently paused' });
      // The customer hears the AI is back (JavaFX QA ADM-018); never blocks the resume.
      try { await (await import('../pipeline/index.js')).notifyAiResumed(Number(req.params.id)); } catch (err) { logger.warn({ err: String(err) }, 'resume-bot notice failed'); }
      return { ok: true };
    });

  app.get<{ Params: { market: string } }>('/admin/api/markets/:market/knowledge/review', async (req, reply) => {
    if (!requireAuth(req, reply)) return;
    const { reviewKnowledgeList } = await import('./knowledge-review.js');
    return { ok: true, items: await reviewKnowledgeList(req.params.market) };
  });

  app.post<{ Params: { market: string }; Body: import('./knowledge-review.js').ReviewInput }>('/admin/api/markets/:market/knowledge/review', async (req, reply) => {
    const actor = requireRole(req, reply, canEditConfig);
    if (!actor) return;
    const { changeReviewedKnowledge } = await import('./knowledge-review.js');
    try {
      const result = await changeReviewedKnowledge(req.params.market, actor.user ?? 'admin', req.body ?? {});
      if (!result.ok) return reply.code(result.status).send(result);
      return result;
    } catch (err) {
      req.log.warn({ err }, 'reviewed knowledge update failed');
      return reply.code(500).send({ ok: false, reason: 'Gagal menyimpan atau mengindeks knowledge. Coba lagi.' });
    }
  });

  // ── knowledge: self-service SOP / transcript / BO-flow / template upload ──
  app.get<{ Params: { market: string } }>('/admin/api/markets/:market/knowledge', async (req, reply) => {
    if (!requireAuth(req, reply)) return;
    return { ok: true, sources: await listKnowledge(req.params.market) };
  });

  // Search the market's knowledge + flag duplicates (owner 2026-12-10) — src/ingest/kb-search.ts.
  app.get<{ Params: { market: string }; Querystring: { q?: string } }>('/admin/api/markets/:market/knowledge/search', async (req, reply) => {
    if (!requireAuth(req, reply)) return;
    const q = String(req.query.q ?? '').trim().slice(0, 200);
    if (q.length < 2) return { ok: true, result: { query: q, total: 0, truncated: false, items: [], sources: [], groups: [] } };
    const { searchKnowledge } = await import('../ingest/kb-search.js');
    return { ok: true, result: await searchKnowledge(req.params.market, q) };
  });

  app.get<{ Params: { market: string }; Querystring: { source?: string } }>(
    '/admin/api/markets/:market/knowledge/detail', async (req, reply) => {
      if (!requireAuth(req, reply)) return;
      const source = req.query.source;
      if (!source) return reply.code(400).send({ ok: false, reason: 'source required' });
      return { ok: true, source, chunks: await knowledgeSourceDetail(req.params.market, source) };
    });

  // ── AI Test Console: dry-run the reply pipeline for a message. Runs the SAME
  // decision stages as production but sends NOTHING (no LiveChat, no handoff row).
  // Company the Test console ("Tes AI") runs as: the one it sent, else the
  // market's only company (see the simulate route); none when ambiguous.
  const consoleCompany = async (market: string, given?: string): Promise<string | undefined> => {
    if (given) return given;
    const only = await (await db()).query<{ name: string }>(
      `SELECT c.name FROM companies c JOIN markets m ON m.id = c.market_id WHERE m.code = $1 LIMIT 2`, [market.toUpperCase()]);
    return only.rows.length === 1 ? only.rows[0]?.name : undefined;
  };

  app.post<{ Params: { market: string }; Body: { text?: string; lang?: 'auto' | 'en' | 'tl'; company?: string; sessionId?: string } }>(
    '/admin/api/markets/:market/simulate', async (req, reply) => {
      if (!requireAuth(req, reply)) return;
      const text = (req.body?.text ?? '').trim();
      if (!text) return reply.code(400).send({ ok: false, reason: 'text is required' });
      try {
        const { simulateReply, normalizeSandboxSessionId } = await import('../pipeline/simulate.js');
        // "console-" marks a Test-console chat (RRFX UAT TC-OVR-003): the key then
        // fails the widget-UUID rule, so reports count it only with "Include test chats".
        const sid = normalizeSandboxSessionId(req.body?.sessionId);
        // No company from the console (the "Tes AI" panel sends none): a market
        // with exactly ONE company tests as that company, so company-scoped
        // steps (order status by ORD-… code, catalog) run as they do in that
        // shop's widget. Before this, "status ORD-261127-XG5PX" in DEMO's Tes AI
        // got "kirim nomor pesanan" — the lookup needs a company (2026-12-09).
        // Multi-company markets keep company = none (no guessing).
        const company = await consoleCompany(req.params.market, req.body?.company);
        const result = await simulateReply(req.params.market, text, req.body?.lang, company, undefined, sid ? normalizeSandboxSessionId(`console-${sid}`.slice(0, 64)) : null);
        return { ok: true, result };
      } catch (err) {
        req.log.error({ err: String(err) }, 'simulate failed');
        return reply.code(500).send({ ok: false, reason: 'simulation failed' });
      }
    });

  // Reset the Test console's sandbox conversation (the "Clear" button). The
  // console now has REAL memory, so this wipes it for a fresh test session.
  app.post<{ Params: { market: string }; Body: { company?: string; sessionId?: string } | undefined }>(
    '/admin/api/markets/:market/simulate/clear', async (req, reply) => {
      if (!requireAuth(req, reply)) return;
      const { clearSandbox, normalizeSandboxSessionId } = await import('../pipeline/simulate.js');
      const sid = normalizeSandboxSessionId(req.body?.sessionId);
      await clearSandbox(req.params.market, await consoleCompany(req.params.market, req.body?.company), sid ? normalizeSandboxSessionId(`console-${sid}`.slice(0, 64)) : null);
      return { ok: true };
    });

  // Serve a knowledge screenshot image (test-console thumbnails). Auth-gated.
  app.get<{ Params: { market: string; id: string } }>(
    '/admin/api/markets/:market/media/:id', async (req, reply) => {
      if (!requireAuth(req, reply)) return;
      const { getMediaBytes } = await import('../retrieval/media.js');
      const blob = await getMediaBytes(Number(req.params.id));
      if (!blob) return reply.code(404).send({ ok: false });
      return reply.header('Content-Type', blob.mime).header('Cache-Control', 'private, max-age=300').send(blob.bytes);
    });

  app.post<{ Params: { market: string }; Body: { category?: string; source?: string; text?: string; confirmDuplicate?: boolean; variant?: unknown } }>(
    '/admin/api/markets/:market/knowledge', async (req, reply) => {
      const s = requireRole(req, reply, canEditConfig);
      if (!s) return;
      const { category, text } = req.body ?? {};
      // Answer variant (QA 2026-12-08, kb-dedupe.ts): kept next to the existing answer under its own source.
      const variant = await readVariant(req.body?.variant);
      if (typeof variant === 'string') return reply.code(400).send({ ok: false, reason: variant });
      const confirmDuplicate = req.body?.confirmDuplicate === true || !!variant;
      const source = variant ? (await import('../ingest/kb-dedupe.js')).variantSource(req.body?.source ?? category ?? '', variant) : req.body?.source;
      if (!category || !KNOWLEDGE_CATEGORIES.includes(category as KnowledgeCategory)) {
        return reply.code(400).send({ ok: false, reason: `category must be one of ${KNOWLEDGE_CATEGORIES.join(', ')}` });
      }
      if (!text || !text.trim()) return reply.code(400).send({ ok: false, reason: 'text is required' });
      // Duplicate-content guard (owner 2026-12-08, src/ingest/kb-dedupe.ts): same /
      // overlapping knowledge, or a name that replaces an existing source → 409 +
      // report until the user confirms (confirmDuplicate: true).
      if (confirmDuplicate !== true) {
        const dup = await kbDuplicateReport(req.params.market, source ?? category, await knowledgeParts(category as KnowledgeCategory, text));
        if (dup) return reply.code(409).send({ ok: false, duplicate: true, report: dup, reason: 'Konten serupa sudah ada di Knowledge Base.' });
      }
      const r = await ingestKnowledge(req.params.market, { category: category as KnowledgeCategory, source: source ?? category, text });
      if (variant) await (await import('../ingest/kb-dedupe.js')).tagVariantChunks(req.params.market, source ?? category, variant);
      return { ok: true, ...r, source: source ?? category, variant };
    });

  // Multipart file upload → parse → ingest.
  // Ticket Number page (owner request 2026-10-07) — src/admin/tickets.ts.
  // Leader level and above see it too (ReqAI TKT-0653), read-only — the
  // ticket detail / comments below already let them in (Traffic rule).
  app.get<{ Params: { market: string }; Querystring: { from?: string; to?: string; q?: string } }>('/admin/api/markets/:market/tickets', async (req, reply) => {
    const s = requireAuth(req, reply); if (!s) return;
    const { canReviewAi } = await import('./ai-review.js');
    const agentT = s.role === 'agent' && s.userId ? await agentForUser(s.userId, req.params.market) : null;
    if (!canReviewAi(s.role, agentT)) return reply.code(403).send({ ok: false, reason: 'Only Leader level and above can see Ticket Number.' });
    const ymd = (v?: string) => (v && /^\d{4}-\d{2}-\d{2}$/.test(v) ? v : null);
    const today = reportToday();
    const to = ymd(req.query.to) ?? today;
    const from = ymd(req.query.from) ?? new Date(Date.parse(to) - 6 * 86_400_000).toISOString().slice(0, 10);
    if (from > to) return reply.code(400).send({ ok: false, reason: '"From" must be before "To".' });
    const { listAiTickets } = await import('./tickets.js');
    return { ok: true, from, to, tickets: await listAiTickets(req.params.market, { from, to, q: (req.query.q ?? '').slice(0, 60) }) };
  });
  // Staging: set a TEST ticket's status (to try the ticket-closed follow-up).
  app.post<{ Params: { market: string; ref: string }; Body: { status?: string } }>('/admin/api/markets/:market/tickets/:ref/test-status', async (req, reply) => {
    if (!requireRole(req, reply, canEditConfig)) return;
    const { setTestTicketStatus } = await import('./tickets.js');
    const r = await setTestTicketStatus(req.params.ref, String(req.body?.status ?? ''));
    return r.ok ? r : reply.code(400).send(r);
  });
  app.get<{ Params: { market: string; id: string } }>('/admin/api/markets/:market/conversation/:id/tickets', async (req, reply) => {
    const s = requireAuth(req, reply); if (!s) return;
    if (s.role === 'agent') {
      const sup = await import('./supervise.js');
      const id = Number(req.params.id);
      const ok = !!s.userId && ((await agentOwnsConversation(s.userId, req.params.market, id)) || (await sup.isSupervising(id, s.userId)));
      if (!ok) return reply.code(403).send({ ok: false, reason: 'not assigned to this agent' });
    }
    const { ticketsForConversation } = await import('./tickets.js');
    return { ok: true, tickets: await ticketsForConversation(Number(req.params.id)) };
  });

  // ── "Create ticket" from a chat (owner request 2026-10-12) ────────────────
  // Owners/managers: any chat; an agent: a chat they handle or supervise.
  // ticketing-integration.md §6d.
  const chatTicketAccess = async (req: any, reply: any): Promise<{ s: any; id: number } | null> => {
    const s = requireAuth(req, reply); if (!s) return null;
    const id = Number(req.params.id);
    if (!Number.isInteger(id) || id <= 0) { reply.code(400).send({ ok: false, reason: 'bad chat' }); return null; }
    if (s.role === 'agent') {
      const sup = await import('./supervise.js');
      const ok = !!s.userId && ((await agentOwnsConversation(s.userId, req.params.market, id)) || (await sup.isSupervising(id, s.userId)));
      if (!ok) { reply.code(403).send({ ok: false, reason: 'not assigned to this agent' }); return null; }
    } else if (s.role !== 'owner' && s.role !== 'manager') { reply.code(403).send({ ok: false, reason: 'forbidden' }); return null; }
    return { s, id };
  };
  // "✨ Saran AI" (owner 2026-12-07): a KB-grounded draft for the agent's reply
  // box — never sent by itself. RBAC: conversation POST → reply_chat.
  app.post<{ Params: { market: string; id: string } }>('/admin/api/markets/:market/conversation/:id/suggest-reply', async (req, reply) => {
    const a = await chatTicketAccess(req, reply); if (!a) return;
    const { suggestAgentReply } = await import('./suggest-reply.js');
    try {
      const r = await suggestAgentReply(req.params.market, a.id);
      return r.ok ? r : reply.code(r.code).send({ ok: false, reason: r.reason });
    } catch (err) {
      req.log.warn({ err: String(err), conversationId: a.id }, 'suggest-reply failed');
      return reply.code(502).send({ ok: false, reason: 'AI sedang tidak bisa membuat saran — coba lagi sebentar.' });
    }
  });
  app.get<{ Params: { market: string; id: string } }>('/admin/api/markets/:market/conversation/:id/ticket-form', async (req, reply) => {
    const a = await chatTicketAccess(req, reply); if (!a) return;
    const { ticketFormPrefill } = await import('./ticket-create.js');
    const form = await ticketFormPrefill(req.params.market, a.id);
    if (!form) return reply.code(404).send({ ok: false, reason: 'Chat not found.' });
    return { ok: true, form };
  });
  // BO cross-check for the form (owner 2026-10-20): the member's recent BO
  // deposits / withdrawals for a DP / WD query type, and the suggested one.
  app.get<{ Params: { market: string; id: string }; Querystring: { username?: string; brand?: string; queryType?: string } }>(
    '/admin/api/markets/:market/conversation/:id/ticket-bo', async (req, reply) => {
      const a = await chatTicketAccess(req, reply); if (!a) return;
      const { txnKindFor, boTransactions, suggestTxn } = await import('./ticket-bo.js');
      const queryType = String(req.query.queryType ?? '');
      const kind = txnKindFor(queryType);
      const username = String(req.query.username ?? '').trim();
      if (!kind) return { ok: true, kind: null, rows: [], suggested: null };
      if (!/^[\p{L}\p{N}@._-]{2,60}$/u.test(username)) return { ok: true, kind, rows: [], suggested: null, message: 'Enter the username to load its BO transactions.' };
      const r = await boTransactions(req.params.market, String(req.query.brand ?? '') || null, username, kind);
      if (!r.ok) return { ok: true, kind, rows: [], suggested: null, message: r.message, notFound: r.reason === 'not_found' };
      return { ok: true, kind, rows: r.rows, suggested: suggestTxn(r.rows, queryType)?.orderRef ?? null, level: r.level };
    });
  // Multipart: part "ticket" = JSON AgentTicketInput, file parts = uploads
  // (up to 4 with the picked chat images: PNG/JPG/WEBP/PDF, images re-encoded
  // under the 1 MB API limit). Or plain JSON without uploads.
  app.post<{ Params: { market: string; id: string } }>('/admin/api/markets/:market/conversation/:id/tickets', async (req, reply) => {
    const a = await chatTicketAccess(req, reply); if (!a) return;
    let input: any = null;
    const uploads: Array<{ bytes: Buffer; mime: string; name: string }> = [];
    if ((req as any).isMultipart?.()) {
      try {
        for await (const part of (req as any).parts()) {
          if (part.type === 'file') uploads.push({ bytes: await part.toBuffer(), mime: String(part.mimetype || ''), name: String(part.filename || 'file') });
          else if (part.fieldname === 'ticket') input = JSON.parse(String(part.value ?? 'null'));
        }
      } catch (err) { return reply.code(400).send({ ok: false, reason: /too large|limit/i.test(String(err)) ? 'file too large (max 10 MB)' : 'upload read failed' }); }
    } else input = req.body;
    if (!input || typeof input !== 'object') return reply.code(400).send({ ok: false, reason: 'Fill in the ticket.' });
    if (uploads.length > 4) return reply.code(400).send({ ok: false, reason: 'At most 4 files per ticket.' });
    const { toTicketImage } = await import('../lib/ticket-image.js');
    const ready: Array<{ bytes: Buffer; mime: string; name: string }> = [];
    for (const f of uploads) {
      if (f.mime === 'application/pdf') {
        if (f.bytes.subarray(0, 5).toString('latin1') !== '%PDF-' || f.bytes.length >= 1024 * 1024) return reply.code(400).send({ ok: false, reason: `${f.name}: PDFs must be real PDFs under 1 MB.` });
        ready.push(f); continue;
      }
      if (!/^image\//.test(f.mime)) return reply.code(400).send({ ok: false, reason: `${f.name}: only images and PDFs.` });
      const img = await toTicketImage({ bytes: f.bytes, mime: f.mime }, f.name);
      if (!img) return reply.code(400).send({ ok: false, reason: `${f.name}: could not prepare the image.` });
      ready.push(img);
    }
    const { createAgentTicket } = await import('./ticket-create.js');
    const r = await createAgentTicket(req.params.market, a.id, {
      queryType: String(input.queryType ?? ''), department: String(input.department ?? ''), username: String(input.username ?? ''),
      brand: String(input.brand ?? ''), transactionId: input.transactionId ? String(input.transactionId) : undefined,
      amount: input.amount ?? null, gateway: input.gateway ? String(input.gateway) : undefined, level: input.level ? String(input.level) : undefined,
      remarks: String(input.remarks ?? ''), notifyMember: input.notifyMember !== false, force: input.force === true,
      chatImages: Array.isArray(input.chatImages) ? input.chatImages.slice(0, 4).map((x: any) => ({ messageId: Number(x?.messageId), index: Number(x?.index) || 0 })).filter((x: any) => Number.isInteger(x.messageId)) : [],
    }, ready, a.s.user ?? 'unknown');
    if (!r.ok) return reply.code(r.code).send({ ok: false, reason: r.reason, existing: r.existing });
    return r;
  });

  // ── Ticket detail + comments inside AICS (owner request 2026-10-07) ───────
  // Only tickets the AI raised (wd_tickets). Owners/managers: any; viewers:
  // read; an agent: a ticket of a chat they handle, supervise or may review.
  const ticketAccess = async (req: any, reply: any, write: boolean): Promise<{ s: any; ref: string; conversationId: number | null; queryType: string } | null> => {
    const s = requireAuth(req, reply); if (!s) return null;
    const ref = String(req.params.ref ?? '').toUpperCase();
    const row = (await (await db()).query<{ conversation_id: number | null; query_type: string }>(
      `SELECT t.conversation_id, t.query_type FROM wd_tickets t LEFT JOIN conversations c ON c.id = t.conversation_id LEFT JOIN markets m ON m.id = c.market_id
        WHERE t.ticket_ref = $1 AND (m.code IS NULL OR m.code = $2) ORDER BY t.created_at DESC LIMIT 1`, [ref, String(req.params.market).toUpperCase()],
    )).rows[0];
    if (!row) { reply.code(404).send({ ok: false, reason: 'Not a ticket raised by the AI.' }); return null; }
    if (s.role === 'viewer' && write) { reply.code(403).send({ ok: false, reason: 'forbidden' }); return null; }
    if (s.role === 'agent') {
      const sup = await import('./supervise.js');
      const id = row.conversation_id;
      const ok = id != null && !!s.userId && ((await agentOwnsConversation(s.userId, req.params.market, id)) || (await sup.isSupervising(id, s.userId)) || (await agentMayReview(s.userId, req.params.market, id)) || (await agentMayViewTraffic(s.userId, req.params.market, id)));
      if (!ok) { reply.code(403).send({ ok: false, reason: 'not your chat' }); return null; }
    } else if (s.role !== 'owner' && s.role !== 'manager' && s.role !== 'viewer') { reply.code(403).send({ ok: false, reason: 'forbidden' }); return null; }
    return { s, ref, conversationId: row.conversation_id, queryType: row.query_type };
  };
  app.get<{ Params: { market: string; ref: string } }>('/admin/api/markets/:market/tickets/:ref', async (req, reply) => {
    const a = await ticketAccess(req, reply, false); if (!a) return;
    const { getTicketFull, ticketWebUrl } = await import('../connectors/ticketing/client.js');
    const t = await getTicketFull(a.ref);
    if (!t) return reply.code(502).send({ ok: false, reason: 'Could not read the ticket from the ticketing system.' });
    return { ok: true, ticket: t, url: ticketWebUrl(a.ref), conversationId: a.conversationId, queryType: a.queryType, canComment: a.s.role !== 'viewer' };
  });
  // A ticket file, proxied with the key (the browser has no ticketing login).
  // Only paths that are actually on this ticket.
  app.get<{ Params: { market: string; ref: string }; Querystring: { path?: string } }>('/admin/api/markets/:market/tickets/:ref/file', async (req, reply) => {
    const a = await ticketAccess(req, reply, false); if (!a) return;
    const { getTicketFull, ticketAttachmentPaths, downloadTicketAttachment } = await import('../connectors/ticketing/client.js');
    const path = String(req.query.path ?? '');
    const t = await getTicketFull(a.ref);
    if (!t || !ticketAttachmentPaths(t).has(path)) return reply.code(404).send({ ok: false, reason: 'not found' });
    const f = await downloadTicketAttachment(path);
    if (!f) return reply.code(502).send({ ok: false, reason: 'Could not download the file.' });
    const inline = /^(image\/(png|jpeg|webp|gif)|application\/pdf)$/i.test(f.mime);
    return reply.header('Content-Type', inline ? f.mime : 'application/octet-stream').header('Cache-Control', 'private, max-age=300')
      .header('Content-Disposition', inline ? 'inline' : 'attachment').header('X-Content-Type-Options', 'nosniff').send(f.bytes);
  });
  // Comment / reply on the ticket, optionally with files (up to 4: PNG, JPG,
  // WEBP, PDF; images re-encoded under the 1 MB API limit). JSON
  // { body, parentId? } or multipart: field "body", "parentId", file parts.
  app.post<{ Params: { market: string; ref: string } }>('/admin/api/markets/:market/tickets/:ref/comments', async (req, reply) => {
    const a = await ticketAccess(req, reply, true); if (!a) return;
    let body = ''; let parentId: number | null = null;
    const files: Array<{ bytes: Buffer; mime: string; name: string }> = [];
    if ((req as any).isMultipart?.()) {
      try {
        for await (const part of (req as any).parts()) {
          if (part.type === 'file') files.push({ bytes: await part.toBuffer(), mime: String(part.mimetype || ''), name: String(part.filename || 'file') });
          else if (part.fieldname === 'body') body = String(part.value ?? '');
          else if (part.fieldname === 'parentId') parentId = Number(part.value) || null;
        }
      } catch (err) { return reply.code(400).send({ ok: false, reason: /too large|limit/i.test(String(err)) ? 'file too large (max 10 MB)' : 'upload read failed' }); }
    } else {
      const b = (req.body ?? {}) as { body?: string; parentId?: number };
      body = String(b.body ?? ''); parentId = Number(b.parentId) || null;
    }
    body = body.trim().slice(0, 5000);
    if (!body && !files.length) return reply.code(400).send({ ok: false, reason: 'Write something or attach a file.' });
    if (files.length > 4) return reply.code(400).send({ ok: false, reason: 'At most 4 files per comment.' });
    const { toTicketImage } = await import('../lib/ticket-image.js');
    const ready: Array<{ bytes: Buffer; mime: string; name: string }> = [];
    for (const f of files) {
      if (f.mime === 'application/pdf') {
        if (f.bytes.subarray(0, 5).toString('latin1') !== '%PDF-' || f.bytes.length >= 1024 * 1024) return reply.code(400).send({ ok: false, reason: `${f.name}: PDFs must be real PDFs under 1 MB.` });
        ready.push(f); continue;
      }
      if (!/^image\//.test(f.mime)) return reply.code(400).send({ ok: false, reason: `${f.name}: only images and PDFs.` });
      const img = await toTicketImage({ bytes: f.bytes, mime: f.mime }, f.name);
      if (!img) return reply.code(400).send({ ok: false, reason: `${f.name}: could not prepare the image.` });
      ready.push(img);
    }
    // Comments post as the API key's owner — say who in AICS wrote it.
    const who = a.s.user ?? 'AICS';
    const text = `[AICS · ${who}] ${body}`.trim();
    const { addTicketComment } = await import('../connectors/ticketing/client.js');
    const r = await addTicketComment(a.ref, text, parentId, ready);
    if (!r.ok) return reply.code(r.status >= 400 && r.status < 500 ? 400 : 502).send({ ok: false, reason: r.error });
    logger.info({ ref: a.ref, by: who, files: ready.length, reply: !!parentId }, 'ticket comment posted from AICS');
    return { ok: true };
  });

  // Agent Log (owner request 2026-10-06) — see src/admin/agent-activity.ts.
  // Heartbeat: the agent's own dashboard (tab visible + last input time).
  app.post<{ Params: { market: string }; Body: { visible?: boolean; lastInputAt?: string; source?: string; detect?: string } }>('/admin/api/markets/:market/agent/heartbeat', async (req, reply) => {
    const s = requireAuth(req, reply); if (!s) return;
    if (s.role !== 'agent' || !s.userId) return { ok: true, tracked: false };
    const agent = await agentForUser(s.userId, req.params.market);
    if (!agent) return { ok: true, tracked: false };
    const { recordHeartbeat } = await import('./agent-activity.js');
    await recordHeartbeat(agent.id, { visible: req.body?.visible !== false, lastInputAt: typeof req.body?.lastInputAt === 'string' ? req.body.lastInputAt : null, source: req.body?.source === 'system' ? 'system' : 'page',
      detect: (['granted', 'prompt', 'denied', 'unsupported'] as const).find((d) => d === req.body?.detect) ?? null });
    return { ok: true, tracked: true };
  });
  app.get<{ Params: { market: string } }>('/admin/api/markets/:market/agent-log/board', async (req, reply) => {
    if (!requireRole(req, reply, canEditConfig)) return;
    const { agentBoard } = await import('./agent-activity.js');
    return { ok: true, ...(await agentBoard(req.params.market)) };
  });
  app.get<{ Params: { market: string }; Querystring: { from?: string; to?: string; agentId?: string; event?: string } }>('/admin/api/markets/:market/agent-log/events', async (req, reply) => {
    if (!requireRole(req, reply, canEditConfig)) return;
    const ymd = (v?: string) => (v && /^\d{4}-\d{2}-\d{2}$/.test(v) ? v : null);
    const today = reportToday();
    const to = ymd(req.query.to) ?? today;
    const from = ymd(req.query.from) ?? to;
    if (from > to) return reply.code(400).send({ ok: false, reason: '"From" must be before "To".' });
    const { agentEvents } = await import('./agent-activity.js');
    const ev = /^[a-z_]{2,30}$/.test(req.query.event ?? '') ? req.query.event! : null;
    return { ok: true, events: await agentEvents(req.params.market, from, to, Number(req.query.agentId) || null, ev) };
  });
  // Settings › Live preview (RRFX QA TC-SET-001, 2026-12-09): what customers
  // actually get from the SAVED settings — the opening line per company and
  // the name shown, including a company's own AI name (Markets › Companies),
  // which wins over Settings › Bot name. Was a static "Hi! How can I help you today?".
  app.get<{ Params: { market: string } }>('/admin/api/markets/:market/persona-preview', async (req, reply) => {
    if (!requireAuth(req, reply)) return;
    const market = req.params.market.toUpperCase();
    const { greetingPreview } = await import('../pipeline/index.js');
    const { getAiPersona, getAiName } = await import('../config/store.js');
    const persona = await getAiPersona(market);
    const settingsName = await getAiName(market);
    const { getBrandStatusByName } = await import('../config/markets.js');
    const companies = (await (await db()).query<{ name: string; ai_name: string | null; market_id: number }>(
      'SELECT c.name, c.ai_name, c.market_id FROM companies c JOIN markets m ON m.id = c.market_id WHERE m.code = $1 ORDER BY c.name LIMIT 20', [market])).rows;
    const out = [];
    for (const c of companies) {
      const greeting = await greetingPreview(market, c.name).catch(() => '');
      // RRFX QA SET-001: an inactive/disabled chatbot (Team > Chatbots) sends every chat straight to CS,
      // so persona changes look like they "don't work" — the preview says so.
      const status = await getBrandStatusByName(c.market_id, c.name).catch(() => null);
      out.push({ company: c.name, ownName: c.ai_name?.trim() || null, shownName: persona === 'ai' ? null : (c.ai_name?.trim() || settingsName || null), greeting, status: status ?? 'active' });
    }
    return { ok: true, persona, settingsName, companies: out };
  });

  // Team change history (JavaFX QA ADM-015): who changed a login, level/role,
  // max concurrent chats, removed a member, disabled a login, reset a password.
  app.get<{ Params: { market: string } }>('/admin/api/markets/:market/agent-log/team-changes', async (req, reply) => {
    if (!requireRole(req, reply, canEditConfig)) return;
    return { ok: true, changes: await listTeamChanges(req.params.market) };
  });
  // Idle alerts: admin (owner) only — owner request 2026-10-07.
  app.get<{ Params: { market: string }; Querystring: { sinceId?: string } }>('/admin/api/markets/:market/agent-log/alerts', async (req, reply) => {
    if (!requireRole(req, reply, (r) => r === 'owner')) return;
    const { idleAlerts } = await import('./agent-activity.js');
    return { ok: true, ...(await idleAlerts(req.params.market, Number(req.query.sinceId) || 0)) };
  });

  // "Agent idle, chat handover" alerts: admin (owner) only, like idle alerts (owner 2026-10-21).
  app.get<{ Params: { market: string }; Querystring: { sinceId?: string } }>('/admin/api/markets/:market/agent-log/handover-alerts', async (req, reply) => {
    if (!requireRole(req, reply, (r) => r === 'owner')) return;
    const { missedHandoverAlerts } = await import('./team.js');
    return { ok: true, ...(await missedHandoverAlerts(req.params.market, Number.isFinite(Number(req.query.sinceId)) && req.query.sinceId !== undefined ? Number(req.query.sinceId) : -1)) };
  });

  // "Sync with Codary" (owner request 2026-10-05) — see src/admin/codary-sync.ts.
  // preview: what would change. apply: write the ticked rows ({ ids }).
  let codarySyncRunning = false;
  app.post<{ Params: { market: string; mode: string }; Body: { ids?: number[] } }>('/admin/api/markets/:market/knowledge/codary-sync/:mode', async (req, reply) => {
    if (!requireRole(req, reply, canEditConfig)) return;
    const mode = req.params.mode;
    if (mode !== 'preview' && mode !== 'apply') return reply.code(404).send({ ok: false, reason: 'unknown mode' });
    if (!isCodaryConfigured()) return reply.code(400).send({ ok: false, reason: 'The API is not connected (CODARY_EMAIL / CODARY_PASSWORD).' });
    const ids = Array.isArray(req.body?.ids) ? req.body!.ids!.filter((x) => Number.isInteger(x)).slice(0, 2000) : [];
    if (mode === 'apply' && !ids.length) return reply.code(400).send({ ok: false, reason: 'Tick at least one change to apply.' });
    if (codarySyncRunning) return reply.code(409).send({ ok: false, reason: 'An API sync is already running — try again in a moment.' });
    codarySyncRunning = true;
    try {
      const { syncCodary } = await import('./codary-sync.js');
      const result = await syncCodary(req.params.market, mode === 'apply' ? { apply: true, onlyIds: ids } : { apply: false });
      return { ok: true, result };
    } catch (err) {
      logger.warn({ err: String(err) }, 'codary sync failed');
      return reply.code(502).send({ ok: false, reason: `API sync failed: ${String(err instanceof Error ? err.message : err).slice(0, 200)}` });
    } finally {
      codarySyncRunning = false;
    }
  });

  // The duplicate report of an upload, or null when nothing needs confirming.
  // A failing check never blocks an upload (logged; the guard is advisory infra).
  const readVariant = async (v: unknown) => (await import('../ingest/kb-dedupe.js')).sanitizeVariant(v);
  const aiHoldsChat = async (convId: number) => !!(await (await db()).query(
    "SELECT 1 FROM conversations WHERE id = $1 AND state = 'open' AND NOT ai_paused AND assigned_agent_id IS NULL", [convId])).rows.length;
  const kbDuplicateReport = async (market: string, source: string, parts: Array<{ heading: string | null; text: string }>) => {
    try {
      const { checkKnowledgeDuplicates, hasKbDuplicates } = await import('../ingest/kb-dedupe.js');
      const r = await checkKnowledgeDuplicates(market, source, parts);
      return hasKbDuplicates(r) ? r : null;
    } catch (err) { logger.warn({ err: String(err), market, source }, 'knowledge duplicate check failed — upload continues'); return null; }
  };
  // Approved question/answer pairs of an uploaded FAQ sheet → the FAQ fast path
  // (src/retrieval/faq.ts). CSV: the file; XLSX: every sheet with a question and
  // an answer column (owner 2026-12-13: Tally's "Questions/Answers" sheet had 0
  // fast-path entries because only CSV fed it, so its approved answers went
  // through the intent gates and "cara klaim BONUS VIP dimana?" was never answered).
  const storeFaqPairs = async (market: string, src: string, csvSheets: string[]): Promise<number> => {
    const { extractFaqPairs, replaceFaqEntries } = await import('../retrieval/faq.js');
    const seen = new Set<string>();
    const pairs = csvSheets.flatMap((csv) => extractFaqPairs(csv)).filter((p) => {
      const k = p.question.toLowerCase(); if (seen.has(k)) return false; seen.add(k); return true;
    });
    if (pairs.length < 3) return 0;
    const mk = (await (await db()).query<{ id: number; code: string; name: string; default_lang: string }>('SELECT id, code, name, default_lang FROM markets WHERE code = $1', [market.toUpperCase()])).rows[0];
    if (!mk) return 0;
    const { localLangFor } = await import('../pipeline/stages/market-lang.js');
    const local = localLangFor(mk.code, mk.name, mk.default_lang).code;
    // A Tagalog/English market's answers have no single language → no fast path.
    return replaceFaqEntries(mk.id, src, pairs, local === 'tl' ? null : local);
  };
  app.post<{ Params: { market: string } }>('/admin/api/markets/:market/knowledge/upload', async (req, reply) => {
    const s = requireRole(req, reply, canEditConfig);
    if (!s) return;
    let category: string | undefined; let source: string | undefined; let filename: string | undefined; let buf: Buffer | undefined;
    let confirmDuplicate = false;
    let variantLabel = ''; let variantWhen = '';
    try {
      for await (const part of (req as any).parts()) {
        if (part.type === 'file') { filename = part.filename; buf = await part.toBuffer(); }
        else if (part.fieldname === 'confirmDuplicate') confirmDuplicate = String(part.value) === '1';
        else if (part.fieldname === 'variantLabel') variantLabel = String(part.value);
        else if (part.fieldname === 'variantWhen') variantWhen = String(part.value);
        else if (part.fieldname === 'category') category = String(part.value);
        else if (part.fieldname === 'source') source = String(part.value);
      }
    } catch (err) {
      return reply.code(400).send({ ok: false, reason: `upload read failed: ${String(err)}` });
    }
    if (!category || !KNOWLEDGE_CATEGORIES.includes(category as KnowledgeCategory)) {
      return reply.code(400).send({ ok: false, reason: `category must be one of ${KNOWLEDGE_CATEGORIES.join(', ')}` });
    }
    if (!buf || !filename) return reply.code(400).send({ ok: false, reason: 'no file uploaded' });
    const cat = category as KnowledgeCategory;
    const variant = variantLabel.trim() ? await readVariant({ label: variantLabel, when: variantWhen }) : null;
    if (typeof variant === 'string') return reply.code(400).send({ ok: false, reason: variant });
    if (variant) confirmDuplicate = true;
    const src = variant ? (await import('../ingest/kb-dedupe.js')).variantSource(source || filename, variant) : source || filename;
    const tagVariant = async () => { if (variant) await (await import('../ingest/kb-dedupe.js')).tagVariantChunks(req.params.market, src, variant); };
    const ext = (filename.split('.').pop() ?? '').toLowerCase();
    // .docx/.xlsx → CARD path: keep each scenario's text bound to its screenshot.
    if (ext === 'docx' || ext === 'xlsx') {
      try {
        const { extractDocxCards, extractXlsxCards } = await import('../ingest/extract-cards.js');
        const cards = ext === 'docx' ? await extractDocxCards(buf) : await extractXlsxCards(buf);
        if (cards.length === 0) return reply.code(400).send({ ok: false, reason: 'file produced no readable content' });
        if (!confirmDuplicate) {
          const dup = await kbDuplicateReport(req.params.market, src, cardParts(cards));
          if (dup) return reply.code(409).send({ ok: false, duplicate: true, report: dup, reason: 'Konten serupa sudah ada di Knowledge Base.' });
        }
        try {
          const r = await ingestCards(req.params.market, cat, src, cards);
          await tagVariant();
          // A variant stays out of the FAQ fast path: that path answers one fixed text per question.
          let faqPairs = 0;
          if (ext === 'xlsx' && !variant) {
            try {
              const XLSX = await import('xlsx');
              const wb = XLSX.read(buf, { type: 'buffer' });
              const sheets = wb.SheetNames.map((n) => wb.Sheets[n]).filter(Boolean).map((ws) => XLSX.utils.sheet_to_csv(ws!, { blankrows: false }));
              faqPairs = await storeFaqPairs(req.params.market, src, sheets);
            } catch (err) {
              req.log.warn({ err: String(err) }, 'xlsx faq pair extraction failed; knowledge upload kept');
            }
          }
          return { ok: true, source: src, ...r, faqPairs, variant };
        } catch (err) {
          req.log.error({ err: String(err instanceof Error ? err.stack ?? err.message : err) }, 'knowledge card ingest failed');
          return reply.code(400).send({ ok: false, reason: `card ingest failed: ${String(err instanceof Error ? err.message : err)}` });
        }
      } catch (err) {
        return reply.code(400).send({ ok: false, reason: `card extraction failed: ${String(err instanceof Error ? err.message : err)}` });
      }
    }
    // Other formats (.txt/.md/.csv/.pdf) → text path.
    let text: string;
    try {
      text = await parseFileToText(filename, buf);
    } catch (err) {
      return reply.code(400).send({ ok: false, reason: String(err instanceof Error ? err.message : err) });
    }
    if (!text.trim()) return reply.code(400).send({ ok: false, reason: 'file produced no readable text' });
    if (!confirmDuplicate) {
      const dup = await kbDuplicateReport(req.params.market, src, await knowledgeParts(cat, text));
      if (dup) return reply.code(409).send({ ok: false, duplicate: true, report: dup, reason: 'Konten serupa sudah ada di Knowledge Base.' });
    }
    try {
      const { runWithBusiness } = await import('../llm/business.js');
      const r = await runWithBusiness(req.params.market, () => ingestKnowledge(req.params.market, { category: cat, source: src, text }));
      await tagVariant();
      // A CSV FAQ sheet also feeds the FAQ fast path (src/retrieval/faq.ts):
      // its approved question/answer pairs, answered without the full pipeline.
      let faqPairs = 0;
      // A variant stays out of the FAQ fast path: that path answers one fixed text per question.
      if (ext === 'csv' && !variant) {
        try {
          faqPairs = await storeFaqPairs(req.params.market, src, [buf.toString('utf8')]);
        } catch (err) {
          req.log.warn({ err: String(err) }, 'faq pair extraction failed; knowledge upload kept');
        }
      }
      return { ok: true, source: src, ...r, faqPairs, variant };
    } catch (err) {
      req.log.error({ err: String(err instanceof Error ? err.stack ?? err.message : err) }, 'knowledge ingest failed');
      return reply.code(400).send({ ok: false, reason: `knowledge ingest failed: ${String(err instanceof Error ? err.message : err)}` });
    }
  });

  // ── Knowledge from a website (crawl) — src/ingest/web-crawl.ts, owner 2026-12-05 ──
  const webMarketId = async (code: string): Promise<number | null> =>
    (await (await db()).query<{ id: number }>('SELECT id FROM markets WHERE code = $1', [code.toUpperCase()])).rows[0]?.id ?? null;
  const webRow = (r: any) => ({ id: r.id, url: r.start_url, maxPages: r.max_pages, category: r.category, autoRefresh: r.auto_refresh, status: r.status,
    lastCrawledAt: r.last_crawled_at ? new Date(r.last_crawled_at).toISOString() : null, lastError: r.last_error, stats: r.stats ?? {},
    pages: r.pages ?? 0, chunks: r.chunks ?? 0, createdBy: r.created_by });
  const WEB_SELECT = `SELECT w.*, (SELECT count(*)::int FROM kb_web_pages p WHERE p.source_id = w.id AND p.status = 'ok') pages,
      (SELECT COALESCE(sum(chunks), 0)::int FROM kb_web_pages p WHERE p.source_id = w.id) chunks FROM kb_web_sources w`;
  const webInput = (b: any): { ok: true; v: { maxPages: number; category: string; autoRefresh: string } } | { ok: false; reason: string } => {
    const maxPages = Math.floor(Number(b?.maxPages ?? 50));
    if (!(maxPages >= 1 && maxPages <= 300)) return { ok: false, reason: 'Maksimal halaman 1–300.' };
    const category = String(b?.category ?? 'handbook');
    if (!KNOWLEDGE_CATEGORIES.includes(category as KnowledgeCategory) || category === 'transcript') return { ok: false, reason: 'Kategori tidak valid.' };
    const autoRefresh = b?.autoRefresh === 'weekly' ? 'weekly' : 'off';
    return { ok: true, v: { maxPages, category, autoRefresh } };
  };
  app.get<{ Params: { market: string } }>('/admin/api/markets/:market/knowledge/web', async (req, reply) => {
    if (!requireAuth(req, reply)) return;
    const mid = await webMarketId(req.params.market);
    if (mid == null) return reply.code(404).send({ ok: false, reason: 'market not found' });
    return { ok: true, sites: (await (await db()).query(`${WEB_SELECT} WHERE w.market_id = $1 ORDER BY w.created_at DESC`, [mid])).rows.map(webRow) };
  });
  app.post<{ Params: { market: string }; Body: { url?: string; maxPages?: number; category?: string; autoRefresh?: string } }>('/admin/api/markets/:market/knowledge/web', async (req, reply) => {
    const s = requireRole(req, reply, canEditConfig);
    if (!s) return;
    const mid = await webMarketId(req.params.market);
    if (mid == null) return reply.code(404).send({ ok: false, reason: 'market not found' });
    const { checkUrlShape, FetchRefused } = await import('../ingest/web-fetch.js');
    const { normalizeUrl, startCrawl } = await import('../ingest/web-crawl.js');
    let raw = String(req.body?.url ?? '').trim();
    if (raw && !/^https?:\/\//i.test(raw)) raw = `https://${raw}`;
    let url: string;
    try { url = normalizeUrl(checkUrlShape(raw).toString(), raw) ?? raw; checkUrlShape(url); }
    catch (err) { return reply.code(400).send({ ok: false, reason: err instanceof FetchRefused ? err.message : 'Alamat website tidak valid.' }); }
    // DNS must resolve to a public address before anything is saved (the crawler checks every request again).
    try {
      const dns = await import('node:dns');
      const { isPublicIp } = await import('../ingest/web-fetch.js');
      const addrs = await dns.promises.lookup(new URL(url).hostname, { all: true });
      if (!addrs.length || addrs.some((a) => !isPublicIp(a.address))) return reply.code(400).send({ ok: false, reason: 'Alamat ini mengarah ke jaringan internal / privat — tidak bisa dibaca.' });
    } catch { return reply.code(400).send({ ok: false, reason: 'Domain website tidak ditemukan.' }); }
    const v = webInput(req.body);
    if (!v.ok) return reply.code(400).send(v);
    const conn = await db();
    const r = (await conn.query(
      `INSERT INTO kb_web_sources (market_id, start_url, max_pages, category, auto_refresh, created_by) VALUES ($1,$2,$3,$4,$5,$6)
       ON CONFLICT (market_id, start_url) DO UPDATE SET max_pages = EXCLUDED.max_pages, category = EXCLUDED.category, auto_refresh = EXCLUDED.auto_refresh RETURNING id`,
      [mid, url, v.v.maxPages, v.v.category, v.v.autoRefresh, s.user ?? null])).rows[0];
    startCrawl(r.id);
    logger.info({ market: req.params.market, url, by: s.user }, 'knowledge website added, crawl started');
    return { ok: true, site: webRow((await conn.query(`${WEB_SELECT} WHERE w.id = $1`, [r.id])).rows[0]) };
  });
  app.put<{ Params: { market: string; id: string }; Body: { maxPages?: number; category?: string; autoRefresh?: string } }>('/admin/api/markets/:market/knowledge/web/:id', async (req, reply) => {
    const s = requireRole(req, reply, canEditConfig);
    if (!s) return;
    const mid = await webMarketId(req.params.market);
    const v = webInput(req.body);
    if (!v.ok) return reply.code(400).send(v);
    const r = await (await db()).query('UPDATE kb_web_sources SET max_pages = $3, category = $4, auto_refresh = $5 WHERE id = $1 AND market_id = $2', [Number(req.params.id), mid, v.v.maxPages, v.v.category, v.v.autoRefresh]);
    return r.rowCount ? { ok: true } : reply.code(404).send({ ok: false, reason: 'not found' });
  });
  app.post<{ Params: { market: string; id: string } }>('/admin/api/markets/:market/knowledge/web/:id/crawl', async (req, reply) => {
    const s = requireRole(req, reply, canEditConfig);
    if (!s) return;
    const mid = await webMarketId(req.params.market);
    const row = (await (await db()).query('SELECT id FROM kb_web_sources WHERE id = $1 AND market_id = $2', [Number(req.params.id), mid])).rows[0];
    if (!row) return reply.code(404).send({ ok: false, reason: 'not found' });
    const { startCrawl } = await import('../ingest/web-crawl.js');
    return { ok: true, started: startCrawl(row.id) };
  });
  app.delete<{ Params: { market: string; id: string } }>('/admin/api/markets/:market/knowledge/web/:id', async (req, reply) => {
    const s = requireRole(req, reply, canEditConfig);
    if (!s) return;
    const mid = await webMarketId(req.params.market);
    const { deleteWebSource, isCrawling } = await import('../ingest/web-crawl.js');
    if (isCrawling(Number(req.params.id))) return reply.code(409).send({ ok: false, reason: 'Crawl sedang berjalan — tunggu selesai lalu hapus.' });
    const ok = mid != null && await deleteWebSource(mid, Number(req.params.id));
    if (ok) logger.info({ market: req.params.market, id: req.params.id, by: s.user }, 'knowledge website deleted');
    return ok ? { ok: true } : reply.code(404).send({ ok: false, reason: 'not found' });
  });
  app.get<{ Params: { market: string; id: string } }>('/admin/api/markets/:market/knowledge/web/:id/pages', async (req, reply) => {
    if (!requireAuth(req, reply)) return;
    const mid = await webMarketId(req.params.market);
    const rows = (await (await db()).query<any>(
      `SELECT p.url, p.title, p.status, p.chunks, p.note, p.fetched_at FROM kb_web_pages p JOIN kb_web_sources w ON w.id = p.source_id
        WHERE w.id = $1 AND w.market_id = $2 ORDER BY p.status <> 'ok', p.url LIMIT 400`, [Number(req.params.id), mid])).rows;
    return { ok: true, pages: rows.map((r) => ({ url: r.url, title: r.title, status: r.status, chunks: r.chunks, note: r.note, fetchedAt: new Date(r.fetched_at).toISOString() })) };
  });

  // Dry-run preview of pasted text: chunk count + sample headings + warnings,
  // WITHOUT embedding/inserting. Lets the owner sanity-check before committing.
  app.post<{ Params: { market: string }; Body: { category?: string; text?: string } }>(
    '/admin/api/markets/:market/knowledge/preview', async (req, reply) => {
      const s = requireRole(req, reply, canEditConfig);
      if (!s) return;
      const { category, text } = req.body ?? {};
      if (!category || !KNOWLEDGE_CATEGORIES.includes(category as KnowledgeCategory)) {
        return reply.code(400).send({ ok: false, reason: `category must be one of ${KNOWLEDGE_CATEGORIES.join(', ')}` });
      }
      if (!text || !text.trim()) return reply.code(400).send({ ok: false, reason: 'text is required' });
      const r = await previewKnowledge({ category: category as KnowledgeCategory, source: 'preview', text });
      return { ok: true, ...r };
    });

  // Retrieval diagnostics: what SOP chunks does a question match (top-8 by
  // cosine, floor 0 so near-misses show), so the owner can see + tune retrieval.
  app.post<{ Params: { market: string }; Body: { query?: string; intent?: string } }>(
    '/admin/api/markets/:market/knowledge/diagnose', async (req, reply) => {
      // Diagnostics returns SOP chunk previews (incl. internal BO-flow / KYC
      // scripts), so require the config-edit role, not just any authed user.
      const s = requireRole(req, reply, canEditConfig);
      if (!s) return;
      const { query, intent } = req.body ?? {};
      if (!query || !query.trim()) return reply.code(400).send({ ok: false, reason: 'query is required' });
      const hits = await diagnoseRetrieval(req.params.market, query.trim(), intent);
      return { ok: true, hits };
    });

  // ── Codary browser: read-only view onto Codary's own CMS, so the owner can
  // browse the source without opening Codary's site. Never feeds the reply
  // pipeline — this is a dashboard convenience only.
  // The console's selected market (?market=BDT) → its Codary team, so the
  // Codary tab and side panel show only that market's content (owner
  // 2026-11-03). Matched on the market name (= the currency code, as Codary
  // names its teams), then the code. No ?market, or no matching team → null =
  // unfiltered (the old behaviour).
  let teamsCache: { at: number; teams: Array<{ id: number; name: string }> } | null = null;
  async function codaryTeamOf(market: string | undefined): Promise<number | null> {
    if (!market) return null;
    const m = (await (await db()).query<{ code: string; name: string }>('SELECT code, name FROM markets WHERE code = $1', [market.toUpperCase()])).rows[0];
    if (!m) return null;
    if (!teamsCache || Date.now() - teamsCache.at > 600_000) teamsCache = { at: Date.now(), teams: await codaryTeams() };
    return codaryTeamFor(m.name, teamsCache.teams) ?? codaryTeamFor(m.code, teamsCache.teams);
  }
  async function teamCategoryIds(market: string | undefined): Promise<Set<number> | null> {
    const team = await codaryTeamOf(market);
    return team == null ? null : new Set((await codaryCategories(team)).map((c) => c.id));
  }

  app.get('/admin/api/codary/status', async (req, reply) => {
    if (!requireAuth(req, reply)) return;
    // Inactive categories (e.g. INACTIVE PROMOTION): the agents' side panel hides them.
    return { ok: true, configured: isCodaryConfigured(), inactiveCategoryIds: INACTIVE_CODARY_CATEGORY_IDS };
  });

  app.get<{ Querystring: { market?: string } }>('/admin/api/codary/categories', async (req, reply) => {
    if (!requireAuth(req, reply)) return;
    if (!isCodaryConfigured()) return reply.code(400).send({ ok: false, reason: 'The API is not configured (set CODARY_EMAIL/CODARY_PASSWORD)' });
    try {
      return { ok: true, categories: await codaryCategories(await codaryTeamOf(req.query.market)) };
    } catch (err) {
      logger.warn({ err: String(err) }, 'codary categories fetch failed');
      return reply.code(502).send({ ok: false, reason: String(err instanceof Error ? err.message : err) });
    }
  });

  app.get<{ Querystring: { market?: string } }>('/admin/api/codary/brands', async (req, reply) => {
    if (!requireAuth(req, reply)) return;
    if (!isCodaryConfigured()) return reply.code(400).send({ ok: false, reason: 'The API is not configured (set CODARY_EMAIL/CODARY_PASSWORD)' });
    try {
      return { ok: true, brands: await codaryBrands(await codaryTeamOf(req.query.market)) };
    } catch (err) {
      logger.warn({ err: String(err) }, 'codary brands fetch failed');
      return reply.code(502).send({ ok: false, reason: String(err instanceof Error ? err.message : err) });
    }
  });

  app.get<{ Querystring: { category_id?: string } }>('/admin/api/codary/pages', async (req, reply) => {
    if (!requireAuth(req, reply)) return;
    const categoryId = Number(req.query.category_id);
    if (!Number.isFinite(categoryId)) return reply.code(400).send({ ok: false, reason: 'category_id is required' });
    try {
      return { ok: true, pages: await codaryPages(categoryId) };
    } catch (err) {
      logger.warn({ err: String(err) }, 'codary pages fetch failed');
      return reply.code(502).send({ ok: false, reason: String(err instanceof Error ? err.message : err) });
    }
  });

  // A Codary image through our server, for "Insert into reply" (ReqAI TKT-0490
  // follow-up): the browser's own fetch of the image fails CORS once the
  // panel's <img> has cached it, so the reply box could not stage it.
  // Guard context: protects against this route fetching arbitrary URLs (SSRF) —
  // only URLs under CODARY_IMAGE_BASE_URL, no "..", images only, ≤ 10 MB,
  // logged-in users only. False trigger: a Codary image moved to another host
  // → 400 and the agent uses "Copy image". Bypass: none needed (Copy image).
  app.get<{ Querystring: { url?: string } }>('/admin/api/codary/image', async (req, reply) => {
    if (!requireAuth(req, reply)) return;
    const base = `${env().CODARY_IMAGE_BASE_URL ?? ''}`.replace(/\/+$/, '');
    const url = String(req.query.url ?? '');
    if (!base || !url.startsWith(`${base}/`) || url.includes('..') || url.length > 600) return reply.code(400).send({ ok: false, reason: 'not an API image' });
    try {
      const r = await fetch(url, { signal: AbortSignal.timeout(15_000) });
      const type = r.headers.get('content-type') ?? '';
      if (!r.ok || !/^image\//.test(type)) return reply.code(502).send({ ok: false, reason: `codary image ${r.status}` });
      const buf = Buffer.from(await r.arrayBuffer());
      if (buf.length > 10 * 1024 * 1024) return reply.code(413).send({ ok: false, reason: 'image too large' });
      return reply.header('content-type', type).header('cache-control', 'private, max-age=3600').send(buf);
    } catch (err) {
      logger.warn({ err: String(err) }, 'codary image fetch failed');
      return reply.code(502).send({ ok: false, reason: 'codary image fetch failed' });
    }
  });

  // One call returns everything under a page — sections, subtabs, and the
  // actual per-language script text — so the dashboard can render a page in
  // a single request instead of chaining three round trips itself.
  app.get<{ Querystring: { page_id?: string } }>('/admin/api/codary/page-content', async (req, reply) => {
    if (!requireAuth(req, reply)) return;
    const pageId = Number(req.query.page_id);
    if (!Number.isFinite(pageId)) return reply.code(400).send({ ok: false, reason: 'page_id is required' });
    try {
      const sections = await codarySections([pageId]);
      const sectionIds = sections.map((s) => s.id);
      const [subtabs, rawVariants] = await Promise.all([codarySubtabs(sectionIds), codaryVariants(sectionIds)]);
      const variants = rawVariants.map((v) => ({ ...v, image_url: resolveCodaryImageUrl(v.image_path) }));
      return { ok: true, sections, subtabs, variants };
    } catch (err) {
      logger.warn({ err: String(err) }, 'codary page-content fetch failed');
      return reply.code(502).send({ ok: false, reason: String(err instanceof Error ? err.message : err) });
    }
  });

  // Search across the whole Codary tree (page names + variant body text) so
  // the owner can jump straight to a hit instead of drilling down by hand.
  app.get<{ Querystring: { q?: string; market?: string } }>('/admin/api/codary/search', async (req, reply) => {
    if (!requireAuth(req, reply)) return;
    if (!isCodaryConfigured()) return reply.code(400).send({ ok: false, reason: 'The API is not configured (set CODARY_EMAIL/CODARY_PASSWORD)' });
    const term = (req.query.q ?? '').trim();
    if (term.length < 2) return reply.code(400).send({ ok: false, reason: 'Search term must be at least 2 characters' });
    try {
      const [allPageMatches, allVariantHits, inTeam] = await Promise.all([codarySearchPages(term), codarySearchVariants(term, req.query.market ? 300 : 50), teamCategoryIds(req.query.market)]);
      const pageMatches = inTeam ? allPageMatches.filter((p) => inTeam.has(p.category_id)) : allPageMatches;
      // Other markets' hits dropped below; keep the dashboard's usual 50.
      const variantHits = allVariantHits;
      const sections = await codaryGetSectionsByIds([...new Set(variantHits.map((v) => v.section_id))]);
      const sectionById = new Map(sections.map((s) => [s.id, s]));
      const pages = await codaryGetPagesByIds([...new Set(sections.map((s) => s.page_id))]);
      const pageById = new Map(pages.map((p) => [p.id, p]));
      const contentMatches = variantHits
        .map((v) => {
          const sec = sectionById.get(v.section_id);
          const pg = sec ? pageById.get(sec.page_id) : undefined;
          if (!sec || !pg) return null;
          return {
            section_id: sec.id,
            section_name: sec.name,
            page_id: pg.id,
            page_name: pg.name,
            category_id: pg.category_id,
            subtab_id: v.subtab_id,
            brand_id: v.brand_id,
            language: v.language,
            body: v.body,
            variant_id: v.id ?? null,
            image_url: resolveCodaryImageUrl(v.image_path),
            hidden: v.hidden ?? null,
          };
        })
        .filter((m): m is NonNullable<typeof m> => m !== null && (!inTeam || inTeam.has(m.category_id)))
        .slice(0, 50);
      return { ok: true, pageMatches, contentMatches };
    } catch (err) {
      logger.warn({ err: String(err) }, 'codary search failed');
      return reply.code(502).send({ ok: false, reason: String(err instanceof Error ? err.message : err) });
    }
  });

  // Codary side panel in the chat view (ReqAI TKT-0490): each agent's own
  // starred responses, read live from Codary (with their page and section).
  app.get<{ Querystring: { market?: string } }>('/admin/api/codary/favourites', async (req, reply) => {
    const s = requireAuth(req, reply); if (!s) return;
    const key = favouriteUserKey(s);
    if (!key) return { ok: true, favourites: [] };
    const ids = await listCodaryFavourites(key);
    if (!ids.length || !isCodaryConfigured()) return { ok: true, ids, favourites: [] };
    try {
      const vs = await codaryGetVariantsByIds(ids);
      const sections = await codaryGetSectionsByIds([...new Set(vs.map((v) => v.section_id))]);
      const secById = new Map(sections.map((x) => [x.id, x]));
      const pages = await codaryGetPagesByIds([...new Set(sections.map((x) => x.page_id))]);
      const pageById = new Map(pages.map((p) => [p.id, p]));
      const order = new Map(ids.map((id, i) => [id, i]));
      const inTeam = await teamCategoryIds(req.query.market);
      const favourites = vs.flatMap((v) => {
        const sec = secById.get(v.section_id); const pg = sec ? pageById.get(sec.page_id) : undefined;
        if (!sec || !pg || v.id == null || (inTeam && !inTeam.has(pg.category_id))) return [];
        return [{ variant_id: v.id, section_id: sec.id, section_name: sec.name, page_id: pg.id, page_name: pg.name, category_id: pg.category_id,
          subtab_id: v.subtab_id, brand_id: v.brand_id, language: v.language, body: v.body, image_url: resolveCodaryImageUrl(v.image_path), hidden: v.hidden ?? null }];
      }).sort((a, b) => (order.get(a.variant_id) ?? 0) - (order.get(b.variant_id) ?? 0));
      return { ok: true, ids, favourites };
    } catch (err) {
      logger.warn({ err: String(err) }, 'codary favourites fetch failed');
      return reply.code(502).send({ ok: false, ids, reason: String(err instanceof Error ? err.message : err) });
    }
  });

  app.post<{ Params: { variantId: string }; Body: { on?: boolean } }>('/admin/api/codary/favourites/:variantId', async (req, reply) => {
    const s = requireAuth(req, reply); if (!s) return;
    const key = favouriteUserKey(s);
    const variantId = Number(req.params.variantId);
    if (!key) return reply.code(400).send({ ok: false, reason: 'No user on this login' });
    if (!Number.isInteger(variantId) || variantId <= 0) return reply.code(400).send({ ok: false, reason: 'variantId is required' });
    await setCodaryFavourite(key, variantId, req.body?.on !== false);
    return { ok: true, ids: await listCodaryFavourites(key) };
  });

  app.delete<{ Params: { market: string }; Querystring: { source?: string } }>(
    '/admin/api/markets/:market/knowledge', async (req, reply) => {
      const s = requireRole(req, reply, canEditConfig);
      if (!s) return;
      if (!req.query.source) return reply.code(400).send({ ok: false, reason: 'source required' });
      if (req.query.source.startsWith(REVIEWED_KNOWLEDGE_PREFIX)) return reply.code(409).send({ ok: false, reason: 'Arsipkan dari Review knowledge.' });
      const removed = await deleteKnowledgeSource(req.params.market, req.query.source);
      return { ok: true, removed };
    });

  // Per-question list / delete of one source (JavaFX QA ADM-042).
  app.post<{ Params: { market: string }; Body: { source?: string } }>(
    '/admin/api/markets/:market/knowledge/questions', async (req, reply) => {
      if (!requireAuth(req, reply)) return;
      const source = req.body?.source;
      if (!source) return reply.code(400).send({ ok: false, reason: 'source required' });
      const { sourceQuestions } = await import('../ingest/knowledge.js');
      return { ok: true, questions: await sourceQuestions(req.params.market, source) };
    });
  app.post<{ Params: { market: string }; Body: { source?: string; question?: string } }>(
    '/admin/api/markets/:market/knowledge/questions/delete', async (req, reply) => {
      const s = requireRole(req, reply, canEditConfig);
      if (!s) return;
      const { source, question } = req.body ?? {};
      if (!source || !question) return reply.code(400).send({ ok: false, reason: 'source and question required' });
      if (source.startsWith(REVIEWED_KNOWLEDGE_PREFIX)) return reply.code(409).send({ ok: false, reason: 'Buat revisi dari Review knowledge.' });
      const { deleteSourceQuestion } = await import('../ingest/knowledge.js');
      const r = await deleteSourceQuestion(req.params.market, source, question);
      if (!r.faq && !r.chunks) return reply.code(404).send({ ok: false, reason: 'Pertanyaan tidak ditemukan di sumber ini.' });
      logger.info({ market: req.params.market, by: s.user, source, question: question.slice(0, 120), ...r }, 'knowledge question deleted');
      return { ok: true, ...r };
    });

  // Delete by source in the BODY — robust for names with special chars (&, spaces)
  // that get mangled in a query string when proxied.
  app.post<{ Params: { market: string }; Body: { source?: string } }>(
    '/admin/api/markets/:market/knowledge/delete', async (req, reply) => {
      const s = requireRole(req, reply, canEditConfig);
      if (!s) return;
      const source = req.body?.source;
      if (!source) return reply.code(400).send({ ok: false, reason: 'source required' });
      if (source.startsWith(REVIEWED_KNOWLEDGE_PREFIX)) return reply.code(409).send({ ok: false, reason: 'Arsipkan dari Review knowledge.' });
      const removed = await deleteKnowledgeSource(req.params.market, source);
      return { ok: true, removed };
    });

  // ── alerts: send a test notification to verify Lark/Telegram setup ──
  app.post<{ Params: { market: string } }>('/admin/api/markets/:market/alert-test', async (req, reply) => {
    const s = requireRole(req, reply, canEditConfig);
    if (!s) return;
    const r = await sendTestAlert(req.params.market);
    if (!r.configured) return reply.code(400).send({ ok: false, reason: 'Belum ada Lark webhook atau Telegram yang tersimpan. Isi salah satu, Save changes, lalu kirim test.' });
    const failed = r.results.filter((x) => !x.ok);
    return { ok: failed.length === 0, results: r.results };
  });

  // ── self-learning: knowledge gaps + draft answers ──
  app.get<{ Params: { market: string }; Querystring: { days?: string } }>(
    '/admin/api/markets/:market/gaps', async (req, reply) => {
      if (!requireAuth(req, reply)) return;
      const days = Math.max(1, Math.min(90, Number(req.query.days) || 30));
      return { ok: true, gaps: await findKnowledgeGaps(req.params.market, days) };
    });

  // ── knowledge base health: coverage + answered/no-answer/low-confidence + top gaps ──
  app.get<{ Params: { market: string }; Querystring: { days?: string } }>(
    '/admin/api/markets/:market/kb-health', async (req, reply) => {
      if (!requireAuth(req, reply)) return;
      const days = Math.max(1, Math.min(90, Number(req.query.days) || 30));
      return { ok: true, health: await getKnowledgeHealth(req.params.market, days) };
    });

  app.post<{ Params: { market: string }; Body: { question?: string; samples?: string[] } }>(
    '/admin/api/markets/:market/gaps/draft', async (req, reply) => {
      const s = requireRole(req, reply, canEditConfig);
      if (!s) return;
      const { question, samples } = req.body ?? {};
      if (!question || !question.trim()) return reply.code(400).send({ ok: false, reason: 'question required' });
      return { ok: true, draft: await draftAnswer(question, samples ?? []) };
    });

  // ── corrections: review AI replies, teach the AI when one wasn't ideal ──
  app.get<{ Params: { market: string }; Querystring: { days?: string; low?: string; limit?: string } }>(
    '/admin/api/markets/:market/corrections/candidates', async (req, reply) => {
      const s = requireRole(req, reply, canEditConfig);
      if (!s) return;
      const cands = await listCorrectionCandidates(req.params.market, {
        days: Number(req.query.days) || 7,
        onlyLow: req.query.low === '1' || req.query.low === 'true',
        limit: Number(req.query.limit) || 40,
      });
      return { ok: true, candidates: cands };
    });

  app.post<{ Params: { market: string }; Body: ApplyCorrectionInput }>(
    '/admin/api/markets/:market/corrections/apply', async (req, reply) => {
      const s = requireRole(req, reply, canEditConfig);
      if (!s) return;
      const b = req.body ?? ({} as ApplyCorrectionInput);
      if (!b.kind || !['knowledge', 'memory', 'dismiss'].includes(b.kind)) {
        return reply.code(400).send({ ok: false, reason: "kind must be 'knowledge', 'memory', or 'dismiss'" });
      }
      if (b.kind !== 'dismiss' && !b.correction?.trim()) {
        return reply.code(400).send({ ok: false, reason: 'correction text is required' });
      }
      try {
        const r = await applyCorrection(req.params.market, b, s.user ?? 'unknown');
        return r;
      } catch (err) {
        return reply.code(400).send({ ok: false, reason: String(err instanceof Error ? err.message : err) });
      }
    });

  app.get<{ Params: { market: string } }>(
    '/admin/api/markets/:market/corrections', async (req, reply) => {
      if (!requireAuth(req, reply)) return;
      return { ok: true, corrections: await listAppliedCorrections(req.params.market) };
    });

  // ── users (owner only) ──
  // Every agent login has a Team > Agents profile (linked, named after the
  // login, Not accepting, level CS) so it can be given groups / companies.
  // No-op when one is already linked. Best-effort: the login stays created.
  const ensureAgentProfile = async (adminUserId: number, username: string): Promise<void> => {
    try {
      const has = (await (await db()).query('SELECT 1 FROM team_agents WHERE admin_user_id = $1', [adminUserId])).rows.length;
      if (!has) await createAgent(instanceMarket(), { name: username, adminUserId, status: 'not_accepting' });
    } catch (err) { logger.warn({ err: String(err), adminUserId }, 'agent profile for new agent login failed'); }
  };
  app.get('/admin/api/users', async (req, reply) => {
    if (!requireRole(req, reply, canManageUsers)) return;
    return { ok: true, users: await listUsers() };
  });

  // ── roles (RBAC, owner only) ──
  app.get('/admin/api/roles', async (req, reply) => {
    if (!requireRole(req, reply, canManageUsers)) return;
    const system = Object.fromEntries((['owner', 'manager', 'agent', 'viewer'] as Role[]).map((r) => [r, systemAccess(r)]));
    return { ok: true, roles: await listRoles(), menus: MENUS, actions: ACTIONS, system };
  });
  app.post<{ Body: { name?: string; baseRole?: Role; menus?: unknown; actions?: unknown } }>('/admin/api/roles', async (req, reply) => {
    const s = requireRole(req, reply, canManageUsers); if (!s) return;
    const r = await saveRole({ name: req.body?.name ?? '', baseRole: req.body?.baseRole as Role, menus: req.body?.menus, actions: req.body?.actions }, s.user ?? null);
    if (r.ok) logger.info({ by: s.user, roleId: r.id, name: req.body?.name }, 'admin role created');
    return r.ok ? r : reply.code(400).send(r);
  });
  app.put<{ Params: { id: string }; Body: { name?: string; baseRole?: Role; menus?: unknown; actions?: unknown } }>('/admin/api/roles/:id', async (req, reply) => {
    const s = requireRole(req, reply, canManageUsers); if (!s) return;
    const r = await saveRole({ id: Number(req.params.id), name: req.body?.name ?? '', baseRole: req.body?.baseRole as Role, menus: req.body?.menus, actions: req.body?.actions }, s.user ?? null);
    if (r.ok) logger.info({ by: s.user, roleId: r.id }, 'admin role updated');
    return r.ok ? r : reply.code(400).send(r);
  });
  app.delete<{ Params: { id: string } }>('/admin/api/roles/:id', async (req, reply) => {
    const s = requireRole(req, reply, canManageUsers); if (!s) return;
    const r = await deleteRole(Number(req.params.id));
    if (r.ok) logger.info({ by: s.user, roleId: req.params.id }, 'admin role deleted');
    return r.ok ? r : reply.code(400).send(r);
  });
  // { roleId } (custom role → its base type) / { role } (built-in) and per-user overrides.
  const cleanOverrides = (o: unknown): { menus: Record<string, string>; actions: Record<string, boolean> } | null => {
    if (!o || typeof o !== 'object') return null;
    const x = o as { menus?: Record<string, unknown>; actions?: Record<string, unknown> };
    const menus: Record<string, string> = {}; const actions: Record<string, boolean> = {};
    for (const [k, v] of Object.entries(x.menus ?? {})) if ((MENU_IDS as string[]).includes(k) && k !== 'users' && (v === 'none' || v === 'view' || v === 'edit')) menus[k] = v;
    for (const [k, v] of Object.entries(x.actions ?? {})) if ((ACTION_IDS as string[]).includes(k) && typeof v === 'boolean') actions[k] = v;
    return Object.keys(menus).length || Object.keys(actions).length ? { menus, actions } : null;
  };
  void normalizeAccess;
  // Markets for a manager: only codes that exist; anything else is dropped.
  const cleanMarkets = async (m: unknown): Promise<string[] | undefined> => {
    if (!Array.isArray(m)) return undefined;
    const codes = new Set((await listMarkets()).map((x) => x.code.toUpperCase()));
    return [...new Set(m.map((x) => String(x).toUpperCase()).filter((x) => codes.has(x)))];
  };
  app.post<{ Body: { username?: string; password?: string; role?: Role; markets?: string[]; roleId?: number | null } }>('/admin/api/users', async (req, reply) => {
    if (!requireRole(req, reply, canManageUsers)) return;
    const { username, password } = req.body ?? {};
    let role = req.body?.role;
    const roleId = req.body?.roleId ? Number(req.body.roleId) : null;
    if (roleId) { const b = await customRoleBase(roleId); if (!b) return reply.code(400).send({ ok: false, reason: 'Role tidak ditemukan.' }); role = b; }
    const markets = (await cleanMarkets(req.body?.markets)) ?? [];
    if (!username || !password || !role || !['owner', 'manager', 'viewer', 'agent'].includes(role)) {
      return reply.code(400).send({ ok: false, reason: 'username, password, role required' });
    }
    let u: Awaited<ReturnType<typeof createUser>>;
    try {
      u = await createUser(username, password, role, markets);
    } catch {
      return reply.code(409).send({ ok: false, reason: 'username taken' });
    }
    // An agent login gets its Team > Agents profile at once (owner 2026-10-20:
    // "Elmera" added here never showed on Team, so couldn't get companies).
    if (roleId) await updateUser(u.id, { roleId });
    if (role === 'agent') await ensureAgentProfile(u.id, u.username);
    return { ok: true, user: { id: u.id, username: u.username, role: u.role, active: u.active, markets: u.markets } };
  });
  app.put<{ Params: { id: string }; Body: { role?: Role; active?: boolean; password?: string; markets?: string[]; roleId?: number | null; menuOverrides?: unknown } }>(
    '/admin/api/users/:id', async (req, reply) => {
      const s = requireRole(req, reply, canManageUsers);
      if (!s) return;
      const b = req.body ?? {};
      const before = (await (await db()).query<{ username: string; role: string; active: boolean }>('SELECT username, role, active FROM admin_users WHERE id = $1', [Number(req.params.id)])).rows[0];
      const patch: Parameters<typeof updateUser>[1] = { active: b.active, password: b.password, markets: await cleanMarkets(b.markets) };
      // Built-in role picked → custom role cleared; custom role picked → its base type.
      if (b.roleId) { const base = await customRoleBase(Number(b.roleId)); if (!base) return reply.code(400).send({ ok: false, reason: 'Role tidak ditemukan.' }); patch.roleId = Number(b.roleId); patch.role = base; }
      else if (b.role) { if (!['owner', 'manager', 'viewer', 'agent'].includes(b.role)) return reply.code(400).send({ ok: false, reason: 'role tidak valid' }); patch.role = b.role; patch.roleId = null; }
      if ('menuOverrides' in b) patch.menuOverrides = cleanOverrides(b.menuOverrides);
      if (await wouldRemoveLastOwner(Number(req.params.id), { role: patch.role, active: patch.active })) return reply.code(400).send({ ok: false, reason: 'Ini owner aktif terakhir — tambahkan owner lain dulu.' });
      await updateUser(Number(req.params.id), patch);
      if (patch.role === 'agent') {
        const u = (await (await db()).query<{ username: string }>('SELECT username FROM admin_users WHERE id = $1', [Number(req.params.id)])).rows[0];
        if (u) await ensureAgentProfile(Number(req.params.id), u.username);
      }
      if (before) {
        const actor = s.user ?? 'unknown';
        if (patch.role && patch.role !== before.role) await logTeamChange(null, actor, 'Ubah role', before.username, `${before.role} → ${patch.role}`);
        if (patch.active != null && patch.active !== before.active) await logTeamChange(null, actor, patch.active ? 'Aktifkan login' : 'Nonaktifkan login', before.username);
        if (patch.password) await logTeamChange(null, actor, 'Reset password', before.username);
      }
      return { ok: true };
    });
  app.delete<{ Params: { id: string } }>('/admin/api/users/:id', async (req, reply) => {
    const s = requireRole(req, reply, canManageUsers);
    if (!s) return;
    if (Number(req.params.id) === s.userId) return reply.code(400).send({ ok: false, reason: 'cannot delete yourself' });
    if (await wouldRemoveLastOwner(Number(req.params.id), { delete: true })) return reply.code(400).send({ ok: false, reason: 'Ini owner aktif terakhir — tambahkan owner lain dulu.' });
    const gone = (await (await db()).query<{ username: string }>('SELECT username FROM admin_users WHERE id = $1', [Number(req.params.id)])).rows[0];
    await deleteUser(Number(req.params.id));
    if (gone) await logTeamChange(null, s.user ?? 'unknown', 'Hapus login', gone.username);
    return { ok: true };
  });

  // Companies: the DB-backed registry powering the public chatbot widget's
  // `company` field and the /chatbot-:company shareable URL (src/server.ts) —
  // same canEditConfig bar as every other config-write endpoint (knowledge
  // upload, config PUT).
  // Company badge colours for every logged-in console user (agents too) — owner 2026-10-21.
  app.get<{ Params: { market: string } }>('/admin/api/markets/:market/brand-colors', async (req, reply) => {
    if (!requireAuth(req, reply)) return;
    return { ok: true, colors: await brandColors(req.params.market) };
  });
  app.get<{ Params: { market: string } }>('/admin/api/markets/:market/companies', async (req, reply) => {
    if (!requireRole(req, reply, canEditConfig)) return;
    return { ok: true, companies: await listCompanies(req.params.market) };
  });
  app.post<{ Params: { market: string }; Body: { name?: string; sourceCompany?: string } }>(
    '/admin/api/markets/:market/companies', async (req, reply) => {
      if (!requireRole(req, reply, canEditConfig)) return;
      const { name, sourceCompany } = req.body ?? {};
      if (!name) return reply.code(400).send({ ok: false, reason: 'name is required' });
      const r = await createCompany(req.params.market, name, sourceCompany);
      if (!r.ok) return reply.code(409).send(r);
      return { ok: true };
    });
  // Per-company chat branding: welcome message + profile image (omit a field to keep it, null to clear).
  app.put<{ Params: { market: string; name: string }; Body: { welcomeMessage?: string | null; chatAvatar?: string | null; aiName?: string | null; badgeColor?: string | null } }>(
    // bodyLimit: a 1 MB image is ~1.4 MB as base64 — above Fastify's 1 MB default.
    '/admin/api/markets/:market/companies/:name/branding', { bodyLimit: 2_000_000 }, async (req, reply) => {
      if (!requireRole(req, reply, canEditConfig)) return;
      const { welcomeMessage, chatAvatar, aiName, badgeColor } = req.body ?? {};
      const r = await updateCompanyBranding(req.params.market, req.params.name, { welcomeMessage, chatAvatar, aiName, badgeColor });
      if (!r.ok) return reply.code(400).send(r);
      return { ok: true };
    });
  // ── Katalog & Order (owner 2026-11-27) — src/commerce/store.ts ──
  // Catalog / settings: config editors. Orders: anyone who handles chats
  // (owner, manager, agent) can confirm payment and update the status.
  const shopCompany = async (market: string, name: string, reply: import('fastify').FastifyReply) => {
    const { companyRow, readSettings } = await import('../commerce/store.js');
    const c = await companyRow(market, name);
    if (!c) { reply.code(404).send({ ok: false, reason: 'unknown company' }); return null; }
    return { c, settings: readSettings(c.commerce) };
  };
  const canHandleOrders = (r: Role) => r === 'owner' || r === 'manager' || r === 'agent';

  app.get<{ Params: { market: string } }>('/admin/api/markets/:market/shop', async (req, reply) => {
    if (!requireAuth(req, reply)) return;
    const { readSettings, marketAllowsShop } = await import('../commerce/store.js');
    // allowed = the market is E-commerce / Marketplace (or forced on) → the
    // dashboard shows the "Katalog & Order" menu (admin/app/page.tsx).
    const allowed = await marketAllowsShop(req.params.market.toUpperCase());
    const rows = (await (await db()).query<{ id: number; name: string; commerce: unknown; products: number; open_orders: number }>(
      `SELECT c.id, c.name, c.commerce,
              (SELECT count(*)::int FROM products p WHERE p.company_id = c.id) products,
              (SELECT count(*)::int FROM orders o WHERE o.company_id = c.id AND o.status IN ('pending_payment','payment_review','paid')) open_orders
         FROM companies c JOIN markets m ON m.id = c.market_id WHERE upper(m.code) = upper($1) ORDER BY c.name`, [req.params.market])).rows;
    return { ok: true, allowed, companies: rows.map((r) => ({ name: r.name, enabled: allowed && readSettings(r.commerce).enabled, products: r.products, openOrders: r.open_orders })) };
  });
  app.get<{ Params: { market: string; name: string } }>('/admin/api/markets/:market/companies/:name/shop', async (req, reply) => {
    if (!requireRole(req, reply, canEditConfig)) return;
    const x = await shopCompany(req.params.market, req.params.name, reply); if (!x) return;
    const { listProducts, publicSettings } = await import('../commerce/store.js');
    return { ok: true, settings: publicSettings(x.settings), products: await listProducts(x.c.id) };
  });
  app.put<{ Params: { market: string; name: string }; Body: unknown }>('/admin/api/markets/:market/companies/:name/shop', { bodyLimit: 2_000_000 }, async (req, reply) => {
    if (!requireRole(req, reply, canEditConfig)) return;
    const x = await shopCompany(req.params.market, req.params.name, reply); if (!x) return;
    const { validateSettings, saveSettings, publicSettings, scheduleCatalogKnowledge } = await import('../commerce/store.js');
    const v = validateSettings(req.body, x.settings);
    if (!v.ok) return reply.code(400).send(v);
    await saveSettings(x.c.id, v.settings);
    scheduleCatalogKnowledge(x.c.id);
    return { ok: true, settings: publicSettings(v.settings) };
  });
  app.post<{ Params: { market: string; name: string }; Body: unknown }>('/admin/api/markets/:market/companies/:name/products', { bodyLimit: 2_000_000 }, async (req, reply) => {
    if (!requireRole(req, reply, canEditConfig)) return;
    const x = await shopCompany(req.params.market, req.params.name, reply); if (!x) return;
    const { upsertProduct, similarProducts } = await import('../commerce/store.js');
    // Duplicate guard (owner 2026-12-08, src/commerce/dedupe.ts): a same / similar
    // product → 409 with the matches; the dashboard asks, then re-sends with
    // confirmDuplicate: true (the bypass for genuinely separate products).
    const body = (req.body ?? {}) as { name?: unknown; sku?: unknown; confirmDuplicate?: unknown };
    if (body.confirmDuplicate !== true) {
      const matches = await similarProducts(x.c.id, body, null);
      if (matches.length) return reply.code(409).send({ ok: false, duplicate: true, matches, reason: 'Produk yang sama / mirip sudah ada.' });
    }
    const r = await upsertProduct(x.c.id, null, req.body);
    return r.ok ? r : reply.code(400).send(r);
  });
  app.put<{ Params: { market: string; name: string; id: string }; Body: unknown }>('/admin/api/markets/:market/companies/:name/products/:id', { bodyLimit: 2_000_000 }, async (req, reply) => {
    if (!requireRole(req, reply, canEditConfig)) return;
    const x = await shopCompany(req.params.market, req.params.name, reply); if (!x) return;
    const { upsertProduct, similarProducts, listProducts } = await import('../commerce/store.js');
    // Renaming / re-coding into another product's name or SKU → same duplicate check (price edits never ask).
    const body = (req.body ?? {}) as { name?: unknown; sku?: unknown; confirmDuplicate?: unknown };
    const cur = (await listProducts(x.c.id)).find((p) => p.id === Number(req.params.id));
    // Marketplace products are read-only here: the next sync would overwrite any edit.
    if (cur && (cur.source === 'shopee' || cur.source === 'tiktok')) return reply.code(409).send({ ok: false, reason: 'Produk ini dari marketplace — ubah harga/stok/nama di toko Shopee/Tokopedia, lalu tekan Sinkron sekarang.' });
    const renamed = !!cur && ((typeof body.name === 'string' && body.name.trim() !== cur.name) || (typeof body.sku === 'string' && body.sku.trim() !== (cur.sku ?? '')));
    if (renamed && body.confirmDuplicate !== true) {
      const matches = await similarProducts(x.c.id, body, cur!.id);
      if (matches.length) return reply.code(409).send({ ok: false, duplicate: true, matches, reason: 'Produk yang sama / mirip sudah ada.' });
    }
    
    const r = await upsertProduct(x.c.id, Number(req.params.id), req.body);
    return r.ok ? r : reply.code(400).send(r);
  });
  app.delete<{ Params: { market: string; name: string; id: string } }>('/admin/api/markets/:market/companies/:name/products/:id', async (req, reply) => {
    if (!requireRole(req, reply, canEditConfig)) return;
    const x = await shopCompany(req.params.market, req.params.name, reply); if (!x) return;
    const { deleteProduct, listProducts } = await import('../commerce/store.js');
    const cur = (await listProducts(x.c.id)).find((p) => p.id === Number(req.params.id));
    if (cur && (cur.source === 'shopee' || cur.source === 'tiktok')) return reply.code(409).send({ ok: false, reason: 'Produk ini dari marketplace — hapus/nonaktifkan di toko, lalu Sinkron sekarang (atau Putuskan koneksi tokonya).' });
    return { ok: await deleteProduct(x.c.id, Number(req.params.id)) };
  });

  // ── Marketplace connectors: Shopee / Tokopedia via TikTok Shop, read-only (owner 2026-12-09) ──
  // src/commerce/marketplace/. Tokens never leave the server; the admin sees status only.
  const mpGate = async (market: string, name: string, reply: import('fastify').FastifyReply) => {
    const x = await shopCompany(market, name, reply); if (!x) return null;
    const { marketAllowsShop } = await import('../commerce/store.js');
    if (!(await marketAllowsShop(x.c.marketCode))) { reply.code(403).send({ ok: false, reason: 'Koneksi marketplace hanya untuk market bertipe online shop / marketplace.' }); return null; }
    return x;
  };
  app.get<{ Params: { market: string; name: string } }>('/admin/api/markets/:market/companies/:name/marketplace', async (req, reply) => {
    if (!requireRole(req, reply, canEditConfig)) return;
    const x = await mpGate(req.params.market, req.params.name, reply); if (!x) return;
    const { listConnections, platformStatus } = await import('../commerce/marketplace/connections.js');
    return { ok: true, market: x.c.marketCode, platforms: await platformStatus(x.c.marketId), connections: await listConnections(x.c.id) };
  });
  app.post<{ Params: { market: string; name: string; platform: string } }>('/admin/api/markets/:market/companies/:name/marketplace/:platform/connect', async (req, reply) => {
    const s = requireRole(req, reply, canEditConfig); if (!s) return;
    const x = await mpGate(req.params.market, req.params.name, reply); if (!x) return;
    const { isPlatform, adapterFor } = await import('../commerce/marketplace/index.js');
    if (!isPlatform(req.params.platform)) return reply.code(400).send({ ok: false, reason: 'Platform tidak dikenal.' });
    const { secretBoxReady } = await import('../lib/secret-box.js');
    const a = adapterFor(req.params.platform);
    if (!a.capabilities.products && !a.capabilities.orders) return reply.code(409).send({ ok: false, reason: 'Konektor ini belum diaktifkan: endpoint masih diverifikasi dengan dokumen resmi.' });
    if (!secretBoxReady()) return reply.code(500).send({ ok: false, reason: 'Kunci enkripsi server belum diset (COMMERCE_ENC_KEY). Hubungi admin sistem.' });
    const { getAppCreds } = await import('../commerce/marketplace/credentials.js');
    const app = await getAppCreds(x.c.marketId, req.params.platform);
    if (!a.configured(app)) return reply.code(409).send({ ok: false, reason: `Isi dulu kredensial app ${req.params.platform === 'shopee' ? 'Shopee' : 'TikTok Shop (Tokopedia)'} market ${x.c.marketCode}, lalu Simpan.` });
    const { signState, callbackUrl } = await import('../commerce/marketplace/connections.js');
    return { ok: true, url: a.authorizeUrl(signState({ companyId: x.c.id, platform: req.params.platform, user: s.user ?? 'admin' }), callbackUrl(req.params.platform), app!) };
  });
  // Per-market app credentials (owner 2026-12-09, L-268): each online-shop market
  // enters its OWN Shopee / TikTok Shop app. Stored for the company's market, sealed;
  // secrets are never sent back (only "tersimpan").
  app.put<{ Params: { market: string; name: string; platform: string }; Body: Record<string, unknown> }>('/admin/api/markets/:market/companies/:name/marketplace/:platform/credentials', async (req, reply) => {
    const s = requireRole(req, reply, canEditConfig); if (!s) return;
    const x = await mpGate(req.params.market, req.params.name, reply); if (!x) return;
    const { isPlatform } = await import('../commerce/marketplace/index.js');
    if (!isPlatform(req.params.platform)) return reply.code(400).send({ ok: false, reason: 'Platform tidak dikenal.' });
    const { secretBoxReady } = await import('../lib/secret-box.js');
    if (!secretBoxReady()) return reply.code(500).send({ ok: false, reason: 'Kunci enkripsi server belum diset (COMMERCE_ENC_KEY). Hubungi admin sistem.' });
    const { saveAppCreds, publicCreds } = await import('../commerce/marketplace/credentials.js');
    const r = await saveAppCreds(x.c.marketId, req.params.platform, req.body ?? {}, s.user ?? 'admin');
    if (!r.ok) return reply.code(400).send(r);
    await logTeamChange(x.c.marketCode, s.user ?? 'admin', 'Ubah kredensial marketplace', `${x.c.marketCode} · ${req.params.platform}`, null);
    return { ok: true, creds: await publicCreds(x.c.marketId, req.params.platform) };
  });
  app.delete<{ Params: { market: string; name: string; platform: string } }>('/admin/api/markets/:market/companies/:name/marketplace/:platform/credentials', async (req, reply) => {
    const s = requireRole(req, reply, canEditConfig); if (!s) return;
    const x = await mpGate(req.params.market, req.params.name, reply); if (!x) return;
    const { isPlatform } = await import('../commerce/marketplace/index.js');
    if (!isPlatform(req.params.platform)) return reply.code(400).send({ ok: false, reason: 'Platform tidak dikenal.' });
    const { deleteAppCreds } = await import('../commerce/marketplace/credentials.js');
    await deleteAppCreds(x.c.marketId, req.params.platform);
    await logTeamChange(x.c.marketCode, s.user ?? 'admin', 'Ubah kredensial marketplace', `${x.c.marketCode} · ${req.params.platform}`, 'dihapus');
    return { ok: true };
  });
  app.post<{ Params: { market: string; name: string; id: string }; Body: { force?: boolean } }>('/admin/api/markets/:market/companies/:name/marketplace/:id/sync', async (req, reply) => {
    if (!requireRole(req, reply, canEditConfig)) return;
    const x = await mpGate(req.params.market, req.params.name, reply); if (!x) return;
    const { connectionRow } = await import('../commerce/marketplace/connections.js');
    const row = await connectionRow(Number(req.params.id));
    if (!row || row.company_id !== x.c.id) return reply.code(404).send({ ok: false, reason: 'Koneksi tidak ditemukan.' });
    const { syncConnection } = await import('../commerce/marketplace/sync.js');
    const r = await syncConnection(row.id, { force: req.body?.force === true });
    return r.ok ? { ok: true, result: r } : reply.code(400).send({ ok: false, reason: r.reason, result: r });
  });
  app.post<{ Params: { market: string; name: string; id: string } }>('/admin/api/markets/:market/companies/:name/marketplace/:id/disconnect', async (req, reply) => {
    const s = requireRole(req, reply, canEditConfig); if (!s) return;
    const x = await mpGate(req.params.market, req.params.name, reply); if (!x) return;
    const { disconnect, connectionRow } = await import('../commerce/marketplace/connections.js');
    const row = await connectionRow(Number(req.params.id));
    if (!row || row.company_id !== x.c.id || !(await disconnect(x.c.id, row.id))) return reply.code(404).send({ ok: false, reason: 'Koneksi tidak ditemukan.' });
    await logTeamChange(req.params.market, s.user ?? 'admin', 'Putuskan marketplace', `${x.c.name} · ${row.platform}`, row.shop_name ?? row.shop_id);
    const { scheduleCatalogKnowledge } = await import('../commerce/store.js');
    scheduleCatalogKnowledge(x.c.id);
    return { ok: true };
  });
  app.post<{ Params: { market: string; name: string } }>('/admin/api/markets/:market/companies/:name/products/import', async (req, reply) => {
    if (!requireRole(req, reply, canEditConfig)) return;
    const x = await shopCompany(req.params.market, req.params.name, reply); if (!x) return;
    if (!req.isMultipart()) return reply.code(400).send({ ok: false, reason: 'Upload a .csv or .xlsx file.' });
    const file = await req.file();
    if (!file) return reply.code(400).send({ ok: false, reason: 'Upload a .csv or .xlsx file.' });
    const { importProducts } = await import('../commerce/store.js');
    // Form fields sent before the file: preview=1 (plan only) and decisions
    // (JSON row → 'new' | 'skip' | 'update:<id>') after the user reviewed the plan.
    const field = (k: string): string => { const f = (file.fields as Record<string, unknown>)[k] as { value?: unknown } | undefined; return f && typeof f.value === 'string' ? f.value : ''; };
    let decisions: Record<string, string> | null = null;
    if (field('decisions')) { try { const d = JSON.parse(field('decisions')) as unknown; if (d && typeof d === 'object' && !Array.isArray(d)) decisions = d as Record<string, string>; } catch { return reply.code(400).send({ ok: false, reason: 'decisions is not valid JSON.' }); } }
    const r = await importProducts(x.c.id, await file.toBuffer(), { preview: field('preview') === '1', decisions });
    return r.ok ? r : reply.code('needsConfirm' in r && r.needsConfirm ? 409 : 400).send(r);
  });
  app.post<{ Params: { market: string; name: string } }>('/admin/api/markets/:market/companies/:name/products/sync', async (req, reply) => {
    if (!requireRole(req, reply, canEditConfig)) return;
    const x = await shopCompany(req.params.market, req.params.name, reply); if (!x) return;
    const { syncProducts, saveSettings } = await import('../commerce/store.js');
    const r = await syncProducts(x.c.id, x.settings);
    if (x.settings.sync) {
      x.settings.sync.lastSyncAt = new Date().toISOString();
      x.settings.sync.lastResult = r.ok ? `${r.created} baru, ${r.updated} diperbarui, ${r.deactivated} dinonaktifkan` : r.reason;
      await saveSettings(x.c.id, x.settings);
    }
    return r.ok ? r : reply.code(400).send(r);
  });
  app.get<{ Params: { market: string }; Querystring: { status?: string; company?: string } }>('/admin/api/markets/:market/orders', async (req, reply) => {
    if (!requireRole(req, reply, canHandleOrders)) return;
    const ids = (await (await db()).query<{ id: number }>(
      `SELECT c.id FROM companies c JOIN markets m ON m.id = c.market_id WHERE upper(m.code) = upper($1) AND ($2::text = '' OR lower(c.name) = lower($2))`,
      [req.params.market, req.query.company ?? ''])).rows.map((r) => r.id);
    const { listOrders } = await import('../commerce/store.js');
    return { ok: true, orders: ids.length ? await listOrders(ids, req.query.status) : [] };
  });
  const marketCompanyIds = async (market: string) => (await (await db()).query<{ id: number }>(
    'SELECT c.id FROM companies c JOIN markets m ON m.id = c.market_id WHERE upper(m.code) = upper($1)', [market])).rows.map((r) => r.id);
  app.patch<{ Params: { market: string; id: string }; Body: { status?: string; staffNote?: string; notify?: boolean } }>('/admin/api/markets/:market/orders/:id', async (req, reply) => {
    const s = requireRole(req, reply, canHandleOrders); if (!s) return;
    const { setOrderStatus, STATUS_MESSAGE, postOrderMessage } = await import('../commerce/store.js');
    const r = await setOrderStatus(Number(req.params.id), await marketCompanyIds(req.params.market), req.body?.status, req.body?.staffNote, s.user ?? null);
    if (!r.ok) return reply.code(400).send(r);
    // Tell the customer in their chat (the widget's reply poll shows it).
    if (r.changed && req.body?.notify !== false) await postOrderMessage(r.order.conversationId, STATUS_MESSAGE[r.order.status](r.order)).catch(() => {});
    logger.info({ code: r.order.code, status: r.order.status, by: s.user }, 'order status changed');
    return r;
  });
  app.get<{ Params: { market: string; id: string } }>('/admin/api/markets/:market/orders/:id/proof', async (req, reply) => {
    if (!requireRole(req, reply, canHandleOrders)) return;
    const { orderProof } = await import('../commerce/store.js');
    // Only an order of a company in this market (the URL's market is what the role was checked against).
    const own = (await (await db()).query('SELECT 1 FROM orders WHERE id = $1 AND company_id = ANY($2::int[])', [Number(req.params.id), await marketCompanyIds(req.params.market)])).rowCount;
    if (!own) return reply.code(404).send({ ok: false });
    const p = await orderProof(Number(req.params.id));
    if (!p) return reply.code(404).send({ ok: false });
    reply.header('Cache-Control', 'private, no-store').header('X-Content-Type-Options', 'nosniff');
    return reply.type(p.mime).send(p.bytes);
  });

  // ── Plugin & API per company (owner 2026-11-23) ──
  // Design: src/admin/widget-theme.ts. API keys: src/admin/api-keys.ts — any
  // config editor sees them; only the owner creates / revokes (a key answers
  // chats as the company from any server).
  app.get<{ Params: { market: string; name: string } }>(
    '/admin/api/markets/:market/companies/:name/widget', async (req, reply) => {
      if (!requireRole(req, reply, canEditConfig)) return;
      const { getWidgetTheme, widgetCompanyId, DEFAULT_THEME, FONTS } = await import('./widget-theme.js');
      const id = await widgetCompanyId(req.params.market, req.params.name);
      if (id == null) return reply.code(404).send({ ok: false, reason: 'unknown company' });
      const { listApiKeys } = await import('./api-keys.js');
      return { ok: true, theme: await getWidgetTheme(req.params.market, req.params.name), defaults: DEFAULT_THEME, fonts: FONTS, keys: await listApiKeys(id) };
    });
  app.put<{ Params: { market: string; name: string }; Body: unknown }>(
    '/admin/api/markets/:market/companies/:name/widget', async (req, reply) => {
      if (!requireRole(req, reply, canEditConfig)) return;
      const { saveWidgetTheme } = await import('./widget-theme.js');
      const r = await saveWidgetTheme(req.params.market, req.params.name, req.body);
      if (!r.ok) return reply.code(400).send(r);
      return r;
    });
  app.post<{ Params: { market: string; name: string }; Body: { name?: string } }>(
    '/admin/api/markets/:market/companies/:name/api-keys', async (req, reply) => {
      const s = requireRole(req, reply, canManageUsers); if (!s) return;
      const { widgetCompanyId } = await import('./widget-theme.js');
      const id = await widgetCompanyId(req.params.market, req.params.name);
      if (id == null) return reply.code(404).send({ ok: false, reason: 'unknown company' });
      const { createApiKey } = await import('./api-keys.js');
      const r = await createApiKey(id, String(req.body?.name ?? ''), s.user ?? 'owner');
      if (!r.ok) return reply.code(400).send(r);
      logger.info({ company: req.params.name, keyId: r.row.id, by: s.user }, 'api key created');
      return r;
    });
  app.delete<{ Params: { market: string; name: string; id: string } }>(
    '/admin/api/markets/:market/companies/:name/api-keys/:id', async (req, reply) => {
      const s = requireRole(req, reply, canManageUsers); if (!s) return;
      const { widgetCompanyId } = await import('./widget-theme.js');
      const id = await widgetCompanyId(req.params.market, req.params.name);
      if (id == null) return reply.code(404).send({ ok: false, reason: 'unknown company' });
      const { revokeApiKey } = await import('./api-keys.js');
      const ok = await revokeApiKey(id, Number(req.params.id));
      if (ok) logger.info({ company: req.params.name, keyId: req.params.id, by: s.user }, 'api key revoked');
      return ok ? { ok: true } : reply.code(404).send({ ok: false, reason: 'key not found' });
    });
  app.delete<{ Params: { market: string; name: string } }>(
    '/admin/api/markets/:market/companies/:name', async (req, reply) => {
      if (!requireRole(req, reply, canEditConfig)) return;
      await deleteCompany(req.params.market, req.params.name);
      return { ok: true };
    });

  // Agent self-service profile. An agent may only change their own display
  // details and availability; group/capacity/account linkage remain manager-owned.
  app.get<{ Params: { market: string } }>('/admin/api/markets/:market/agent/profile', async (req, reply) => {
    const s = requireAuth(req, reply); if (!s) return;
    if (s.role !== 'agent' || !s.userId) return reply.code(403).send({ ok: false, reason: 'agent login required' });
    const agent = await agentForUser(s.userId, req.params.market);
    if (!agent) return reply.code(404).send({ ok: false, reason: 'agent profile is not linked' });
    return { ok: true, agent };
  });
  // Agent profile card for the Traffic inbox's right column (any signed-in role).
  app.get<{ Params: { market: string; id: string } }>('/admin/api/markets/:market/team/agents/:id/card', async (req, reply) => {
    if (!requireAuth(req, reply)) return;
    const { agentCard } = await import('./team.js');
    const card = await agentCard(req.params.market, Number(req.params.id));
    if (!card) return reply.code(404).send({ ok: false, reason: 'not found' });
    return { ok: true, agent: card };
  });

  // The agent's own missed-chat state (banner + repeating sound until they
  // switch accepting back on) — see takeMissedAssignments.
  app.get<{ Params: { market: string } }>('/admin/api/markets/:market/agent/missed', async (req, reply) => {
    const s = requireAuth(req, reply); if (!s) return;
    if (s.role !== 'agent' || !s.userId) return { ok: true, missedAt: null, conversationId: null };
    const agent = await agentForUser(s.userId, req.params.market);
    if (!agent) return { ok: true, missedAt: null, conversationId: null };
    const { agentMissedState } = await import('./team.js');
    return { ok: true, ...(await agentMissedState(agent.id)) };
  });

  app.put<{ Params: { market: string }; Body: { name?: string; avatarUrl?: string | null; status?: AgentStatus; statusReason?: string } }>(
    '/admin/api/markets/:market/agent/profile', async (req, reply) => {
      const s = requireAuth(req, reply); if (!s) return;
      if (s.role !== 'agent' || !s.userId) return reply.code(403).send({ ok: false, reason: 'agent login required' });
      const current = await agentForUser(s.userId, req.params.market);
      if (!current) return reply.code(404).send({ ok: false, reason: 'agent profile is not linked' });
      const { name, avatarUrl, status, statusReason } = req.body ?? {};
      // "Not accepting" needs a reason (TKT-0764); a reason alone changes it while staying not accepting.
      const { AGENT_STATUS_REASONS } = await import('./team.js');
      const okReason = (r: unknown): r is (typeof AGENT_STATUS_REASONS)[number] => (AGENT_STATUS_REASONS as readonly string[]).includes(String(r));
      if (status === 'not_accepting' && !okReason(statusReason)) return reply.code(400).send({ ok: false, reason: 'choose a reason: personal break, scheduled break or in a meeting' });
      if (status === undefined && statusReason !== undefined && (!okReason(statusReason) || current.status !== 'not_accepting')) return reply.code(400).send({ ok: false, reason: 'a reason only applies while not accepting chats' });
      if (name !== undefined && !name.trim()) return reply.code(400).send({ ok: false, reason: 'name is required' });
      if (status !== undefined && !['accepting', 'not_accepting', 'off_duty'].includes(status)) return reply.code(400).send({ ok: false, reason: 'invalid status' });
      if (avatarUrl && avatarUrl.length > 1_400_000) return reply.code(400).send({ ok: false, reason: 'avatar is too large' });
      if (avatarUrl && !/^https:\/\//i.test(avatarUrl) && !/^data:image\/(png|jpe?g|webp);base64,/i.test(avatarUrl)) return reply.code(400).send({ ok: false, reason: 'avatar must be an HTTPS URL or image upload' });
      const agent = await updateAgent(req.params.market, current.id, { name, avatarUrl, status, ...(statusReason !== undefined ? { statusReason: statusReason as never } : {}) });
      if (agent?.status === 'accepting') {
        const { runQueueDrainForAgent } = await import('../pipeline/index.js');
        await runQueueDrainForAgent(agent.id);
      }
      return { ok: true, agent };
    });

  // Live push for an open console tab — Server-Sent Events, since the tab
  // otherwise only finds out on its next 5–15 s poll. Agents get their own
  // events ("assigned to you", "missed", "message"); EVERY role gets the
  // 'traffic' broadcast (traffic-notify.ts: a chat changed → refetch now;
  // owner 2026-10-19). Single PM2 fork process, so the in-memory pub/sub in
  // agent-events.ts is all that's needed (see its own header comment).
  app.get<{ Params: { market: string } }>(
    '/admin/api/markets/:market/agent-events', async (req, reply) => {
      const s = requireAuth(req, reply); if (!s) return;
      const agent = s.role === 'agent' && s.userId ? await agentForUser(s.userId, req.params.market) : null;

      reply.hijack();
      reply.raw.writeHead(200, {
        'Content-Type': 'text/event-stream',
        'Cache-Control': 'no-cache',
        Connection: 'keep-alive',
        // Tell nginx not to buffer this stream — without it the "assigned"
        // push can sit in the proxy buffer instead of reaching the agent.
        'X-Accel-Buffering': 'no',
      });
      // retry: how soon the BROWSER reconnects a dropped stream (its own retry
      // isn't throttled in background tabs, unlike a page timer).
      reply.raw.write('retry: 2000\n: connected\n\n');
      const send = (event: unknown) => { reply.raw.write(`data: ${JSON.stringify(event)}\n\n`); };
      const unsubscribeTraffic = subscribeTraffic(send);
      const unsubscribe = agent ? subscribeAgentEvents(agent.id, send) : () => {};
      // Opening the dashboard makes the agent online: hand them chats already
      // waiting in their team's queue, up to their limit.
      if (agent?.status === 'accepting') {
        const { runQueueDrainForAgent } = await import('../pipeline/index.js');
        void runQueueDrainForAgent(agent.id).catch(() => {});
      }
      // Keep the connection alive through idle proxies/load balancers.
      const heartbeat = setInterval(() => reply.raw.write(': ping\n\n'), 25_000);
      req.raw.on('close', () => {
        clearInterval(heartbeat);
        unsubscribe();
        unsubscribeTraffic();
        reply.raw.end();
      });
    });

  // ── canned responses: searched/inserted from the reply box's "#" icon ──
  // Private ones (owner_user_id) are only ever listed/changed for their owner.
  const cannedViewer = (s: { userId?: number; user?: string }): CannedViewer => ({ id: s.userId ?? null, user: s.user ?? 'unknown' });
  app.get<{ Params: { market: string }; Querystring: { q?: string; company?: string; limit?: string } }>(
    '/admin/api/markets/:market/canned-responses', async (req, reply) => {
      const s = requireAuth(req, reply);
      if (!s) return;
      const viewer = cannedViewer(s);
      const [responses, companies] = await Promise.all([
        listCannedResponses(req.params.market, { q: req.query.q, company: req.query.company, limit: req.query.limit ? Number(req.query.limit) || undefined : undefined, viewer }),
        listCannedResponseCompanies(req.params.market, viewer),
      ]);
      return { ok: true, responses, companies };
    });
  app.post<{ Params: { market: string }; Body: CannedResponseInput }>(
    '/admin/api/markets/:market/canned-responses', async (req, reply) => {
      const s = requireRole(req, reply, canEditCannedResponses);
      if (!s) return;
      const b = req.body ?? ({} as CannedResponseInput);
      try {
        const r = await createCannedResponse(req.params.market, b, cannedViewer(s));
        return { ok: true, response: r };
      } catch (err) {
        return reply.code(400).send({ ok: false, reason: String(err instanceof Error ? err.message : err) });
      }
    });
  app.put<{ Params: { market: string; id: string }; Body: Partial<CannedResponseInput> }>(
    '/admin/api/markets/:market/canned-responses/:id', async (req, reply) => {
      const s = requireRole(req, reply, canEditCannedResponses);
      if (!s) return;
      try {
        const r = await updateCannedResponse(req.params.market, Number(req.params.id), req.body ?? {}, cannedViewer(s));
        if (!r) return reply.code(404).send({ ok: false, reason: 'not found' });
        return { ok: true, response: r };
      } catch (err) {
        return reply.code(400).send({ ok: false, reason: String(err instanceof Error ? err.message : err) });
      }
    });
  // Fold another entry's language variants into this one, then delete it.
  app.post<{ Params: { market: string; id: string }; Body: { fromId?: number } }>(
    '/admin/api/markets/:market/canned-responses/:id/merge', async (req, reply) => {
      const s = requireRole(req, reply, canEditCannedResponses);
      if (!s) return;
      try {
        const r = await mergeCannedResponses(req.params.market, Number(req.params.id), Number(req.body?.fromId), cannedViewer(s));
        if (!r) return reply.code(404).send({ ok: false, reason: 'not found' });
        return { ok: true, response: r };
      } catch (err) {
        return reply.code(400).send({ ok: false, reason: String(err instanceof Error ? err.message : err) });
      }
    });
  app.delete<{ Params: { market: string; id: string } }>(
    '/admin/api/markets/:market/canned-responses/:id', async (req, reply) => {
      // Shared: owner/manager only. Your own private one: you, whatever your role.
      const s = requireAuth(req, reply);
      if (!s) return;
      const viewer = cannedViewer(s);
      if (!canEditConfig(s.role!) && !(await isOwnPrivateCannedResponse(req.params.market, Number(req.params.id), viewer))) {
        return reply.code(403).send({ ok: false, reason: 'forbidden' });
      }
      const removed = await deleteCannedResponse(req.params.market, Number(req.params.id), viewer);
      if (!removed) return reply.code(404).send({ ok: false, reason: 'not found' });
      return { ok: true };
    });

  // ── Team > Suggested Services: the topic menu per market / per brand ──
  // (owner 2026-11-16; src/lib/quick-menu-store.ts). ?company= = that brand's
  // own copy; without it = the market's menu.
  app.get<{ Params: { market: string }; Querystring: { company?: string } }>('/admin/api/markets/:market/quick-menu', async (req, reply) => {
    if (!requireRole(req, reply, canEditConfig)) return;
    const { getMenuConfig } = await import('../lib/quick-menu-store.js');
    const r = await getMenuConfig(req.params.market, req.query.company || null);
    if ('error' in r) return reply.code(404).send({ ok: false, reason: r.error });
    return { ok: true, ...r };
  });
  // Export for review (owner 2026-12-14): the market menu + every brand copy, one row per button.
  app.get<{ Params: { market: string } }>('/admin/api/markets/:market/quick-menu.xlsx', async (req, reply) => {
    if (!requireRole(req, reply, canEditConfig)) return;
    const { quickMenuExportXlsx } = await import('./quick-menu-export.js');
    let buf: Buffer;
    try { buf = await quickMenuExportXlsx(req.params.market); }
    catch (err) { return reply.code(404).send({ ok: false, reason: String((err as Error).message ?? err) }); }
    return reply.header('Content-Type', 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet')
      .header('Content-Disposition', `attachment; filename="suggested-services-${req.params.market.toUpperCase()}-${new Date().toISOString().slice(0, 10)}.xlsx"`)
      .send(buf);
  });
  app.put<{ Params: { market: string }; Body: { company?: string | null; tree?: unknown } }>('/admin/api/markets/:market/quick-menu', async (req, reply) => {
    const s = requireRole(req, reply, canEditConfig);
    if (!s) return;
    const { saveMenu } = await import('../lib/quick-menu-store.js');
    const r = await saveMenu(req.params.market, req.body?.company || null, req.body?.tree, s.user ?? null);
    if (!r.ok) return reply.code(400).send(r);
    logger.info({ market: req.params.market, company: req.body?.company || null, by: s.user }, 'quick menu saved');
    return { ok: true };
  });
  app.delete<{ Params: { market: string }; Querystring: { company?: string } }>('/admin/api/markets/:market/quick-menu', async (req, reply) => {
    const s = requireRole(req, reply, canEditConfig);
    if (!s) return;
    const { deleteMenu } = await import('../lib/quick-menu-store.js');
    const r = await deleteMenu(req.params.market, req.query.company || null);
    if (!r.ok) return reply.code(404).send(r);
    logger.info({ market: req.params.market, company: req.query.company || null, by: s.user, removed: r.removed }, 'quick menu reset');
    return { ok: true, removed: r.removed };
  });

  // ── Team > Chatbots: per-brand Active/Inactive/Disabled status ──
  app.get<{ Params: { market: string } }>('/admin/api/markets/:market/team/chatbots', async (req, reply) => {
    if (!requireAuth(req, reply)) return;
    return { ok: true, brands: await listBrands(req.params.market) };
  });
  app.put<{ Params: { market: string; id: string }; Body: { status?: BrandStatus; assignedGroupId?: number | null; telegramBotToken?: string | null; telegramWebhookUrl?: string; telegramEnabled?: boolean; force?: boolean } }>(
    '/admin/api/markets/:market/team/chatbots/:id', async (req, reply) => {
      const sess = requireRole(req, reply, canEditConfig);
      if (!sess) return;
      const b = req.body ?? {};
      const brandId = Number(req.params.id);
      const status = b.status;
      if (status !== undefined && !['active', 'inactive', 'disabled'].includes(status)) {
        return reply.code(400).send({ ok: false, reason: "status must be 'active', 'inactive', or 'disabled'" });
      }
      if (status === undefined && b.assignedGroupId === undefined && b.telegramBotToken === undefined && b.telegramEnabled === undefined) {
        return reply.code(400).send({ ok: false, reason: 'status, assignedGroupId, telegramBotToken or telegramEnabled is required' });
      }
      const webhookUrl = b.telegramWebhookUrl;
      const needUrl = (typeof b.telegramBotToken === 'string' && b.telegramBotToken.trim()) || b.telegramEnabled === true;
      if (needUrl && (!webhookUrl || !/^https:\/\//i.test(webhookUrl) || !webhookUrl.endsWith(`/telegram/webhook/${brandId}`))) {
        return reply.code(400).send({ ok: false, reason: 'A public HTTPS webhook URL for this company is required' });
      }
      const brands = await import('./brands.js');
      // Telegram (owner 2026-10-20): link / replace, unlink, on/off.
      let telegram: Record<string, unknown> | undefined;
      if (typeof b.telegramBotToken === 'string' && b.telegramBotToken.trim()) {
        // QA 2026-12-08 ("token bot Telegram per brand belum berhasil"): a token is
        // often pasted with BotFather's whole message, a "bot" prefix or the API
        // URL around it — take the token out of whatever was pasted.
        const token = brands.extractTelegramToken(b.telegramBotToken);
        if (!token) {
          logger.warn({ brandId, len: b.telegramBotToken.trim().length }, 'telegram link: no token found in pasted text');
          return reply.code(400).send({ ok: false, reason: 'Format token Telegram tidak valid. Salin token dari BotFather, contoh: 123456789:AAH…' });
        }
        const r = await brands.linkBrandTelegram(req.params.market, brandId, token, webhookUrl!, b.force === true);
        if (!r.ok) {
          // Never the token — only the bot id part (public) and Telegram's reason.
          logger.warn({ brandId, botId: token.split(':')[0], reason: 'reason' in r ? r.reason : undefined, needsConfirm: 'needsConfirm' in r }, 'telegram link not completed');
          return reply.code('needsConfirm' in r ? 409 : 400).send(r);
        }
        telegram = { bot: r.bot, replaced: r.replaced };
        logger.info({ brandId, bot: r.bot, replaced: r.replaced, by: (req as any).session?.user }, 'telegram bot linked');
      } else if (b.telegramBotToken === null) {
        const r = await brands.unlinkBrandTelegram(req.params.market, brandId);
        if (!r.ok) return reply.code(400).send(r);
      }
      if (typeof b.telegramEnabled === 'boolean' && b.telegramBotToken === undefined) {
        const r = await brands.setBrandTelegramEnabled(req.params.market, brandId, b.telegramEnabled, webhookUrl ?? '');
        if (!r.ok) { logger.warn({ brandId, enabled: b.telegramEnabled, reason: r.reason }, 'telegram on/off failed'); return reply.code(400).send(r); }
      }
      let brand: unknown = null;
      if (status !== undefined || b.assignedGroupId !== undefined) {
        // Who switched a chatbot off is recorded (RRFX 2026-12-09: the bot sat Inactive all day and nobody could tell who changed it).
        const prev = status !== undefined ? (await (await db()).query<{ name: string; status: string }>('SELECT name, status FROM brands WHERE id=$1', [brandId])).rows[0] : undefined;
        brand = await updateBrandChatbot(req.params.market, brandId, { status, assignedGroupId: b.assignedGroupId });
        if (!brand) return reply.code(404).send({ ok: false, reason: 'not found' });
        if (prev && status !== undefined && prev.status !== status) {
          await logTeamChange(req.params.market, sess.user ?? 'unknown', 'Ubah status chatbot', prev.name, `${prev.status} → ${status}`);
        }
      }
      return { ok: true, brand, ...(telegram ? { telegram } : {}) };
    });

  // ── Team > LINE: one LINE Official Account per company (owner 2026-11-11) ──
  app.get<{ Params: { market: string } }>('/admin/api/markets/:market/team/line', async (req, reply) => {
    if (!requireAuth(req, reply)) return;
    const { listCompanyLines } = await import('./line-channel.js');
    const line = await listCompanyLines(req.params.market);
    if (!line) return reply.code(404).send({ ok: false, reason: 'unknown market' });
    return { ok: true, line };
  });
  app.put<{ Params: { market: string; companyId: string }; Body: { secret?: string | null; token?: string | null; enabled?: boolean; forwardUrl?: string | null; endpointUrl?: string; oaEnabled?: boolean; oaBotId?: string | null; oaCookie?: string | null } }>(
    '/admin/api/markets/:market/team/line/:companyId', async (req, reply) => {
      if (!requireRole(req, reply, canEditConfig)) return;
      const id = Number(req.params.companyId);
      if (!Number.isInteger(id) || id <= 0) return reply.code(404).send({ ok: false, reason: 'not found' });
      const { saveCompanyLine, listCompanyLines } = await import('./line-channel.js');
      const body = req.body ?? {};
      const r = await saveCompanyLine(req.params.market, id, body);
      if (!r.ok) return reply.code(400).send(r);
      // Never log the secret / token themselves — only that they were changed.
      logger.info({ market: req.params.market, companyId: id, enabled: body.enabled, forwardUrl: body.forwardUrl, secretChanged: body.secret !== undefined, tokenChanged: body.token !== undefined, oaEnabled: body.oaEnabled, oaBotId: body.oaBotId, oaCookieChanged: body.oaCookie !== undefined, by: (req as any).session?.user }, 'line channel saved');
      return { ok: true, line: await listCompanyLines(req.params.market) };
    });

  // Team → WhatsApp (owner 2026-12-02): each company's own number via WAHA —
  // src/admin/whatsapp-channel.ts. The QR is proxied so the WAHA key never
  // reaches the browser.
  app.get<{ Params: { market: string } }>('/admin/api/markets/:market/team/whatsapp', async (req, reply) => {
    if (!requireAuth(req, reply)) return;
    const { listCompanyWhatsApp } = await import('./whatsapp-channel.js');
    const wa = await listCompanyWhatsApp(req.params.market);
    if (!wa) return reply.code(404).send({ ok: false, reason: 'unknown market' });
    return { ok: true, wa };
  });
  // Campaign menu (owner 2026-12-03) — src/admin/campaigns-api.ts.
  registerCampaignRoutes(app, requireAuth, requireRole);
  // Campaign → Gamification (owner 2026-12-13) — src/admin/gamification-api.ts.
  registerGamificationRoutes(app, requireAuth, requireRole);
  registerSupportTicketRoutes(app, requireAuth);
  registerBusinessHoursRoutes(app, requireAuth, requireRole);

  // One company → several numbers (owner 2026-12-02 "1 company bisa add multiple wa no").
  app.post<{ Params: { market: string; companyId: string }; Body: { label?: string } }>('/admin/api/markets/:market/team/whatsapp/companies/:companyId/numbers', async (req, reply) => {
    if (!requireRole(req, reply, canEditConfig)) return;
    const { addCompanyWhatsAppNumber } = await import('./whatsapp-channel.js');
    const r = await addCompanyWhatsAppNumber(req.params.market, Number(req.params.companyId), typeof req.body?.label === 'string' ? req.body.label : null);
    logger.info({ market: req.params.market, companyId: req.params.companyId, ok: r.ok, by: (req as any).session?.user }, 'whatsapp number add');
    return r.ok ? r : reply.code(400).send(r);
  });
  app.post<{ Params: { market: string; numberId: string } }>('/admin/api/markets/:market/team/whatsapp/numbers/:numberId/connect', async (req, reply) => {
    if (!requireRole(req, reply, canEditConfig)) return;
    const { connectWhatsAppNumber } = await import('./whatsapp-channel.js');
    const r = await connectWhatsAppNumber(req.params.market, Number(req.params.numberId));
    logger.info({ market: req.params.market, numberId: req.params.numberId, ok: r.ok, by: (req as any).session?.user }, 'whatsapp connect');
    return r.ok ? r : reply.code(400).send(r);
  });
  app.get<{ Params: { market: string; numberId: string } }>('/admin/api/markets/:market/team/whatsapp/numbers/:numberId/qr', async (req, reply) => {
    if (!requireRole(req, reply, canEditConfig)) return;
    const { whatsAppNumberQr } = await import('./whatsapp-channel.js');
    const png = await whatsAppNumberQr(req.params.market, Number(req.params.numberId));
    if (!png) return reply.code(404).send({ ok: false, reason: 'no QR right now' });
    return reply.header('Cache-Control', 'no-store').type('image/png').send(png);
  });
  app.get<{ Params: { market: string; numberId: string } }>('/admin/api/markets/:market/team/whatsapp/numbers/:numberId', async (req, reply) => {
    if (!requireAuth(req, reply)) return;
    const { whatsAppNumber } = await import('./whatsapp-channel.js');
    const number = await whatsAppNumber(req.params.market, Number(req.params.numberId));
    return number ? { ok: true, number } : reply.code(404).send({ ok: false });
  });
  app.put<{ Params: { market: string; numberId: string }; Body: { enabled?: boolean; label?: string | null } }>('/admin/api/markets/:market/team/whatsapp/numbers/:numberId', async (req, reply) => {
    if (!requireRole(req, reply, canEditConfig)) return;
    const { updateWhatsAppNumber } = await import('./whatsapp-channel.js');
    const b = req.body ?? {};
    const ok = await updateWhatsAppNumber(req.params.market, Number(req.params.numberId), {
      ...(typeof b.enabled === 'boolean' ? { enabled: b.enabled } : {}),
      ...(b.label === null || typeof b.label === 'string' ? { label: b.label } : {}),
    });
    return ok ? { ok: true } : reply.code(404).send({ ok: false, reason: 'number not found' });
  });
  app.delete<{ Params: { market: string; numberId: string } }>('/admin/api/markets/:market/team/whatsapp/numbers/:numberId', async (req, reply) => {
    if (!requireRole(req, reply, canEditConfig)) return;
    const { removeWhatsAppNumber } = await import('./whatsapp-channel.js');
    const r = await removeWhatsAppNumber(req.params.market, Number(req.params.numberId));
    logger.info({ market: req.params.market, numberId: req.params.numberId, by: (req as any).session?.user }, 'whatsapp number removed');
    return r.ok ? r : reply.code(400).send(r);
  });

  // LINE Chat menu (owner 2026-11-13): every LINE user of the market. Agents
  // below Senior see the LINE users whose latest chat is theirs (same scope as
  // the Archive); everyone else the whole market.
  app.get<{ Params: { market: string } }>('/admin/api/markets/:market/line-chats/enabled', async (req, reply) => {
    if (!requireAuth(req, reply)) return;
    const { marketHasLine } = await import('./line-chats.js');
    return { ok: true, enabled: await marketHasLine(req.params.market) };
  });
  app.get<{ Params: { market: string }; Querystring: { q?: string; company?: string; status?: string } }>('/admin/api/markets/:market/line-chats', async (req, reply) => {
    const s = requireAuth(req, reply); if (!s) return;
    const agent = s.role === 'agent' && s.userId ? await agentForUser(s.userId, req.params.market) : null;
    if (s.role === 'agent' && !agent) return reply.code(403).send({ ok: false, reason: 'agent profile is not linked' });
    const { listLineChats } = await import('./line-chats.js');
    const r = await listLineChats(req.params.market, { q: req.query.q, company: req.query.company, status: req.query.status, agentId: agent && !seesWholeArchive(agent) ? agent.id : null });
    if (!r) return reply.code(404).send({ ok: false, reason: 'unknown market' });
    return { ok: true, ...r };
  });

  // A LINE chat ↔ its chat.line.biz chat (free replies, owner 2026-11-13).
  // Owner / manager / an agent of this market — the agent replying links it.
  app.get<{ Params: { market: string; id: string } }>('/admin/api/markets/:market/conversation/:id/line-oa', async (req, reply) => {
    if (!requireAuth(req, reply)) return;
    const { getOaChatLink } = await import('./line-channel.js');
    return { ok: true, link: await getOaChatLink(req.params.market, Number(req.params.id)) };
  });
  app.put<{ Params: { market: string; id: string }; Body: { link?: string | null } }>('/admin/api/markets/:market/conversation/:id/line-oa', async (req, reply) => {
    const s = requireRole(req, reply, (r) => r === 'owner' || r === 'manager' || r === 'agent');
    if (!s) return;
    if (s.role === 'agent' && !(s.userId && await agentForUser(s.userId, req.params.market))) return reply.code(403).send({ ok: false, reason: 'forbidden' });
    const { setOaChatLink } = await import('./line-channel.js');
    const r = await setOaChatLink(req.params.market, Number(req.params.id), req.body?.link ?? null, s.user ?? 'unknown');
    if (!r.ok) return reply.code(400).send(r);
    logger.info({ market: req.params.market, conv: Number(req.params.id), linked: !!r.link.oaChatId, by: s.user }, 'line chat.line.biz link saved');
    return r;
  });

  // ── Team > Groups: brand-based groupings of agents (local bookkeeping) ──
  app.get<{ Params: { market: string } }>('/admin/api/markets/:market/team/groups', async (req, reply) => {
    if (!requireAuth(req, reply)) return;
    return { ok: true, groups: await listGroups(req.params.market) };
  });
  app.post<{ Params: { market: string }; Body: { name?: string; brandIds?: number[] } }>(
    '/admin/api/markets/:market/team/groups', async (req, reply) => {
      if (!requireRole(req, reply, canEditConfig)) return;
      const name = req.body?.name;
      if (!name || !name.trim()) return reply.code(400).send({ ok: false, reason: 'name is required' });
      try {
        const g = await createGroup(req.params.market, name, req.body?.brandIds ?? []);
        return { ok: true, group: g };
      } catch (err) {
        return reply.code(400).send({ ok: false, reason: String(err instanceof Error ? err.message : err) });
      }
    });
  app.put<{ Params: { market: string; id: string }; Body: { name?: string; brandIds?: number[] } }>(
    '/admin/api/markets/:market/team/groups/:id', async (req, reply) => {
      if (!requireRole(req, reply, canEditConfig)) return;
      try {
        const g = await updateGroup(req.params.market, Number(req.params.id), req.body ?? {});
        if (!g) return reply.code(404).send({ ok: false, reason: 'not found' });
        return { ok: true, group: g };
      } catch (err) {
        return reply.code(400).send({ ok: false, reason: String(err instanceof Error ? err.message : err) });
      }
    });
  app.delete<{ Params: { market: string; id: string } }>(
    '/admin/api/markets/:market/team/groups/:id', async (req, reply) => {
      if (!requireRole(req, reply, canEditConfig)) return;
      const removed = await deleteGroup(req.params.market, Number(req.params.id));
      if (!removed) return reply.code(404).send({ ok: false, reason: 'not found' });
      return { ok: true };
    });

  // ── Team > Agents: on-duty status, group assignment, chat concurrency (local bookkeeping) ──
  // "Agents online" pill (Traffic + top bar). Any signed-in user; an agent
  // only sees agents of their own groups.
  app.get<{ Params: { market: string } }>('/admin/api/markets/:market/team/online', async (req, reply) => {
    const s = requireAuth(req, reply); if (!s) return;
    const { onlineAgentsSummary } = await import('./team.js');
    let groupIds: number[] | undefined;
    if (s.role === 'agent') {
      const me = s.userId ? await agentForUser(s.userId, req.params.market) : null;
      groupIds = me?.groupIds?.length ? me.groupIds : me?.groupId != null ? [me.groupId] : [];
    }
    return { ok: true, ...(await onlineAgentsSummary(req.params.market, groupIds)) };
  });
  app.get<{ Params: { market: string } }>('/admin/api/markets/:market/team/agents', async (req, reply) => {
    if (!requireAuth(req, reply)) return;
    return { ok: true, agents: await listAgents(req.params.market) };
  });
  app.post<{ Params: { market: string }; Body: TeamAgentInput & { username?: string; password?: string } }>(
    '/admin/api/markets/:market/team/agents', async (req, reply) => {
      const s = requireRole(req, reply, canEditConfig);
      if (!s) return;
      const b = req.body ?? ({} as TeamAgentInput);
      try {
        let adminUserId = b.adminUserId;
        if (b.username || b.password) {
          if (!b.username?.trim() || !b.password || b.password.length < 6) throw new Error('username and a password of at least 6 characters are required');
          adminUserId = (await createUser(b.username.trim(), b.password, 'agent')).id;
        }
        const a = await createAgent(req.params.market, { ...b, adminUserId });
        await logTeamChange(req.params.market, s.user ?? 'unknown', 'Tambah anggota', a.name, `level ${a.level}${b.username ? `, login ${b.username.trim()}` : ''}`);
        return { ok: true, agent: a };
      } catch (err) {
        return reply.code(400).send({ ok: false, reason: String(err instanceof Error ? err.message : err) });
      }
    });
  app.put<{ Params: { market: string; id: string }; Body: Partial<TeamAgentInput> }>(
    '/admin/api/markets/:market/team/agents/:id', async (req, reply) => {
      const s = requireRole(req, reply, canEditConfig);
      if (!s) return;
      const b = req.body ?? {};
      if (b.status !== undefined && !['accepting', 'not_accepting', 'off_duty'].includes(b.status as AgentStatus)) {
        return reply.code(400).send({ ok: false, reason: "status must be 'accepting', 'not_accepting', or 'off_duty'" });
      }
      if (b.maxConcurrentChats != null && Number(b.maxConcurrentChats) < MIN_CONCURRENT_CHATS) {
        return reply.code(400).send({ ok: false, reason: `Max concurrent chats can't be below ${MIN_CONCURRENT_CHATS}.` });
      }
      if (b.level !== undefined && !(AGENT_LEVELS as readonly string[]).includes(b.level as string)) {
        return reply.code(400).send({ ok: false, reason: `Level must be one of: ${AGENT_LEVELS.join(', ')}.` });
      }
      // Operator photo set from Team (ADM-012): same rule as the agent's own profile.
      if (b.avatarUrl) {
        if (b.avatarUrl.length > 1_400_000) return reply.code(400).send({ ok: false, reason: 'Foto terlalu besar (maks ~1 MB).' });
        if (!/^https:\/\//i.test(b.avatarUrl) && !/^data:image\/(png|jpe?g|webp);base64,/i.test(b.avatarUrl)) return reply.code(400).send({ ok: false, reason: 'Foto harus gambar PNG/JPG/WEBP atau URL HTTPS.' });
      }
      // Linking an agent profile to a login (Team page "Login user"): it must be
      // an existing AGENT login not already linked to another agent profile.
      if (b.adminUserId !== undefined && b.adminUserId !== null) {
        const conn = await db();
        const u = (await conn.query<{ role: string; username: string }>('SELECT role, username FROM admin_users WHERE id=$1', [Number(b.adminUserId)])).rows[0];
        if (!u) return reply.code(400).send({ ok: false, reason: 'That login does not exist.' });
        if (u.role !== 'agent') return reply.code(400).send({ ok: false, reason: `"${u.username}" is a ${u.role} login, not an agent login.` });
        const other = (await conn.query<{ name: string }>('SELECT name FROM team_agents WHERE admin_user_id=$1 AND id<>$2', [Number(b.adminUserId), Number(req.params.id)])).rows[0];
        if (other) return reply.code(409).send({ ok: false, reason: `"${u.username}" is already linked to agent ${other.name}. Unlink it there first.` });
      }
      const prev = (await listAgents(req.params.market)).find((x) => x.id === Number(req.params.id));
      const a = await updateAgent(req.params.market, Number(req.params.id), b);
      if (!a) return reply.code(404).send({ ok: false, reason: 'not found' });
      if (prev) await logAgentDiff(req.params.market, s.user ?? 'unknown', prev, a);
      if (a.status === 'accepting') {
        const { runQueueDrainForAgent } = await import('../pipeline/index.js');
        await runQueueDrainForAgent(a.id);
      }
      return { ok: true, agent: a };
    });
  // Bulk "Max concurrent chats" for the selected agents (owner request
  // 2026-10-15: leaders set the whole team at once instead of row by row).
  // Owner/manager only, same rule as the single-agent edit: a whole number,
  // at least MIN_CONCURRENT_CHATS. Only this market's agents are touched.
  app.post<{ Params: { market: string }; Body: { ids?: unknown; maxConcurrentChats?: unknown } }>(
    '/admin/api/markets/:market/team/agents/bulk-max-concurrent', async (req, reply) => {
      const s = requireRole(req, reply, canEditConfig);
      if (!s) return;
      const ids = Array.isArray(req.body?.ids) ? [...new Set(req.body.ids.map(Number).filter((n) => Number.isInteger(n) && n > 0))] : [];
      const max = Number(req.body?.maxConcurrentChats);
      if (!ids.length) return reply.code(400).send({ ok: false, reason: 'Select at least one agent.' });
      if (!Number.isInteger(max) || max < MIN_CONCURRENT_CHATS) {
        return reply.code(400).send({ ok: false, reason: `Max concurrent chats must be a whole number of at least ${MIN_CONCURRENT_CHATS}.` });
      }
      const prevAgents = (await listAgents(req.params.market)).filter((x) => ids.includes(x.id));
      const updated = await setAgentsMaxConcurrentChats(req.params.market, ids, max);
      for (const p of prevAgents) if (p.maxConcurrentChats !== max) await logTeamChange(req.params.market, s.user ?? 'unknown', 'Ubah max concurrent', p.name, `${p.maxConcurrentChats ?? '-'} → ${max}`);
      // A higher cap frees room for queued chats, same as the single edit does on 'accepting'.
      const { rows } = await (await db()).query<{ id: number }>("SELECT id FROM team_agents WHERE id = ANY($1::int[]) AND status = 'accepting'", [ids]);
      if (rows.length) {
        const { runQueueDrainForAgent } = await import('../pipeline/index.js');
        for (const r of rows) await runQueueDrainForAgent(r.id);
      }
      return { ok: true, updated };
    });
  // Agent logins for the Team page's "Login user" link (managers can edit the
  // team but not the owner-only Users list, so this exposes only what the
  // link needs: id, username, and which agent profile already uses it).
  app.get<{ Params: { market: string } }>('/admin/api/markets/:market/team/agent-logins', async (req, reply) => {
    if (!requireRole(req, reply, canEditConfig)) return;
    const { rows } = await (await db()).query<{ id: number; username: string; active: boolean; linked_agent_id: number | null; linked_agent_name: string | null }>(
      `SELECT u.id, u.username, u.active, a.id AS linked_agent_id, a.name AS linked_agent_name
         FROM admin_users u LEFT JOIN team_agents a ON a.admin_user_id = u.id
        WHERE u.role = 'agent' ORDER BY lower(u.username)`,
    );
    return { ok: true, logins: rows.map((r) => ({ id: r.id, username: r.username, active: r.active, linkedAgentId: r.linked_agent_id, linkedAgentName: r.linked_agent_name })) };
  });
  // Team › Agents login actions (JavaFX QA ADM-013): reset password, disable,
  // enable — for the AGENT login linked to a member of this market's team
  // (owner/manager logins stay on the owner-only Users page). A reset returns
  // a one-time temporary password: shown once to the person who reset it,
  // never logged or stored in clear. Disabling ends the agent's sessions at
  // their next request (the RBAC preHandler checks admin_users.active).
  app.post<{ Params: { market: string; id: string }; Body: { action?: string } }>('/admin/api/markets/:market/team/agents/:id/login', async (req, reply) => {
    const s = requireRole(req, reply, canEditConfig);
    if (!s) return;
    const action = req.body?.action;
    if (action !== 'reset-password' && action !== 'disable' && action !== 'enable') return reply.code(400).send({ ok: false, reason: 'action must be reset-password, disable or enable' });
    const a = (await listAgents(req.params.market)).find((x) => x.id === Number(req.params.id));
    if (!a) return reply.code(404).send({ ok: false, reason: 'not found' });
    if (!a.adminUserId) return reply.code(400).send({ ok: false, reason: `${a.name} belum terhubung ke login — pilih Login user dulu.` });
    const u = (await (await db()).query<{ username: string; role: string; active: boolean }>('SELECT username, role, active FROM admin_users WHERE id = $1', [a.adminUserId])).rows[0];
    if (!u) return reply.code(404).send({ ok: false, reason: 'login not found' });
    if (u.role !== 'agent') return reply.code(403).send({ ok: false, reason: `"${u.username}" adalah login ${u.role} — atur di menu Users.` });
    if (a.adminUserId === s.userId && action === 'disable') return reply.code(400).send({ ok: false, reason: 'Tidak bisa menonaktifkan login sendiri.' });
    const actor = s.user ?? 'unknown';
    if (action === 'reset-password') {
      const { randomBytes } = await import('node:crypto');
      const temp = `Tmp-${randomBytes(6).toString('base64url')}`;
      await updateUser(a.adminUserId, { password: temp });
      await logTeamChange(req.params.market, actor, 'Reset password', a.name, `login ${u.username}`);
      return { ok: true, username: u.username, tempPassword: temp };
    }
    const active = action === 'enable';
    await updateUser(a.adminUserId, { active });
    await logTeamChange(req.params.market, actor, active ? 'Aktifkan login' : 'Nonaktifkan login', a.name, `login ${u.username}`);
    return { ok: true, username: u.username, active };
  });
  app.delete<{ Params: { market: string; id: string } }>(
    '/admin/api/markets/:market/team/agents/:id', async (req, reply) => {
      const s = requireRole(req, reply, canEditConfig);
      if (!s) return;
      const prev = (await listAgents(req.params.market)).find((x) => x.id === Number(req.params.id));
      const removed = await deleteAgent(req.params.market, Number(req.params.id));
      if (!removed) return reply.code(404).send({ ok: false, reason: 'not found' });
      // JavaFX QA ADM-015: a removed member must not keep signing in. Their
      // linked AGENT login is deactivated (not deleted — history stays, and an
      // owner can re-enable it on Users). Only when no other market's profile
      // still uses that login, and never an owner/manager login.
      let loginNote = '';
      if (prev?.adminUserId) {
        const conn = await db();
        const still = (await conn.query('SELECT 1 FROM team_agents WHERE admin_user_id = $1 LIMIT 1', [prev.adminUserId])).rowCount;
        if (!still) {
          const r = await conn.query<{ username: string }>("UPDATE admin_users SET active = false WHERE id = $1 AND role = 'agent' AND active RETURNING username", [prev.adminUserId]);
          if (r.rows[0]) { (await import('./rbac.js')).clearAccessCache(prev.adminUserId); loginNote = `login ${r.rows[0].username} dinonaktifkan`; }
        }
      }
      if (prev) await logTeamChange(req.params.market, s.user ?? 'unknown', 'Hapus anggota', prev.name, loginNote || null);
      return { ok: true };
    });
}
