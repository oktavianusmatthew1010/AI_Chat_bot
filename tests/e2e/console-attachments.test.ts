import { afterAll, beforeAll, expect, test } from 'vitest';
import type { FastifyInstance } from 'fastify';

process.env.NODE_ENV = 'test';
process.env.PORT = '3042';
process.env.LIVECHAT_WEBHOOK_SECRET_PH = 'attach-secret';
process.env.LIVECHAT_API_BASE_TEST = 'http://127.0.0.1:4062/v3.6';
process.env.AICS_ALLOW_EMPTY_AUDIT = '1';
process.env.DATABASE_URL = ''; // pglite in-memory — '' not delete (see loss-complaint-slothack.test.ts)

const { startMockLiveChat } = await import('../../scripts/simulate-livechat-server.js');
const { buildServer } = await import('../../src/server.js');
const { runMigrations } = await import('../../src/db/migrate.js');
const { reconcileMarketsToDb } = await import('../../src/config/markets.js');
const { db } = await import('../../src/db/pool.js');
const { flushQueue } = await import('../../src/queue/index.js');
const { attachmentBytes, conversationDetail } = await import('../../src/admin/reports.js');

let server: FastifyInstance;
let mock: Awaited<ReturnType<typeof startMockLiveChat>>;

beforeAll(async () => {
  await runMigrations();
  await reconcileMarketsToDb();
  mock = await startMockLiveChat(4062);
  server = await buildServer();
  await server.listen({ port: 3042, host: '127.0.0.1' });
});
afterAll(async () => {
  await server?.close();
  await mock?.app?.close();
  await (await db()).close();
});

async function sendEvent(chatId: string, event: Record<string, unknown>): Promise<void> {
  await fetch('http://127.0.0.1:3042/livechat/webhook/PH', {
    method: 'POST', headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ webhook_id: 'wh', secret_key: 'attach-secret', action: 'incoming_event', organization_id: 'o',
      payload: { chat_id: chatId, thread_id: chatId + '-t', event: { author_id: 'cust', created_at: new Date().toISOString(), visibility: 'all', ...event } } }),
  });
  await flushQueue();
}

test('a PDF-only customer message is stored for the agent and answered with the received-file card', async () => {
  await sendEvent('att-1', { id: 'att-1-e1', type: 'file', url: 'https://cdn.files-text.com/x/receipt.pdf', name: 'receipt.pdf', content_type: 'application/pdf' });
  const conn = await db();
  const convId = (await conn.query<{ id: number }>(`SELECT id FROM conversations WHERE livechat_chat_id='att-1'`)).rows[0]!.id;
  const detail = await conversationDetail('PH', convId);
  const cust = detail!.messages.filter((m) => m.role === 'customer');
  expect(cust).toHaveLength(1);
  expect(cust[0]!.attachments).toEqual([{ type: 'application/pdf', url: 'https://cdn.files-text.com/x/receipt.pdf', filename: 'receipt.pdf' }]);
  // No AI answer — only the "received your PDF" card with End chat | Continue to human.
  expect(detail!.messages.filter((m) => m.role === 'bot').map((m) => m.text)).toEqual(["We've received your PDF file. 📄 What issue can I help you with?"]);
  const card = mock.recorded.find((r) => r.action === 'send_event' && (r.body as { chat_id: string }).chat_id === 'att-1'
    && (r.body as { event: { type: string } }).event.type === 'rich_message');
  const buttons = (card!.body as { event: { elements: Array<{ buttons: Array<{ text: string; postback_id: string }> }> } }).event.elements[0]!.buttons;
  expect(buttons.map((x) => x.text)).toEqual(['End chat', 'Continue to human']);
  expect(buttons[1]!.postback_id).toMatch(/^talk_to_human:\d+$/);
});

test('inline images are served as bytes by the attachment route, scoped to their conversation', async () => {
  const conn = await db();
  const convId = (await conn.query<{ id: number }>(`SELECT id FROM conversations WHERE livechat_chat_id='att-1'`)).rows[0]!.id;
  const png = Buffer.from('fake-png');
  const msgId = (await conn.query<{ id: number }>(
    `INSERT INTO messages (conversation_id, livechat_event_id, role, text, sent_via, attachment_meta)
     VALUES ($1, 'att-inline', 'customer', '', 'livechat', $2::jsonb) RETURNING id`,
    [convId, JSON.stringify([{ type: 'image/png', url: `data:image/png;base64,${png.toString('base64')}` }])],
  )).rows[0]!.id;
  const got = await attachmentBytes(convId, msgId, 0);
  expect(got?.mime).toBe('image/png');
  expect(got?.bytes.equals(png)).toBe(true);
  expect(await attachmentBytes(convId + 999, msgId, 0)).toBeNull(); // wrong conversation
});

