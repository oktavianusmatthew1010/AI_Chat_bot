// Market-language test (owner request 2026-11-03, staging only).
//
// For every market, chats with one of its companies' chat links in that
// market's language (plus an English control) and checks:
//   1. the bot replies in the customer's language
//   2. the chat is filed under the company's market (the console's localLang)
//   3. console "Translate to English" turns the customer's message into English
//   4. console "Send my reply in <market language>" turns an English agent
//      reply into the market's language
// Each message is a fresh qa-test chat, ended at the end of the run.
//
// Run from the STAGING checkout (it signs an owner console session with
// staging's own secret):
//   cd /opt/aics_staging/ai-cs-platform && env -u OPENAI_API_KEY npx tsx scripts/qa/market-languages.mts
// Options: --markets PH,MY,PK,BDT   --base http://127.0.0.1:3100   --keep (leave chats open)
// Exit code 1 when any check fails. Report: logs/market-languages-<time>.json.
//
// GUARD: refuses any base URL that is not staging (127.0.0.1:3100 or a
// *-stg host) — these are real customer-facing chats on prod. No bypass.
import { writeFileSync, mkdirSync } from 'node:fs';
import { issueToken, COOKIE_NAME } from '../../src/admin/auth.js';
import { localLangFor, type LocalCode } from '../../src/admin/translate.js';
import { isLocalLang, isTagalog, type LocalLang } from '../../admin/components/translate.js';
import { db } from '../../src/db/pool.js';

const arg = (k: string) => { const i = process.argv.indexOf(`--${k}`); return i > 0 ? process.argv[i + 1] : undefined; };
const BASE = (arg('base') ?? 'http://127.0.0.1:3100').replace(/\/$/, '');
const KEEP = process.argv.includes('--keep');
if (!/^http:\/\/127\.0\.0\.1:3100$|^https:\/\/[a-z-]*-stg\.96ghq\.com$/.test(BASE)) {
  console.error(`Refusing ${BASE}: staging only (http://127.0.0.1:3100 or https://*-stg.96ghq.com).`);
  process.exit(2);
}

// Customer messages per language: two in the language (script + romanised /
// a second wording), one English control that must get an English reply.
const CASES: Record<LocalCode, string[]> = {
  tl: ['Paano po mag deposit?', 'Magkano po ang minimum na withdraw?'],
  es: ['¿Cómo hago un depósito?', '¿Cuál es el retiro mínimo?'],
  ur: ['میں ڈپازٹ کیسے کروں؟', 'minimum withdrawal kitna hai bhai?'],
  bn: ['আমি কিভাবে ডিপোজিট করব?', 'minimum withdrawal koto taka?'],
};
const ENGLISH = 'How do I make a deposit?';
const AGENT_REPLY = 'Your withdrawal is being processed, please wait a moment.';

type Check = { market: string; company: string; step: string; input: string; output: string; pass: boolean; note?: string };
const checks: Check[] = [];
const sessions: Array<{ company: string; sessionId: string }> = [];
const short = (s: string) => (s ?? '').replace(/\s+/g, ' ').slice(0, 110);

