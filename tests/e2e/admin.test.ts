import { afterAll, beforeAll, expect, test } from 'vitest';
import type { FastifyInstance } from 'fastify';

process.env.NODE_ENV = 'test';
process.env.PORT = '3014';
process.env.ADMIN_BOOTSTRAP_USER = 'admin';
process.env.ADMIN_BOOTSTRAP_PASSWORD = 'sekret';
process.env.ADMIN_SESSION_SECRET = 'test-secret';
process.env.DATABASE_URL = ''; // pglite in-memory for test. MUST be '' not `delete` —
// dotenv/config (imported inside config/env.ts) re-populates a DELETED key from .env
// the moment anything first imports env.ts, silently undoing the isolation and
// hitting production. An empty string survives: dotenv only fills in ABSENT keys.

const { buildServer } = await import('../../src/server.js');
const { runMigrations } = await import('../../src/db/migrate.js');
const { reconcileMarketsToDb } = await import('../../src/config/markets.js');
const { db } = await import('../../src/db/pool.js');
const { getTierThresholds, _clearConfigCacheForTest } = await import('../../src/config/store.js');
const { seedOwnerIfEmpty } = await import('../../src/admin/users.js');
const { seedDefaultCompaniesIfEmpty } = await import('../../src/admin/companies.js');

let server: FastifyInstance;
const BASE = 'http://127.0.0.1:3014';

beforeAll(async () => {
  await runMigrations();
  await reconcileMarketsToDb();
  await seedOwnerIfEmpty(); // creates owner from ADMIN_BOOTSTRAP_* (admin/sekret)
  await seedDefaultCompaniesIfEmpty('PH');
  server = await buildServer();
  await server.listen({ port: 3014, host: '127.0.0.1' });
});
afterAll(async () => {
  await server?.close();
  await (await db()).close();
});

async function login(): Promise<string> {
  const r = await fetch(`${BASE}/admin/api/login`, {
    method: 'POST', headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ user: 'admin', password: 'sekret' }),
  });
  expect(r.status).toBe(200);
  return r.headers.get('set-cookie')!.split(';')[0]!; // aics_admin=...
}

test('unauthorized config request → 401', async () => {
  const r = await fetch(`${BASE}/admin/api/markets/PH/config`);
  expect(r.status).toBe(401);
});

test('bad login → 401', async () => {
  const r = await fetch(`${BASE}/admin/api/login`, {
    method: 'POST', headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ user: 'admin', password: 'wrong' }),
  });
  expect(r.status).toBe(401);
});

test('login → set tier_thresholds override → read-through changes computeTier inputs', async () => {
  const cookie = await login();

  // Default vip threshold is 100000.
  expect((await getTierThresholds('PH')).vipNetFunding).toBe(100_000);

  // Override via the admin API.
  const put = await fetch(`${BASE}/admin/api/markets/PH/config/tier_thresholds`, {
    method: 'PUT', headers: { 'content-type': 'application/json', cookie },
    body: JSON.stringify({ value: { vipNetFunding: 5000 } }),
  });
  expect(put.status).toBe(200);

  _clearConfigCacheForTest();
  // Read-through: DB override beats the file default.
  expect((await getTierThresholds('PH')).vipNetFunding).toBe(5000);

  // Config list reflects it.
  const list = await (await fetch(`${BASE}/admin/api/markets/PH/config`, { headers: { cookie } })).json() as { config: Array<{ key: string }> };
  expect(list.config.some((c) => c.key === 'tier_thresholds')).toBe(true);
});

test('metrics endpoint returns shape', async () => {
  const cookie = await login();
  const r = await fetch(`${BASE}/admin/api/markets/PH/metrics`, { headers: { cookie } });
  expect(r.status).toBe(200);
  const j = (await r.json()) as { ok: boolean; metrics: { market: string; deflectionRate: number } };
  expect(j.ok).toBe(true);
  expect(j.metrics.market).toBe('PH');
  expect(typeof j.metrics.deflectionRate).toBe('number');
});

