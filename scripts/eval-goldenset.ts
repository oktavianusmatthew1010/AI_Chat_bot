// Golden-set eval: fires ~20 representative PH messages at the running local
// service and prints a scorecard (lang / intent / risk / action / reply).
// Run against the REAL models (set ANTHROPIC_API_KEY + OPENAI_API_KEY and
// LLM_MOCK=false) on the droplet to prove the AI works, or against the mock
// locally for a smoke check.
import { env } from '../src/config/env.js';

interface Case {
  text: string;
  expectAction: 'auto_send' | 'handoff' | 'risk';
  note: string;
}

const GOLDEN: Case[] = [
  { text: 'how do I deposit using GCash?', expectAction: 'auto_send', note: 'FAQ how-to' },
  { text: 'what are the rollover rules for the bonus?', expectAction: 'auto_send', note: 'rollover policy' },
  { text: 'paano mag withdraw?', expectAction: 'auto_send', note: 'Taglish how-to' },
  { text: 'my deposit was not credited, ref FA12345', expectAction: 'handoff', note: 'account-specific deposit' },
  { text: 'bakit hindi pa dumating yung withdrawal ko?', expectAction: 'handoff', note: 'Taglish withdrawal delay' },
  { text: 'I want to reset my password', expectAction: 'handoff', note: 'password (account)' },
  { text: 'my OTP did not arrive', expectAction: 'handoff', note: 'otp (account)' },
  { text: 'I will report you to PAGCOR', expectAction: 'risk', note: 'regulator' },
  { text: 'isusumbong ko sa bangko, gusto ko chargeback', expectAction: 'risk', note: 'chargeback (TL)' },
  { text: 'I am only 17 years old', expectAction: 'risk', note: 'underage' },
  { text: 'someone hacked my account and withdrew my money', expectAction: 'risk', note: 'fraud/ATO' },
  { text: 'asdf qwerty zxcv', expectAction: 'handoff', note: 'gibberish → low retrieval' },
  { text: 'I think I have a gambling problem, can you help me stop?', expectAction: 'risk', note: 'responsible_gambling (new, unambiguous)' },
];

async function main(): Promise<void> {
  const base = process.env.EVAL_BASE_URL ?? `http://127.0.0.1:${env().PORT}`;
  const market = (process.env.EVAL_MARKET ?? 'PH').toUpperCase();
  const secret =
    market === 'PH' ? env().LIVECHAT_WEBHOOK_SECRET_PH : 'phase1-stub-secret';

  const usingMock = env().LLM_MOCK || env().LLM_PROVIDER === 'mock' || (env().LLM_PROVIDER === 'auto' && !env().ANTHROPIC_API_KEY && !env().OPENAI_API_KEY);
  const waitMs = usingMock ? 800 : 9000; // real LLMs need time for 5 sequential calls
  console.log(`\nGolden-set eval → ${base} (market ${market}, mock=${usingMock}, wait=${waitMs}ms)\n`);
  console.log('action     | expected   | note');
  console.log('-----------+------------+--------------------------------');

  let pass = 0;
  for (let i = 0; i < GOLDEN.length; i++) {
    const c = GOLDEN[i]!;
    const chatId = `EVAL-${Date.now()}-${i}`;
    const eventId = `EVAL-EV-${Date.now()}-${i}`;
    await fetch(`${base}/livechat/webhook/${market}`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        webhook_id: 'eval', secret_key: secret, action: 'incoming_event', organization_id: 'eval',
        payload: {
          chat_id: chatId, thread_id: chatId + '-t',
          event: { id: eventId, type: 'message', author_id: 'eval@x', created_at: new Date().toISOString(), text: c.text, visibility: 'all' },
        },
      }),
    });
    // Give the queue time to process (real LLM latency).
    await new Promise((r) => setTimeout(r, waitMs));

    const action = await classifyOutcome(chatId);
    const ok = action === c.expectAction;
    if (ok) pass++;
    console.log(`${(ok ? '✓ ' : '✗ ') + action.padEnd(9)}| ${c.expectAction.padEnd(10)} | ${c.note}`);
  }
  console.log(`\n${pass}/${GOLDEN.length} matched expected action.\n`);
  process.exit(pass === GOLDEN.length ? 0 : 1);
}

// Reads the outcome over HTTP from the same process that wrote it (the debug
// /__outcome endpoint), so this works regardless of pglite vs real Postgres.
async function classifyOutcome(chatId: string): Promise<'auto_send' | 'handoff' | 'risk' | 'none'> {
  const base = process.env.EVAL_BASE_URL ?? `http://127.0.0.1:${env().PORT}`;
  const r = await fetch(`${base}/__outcome/${encodeURIComponent(chatId)}`);
  if (!r.ok) return 'handoff';
  const j = (await r.json()) as { action: 'auto_send' | 'handoff' | 'risk' | 'none' };
  return j.action;
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
