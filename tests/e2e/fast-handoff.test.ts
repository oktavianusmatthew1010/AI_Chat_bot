// AI → CS transfer speed (owner 2026-10-18: >5 s before the chat reached an
// agent hurt FRT). A bare "live agent" hands off at once — no burst wait, no
// LLM before the transfer — and the AI summary lands on the handoff row after.
import { afterAll, beforeAll, expect, test } from 'vitest';

process.env.NODE_ENV = 'test'; // mock LLM + mock BO + mock LiveChat
process.env.AICS_ALLOW_EMPTY_AUDIT = '1';
process.env.DATABASE_URL = ''; // pglite in-memory — '' not delete (see admin.test.ts)

const { runMigrations } = await import('../../src/db/migrate.js');
const { reconcileMarketsToDb } = await import('../../src/config/markets.js');
const { db } = await import('../../src/db/pool.js');
const { simulateReply, clearSandbox } = await import('../../src/pipeline/simulate.js');

const { subscribe } = await import('../../src/admin/agent-events.js');
const { companyTeamHasAcceptingAgent } = await import('../../src/admin/team.js');
let acceptingAgentId: number;
let unsubscribe: (() => void) | undefined;
beforeAll(async () => {
  await runMigrations();
  await reconcileMarketsToDb();
  const conn = await db();
  const { rows: [group] } = await conn.query<{ id: number; market_id: number }>(
    `INSERT INTO team_groups (market_id, name) SELECT id, 'Handoff QA' FROM markets WHERE code='PH' RETURNING id, market_id`,
  );
  await conn.query(
    `INSERT INTO brands (market_id, code, name, assigned_team_group_id)
     VALUES ($1, 'handoff-qa-bayph', 'BayPH', $2)`, [group!.market_id, group!.id],
  );
  const { rows: [agent] } = await conn.query<{ id: number }>(
    `INSERT INTO team_agents (market_id, name, status) VALUES ($1, 'Handoff QA agent', 'accepting') RETURNING id`, [group!.market_id],
  );
  acceptingAgentId = agent!.id;
  await conn.query('INSERT INTO team_agent_groups (agent_id, group_id) VALUES ($1, $2)', [acceptingAgentId, group!.id]);
});
afterAll(async () => { unsubscribe?.(); await (await db()).close(); });

const say = (sid: string, text: string) => simulateReply('PH', text, 'auto', 'BayPH', null, sid);
const convOf = async (sid: string) => (await (await db()).query<{ id: number; ai_paused: boolean }>(
  `SELECT id, ai_paused FROM conversations WHERE livechat_chat_id LIKE $1 ORDER BY id DESC LIMIT 1`, [`%${sid}%`])).rows[0]!;
const lastHandoff = async (id: number) => (await (await db()).query<{ reason: string; risk_category: string | null; summary: string | null; payload: Record<string, unknown> }>(
  `SELECT reason, risk_category, summary, payload FROM handoff_audit WHERE conversation_id = $1 ORDER BY id DESC LIMIT 1`, [id])).rows[0];
const stages = async (id: number) => (await (await db()).query<{ stage: string }>(`SELECT stage FROM llm_calls WHERE conversation_id = $1 ORDER BY id`, [id])).rows.map((r) => r.stage);

test('an accepting agent must be online for the button and for handoff', async () => {
  const sid = 'fh-presence';
  expect(await companyTeamHasAcceptingAgent('PH', 'BayPH')).toBe(false);
  const offlineReply = await say(sid, 'live agent');
  const conv = await convOf(sid);
  expect(offlineReply.reply).toMatch(/isn.t available|tidak tersedia/i);
  expect(offlineReply.humanShortcut).toBeNull();
  expect(conv.ai_paused).toBe(false);
  expect(await lastHandoff(conv.id)).toBeUndefined();
  const aiReply = await say(sid, 'hello');
  expect(aiReply.reply).toBeTruthy();
  expect(aiReply.paused).toBe(false);

  unsubscribe = subscribe(acceptingAgentId, () => {});
  expect(await companyTeamHasAcceptingAgent('PH', 'BayPH')).toBe(true);
  const fileReply = await simulateReply('PH', '', 'auto', 'BayPH', null, 'fh-file-online', false, {
    filename: 'demo.pdf', mime: 'application/pdf', dataUri: 'data:application/pdf;base64,JVBERi0=',
  });
  expect(fileReply.humanShortcut).toMatch(/Continue to human/i);
  const onlineReply = await say(sid, 'live agent');
  expect(onlineReply.action).toBe('handoff');
  expect((await convOf(sid)).ai_paused).toBe(true);
  expect(await lastHandoff(conv.id)).toMatchObject({ reason: 'customer-requested-human' });
}, 30_000);

