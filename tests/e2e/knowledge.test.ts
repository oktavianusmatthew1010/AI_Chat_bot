import { afterAll, beforeAll, expect, test } from 'vitest';
import type { FastifyInstance } from 'fastify';

process.env.NODE_ENV = 'test';
process.env.PORT = '3018';
process.env.LIVECHAT_WEBHOOK_SECRET_PH = 'know-secret';
process.env.LIVECHAT_API_BASE_TEST = 'http://127.0.0.1:4048/v3.6';
process.env.AICS_ALLOW_EMPTY_AUDIT = '1';
process.env.ADMIN_BOOTSTRAP_USER = 'admin';
process.env.ADMIN_BOOTSTRAP_PASSWORD = 'sekret';
process.env.ADMIN_SESSION_SECRET = 'test-secret';
process.env.DATABASE_URL = ''; // pglite in-memory for test. MUST be '' not `delete` —
// dotenv/config (imported inside config/env.ts) re-populates a DELETED key from .env
// the moment anything first imports env.ts, silently undoing the isolation and
// hitting production. An empty string survives: dotenv only fills in ABSENT keys.

const { startMockLiveChat } = await import('../../scripts/simulate-livechat-server.js');
const { buildServer } = await import('../../src/server.js');
const { runMigrations } = await import('../../src/db/migrate.js');
const { reconcileMarketsToDb } = await import('../../src/config/markets.js');
const { db } = await import('../../src/db/pool.js');
const { seedOwnerIfEmpty } = await import('../../src/admin/users.js');
const { chunkText } = await import('../../src/ingest/knowledge.js');
const { parseFileToText } = await import('../../src/ingest/parse-file.js');
const { lightClean, refineForIngest } = await import('../../src/ingest/refine.js');
const { flushQueue } = await import('../../src/queue/index.js');
const { setConfig, _clearConfigCacheForTest } = await import('../../src/config/store.js');

let server: FastifyInstance;
let mock: Awaited<ReturnType<typeof startMockLiveChat>>;
const BASE = 'http://127.0.0.1:3018';

beforeAll(async () => {
  await runMigrations();
  await reconcileMarketsToDb();
  await seedOwnerIfEmpty();
  mock = await startMockLiveChat(4048);
  server = await buildServer();
  await server.listen({ port: 3018, host: '127.0.0.1' });
});
afterAll(async () => {
  await server?.close();
  await mock?.app?.close();
  await (await db()).close();
});

async function login(): Promise<string> {
  const r = await fetch(`${BASE}/admin/api/login`, {
    method: 'POST', headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ user: 'admin', password: 'sekret' }),
  });
  return r.headers.get('set-cookie')!.split(';')[0]!;
}

test('chunkText splits on markdown headings and paragraphs', () => {
  const md = chunkText('# Deposits\nUse GCash.\n\n# Withdrawals\nWait 24h.');
  expect(md.length).toBe(2);
  expect(md[0]!.heading).toBe('Deposits');
  const para = chunkText('First para.\n\nSecond para.');
  expect(para.length).toBe(2);
});

test('parseFileToText reads csv/txt utf-8 and rejects unknown', async () => {
  expect(await parseFileToText('x.txt', Buffer.from('hello world'))).toBe('hello world');
  expect(await parseFileToText('rows.csv', Buffer.from('a,b\n1,2'))).toContain('a,b');
  await expect(parseFileToText('x.bin', Buffer.from('zzz'))).rejects.toThrow(/unsupported/);
});

test('upload SOP text → listed with chunks → retrievable → delete', async () => {
  const cookie = await login();

  // Upload an SOP via the paste endpoint.
  const up = await fetch(`${BASE}/admin/api/markets/PH/knowledge`, {
    method: 'POST', headers: { 'content-type': 'application/json', cookie },
    body: JSON.stringify({ category: 'sop', source: 'gcash-deposit', text: '# GCash deposit\nintent: faq_how_to\nTo deposit using GCash, go to the cashier, choose GCash, and enter the amount.' }),
  });
  const upJson = await up.json() as { ok: boolean; ingested: number };
  expect(up.status).toBe(200);
  expect(upJson.ingested).toBeGreaterThan(0);

  // Listed.
  const list = await (await fetch(`${BASE}/admin/api/markets/PH/knowledge`, { headers: { cookie } })).json() as { sources: Array<{ source: string; category: string; chunks: number }> };
  const src = list.sources.find((s) => s.source === 'gcash-deposit');
  expect(src).toBeTruthy();
  expect(src!.category).toBe('sop');
  expect(src!.chunks).toBeGreaterThan(0);

  // Delete it.
  const del = await fetch(`${BASE}/admin/api/markets/PH/knowledge?source=gcash-deposit`, { method: 'DELETE', headers: { cookie } });
  expect(del.status).toBe(200);
  const after = await (await fetch(`${BASE}/admin/api/markets/PH/knowledge`, { headers: { cookie } })).json() as { sources: Array<{ source: string }> };
  expect(after.sources.find((s) => s.source === 'gcash-deposit')).toBeFalsy();
});