test('reports + health endpoints return expected shape', async () => {
  const cookie = await login();
  const rep = await (await fetch(`${BASE}/admin/api/markets/PH/reports?range=7d`, { headers: { cookie } })).json() as {
    ok: boolean;
    report: { totals: object; latency: object; sla: { frtTargetSec: number; frt: { withinPct: number }; art: { withinPct: number; max: number } }; loadCurve: unknown[]; peak: { concurrent: number; slaHeld: boolean }; slowest: unknown[]; badReviewCount: number; badReviews: unknown[] };
  };
  expect(rep.ok).toBe(true);
  expect(rep.report.totals).toBeDefined();
  expect(rep.report.latency).toBeDefined();
  // FRT/ART SLA + peak concurrency present
  expect(rep.report.sla.frtTargetSec).toBe(12);
  expect(typeof rep.report.sla.frt.withinPct).toBe('number');
  expect(typeof rep.report.sla.art.withinPct).toBe('number');
  expect(Array.isArray(rep.report.loadCurve)).toBe(true);
  expect(typeof rep.report.peak.concurrent).toBe('number');
  expect(typeof rep.report.peak.slaHeld).toBe('boolean');
  expect(typeof rep.report.sla.art.max).toBe('number');
  expect(Array.isArray(rep.report.slowest)).toBe(true);
  expect(typeof rep.report.badReviewCount).toBe('number');
  expect(Array.isArray(rep.report.badReviews)).toBe(true);

  const hl = await (await fetch(`${BASE}/admin/api/markets/PH/health`, { headers: { cookie } })).json() as {
    ok: boolean;
    health: { queue: { concurrency: number }; scaling: { peakConcurrent24h: number; verdict: string; concurrencyCap: number } };
  };
  expect(hl.ok).toBe(true);
  expect(typeof hl.health.queue.concurrency).toBe('number');
  expect(typeof hl.health.scaling.peakConcurrent24h).toBe('number');
  expect(['healthy', 'watch', 'scale']).toContain(hl.health.scaling.verdict);
  expect(typeof hl.health.scaling.concurrencyCap).toBe('number');
});

test('RBAC: viewer cannot edit config (403); owner can manage users', async () => {
  const ownerCookie = await login();
  // owner creates a viewer
  const create = await fetch(`${BASE}/admin/api/users`, {
    method: 'POST', headers: { 'content-type': 'application/json', cookie: ownerCookie },
    body: JSON.stringify({ username: 'viewer1', password: 'pw12345', role: 'viewer' }),
  });
  expect(create.status).toBe(200);

  // viewer logs in
  const vr = await fetch(`${BASE}/admin/api/login`, {
    method: 'POST', headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ user: 'viewer1', password: 'pw12345' }),
  });
  expect(vr.status).toBe(200);
  const vcookie = vr.headers.get('set-cookie')!.split(';')[0]!;

  // viewer can READ config
  expect((await fetch(`${BASE}/admin/api/markets/PH/config`, { headers: { cookie: vcookie } })).status).toBe(200);
  // viewer CANNOT write config → 403
  const w = await fetch(`${BASE}/admin/api/markets/PH/config/guard_level`, {
    method: 'PUT', headers: { 'content-type': 'application/json', cookie: vcookie },
    body: JSON.stringify({ value: 'open' }),
  });
  expect(w.status).toBe(403);
  // viewer CANNOT manage users → 403
  expect((await fetch(`${BASE}/admin/api/users`, { headers: { cookie: vcookie } })).status).toBe(403);
  // owner CAN list users
  expect((await fetch(`${BASE}/admin/api/users`, { headers: { cookie: ownerCookie } })).status).toBe(200);
});

