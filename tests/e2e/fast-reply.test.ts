// Fast Reply (owner request 2026-10-18; LiveChat's "suggested responses"): a
// canned response ticked for an event is offered above the reply box while the
// chat is with a human and no agent has replied since that event.
import { afterAll, beforeAll, expect, test } from 'vitest';

process.env.NODE_ENV = 'test';
process.env.AICS_ALLOW_EMPTY_AUDIT = '1';
process.env.DATABASE_URL = ''; // pglite in-memory — '' not delete (see admin.test.ts)

const { runMigrations } = await import('../../src/db/migrate.js');
const { reconcileMarketsToDb } = await import('../../src/config/markets.js');
const { db } = await import('../../src/db/pool.js');
const cr = await import('../../src/admin/canned-responses.js');

beforeAll(async () => { await runMigrations(); await reconcileMarketsToDb(); });
afterAll(async () => { await (await db()).close(); });

const conv = async (chat: string, paused = true) => (await (await db()).query<{ id: number }>(
  `INSERT INTO conversations (market_id, livechat_chat_id, state, ai_paused) SELECT id, $1, 'open', $2 FROM markets WHERE code='PH' RETURNING id`, [chat, paused])).rows[0]!.id;
const handoff = (id: number, ago: string) => db().then((c) => c.query(`INSERT INTO handoff_audit (conversation_id, reason, created_at) VALUES ($1, 'test', NOW() - $2::interval)`, [id, ago]));
const say = (id: number, role: string, ago: string) => db().then((c) => c.query(
  `INSERT INTO messages (conversation_id, livechat_event_id, role, text, created_at) VALUES ($1, $2, $3, 'x', NOW() - $4::interval)`, [id, `fr-${id}-${role}-${ago}-${Math.random()}`, role, ago]));

test('events are saved, validated, and listed on the response', async () => {
  const a = await cr.createCannedResponse('PH', { title: 'Hi_LPK', variants: [{ lang: 'en', text: 'Hello, I am here to help.' }, { lang: 'tl', text: 'Hello po, narito po ako.' }], fastReplyEvents: ['transfer', 'handoff'] }, { id: null, user: 't' });
  expect(a.fastReplyEvents).toEqual(['handoff', 'transfer']);
  await cr.createCannedResponse('PH', { title: 'transfer_only', variants: [{ lang: 'en', text: 'Sorry for the wait — I have your chat now.' }], fastReplyEvents: ['transfer'] }, { id: null, user: 't' });
  await cr.createCannedResponse('PH', { title: 'plain', variants: [{ lang: 'en', text: 'Not a fast reply' }] }, { id: null, user: 't' });
  await cr.createCannedResponse('PH', { title: 'other_brand', company: 'NoSuchBrand', variants: [{ lang: 'en', text: 'Other brand' }], fastReplyEvents: ['handoff'] }, { id: null, user: 't' });
  await expect(cr.createCannedResponse('PH', { title: 'bad', variants: [{ lang: 'en', text: 'x' }], fastReplyEvents: ['idle'] }, { id: null, user: 't' })).rejects.toThrow(/unknown Fast Reply event/);
  const off = await cr.updateCannedResponse('PH', a.id, { title: 'Hi_LPK' }, { id: null, user: 't' });
  expect(off?.fastReplyEvents).toEqual(['handoff', 'transfer']); // an edit without the field keeps it
});

test('handoff → the handoff fast replies; gone once an agent replies', async () => {
  const id = await conv('fr-1');
  await say(id, 'customer', '3 minutes');
  await handoff(id, '2 minutes');
  const r = await cr.fastRepliesFor('PH', id);
  expect(r.event).toBe('handoff');
  expect(r.replies.map((x) => x.title)).toEqual(['Hi_LPK']); // not plain, not transfer-only, not another brand's
  expect(r.replies[0]!.variants.map((v) => v.lang)).toEqual(['en', 'tl']);
  await say(id, 'agent', '1 minute');
  expect(await cr.fastRepliesFor('PH', id)).toEqual({ event: null, replies: [] });
});

test('missed chat after the handoff → transfer replies, until the new agent answers', async () => {
  const id = await conv('fr-2');
  const conn = await db();
  await handoff(id, '5 minutes');
  const ag = (await conn.query<{ id: number }>(`INSERT INTO team_agents (market_id, name) SELECT id, 'Missy' FROM markets WHERE code='PH' RETURNING id`)).rows[0]!.id;
  await conn.query(`INSERT INTO agent_missed_log (agent_id, conversation_id, at) VALUES ($1, $2, NOW() - INTERVAL '1 minute')`, [ag, id]);
  const r = await cr.fastRepliesFor('PH', id);
  expect(r.event).toBe('transfer');
  expect(r.replies.map((x) => x.title).sort()).toEqual(['Hi_LPK', 'transfer_only']);
  await say(id, 'agent', '10 seconds');
  expect((await cr.fastRepliesFor('PH', id)).event).toBeNull();
});

test('nothing while the AI has the chat, or once it has ended', async () => {
  const bot = await conv('fr-3', false);
  await handoff(bot, '1 minute');
  expect((await cr.fastRepliesFor('PH', bot)).event).toBeNull();
  const ended = await conv('fr-4');
  await handoff(ended, '1 minute');
  await (await db()).query(`UPDATE conversations SET state = 'closed' WHERE id = $1`, [ended]);
  expect((await cr.fastRepliesFor('PH', ended)).event).toBeNull();
});