test('transcript upload scrubs PII before storage', async () => {
  const cookie = await login();
  await fetch(`${BASE}/admin/api/markets/PH/knowledge`, {
    method: 'POST', headers: { 'content-type': 'application/json', cookie },
    body: JSON.stringify({ category: 'transcript', source: 'chat-1', text: 'Customer: my email is juan@example.com and phone 09171234567. Agent: noted po.' }),
  });
  const conn = await db();
  const rows = (await conn.query<{ chunk_text: string }>(
    `SELECT chunk_text FROM sop_chunks WHERE source_file='chat-1'`)).rows;
  // Some chunk stored, and NO raw email/phone survives.
  const joined = rows.map((r) => r.chunk_text).join(' ');
  expect(joined).not.toContain('juan@example.com');
  expect(joined).not.toContain('09171234567');
});

test('reply template is delivered with facts/links kept exact', async () => {
  const cookie = await login();
  await setConfig('PH', 'auto_send_rate', 1, 'test');
  await setConfig('PH', 'template_match_threshold', 0.1, 'test'); // mock embeddings → low cosine; trigger deterministically
  _clearConfigCacheForTest();
  // Upload a reply template/banner with a distinctive URL + amount.
  await fetch(`${BASE}/admin/api/markets/PH/knowledge`, {
    method: 'POST', headers: { 'content-type': 'application/json', cookie },
    body: JSON.stringify({ category: 'template', source: 'welcome-banner', text: '# Welcome bonus\nintent: promo_tnc\nGet a 100% Welcome Bonus up to PHP 5000! Rollover 8x. Claim: promo.example.com/welcome' }),
  });
  // Customer asks a matching question via the webhook.
  const ev = `TPL-${Date.now()}`;
  await fetch(`${BASE}/livechat/webhook/PH`, {
    method: 'POST', headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ webhook_id: 'w', secret_key: 'know-secret', action: 'incoming_event', organization_id: 'o',
      payload: { chat_id: `KT-${ev}`, thread_id: 't', event: { id: ev, type: 'message', author_id: 'c', created_at: new Date().toISOString(), text: 'ano po ang welcome bonus promo nyo?', visibility: 'all' } } }),
  });
  await flushQueue();
  const conn = await db();
  const bot = (await conn.query<{ text: string }>(
    `SELECT text FROM messages WHERE conversation_id=(SELECT id FROM conversations WHERE livechat_chat_id=$1) AND role='bot' ORDER BY id DESC LIMIT 1`, [`KT-${ev}`])).rows[0];
  // The exact facts + link from the template survive in the reply.
  expect(bot?.text).toContain('PHP 5000');
  expect(bot?.text).toContain('promo.example.com/welcome');
  expect(bot?.text).toContain('8x');
});

test('self-learning: a soft-handoff question surfaces as a gap + draftable', async () => {
  const cookie = await login();
  const conn = await db();
  // Seed a conversation that handed off because the AI could not answer from SOP.
  const mkt = (await conn.query<{ id: number }>(`SELECT id FROM markets WHERE code='PH'`)).rows[0]!.id;
  const conv = (await conn.query<{ id: number }>(
    `INSERT INTO conversations (market_id, livechat_chat_id, livechat_thread_id) VALUES ($1,$2,$3) RETURNING id`,
    [mkt, `GAP-${Date.now()}`, 't'])).rows[0]!.id;
  await conn.query(`INSERT INTO messages (conversation_id, livechat_event_id, role, text, sent_via) VALUES ($1,$2,'customer',$3,'livechat')`,
    [conv, `gapq-${Date.now()}`, 'paano mag-link ng GCash sa account ko?']);
  await conn.query(`INSERT INTO handoff_audit (conversation_id, reason, to_group_id, payload) VALUES ($1,'low-retrieval',1,'{}'::jsonb)`, [conv]);

  const gapsRes = await (await fetch(`${BASE}/admin/api/markets/PH/gaps`, { headers: { cookie } })).json() as { gaps: Array<{ question: string; count: number }> };
  expect(gapsRes.gaps.length).toBeGreaterThan(0);
  expect(gapsRes.gaps.some((g) => g.question.includes('GCash'))).toBe(true);

  const draftRes = await (await fetch(`${BASE}/admin/api/markets/PH/gaps/draft`, {
    method: 'POST', headers: { 'content-type': 'application/json', cookie },
    body: JSON.stringify({ question: 'paano mag-link ng GCash?', samples: [] }),
  })).json() as { ok: boolean; draft: { heading: string; answer: string } };
  expect(draftRes.ok).toBe(true);
  expect(draftRes.draft.answer.length).toBeGreaterThan(0);
});