test('bare "live agent": handed off within the turn, before any classify call; summary written after', async () => {
  unsubscribe ??= subscribe(acceptingAgentId, () => {});
  const sid = 'fh-1';
  await clearSandbox('PH', 'BayPH', sid);
  await say(sid, 'hello');
  const c0 = await convOf(sid);
  const before = (await stages(c0.id)).length;
  const t0 = Date.now();
  await say(sid, 'live agent');
  expect(Date.now() - t0).toBeLessThan(1500); // no 1.5 s burst wait
  const c = await convOf(sid);
  expect(c.ai_paused).toBe(true);
  const h = await lastHandoff(c.id);
  expect(h).toMatchObject({ reason: 'customer-requested-human', risk_category: null });
  expect(h!.summary).toBeTruthy(); // filled in after the transfer
  expect(h!.payload).toHaveProperty('nextStep');
  const turn = (await stages(c.id)).slice(before);
  // Fast path: the first LLM call of the turn is the post-transfer summary — no
  // translate / intent / risk judge ran before the handoff. (The 'intent' after
  // it is the sandbox harness's own read-out, simulate.ts, not the pipeline.)
  expect(turn[0]).toBe('summary');
  expect(turn).not.toContain('risk_judge');
}, 30_000);

test('a short request with a risk word still goes through the RISK GATE', async () => {
  const sid = 'fh-2';
  await clearSandbox('PH', 'BayPH', sid);
  await say(sid, 'hello');
  await say(sid, 'live agent, I will report you to PAGCOR');
  const h = await lastHandoff((await convOf(sid)).id);
  expect(h?.risk_category).toBeTruthy();
}, 30_000);

test('a long message asking for an agent goes the full way (still handed off)', async () => {
  unsubscribe ??= subscribe(acceptingAgentId, () => {});
  const sid = 'fh-3';
  await clearSandbox('PH', 'BayPH', sid);
  await say(sid, 'hello');
  const c0 = await convOf(sid);
  const before = (await stages(c0.id)).length;
  await say(sid, 'my deposit from this morning is still missing and I want to talk to a live agent now please');
  const c = await convOf(sid);
  expect(c.ai_paused).toBe(true);
  expect((await stages(c.id)).slice(before)).toContain('intent');
}, 30_000);

// Owner 2026-10-19: a longer human request hands off as soon as the RISK GATE
// clears (not after intent / emotion / context too), with no burst wait, and
// the ack goes out alongside the transfer — still before the queue message.
test('longer human request: handed off on the risk verdict; ack before the queue position', async () => {
  unsubscribe ??= subscribe(acceptingAgentId, () => {});
  const sid = 'fh-4';
  await clearSandbox('PH', 'BayPH', sid);
  await say(sid, 'hello');
  await say(sid, 'I want to talk to a real person about my account please');
  const c = await convOf(sid);
  expect(c.ai_paused).toBe(true);
  expect(await lastHandoff(c.id)).toMatchObject({ reason: 'customer-requested-human', risk_category: null });
  const bots = (await (await db()).query<{ text: string }>(
    `SELECT text FROM messages WHERE conversation_id = $1 AND role = 'bot' ORDER BY created_at, id`, [c.id])).rows.map((r) => r.text);
  const ack = bots.findIndex((t) => /connect you with a teammate/i.test(t));
  const queue = bots.findIndex((t) => /in line/i.test(t));
  expect(ack).toBeGreaterThan(-1);
  if (queue > -1) expect(queue).toBeGreaterThan(ack);
}, 30_000);

test('longer human request with a risk word → still the risk escalation', async () => {
  const sid = 'fh-5';
  await clearSandbox('PH', 'BayPH', sid);
  await say(sid, 'hello');
  await say(sid, 'I want to talk to a real person right now or I will report you to PAGCOR');
  expect((await lastHandoff((await convOf(sid)).id))?.risk_category).toBeTruthy();
}, 30_000);

// Owner 2026-10-19 ("this delay also when I access as agent"): a customer
// message in a chat assigned to an agent is pushed to that agent's console
// at once, instead of waiting for the 3 s chat / 10 s list poll.
test('customer message in an assigned chat → "message" pushed to that agent', async () => {
  const { subscribe } = await import('../../src/admin/agent-events.js');
  const sid = 'fh-6';
  await clearSandbox('PH', 'BayPH', sid);
  await say(sid, 'hello');
  const conn = await db();
  const c = await convOf(sid);
  const agent = (await conn.query<{ id: number }>(`INSERT INTO team_agents (market_id, name) SELECT id, 'Push Tester' FROM markets WHERE code='PH' RETURNING id`)).rows[0]!.id;
  await conn.query(`UPDATE conversations SET assigned_agent_id = $1, ai_paused = TRUE WHERE id = $2`, [agent, c.id]);
  const got: Array<{ type: string; conversationId: number }> = [];
  const off = subscribe(agent, (e) => got.push(e));
  await say(sid, 'are you there?');
  off();
  expect(got).toContainEqual(expect.objectContaining({ type: 'message', conversationId: c.id }));
}, 30_000);
