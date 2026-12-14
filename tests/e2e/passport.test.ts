// Campaign → Gamification, Paspor Stempel (owner 2026-12-13,
// scripts/AICS_Gamification.md): MAIN → page → join → daily code stamps →
// voucher; one stamp a day; wrong-code cap; quota; version pinning; asset
// isolation; HADIAH lists the voucher; redemption is a funnel event.
import { afterAll, beforeAll, expect, test } from 'vitest';
import type { FastifyInstance } from 'fastify';

process.env.NODE_ENV = 'test';
process.env.LIVECHAT_API_BASE_TEST = 'http://127.0.0.1:4097/v3.6';
process.env.AICS_ALLOW_EMPTY_AUDIT = '1';
process.env.DATABASE_URL = '';
process.env.PUBLIC_BASE_URL = 'http://127.0.0.1:3097';

const { startMockLiveChat } = await import('../../scripts/simulate-livechat-server.js');
const { buildServer } = await import('../../src/server.js');
const { runMigrations } = await import('../../src/db/migrate.js');
const { reconcileMarketsToDb } = await import('../../src/config/markets.js');
const { db } = await import('../../src/db/pool.js');
const { saveCampaign, setCampaignStatus } = await import('../../src/campaigns/store.js');
const P = await import('../../src/campaigns/passport.js');
const { defaultPassportConfig } = await import('../../src/campaigns/passport-rules.js');
const { localDate } = await import('../../src/campaigns/rules.js');
const { _clearCampaignCache } = await import('../../src/campaigns/engine.js');
const { redeemVoucher } = await import('../../src/campaigns/vouchers.js');

let server: FastifyInstance;
let mock: Awaited<ReturnType<typeof startMockLiveChat>>;
let marketId: number;
let companyId: number;
let campaignId: number;
const BASE = 'http://127.0.0.1:3097';

beforeAll(async () => {
  await runMigrations();
  await reconcileMarketsToDb();
  const conn = await db();
  marketId = (await conn.query<{ id: number }>("SELECT id FROM markets WHERE code='PH'")).rows[0]!.id;
  companyId = (await conn.query<{ id: number }>("INSERT INTO companies (market_id, name) VALUES ($1, 'KopiPH') RETURNING id", [marketId])).rows[0]!.id;
  const cfg = defaultPassportConfig();
  cfg.rules.participantLimit = 2;
  cfg.screens.welcome.title = 'Tiga <b>kunjungan</b>';
  const r = await saveCampaign('PH', null, { type: 'passport', name: 'Paspor Rasa', status: 'draft', rewardMode: 'voucher', voucherAuto: true, voucherPrefix: 'PASPOR', config: cfg }, 'test');
  if (!r.ok) throw new Error(r.reason);
  campaignId = r.campaign.id;
  await conn.query('UPDATE campaigns SET company_id = $2 WHERE id = $1', [campaignId, companyId]); // store.ts checks rowCount, which pglite omits
  const pub = await P.publish(marketId, campaignId, 'test', 'v1');
  expect(pub).toEqual({ ok: true, version: 1 });
  await setCampaignStatus('PH', campaignId, 'active');
  _clearCampaignCache();
  mock = await startMockLiveChat(4097);
  server = await buildServer();
  await server.listen({ port: 3097, host: '127.0.0.1' });
}, 120_000);
afterAll(async () => { await server?.close(); await mock?.app?.close(); await (await db()).close(); });

async function widget(sessionId: string, text: string): Promise<string> {
  const res = await fetch(`${BASE}/chatbot/simulate`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ market: 'PH', company: 'KopiPH', sessionId, text, locked: true }) });
  return ((await res.json()) as { result: { reply: string } }).result.reply;
}
const tokenIn = (t: string) => /\/g\/([A-Za-z0-9_-]+)/.exec(t)?.[1] ?? null;
const today = () => localDate(new Date(), 'Asia/Jakarta');