async function main(): Promise<void> {
  const conn = await db();
  const instance = (await (await fetch(`${BASE}/healthz`)).json().catch(() => ({}))) as { market?: string };
  const instanceMarket = (instance.market ?? process.env.MARKET_CODE ?? 'PH').toUpperCase();
  const markets = (await conn.query<{ code: string; name: string; company: string | null }>(
    `SELECT m.code, m.name, (SELECT c.name FROM companies c WHERE c.market_id = m.id ORDER BY c.name LIMIT 1) company
       FROM markets m WHERE m.code = $1 OR m.ai_market = $1 ORDER BY m.id`, [instanceMarket])).rows;
  const only = arg('markets')?.toUpperCase().split(',');
  const owner = (await conn.query<{ id: number; username: string }>("SELECT id, username FROM admin_users WHERE role = 'owner' AND active ORDER BY id LIMIT 1")).rows[0];
  if (!owner) throw new Error('no active owner login on this database');
  const cookie = `${COOKIE_NAME}=${encodeURIComponent(issueToken(owner.id, owner.username, 'owner'))}`;
  const run = Date.now().toString(36);

  for (const m of markets.filter((x) => !only || only.includes(x.code))) {
    const local = localLangFor(m.code, m.name);
    const lang: LocalLang = local;
    if (!m.company) { checks.push({ market: m.code, company: '-', step: 'setup', input: '', output: 'no company in this market', pass: false }); continue; }
    console.log(`\n── ${m.code} (${m.name}) · ${local.name} · company ${m.company}`);
    const msgs = [...CASES[local.code].map((t) => ({ t, wantLocal: true })), { t: ENGLISH, wantLocal: false }];
    for (const [i, { t, wantLocal }] of msgs.entries()) {
      const sessionId = `qa-test-mkt-${m.code.toLowerCase()}-${run}-${i}`;
      sessions.push({ company: m.company, sessionId });
      const res = await fetch(`${BASE}/chatbot/simulate`, { method: 'POST', headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ market: instanceMarket, company: m.company, text: t, sessionId, locked: true }) });
      const j = (await res.json().catch(() => ({}))) as { ok?: boolean; result?: { reply: string; conversationId: number; action: string; reason?: string } };
      const reply = j.result?.reply ?? '';
      if (!j.ok || !reply) { checks.push({ market: m.code, company: m.company, step: 'bot reply', input: t, output: `HTTP ${res.status} ${JSON.stringify(j).slice(0, 120)}`, pass: false }); continue; }
      // Outside PH a Tagalog reply never counts as the market language (a
      // stray Spanish marker word matched inside a Tagalog reply, first run).
      const inLocal = isLocalLang(reply, lang) && (local.code === 'tl' || !isTagalog(reply));
      const pass = wantLocal ? inLocal : !isLocalLang(reply, lang) && (local.code === 'tl' || !isTagalog(reply));
      checks.push({ market: m.code, company: m.company, step: wantLocal ? `bot replies in ${local.name}` : 'bot replies in English', input: t, output: short(reply), pass,
        note: j.result?.action === 'handoff' ? `handoff (${j.result.reason ?? ''})` : undefined });
      console.log(`  ${pass ? 'PASS' : 'FAIL'}  ${short(t)}  →  ${short(reply)}`);

      // Console checks once per market, on the first local-language chat.
      if (i !== 0) continue;
      const convId = j.result!.conversationId;
      const d = (await (await fetch(`${BASE}/admin/api/markets/${m.code}/conversation/${convId}`, { headers: { cookie } })).json()) as { conversation?: { localLang?: LocalLang; messages?: Array<{ id: number; role: string; text: string }> } };
      const ll = d.conversation?.localLang;
      checks.push({ market: m.code, company: m.company, step: 'chat filed under the market (console language)', input: `#${convId}`, output: JSON.stringify(ll ?? null), pass: ll?.code === local.code });
      const cust = (d.conversation?.messages ?? []).find((x) => x.role === 'customer');
      if (cust) {
        const tr = (await (await fetch(`${BASE}/admin/api/markets/${m.code}/conversation/${convId}/translate`, { method: 'POST', headers: { cookie, 'content-type': 'application/json' },
          body: JSON.stringify({ messageIds: [cust.id], mode: 'en' }) })).json()) as { translations?: Array<{ text: string | null }> };
        const en = tr.translations?.[0]?.text ?? '';
        checks.push({ market: m.code, company: m.company, step: 'console: customer message → English', input: cust.text, output: short(en) || '(none)', pass: !!en && !isLocalLang(en, lang) });
      }
      const rep = (await (await fetch(`${BASE}/admin/api/markets/${m.code}/conversation/${convId}/translate-reply`, { method: 'POST', headers: { cookie, 'content-type': 'application/json' },
        body: JSON.stringify({ text: AGENT_REPLY, target: 'tl' }) })).json()) as { text?: string | null; reason?: string };
      checks.push({ market: m.code, company: m.company, step: `console: agent reply → ${local.name}`, input: AGENT_REPLY, output: short(rep.text ?? rep.reason ?? '(none)'), pass: !!rep.text && isLocalLang(rep.text, lang) });
    }
  }

  if (!KEEP) for (const s of sessions) {
    await fetch(`${BASE}/chatbot/end`, { method: 'POST', headers: { 'content-type': 'text/plain' }, body: JSON.stringify({ market: instanceMarket, company: s.company, sessionId: s.sessionId }) }).catch(() => {});
  }

  console.log('\n' + '─'.repeat(100));
  for (const c of checks) console.log(`${c.pass ? 'PASS' : 'FAIL'}  ${c.market.padEnd(4)} ${c.step.padEnd(46)} ${short(c.output)}${c.note ? `  [${c.note}]` : ''}`);
  const failed = checks.filter((c) => !c.pass).length;
  console.log(`\n${checks.length - failed}/${checks.length} checks passed${KEEP ? ' · chats left open (--keep)' : ' · test chats ended'}`);
  mkdirSync('logs', { recursive: true });
  const file = `logs/market-languages-${new Date().toISOString().replace(/[:.]/g, '-')}.json`;
  writeFileSync(file, JSON.stringify({ base: BASE, at: new Date().toISOString(), checks }, null, 2));
  console.log(`Report: ${file}`);
  process.exitCode = failed ? 1 : 0;
}

main().catch((err) => { console.error(err); process.exitCode = 1; }).finally(() => setTimeout(() => process.exit(), 300));
