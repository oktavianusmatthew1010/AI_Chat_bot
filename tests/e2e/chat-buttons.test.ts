// Settings → "Tombol di chat" (owner 2026-12-14): End Chat toggle, Live Agent
// "only when asked", topic-related suggestions, and the idle auto-close message.
import { afterAll, beforeAll, expect, test } from 'vitest';
import type { FastifyInstance } from 'fastify';

process.env.NODE_ENV = 'test';
process.env.PORT = '3042';
process.env.LIVECHAT_WEBHOOK_SECRET_PH = 'chat-buttons-secret';
process.env.LIVECHAT_API_BASE_TEST = 'http://127.0.0.1:4062/v3.6';
process.env.AICS_ALLOW_EMPTY_AUDIT = '1';
process.env.DATABASE_URL = ''; // pglite in-memory

const { startMockLiveChat } = await import('../../scripts/simulate-livechat-server.js');
const { buildServer } = await import('../../src/server.js');
const { runMigrations } = await import('../../src/db/migrate.js');
const { reconcileMarketsToDb } = await import('../../src/config/markets.js');
const { db } = await import('../../src/db/pool.js');
const { flushQueue } = await import('../../src/queue/index.js');
const { setConfig } = await import('../../src/config/store.js');
const { clearQuickMenuCache } = await import('../../src/lib/quick-menu-store.js');

let server: FastifyInstance;
let mock: Awaited<ReturnType<typeof startMockLiveChat>>;
const BASE = 'http://127.0.0.1:3042';

beforeAll(async () => {
  await runMigrations();
  await reconcileMarketsToDb();
  const conn = await db();
  const marketId = (await conn.query<{ id: number }>("SELECT id FROM markets WHERE code='PH'")).rows[0]!.id;
  await conn.query(
    `INSERT INTO sop_chunks (market_id, intent, lang, company, heading, chunk_text, embedding, source_file, category)
     VALUES ($1, NULL, 'en', NULL, 'LOSS COMPLAINT — SLOTHACK/DAILY FREE — ENG', 'Sorry you lost. Try SlotHack or Daily Free, po.', '[]', 'manual:test', 'template')`,
    [marketId],
  );
  mock = await startMockLiveChat(4062);
  server = await buildServer();
  await server.listen({ port: 3042, host: '127.0.0.1' });
});
afterAll(async () => {
  await server?.close();
  await mock?.app?.close();
  await (await db()).close();
});

async function post(body: unknown): Promise<void> {
  await fetch(`${BASE}/livechat/webhook/PH`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) });
  await flushQueue();
}
const sendText = (text: string, chatId: string, eventId: string) => post({
  webhook_id: 'wh', secret_key: 'chat-buttons-secret', action: 'incoming_event', organization_id: 'o',
  payload: { chat_id: chatId, thread_id: chatId + '-t', event: { id: eventId, type: 'message', author_id: 'c@x', created_at: new Date().toISOString(), text, visibility: 'all' } },
});
type Btn = { text: string; postback_id: string };
function cards(chatId: string): Btn[][] {
  return mock.recorded
    .filter((r) => r.action === 'send_event')
    .map((r) => r.body as { chat_id: string; event: { type: string; elements?: Array<{ buttons: Btn[] }> } })
    .filter((b) => b.chat_id === chatId && b.event.type === 'rich_message'
      && b.event.elements?.[0]?.buttons.some((x) => /^(close_chat|talk_to_human):/.test(x.postback_id)))
    .map((b) => b.event.elements![0]!.buttons);
}
async function chat(chatId: string): Promise<void> {
  for (const [i, t] of ['i keep losing', 'i always lose', 'i lost again', 'i just lost 500'].entries()) await sendText(t, chatId, `${chatId}-e${i}`);
}

// No agent is online in this harness, so "Yes, Live Agent" is never offered
// (customerLiveSupportAvailable) — with End Chat off the card would be empty.
test('End Chat off + Live Agent "always" but nobody online → no empty card is sent', async () => {
  await setConfig('PH', 'end_chat_button', false, 'test');
  await setConfig('PH', 'live_agent_button_mode', 'always', 'test');
  await chat('btn-1');
  expect(cards('btn-1')).toEqual([]);
  const conn = await db();
  expect((await conn.query(`SELECT 1 FROM conversations WHERE livechat_chat_id = 'btn-1' AND shortcut_card IS NOT NULL`)).rowCount).toBe(0);
});

test('End Chat off + Live Agent "on_request" + nobody asked → no card at all', async () => {
  await setConfig('PH', 'end_chat_button', false, 'test');
  await setConfig('PH', 'live_agent_button_mode', 'on_request', 'test');
  await chat('btn-2');
  expect(cards('btn-2')).toEqual([]);
});

test('End Chat on + Live Agent "on_request" → only "No, close chat" while nobody asked for a human', async () => {
  await setConfig('PH', 'end_chat_button', true, 'test');
  await setConfig('PH', 'live_agent_button_mode', 'on_request', 'test');
  await chat('btn-3');
  const all = cards('btn-3');
  expect(all.length).toBeGreaterThan(0);
  for (const b of all) expect(b.map((x) => x.text)).toEqual(['No, close chat']);
});

