// Campaign → Gamification API (owner 2026-12-13, scripts/AICS_Gamification.md).
// /admin/api/markets/:market/gamification… — the per-market access hook in
// api.ts scopes every route. Owner / manager edit, publish and upload;
// every signed-in role can view, see today's stamp code and the report.
import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import { db } from '../db/pool.js';
import { logger } from '../lib/logger.js';
import { canEditConfig, type Role } from './users.js';

type Guard = (req: FastifyRequest, reply: FastifyReply) => { user?: string } | null;
type RoleGuard = (req: FastifyRequest, reply: FastifyReply, check: (r: Role) => boolean) => { user?: string } | null;
type P = { market: string };
type PI = { market: string; id: string };

async function mid(market: string): Promise<number | null> {
  return (await (await db()).query<{ id: number }>('SELECT id FROM markets WHERE upper(code) = upper($1)', [market])).rows[0]?.id ?? null;
}

export function registerGamificationRoutes(app: FastifyInstance, requireAuth: Guard, requireRole: RoleGuard): void {
  const base = '/admin/api/markets/:market/gamification';
  const P = () => import('../campaigns/passport.js');
  const R = () => import('../campaigns/passport-rules.js');
  const A = () => import('../campaigns/asset-library.js');

  const load = async (market: string, id: number) => {
    const m = await mid(market);
    if (m == null) return null;
    const { CAMPAIGN_COLS, toCampaign } = await import('../campaigns/engine.js');
    const r = (await (await db()).query<any>(`SELECT ${CAMPAIGN_COLS}, live_version FROM campaigns WHERE id = $1 AND market_id = $2 AND type = 'passport'`, [id, m])).rows[0];
    return r ? { marketId: m, campaign: { ...toCampaign(r), liveVersion: r.live_version as number | null } } : null;
  };
  /** Draft config may only point at this market's own assets. */
  const checkAssets = async (marketId: number, cfg: unknown): Promise<string | null> => {
    const { validatePassportConfig, assetIdsOf } = await R();
    const v = validatePassportConfig(cfg);
    if (!v.ok) return v.reason;
    const ids = assetIdsOf(v.config);
    const owned = await (await A()).assetsOwnedBy(marketId, ids, true);
    const bad = ids.filter((i) => !owned.has(i));
    return bad.length ? `Aset #${bad.join(', #')} bukan milik market ini.` : null;
  };

  // ── campaigns ──────────────────────────────────────────────────────────────
  app.get<{ Params: P }>(base, async (req, reply) => {
    if (!requireAuth(req, reply)) return;
    const m = await mid(req.params.market);
    if (m == null) return reply.code(404).send({ ok: false, reason: 'unknown market' });
    const rows = (await (await db()).query<any>(
      `SELECT c.id, c.name, c.status, c.live_version, c.company_id, co.name company, c.starts_at, c.ends_at, c.updated_at,
              (SELECT count(*)::int FROM campaign_passports p WHERE p.campaign_id = c.id) joined,
              (SELECT count(*)::int FROM campaign_passports p WHERE p.campaign_id = c.id AND p.completed_at IS NOT NULL) completed
         FROM campaigns c LEFT JOIN companies co ON co.id = c.company_id
        WHERE c.market_id = $1 AND c.type = 'passport' ORDER BY c.id DESC`, [m])).rows;
    return { ok: true, campaigns: rows.map((r) => ({ id: r.id, name: r.name, status: r.status, liveVersion: r.live_version, companyId: r.company_id, company: r.company, startsAt: r.starts_at, endsAt: r.ends_at, updatedAt: r.updated_at, joined: r.joined, completed: r.completed })) };
  });

  app.post<{ Params: P; Body: { name?: string; companyId?: number | null; copyFrom?: number | null } }>(base, async (req, reply) => {
    const s = requireRole(req, reply, canEditConfig); if (!s) return;
    const m = await mid(req.params.market);
    if (m == null) return reply.code(404).send({ ok: false, reason: 'unknown market' });
    const { defaultPassportConfig } = await R();
    let config: unknown = defaultPassportConfig();
    let extra: Record<string, unknown> = {};
    if (req.body?.copyFrom) {
      const src = await load(req.params.market, Number(req.body.copyFrom));
      if (!src) return reply.code(404).send({ ok: false, reason: 'Campaign sumber tidak ditemukan.' });
      config = src.campaign.config;
      extra = { terms: src.campaign.terms, description: src.campaign.description, rewardMode: src.campaign.rewardMode, voucherAuto: src.campaign.voucherAuto, voucherPrefix: src.campaign.voucherPrefix };
    } else {
      // Brand default (theme + logo) for NEW drafts (spec §2 "Simpan sebagai default brand").
      const { getConfig } = await import('../config/store.js');
      const bd = await getConfig<{ theme?: Record<string, string>; themeKey?: string; logo?: Record<string, unknown> }>(req.params.market, 'gamification_brand_default');
      if (bd) config = { ...(config as object), ...(bd.themeKey ? { themeKey: bd.themeKey } : {}), ...(bd.theme ? { theme: bd.theme } : {}), ...(bd.logo ? { logo: { ...(config as any).logo, ...bd.logo } } : {}) };
    }
    const { saveCampaign } = await import('../campaigns/store.js');
    const r = await saveCampaign(req.params.market, null, {
      type: 'passport', name: String(req.body?.name ?? '').trim() || 'Paspor Rasa', companyId: req.body?.companyId ?? null, status: 'draft',
      rewardMode: 'voucher', voucherAuto: true, voucherPrefix: 'PASPOR', offerInChat: true, perCustomerLimit: 1, limitPeriod: 'once', ...extra, config,
    }, s.user ?? null);
    if (!r.ok) return reply.code(400).send(r);
    logger.info({ market: req.params.market, campaignId: r.campaign.id, by: s.user }, 'gamification campaign created');
    return { ok: true, id: r.campaign.id };
  });

  app.get<{ Params: PI }>(`${base}/:id`, async (req, reply) => {
    if (!requireAuth(req, reply)) return;
    const l = await load(req.params.market, Number(req.params.id));
    if (!l) return reply.code(404).send({ ok: false, reason: 'not found' });
    const p = await P();
    const { localDate } = await import('../campaigns/rules.js');
    const today = localDate(new Date(), l.campaign.timezone);
    return { ok: true, campaign: l.campaign, versions: await p.listVersions(l.campaign.id), stampCode: { date: today, code: await p.stampCodeFor(l.campaign.id, today) } };
  });

  app.put<{ Params: PI; Body: Record<string, any> }>(`${base}/:id`, async (req, reply) => {
    const s = requireRole(req, reply, canEditConfig); if (!s) return;
    const l = await load(req.params.market, Number(req.params.id));
    if (!l) return reply.code(404).send({ ok: false, reason: 'not found' });
    const bad = await checkAssets(l.marketId, (req.body as any)?.config);
    if (bad) return reply.code(400).send({ ok: false, reason: bad });
    const c = l.campaign;
    const b: Record<string, any> = req.body ?? {};
    const { saveCampaign } = await import('../campaigns/store.js');
    const r = await saveCampaign(req.params.market, c.id, {
      type: 'passport', name: b.name ?? c.name, companyId: b.companyId !== undefined ? b.companyId : c.companyId, keyword: c.keyword,
      description: b.description ?? c.description, terms: b.terms ?? c.terms, startsAt: b.startsAt !== undefined ? b.startsAt : c.startsAt, endsAt: b.endsAt !== undefined ? b.endsAt : c.endsAt,
      status: c.status, rewardMode: b.rewardMode ?? c.rewardMode, rewardLabel: c.rewardLabel, perCustomerLimit: 1, limitPeriod: 'once', totalQuota: null,
      requireUsername: b.requireUsername ?? c.requireUsername, points: b.points ?? c.points, offerInChat: b.offerInChat ?? c.offerInChat, timezone: c.timezone,
      voucherAuto: b.voucherAuto ?? c.voucherAuto, voucherPrefix: b.voucherPrefix ?? c.voucherPrefix, voucherValidDays: c.voucherValidDays, config: b.config ?? c.config,
    }, s.user ?? null);
    return r.ok ? { ok: true, campaign: r.campaign } : reply.code(400).send(r);
  });

  app.post<{ Params: PI; Body: { config?: unknown; state?: string; screen?: string | null; selected?: string | null } }>(`${base}/:id/preview`, async (req, reply) => {
    if (!requireAuth(req, reply)) return;
    const l = await load(req.params.market, Number(req.params.id));
    if (!l) return reply.code(404).send({ ok: false, reason: 'not found' });
    const bad = await checkAssets(l.marketId, req.body?.config ?? l.campaign.config);
    if (bad) return reply.code(400).send({ ok: false, reason: bad });
    const { validatePassportConfig } = await R();
    const v = validatePassportConfig(req.body?.config ?? l.campaign.config);
    if (!v.ok) return reply.code(400).send(v);
    const { renderPassportPage, previewView, PREVIEW_STATES } = await import('../campaigns/passport-page.js');
    const state = (req.body?.state && req.body.state in PREVIEW_STATES ? req.body.state : 'new') as keyof typeof PREVIEW_STATES;
    const brand = l.campaign.companyId ? (await (await db()).query<{ name: string }>('SELECT name FROM companies WHERE id = $1', [l.campaign.companyId])).rows[0]?.name ?? 'Brand' : 'Brand';
    const html = renderPassportPage(previewView(v.config, state, (req.body?.screen as any) ?? null, req.body?.selected ?? null, brand),
      (id) => `/admin/api/markets/${encodeURIComponent(req.params.market)}/gamification-assets/${id}/file`);
    return { ok: true, html };
  });

  app.post<{ Params: PI; Body: { note?: string } }>(`${base}/:id/publish`, async (req, reply) => {
    const s = requireRole(req, reply, canEditConfig); if (!s) return;
    const l = await load(req.params.market, Number(req.params.id));
    if (!l) return reply.code(404).send({ ok: false, reason: 'not found' });
    const r = await (await P()).publish(l.marketId, l.campaign.id, s.user ?? null, String(req.body?.note ?? ''));
    logger.info({ market: req.params.market, campaignId: l.campaign.id, by: s.user, ok: r.ok }, 'gamification publish');
    return r.ok ? r : reply.code(400).send(r);
  });

  app.post<{ Params: PI; Body: { version?: number } }>(`${base}/:id/restore`, async (req, reply) => {
    const s = requireRole(req, reply, canEditConfig); if (!s) return;
    const l = await load(req.params.market, Number(req.params.id));
    if (!l) return reply.code(404).send({ ok: false, reason: 'not found' });
    const ok = await (await P()).restoreVersion(l.marketId, l.campaign.id, Number(req.body?.version));
    logger.info({ market: req.params.market, campaignId: l.campaign.id, version: req.body?.version, by: s.user }, 'gamification restore');
    return ok ? { ok: true } : reply.code(400).send({ ok: false, reason: 'Versi tidak ditemukan.' });
  });

  app.post<{ Params: PI; Body: { status?: string } }>(`${base}/:id/status`, async (req, reply) => {
    const s = requireRole(req, reply, canEditConfig); if (!s) return;
    const l = await load(req.params.market, Number(req.params.id));
    if (!l) return reply.code(404).send({ ok: false, reason: 'not found' });
    const status = String(req.body?.status ?? '');
    if (status === 'active' && !l.campaign.liveVersion) return reply.code(400).send({ ok: false, reason: 'Terbitkan campaign dulu sebelum diaktifkan.' });
    const ok = await (await import('../campaigns/store.js')).setCampaignStatus(req.params.market, l.campaign.id, status);
    return ok ? { ok: true } : reply.code(400).send({ ok: false, reason: 'Gagal mengubah status.' });
  });

  app.get<{ Params: PI }>(`${base}/:id/report`, async (req, reply) => {
    if (!requireAuth(req, reply)) return;
    const l = await load(req.params.market, Number(req.params.id));
    if (!l) return reply.code(404).send({ ok: false, reason: 'not found' });
    return { ok: true, report: await (await P()).report(l.campaign.id) };
  });

  app.get<{ Params: PI; Querystring: { q?: string; format?: string } }>(`${base}/:id/participants`, async (req, reply) => {
    if (!requireAuth(req, reply)) return;
    const l = await load(req.params.market, Number(req.params.id));
    if (!l) return reply.code(404).send({ ok: false, reason: 'not found' });
    const rows = await (await P()).participants(l.campaign.id, String(req.query.q ?? '').slice(0, 60));
    if (req.query.format === 'csv') {
      const cols = ['id', 'customerKey', 'version', 'joinedAt', 'expiresAt', 'stamps', 'completedAt', 'voucherCode', 'voucherUsedAt'];
      const cell = (v: unknown) => { const t = v instanceof Date ? v.toISOString() : String(v ?? ''); return /[",\n]/.test(t) ? `"${t.replace(/"/g, '""')}"` : t; };
      return reply.header('content-type', 'text/csv; charset=utf-8').header('content-disposition', `attachment; filename="paspor-${l.campaign.id}.csv"`)
        .send([cols.join(','), ...rows.map((r) => cols.map((c) => cell(r[c])).join(','))].join('\n'));
    }
    return { ok: true, participants: rows };
  });

  /** Staff grants today's stamp to a participant (e.g. the customer lost the code). */
  app.post<{ Params: PI; Body: { passportId?: number } }>(`${base}/:id/grant-stamp`, async (req, reply) => {
    const s = requireRole(req, reply, canEditConfig); if (!s) return;
    const l = await load(req.params.market, Number(req.params.id));
    if (!l) return reply.code(404).send({ ok: false, reason: 'not found' });
    const pp = (await (await db()).query<{ chat_key: string; conversation_id: number | null }>('SELECT chat_key, conversation_id FROM campaign_passports WHERE id = $1 AND campaign_id = $2', [Number(req.body?.passportId), l.campaign.id])).rows[0];
    if (!pp?.chat_key) return reply.code(404).send({ ok: false, reason: 'Peserta tidak ditemukan.' });
    const p = await P();
    const r = await p.stamp(l.campaign, { scope: { marketId: l.marketId, companyId: l.campaign.companyId }, convId: pp.conversation_id ?? 0, chatKey: pp.chat_key, lang: 'id', username: null, name: null, now: new Date() }, { admin: s.user ?? 'staff' });
    logger.info({ market: req.params.market, campaignId: l.campaign.id, passport: req.body?.passportId, by: s.user, ok: r.ok }, 'passport stamp granted');
    if (r.ok && pp.conversation_id) {
      const cfg = await p.versionConfig(l.campaign.id, r.passport.version);
      const { pushBotReply } = await import('../pipeline/index.js');
      await pushBotReply(pp.conversation_id, p.stampReply(r, cfg, 'id', l.campaign.timezone, null)).catch(() => {});
    }
    return r.ok ? { ok: true, count: r.count, completed: r.completed } : reply.code(400).send({ ok: false, reason: p.stampReply(r, null, 'id', l.campaign.timezone, null) });
  });

  // ── brand default ──────────────────────────────────────────────────────────
  app.get<{ Params: P }>(`${base}-brand`, async (req, reply) => {
    if (!requireAuth(req, reply)) return;
    const { getConfig } = await import('../config/store.js');
    return { ok: true, brand: (await getConfig(req.params.market, 'gamification_brand_default')) ?? null };
  });
  app.put<{ Params: P; Body: { themeKey?: string; theme?: Record<string, string>; logo?: Record<string, unknown> | null } }>(`${base}-brand`, async (req, reply) => {
    const s = requireRole(req, reply, canEditConfig); if (!s) return;
    const m = await mid(req.params.market);
    if (m == null) return reply.code(404).send({ ok: false, reason: 'unknown market' });
    const { validatePassportConfig } = await R();
    const v = validatePassportConfig({ themeKey: req.body?.themeKey, theme: req.body?.theme, logo: req.body?.logo ?? {} });
    if (!v.ok) return reply.code(400).send(v);
    if (v.config.logo.assetId != null && !(await (await A()).assetsOwnedBy(m, [v.config.logo.assetId])).size) return reply.code(400).send({ ok: false, reason: 'Logo bukan milik market ini.' });
    const { setConfig } = await import('../config/store.js');
    await setConfig(req.params.market, 'gamification_brand_default', { themeKey: v.config.themeKey, theme: v.config.theme, logo: v.config.logo }, s.user ?? 'admin');
    return { ok: true };
  });

  // ── assets ─────────────────────────────────────────────────────────────────
  app.get<{ Params: P; Querystring: { kind?: string; q?: string; archived?: string } }>(`${base}-assets`, async (req, reply) => {
    if (!requireAuth(req, reply)) return;
    const m = await mid(req.params.market);
    if (m == null) return reply.code(404).send({ ok: false, reason: 'unknown market' });
    return { ok: true, assets: await (await A()).listAssets(m, { kind: req.query.kind, search: req.query.q?.slice(0, 60), archived: req.query.archived === '1' }) };
  });
  app.post<{ Params: P }>(`${base}-assets`, async (req, reply) => {
    const s = requireRole(req, reply, canEditConfig); if (!s) return;
    const m = await mid(req.params.market);
    if (m == null) return reply.code(404).send({ ok: false, reason: 'unknown market' });
    if (!req.isMultipart()) return reply.code(400).send({ ok: false, reason: 'multipart required' });
    const { ASSET_KINDS, saveAsset } = await A();
    const fields: Record<string, string> = {}; let buf: Buffer | null = null; let fname = '';
    for await (const part of req.parts()) {
      if (part.type === 'file') { buf = await part.toBuffer(); fname = part.filename ?? ''; } else fields[part.fieldname] = String(part.value ?? '');
    }
    const kind = (ASSET_KINDS as readonly string[]).includes(fields.kind ?? '') ? fields.kind as (typeof ASSET_KINDS)[number] : null;
    if (!kind) return reply.code(400).send({ ok: false, reason: 'Jenis aset tidak valid.' });
    if (!buf) return reply.code(400).send({ ok: false, reason: 'Pilih file gambar.' });
    const r = await saveAsset(m, kind, (fields.name || fname || kind).replace(/\.[a-z0-9]+$/i, ''), buf, s.user ?? null);
    logger.info({ market: req.params.market, kind, bytes: buf.length, ok: r.ok, by: s.user }, 'gamification asset upload');
    return r.ok ? r : reply.code(400).send(r);
  });
  app.put<{ Params: PI; Body: { name?: string; tags?: string[]; archived?: boolean } }>(`${base}-assets/:id`, async (req, reply) => {
    const s = requireRole(req, reply, canEditConfig); if (!s) return;
    const m = await mid(req.params.market);
    if (m == null) return reply.code(404).send({ ok: false, reason: 'unknown market' });
    const ok = await (await A()).updateAsset(m, Number(req.params.id), req.body ?? {});
    return ok ? { ok: true } : reply.code(404).send({ ok: false, reason: 'Aset tidak ditemukan.' });
  });
  app.get<{ Params: PI; Querystring: { mobile?: string } }>(`${base}-assets/:id/file`, async (req, reply) => {
    if (!requireAuth(req, reply)) return;
    const m = await mid(req.params.market);
    if (m == null) return reply.code(404).send();
    const a = await (await A()).assetBytes(Number(req.params.id), { marketId: m, mobile: req.query.mobile === '1' });
    if (!a) return reply.code(404).send();
    return reply.header('content-type', a.mime).header('cache-control', 'private, max-age=300')
      .header('content-security-policy', "default-src 'none'; style-src 'unsafe-inline'; img-src data:").header('x-content-type-options', 'nosniff').send(a.body);
  });
}
