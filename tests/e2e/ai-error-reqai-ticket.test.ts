// ReqAI TKT-1023 (owner 2026-11-12): "Mark AI error" → a ReqAI ticket, when
// the setting ai_error_reqai_ticket is Active. A local fake ReqAI records the
// POST /api/external/tickets calls — nothing reaches the real ReqAI.
import { afterAll, beforeAll, expect, test } from 'vitest';
import http from 'node:http';

const PORT = 4093;
process.env.NODE_ENV = 'test';
process.env.DATABASE_URL = ''; // pglite in-memory ('' not delete — see alerts.test.ts)
process.env.REQAI_BASE_URL = `http://127.0.0.1:${PORT}`;
process.env.REQAI_SECRET = 'test-secret';
process.env.REQAI_REPORTER_EMAIL = 'reporter@test.local';
process.env.DEPLOY_NOTIFY_URL = `http://127.0.0.1:${PORT}/notify`; // the old error-report webhook → the fake (404), never the real one

const { runMigrations } = await import('../../src/db/migrate.js');
const { reconcileMarketsToDb } = await import('../../src/config/markets.js');
const { db } = await import('../../src/db/pool.js');
const { setConfig, _clearConfigCacheForTest } = await import('../../src/config/store.js');
const { setAiReview } = await import('../../src/admin/ai-review.js');

const calls: Array<{ secret: string | undefined; body: any }> = [];
let failNext = false;
let n = 0;
let server: http.Server;

beforeAll(async () => {
  await runMigrations();
  await reconcileMarketsToDb();
  server = http.createServer((req, res) => {
    let body = '';
    req.on('data', (c) => (body += c));
    req.on('end', () => {
      if (req.method !== 'POST' || req.url !== '/api/external/tickets') { res.writeHead(404); res.end('{}'); return; }
      const j = JSON.parse(body);
      calls.push({ secret: req.headers['x-reqai-secret'] as string | undefined, body: j });
      if (failNext) { failNext = false; res.writeHead(500, { 'content-type': 'application/json' }); res.end(JSON.stringify({ error: 'boom' })); return; }
      n += 1;
      res.writeHead(201, { 'content-type': 'application/json' });
      res.end(JSON.stringify({ ticket: { id: `tk_test${n}`, code: `TKT-9${String(n).padStart(3, '0')}`, url: `https://reqai.test/helpdesk/tk_test${n}`, status: 'Open', externalId: j.externalId }, duplicate: false }));
    });
  });
  await new Promise<void>((r) => server.listen(PORT, '127.0.0.1', r));
});
afterAll(async () => {
  await new Promise<void>((r) => server.close(() => r()));
  await (await db()).close();
});

async function conv(chat: string): Promise<number> {
  const conn = await db();
  const mid = (await conn.query<{ id: number }>("SELECT id FROM markets WHERE code='PH'")).rows[0]!.id;
  return (await conn.query<{ id: number }>('INSERT INTO conversations (market_id, livechat_chat_id) VALUES ($1, $2) RETURNING id', [mid, chat])).rows[0]!.id;
}
const mark = (id: number, issue = 'The AI asked for a deposit receipt for a withdrawal.') => setAiReview('PH', id,
  { verdict: 'error', category: 'misread', issue, improvement: 'Recognise "wedro" as withdrawal.', note: 'Check the withdrawal in the BO.' },
  { userId: 1, name: 'Leader Ana' }, `https://admin.test/?chat=${id}`);

test('Not active (default): an AI-error mark creates no ReqAI ticket', async () => {
  const id = await conv('aierr-off');
  const r = await mark(id);
  expect(calls).toHaveLength(0);
  expect(r?.reqaiTicket?.status).toBe('off');
});

test('Active: one ticket in the leaders\' format, once per chat; a ReqAI error is kept as failed and saving again retries', async () => {
  await setConfig('PH', 'ai_error_reqai_ticket', true, 'test');
  _clearConfigCacheForTest();
  const id = await conv('aierr-on');
  const r = await mark(id);
  expect(calls).toHaveLength(1);
  const c = calls[0]!;
  expect(c.secret).toBe('test-secret');
  expect(c.body).toMatchObject({ requestId: 'r_c9b8d6a027431207afc7', reporterEmail: 'reporter@test.local', title: `#${id}`, type: 'improvement', priority: 'medium', externalId: `aics-ai-error-PH-${id}` });
  expect(c.body.description).toContain(`Chat ID: #${id}`);
  expect(c.body.description).toContain('Issue Identified:\nThe AI asked for a deposit receipt for a withdrawal.');
  expect(c.body.description).toContain('Requested Improvement:\nRecognise "wedro" as withdrawal.');
  expect(c.body.description).toContain('Expected Result (English):');
  expect(c.body.description).toContain('by Leader Ana');
  expect(r?.reqaiTicket).toMatchObject({ status: 'created', code: 'TKT-9001', url: 'https://reqai.test/helpdesk/tk_test1' });

  // Edited and saved again → still that one ticket.
  const again = await mark(id, 'Edited issue text.');
  expect(calls).toHaveLength(1);
  expect(again?.reqaiTicket?.code).toBe('TKT-9001');

  // ReqAI refuses → 'failed', the mark is kept; saving again creates it.
  const id2 = await conv('aierr-fail');
  failNext = true;
  const f = await mark(id2);
  expect(f?.verdict).toBe('error');
  expect(f?.reqaiTicket?.status).toBe('failed');
  const ok = await mark(id2);
  expect(ok?.reqaiTicket).toMatchObject({ status: 'created', code: 'TKT-9002' });
  expect(calls).toHaveLength(3);

  // "Not an error" never creates a ticket.
  const id3 = await conv('aierr-ok');
  await setAiReview('PH', id3, { verdict: 'not_error' }, { userId: 1, name: 'Leader Ana' }, null);
  expect(calls).toHaveLength(3);
  await setConfig('PH', 'ai_error_reqai_ticket', false, 'test');
  _clearConfigCacheForTest();
});
