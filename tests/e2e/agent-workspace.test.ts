import { afterAll, beforeAll, expect, test } from 'vitest';
import type { FastifyInstance } from 'fastify';

process.env.NODE_ENV = 'test';
process.env.PORT = '3043';
process.env.LIVECHAT_WEBHOOK_SECRET_PH = 'workspace-secret';
process.env.LIVECHAT_API_BASE_TEST = 'http://127.0.0.1:4063/v3.6';
process.env.AICS_ALLOW_EMPTY_AUDIT = '1';
process.env.ADMIN_SESSION_SECRET = 'test-secret';
process.env.DATABASE_URL = ''; // pglite in-memory — '' not delete (see loss-complaint-slothack.test.ts)

const { startMockLiveChat } = await import('../../scripts/simulate-livechat-server.js');
const { buildServer } = await import('../../src/server.js');
const { runMigrations } = await import('../../src/db/migrate.js');
const { reconcileMarketsToDb } = await import('../../src/config/markets.js');
const { db } = await import('../../src/db/pool.js');
const { flushQueue } = await import('../../src/queue/index.js');
const { createUser } = await import('../../src/admin/users.js');

const BASE = 'http://127.0.0.1:3043';
let server: FastifyInstance;
let mock: Awaited<ReturnType<typeof startMockLiveChat>>;
let brandId: number;

beforeAll(async () => {
  await runMigrations();
  await reconcileMarketsToDb();
  mock = await startMockLiveChat(4063);
  server = await buildServer();
  await server.listen({ port: 3043, host: '127.0.0.1' });
  const conn = await db();
  const marketId = (await conn.query<{ id: number }>(`SELECT id FROM markets WHERE code='PH'`)).rows[0]!.id;
  await conn.query(`INSERT INTO brands (market_id, code, name) VALUES ($1, 'ws-test', 'WsBrand') ON CONFLICT DO NOTHING`, [marketId]);
  brandId = (await conn.query<{ id: number }>(`SELECT id FROM brands WHERE code='ws-test'`)).rows[0]!.id;
  const teamA = (await conn.query<{ id: number }>(`INSERT INTO team_groups (market_id, name) VALUES ($1, 'Team A') RETURNING id`, [marketId])).rows[0]!.id;
  const teamB = (await conn.query<{ id: number }>(`INSERT INTO team_groups (market_id, name) VALUES ($1, 'Team B') RETURNING id`, [marketId])).rows[0]!.id;
  await conn.query(`UPDATE brands SET assigned_team_group_id=$1 WHERE id=$2`, [teamA, brandId]);
  // Nobody accepting, so the handoff lands unassigned in Team A's queue.
  for (const [name, group] of [['ana', teamA], ['ben', teamA], ['cara', teamB]] as const) {
    const u = await createUser(name, 'pw-' + name, 'agent');
    const agentId = (await conn.query<{ id: number }>(`INSERT INTO team_agents (market_id, name, group_id, status, admin_user_id) VALUES ($1, $2, $3, 'not_accepting', $4) RETURNING id`, [marketId, name, group, u.id])).rows[0]!.id;
    // Membership lives in team_agent_groups since migration 055 (the dashboard writes both).
    await conn.query('INSERT INTO team_agent_groups (agent_id, group_id) VALUES ($1, $2) ON CONFLICT DO NOTHING', [agentId, group]);
  }
});
afterAll(async () => {
  await server?.close();
  await mock?.app?.close();
  await (await db()).close();
});

async function login(user: string): Promise<string> {
  const r = await fetch(`${BASE}/admin/api/login`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ user, password: 'pw-' + user }) });
  expect(r.status).toBe(200);
  return r.headers.get('set-cookie')!.split(';')[0]!;
}
async function sendText(text: string, chatId: string, eventId: string): Promise<void> {
  await fetch(`${BASE}/livechat/webhook/PH`, {
    method: 'POST', headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ webhook_id: 'wh', secret_key: 'workspace-secret', action: 'incoming_event', organization_id: 'o',
      payload: { chat_id: chatId, thread_id: chatId + '-t', event: { id: eventId, type: 'message', author_id: 'cust-uuid', created_at: new Date().toISOString(), text, visibility: 'all' } } }),
  });
  await flushQueue();
}
const get = async (path: string, cookie: string) => (await fetch(`${BASE}${path}`, { headers: { cookie } })).json() as Promise<any>;
const post = async (path: string, cookie: string) => { const r = await fetch(`${BASE}${path}`, { method: 'POST', headers: { cookie } }); return { status: r.status, body: await r.json() as any }; };

