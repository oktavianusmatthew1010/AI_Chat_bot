import { afterAll, beforeAll, expect, test } from 'vitest';

process.env.NODE_ENV = 'test';
process.env.AICS_ALLOW_EMPTY_AUDIT = '1';
process.env.DATABASE_URL = ''; // pglite in-memory — see deescalation.test.ts for why '' and not delete.

const { runMigrations } = await import('../../src/db/migrate.js');
const { reconcileMarketsToDb } = await import('../../src/config/markets.js');
const { db } = await import('../../src/db/pool.js');
const { subscribe } = await import('../../src/admin/agent-events.js');
const { sweepAgentActivity, agentBoard, recordHeartbeat, idleReferenceMs, isIdleCounting } = await import('../../src/admin/agent-activity.js');

// Owner request 2026-10-12: idle is based on whole-computer activity, and only
// counts while ACCEPTING CHATS — NOT ACCEPTING (break) / OFF DUTY never idle.

let agentId = 0;
let unsub: () => void = () => {};
const minsAgo = (m: number) => new Date(Date.now() - m * 60_000).toISOString();

beforeAll(async () => {
  await runMigrations();
  await reconcileMarketsToDb();
  const conn = await db();
  const marketId = (await conn.query<{ id: number }>("SELECT id FROM markets WHERE code='PH'")).rows[0]!.id;
  agentId = (await conn.query<{ id: number }>(
    "INSERT INTO team_agents (market_id, name, status) VALUES ($1, 'Idle Test', 'accepting') RETURNING id", [marketId])).rows[0]!.id;
  unsub = subscribe(agentId, () => {}); // dashboard open → online
  await sweepAgentActivity('PH'); // first sweep only seeds presence
});
afterAll(async () => { unsub(); await (await db()).close(); });

async function setState(o: { status?: string; lastActiveMinAgo?: number; statusMinAgo?: number }): Promise<void> {
  const conn = await db();
  if (o.status) await conn.query('UPDATE team_agents SET status = $2 WHERE id = $1', [agentId, o.status]);
  if (o.lastActiveMinAgo != null) await conn.query('UPDATE team_agents SET last_active_at = $2 WHERE id = $1', [agentId, minsAgo(o.lastActiveMinAgo)]);
  if (o.statusMinAgo != null) await conn.query('UPDATE agent_status_log SET at = $2 WHERE id = (SELECT max(id) FROM agent_status_log WHERE agent_id = $1)', [agentId, minsAgo(o.statusMinAgo)]);
}
async function events(): Promise<Array<{ event: string; detail: Record<string, unknown> }>> {
  return (await (await db()).query<{ event: string; detail: Record<string, unknown> }>(
    'SELECT event, detail FROM agent_activity_log WHERE agent_id = $1 ORDER BY id', [agentId])).rows;
}
const row = async () => (await agentBoard('PH')).agents.find((a) => a.agentId === agentId)!;

test('pure helpers: only ACCEPTING counts; idle measured from the later of activity and status change', () => {
  expect(isIdleCounting('accepting')).toBe(true);
  expect(isIdleCounting('not_accepting')).toBe(false);
  expect(isIdleCounting('off_duty')).toBe(false);
  expect(idleReferenceMs('2026-10-12T00:00:00Z', '2026-10-12T00:10:00Z')).toBe(Date.parse('2026-10-12T00:10:00Z'));
  expect(idleReferenceMs('2026-10-12T00:20:00Z', '2026-10-12T00:10:00Z')).toBe(Date.parse('2026-10-12T00:20:00Z'));
  expect(idleReferenceMs(null, null)).toBeNull();
});

test('ACCEPTING with no activity past the threshold → idle alert', async () => {
  await setState({ lastActiveMinAgo: 10, statusMinAgo: 60 });
  await sweepAgentActivity('PH');
  expect((await events()).filter((e) => e.event === 'idle_start')).toHaveLength(1);
  const r = await row();
  expect(r.idle).toBe(true);
  expect(r.idleMinutes).toBeGreaterThanOrEqual(9);
});

test('switching to NOT ACCEPTING (break) ends idle and stops counting', async () => {
  await setState({ status: 'not_accepting' });
  await sweepAgentActivity('PH');
  const ev = await events();
  expect(ev.at(-1)).toMatchObject({ event: 'idle_end', detail: { reason: 'status', status: 'not_accepting' } });
  const idleSince = (await (await db()).query<{ s: Date | null }>('SELECT idle_since s FROM team_agents WHERE id=$1', [agentId])).rows[0]!.s;
  expect(idleSince).toBeNull();
  // A long break never raises a new idle alert.
  await setState({ lastActiveMinAgo: 90, statusMinAgo: 80 });
  await sweepAgentActivity('PH');
  expect((await events()).filter((e) => e.event === 'idle_start')).toHaveLength(1);
  const r = await row();
  expect(r).toMatchObject({ idle: false, idlePaused: true, idleMinutes: null });
});

test('OFF DUTY is never idle either', async () => {
  await setState({ status: 'off_duty', lastActiveMinAgo: 120, statusMinAgo: 100 });
  await sweepAgentActivity('PH');
  expect((await events()).filter((e) => e.event === 'idle_start')).toHaveLength(1);
  expect((await row()).idle).toBe(false);
});

test('back to ACCEPTING after a break → timer restarts from the status change, no instant alert', async () => {
  await setState({ status: 'accepting', lastActiveMinAgo: 120 }); // last input was before the break
  await sweepAgentActivity('PH');
  expect((await events()).filter((e) => e.event === 'idle_start')).toHaveLength(1);
  const r = await row();
  expect(r).toMatchObject({ idle: false, idlePaused: false, idleMinutes: 0 });
});

test('heartbeat reports whole-computer activity → board shows the source, input ends idle', async () => {
  await recordHeartbeat(agentId, { visible: false, lastInputAt: new Date().toISOString(), source: 'system' });
  expect((await row()).activitySource).toBe('system');
  await recordHeartbeat(agentId, { visible: true, lastInputAt: new Date().toISOString() });
  expect((await row()).activitySource).toBe('page');
});

test('board says WHY an agent is on dashboard-only detection (not allowed / blocked / browser)', async () => {
  for (const d of ['prompt', 'denied', 'unsupported'] as const) {
    await recordHeartbeat(agentId, { visible: true, lastInputAt: new Date().toISOString(), source: 'page', detect: d });
    const r = await row();
    expect(r.activitySource).toBe('page');
    expect(r.detectState).toBe(d);
  }
  await recordHeartbeat(agentId, { visible: true, lastInputAt: new Date().toISOString(), source: 'system', detect: 'granted' });
  expect(await row()).toMatchObject({ activitySource: 'system', detectState: 'granted' });
});
