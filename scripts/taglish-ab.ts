// Taglish reply-quality A/B harness.
// Runs a set of PH customer messages through N models (OpenAI gpt-* or
// Anthropic claude-*), each using the REAL voice pack + grounding context,
// and writes a side-by-side markdown for a native-speaker blind rating.
//
// Usage:
//   OPENAI_API_KEY=... ANTHROPIC_API_KEY=... \
//   npm run taglish:ab -- --models gpt-5.2,gpt-5.4,gpt-4o-mini,claude-sonnet-4-6
//
// Models route by name: gpt-* → OpenAI, claude-* → Anthropic, mock → mock.
import { writeFileSync } from 'node:fs';
import { env } from '../src/config/env.js';
import { buildSystem } from '../src/pipeline/stages/generate.js';

// Representative PH cases with grounding context (so replies are graded on
// STYLE/accuracy, not retrieval). Mix of FAQ, account, emotional, Taglish.
const CASES: Array<{ id: string; lang: string; context: string; message: string }> = [
  { id: 'faq-deposit-en', lang: 'en', context: 'To deposit, log in, tap Deposit, choose GCash/Maya/bank, enter the amount. Deposits usually credit within 5 minutes.', message: 'how do I deposit using GCash?' },
  { id: 'faq-withdraw-tl', lang: 'tl', context: 'To withdraw: log in, tap Withdraw, choose payout method, enter amount, confirm. Requires completed identity verification. Processing depends on the channel.', message: 'paano mag withdraw? bago lang ako dito' },
  { id: 'bonus-rollover-taglish', lang: 'tl', context: 'A bonus with 10x rollover means you must wager 10 times the (deposit + bonus) before withdrawal. Exact figure shown in the Promotions tab.', message: 'boss bakit di ko ma withdraw yung bonus ko? ano yung rollover?' },
  { id: 'balance-verified-tl', lang: 'tl', context: 'Account data (verified): Current balance: 1520.50 PHP', message: 'magkano na po laman ng account ko?' },
  { id: 'deposit-delay-emotional', lang: 'tl', context: 'Last deposit: 500 via GCash, status pending, ref FA240808. Deposits usually credit within 5 minutes.', message: 'GRABE 1 oras na wala pa rin yung 500 ko!!! niloloko nyo ba ako??' },
  { id: 'how-play-en', lang: 'en', context: 'New players: register, verify identity, make a first deposit, then choose a game from the lobby. Set deposit limits anytime in Settings.', message: 'first time here, how do I start playing?' },
];

interface ModelOut { reply: string; ok: boolean; note?: string; ms: number }

async function callOpenAI(model: string, system: string, user: string): Promise<ModelOut> {
  const t0 = Date.now();
  // GPT-5.x renamed max_tokens → max_completion_tokens and needs more room
  // (reasoning tokens). gpt-4o keeps max_tokens.
  const isV5 = /^gpt-5/.test(model);
  const tokenParam = isV5 ? { max_completion_tokens: 2000 } : { max_tokens: 600 };
  try {
    const r = await fetch('https://api.openai.com/v1/chat/completions', {
      method: 'POST',
      headers: { Authorization: `Bearer ${env().OPENAI_API_KEY}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({ model, ...tokenParam, response_format: { type: 'json_object' }, messages: [{ role: 'system', content: system }, { role: 'user', content: user }] }),
    });
    if (!r.ok) return { reply: '', ok: false, note: `${r.status} ${(await r.text()).slice(0, 120)}`, ms: Date.now() - t0 };
    const j = (await r.json()) as { choices: Array<{ message: { content: string } }> };
    return { reply: extractReply(j.choices[0]?.message?.content ?? ''), ok: true, ms: Date.now() - t0 };
  } catch (e) { return { reply: '', ok: false, note: String(e).slice(0, 120), ms: Date.now() - t0 }; }
}

async function callAnthropic(model: string, system: string, user: string): Promise<ModelOut> {
  const t0 = Date.now();
  try {
    const r = await fetch('https://api.anthropic.com/v1/messages', {
      method: 'POST',
      headers: { 'x-api-key': env().ANTHROPIC_API_KEY ?? '', 'anthropic-version': '2023-06-01', 'Content-Type': 'application/json' },
      body: JSON.stringify({ model, max_tokens: 600, system, messages: [{ role: 'user', content: user }] }),
    });
    if (!r.ok) return { reply: '', ok: false, note: `${r.status} ${(await r.text()).slice(0, 120)}`, ms: Date.now() - t0 };
    const j = (await r.json()) as { content: Array<{ text: string }> };
    return { reply: extractReply(j.content[0]?.text ?? ''), ok: true, ms: Date.now() - t0 };
  } catch (e) { return { reply: '', ok: false, note: String(e).slice(0, 120), ms: Date.now() - t0 }; }
}

function extractReply(raw: string): string {
  try {
    const m = raw.match(/\{[\s\S]*\}/);
    if (m) return String(JSON.parse(m[0]).reply ?? raw);
  } catch { /* fall through */ }
  return raw.trim();
}

async function run(model: string, system: string, user: string): Promise<ModelOut> {
  if (model.startsWith('gpt')) return callOpenAI(model, system, user);
  if (model.startsWith('claude')) return callAnthropic(model, system, user);
  return { reply: '(unknown provider for model)', ok: false, ms: 0 };
}

async function main(): Promise<void> {
  const i = process.argv.indexOf('--models');
  const models = (i >= 0 ? process.argv[i + 1] : 'gpt-5.2,gpt-5.4,gpt-4o-mini')!.split(',').map((s) => s.trim());
  const system = buildSystem();

  const lines: string[] = ['# Taglish reply A/B — blind rating sheet', '', `Models: ${models.join(', ')}`, `Generated: ${new Date().toISOString()}`, '', 'Rate each reply 1-5 on: **accuracy**, **naturalness (sounds human)**, **tone/brand fit**. A native Tagalog speaker should fill the scores.', ''];

  for (const c of CASES) {
    const user = [`CUSTOMER_LANGUAGE_DETECTED: ${c.lang}`, `CONTEXT:\n${c.context}`, `CUSTOMER_MESSAGE: ${c.message}`, 'Reply in warm, natural Taglish by DEFAULT (sound like a real Filipino agent, not a bot) — even if the message is in English — unless the customer clearly prefers pure English. Answer ONLY from CONTEXT.'].join('\n\n');
    lines.push(`## Case: ${c.id}`, `**Customer (${c.lang}):** ${c.message}`, '');
    for (const model of models) {
      const out = await run(model, system, user);
      lines.push(`### ${model}${out.ok ? ` (${out.ms}ms)` : ' — ERROR'}`);
      lines.push(out.ok ? `> ${out.reply.replace(/\n/g, '\n> ')}` : `> ⚠️ ${out.note}`);
      lines.push('', '| accuracy | naturalness | tone/brand |', '|---|---|---|', '|   |   |   |', '');
    }
    lines.push('---', '');
  }

  const path = 'docs/taglish-ab-results.md';
  writeFileSync(path, lines.join('\n'));
  console.log(`Wrote ${path} (${CASES.length} cases × ${models.length} models)`);
}

main().catch((e) => { console.error(e); process.exit(1); });