test('large document (200 chunks) ingests in batches without error', async () => {
  const cookie = await login();
  // 200 headed sections → 200 chunks → crosses the 96-per-embed-batch boundary.
  const big = Array.from({ length: 200 }, (_, i) => `# Topic ${i}\nThis is help content for topic number ${i} explaining what to do.`).join('\n');
  const up = await fetch(`${BASE}/admin/api/markets/PH/knowledge`, {
    method: 'POST', headers: { 'content-type': 'application/json', cookie },
    body: JSON.stringify({ category: 'sop', source: 'big-handbook', text: big }),
  });
  const j = await up.json() as { ok: boolean; ingested: number };
  expect(up.status).toBe(200);
  expect(j.ingested).toBe(200);
  // cleanup
  await fetch(`${BASE}/admin/api/markets/PH/knowledge?source=big-handbook`, { method: 'DELETE', headers: { cookie } });
});

test('lightClean fixes line-wraps + strips page numbers/headers', () => {
  const raw = 'To dep-\nosit, go to the cashier.\nPage 3 of 20\nFOOTER\nFOOTER\nFOOTER\nFOOTER\nFOOTER\nNext step here.';
  const out = lightClean(raw);
  expect(out).toContain('deposit, go to the cashier');
  expect(out).not.toMatch(/Page 3 of 20/);
  expect(out).not.toMatch(/FOOTER/); // repeated header/footer removed
});

test('refineForIngest restructures docs but preserves facts; templates kept faithful', async () => {
  const doc = '# random\nGet a 100% bonus up to PHP 5000. Link: promo.example.com/x';
  const sop = await refineForIngest('sop', doc, true);
  expect(sop.refined).toBe(true);
  expect(sop.text).toContain('PHP 5000');
  expect(sop.text).toContain('promo.example.com/x'); // facts/links preserved
  const tpl = await refineForIngest('template', doc, true);
  expect(tpl.refined).toBe(false); // templates not AI-restructured
});

test('delete source with special chars (&, spaces) via POST body', async () => {
  const cookie = await login();
  const src = 'SCENARIO FOR BO ACCESS & KYC.docx';
  await fetch(`${BASE}/admin/api/markets/PH/knowledge`, {
    method: 'POST', headers: { 'content-type': 'application/json', cookie },
    body: JSON.stringify({ category: 'bo_flow', source: src, text: 'When member asks for OTP, CS must verify identity first.' }),
  });
  const del = await fetch(`${BASE}/admin/api/markets/PH/knowledge/delete`, {
    method: 'POST', headers: { 'content-type': 'application/json', cookie },
    body: JSON.stringify({ source: src }),
  });
  const j = await del.json() as { ok: boolean; removed: number };
  expect(del.status).toBe(200);
  expect(j.removed).toBeGreaterThan(0);
  const list = await (await fetch(`${BASE}/admin/api/markets/PH/knowledge`, { headers: { cookie } })).json() as { sources: Array<{ source: string }> };
  expect(list.sources.find((s) => s.source === src)).toBeFalsy();
});

test('retrieval diversifies: one scenario cannot crowd out the real answer', async () => {
  const { upsertChunks, searchSop } = await import('../../src/retrieval/pgvector.js');
  const conn = await db();
  const mkt = (await conn.query<{ id: number }>(`SELECT id FROM markets WHERE code='PH'`)).rows[0]!.id;
  // 6 near-duplicate edge-case template fragments sharing ONE heading, plus the
  // one real "how to register" guide under a different heading. Before the
  // diversification fix, the 6 fragments filled all top-k slots and the guide
  // (the correct answer) never made it into the generate context.
  const chunks: Array<{ intent: string | null; lang: string; heading: string | null; text: string; sourceFile: string; category: string }> = [];
  for (let i = 0; i < 6; i++) {
    chunks.push({ intent: null, lang: 'en', heading: 'REGISTER — IF ALREADY REGISTER (English)', text: `If already registered variant ${i}: please send a screenshot of the OTP expired error so we can verify and check the account details.`, sourceFile: 'div-templates', category: 'template' });
  }
  chunks.push({ intent: null, lang: 'en', heading: 'How to register account', text: 'Steps on how to register account: 1. Click Register on the homepage 2. Choose phone number or Google account 3. Fill in the details and submit.', sourceFile: 'div-sop', category: 'sop' });
  await upsertChunks(mkt, chunks);

  const hits = await searchSop('how to register account steps click register', { market: 'PH' }, 6, -1);
  // No single scenario/heading may occupy more than 2 of the top-k slots.
  const reg = hits.filter((h) => (h.heading ?? '').includes('ALREADY REGISTER')).length;
  expect(reg).toBeLessThanOrEqual(2);
  // The real register guide is surfaced (it was excluded before the fix).
  expect(hits.some((h) => h.category === 'sop' && h.heading === 'How to register account')).toBe(true);

  await conn.query(`DELETE FROM sop_chunks WHERE source_file IN ('div-templates','div-sop')`);
});

