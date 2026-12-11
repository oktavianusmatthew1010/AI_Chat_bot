import { afterAll, beforeAll, expect, test } from 'vitest';

process.env.NODE_ENV = 'test';
process.env.AICS_ALLOW_EMPTY_AUDIT = '1';
process.env.DATABASE_URL = ''; // pglite in-memory — '' not delete (see loss-complaint-slothack.test.ts)

const { runMigrations } = await import('../../src/db/migrate.js');
const { reconcileMarketsToDb } = await import('../../src/config/markets.js');
const { db } = await import('../../src/db/pool.js');
const { translateMessages } = await import('../../src/admin/translate.js');

let convId = 0, otherConv = 0;
const ids: Record<string, number> = {};

beforeAll(async () => {
  await runMigrations();
  await reconcileMarketsToDb();
  const conn = await db();
  const mk = async (chat: string) => (await conn.query<{ id: number }>(
    `INSERT INTO conversations (market_id, livechat_chat_id, state) SELECT id, $1, 'open' FROM markets WHERE code='PH' RETURNING id`, [chat])).rows[0]!.id;
  convId = await mk('tr-1');
  otherConv = await mk('tr-2');
  const add = async (key: string, conv: number, role: string, text: string) => {
    ids[key] = (await conn.query<{ id: number }>(
      `INSERT INTO messages (conversation_id, livechat_event_id, role, text) VALUES ($1, $2, $3, $4) RETURNING id`, [conv, `tr-${key}`, role, text])).rows[0]!.id;
  };
  await add('tl', convId, 'customer', 'Hindi pa po pumapasok ang deposit ko');
  await add('en', convId, 'agent', 'Allow me to check on this inquiry for you.');
  await add('empty', convId, 'customer', '');
  await add('foreign', otherConv, 'customer', 'Salamat po');
});
afterAll(async () => { await (await db()).close(); });

test('toggle (en): Tagalog → English, an English message needs none', async () => {
  const r = await translateMessages(convId, [ids.tl!, ids.en!], 'en');
  expect(r.find((t) => t.id === ids.tl)).toMatchObject({ sourceLang: 'tl', targetLang: 'en', text: '[EN] Hindi pa po pumapasok ang deposit ko' });
  expect(r.find((t) => t.id === ids.en)).toMatchObject({ sourceLang: 'en', targetLang: null, text: null });
});

test('hover (auto): English → Tagalog', async () => {
  const r = await translateMessages(convId, [ids.en!], 'auto');
  expect(r).toEqual([{ id: ids.en, sourceLang: 'en', targetLang: 'tl', text: '[TL] Allow me to check on this inquiry for you.' }]);
});

test('toggle on an English chat (tl): English → Tagalog, a Tagalog message needs none', async () => {
  const r = await translateMessages(convId, [ids.tl!, ids.en!], 'tl');
  expect(r.find((t) => t.id === ids.en)).toMatchObject({ sourceLang: 'en', targetLang: 'tl', text: '[TL] Allow me to check on this inquiry for you.' });
  expect(r.find((t) => t.id === ids.tl)).toMatchObject({ sourceLang: 'tl', targetLang: null, text: null });
});

test('cached: a second ask reads the stored row, not the LLM', async () => {
  const conn = await db();
  const before = Number((await conn.query<{ n: string }>(`SELECT count(*) n FROM llm_calls WHERE stage='console_translate'`)).rows[0]!.n);
  await translateMessages(convId, [ids.tl!, ids.en!], 'en');
  const after = Number((await conn.query<{ n: string }>(`SELECT count(*) n FROM llm_calls WHERE stage='console_translate'`)).rows[0]!.n);
  expect(after).toBe(before);
});

test('another conversation\'s message, empty text and junk ids are skipped', async () => {
  expect(await translateMessages(convId, [ids.foreign!, ids.empty!, -1, 0], 'en')).toEqual([]);
});

// Owner 2026-10-17: with "Translate to English" on, the agent's English reply
// is sent in Tagalog; a reply already in Tagalog goes as typed.
test('agent reply: English → Tagalog; Tagalog / empty → null; logged as its own stage', async () => {
  const { translateReplyToTagalog } = await import('../../src/admin/translate.js');
  expect(await translateReplyToTagalog(convId, 'Your deposit ticket is TK2610170200.\nPlease wait 5-30 minutes.')).toBe('[TL] Your deposit ticket is TK2610170200.\nPlease wait 5-30 minutes.');
  expect(await translateReplyToTagalog(convId, 'Salamat po sa paghihintay')).toBeNull();
  expect(await translateReplyToTagalog(convId, '   ')).toBeNull();
  const n = Number((await (await db()).query<{ n: string }>(`SELECT count(*) n FROM llm_calls WHERE stage='console_reply_translate'`)).rows[0]!.n);
  expect(n).toBe(2);
});

// Owner 2026-10-19: the agent picks the reply language — English too.
test('agent reply → English: Tagalog is translated, English is sent as typed', async () => {
  const { translateReply } = await import('../../src/admin/translate.js');
  expect(await translateReply(convId, 'Salamat po sa paghihintay', 'en')).toBe('[EN] Salamat po sa paghihintay');
  expect(await translateReply(convId, 'Thank you for waiting', 'en')).toBeNull();
  expect(await translateReply(convId, 'Thank you for waiting', 'tl')).toBe('[TL] Thank you for waiting');
});