test('MAIN → passport page → join → stamp with today\'s code → one per day → wrong code capped', async () => {
  const s = 'pass-a';
  const r1 = await widget(s, 'MAIN');
  const tok = tokenIn(r1);
  expect(tok).toBeTruthy();
  const page = await (await fetch(`${BASE}/g/${tok}`)).text();
  expect(page).toContain('Tiga &lt;b&gt;kunjungan&lt;/b&gt;'); // merchant text is escaped
  expect(page).not.toContain('<b>kunjungan</b>');
  const j = await (await fetch(`${BASE}/g/${tok}/join`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: '{}' })).json() as { ok: boolean };
  expect(j.ok).toBe(true);

  expect(await widget(s, 'STEMPEL ZZZZ9')).toMatch(/tidak cocok|does not match/i);
  const code = await P.stampCodeFor(campaignId, today());
  expect(await widget(s, code)).toMatch(/Stempel ke-1 dari 3|Stamp 1 of 3/);
  expect(await widget(s, code)).toMatch(/sudah masuk|already in/i);
  expect(await widget(s, 'PROGRES')).toMatch(/1 (dari|of) 3/);

  // Guessing: 5 wrong explicit codes a day → refused even with the right code.
  for (let i = 0; i < 4; i++) await widget(s, 'STEMPEL ZZZZ8');
  expect(await widget(s, `STEMPEL ${code}`)).toMatch(/Terlalu banyak|Too many/);
}, 120_000);

test('a bare 5-character word that is not today\'s code is left to the normal pipeline', async () => {
  const r = await widget('pass-b', 'AB2CD');
  expect(r).not.toMatch(/stempel|stamp/i);
  const n = (await (await db()).query<{ n: number }>("SELECT count(*)::int n FROM campaign_stamp_attempts WHERE customer_key LIKE '%pass-b%'")).rows[0]!.n;
  expect(n).toBe(0);
}, 60_000);

test('three different days → voucher issued, HADIAH lists it, redemption is logged', async () => {
  const conn = await db();
  const pp = (await conn.query<{ id: number; chat_key: string; conversation_id: number; customer_key: string }>(
    "SELECT id, chat_key, conversation_id, customer_key FROM campaign_passports WHERE campaign_id = $1 AND chat_key LIKE '%pass-a%'", [campaignId])).rows[0]!;
  const c = (await (await import('../../src/campaigns/engine.js')).liveCampaigns({ marketId, companyId })).find((x) => x.id === campaignId)!;
  const ctx = (days: number) => ({ scope: { marketId, companyId }, convId: pp.conversation_id, chatKey: pp.chat_key, lang: 'id' as const, username: null, name: null, now: new Date(Date.now() + days * 86_400_000) });
  // Day 2 (new day: the wrong-code counter starts again).
  const d2 = await P.stamp(c, ctx(1), { code: await P.stampCodeFor(campaignId, localDate(ctx(1).now, c.timezone)) });
  expect(d2).toMatchObject({ ok: true, count: 2, completed: false });
  const d3 = await P.stamp(c, ctx(2), { code: await P.stampCodeFor(campaignId, localDate(ctx(2).now, c.timezone)) });
  expect(d3).toMatchObject({ ok: true, count: 3, completed: true });
  if (!d3.ok) throw new Error('stamp failed');
  expect(d3.voucher?.code).toMatch(/^PASPOR-/);
  expect(P.stampReply(d3, defaultPassportConfig(), 'id', 'Asia/Jakarta', null)).toContain(d3.voucher!.code!);
  // Completed → no more stamps.
  expect(await P.stamp(c, ctx(3), { code: await P.stampCodeFor(campaignId, localDate(ctx(3).now, c.timezone)) })).toEqual({ ok: false, reason: 'completed' });
  // DB evidence: claim issued, voucher bound, passport closed.
  const row = (await conn.query<any>("SELECT p.completed_at, p.voucher_code, k.status, v.expires_at FROM campaign_passports p JOIN campaign_claims k ON k.id = p.claim_id JOIN campaign_vouchers v ON v.claim_id = k.id WHERE p.id = $1", [pp.id])).rows[0];
  expect(row.status).toBe('issued');
  expect(row.voucher_code).toBe(d3.voucher!.code);
  expect(new Date(row.expires_at).getTime()).toBeGreaterThan(Date.now() + 6 * 86_400_000); // reward.validDays = 7
  expect(await widget('pass-a', 'HADIAH')).toContain(d3.voucher!.code!);
  const red = await redeemVoucher('PH', d3.voucher!.code!, 'kasir1', null, false);
  expect(red.ok).toBe(true);
  const ev = (await conn.query<{ event: string }>('SELECT event FROM campaign_events WHERE campaign_id = $1 AND customer_key = $2 ORDER BY id', [campaignId, pp.customer_key])).rows.map((r) => r.event);
  expect(ev).toEqual(expect.arrayContaining(['welcome_viewed', 'joined', 'stamp_earned', 'mission_completed', 'voucher_issued', 'voucher_redeemed']));
  expect(ev.filter((e) => e === 'stamp_earned')).toHaveLength(3);
}, 120_000);