test('retrieval diversifies: near-duplicate owner fix: corrections cannot crowd out a real answer under a DIFFERENT heading', async () => {
  const { upsertChunks, searchSop } = await import('../../src/retrieval/pgvector.js');
  const conn = await db();
  const mkt = (await conn.query<{ id: number }>(`SELECT id FROM markets WHERE code='PH'`)).rows[0]!.id;
  // The corrections tool saves a NEW `fix:` source (its own unique heading —
  // the verbatim customer message) every time, so the same underlying
  // scenario can accumulate several differently-worded `fix:` sources. The
  // PER_HEADING_CAP test above can't catch this: every heading here is
  // unique, so that cap alone lets all 6 through. Confirmed live 2026-09-15:
  // exactly this (6 `fix:` sources for "how can I download the Android app")
  // pushed the real Codary "DOWNLOAD APP — ANDROID" chunk — the one that owns
  // the uploaded screenshot — out of even the rerank candidate pool.
  const phrasings = [
    'How can I download the Android app?',
    'download the app',
    'How to download?',
    'how to download',
    'How can I download the iOS app?',
    'paano magdownload?',
  ];
  const chunks = phrasings.map((p) => ({
    intent: null, lang: 'en', heading: p,
    text: `${p} You may download our app by clicking "add" on the top right of our website.`,
    sourceFile: `fix: dedup-test: ${p}`, category: 'sop',
  }));
  chunks.push({
    intent: null, lang: 'en', heading: 'DOWNLOAD APP — ANDROID',
    text: 'To download our Android app: open the website on your phone, tap the download banner, then install the APK file.',
    sourceFile: 'codary:download-app-dedup-test', category: 'template',
  });
  await upsertChunks(mkt, chunks);

  const hits = await searchSop('How can I download the Android app?', { market: 'PH' }, 10, -1);
  const fixHits = hits.filter((h) => (h.source_file || '').startsWith('fix: dedup-test:'));
  expect(fixHits.length).toBeLessThanOrEqual(2);
  expect(hits.some((h) => h.source_file === 'codary:download-app-dedup-test')).toBe(true);

  await conn.query(`DELETE FROM sop_chunks WHERE source_file LIKE 'fix: dedup-test:%' OR source_file = 'codary:download-app-dedup-test'`);
});

test('selectScenarioMedia prefers the candidate the customer actually named over a same-score sibling', async () => {
  const { insertMedia, selectScenarioMedia, deleteMediaBySource } = await import('../../src/retrieval/media.js');
  const conn = await db();
  const mid = (await conn.query<{ id: number }>(`SELECT id FROM markets WHERE code='PH'`)).rows[0]!.id;
  const source = `media-relevance-test-${Date.now()}`;
  await insertMedia(mid, [
    { sourceFile: source, heading: 'DOWNLOAD APP — ANDROID — ENG', ord: 1, mime: 'image/png', dataB64: 'AA==', company: 'Winmaya' },
    { sourceFile: source, heading: 'DOWNLOAD APP — IOS — ENG', ord: 1, mime: 'image/png', dataB64: 'BB==', company: 'Winmaya' },
  ]);
  // Same source file, tied score — an LLM reranker can order same-score
  // siblings either way (confirmed live 2026-09-15), so relying on array order
  // alone picks whichever was scanned first regardless of relevance.
  const hits = [
    { source_file: source, heading: 'DOWNLOAD APP — IOS — ENG', score: 0.45 },
    { source_file: source, heading: 'DOWNLOAD APP — ANDROID — ENG', score: 0.45 },
  ];
  const noHint = await selectScenarioMedia(mid, hits, { scan: 2, company: 'Winmaya' });
  expect(noHint?.heading).toBe('DOWNLOAD APP — IOS — ENG'); // documents the old first-scanned fallback

  const withHint = await selectScenarioMedia(mid, hits, { scan: 2, company: 'Winmaya', relevant: (h) => /android/i.test(h || '') });
  expect(withHint?.heading).toBe('DOWNLOAD APP — ANDROID — ENG'); // the one the customer actually asked about

  await deleteMediaBySource(mid, source);
});

test('Tagalog customer gets the Tagalog knowledge even when the English chunk scores higher', async () => {
  const { upsertChunks, searchSop } = await import('../../src/retrieval/pgvector.js');
  const conn = await db();
  const mkt = (await conn.query<{ id: number }>(`SELECT id FROM markets WHERE code='PH'`)).rows[0]!.id;
  const query = 'paano mag deposito gamit ang gcash';
  // English chunk shares almost none of the query's wording (low raw cosine);
  // Tagalog chunk echoes it near-verbatim (high raw cosine) — the OPPOSITE of
  // what would make a naive "language gets a small bonus" scheme pick right.
  // Language match must still win: it's a primary sort key, not an additive
  // nudge a big similarity gap can outweigh.
  await upsertChunks(mkt, [
    { intent: null, lang: 'en', heading: 'How deposits work', text: 'Deposit instructions: log in, tap Deposit, choose a payment method, enter amount, confirm.', sourceFile: 'lang-pref-en', category: 'sop' },
    { intent: null, lang: 'tl', heading: 'Paano mag-deposito', text: query, sourceFile: 'lang-pref-tl', category: 'sop' },
  ]);

  const hits = await searchSop(query, { market: 'PH', lang: 'tl' }, 6, -1);
  expect(hits[0]?.lang).toBe('tl');

  // Fallback still holds: a Tagalog customer asking about something ONLY
  // documented in English still gets it, instead of empty retrieval.
  const enOnly = await searchSop('deposit instructions log in tap deposit', { market: 'PH', lang: 'tl' }, 6, -1);
  expect(enOnly.some((h) => h.source_file === 'lang-pref-en')).toBe(true);

  await conn.query(`DELETE FROM sop_chunks WHERE source_file IN ('lang-pref-en','lang-pref-tl')`);
});

