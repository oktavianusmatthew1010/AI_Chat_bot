import { afterAll, beforeAll, expect, test } from 'vitest';

process.env.NODE_ENV = 'test';
process.env.DATABASE_URL = '';
process.env.MARKET_CODE = 'LGO';
process.env.AICS_ALLOW_EMPTY_AUDIT = '1';

const { db } = await import('../../src/db/pool.js');
const { runMigrations } = await import('../../src/db/migrate.js');
const { sandboxKey } = await import('../../src/pipeline/simulate.js');
const { setConfig } = await import('../../src/config/store.js');
const { pushBotReply } = await import('../../src/pipeline/index.js');

const OFF = 'Mohon maaf, layanan chat dengan tim CS sedang tidak tersedia saat ini. Saya tetap siap membantu — silakan tanyakan apa saja. 🙏';
let marketId: number;

beforeAll(async () => {
  await runMigrations();
  const conn = await db();
  await conn.query("INSERT INTO markets (code, name, default_lang) VALUES ('LGO', 'LoopOff', 'id') ON CONFLICT (code) DO NOTHING");
  marketId = (await conn.query<{ id: number }>("SELECT id FROM markets WHERE code='LGO'")).rows[0]!.id;
  await setConfig('LGO', 'live_support_enabled', false, 'test');
}, 60_000);

afterAll(async () => { await (await db()).close(); });

async function convWith(session: string, prior: string[]): Promise<number> {
  const conn = await db();
  const id = (await conn.query<{ id: number }>(
    "INSERT INTO conversations (market_id, livechat_chat_id, reply_lang) VALUES ($1, $2, 'id') RETURNING id",
    [marketId, sandboxKey('LGO', null, session)])).rows[0]!.id;
  for (const [i, t] of prior.entries()) {
    await conn.query("INSERT INTO messages (conversation_id, livechat_event_id, role, text) VALUES ($1, $2, 'bot', $3)", [id, `lg-${session}-${i}`, t]);
  }
  return id;
}
const botTexts = async (id: number) => (await (await db()).query<{ text: string }>(
  "SELECT text FROM messages WHERE conversation_id = $1 AND role = 'bot' ORDER BY id", [id])).rows.map((r) => r.text);

// Chat 4104: a third "CS unavailable" notice must not trip the loop guard into
// "connecting you with a teammate" while no teammate can take the chat.
test('third live-support-off notice goes out as-is, no "connecting you" line', async () => {
  const id = await convWith('6f1c2d3e-0001-4000-8000-000000000001', [OFF, OFF]);
  await pushBotReply(id, OFF);
  const texts = await botTexts(id);
  expect(texts).toHaveLength(3);
  expect(texts.join('\n')).not.toMatch(/teammate|rekan tim|menghubungkan/i);
  expect((await (await db()).query('SELECT identity_status FROM conversations WHERE id = $1', [id])).rows[0]).not.toMatchObject({ identity_status: 'awaiting_human' });
});