test('an agent can send an image to a LiveChat customer; type and size are guarded', async () => {
  const { sendAgentAttachmentToConversation } = await import('../../src/admin/conversation-reply.js');
  await sendEvent('att-2', { id: 'att-2-e1', type: 'message', text: 'hello' });
  const conn = await db();
  const convId = (await conn.query<{ id: number }>(`SELECT id FROM conversations WHERE livechat_chat_id='att-2'`)).rows[0]!.id;
  const png = Buffer.from('fake-png-bytes');

  expect(await sendAgentAttachmentToConversation('PH', convId, { bytes: png, mime: 'application/pdf', filename: 'x.pdf' }, 'agent1'))
    .toMatchObject({ ok: false, code: 400 });
  expect(await sendAgentAttachmentToConversation('PH', convId, { bytes: Buffer.alloc(10 * 1024 * 1024 + 1), mime: 'image/png', filename: 'big.png' }, 'agent1'))
    .toMatchObject({ ok: false, code: 400 });

  expect(await sendAgentAttachmentToConversation('PH', convId, { bytes: png, mime: 'image/png', filename: 'proof.png' }, 'agent1')).toEqual({ ok: true });
  expect(mock.recorded.some((r) => r.action === 'upload_file')).toBe(true);
  const fileEvent = mock.recorded.find((r) => r.action === 'send_event' && (r.body as { chat_id: string; event: { type: string } }).chat_id === 'att-2' && (r.body as { event: { type: string } }).event.type === 'file');
  expect(fileEvent).toBeTruthy();
  const row = (await conn.query<{ role: string; author_name: string; attachment_meta: Array<{ filename: string }> }>(
    `SELECT role, author_name, attachment_meta FROM messages WHERE conversation_id=$1 AND role='agent' ORDER BY id DESC LIMIT 1`, [convId],
  )).rows[0]!;
  expect(row).toMatchObject({ role: 'agent', author_name: 'agent1' });
  expect(row.attachment_meta[0]!.filename).toBe('proof.png');
  expect((await conn.query<{ ai_paused: boolean }>(`SELECT ai_paused FROM conversations WHERE id=$1`, [convId])).rows[0]!.ai_paused).toBe(true);
});

test('a message a human typed in LiveChat\'s own UI is recorded as an agent message and pauses the AI', async () => {
  const { isLiveChatAgentAuthor } = await import('../../src/connectors/livechat/rtm.js');
  expect(isLiveChatAgentAuthor('jane.agent@96ghq.com')).toBe(true);
  expect(isLiveChatAgentAuthor('7f3c1c2e-4b1a-4c9e-9d2a-0c1b2a3d4e5f')).toBe(false); // LiveChat customer ids are UUIDs
  expect(isLiveChatAgentAuthor(undefined)).toBe(false);

  const { recordLiveChatAgentMessage } = await import('../../src/pipeline/index.js');
  await sendEvent('att-3', { id: 'att-3-e1', type: 'message', text: 'i need help' });
  const conn = await db();
  const convId = (await conn.query<{ id: number }>(`SELECT id FROM conversations WHERE livechat_chat_id='att-3'`)).rows[0]!.id;
  await conn.query(`UPDATE conversations SET ai_paused = FALSE WHERE id=$1`, [convId]);
  const base = { livechat_chat_id: 'att-3', livechat_thread_id: 't', author_id: 'jane.agent@96ghq.com', created_at: new Date().toISOString() };
  await recordLiveChatAgentMessage({ ...base, livechat_event_id: 'att-3-agent', text: 'Hi po, this is Jane', visibility: 'all' });
  await recordLiveChatAgentMessage({ ...base, livechat_event_id: 'att-3-note', text: 'internal note', visibility: 'agents' });
  const rows = (await conn.query<{ role: string; text: string; author_name: string }>(
    `SELECT role, text, author_name FROM messages WHERE conversation_id=$1 AND livechat_event_id IN ('att-3-agent','att-3-note')`, [convId],
  )).rows;
  expect(rows).toEqual([{ role: 'agent', text: 'Hi po, this is Jane', author_name: 'jane.agent@96ghq.com' }]);
  expect((await conn.query<{ ai_paused: boolean }>(`SELECT ai_paused FROM conversations WHERE id=$1`, [convId])).rows[0]!.ai_paused).toBe(true);
});

