import { afterAll, beforeAll, expect, test } from 'vitest';
import type { FastifyInstance } from 'fastify';
import http from 'node:http';

process.env.NODE_ENV = 'test';
process.env.PORT = '3014';
process.env.DATABASE_URL = ''; // pglite in-memory for test — see tests/e2e/ai-pipeline.test.ts
process.env.AICS_ALLOW_EMPTY_AUDIT = '1';
process.env.TELEGRAM_BOT_TOKEN = 'test-bot-token';
process.env.TELEGRAM_WEBHOOK_SECRET = 'test-webhook-secret';
process.env.TELEGRAM_API_BASE_TEST = 'http://127.0.0.1:4044';

const { buildServer } = await import('../../src/server.js');
const { runMigrations } = await import('../../src/db/migrate.js');
const { reconcileMarketsToDb } = await import('../../src/config/markets.js');
const { db } = await import('../../src/db/pool.js');
const { flushQueue } = await import('../../src/queue/index.js');
const { conversationDetail, attachmentBytes } = await import('../../src/admin/reports.js');

// Telegram stand-in: getFile maps a file_id to a path, /file/bot<token>/<path>
// serves the bytes. REAL is a genuine PDF header; FAKE is HTML named .pdf.
const FILES: Record<string, Buffer> = { REAL: Buffer.from('%PDF-1.7\n1 0 obj\n'), FAKE: Buffer.from('<html><script>x</script>') };
let mockServer: http.Server;
const calls: Array<{ action: string; body: any }> = [];
let server: FastifyInstance;

beforeAll(async () => {
  await runMigrations();
  await reconcileMarketsToDb();
  mockServer = await new Promise<http.Server>((resolve) => {
    const srv = http.createServer((req, res) => {
      let raw = '';
      req.on('data', (c) => (raw += c));
      req.on('end', () => {
        const url = req.url ?? '';
        if (url.startsWith('/file/')) {
          const bytes = FILES[url.split('/').pop()!];
          res.writeHead(bytes ? 200 : 404, { 'content-type': 'application/octet-stream' });
          return res.end(bytes ?? '');
        }
        const action = url.split('/').pop();
        const body = raw ? JSON.parse(raw) : {};
        calls.push({ action: action ?? '', body });
        res.writeHead(200, { 'content-type': 'application/json' });
        if (action === 'getFile') return res.end(JSON.stringify({ ok: true, result: { file_id: body.file_id, file_unique_id: 'u', file_path: body.file_id } }));
        res.end(JSON.stringify({ ok: true, result: { message_id: 1, chat: { id: body.chat_id } } }));
      });
    });
    srv.listen(4044, '127.0.0.1', () => resolve(srv));
  });
  server = await buildServer();
  await server.listen({ port: 3014, host: '127.0.0.1' });
});
afterAll(async () => {
  await server?.close();
  await new Promise((r) => mockServer?.close(r));
  await (await db()).close();
});

async function sendDocument(chatId: number, fileId: string, caption?: string): Promise<void> {
  await fetch('http://127.0.0.1:3014/telegram/webhook', {
    method: 'POST', headers: { 'content-type': 'application/json', 'x-telegram-bot-api-secret-token': 'test-webhook-secret' },
    body: JSON.stringify({ update_id: chatId, message: { message_id: 1, from: { id: chatId }, chat: { id: chatId, type: 'private' }, date: Math.floor(Date.now() / 1000),
      ...(caption ? { caption } : {}), document: { file_id: fileId, file_unique_id: 'u', file_name: 'slip.pdf', mime_type: 'application/pdf' } } }),
  });
  await flushQueue();
}

test('a customer PDF on Telegram is stored (no bot token in the url) and readable by the agent', async () => {
  await sendDocument(901, 'REAL');
  const conn = await db();
  const conv = (await conn.query<{ id: number }>(`SELECT id FROM conversations WHERE livechat_chat_id LIKE 'telegram:%901'`)).rows[0]!;
  const row = (await conn.query<{ id: number; attachment_meta: Array<{ type: string; url: string; filename: string }> }>(
    `SELECT id, attachment_meta FROM messages WHERE conversation_id=$1 AND role='customer'`, [conv.id])).rows[0]!;
  expect(row.attachment_meta[0]).toMatchObject({ type: 'application/pdf', filename: 'slip.pdf' });
  expect(row.attachment_meta[0]!.url.startsWith('data:application/pdf;base64,')).toBe(true);
  expect(JSON.stringify(row.attachment_meta)).not.toContain('test-bot-token');
  const detail = await conversationDetail('PH', conv.id);
  expect(detail!.messages[0]!.attachments).toEqual([{ type: 'application/pdf', url: `/admin/api/markets/PH/conversation/${conv.id}/attachment/${row.id}/0`, filename: 'slip.pdf' }]);
  const got = await attachmentBytes(conv.id, row.id, 0);
  expect(got?.mime).toBe('application/pdf');
  expect(got?.bytes.equals(FILES.REAL!)).toBe(true);
});

test('a file that only claims to be a PDF is dropped; a caption alongside it is kept', async () => {
  await sendDocument(902, 'FAKE');
  await sendDocument(903, 'FAKE', 'here is my slip');
  const conn = await db();
  const count = async (k: string) => (await conn.query<{ n: string }>(
    `SELECT count(*) n FROM messages m JOIN conversations c ON c.id=m.conversation_id WHERE c.livechat_chat_id LIKE $1 AND m.role='customer'`, [`telegram:%${k}`])).rows[0]!.n;
  expect(Number(await count('902'))).toBe(0);
  const kept = (await conn.query<{ text: string; attachment_meta: unknown }>(
    `SELECT m.text, m.attachment_meta FROM messages m JOIN conversations c ON c.id=m.conversation_id WHERE c.livechat_chat_id LIKE 'telegram:%903' AND m.role='customer'`)).rows[0]!;
  expect(kept).toEqual({ text: 'here is my slip', attachment_meta: null });
});

test('the customer gets the received-file card with inline buttons, and "Continue to human" hands off', async () => {
  calls.length = 0;
  await sendDocument(904, 'REAL');
  const card = calls.find((c) => c.action === 'sendMessage' && c.body.reply_markup?.inline_keyboard);
  expect(card?.body.text).toBe("We've received your PDF file. 📄 What issue can I help you with?");
  const buttons = card!.body.reply_markup.inline_keyboard[0] as Array<{ text: string; callback_data: string }>;
  expect(buttons.map((b) => b.text)).toEqual(['End chat', 'Continue to human']);

  const human = buttons.find((b) => b.text === 'Continue to human')!;
  await fetch('http://127.0.0.1:3014/telegram/webhook', {
    method: 'POST', headers: { 'content-type': 'application/json', 'x-telegram-bot-api-secret-token': 'test-webhook-secret' },
    body: JSON.stringify({ update_id: 9040, callback_query: { id: 'cq1', from: { id: 904 }, message: { message_id: 2, chat: { id: 904, type: 'private' }, date: 0 }, data: human.callback_data } }),
  });
  await flushQueue();
  const conn = await db();
  const conv = (await conn.query<{ id: number; ai_paused: boolean }>(`SELECT id, ai_paused FROM conversations WHERE livechat_chat_id LIKE 'telegram:%904'`)).rows[0]!;
  expect(conv.ai_paused).toBe(true);
  const h = (await conn.query<{ reason: string }>(`SELECT reason FROM handoff_audit WHERE conversation_id=$1`, [conv.id])).rows;
  expect(h.map((x) => x.reason)).toContain('customer-requested-human');
});