let convId: number;
test('a team\'s waiting chat shows in its agents\' Conversations list, with content in Traffic', async () => {
  await sendText('hi', 'ws-1', 'ws-1-e0');
  const conn = await db();
  convId = (await conn.query<{ id: number }>(`UPDATE conversations SET brand_id=$1 WHERE livechat_chat_id='ws-1' RETURNING id`, [brandId])).rows[0]!.id;
  await sendText('please connect me to a human agent', 'ws-1', 'ws-1-e1');

  const ana = await login('ana');
  const handoffs = await get('/admin/api/markets/PH/handoffs', ana);
  expect(handoffs.handoffs).toEqual(expect.arrayContaining([expect.objectContaining({ id: convId, unassigned: true })]));
  const traffic = await get('/admin/api/markets/PH/traffic', ana);
  const row = traffic.traffic.find((t: any) => t.conversationId === convId);
  expect(row?.lastText).toBeTruthy(); // no longer redacted for agents
  const detail = await get(`/admin/api/markets/PH/conversation/${convId}`, ana);
  expect(detail.conversation.canClaim).toBe(true);

  const cara = await login('cara'); // other team
  const theirs = await get('/admin/api/markets/PH/handoffs', cara);
  expect(theirs.handoffs.some((h: any) => h.id === convId)).toBe(false);
});

test('"Take this chat": the first agent gets it, the AI pauses, a teammate can no longer take it', async () => {
  const ana = await login('ana');
  const ben = await login('ben');
  const first = await post(`/admin/api/markets/PH/conversation/${convId}/claim`, ana);
  expect(first).toMatchObject({ status: 200, body: { ok: true } });
  const second = await post(`/admin/api/markets/PH/conversation/${convId}/claim`, ben);
  expect(second.body.ok).toBe(false);
  const conn = await db();
  const row = (await conn.query<{ ai_paused: boolean; assigned: string }>(
    `SELECT c.ai_paused, a.name assigned FROM conversations c JOIN team_agents a ON a.id=c.assigned_agent_id WHERE c.id=$1`, [convId],
  )).rows[0]!;
  expect(row).toEqual({ ai_paused: true, assigned: 'ana' });
  const detail = await get(`/admin/api/markets/PH/conversation/${convId}`, ana);
  expect(detail.conversation.canClaim).toBe(false);
});

const transferred = (chatId: string) => mock.recorded.some((r) => r.action === 'transfer_chat' && (r.body as { id: string }).id === chatId);
async function handoffChat(chatId: string): Promise<number> {
  await sendText('hi', chatId, chatId + '-e0');
  const conn = await db();
  const id = (await conn.query<{ id: number }>(`UPDATE conversations SET brand_id=$1 WHERE livechat_chat_id=$2 RETURNING id`, [brandId, chatId])).rows[0]!.id;
  await sendText('please connect me to a human agent', chatId, chatId + '-e1');
  return id;
}

test('default routing (console_agent_routing off) still transfers every handoff to LiveChat', async () => {
  expect(transferred('ws-1')).toBe(true);
});

