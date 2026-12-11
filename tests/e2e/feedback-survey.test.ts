import { afterAll, beforeAll, expect, test } from 'vitest';
import type { FastifyInstance } from 'fastify';

process.env.NODE_ENV = 'test';
process.env.PORT = '3020';
process.env.ADMIN_BOOTSTRAP_USER = 'admin';
process.env.ADMIN_BOOTSTRAP_PASSWORD = 'sekret';
process.env.ADMIN_SESSION_SECRET = 'test-secret';
process.env.DATABASE_URL = ''; // pglite in-memory for test. MUST be '' not `delete` —
// dotenv/config (imported inside config/env.ts) re-populates a DELETED key from .env
// the moment anything first imports env.ts, silently undoing the isolation and
// hitting production. An empty string survives: dotenv only fills in ABSENT keys.

const { buildServer } = await import('../../src/server.js');
const { runMigrations } = await import('../../src/db/migrate.js');
const { reconcileMarketsToDb } = await import('../../src/config/markets.js');
const { db } = await import('../../src/db/pool.js');
const { seedOwnerIfEmpty } = await import('../../src/admin/users.js');

let server: FastifyInstance;
const BASE = 'http://127.0.0.1:3020';

beforeAll(async () => {
  await runMigrations();
  await reconcileMarketsToDb();
  await seedOwnerIfEmpty();
  server = await buildServer();
  await server.listen({ port: 3020, host: '127.0.0.1' });
});
afterAll(async () => {
  await server?.close();
  await (await db()).close();
});

async function login(): Promise<string> {
  const r = await fetch(`${BASE}/admin/api/login`, {
    method: 'POST', headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ user: 'admin', password: 'sekret' }),
  });
  return r.headers.get('set-cookie')!.split(';')[0]!;
}

interface SurveyOption { value: string; icon: string; label: string }
interface SimulateResponse {
  ok: boolean;
  result: {
    conversationId: number;
    reply: string;
    surveyCard: { ratingOptions: SurveyOption[]; resolvedOptions: SurveyOption[]; featureOptions: SurveyOption[]; positiveOptions: SurveyOption[] } | null;
  };
}

async function simulate(text: string, sessionId: string): Promise<SimulateResponse> {
  const r = await fetch(`${BASE}/chatbot/simulate`, {
    method: 'POST', headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ market: 'PH', text, sessionId }),
  });
  return r.json() as Promise<SimulateResponse>;
}

test('a closing message ("thank you, bye") attaches the rich survey card alongside the usual CSAT prompt', async () => {
  const sessionId = `survey-${Date.now()}-a`;
  await simulate('how do I deposit?', sessionId); // establish the conversation first
  const closing = await simulate('thank you, bye', sessionId);
  expect(closing.ok).toBe(true);
  expect(closing.result.reply).toBeTruthy(); // the existing CSAT text prompt still fires
  const card = closing.result.surveyCard;
  expect(card).not.toBeNull();
  expect(card!.ratingOptions.map((o) => o.value)).toEqual(['excellent', 'good', 'average']);
  expect(card!.resolvedOptions.map((o) => o.value)).toEqual(['yes', 'no']);
  expect(card!.featureOptions).toHaveLength(4);
  expect(card!.positiveOptions).toHaveLength(5);
});

test('submitting the survey stores a feedback_responses row, mirrors into conversations.csat_score, and closes the "ask again" gate', async () => {
  const sessionId = `survey-${Date.now()}-b`;
  await simulate('how do I withdraw?', sessionId);
  const closing = await simulate('salamat po, bye', sessionId);
  const conversationId = closing.result.conversationId;
  expect(closing.result.surveyCard).not.toBeNull();

  const submit = await fetch(`${BASE}/chatbot/survey`, {
    method: 'POST', headers: { 'content-type': 'application/json' },
    body: JSON.stringify({
      market: 'PH', sessionId,
      overallRating: 'excellent', resolved: true,
      featureEnjoyed: 'gaming_experience', positiveReason: 'issue_resolved',
    }),
  });
  expect(submit.status).toBe(200);
  expect(await submit.json()).toEqual({ ok: true });

  const conn = await db();
  const row = (await conn.query<{
    overall_rating: string; resolved: boolean; feature_enjoyed: string; positive_reason: string;
  }>(
    'SELECT overall_rating, resolved, feature_enjoyed, positive_reason FROM feedback_responses WHERE conversation_id = $1',
    [conversationId],
  )).rows[0];
  expect(row).toMatchObject({
    overall_rating: 'excellent', resolved: true,
    feature_enjoyed: 'gaming_experience', positive_reason: 'issue_resolved',
  });
  const conv = (await conn.query<{ csat_score: number; csat_rated_at: string | null }>(
    'SELECT csat_score, csat_rated_at FROM conversations WHERE id = $1', [conversationId],
  )).rows[0];
  expect(conv?.csat_score).toBe(5);
  expect(conv?.csat_rated_at).not.toBeNull();

  // Already rated — a second closing message must not re-offer the card.
  const again = await simulate('thank you again, bye', sessionId);
  expect(again.result.surveyCard).toBeNull();
});