test('web widget: a close-only card still comes back as a card (not folded into the reply)', async () => {
  await setConfig('PH', 'end_chat_button', true, 'test');
  await setConfig('PH', 'live_agent_button_mode', 'on_request', 'test');
  const { simulateReply } = await import('../../src/pipeline/simulate.js');
  let hit: Awaited<ReturnType<typeof simulateReply>> | null = null;
  for (const t of ['i keep losing', 'i always lose', 'i lost again', 'i just lost 500']) {
    const r = await simulateReply('PH', t, 'auto', null, null, 'sim-btn');
    if (r.humanShortcutClose) { hit = r; break; }
  }
  expect(hit).toBeTruthy();
  expect(hit!.humanShortcut).toBeNull();
  expect(hit!.humanShortcutClose).toBe('No, close chat');
  expect(hit!.reply).not.toContain('Is there anything else');
});

test('/chatbot/menu: "related" mode returns only the asked topic\'s questions', async () => {
  const conn = await db();
  const marketId = (await conn.query<{ id: number }>("SELECT id FROM markets WHERE code='PH'")).rows[0]!.id;
  const tree = [
    { label: 'Deposit', subs: [
      { label: 'Cara Deposit', text: 'Bagaimana cara deposit?' },
      { label: 'Minimal Deposit', text: 'Berapa minimal deposit?' },
      { label: 'Deposit Belum Masuk', text: 'Deposit saya belum masuk.' },
    ] },
    { label: 'Withdraw', subs: [{ label: 'Cara Withdraw', text: 'Bagaimana cara withdraw?' }] },
    { label: 'Bantuan', subs: [{ label: 'Live Agent', text: 'I want to talk to a live agent' }] },
  ];
  await conn.query(`INSERT INTO quick_menus (market_id, company_id, tree) VALUES ($1, NULL, $2::jsonb)`, [marketId, JSON.stringify(tree)]);
  clearQuickMenuCache();
  await setConfig('PH', 'suggestion_mode', 'related', 'test');
  await setConfig('PH', 'suggestion_count', 2, 'test');
  const r = await (await fetch(`${BASE}/chatbot/menu?market=PH&q=${encodeURIComponent('kak depositnya gimana caranya')}`)).json() as {
    buttons: { suggestionMode: string; suggestionCount: number; liveAgentMode: string }; suggestions: { related: boolean; items: Array<{ label: string }> }; menu: Array<{ label: string }>;
  };
  expect(r.buttons).toMatchObject({ suggestionMode: 'related', suggestionCount: 2, liveAgentMode: 'on_request' });
  expect(r.suggestions.related).toBe(true);
  expect(r.suggestions.items).toHaveLength(2);
  for (const i of r.suggestions.items) expect(['Cara Deposit', 'Minimal Deposit', 'Deposit Belum Masuk']).toContain(i.label);
  // on_request keeps live-agent questions out of the menu
  expect(r.menu.map((n) => n.label)).not.toContain('Bantuan');
});

test('widget idle auto-close sends the configured message and stores it', async () => {
  const { simulateReply, sandboxKey } = await import('../../src/pipeline/simulate.js');
  const session = 'idle-close-session';
  await simulateReply('PH', 'i keep losing', 'auto', null, null, session);
  const conn = await db();
  const key = sandboxKey('PH', null, session);
  const conv = (await conn.query<{ id: number }>(`SELECT id FROM conversations WHERE livechat_chat_id = $1`, [key])).rows[0]!;
  await conn.query(`UPDATE messages SET created_at = NOW() - INTERVAL '2 hours' WHERE conversation_id = $1`, [conv.id]);
  const idle = (action: string) => fetch(`${BASE}/chatbot/idle`, { method: 'POST', headers: { 'content-type': 'text/plain' },
    body: JSON.stringify({ market: 'PH', sessionId: session, action }) }).then((x) => x.json() as Promise<{ recorded: boolean; closeText?: string }>);
  expect((await idle('nudge')).recorded).toBe(true);
  await conn.query(`UPDATE messages SET created_at = NOW() - INTERVAL '1 hour' WHERE conversation_id = $1 AND sent_via = 'widget-idle'`, [conv.id]);
  await setConfig('PH', 'idle_close_message', 'Chat ditutup karena tidak ada respons. Silakan hubungi kami kembali.', 'test');
  const closed = await idle('close');
  expect(closed.recorded).toBe(true);
  expect(closed.closeText).toBe('Chat ditutup karena tidak ada respons. Silakan hubungi kami kembali.');
  const row = (await conn.query<{ state: string; close_reason: string }>(`SELECT state, close_reason FROM conversations WHERE id = $1`, [conv.id])).rows[0]!;
  expect(row).toEqual({ state: 'closed', close_reason: 'idle_closed' });
  const last = (await conn.query<{ role: string; text: string }>(`SELECT role, text FROM messages WHERE conversation_id = $1 ORDER BY id DESC LIMIT 1`, [conv.id])).rows[0]!;
  expect(last).toEqual({ role: 'bot', text: 'Chat ditutup karena tidak ada respons. Silakan hubungi kami kembali.' });
});