test('console routing on + an accepting agent on the team: no LiveChat transfer; queue timeout falls back once', async () => {
  const { setConfig } = await import('../../src/config/store.js');
  const { runConsoleQueueFallback } = await import('../../src/pipeline/index.js');
  await setConfig('PH', 'console_agent_routing', true, 'test');
  const conn = await db();
  // Accepting but at capacity (max 0) → the chat waits unassigned in the console queue.
  await conn.query(`UPDATE team_agents SET status='accepting', max_concurrent_chats=0 WHERE name='ben'`);
  const id = await handoffChat('ws-2');
  expect(transferred('ws-2')).toBe(false);
  const h = (await conn.query<{ payload: { routedTo: string } }>(`SELECT payload FROM handoff_audit WHERE conversation_id=$1 ORDER BY id DESC LIMIT 1`, [id])).rows[0]!;
  expect(h.payload.routedTo).toBe('console');

  expect(await runConsoleQueueFallback('PH')).toBe(0); // not waited long enough yet
  await conn.query(`UPDATE handoff_audit SET created_at = NOW() - INTERVAL '10 minutes' WHERE conversation_id=$1`, [id]);
  expect(await runConsoleQueueFallback('PH')).toBe(1);
  expect(transferred('ws-2')).toBe(true);
  expect(await runConsoleQueueFallback('PH')).toBe(0); // only once
});

test('console routing on but nobody on the team accepting: the handoff still goes to LiveChat', async () => {
  const conn = await db();
  await conn.query(`UPDATE team_agents SET status='not_accepting'`);
  const id = await handoffChat('ws-3');
  expect(transferred('ws-3')).toBe(true);
  const h = (await conn.query<{ payload: { routedTo: string } }>(`SELECT payload FROM handoff_audit WHERE conversation_id=$1 ORDER BY id DESC LIMIT 1`, [id])).rows[0]!;
  expect(h.payload.routedTo).toBe('livechat');
});

// ReqAI TKT-1013 (owner 2026-11-12): Auto FRT — Active → one welcome in the
// assigned agent's name; Not active (default) → nothing. The greeting never
// counts as the agent's own reply (missed-chat timer still runs).
test('Auto FRT: Not active → no greeting; Active → one welcome in the agent\'s name, once; no 25-second requeue, no Fast Reply chip; the bot still takes back an unanswered chat', async () => {
  const { setConfig } = await import('../../src/config/store.js');
  const { runQueueDrainForAgent } = await import('../../src/pipeline/index.js');
  const { sendAutoFrtGreeting } = await import('../../src/admin/auto-frt.js');
  const { takeMissedAssignments } = await import('../../src/admin/team.js');
  const conn = await db();
  const benId = (await conn.query<{ id: number }>(`SELECT id FROM team_agents WHERE name='ben'`)).rows[0]!.id;
  const agentMsgs = async (id: number) => (await conn.query<{ text: string; auto_sent: boolean; sent_via: string; author_name: string }>(
    `SELECT text, auto_sent, sent_via, author_name FROM messages WHERE conversation_id=$1 AND role='agent' ORDER BY id`, [id])).rows;

  // ben on the brand's team (team_agent_groups — the setup above predates that table).
  await conn.query(`INSERT INTO team_agent_groups (agent_id, group_id) SELECT $1, assigned_team_group_id FROM brands WHERE id=$2 ON CONFLICT DO NOTHING`, [benId, brandId]);
  // Not active (default): assigned from the queue, no greeting.
  await conn.query(`UPDATE team_agents SET status='accepting', max_concurrent_chats=0 WHERE name='ben'`);
  const off = await handoffChat('ws-frt-off');
  await conn.query(`UPDATE team_agents SET max_concurrent_chats=5 WHERE name='ben'`);
  await runQueueDrainForAgent(benId);
  expect((await conn.query<{ a: number | null }>('SELECT assigned_agent_id a FROM conversations WHERE id=$1', [off])).rows[0]!.a).toBe(benId);
  expect(await agentMsgs(off)).toEqual([]);

  // Active: the queued chat gets one welcome in ben's name.
  await setConfig('PH', 'auto_frt_enabled', true, 'test');
  await conn.query(`UPDATE team_agents SET max_concurrent_chats=0 WHERE name='ben'`);
  const on = await handoffChat('ws-frt-on');
  await conn.query(`UPDATE team_agents SET max_concurrent_chats=5 WHERE name='ben'`);
  await runQueueDrainForAgent(benId);
  let msgs = await agentMsgs(on);
  expect(msgs).toHaveLength(1);
  expect(msgs[0]!.text).toMatch(/This is ben|Ako po si ben/);
  expect(msgs[0]!.auto_sent).toBe(true);
  expect(msgs[0]!.sent_via).toMatch(/:auto-frt$/);
  expect(msgs[0]!.author_name).toBe('ben');
  // Once per chat.
  expect(await sendAutoFrtGreeting(on, benId, 'en')).toBe(false);
  expect(await agentMsgs(on)).toHaveLength(1);
  // Owner 2026-11-12: with Auto FRT Active the welcome counts for the missed-chat
  // check (no "returned to the queue … hasn't replied in 25 seconds") and ends the
  // Fast Reply greeting chips; Not active (no welcome) → both as before.
  const cr = await import('../../src/admin/canned-responses.js');
  await cr.createCannedResponse('PH', { title: 'frt_hi', variants: [{ lang: 'en', text: 'Hi! I will be assisting you from here.' }], fastReplyEvents: ['handoff', 'transfer'] }, { id: null, user: 't' });
  expect((await cr.fastRepliesFor('PH', on)).replies).toEqual([]);
  expect((await cr.fastRepliesFor('PH', off)).replies.map((r) => r.title)).toContain('frt_hi');
  await conn.query(`UPDATE conversations SET assigned_at = NOW() - INTERVAL '10 minutes' WHERE id IN ($1, $2)`, [on, off]);
  const missed = (await takeMissedAssignments(60_000)).map((x) => x.conversationId);
  expect(missed).not.toContain(on);
  expect(missed).toContain(off);
  // An agent who never writes after the welcome: the bot still takes the chat back (auto-resume ignores the welcome).
  const { runHumanIdleResume } = await import('../../src/pipeline/index.js');
  await conn.query(`UPDATE conversations SET ai_paused_at = NOW() - INTERVAL '30 minutes', created_at = NOW() - INTERVAL '40 minutes' WHERE id=$1`, [on]);
  await conn.query(`UPDATE messages SET created_at = NOW() - INTERVAL '30 minutes' WHERE conversation_id=$1`, [on]);
  await conn.query(`UPDATE handoff_audit SET created_at = NOW() - INTERVAL '30 minutes' WHERE conversation_id=$1`, [on]);
  await runHumanIdleResume('PH', 10);
  expect((await conn.query<{ p: boolean }>('SELECT ai_paused p FROM conversations WHERE id=$1', [on])).rows[0]!.p).toBe(false);
  await setConfig('PH', 'auto_frt_enabled', false, 'test');
}, 90_000);