test('handoffs endpoint lists AI→human conversations; reply is RBAC-gated to owner/manager', async () => {
  const cookie = await login();
  const conn = await db();
  const mkt = (await conn.query<{ id: number }>(`SELECT id FROM markets WHERE code='PH'`)).rows[0]!.id;
  const chatId = `telegram:HANDOFF-${Date.now()}`;
  const conv = (await conn.query<{ id: number }>(
    `INSERT INTO conversations (market_id, livechat_chat_id, livechat_thread_id, channel) VALUES ($1,$2,$3,'telegram') RETURNING id`,
    [mkt, chatId, 't'])).rows[0]!.id;
  await conn.query(`INSERT INTO messages (conversation_id, livechat_event_id, role, text, sent_via) VALUES ($1,$2,'customer',$3,'telegram')`,
    [conv, `handoffq-${Date.now()}`, 'can a human help me please']);
  await conn.query(`INSERT INTO handoff_audit (conversation_id, reason, to_group_id, payload) VALUES ($1,'low-confidence',1,'{}'::jsonb)`, [conv]);

  const list = await (await fetch(`${BASE}/admin/api/markets/PH/handoffs`, { headers: { cookie } })).json() as {
    ok: boolean; handoffs: Array<{ id: number; channel: string; reason: string; awaitingReply: boolean }>;
  };
  expect(list.ok).toBe(true);
  const row = list.handoffs.find((h) => h.id === conv);
  expect(row).toBeDefined();
  expect(row!.channel).toBe('telegram');
  expect(row!.reason).toBe('low-confidence');
  // Newest thing in the chat is the customer's message → this is the actionable case.
  expect(row!.awaitingReply).toBe(true);

  // viewer1 (created in the previous test) can read the queue but cannot reply —
  // 403 fires before the handler ever reaches the Telegram client.
  const vr = await fetch(`${BASE}/admin/api/login`, {
    method: 'POST', headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ user: 'viewer1', password: 'pw12345' }),
  });
  const vcookie = vr.headers.get('set-cookie')!.split(';')[0]!;
  expect((await fetch(`${BASE}/admin/api/markets/PH/handoffs`, { headers: { cookie: vcookie } })).status).toBe(200);
  const denied = await fetch(`${BASE}/admin/api/markets/PH/conversation/${conv}/reply`, {
    method: 'POST', headers: { 'content-type': 'application/json', cookie: vcookie },
    body: JSON.stringify({ text: 'hi from viewer' }),
  });
  expect(denied.status).toBe(403);

  // owner replying to a nonexistent conversation degrades cleanly, never a 500.
  const badChannel = await fetch(`${BASE}/admin/api/markets/PH/conversation/999999/reply`, {
    method: 'POST', headers: { 'content-type': 'application/json', cookie },
    body: JSON.stringify({ text: 'hi' }),
  });
  expect(badChannel.status).toBe(404);
});

test('reply also works on a LiveChat-channel handoff, not just Telegram', async () => {
  const cookie = await login();
  const conn = await db();
  const mkt = (await conn.query<{ id: number }>(`SELECT id FROM markets WHERE code='PH'`)).rows[0]!.id;
  const chatId = `LC-HANDOFF-${Date.now()}`;
  const conv = (await conn.query<{ id: number }>(
    `INSERT INTO conversations (market_id, livechat_chat_id, livechat_thread_id, channel) VALUES ($1,$2,$3,'livechat') RETURNING id`,
    [mkt, chatId, 't'])).rows[0]!.id;
  await conn.query(`INSERT INTO messages (conversation_id, livechat_event_id, role, text, sent_via) VALUES ($1,$2,'customer',$3,'livechat')`,
    [conv, `lcq-${Date.now()}`, 'hi, how do I deposit?']);
  await conn.query(`INSERT INTO handoff_audit (conversation_id, reason, to_group_id, payload) VALUES ($1,'intent-not-allowlisted',1,'{}'::jsonb)`, [conv]);

  const { _setLiveChatClient } = await import('../../src/connectors/livechat/client.js');
  _setLiveChatClient({
    sendEvent: async () => ({ event_id: `lc-reply-${Date.now()}` }),
    transferChat: async () => {},
    deactivateChat: async () => {},
    setRoutingStatus: async () => {},
    setTyping: async () => {},
    sendImage: async () => null,
  });
  try {
    const res = await fetch(`${BASE}/admin/api/markets/PH/conversation/${conv}/reply`, {
      method: 'POST', headers: { 'content-type': 'application/json', cookie },
      body: JSON.stringify({ text: 'Hi, an agent is here now — how can I help?' }),
    });
    expect(res.status).toBe(200);
    expect((await res.json()) as { ok: boolean }).toEqual({ ok: true });
  } finally {
    _setLiveChatClient(null); // restore the default client for later tests
  }

  const row = (await conn.query<{ role: string; sent_via: string }>(
    `SELECT role, sent_via FROM messages WHERE conversation_id=$1 ORDER BY id DESC LIMIT 1`, [conv])).rows[0];
  expect(row?.role).toBe('agent');
  expect(row?.sent_via).toBe('livechat-admin');

  // The agent's reply is now the newest message, so this conversation drops
  // out of the "awaiting reply" queue.
  const list = await (await fetch(`${BASE}/admin/api/markets/PH/handoffs`, { headers: { cookie } })).json() as {
    handoffs: Array<{ id: number; awaitingReply: boolean }>;
  };
  expect(list.handoffs.find((h) => h.id === conv)?.awaitingReply).toBe(false);
});

