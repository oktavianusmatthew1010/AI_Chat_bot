// Campaign menu API (owner 2026-12-03) — /admin/api/markets/:market/campaigns…
// (the per-market access hook in api.ts already scopes every route here).
// Owner / manager create and edit campaigns, upload vouchers and broadcast;
// every signed-in role sees the lists and reviews claims (an agent credits the
// reward in BO, then approves).
import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import { logger } from '../lib/logger.js';
import { canEditConfig, type Role } from './users.js';

type Guard = (req: FastifyRequest, reply: FastifyReply) => { user?: string } | null;
type RoleGuard = (req: FastifyRequest, reply: FastifyReply, check: (r: Role) => boolean) => { user?: string } | null;
type P = { market: string };
type PI = { market: string; id: string };

export function registerCampaignRoutes(app: FastifyInstance, requireAuth: Guard, requireRole: RoleGuard): void {
  const base = '/admin/api/markets/:market/campaigns';
  const store = () => import('../campaigns/store.js');
  const bc = () => import('../campaigns/broadcast.js');

  app.get<{ Params: P }>(base, async (req, reply) => {
    if (!requireAuth(req, reply)) return;
    const list = await (await store()).listCampaigns(req.params.market);
    return list ? { ok: true, campaigns: list } : reply.code(404).send({ ok: false, reason: 'unknown market' });
  });
  app.post<{ Params: P; Body: unknown }>(base, async (req, reply) => {
    const s = requireRole(req, reply, canEditConfig); if (!s) return;
    const r = await (await store()).saveCampaign(req.params.market, null, req.body, s.user ?? null);
    return r.ok ? r : reply.code(400).send(r);
  });
  app.put<{ Params: PI; Body: unknown }>(`${base}/:id`, async (req, reply) => {
    const s = requireRole(req, reply, canEditConfig); if (!s) return;
    const r = await (await store()).saveCampaign(req.params.market, Number(req.params.id), req.body, s.user ?? null);
    return r.ok ? r : reply.code(400).send(r);
  });
  app.post<{ Params: PI; Body: { status?: string } }>(`${base}/:id/status`, async (req, reply) => {
    const s = requireRole(req, reply, canEditConfig); if (!s) return;
    const ok = await (await store()).setCampaignStatus(req.params.market, Number(req.params.id), String(req.body?.status ?? ''));
    logger.info({ market: req.params.market, campaignId: req.params.id, status: req.body?.status, by: s.user }, 'campaign status');
    return ok ? { ok: true } : reply.code(400).send({ ok: false, reason: 'Gagal mengubah status.' });
  });
  app.delete<{ Params: PI }>(`${base}/:id`, async (req, reply) => {
    const s = requireRole(req, reply, canEditConfig); if (!s) return;
    const r = await (await store()).deleteCampaign(req.params.market, Number(req.params.id));
    return r.ok ? r : reply.code(404).send(r);
  });
  app.post<{ Params: PI; Body: { codes?: string; prizeKey?: string | null } }>(`${base}/:id/vouchers`, async (req, reply) => {
    const s = requireRole(req, reply, canEditConfig); if (!s) return;
    const r = await (await store()).addVouchers(req.params.market, Number(req.params.id), String(req.body?.codes ?? ''), req.body?.prizeKey ? String(req.body.prizeKey) : null);
    logger.info({ market: req.params.market, campaignId: req.params.id, ok: r.ok, added: r.ok ? r.added : 0, by: s.user }, 'campaign vouchers added');
    return r.ok ? r : reply.code(400).send(r);
  });
  app.get<{ Params: PI }>(`${base}/:id/share`, async (req, reply) => {
    if (!requireAuth(req, reply)) return;
    const r = await (await store()).shareLinks(req.params.market, Number(req.params.id));
    return r ? { ok: true, share: r } : reply.code(404).send({ ok: false });
  });

  // Claims
  app.get<{ Params: P; Querystring: { campaignId?: string; status?: string; q?: string; format?: string } }>(`${base}-claims`, async (req, reply) => {
    if (!requireAuth(req, reply)) return;
    const st = await store();
    const rows = await st.listClaims(req.params.market, { campaignId: Number(req.query.campaignId) || undefined, status: req.query.status, q: (req.query.q ?? '').slice(0, 80) });
    if (req.query.format === 'csv') return reply.header('Content-Type', 'text/csv; charset=utf-8').header('Content-Disposition', 'attachment; filename="campaign-claims.csv"').send(st.claimsCsv(rows));
    return { ok: true, claims: rows };
  });
  app.post<{ Params: PI; Body: { approve?: boolean; note?: string } }>(`${base}-claims/:id/review`, async (req, reply) => {
    const s = requireAuth(req, reply); if (!s) return;
    const r = await (await store()).reviewClaim(req.params.market, Number(req.params.id), !!req.body?.approve, typeof req.body?.note === 'string' ? req.body.note : null, s.user ?? 'unknown');
    logger.info({ market: req.params.market, claimId: req.params.id, approve: !!req.body?.approve, ok: r.ok, notified: r.notified, by: s.user }, 'campaign claim reviewed');
    return r.ok ? r : reply.code(400).send(r);
  });

  // Customer list: everyone who joined a campaign (same access as the claims list).
  app.get<{ Params: P; Querystring: { campaignId?: string; channel?: string; q?: string; result?: string; sort?: string; format?: string } }>(`${base}-customers`, async (req, reply) => {
    if (!requireAuth(req, reply)) return;
    const q = req.query;
    const rows = await (await store()).listCustomers(req.params.market, { campaignId: q.campaignId ? Number(q.campaignId) || undefined : undefined, channel: q.channel, q: (q.q ?? '').slice(0, 80), result: q.result, sort: q.sort as any });
    if (q.format === 'csv') { return reply.header('Content-Type', 'text/csv; charset=utf-8').header('Content-Disposition', 'attachment; filename="campaign-customers.csv"').send((await store()).customersCsv(rows)); }
    return { ok: true, customers: rows };
  });
  // Voucher codes: look up, list, mark used (any signed-in role — the agent / cashier honours the code).
  const vc = () => import('../campaigns/vouchers.js');
  app.get<{ Params: P; Querystring: { code?: string; campaignId?: string; state?: string; q?: string; format?: string } }>(`${base}-vouchers`, async (req, reply) => {
    if (!requireAuth(req, reply)) return;
    const q = req.query;
    if (q.code) return { ok: true, vouchers: await (await vc()).lookupVoucher(req.params.market, q.code.slice(0, 64)) };
    const rows = await (await vc()).listVouchers(req.params.market, { campaignId: Number(q.campaignId) || undefined, state: q.state, q: (q.q ?? '').slice(0, 64) });
    if (q.format === 'csv') return reply.header('Content-Type', 'text/csv; charset=utf-8').header('Content-Disposition', 'attachment; filename="vouchers.csv"').send((await vc()).vouchersCsv(rows));
    return { ok: true, vouchers: rows };
  });
  app.post<{ Params: P; Body: { code?: string; note?: string; force?: boolean } }>(`${base}-vouchers/redeem`, async (req, reply) => {
    const s = requireAuth(req, reply); if (!s) return;
    const b = req.body ?? {};
    const r = await (await vc()).redeemVoucher(req.params.market, String(b.code ?? ''), s.user ?? 'admin', b.note ?? null, b.force === true);
    logger.info({ market: req.params.market, code: String(b.code ?? '').slice(0, 64), ok: r.ok, force: b.force === true, by: s.user }, 'voucher redeem');
    return r.ok ? r : reply.code(400).send(r);
  });

  // Points exchange: catalog (edit roles) + requests (any role reviews, like claims).
  const rd = () => import('../campaigns/redeem.js');
  app.get<{ Params: P }>(`${base}-rewards`, async (req, reply) => {
    if (!requireAuth(req, reply)) return;
    return { ok: true, rewards: await (await rd()).listRewards(req.params.market) };
  });
  app.post<{ Params: P; Body: unknown }>(`${base}-rewards`, async (req, reply) => {
    const s = requireRole(req, reply, canEditConfig); if (!s) return;
    const r = await (await rd()).saveReward(req.params.market, null, req.body, s.user ?? null);
    return r.ok ? r : reply.code(400).send(r);
  });
  app.put<{ Params: PI; Body: unknown }>(`${base}-rewards/:id`, async (req, reply) => {
    const s = requireRole(req, reply, canEditConfig); if (!s) return;
    const r = await (await rd()).saveReward(req.params.market, Number(req.params.id), req.body, s.user ?? null);
    return r.ok ? r : reply.code(400).send(r);
  });
  app.delete<{ Params: PI }>(`${base}-rewards/:id`, async (req, reply) => {
    if (!requireRole(req, reply, canEditConfig)) return;
    return (await rd()).deleteReward(req.params.market, Number(req.params.id));
  });
  app.get<{ Params: P; Querystring: { status?: string } }>(`${base}-redemptions`, async (req, reply) => {
    if (!requireAuth(req, reply)) return;
    return { ok: true, redemptions: await (await rd()).listRedemptions(req.params.market, req.query.status) };
  });
  app.post<{ Params: PI; Body: { approve?: boolean; note?: string } }>(`${base}-redemptions/:id/review`, async (req, reply) => {
    const s = requireAuth(req, reply); if (!s) return;
    const r = await (await rd()).reviewRedemption(req.params.market, Number(req.params.id), req.body?.approve === true, req.body?.note ?? null, s.user ?? 'admin');
    return r.ok ? r : reply.code(400).send(r);
  });

  // Merge a customer into another account (bypass of the username guard — identity.ts).
  app.post<{ Params: P; Body: { from?: string; to?: string } }>(`${base}-customers/merge`, async (req, reply) => {
    const s = requireRole(req, reply, canEditConfig); if (!s) return;
    const st = await store();
    const r = await st.mergeCustomers(req.params.market, String(req.body?.from ?? ''), String(req.body?.to ?? ''), s.user ?? 'admin');
    logger.info({ market: req.params.market, from: req.body?.from, to: req.body?.to, ok: r.ok, by: s.user }, 'campaign customer merge');
    return r.ok ? r : reply.code(400).send(r);
  });

  // Players & leaderboard
  app.get<{ Params: P; Querystring: { q?: string } }>(`${base}-players`, async (req, reply) => {
    if (!requireAuth(req, reply)) return;
    return { ok: true, players: await (await store()).listPlayers(req.params.market, (req.query.q ?? '').slice(0, 80)) };
  });
  app.put<{ Params: P; Body: { customerKey?: string; rgOverride?: boolean; optOut?: boolean } }>(`${base}-players`, async (req, reply) => {
    const s = requireRole(req, reply, canEditConfig); if (!s) return;
    const b = req.body ?? {};
    const ok = await (await store()).setPlayerFlags(req.params.market, String(b.customerKey ?? ''), {
      ...(typeof b.rgOverride === 'boolean' ? { rgOverride: b.rgOverride } : {}), ...(typeof b.optOut === 'boolean' ? { optOut: b.optOut } : {}),
    });
    logger.info({ market: req.params.market, rgOverride: b.rgOverride, optOut: b.optOut, by: s.user }, 'campaign player flags');
    return ok ? { ok: true } : reply.code(404).send({ ok: false });
  });

  // Broadcast (WhatsApp number or Telegram bot)
  app.get<{ Params: P }>(`${base}-broadcast-senders`, async (req, reply) => {
    if (!requireRole(req, reply, canEditConfig)) return;
    return { ok: true, telegram: await (await bc()).telegramSenders(req.params.market) };
  });
  app.get<{ Params: P }>(`${base}-broadcasts`, async (req, reply) => {
    if (!requireAuth(req, reply)) return;
    return { ok: true, broadcasts: await (await bc()).listBroadcasts(req.params.market) };
  });
  app.post<{ Params: P; Body: { channel?: string; numberId?: number; brandId?: number; days?: number } }>(`${base}-broadcasts/preview`, async (req, reply) => {
    if (!requireRole(req, reply, canEditConfig)) return;
    const b = req.body ?? {};
    const r = await (await bc()).previewBroadcast(req.params.market, { channel: b.channel === 'telegram' ? 'telegram' : 'whatsapp', numberId: Number(b.numberId), brandId: Number(b.brandId) }, Number(b.days));
    return r.ok ? r : reply.code(400).send(r);
  });
  app.post<{ Params: P; Body: { campaignId?: number | null; channel?: string; numberId?: number; brandId?: number; days?: number; message?: string; confirmCount?: number } }>(`${base}-broadcasts`, async (req, reply) => {
    const s = requireRole(req, reply, canEditConfig); if (!s) return;
    const b = req.body ?? {};
    const r = await (await bc()).startBroadcast(req.params.market, {
      campaignId: b.campaignId ? Number(b.campaignId) : null, channel: b.channel === 'telegram' ? 'telegram' : 'whatsapp', numberId: Number(b.numberId), brandId: Number(b.brandId), days: Number(b.days), message: String(b.message ?? ''), confirmCount: Number(b.confirmCount),
    }, s.user ?? null);
    return r.ok ? r : reply.code(400).send(r);
  });
  app.post<{ Params: PI; Body: { status?: string } }>(`${base}-broadcasts/:id/status`, async (req, reply) => {
    const s = requireRole(req, reply, canEditConfig); if (!s) return;
    const st = req.body?.status;
    if (st !== 'stopped' && st !== 'running' && st !== 'paused') return reply.code(400).send({ ok: false });
    const ok = await (await bc()).setBroadcastStatus(req.params.market, Number(req.params.id), st);
    logger.info({ market: req.params.market, broadcastId: req.params.id, status: st, by: s.user }, 'campaign broadcast status');
    return ok ? { ok: true } : reply.code(404).send({ ok: false });
  });
}