// Owner 2026-11-13 (chat #151127): a risk escalation is greeted by Auto FRT too.
test('Auto FRT: a risk escalation (responsible gambling) also gets the welcome', async () => {
  const { setConfig } = await import('../../src/config/store.js');
  const { sendAutoFrtGreeting } = await import('../../src/admin/auto-frt.js');
  const conn = await db();
  const benId = (await conn.query<{ id: number }>(`SELECT id FROM team_agents WHERE name='ben'`)).rows[0]!.id;
  await conn.query(`UPDATE team_agents SET status='accepting', max_concurrent_chats=0 WHERE name='ben'`);
  const id = await handoffChat('ws-frt-risk');
  await conn.query(`UPDATE handoff_audit SET risk_category='responsible_gambling', reason='risk:responsible_gambling' WHERE conversation_id=$1`, [id]);
  await conn.query(`UPDATE conversations SET assigned_agent_id=$2, assigned_at=NOW() WHERE id=$1`, [id, benId]);
  await setConfig('PH', 'auto_frt_enabled', true, 'test');
  expect(await sendAutoFrtGreeting(id, benId, 'tl')).toBe(true);
  const msgs = (await conn.query<{ sent_via: string }>(`SELECT sent_via FROM messages WHERE conversation_id=$1 AND role='agent'`, [id])).rows;
  expect(msgs.map((m) => m.sent_via)).toEqual([expect.stringMatching(/:auto-frt$/)]);
  await setConfig('PH', 'auto_frt_enabled', false, 'test');
  await conn.query(`UPDATE team_agents SET max_concurrent_chats=5 WHERE name='ben'`);
}, 60_000);
