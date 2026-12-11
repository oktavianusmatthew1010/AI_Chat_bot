import { afterAll, beforeAll, expect, test } from 'vitest';
import http from 'node:http';

process.env.NODE_ENV = 'test';
process.env.DATABASE_URL = ''; // pglite in-memory for test. MUST be '' not `delete` —
// dotenv/config (imported inside config/env.ts) re-populates a DELETED key from .env
// the moment anything first imports env.ts, silently undoing the isolation and
// hitting production. An empty string survives: dotenv only fills in ABSENT keys.

const { runMigrations } = await import('../../src/db/migrate.js');
const { reconcileMarketsToDb } = await import('../../src/config/markets.js');
const { db } = await import('../../src/db/pool.js');
const { setConfig, _clearConfigCacheForTest } = await import('../../src/config/store.js');
const { sendTestAlert, sendAlert } = await import('../../src/lib/alerts.js');

// Tiny webhook receiver that records the JSON bodies it gets.
const received: any[] = [];
let server: http.Server;
const PORT = 4090;

beforeAll(async () => {
  await runMigrations();
  await reconcileMarketsToDb();
  server = http.createServer((req, res) => {
    let body = '';
    req.on('data', (c) => (body += c));
    req.on('end', () => { try { received.push(JSON.parse(body)); } catch { received.push(body); } res.writeHead(200); res.end('{}'); });
  });
  await new Promise<void>((r) => server.listen(PORT, '127.0.0.1', r));
});
afterAll(async () => {
  await new Promise<void>((r) => server.close(() => r()));
  await (await db()).close();
});

test('test alert posts to the configured Lark webhook', async () => {
  await setConfig('PH', 'alert_lark_webhook', `http://127.0.0.1:${PORT}/hook`, 'test');
  _clearConfigCacheForTest();
  received.length = 0;
  const r = await sendTestAlert('PH');
  expect(r.configured).toBe(true);
  expect(r.results.find((x) => x.name === 'lark')?.ok).toBe(true);
  expect(received.length).toBe(1);
  expect(received[0].msg_type).toBe('text');
  expect(String(received[0].content.text)).toContain('Test alert');
});

test('sendAlert is gated on alerts_enabled', async () => {
  // enabled defaults to false → must NOT post.
  await setConfig('PH', 'alerts_enabled', false, 'test');
  _clearConfigCacheForTest();
  received.length = 0;
  await sendAlert('PH', 'should not send', 'k1', 0);
  expect(received.length).toBe(0);

  // enabled true → posts.
  await setConfig('PH', 'alerts_enabled', true, 'test');
  _clearConfigCacheForTest();
  await sendAlert('PH', 'now it sends', 'k2', 0);
  expect(received.length).toBe(1);
});

test('sendAlert rate-limits duplicate keys', async () => {
  await setConfig('PH', 'alerts_enabled', true, 'test');
  _clearConfigCacheForTest();
  received.length = 0;
  await sendAlert('PH', 'first', 'dupe', 60_000);
  await sendAlert('PH', 'second (suppressed)', 'dupe', 60_000);
  expect(received.length).toBe(1);
});