test('republishing pins old participants to their version; the participant quota closes joining', async () => {
  const conn = await db();
  const cfg = defaultPassportConfig();
  cfg.rules.target = 4; cfg.rules.participantLimit = 2;
  const c0 = (await conn.query<{ config: unknown }>('SELECT config FROM campaigns WHERE id = $1', [campaignId])).rows[0]!;
  await conn.query('UPDATE campaigns SET config = $2 WHERE id = $1', [campaignId, JSON.stringify({ ...(c0.config as object), rules: cfg.rules, stamps: [...cfg.stamps, { label: 'Kilap', assetId: null }] })]);
  expect(await P.publish(marketId, campaignId, 'test', 'v2')).toEqual({ ok: true, version: 2 });
  _clearCampaignCache();
  const old = (await conn.query<{ version: number }>("SELECT version FROM campaign_passports WHERE campaign_id = $1 AND chat_key LIKE '%pass-a%'", [campaignId])).rows[0]!;
  expect(old.version).toBe(1);
  // Second participant joins on v2 (target 4).
  const tokB = tokenIn(await widget('pass-c', 'MAIN'))!;
  expect((await (await fetch(`${BASE}/g/${tokB}/join`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: '{}' })).json() as { ok: boolean }).ok).toBe(true);
  expect(await widget('pass-c', 'PROGRES')).toMatch(/0 (dari|of) 4/);
  // Third is over the limit of 2.
  const tokC = tokenIn(await widget('pass-d', 'MAIN'))!;
  const full = await (await fetch(`${BASE}/g/${tokC}/join`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: '{}' })).json() as { ok: boolean; message: string };
  expect(full).toEqual({ ok: false, message: 'Maaf, kuota peserta sudah penuh.' });
  expect(await (await fetch(`${BASE}/g/${tokC}`)).text()).toContain('kuota peserta sudah penuh');
}, 120_000);

test('assets: another market\'s asset can be neither published nor served', async () => {
  const conn = await db();
  const other = (await conn.query<{ id: number }>("INSERT INTO markets (code, name, default_lang) VALUES ('GMX', 'Other', 'id') ON CONFLICT (code) DO UPDATE SET name = EXCLUDED.name RETURNING id")).rows[0]!.id;
  const { saveAsset } = await import('../../src/campaigns/asset-library.js');
  const { default: sharp } = await import('sharp');
  const png = await sharp({ create: { width: 200, height: 80, channels: 4, background: '#884B39' } }).png().toBuffer();
  const foreign = await saveAsset(other, 'logo', 'foreign', png, 'test');
  const own = await saveAsset(marketId, 'logo', 'own', png, 'test');
  if (!foreign.ok || !own.ok) throw new Error('upload failed');
  const c0 = (await conn.query<{ config: any }>('SELECT config FROM campaigns WHERE id = $1', [campaignId])).rows[0]!.config;
  await conn.query('UPDATE campaigns SET config = $2 WHERE id = $1', [campaignId, JSON.stringify({ ...c0, logo: { ...c0.logo, assetId: foreign.asset.id } })]);
  const bad = await P.publish(marketId, campaignId, 'test');
  expect(bad.ok).toBe(false);
  await conn.query('UPDATE campaigns SET config = $2 WHERE id = $1', [campaignId, JSON.stringify({ ...c0, logo: { ...c0.logo, assetId: own.asset.id } })]);
  expect(await P.publish(marketId, campaignId, 'test')).toMatchObject({ ok: true, version: 3 });
  const tok = tokenIn(await widget('pass-e', 'MAIN'))!;
  expect((await fetch(`${BASE}/g/${tok}/a/${own.asset.id}`)).status).toBe(200);
  expect((await fetch(`${BASE}/g/${tok}/a/${foreign.asset.id}`)).status).toBe(404);
  expect((await fetch(`${BASE}/g/not-a-real-token-123456/a/${own.asset.id}`)).status).toBe(404);
}, 120_000);