test('card ingest binds a scenario screenshot to its text (retrievable + media)', async () => {
  const { ingestCards } = await import('../../src/ingest/knowledge.js');
  const { getMediaForChunk } = await import('../../src/retrieval/media.js');
  const { searchSop } = await import('../../src/retrieval/pgvector.js');
  const conn = await db();
  const mkt = (await conn.query<{ id: number }>(`SELECT id FROM markets WHERE code='PH'`)).rows[0]!.id;
  const png = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==', 'base64');
  const cards = [
    { heading: 'How to register', text: 'Steps to register: click Register, choose phone or Google, fill details. [[IMG:img1]]', images: [{ ref: 'img1', mime: 'image/png', bytes: png, order: 1 }] },
    { heading: 'How to deposit', text: 'Steps to deposit via GCash: go to cashier, choose GCash. [[IMG:img1]]', images: [{ ref: 'img1', mime: 'image/png', bytes: png, order: 1 }] },
  ];
  const r = await ingestCards('PH', 'template', 'card-src.docx', cards);
  expect(r.ingested).toBeGreaterThanOrEqual(2);
  expect(r.images).toBe(2);

  // The register chunk is retrievable and its heading carries its OWN image only.
  const hits = await searchSop('how to register account', { market: 'PH' }, 6, -1);
  const reg = hits.find((h) => h.source_file === 'card-src.docx' && /register/i.test(h.heading ?? ''));
  expect(reg).toBeTruthy();
  expect(reg!.chunk_text).not.toContain('[[IMG'); // markers stripped from stored text
  const media = await getMediaForChunk(mkt, 'card-src.docx', 'How to register');
  expect(media.length).toBe(1);
  expect(media[0]!.mime).toBe('image/png');
  // Deposit scenario has its own (separate) media, not the register one.
  const depMedia = await getMediaForChunk(mkt, 'card-src.docx', 'How to deposit');
  expect(depMedia.length).toBe(1);
  expect(depMedia[0]!.id).not.toBe(media[0]!.id);

  // cleanup
  await deleteKnowledgeSourceForTest(conn, mkt, 'card-src.docx');
});

async function deleteKnowledgeSourceForTest(conn: Awaited<ReturnType<typeof db>>, mkt: number, src: string): Promise<void> {
  await conn.query(`DELETE FROM knowledge_media WHERE market_id=$1 AND source_file=$2`, [mkt, src]);
  await conn.query(`DELETE FROM sop_chunks WHERE market_id=$1 AND source_file=$2`, [mkt, src]);
}

test('pipeline sends the scenario screenshot together with the grounded reply', async () => {
  const { ingestCards } = await import('../../src/ingest/knowledge.js');
  const { _setLiveChatClient } = await import('../../src/connectors/livechat/client.js');
  const conn = await db();
  const mkt = (await conn.query<{ id: number }>(`SELECT id FROM markets WHERE code='PH'`)).rows[0]!.id;
  const png = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==', 'base64');
  await ingestCards('PH', 'template', 'imgsrc.docx', [
    { heading: 'How to register account', text: 'To register: click Register, choose Phone Number or Google account, then fill in your details and submit.', images: [{ ref: 'img1', mime: 'image/png', bytes: png, order: 1 }] },
  ]);
  await setConfig('PH', 'auto_send_rate', 1, 'test');
  await setConfig('PH', 'template_match_threshold', 0.1, 'test');
  _clearConfigCacheForTest();

  // Inject a fake LiveChat client that records image sends.
  const sentImages: Array<{ mime: string; len: number }> = [];
  let ev = 0;
  _setLiveChatClient({
    sendEvent: async () => ({ event_id: `e${++ev}` }),
    transferChat: async () => {},
    deactivateChat: async () => {},
    setRoutingStatus: async () => {},
    setTyping: async () => {},
    sendImage: async (_chatId: string, bytes: Buffer, _name: string, mime: string) => { sentImages.push({ mime, len: bytes.length }); return { event_id: `i${++ev}` }; },
  });
  try {
    const evid = `IMG-${Date.now()}`;
    await fetch(`${BASE}/livechat/webhook/PH`, {
      method: 'POST', headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ webhook_id: 'w', secret_key: 'know-secret', action: 'incoming_event', organization_id: 'o',
        payload: { chat_id: `IC-${evid}`, thread_id: 't', event: { id: evid, type: 'message', author_id: 'c', created_at: new Date().toISOString(), text: 'how to register account?', visibility: 'all' } } }),
    });
    await flushQueue();
  } finally {
    _setLiveChatClient(null); // restore default client for other tests
  }
  expect(sentImages.length).toBeGreaterThanOrEqual(1);
  expect(sentImages[0]!.mime).toBe('image/png');
  expect(sentImages[0]!.len).toBe(png.length);

  await conn.query(`DELETE FROM knowledge_media WHERE market_id=$1 AND source_file=$2`, [mkt, 'imgsrc.docx']);
  await conn.query(`DELETE FROM sop_chunks WHERE market_id=$1 AND source_file=$2`, [mkt, 'imgsrc.docx']);
});

