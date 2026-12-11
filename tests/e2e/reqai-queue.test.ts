// ReqAI auto-fix queue (docs/reqai-auto-fix.md): sync → queue → one claim at a
// time → finish; pause stops claims; re-opened tickets come back.
import { afterAll, beforeAll, expect, test } from 'vitest';

process.env.NODE_ENV = 'test';
process.env.AICS_ALLOW_EMPTY_AUDIT = '1';
process.env.DATABASE_URL = ''; // pglite in-memory — '' not delete (see admin.test.ts)
process.env.REQAI_LOGIN_EMAIL = ''; // never the real ReqAI from a test ('' survives dotenv)
process.env.REQAI_LOGIN_PASSWORD = '';

const { runMigrations } = await import('../../src/db/migrate.js');
const { reconcileMarketsToDb } = await import('../../src/config/markets.js');
const { db } = await import('../../src/db/pool.js');
const q = await import('../../src/admin/reqai-sync.js');

beforeAll(async () => { await runMigrations(); await reconcileMarketsToDb(); });
afterAll(async () => { await (await db()).close(); });

const ME = 'u_1785741820779', PROG = 'Chat Bot AI CS Platform';
const t = (id: string, extra: Record<string, unknown> = {}) => ({ id, code: id.toUpperCase(), title: `#8${id.slice(-4)}`, description: `<p>Chat ID: #8${id.slice(-4)}</p><p>Brand: YESPH</p>`, status: 'Open', projectTitle: PROG, assigneeId: ME, createdAt: '2026-10-30T01:00:00Z', ...extra });

test('without the list endpoint the sync does nothing', async () => {
  expect(await q.syncReqAiTickets()).toMatchObject({ capability: 'off', queued: 0 });
});

test('sync queues only in-scope tickets once; claim takes one at a time; finish records the outcome', async () => {
  const list = [t('tk_0001'), t('tk_0002'), t('tk_0003', { status: 'Resolved' }), t('tk_0004', { projectTitle: 'Other' }), t('tk_0005', { assigneeId: 'u_x' })];
  const fetchList = async () => ({ ok: true as const, data: list });
  expect(await q.syncReqAiTickets(fetchList)).toMatchObject({ capability: 'live', seen: 5, inScope: 2, queued: 2 });
  expect(await q.syncReqAiTickets(fetchList)).toMatchObject({ queued: 0 }); // seen again → not queued twice
  const first = await q.claimNextReqAiTicket();
  expect(first).toMatchObject({ id: 'tk_0001', state: 'working', chatId: 80001, brand: 'YESPH' });
  expect(await q.claimNextReqAiTicket()).toBeNull(); // one at a time
  expect(await q.finishReqAiTicket('tk_0001', 'resolved', { version: '1.44.999', commitSha: 'abc123', note: 'fixed' })).toBe(true);
  await q.setReqAiPaused(true, 'test');
  expect(await q.claimNextReqAiTicket()).toBeNull(); // paused
  await q.setReqAiPaused(false, 'test');
  expect((await q.claimNextReqAiTicket())?.id).toBe('tk_0002');
  await q.finishReqAiTicket('tk_0002', 'needs_human', { note: 'risk gate' });
  // tk_0001 re-opened in ReqAI after we resolved it → back in the queue
  await new Promise((r) => setTimeout(r, 20));
  const reopened = [t('tk_0001', { updatedAt: new Date(Date.now() + 1000).toISOString() })];
  expect(await q.syncReqAiTickets(async () => ({ ok: true as const, data: reopened }))).toMatchObject({ requeued: 1 });
  const rows = await q.reqAiQueue();
  expect(rows.find((r) => r.id === 'tk_0001')).toMatchObject({ state: 'queued', note: 'Re-opened in ReqAI' });
  expect(rows.find((r) => r.id === 'tk_0002')).toMatchObject({ state: 'needs_human', note: 'risk gate' });
});

test('a queued ticket already Resolved / Closed in ReqAI leaves the queue and is never claimed', async () => {
  await q.syncReqAiTickets(async () => ({ ok: true as const, data: [t('tk_0101'), t('tk_0102')] }));
  const after = [t('tk_0101', { status: 'Resolved' }), t('tk_0102')];
  expect(await q.syncReqAiTickets(async () => ({ ok: true as const, data: after }))).toMatchObject({ dropped: 1 });
  expect((await q.reqAiQueue()).find((r) => r.id === 'tk_0101')).toMatchObject({ state: 'resolved', reqaiStatus: 'Resolved', note: 'Already Resolved in ReqAI — not worked again' });
  const claimed: string[] = [];
  for (let c = await q.claimNextReqAiTicket(); c; c = await q.claimNextReqAiTicket()) { claimed.push(c.id); await q.finishReqAiTicket(c.id, 'resolved', {}); }
  expect(claimed).not.toContain('tk_0101');
  expect(claimed).toContain('tk_0102');
});