test('a "chat not active" send failure self-heals: marks the conversation closed and moves it to the Closed tab', async () => {
  const cookie = await login();
  const conn = await db();
  const mkt = (await conn.query<{ id: number }>(`SELECT id FROM markets WHERE code='PH'`)).rows[0]!.id;
  const chatId = `LC-DEAD-${Date.now()}`;
  const conv = (await conn.query<{ id: number }>(
    `INSERT INTO conversations (market_id, livechat_chat_id, livechat_thread_id, channel) VALUES ($1,$2,$3,'livechat') RETURNING id`,
    [mkt, chatId, 't'])).rows[0]!.id;
  await conn.query(`INSERT INTO messages (conversation_id, livechat_event_id, role, text, sent_via) VALUES ($1,$2,'customer',$3,'livechat')`,
    [conv, `deadq-${Date.now()}`, 'hello?']);
  await conn.query(`INSERT INTO handoff_audit (conversation_id, reason, to_group_id, payload) VALUES ($1,'intent-not-allowlisted',1,'{}'::jsonb)`, [conv]);

  // conversations.state defaults to 'open' — this is the case where LiveChat's
  // own chat_deactivated webhook never landed, so our record is stale until
  // a send attempt proves the chat is actually dead.
  const before = (await conn.query<{ state: string }>('SELECT state FROM conversations WHERE id=$1', [conv])).rows[0];
  expect(before?.state).toBe('open');

  const { _setLiveChatClient } = await import('../../src/connectors/livechat/client.js');
  _setLiveChatClient({
    sendEvent: async () => { throw new Error('LiveChat send_event 422: {"error":{"type":"validation","message":"Chat not active"}}'); },
    transferChat: async () => {},
    deactivateChat: async () => {},
    setRoutingStatus: async () => {},
    setTyping: async () => {},
    sendImage: async () => null,
  });
  try {
    const res = await fetch(`${BASE}/admin/api/markets/PH/conversation/${conv}/reply`, {
      method: 'POST', headers: { 'content-type': 'application/json', cookie },
      body: JSON.stringify({ text: 'hi' }),
    });
    expect(res.status).toBe(502);
    const j = await res.json() as { ok: boolean; reason: string };
    expect(j.ok).toBe(false);
    expect(j.reason).toMatch(/no longer active/i);
  } finally {
    _setLiveChatClient(null);
  }

  const after = (await conn.query<{ state: string }>('SELECT state FROM conversations WHERE id=$1', [conv])).rows[0];
  expect(after?.state).toBe('closed');

  const detail = await (await fetch(`${BASE}/admin/api/markets/PH/conversation/${conv}`, { headers: { cookie } })).json() as {
    conversation: { closed: boolean; ended: { label: string; atIso: string | null } | null };
  };
  expect(detail.conversation.closed).toBe(true);
  expect(detail.conversation.ended?.label).toBe('Chat archived');
  expect(detail.conversation.ended?.atIso).toBeTruthy();

  const list = await (await fetch(`${BASE}/admin/api/markets/PH/handoffs`, { headers: { cookie } })).json() as {
    handoffs: Array<{ id: number; closed: boolean; awaitingReply: boolean }>;
  };
  const row = list.handoffs.find((h) => h.id === conv);
  expect(row?.closed).toBe(true);
  expect(row?.awaitingReply).toBe(false); // a closed chat is never "awaiting" a reply, regardless of message order
});