test('template screenshots are captioned: searchable chunk + media description', async () => {
  const { ingestCards } = await import('../../src/ingest/knowledge.js');
  const conn = await db();
  const mkt = (await conn.query<{ id: number }>(`SELECT id FROM markets WHERE code='PH'`)).rows[0]!.id;
  const png = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==', 'base64');
  await ingestCards('PH', 'template', 'cap-src.docx', [
    { heading: 'Heads and Tails promo', text: 'Join our Telegram for the Heads and Tails promo.', images: [{ ref: 'img1', mime: 'image/png', bytes: png, order: 1 }] },
  ]);
  // A separate 'screenshot' grounding chunk carries the caption (searchable),
  // and the media row stores the description.
  const shot = (await conn.query<{ chunk_text: string; category: string }>(
    `SELECT chunk_text, category FROM sop_chunks WHERE market_id=$1 AND source_file=$2 AND category='screenshot'`, [mkt, 'cap-src.docx'])).rows;
  expect(shot.length).toBe(1);
  expect(shot[0]!.chunk_text.toLowerCase()).toContain('shows:');
  const med = (await conn.query<{ description: string | null }>(
    `SELECT description FROM knowledge_media WHERE market_id=$1 AND source_file=$2`, [mkt, 'cap-src.docx'])).rows[0]!;
  expect(med.description && med.description.length).toBeTruthy();
  // The deliverable template chunk itself must NOT contain the caption (never sent verbatim).
  const tpl = (await conn.query<{ chunk_text: string }>(
    `SELECT chunk_text FROM sop_chunks WHERE market_id=$1 AND source_file=$2 AND category='template'`, [mkt, 'cap-src.docx'])).rows;
  expect(tpl.every((c) => !/shows:/i.test(c.chunk_text))).toBe(true);
  await conn.query(`DELETE FROM knowledge_media WHERE source_file='cap-src.docx'`);
  await conn.query(`DELETE FROM sop_chunks WHERE source_file='cap-src.docx'`);
});

test('transcript ingest stores NO media (P&C member screenshots never persisted)', async () => {
  const { ingestCards } = await import('../../src/ingest/knowledge.js');
  const conn = await db();
  const mkt = (await conn.query<{ id: number }>(`SELECT id FROM markets WHERE code='PH'`)).rows[0]!.id;
  const png = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==', 'base64');
  const cards = [{ heading: 'Member cant login', text: 'CS asked for the member screenshot of the login error.', images: [{ ref: 'img1', mime: 'image/png', bytes: png, order: 1 }] }];
  const r = await ingestCards('PH', 'transcript', 'tx-pii.docx', cards);
  expect(r.images).toBe(0); // transcript images are never stored
  const med = (await conn.query<{ c: string }>(`SELECT count(*) c FROM knowledge_media WHERE market_id=$1 AND source_file=$2`, [mkt, 'tx-pii.docx'])).rows[0]!;
  expect(Number(med.c)).toBe(0);
  await conn.query(`DELETE FROM sop_chunks WHERE source_file='tx-pii.docx'`);
});

test('retrieval excludes transcripts (style-only) from grounding', async () => {
  const { upsertChunks, searchSop } = await import('../../src/retrieval/pgvector.js');
  const conn = await db();
  const mkt = (await conn.query<{ id: number }>(`SELECT id FROM markets WHERE code='PH'`)).rows[0]!.id;
  await upsertChunks(mkt, [
    { intent: null, lang: 'en', heading: 'How to register account', text: 'Register: click Register, choose phone or Google, fill details and submit.', sourceFile: 'tpl-src', category: 'template' },
    { intent: null, lang: 'en', heading: 'How to register? (transcript example)', text: 'CS: To register, click Register, choose method, fill details. Chat ID: TF4SDI945M Member: ok', sourceFile: 'tx-src', category: 'transcript' },
  ]);
  const hits = await searchSop('how to register account', { market: 'PH', excludeCategories: ['transcript'] }, 6, -1);
  // No transcript chunk is ever returned for grounding.
  expect(hits.every((h) => h.category !== 'transcript')).toBe(true);
  // The template answer is still available.
  expect(hits.some((h) => h.source_file === 'tpl-src')).toBe(true);
  await conn.query(`DELETE FROM sop_chunks WHERE source_file IN ('tpl-src','tx-src')`);
});

