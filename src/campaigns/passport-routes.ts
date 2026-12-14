// Public Paspor Stempel page routes (owner 2026-12-13). The 24-hour page token
// from MAIN is the only authorisation. Assets are served ONLY when they belong
// to the token's campaign version (never another market's or a draft's).
import type { FastifyInstance } from 'fastify';
import { db } from '../db/pool.js';
import { logger } from '../lib/logger.js';

export function registerPassportPageRoutes(app: FastifyInstance): void {
  const P = () => import('./passport.js');

  app.get<{ Params: { token: string }; Querystring: { s?: string } }>('/g/:token', async (req, reply) => {
    const p = await P();
    const pc = await p.pageCtx(req.params.token);
    const html = (body: string, code = 200) => reply.code(code).header('content-type', 'text/html; charset=utf-8').header('cache-control', 'no-store')
      .header('x-frame-options', 'DENY').header('referrer-policy', 'no-referrer').send(body);
    if (!pc) return html('<!DOCTYPE html><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><body style="font:16px system-ui;padding:24px">Tautan ini sudah kedaluwarsa. Ketik <b>MAIN</b> di chat untuk tautan baru.</body>', 404);
    const st = await p.pageState(pc);
    if (!st) return html('<!DOCTYPE html><meta charset="utf-8"><body style="font:16px system-ui;padding:24px">Paspor ini belum dibuka.</body>', 404);
    let screen = st.screen;
    // Not joined yet: welcome → terms (a page step, nothing stored).
    if (!st.passport && st.open && req.query.s === 'terms') screen = 'terms';
    if (st.passport?.state.completedAt && req.query.s === 'voucher') screen = st.passport.state.voucherUsedAt ? 'redeemed' : 'voucher';
    if (screen === 'welcome') {
      const seen = (await (await db()).query("SELECT 1 FROM campaign_events WHERE campaign_id = $1 AND customer_key = $2 AND event = 'welcome_viewed' AND created_at > NOW() - interval '30 minutes' LIMIT 1", [pc.campaign.id, pc.customerKey])).rows.length;
      if (!seen) await p.logEvent(pc.campaign.id, st.version, pc.customerKey, 'welcome_viewed');
    }
    let notice: string | null = null;
    if (!st.passport && !st.open) notice = 'Pendaftaran paspor sudah ditutup.';
    else if (!st.passport && st.cfg.rules.participantLimit != null) {
      const n = (await (await db()).query<{ n: number }>('SELECT count(*)::int n FROM campaign_passports WHERE campaign_id = $1', [pc.campaign.id])).rows[0]!.n;
      if (n >= st.cfg.rules.participantLimit) { notice = 'Maaf, kuota peserta sudah penuh.'; st.open = false; }
    }
    const { backUrl } = await import('./play.js');
    const { renderPassportPage } = await import('./passport-page.js');
    const brand = pc.companyId ? (await (await db()).query<{ name: string }>('SELECT name FROM companies WHERE id = $1', [pc.companyId])).rows[0]?.name : undefined;
    return html(renderPassportPage({
      cfg: st.cfg, screen, stamps: st.passport?.state.stampDates.length ?? 0, vars: st.vars, voucherCode: st.voucherCode, open: st.open,
      mode: 'live', token: req.params.token, backUrl: await backUrl(pc.chatKey).catch(() => null), brandName: brand, notice,
    }, (id) => `/g/${encodeURIComponent(req.params.token)}/a/${id}`));
  });

  app.get<{ Params: { token: string; id: string } }>('/g/:token/a/:id', async (req, reply) => {
    const p = await P();
    const pc = await p.pageCtx(req.params.token);
    const id = Number(req.params.id);
    if (!pc || !Number.isInteger(id)) return reply.code(404).send();
    const pass = await p.passportOf(pc.campaign.id, pc.customerKey);
    const version = pass?.version ?? (await p.liveVersion(pc.campaign.id));
    const ok = version != null && (await (await db()).query('SELECT 1 FROM campaign_versions WHERE campaign_id = $1 AND version = $2 AND $3 = ANY(asset_ids)', [pc.campaign.id, version, id])).rows.length;
    if (!ok) return reply.code(404).send();
    const { assetBytes } = await import('./asset-library.js');
    const a = await assetBytes(id, { marketId: pc.marketId, mobile: true });
    if (!a) return reply.code(404).send();
    return reply.header('content-type', a.mime).header('cache-control', 'private, max-age=86400')
      .header('content-security-policy', "default-src 'none'; style-src 'unsafe-inline'; img-src data:").header('x-content-type-options', 'nosniff').send(a.body);
  });

  const ctxOf = async (pc: Awaited<ReturnType<Awaited<ReturnType<typeof P>>['pageCtx']>> & object) => ({
    scope: { marketId: pc.marketId, companyId: pc.companyId }, convId: pc.convId ?? 0, chatKey: pc.chatKey, lang: 'id' as const, username: null, name: null, now: new Date(),
  });

  app.post<{ Params: { token: string } }>('/g/:token/join', async (req, reply) => {
    const p = await P();
    const pc = await p.pageCtx(req.params.token);
    if (!pc) return reply.code(404).send({ ok: false, message: 'Tautan kedaluwarsa. Ketik MAIN di chat.' });
    const c = pc.campaign;
    const now = new Date();
    const open = c.status === 'active' && (!c.startsAt || new Date(c.startsAt) <= now) && (!c.endsAt || new Date(c.endsAt) > now);
    if (!open) return { ok: false, message: 'Pendaftaran paspor sudah ditutup.' };
    const { riskBlocked } = await import('./engine.js');
    if (await riskBlocked(pc.marketId, pc.chatKey)) return { ok: false, message: 'Maaf, program ini tidak tersedia untuk akun ini.' };
    const r = await p.join(c, await ctxOf(pc));
    if (!r.ok) return { ok: false, message: r.reason === 'quota-full' ? 'Maaf, kuota peserta sudah penuh.' : 'Paspor ini belum dibuka.' };
    logger.info({ campaignId: c.id, created: r.created }, 'passport joined (page)');
    return { ok: true };
  });

  app.post<{ Params: { token: string }; Body: { code?: string } }>('/g/:token/stamp', async (req, reply) => {
    const p = await P();
    const pc = await p.pageCtx(req.params.token);
    if (!pc) return reply.code(404).send({ ok: false, message: 'Tautan kedaluwarsa. Ketik MAIN di chat.' });
    const code = String(req.body?.code ?? '').trim().toUpperCase().replace(/\s+/g, '');
    if (!/^[A-Z0-9]{4,8}$/.test(code)) return { ok: false, message: 'Kode stempel 5 huruf/angka.' };
    const { riskBlocked } = await import('./engine.js');
    if (await riskBlocked(pc.marketId, pc.chatKey)) return { ok: false, message: 'Maaf, program ini tidak tersedia untuk akun ini.' };
    const ctx = await ctxOf(pc);
    const r = await p.stamp(pc.campaign, ctx, { code, autoJoin: false });
    const pass = r.ok ? r.passport : await p.passportOf(pc.campaign.id, pc.customerKey);
    const cfg = pass ? await p.versionConfig(pc.campaign.id, pass.version) : null;
    const message = p.stampReply(r, cfg, 'id', pc.campaign.timezone, null);
    // Also tell the chat (the customer keeps a record there), like the spin page does.
    if (r.ok && pc.convId) {
      const { pushBotReply } = await import('../pipeline/index.js');
      await pushBotReply(pc.convId, message).catch(() => {});
    }
    return { ok: r.ok, message };
  });
}