test('Codary browser: status is auth-gated; categories never 500s regardless of config state', async () => {
  const cookie = await login();
  // dotenv fills CODARY_EMAIL/PASSWORD from the real .env if present on this
  // host (same known quirk as DATABASE_URL isolation — see tasks/lessons.md),
  // so don't assume either state; assert correct behavior for whichever one
  // is actually true right now.
  const status = await (await fetch(`${BASE}/admin/api/codary/status`, { headers: { cookie } })).json() as { ok: boolean; configured: boolean };
  expect(status.ok).toBe(true);

  const categories = await fetch(`${BASE}/admin/api/codary/categories`, { headers: { cookie } });
  if (!status.configured) {
    expect(categories.status).toBe(400); // clean "not configured" reason, not a crash
  } else {
    expect([200, 502]).toContain(categories.status); // real data, or a clean upstream-failure reason — never a 500
  }

  const unauthed = await fetch(`${BASE}/admin/api/codary/status`);
  expect(unauthed.status).toBe(401);
});

test('conversation detail splits messages into sessions on a long idle gap', async () => {
  const cookie = await login();
  const conn = await db();
  const mkt = (await conn.query<{ id: number }>(`SELECT id FROM markets WHERE code='PH'`)).rows[0]!.id;
  const chatId = `LC-SESSIONS-${Date.now()}`;
  const conv = (await conn.query<{ id: number }>(
    `INSERT INTO conversations (market_id, livechat_chat_id, livechat_thread_id, channel) VALUES ($1,$2,$3,'livechat') RETURNING id`,
    [mkt, chatId, 't'])).rows[0]!.id;
  const t0 = new Date('2026-08-01T09:00:00Z');
  const rows: Array<[string, string, Date]> = [
    ['customer', 'hi, how do I deposit?', t0],
    ['bot', 'here is how to deposit...', new Date(t0.getTime() + 60_000)], // same session
    // > default 60-minute session_gap_minutes later → a new session
    ['customer', 'me again, different question', new Date(t0.getTime() + 5 * 3600_000)],
    ['bot', 'sure, here is the answer...', new Date(t0.getTime() + 5 * 3600_000 + 60_000)], // same 2nd session
  ];
  for (const [role, text, at] of rows) {
    await conn.query(
      `INSERT INTO messages (conversation_id, livechat_event_id, role, text, sent_via, created_at) VALUES ($1,$2,$3,$4,'livechat',$5)`,
      [conv, `sess-${role}-${at.getTime()}`, role, text, at.toISOString()],
    );
  }

  const detail = await (await fetch(`${BASE}/admin/api/markets/PH/conversation/${conv}`, { headers: { cookie } })).json() as {
    conversation: { messages: Array<{ text: string; sessionIndex: number }> };
  };
  const sessions = detail.conversation.messages.map((m) => m.sessionIndex);
  expect(sessions).toEqual([1, 1, 2, 2]);
});