test('POST /chatbot/survey rejects an unknown rating value and a session with no open conversation', async () => {
  const badRating = await fetch(`${BASE}/chatbot/survey`, {
    method: 'POST', headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ market: 'PH', sessionId: 'whatever', overallRating: 'amazing' }),
  });
  expect(badRating.status).toBe(400);

  const noConversation = await fetch(`${BASE}/chatbot/survey`, {
    method: 'POST', headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ market: 'PH', sessionId: `never-chatted-${Date.now()}`, overallRating: 'good' }),
  });
  expect(noConversation.status).toBe(404);
});

test('admin Customer Feedback API lists the submitted response and summarizes it', async () => {
  const sessionId = `survey-${Date.now()}-c`;
  await simulate('is there a referral bonus?', sessionId);
  await simulate('ok thanks, bye', sessionId);
  await fetch(`${BASE}/chatbot/survey`, {
    method: 'POST', headers: { 'content-type': 'application/json' },
    body: JSON.stringify({
      market: 'PH', sessionId,
      overallRating: 'good', resolved: false,
      featureEnjoyed: 'promotions_bonuses', positiveReason: 'friendly_interaction',
    }),
  });

  const cookie = await login();
  const list = await (await fetch(`${BASE}/admin/api/markets/PH/feedback?rating=good`, { headers: { cookie } })).json() as {
    ok: boolean; feedback: Array<{ overallRating: string; resolved: boolean; featureEnjoyed: string; positiveReason: string }>;
  };
  expect(list.ok).toBe(true);
  expect(list.feedback.some((f) => f.overallRating === 'good' && f.resolved === false && f.featureEnjoyed === 'promotions_bonuses' && f.positiveReason === 'friendly_interaction')).toBe(true);

  const summary = await (await fetch(`${BASE}/admin/api/markets/PH/feedback/summary`, { headers: { cookie } })).json() as {
    ok: boolean; summary: { count: number; avgRating: number | null; resolvedPct: number | null };
  };
  expect(summary.ok).toBe(true);
  expect(summary.summary.count).toBeGreaterThanOrEqual(2); // the excellent + good responses from the earlier tests
  expect(summary.summary.avgRating).not.toBeNull();

  const unauthorized = await fetch(`${BASE}/admin/api/markets/PH/feedback`);
  expect(unauthorized.status).toBe(401);
});

// UAT QA-ADM-024 (2026-12-07): a brand served under this instance's market but
// whose chats live in its own market (JavaFX → JAVA) must have its rating
// filed under the conversation's market, or that market's Customer Feedback stays 0.
test('survey rating is stored under the conversation\'s own market', async () => {
  const sessionId = `survey-${Date.now()}-m`;
  const first = await simulate('how do I deposit?', sessionId);
  const conn = await db();
  const other = (await conn.query<{ id: number }>(`INSERT INTO markets (code, name, default_lang, ai_market) VALUES ('JVT', 'JVT', 'id', 'PH') RETURNING id`)).rows[0]!;
  await conn.query('UPDATE conversations SET market_id = $2 WHERE id = $1', [first.result.conversationId, other.id]);
  const r = await fetch(`${BASE}/chatbot/survey`, {
    method: 'POST', headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ market: 'PH', sessionId, overallRating: 'excellent', resolved: true }),
  });
  expect(r.status).toBe(200);
  const row = (await conn.query<{ market_id: number }>('SELECT market_id FROM feedback_responses WHERE conversation_id = $1', [first.result.conversationId])).rows[0];
  expect(row?.market_id).toBe(other.id);
});