test('viewer cannot upload knowledge (403)', async () => {
  const ownerCookie = await login();
  await fetch(`${BASE}/admin/api/users`, {
    method: 'POST', headers: { 'content-type': 'application/json', cookie: ownerCookie },
    body: JSON.stringify({ username: 'kview', password: 'pw12345', role: 'viewer' }),
  });
  const vr = await fetch(`${BASE}/admin/api/login`, {
    method: 'POST', headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ user: 'kview', password: 'pw12345' }),
  });
  const vcookie = vr.headers.get('set-cookie')!.split(';')[0]!;
  const r = await fetch(`${BASE}/admin/api/markets/PH/knowledge`, {
    method: 'POST', headers: { 'content-type': 'application/json', cookie: vcookie },
    body: JSON.stringify({ category: 'sop', source: 'x', text: 'hello' }),
  });
  expect(r.status).toBe(403);
});

test('media respects company scoping: a brand-specific screenshot never leaks to another brand', async () => {
  const { insertMedia, getMediaForChunk, deleteMediaBySource } = await import('../../src/retrieval/media.js');
  const conn = await db();
  const mid = (await conn.query<{ id: number }>(`SELECT id FROM markets WHERE code='PH'`)).rows[0]!.id;
  const source = `company-media-test-${Date.now()}`;
  const heading = 'How to deposit';
  await deleteMediaBySource(mid, source);
  // A generic (company=null) image shown to everyone, and a Winmaya-specific
  // one for the SAME (source, heading) — mirrors a real screenshot that only
  // makes sense for one brand's actual UI.
  await insertMedia(mid, [
    { sourceFile: source, heading, ord: 1, mime: 'image/png', dataB64: 'AA==', company: null },
    { sourceFile: source, heading, ord: 1, mime: 'image/png', dataB64: 'BB==', company: 'Winmaya' },
  ]);

  const forWinmaya = await getMediaForChunk(mid, source, heading, 'Winmaya');
  expect(forWinmaya.length).toBeGreaterThan(0);
  expect(forWinmaya[0]!.company).toBe('Winmaya'); // brand-specific wins over the generic one

  const forYesPH = await getMediaForChunk(mid, source, heading, 'YesPH');
  expect(forYesPH.every((m) => m.company !== 'Winmaya')).toBe(true); // never leaks to a different brand
  expect(forYesPH.some((m) => m.company === null)).toBe(true); // still gets the generic one

  const forNoCompany = await getMediaForChunk(mid, source, heading, null);
  expect(forNoCompany.every((m) => m.company === null)).toBe(true); // no company selected → generic only

  await deleteMediaBySource(mid, source);
});

// A company can be permanently linked to follow another company's content
// (src/retrieval/company-alias.ts) instead of needing separately trained
// content — e.g. a newly onboarded brand mirroring an existing one.
test('a company linked via company_content_aliases follows its source company\'s SOP text and media', async () => {
  const { upsertChunks, searchSop } = await import('../../src/retrieval/pgvector.js');
  const { insertMedia, getMediaForChunk, deleteMediaBySource } = await import('../../src/retrieval/media.js');
  const conn = await db();
  const mid = (await conn.query<{ id: number }>(`SELECT id FROM markets WHERE code='PH'`)).rows[0]!.id;
  const aliasCompany = `AliasTestCo-${Date.now()}`;
  const sourceCompany = `SourceTestCo-${Date.now()}`;
  const source = `company-alias-test-${Date.now()}`;
  const heading = 'How to withdraw funds';

  await conn.query(
    'INSERT INTO company_content_aliases (company, source_company) VALUES ($1, $2)',
    [aliasCompany, sourceCompany],
  );
  await upsertChunks(mid, [
    { intent: null, lang: 'en', company: sourceCompany, heading, text: 'Withdrawal steps: tap Withdraw, pick GCash, enter amount, confirm.', sourceFile: source, category: 'sop' },
  ]);
  await insertMedia(mid, [
    { sourceFile: source, heading, ord: 1, mime: 'image/png', dataB64: 'AA==', company: sourceCompany },
  ]);

  try {
    // Querying under the ALIAS company transparently surfaces the SOURCE
    // company's chunk/media — nothing was ever tagged with aliasCompany itself.
    const hits = await searchSop('withdrawal steps tap withdraw', { market: 'PH', company: aliasCompany }, 6, -1);
    expect(hits.some((h) => h.source_file === source && h.company === sourceCompany)).toBe(true);

    const media = await getMediaForChunk(mid, source, heading, aliasCompany);
    expect(media.some((m) => m.company === sourceCompany)).toBe(true);

    // An unaliased company is unaffected — still sees only its own/generic content.
    const unaliased = await getMediaForChunk(mid, source, heading, 'Winmaya');
    expect(unaliased.every((m) => m.company !== sourceCompany)).toBe(true);
  } finally {
    await conn.query('DELETE FROM company_content_aliases WHERE company = $1', [aliasCompany]);
    await conn.query('DELETE FROM sop_chunks WHERE source_file = $1', [source]);
    await deleteMediaBySource(mid, source);
  }
});

