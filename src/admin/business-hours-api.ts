// Business hours API (owner 2026-12-07) — src/config/business-hours.ts.
//   GET/PUT /admin/api/markets/:market/business-hours                  market schedule (RBAC: settings)
//   GET/PUT /admin/api/markets/:market/companies/:name/business-hours  one brand's own schedule,
//           body {inherit:true} = follow the market's (RBAC: markets)
import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import { db } from '../db/pool.js';
import type { Session } from './auth.js';
import { canEditConfig, type Role } from './users.js';

type Guard = (req: FastifyRequest, reply: FastifyReply) => Session | null;
type RoleGuard = (req: FastifyRequest, reply: FastifyReply, check: (r: Role) => boolean) => Session | null;
const bh = () => import('../config/business-hours.js');

async function companyId(market: string, name: string): Promise<number | null> {
  return (await (await db()).query<{ id: number }>(
    `SELECT id FROM companies WHERE market_id IN (SELECT id FROM markets WHERE code = $1 OR ai_market = $1) AND lower(name) = lower($2) LIMIT 1`,
    [market.toUpperCase(), name],
  )).rows[0]?.id ?? null;
}

export function registerBusinessHoursRoutes(app: FastifyInstance, requireAuth: Guard, requireRole: RoleGuard): void {
  app.get<{ Params: { market: string } }>('/admin/api/markets/:market/business-hours', async (req, reply) => {
    if (!requireAuth(req, reply)) return;
    const { getConfig } = await import('../config/store.js');
    const { CONFIG_KEY, sanitizeBusinessHours, isOpenAt, scheduleSummary } = await bh();
    const raw = await getConfig<unknown>(req.params.market, CONFIG_KEY);
    const s = raw ? sanitizeBusinessHours(raw) : null;
    const hours = s && typeof s !== 'string' ? s : null;
    return { ok: true, hours, openNow: isOpenAt(hours), summary: hours ? scheduleSummary(hours) : null };
  });
  app.put<{ Params: { market: string }; Body: unknown }>('/admin/api/markets/:market/business-hours', async (req, reply) => {
    const s = requireRole(req, reply, canEditConfig); if (!s) return;
    const { CONFIG_KEY, sanitizeBusinessHours, isOpenAt, scheduleSummary } = await bh();
    const v = sanitizeBusinessHours(req.body);
    if (typeof v === 'string') return reply.code(400).send({ ok: false, reason: v });
    const { setConfig } = await import('../config/store.js');
    await setConfig(req.params.market, CONFIG_KEY, v, s.user ?? 'unknown');
    return { ok: true, hours: v, openNow: isOpenAt(v), summary: scheduleSummary(v) };
  });

  app.get<{ Params: { market: string; name: string } }>('/admin/api/markets/:market/companies/:name/business-hours', async (req, reply) => {
    if (!requireAuth(req, reply)) return;
    const id = await companyId(req.params.market, req.params.name);
    if (id == null) return reply.code(404).send({ ok: false, reason: 'company not found' });
    const raw = (await (await db()).query<{ h: unknown }>('SELECT business_hours h FROM companies WHERE id = $1', [id])).rows[0]?.h;
    const { sanitizeBusinessHours } = await bh();
    const s = raw ? sanitizeBusinessHours(raw) : null;
    return { ok: true, inherit: !s || typeof s === 'string', hours: s && typeof s !== 'string' ? s : null };
  });
  app.put<{ Params: { market: string; name: string }; Body: any }>('/admin/api/markets/:market/companies/:name/business-hours', async (req, reply) => {
    if (!requireRole(req, reply, canEditConfig)) return;
    const id = await companyId(req.params.market, req.params.name);
    if (id == null) return reply.code(404).send({ ok: false, reason: 'company not found' });
    const body = (req.body ?? {}) as { inherit?: boolean; hours?: unknown };
    if (body.inherit === true) {
      await (await db()).query('UPDATE companies SET business_hours = NULL WHERE id = $1', [id]);
      return { ok: true, inherit: true, hours: null };
    }
    const { sanitizeBusinessHours } = await bh();
    const v = sanitizeBusinessHours(body.hours ?? body);
    if (typeof v === 'string') return reply.code(400).send({ ok: false, reason: v });
    await (await db()).query('UPDATE companies SET business_hours = $2::jsonb WHERE id = $1', [id, JSON.stringify(v)]);
    return { ok: true, inherit: false, hours: v };
  });
}