test('an echo of the bot\'s own already-stored message never pauses the AI', async () => {
  const { recordLiveChatAgentMessage } = await import('../../src/pipeline/index.js');
  const conn = await db();
  await sendEvent('att-4', { id: 'att-4-e1', type: 'message', text: 'hello' });
  const convId = (await conn.query<{ id: number }>(`SELECT id FROM conversations WHERE livechat_chat_id='att-4'`)).rows[0]!.id;
  await conn.query(`INSERT INTO messages (conversation_id, livechat_event_id, role, text, sent_via, auto_sent) VALUES ($1, 'att-4-bot', 'bot', 'Hi!', 'livechat', true)`, [convId]);
  await conn.query(`UPDATE conversations SET ai_paused = FALSE WHERE id=$1`, [convId]);
  await recordLiveChatAgentMessage({ livechat_chat_id: 'att-4', livechat_thread_id: 't', livechat_event_id: 'att-4-bot', author_id: 'bot@x.com', text: 'Hi!', created_at: new Date().toISOString(), visibility: 'all' });
  expect((await conn.query<{ ai_paused: boolean }>(`SELECT ai_paused FROM conversations WHERE id=$1`, [convId])).rows[0]!.ai_paused).toBe(false);
});

test('an agent can send a PDF; a fake PDF or other file type is rejected', async () => {
  const { sendAgentAttachmentToConversation } = await import('../../src/admin/conversation-reply.js');
  await sendEvent('att-5', { id: 'att-5-e1', type: 'message', text: 'send me the terms' });
  const conn = await db();
  const convId = (await conn.query<{ id: number }>(`SELECT id FROM conversations WHERE livechat_chat_id='att-5'`)).rows[0]!.id;
  const pdf = Buffer.from('%PDF-1.4\n%fake minimal pdf\n');
  expect(await sendAgentAttachmentToConversation('PH', convId, { bytes: Buffer.from('<html>'), mime: 'application/pdf', filename: 'x.pdf' }, 'agent1'))
    .toMatchObject({ ok: false, code: 400 });
  expect(await sendAgentAttachmentToConversation('PH', convId, { bytes: pdf, mime: 'application/x-msdownload', filename: 'x.exe' }, 'agent1'))
    .toMatchObject({ ok: false, code: 400 });
  expect(await sendAgentAttachmentToConversation('PH', convId, { bytes: pdf, mime: 'application/pdf', filename: 'terms.pdf' }, 'agent1')).toEqual({ ok: true });
  const row = (await conn.query<{ attachment_meta: Array<{ type: string; filename: string }> }>(
    `SELECT attachment_meta FROM messages WHERE conversation_id=$1 AND role='agent' ORDER BY id DESC LIMIT 1`, [convId],
  )).rows[0]!;
  expect(row.attachment_meta[0]).toMatchObject({ type: 'application/pdf', filename: 'terms.pdf' });
});

test('a Telegram PDF document is picked up as a file for the agent; other documents are not', async () => {
  const { normalizeTelegramUpdate } = await import('../../src/connectors/telegram/normalize.js');
  const base = { message_id: 7, chat: { id: 55, type: 'private' }, date: 1_700_000_000 };
  const pdf = normalizeTelegramUpdate({ update_id: 1, message: { ...base, document: { file_id: 'F1', file_unique_id: 'u', file_name: 'bank-slip.pdf', mime_type: 'application/pdf' } } });
  expect(pdf?.files).toEqual([{ type: 'application/pdf', url: 'telegram-file:F1', filename: 'bank-slip.pdf' }]);
  expect(pdf?.attachments).toBeUndefined();
  expect(normalizeTelegramUpdate({ update_id: 2, message: { ...base, document: { file_id: 'F2', file_unique_id: 'u', file_name: 'x.zip', mime_type: 'application/zip' } } })).toBeNull();
});

test('the attachment route opens real PDFs inline and downloads anything else', async () => {
  const { attachmentRendersInline } = await import('../../src/admin/reports.js');
  expect(attachmentRendersInline('application/pdf', Buffer.from('%PDF-1.7\n...'))).toBe(true);
  expect(attachmentRendersInline('application/pdf', Buffer.from('<html><script>'))).toBe(false); // mislabelled
  expect(attachmentRendersInline('image/png', Buffer.from('x'))).toBe(true);
  expect(attachmentRendersInline('image/svg+xml', Buffer.from('<svg'))).toBe(false);
  expect(attachmentRendersInline('text/html', Buffer.from('%PDF-'))).toBe(false);
});
