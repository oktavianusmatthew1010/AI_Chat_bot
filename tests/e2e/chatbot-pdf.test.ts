import { afterAll, beforeAll, expect, test } from 'vitest';
import type { FastifyInstance } from 'fastify';

process.env.NODE_ENV = 'test';
process.env.PORT = '3015';
process.env.DATABASE_URL = ''; // pglite in-memory for test — see tests/e2e/ai-pipeline.test.ts
process.env.AICS_ALLOW_EMPTY_AUDIT = '1';

const { buildServer } = await import('../../src/server.js');
const { runMigrations } = await import('../../src/db/migrate.js');
const { reconcileMarketsToDb } = await import('../../src/config/markets.js');
const { db } = await import('../../src/db/pool.js');
const { conversationDetail, attachmentBytes } = await import('../../src/admin/reports.js');

let server: FastifyInstance;
beforeAll(async () => {
  await runMigrations();
  await reconcileMarketsToDb();
  server = await buildServer();
});
afterAll(async () => {
  await server?.close();
  await (await db()).close();
});

async function upload(sessionId: string, bytes: Buffer, text = ''): Promise<{ status: number; json: any }> {
  const fd = new FormData();
  fd.append('market', 'PH');
  fd.append('sessionId', sessionId);
  fd.append('text', text);
  fd.append('locked', 'true');
  fd.append('file', new Blob([bytes], { type: 'application/pdf' }), 'slip.pdf');
  const req = new Request('http://x/chatbot/simulate', { method: 'POST', body: fd });
  const res = await server.inject({ method: 'POST', url: '/chatbot/simulate', headers: Object.fromEntries(req.headers), payload: Buffer.from(await req.arrayBuffer()) });
  return { status: res.statusCode, json: res.json() };
}

test('the web chatbot accepts a customer PDF and the agent can read it', async () => {
  const pdf = Buffer.from('%PDF-1.7\n1 0 obj\n');
  const r = await upload('pdfsess1', pdf);
  expect(r.status).toBe(200);
  // Acknowledged with the received-file card: no free-text reply, just the card.
  expect(r.json.result.reply).toBe('');
  expect(r.json.result.humanShortcutTitle).toBe("We've received your PDF file. 📄 What issue can I help you with?");
  expect(r.json.result.humanShortcutClose).toBe('End chat');
  expect(r.json.result.humanShortcut).toBe('Continue to human');
  const conn = await db();
  const conv = (await conn.query<{ id: number }>(`SELECT id FROM conversations WHERE livechat_chat_id LIKE '%pdfsess1%'`)).rows[0]!;
  const row = (await conn.query<{ id: number }>(`SELECT id FROM messages WHERE conversation_id=$1 AND role='customer'`, [conv.id])).rows[0]!;
  const detail = await conversationDetail('PH', conv.id);
  expect(detail!.messages.find((m) => m.role === 'customer')!.attachments).toEqual([{ type: 'application/pdf', url: `/admin/api/markets/PH/conversation/${conv.id}/attachment/${row.id}/0`, filename: 'slip.pdf' }]);
  const got = await attachmentBytes(conv.id, row.id, 0);
  expect(got?.mime).toBe('application/pdf');
  expect(got?.bytes.equals(pdf)).toBe(true);
});

test('a file that is not really a PDF is rejected', async () => {
  const r = await upload('pdfsess2', Buffer.from('<html><script>x</script>'));
  expect(r.status).toBe(400);
  expect(r.json.reason).toMatch(/PDF/);
});

async function say(sessionId: string, text: string): Promise<any> {
  const res = await server.inject({ method: 'POST', url: '/chatbot/simulate', payload: { market: 'PH', sessionId, text, locked: true } });
  return res.json();
}

test('tapping "Continue to human" on the card hands the chat to a human', async () => {
  await upload('pdfsess3', Buffer.from('%PDF-1.4\n'));
  await say('pdfsess3', 'Continue to human');
  const conn = await db();
  const conv = (await conn.query<{ id: number; ai_paused: boolean }>(`SELECT id, ai_paused FROM conversations WHERE livechat_chat_id LIKE '%pdfsess3%'`)).rows[0]!;
  expect(conv.ai_paused).toBe(true);
  const h = (await conn.query<{ reason: string }>(`SELECT reason FROM handoff_audit WHERE conversation_id=$1`, [conv.id])).rows;
  expect(h.map((x) => x.reason)).toContain('customer-requested-human');
});

test('tapping "End chat" on the card closes the chat with the goodbye', async () => {
  await upload('pdfsess4', Buffer.from('%PDF-1.4\n'));
  const r = await say('pdfsess4', 'End chat');
  expect(r.result.reply).toContain('Thank you for chatting with us');
  const conn = await db();
  const conv = (await conn.query<{ state: string }>(`SELECT state FROM conversations WHERE livechat_chat_id LIKE '%pdfsess4%'`)).rows[0]!;
  expect(conv.state).toBe('closed');
});