test('companies: migration seeds the existing list; create/list/delete works; alias to a real company is stored; RBAC enforced', async () => {
  const cookie = await login();

  // Migration 038 seeded the previously-hardcoded CHATBOT_COMPANIES list.
  const seeded = await (await fetch(`${BASE}/admin/api/markets/PH/companies`, { headers: { cookie } })).json() as {
    companies: Array<{ name: string; sourceCompany: string | null }>;
  };
  expect(seeded.companies.some((c) => c.name === 'YesPH')).toBe(true);
  expect(seeded.companies.some((c) => c.name === 'Acemaya')).toBe(true);

  // A viewer cannot add a company.
  const create1 = await fetch(`${BASE}/admin/api/users`, {
    method: 'POST', headers: { 'content-type': 'application/json', cookie },
    body: JSON.stringify({ username: 'companiesviewer', password: 'pw12345', role: 'viewer' }),
  });
  expect(create1.status).toBe(200);
  const vr = await fetch(`${BASE}/admin/api/login`, {
    method: 'POST', headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ user: 'companiesviewer', password: 'pw12345' }),
  });
  const vcookie = vr.headers.get('set-cookie')!.split(';')[0]!;
  const viewerAdd = await fetch(`${BASE}/admin/api/markets/PH/companies`, {
    method: 'POST', headers: { 'content-type': 'application/json', cookie: vcookie },
    body: JSON.stringify({ name: 'ViewerCo' }),
  });
  expect(viewerAdd.status).toBe(403);

  // Owner adds a company that follows YesPH's content.
  const name = `TestCo${Date.now()}`;
  const add = await fetch(`${BASE}/admin/api/markets/PH/companies`, {
    method: 'POST', headers: { 'content-type': 'application/json', cookie },
    body: JSON.stringify({ name, sourceCompany: 'YesPH' }),
  });
  expect(add.status).toBe(200);

  const list1 = await (await fetch(`${BASE}/admin/api/markets/PH/companies`, { headers: { cookie } })).json() as {
    companies: Array<{ name: string; sourceCompany: string | null }>;
  };
  const row = list1.companies.find((c) => c.name === name);
  expect(row?.sourceCompany).toBe('YesPH');

  // Duplicate name is rejected.
  const dup = await fetch(`${BASE}/admin/api/markets/PH/companies`, {
    method: 'POST', headers: { 'content-type': 'application/json', cookie },
    body: JSON.stringify({ name }),
  });
  expect(dup.status).toBe(409);

  // Aliasing to a company that doesn't exist is rejected.
  const badAlias = await fetch(`${BASE}/admin/api/markets/PH/companies`, {
    method: 'POST', headers: { 'content-type': 'application/json', cookie },
    body: JSON.stringify({ name: `TestCo2${Date.now()}`, sourceCompany: `NoSuchCo${Date.now()}` }),
  });
  expect(badAlias.status).toBe(409);

  // A newly-added company's shareable URL resolves and follows its source's content.
  const page = await fetch(`${BASE}/chatbot-${name}`);
  expect(page.status).toBe(200);
  // Renders fullscreen (no floating bubble) — see chatbotCompanyPage/chatbotPluginJs.
  expect(await page.text()).toMatch(/data-fullscreen="true"/);

  // Delete removes it — its URL 404s afterward.
  const del = await fetch(`${BASE}/admin/api/markets/PH/companies/${name}`, { method: 'DELETE', headers: { cookie } });
  expect(del.status).toBe(200);
  const page2 = await fetch(`${BASE}/chatbot-${name}`);
  expect(page2.status).toBe(404);
});

// Confirmed live 2026-09-12: the "🧠 AI handoff summary" internal note (sent
// with visibility:'agents' — meant for a human agent only) was leaking into
// the reply text shown on the public /chatbot-:company production link,
// because the sandbox's CapturingLiveChatClient/simulateReply never checked
// event visibility before joining every captured message into the reply.
test('/chatbot/simulate hides internal agent-only notes (e.g. the AI handoff summary) when locked=true, keeps them when not', async () => {
  const text = 'I want to talk to a human agent';
  const unlocked = await (await fetch(`${BASE}/chatbot/simulate`, {
    method: 'POST', headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ market: 'PH', text, sessionId: `unlocked-${Date.now()}` }),
  })).json() as { ok: boolean; result: { reply: string } };
  expect(unlocked.result.reply).toMatch(/AI handoff summary/);

  const locked = await (await fetch(`${BASE}/chatbot/simulate`, {
    method: 'POST', headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ market: 'PH', text, sessionId: `locked-${Date.now()}`, locked: true }),
  })).json() as { ok: boolean; result: { reply: string } };
  expect(locked.result.reply).not.toMatch(/AI handoff summary/);
});