// Confirmed live 2026-09-12: right after shipping company_content_aliases,
// a company linked to follow YesPH still didn't get YesPH's website-link
// answer — src/pipeline/stages/gate.ts's several company-scoped rescue
// queries (resolveTemplateDelivery, resolvePromoList, rescueTopicChunks,
// rescueWinRateChunks, rescueWebsiteLink) bypass searchSop/getMediaForChunk
// entirely, so the alias resolution added to those two functions never
// covered this whole other family of direct company-scoped lookups.
test('company_content_aliases also covers gate.ts\'s rescue queries (e.g. the website-link rescue), not just plain retrieval', async () => {
  const { rescueWebsiteLink } = await import('../../src/pipeline/stages/gate.js');
  const { upsertChunks } = await import('../../src/retrieval/pgvector.js');
  const conn = await db();
  const mid = (await conn.query<{ id: number }>(`SELECT id FROM markets WHERE code='PH'`)).rows[0]!.id;
  const aliasCompany = `AliasGateCo-${Date.now()}`;
  const sourceCompany = `SourceGateCo-${Date.now()}`;
  const source = `company-alias-gate-test-${Date.now()}`;
  const url = 'https://www.example-source-domain.com/';

  await conn.query(
    'INSERT INTO company_content_aliases (company, source_company) VALUES ($1, $2)',
    [aliasCompany, sourceCompany],
  );
  await upsertChunks(mid, [
    { intent: null, lang: 'en', company: sourceCompany, heading: 'HOW TO REGISTER — HOW TO REGISTER', text: `Steps to register.\nLink register: ${url}`, sourceFile: source, category: 'sop' },
  ]);

  try {
    const resolved = await rescueWebsiteLink(mid, aliasCompany);
    expect(resolved).toBe(url);
    // The source company itself still resolves directly, unaffected.
    const direct = await rescueWebsiteLink(mid, sourceCompany);
    expect(direct).toBe(url);
    // A company with no alias and no own content gets null, never a wrong domain.
    const none = await rescueWebsiteLink(mid, `NoAliasCo-${Date.now()}`);
    expect(none).toBeNull();
  } finally {
    await conn.query('DELETE FROM company_content_aliases WHERE company = $1', [aliasCompany]);
    await conn.query('DELETE FROM sop_chunks WHERE source_file = $1', [source]);
  }
});

test('Test Console dry-run ids never collide with a prior server lifetime, even if the counter resets', async () => {
  const { CapturingLiveChatClient } = await import('../../src/connectors/livechat/client.js');
  const conn = await db();
  const mid = (await conn.query<{ id: number }>(`SELECT id FROM markets WHERE code='PH'`)).rows[0]!.id;
  const convId = (await conn.query<{ id: number }>(
    `INSERT INTO conversations (market_id, livechat_chat_id, livechat_thread_id) VALUES ($1,$2,$3) RETURNING id`,
    [mid, `dryrun-collision-test-${Date.now()}`, 't'])).rows[0]!.id;
  // Plant a row using the OLD bare-counter format a freshly-restarted process
  // (dryRunSeq reset to 0) would reproduce as its very first id — this is
  // exactly what sits in real production from before the fix.
  await conn.query(
    `INSERT INTO messages (conversation_id, livechat_event_id, role, text, sent_via) VALUES ($1,'__dryrun__:1','bot','stale from a prior lifetime','livechat')`,
    [convId],
  );

  const client = new CapturingLiveChatClient();
  const { event_id } = await client.sendEvent({ chat_id: 'x', event: { type: 'message', text: 'fresh reply', visibility: 'all' } });
  expect(event_id).not.toBe('__dryrun__:1'); // carries a timestamp now, can't reproduce the legacy bare-counter id
  const inserted = await conn.query(
    `INSERT INTO messages (conversation_id, livechat_event_id, role, text, sent_via) VALUES ($1,$2,'bot','fresh reply','livechat')
     ON CONFLICT (livechat_event_id) DO NOTHING RETURNING id`,
    [convId, event_id],
  );
  expect(inserted.rowCount).toBe(1); // the insert actually landed — this is what silently no-op'd before the fix
});

test('detectCompany catches a brand fused into a URL, not just standalone', async () => {
  // Confirmed live 2026-08-22: a YesPH customer asking "what is the website"
  // got told to visit winmayav3.net — the OLD \bwinmaya\b regex requires a
  // non-word character right after "winmaya", but "v" in "winmayav3.net" is
  // a word character, so it silently never matched and the chunk stayed
  // company=NULL (shown to every brand).
  const { detectCompany } = await import('../../src/ingest/knowledge.js');
  expect(detectCompany(null, 'Visit https://www.winmayav3.net/terms-and-conditions for details.')).toBe('Winmaya');
  expect(detectCompany(null, 'Join our Telegram: https://telegram.me/Winmaya_bot')).toBe('Winmaya');
  expect(detectCompany('WINMAYA', 'standalone brand name still matches')).toBe('Winmaya');
  expect(detectCompany(null, 'This mentions no brand at all.')).toBe(null);
});