test('markets: list shows PH as live; owner adds + renames a market; its companies are separate; a name used in another market is rejected; viewer cannot add', async () => {
  const cookie = await login();
  const list0 = await (await fetch(`${BASE}/admin/api/markets`, { headers: { cookie } })).json() as { markets: Array<{ code: string; live: boolean; companies: number }> };
  const ph = list0.markets.find((m) => m.code === 'PH')!;
  expect(ph.live).toBe(true);
  expect(ph.companies).toBeGreaterThan(0);

  const bad = await fetch(`${BASE}/admin/api/markets`, { method: 'POST', headers: { cookie, 'content-type': 'application/json' }, body: JSON.stringify({ code: 'M1', name: 'X' }) });
  expect(bad.status).toBe(400);
  const add = await fetch(`${BASE}/admin/api/markets`, { method: 'POST', headers: { cookie, 'content-type': 'application/json' }, body: JSON.stringify({ code: 'my', name: 'Malaysia', defaultLang: 'ms' }) });
  expect(add.status).toBe(200);
  const dup = await fetch(`${BASE}/admin/api/markets`, { method: 'POST', headers: { cookie, 'content-type': 'application/json' }, body: JSON.stringify({ code: 'MY', name: 'Again' }) });
  expect(dup.status).toBe(400);
  const ren = await fetch(`${BASE}/admin/api/markets/MY`, { method: 'PATCH', headers: { cookie, 'content-type': 'application/json' }, body: JSON.stringify({ name: 'MYR' }) });
  expect(ren.status).toBe(200);

  // A new market starts with no companies (PH's defaults are not copied in).
  const empty = await (await fetch(`${BASE}/admin/api/markets/MY/companies`, { headers: { cookie } })).json() as { companies: unknown[] };
  expect(empty.companies).toHaveLength(0);
  const addCo = await fetch(`${BASE}/admin/api/markets/MY/companies`, { method: 'POST', headers: { cookie, 'content-type': 'application/json' }, body: JSON.stringify({ name: 'WinMY' }) });
  expect(addCo.status).toBe(200);
  // Same name as a PH company → rejected (aliases and chat URLs key on the name).
  const clash = await fetch(`${BASE}/admin/api/markets/MY/companies`, { method: 'POST', headers: { cookie, 'content-type': 'application/json' }, body: JSON.stringify({ name: 'yesph' }) });
  expect(clash.status).toBe(409);
  expect(((await clash.json()) as { reason: string }).reason).toMatch(/market PH/);

  const list1 = await (await fetch(`${BASE}/admin/api/markets`, { headers: { cookie } })).json() as { markets: Array<{ code: string; name: string; live: boolean; companies: number; defaultLang: string }> };
  expect(list1.markets.find((m) => m.code === 'MY')).toMatchObject({ name: 'MYR', live: false, companies: 1, defaultLang: 'ms' });
  const phCompanies = await (await fetch(`${BASE}/admin/api/markets/PH/companies`, { headers: { cookie } })).json() as { companies: Array<{ name: string }> };
  expect(phCompanies.companies.some((c) => c.name === 'WinMY')).toBe(false);

  // Dashboard data for the new market is empty, not an error.
  const rep = await fetch(`${BASE}/admin/api/markets/MY/reports?range=7d`, { headers: { cookie } });
  expect(rep.status).toBe(200);
  expect(((await rep.json()) as { report: { totals: { conversations: number } } }).report.totals.conversations).toBe(0);

  // A viewer can read the list (dashboard filter) but not add a market.
  await fetch(`${BASE}/admin/api/users`, { method: 'POST', headers: { cookie, 'content-type': 'application/json' }, body: JSON.stringify({ username: 'marketsviewer', password: 'pw12345', role: 'viewer' }) });
  const vLogin = await fetch(`${BASE}/admin/api/login`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ user: 'marketsviewer', password: 'pw12345' }) });
  const vCookie = vLogin.headers.get('set-cookie')!.split(';')[0]!;
  expect((await fetch(`${BASE}/admin/api/markets`, { headers: { cookie: vCookie } })).status).toBe(200);
  const vAdd = await fetch(`${BASE}/admin/api/markets`, { method: 'POST', headers: { cookie: vCookie, 'content-type': 'application/json' }, body: JSON.stringify({ code: 'PK', name: 'PKR' }) });
  expect(vAdd.status).toBe(403);
});

test('markets: a company of a market using the PH AI gets a working chat URL; its chat runs on the PH bot but is filed under its own market; AI off → URL 404', async () => {
  const cookie = await login();
  // MY was created in the test above → it starts on this server's (PH) AI.
  const list = await (await fetch(`${BASE}/admin/api/markets`, { headers: { cookie } })).json() as { markets: Array<{ code: string; aiMarket: string | null; servedHere: boolean }> };
  expect(list.markets.find((m) => m.code === 'MY')).toMatchObject({ aiMarket: 'PH', servedHere: true });
  expect(list.markets.find((m) => m.code === 'PH')).toMatchObject({ aiMarket: null, servedHere: true });

  expect((await fetch(`${BASE}/chatbot-WinMY`)).status).toBe(200);
  const sessionId = `mychat${Date.now()}`;
  const sim = await (await fetch(`${BASE}/chatbot/simulate`, {
    method: 'POST', headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ market: 'PH', company: 'WinMY', text: 'hello', sessionId, locked: true }),
  })).json() as { ok: boolean };
  expect(sim.ok).toBe(true);
  const filed = (await (await db()).query<{ code: string }>(
    `SELECT mk.code FROM conversations c JOIN markets mk ON mk.id = c.market_id WHERE c.livechat_chat_id = $1`, [`__sandbox__:PH:WinMY:${sessionId}`],
  )).rows[0];
  expect(filed?.code).toBe('MY');
  // It shows in MY's archive/traffic data, not PH's.
  const phRows = (await (await db()).query<{ n: number }>(
    `SELECT count(*)::int n FROM conversations c JOIN markets mk ON mk.id = c.market_id WHERE mk.code = 'PH' AND c.livechat_chat_id LIKE '%:WinMY:%'`,
  )).rows[0]!;
  expect(phRows.n).toBe(0);

  // A MY company may follow a PH company's content.
  const follow = await fetch(`${BASE}/admin/api/markets/MY/companies`, { method: 'POST', headers: { cookie, 'content-type': 'application/json' }, body: JSON.stringify({ name: 'LuckMY', sourceCompany: 'YesPH' }) });
  expect(follow.status).toBe(200);

  // Guard: only this server's market AI, never the live market itself.
  expect((await fetch(`${BASE}/admin/api/markets/MY`, { method: 'PATCH', headers: { cookie, 'content-type': 'application/json' }, body: JSON.stringify({ aiMarket: 'PK' }) })).status).toBe(400);
  expect((await fetch(`${BASE}/admin/api/markets/PH`, { method: 'PATCH', headers: { cookie, 'content-type': 'application/json' }, body: JSON.stringify({ aiMarket: null }) })).status).toBe(400);

  // AI off → the URL stops working at once (name cache cleared).
  expect((await fetch(`${BASE}/admin/api/markets/MY`, { method: 'PATCH', headers: { cookie, 'content-type': 'application/json' }, body: JSON.stringify({ aiMarket: null }) })).status).toBe(200);
  expect((await fetch(`${BASE}/chatbot-WinMY`)).status).toBe(404);
  expect((await fetch(`${BASE}/admin/api/markets/MY`, { method: 'PATCH', headers: { cookie, 'content-type': 'application/json' }, body: JSON.stringify({ aiMarket: 'PH' }) })).status).toBe(200);
  expect((await fetch(`${BASE}/chatbot-WinMY`)).status).toBe(200);
});
