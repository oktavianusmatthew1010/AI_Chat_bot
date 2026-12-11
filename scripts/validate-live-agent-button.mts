// Validator for the smart "Live Agent" button (docs/live-agent-button-logic.md).
// Drives real web-widget chats against a running API (staging by default)
// through /chatbot/simulate, reads the card back from /chatbot/history, and
// checks it against the doc's rules:
//   L1 (hard)  — every card matches the doc rules applied to the topic/mood
//                labels the pipeline actually stored for that chat (§3, §4),
//                or carries both buttons when the mode is not "smart" (§5).
//                Typing "live agent" still hands off (§2).
//   L2 (hard)  — a pipeline.live_agent_button metric row exists for every
//                smart-mode card seen (§6).
//   Scenario   — the doc's §7 chats give the expected result. Soft: the LLM
//                may label a message differently (e.g. mood "neutral" for an
//                angry line); reported as WARN with the labels, FAIL with
//                --strict.
//
// Run (staging):
//   su - aics -c "cd /opt/aics_staging/ai-cs-platform && env -u OPENAI_API_KEY npx tsx scripts/validate-live-agent-button.mts"
// Options:
//   --base <url>       API to test (default http://127.0.0.1:3100, staging)
//   --brand <name>     widget brand (default WINMAYA)
//   --lang <tl|en|all> which test chats to run (default all): Tagalog #1–8,
//                      English #11–18 (the same cases, in English)
//   --only <n,n>       run only these scenario numbers
//   --check-always     also switch live_agent_button_mode to "always" for one
//                      chat, expect both buttons, then restore the old value
//   --strict           scenario mismatches fail the run too
//   --allow-prod       see the guard below
//
// GUARD: refuses to run when the DB this script reads is production (`aics`).
// Protects against test chats in the prod queue (a handoff scenario reaches
// real agents) and against --check-always flipping the prod setting. False
// trigger: a deliberate prod check of the hidden-button path — pass
// --allow-prod (and --only with scenarios that don't hand off).
import { db } from '../src/db/pool.js';
import { sameQuestion } from '../src/pipeline/index.js';

const argv = process.argv.slice(2);
const flag = (n: string) => argv.includes(n);
const opt = (n: string) => { const i = argv.indexOf(n); return i >= 0 ? argv[i + 1] : undefined; };
const BASE = (opt('--base') ?? 'http://127.0.0.1:3100').replace(/\/$/, '');
const BRAND = opt('--brand') ?? 'WINMAYA';
const MARKET = 'PH';
const ONLY = opt('--only')?.split(',').map(Number);
const LANG = (opt('--lang') ?? 'all').toLowerCase();
if (!['tl', 'en', 'all'].includes(LANG)) { console.error('--lang must be tl, en or all'); process.exit(2); }
const STRICT = flag('--strict');

type Expect = 'shown' | 'hidden' | 'handoff' | 'no card';
interface Scenario { name: string; doc: string; msgs: Array<{ text: string; expect: Expect | Expect[] }> }

const SCENARIOS: Scenario[] = [
  { name: 'Normal answered question', doc: '§2 row 1', msgs: [
    { text: 'paano mag deposit gamit gcash?', expect: 'hidden' },
  ] },
  { name: 'Mood turns from normal to upset', doc: '§4 / §7', msgs: [
    { text: 'paano mag deposit gamit gcash?', expect: 'hidden' },
    { text: 'napakabagal ng serbisyo nyo nakakainis na talaga kayo!!', expect: 'shown' },
  ] },
  // An angry opener with no topic gets the complaint probe — a question, and
  // no card follows a question (§2: the card follows a finished answer).
  { name: 'Angry from the first message', doc: '§4 angry/critical', msgs: [
    { text: 'ANG TAGAL NYO SUMAGOT!!! nakakagalit na talaga, ayusin nyo naman serbisyo nyo!!!', expect: ['shown', 'no card'] },
  ] },
  { name: 'Same question asked again', doc: '§3 / §7', msgs: [
    { text: 'paano mag claim ng daily free?', expect: 'hidden' },
    { text: 'saan po makikita yung daily free?', expect: 'shown' },
  ] },
  { name: 'Different topics stay hidden', doc: '§3 (no repeat)', msgs: [
    { text: 'paano mag deposit gamit gcash?', expect: 'hidden' },
    { text: 'ano po ang minimum na withdrawal?', expect: 'hidden' },
  ] },
  // Staging #2516 (owner 2026-10-28): several different how-to questions, all
  // answered, calm — the button must never show, though they share one label.
  { name: 'Many different questions, calm (#2516)', doc: '§3 same label ≠ same question', msgs: [
    { text: 'paano mag add ng e-wallet sa account ko?', expect: ['hidden', 'no card'] },
    { text: 'ano po ang minimum na withdrawal?', expect: ['hidden', 'no card'] },
    { text: 'paano mag deposit gamit paymaya?', expect: ['hidden', 'no card'] },
    { text: 'pwede po ba mag deposit gamit ibang payment method bukod sa gcash at paymaya?', expect: ['hidden', 'no card'] },
    { text: 'paano po mag withdraw?', expect: ['hidden', 'no card'] },
  ] },
  { name: 'Typing "live agent" still hands off', doc: '§2 note', msgs: [
    { text: 'paano mag deposit gamit gcash?', expect: 'hidden' },
    { text: 'live agent po', expect: 'handoff' },
  ] },
];

// The same cases in English (numbered 11–18). The card's English buttons are
// "No, close chat" / "Yes, Live Agent".
const SCENARIOS_EN: Scenario[] = [
  { name: 'EN — Normal answered question', doc: '§2 row 1', msgs: [
    { text: 'How do I deposit using GCash?', expect: 'hidden' },
  ] },
  { name: 'EN — Mood turns from normal to upset', doc: '§4 / §7', msgs: [
    { text: 'How do I deposit using GCash?', expect: 'hidden' },
    { text: 'Your service is so slow, this is really annoying!!', expect: 'shown' },
  ] },
  { name: 'EN — Angry from the first message', doc: '§4 angry/critical', msgs: [
    { text: 'WHY ARE YOUR REPLIES SO SLOW!!! I am so angry, fix your service already!!!', expect: ['shown', 'no card'] },
  ] },
  { name: 'EN — Same question asked again', doc: '§3', msgs: [
    { text: 'How do I claim the daily free?', expect: 'hidden' },
    { text: 'Where can I find the daily free?', expect: 'shown' },
  ] },
  { name: 'EN — Different topics stay hidden', doc: '§3 (no repeat)', msgs: [
    { text: 'How do I deposit using GCash?', expect: 'hidden' },
    { text: 'What is the minimum withdrawal?', expect: 'hidden' },
  ] },
  { name: 'EN — Many different questions, calm (#2516)', doc: '§3 same label ≠ same question', msgs: [
    { text: 'How do I add an e-wallet to my account?', expect: ['hidden', 'no card'] },
    { text: 'What is the minimum withdrawal amount?', expect: ['hidden', 'no card'] },
    { text: 'How do I deposit using PayMaya?', expect: ['hidden', 'no card'] },
    { text: 'Can I deposit using a payment method other than GCash or PayMaya?', expect: ['hidden', 'no card'] },
    { text: 'How can I withdraw?', expect: ['hidden', 'no card'] },
  ] },
  { name: 'EN — Typing "live agent" still hands off', doc: '§2 note', msgs: [
    { text: 'How do I deposit using GCash?', expect: 'hidden' },
    { text: 'live agent please', expect: 'handoff' },
  ] },
];

// The doc's rules, written from the doc (not the pipeline's decision function),
// so a drift between the code and the doc shows up here. Only the word
// comparison ("same question", §3) is the pipeline's own.
const NO_TOPIC = new Set(['greeting', 'smalltalk', 'thanks', 'closing']);
function docRule(turns: Array<{ intent: string | null; sentiment: string | null; text: string | null }>): { show: boolean; why: string } {
  const cur = turns[turns.length - 1];
  if (!cur) return { show: false, why: 'no_turn' };
  if (cur.sentiment === 'angry' || cur.sentiment === 'critical') return { show: true, why: 'mood' };
  if (cur.sentiment === 'frustrated' && turns.slice(0, -1).some((t) => t.sentiment === 'neutral' || t.sentiment === 'positive')) {
    return { show: true, why: 'mood_shift' };
  }
  if (cur.intent && !NO_TOPIC.has(cur.intent)
    && turns.slice(0, -1).some((t) => t.intent === cur.intent && sameQuestion(t.text, cur.text))) return { show: true, why: 'same_question' };
  return { show: false, why: 'answered' };
}

async function post(path: string, body: unknown): Promise<any> {
  const res = await fetch(BASE + path, {
    method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body),
    signal: AbortSignal.timeout(180_000),
  });
  const json = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(`${path} ${res.status} ${JSON.stringify(json).slice(0, 200)}`);
  return json;
}

async function send(sessionId: string, text: string): Promise<any> {
  // The staging LLM times out now and then — one retry.
  for (let attempt = 1; ; attempt++) {
    try {
      return (await post('/chatbot/simulate', { market: MARKET, company: BRAND, sessionId, text, locked: true })).result;
    } catch (err) {
      if (attempt >= 2) throw err;
      console.log(`    (retrying after: ${String(err).slice(0, 120)})`);
    }
  }
}

async function card(sessionId: string): Promise<{ title: string; buttons: string[] } | null> {
  const q = new URLSearchParams({ market: MARKET, company: BRAND, sessionId });
  const res = await fetch(`${BASE}/chatbot/history?${q}`, { signal: AbortSignal.timeout(30_000) });
  return ((await res.json()) as { card?: { title: string; buttons: string[] } | null }).card ?? null;
}

const short = (s: string, n = 90) => s.replace(/\s+/g, ' ').trim().slice(0, n);

async function main(): Promise<void> {
  const conn = await db();
  const dbName = (await conn.query<{ d: string }>('SELECT current_database() d')).rows[0]!.d;
  if (dbName === 'aics' && !flag('--allow-prod')) {
    console.error('Refusing to run: this is the production DB (aics). Run from the staging checkout, or pass --allow-prod (see the GUARD note).');
    process.exit(2);
  }
  const modeRow = (await conn.query<{ value: unknown }>(
    "SELECT value FROM config_overrides WHERE market = $1 AND key = 'live_agent_button_mode'", [MARKET])).rows[0];
  const mode = (modeRow?.value as string | undefined) ?? '(not set → always)';
  const startedAt = new Date();
  console.log(`Live Agent button validator — API ${BASE}, DB ${dbName}, brand ${BRAND}, mode ${JSON.stringify(mode)}\n`);

  const hard: string[] = [];
  const soft: string[] = [];
  let smartCards = 0;
  const run = Date.now().toString(36);

  async function runScenario(no: number, sc: Scenario, smart: boolean): Promise<void> {
    const sessionId = `qa-test-lab-${run}-${no}`;
    console.log(`#${no} ${sc.name}  (${sc.doc})  session ${sessionId}`);
    try {
      for (const m of sc.msgs) {
        const r = await send(sessionId, m.text);
        const c = await card(sessionId);
        // The id from the reply, not a key built here: the server stores the
        // brand under its own spelling ("Winmaya"), not what was sent.
        const convId = Number(r?.conversationId);
        if (!convId) throw new Error(`no conversationId in the /chatbot/simulate reply for "${m.text}"`);
        const turns = (await conn.query<{ intent: string | null; sentiment: string | null; text: string | null }>(
          `SELECT intent, sentiment_label sentiment, text FROM messages
            WHERE conversation_id = $1 AND role = 'customer' ORDER BY id DESC LIMIT 8`, [convId])).rows.reverse();
        const last = turns[turns.length - 1];
        const rule = docRule(turns);
        const human = !!c && c.buttons.length > 1;
        const got = r?.action === 'handoff' ? 'handoff' : !c ? 'no card' : human ? 'shown' : 'hidden';
        console.log(`  MEMBER: ${m.text}`);
        console.log(`    AI: ${short(r?.reply ?? r?.pausedNotice ?? '(no reply)')}`);
        console.log(`    labels: topic=${last?.intent ?? '-'} mood=${last?.sentiment ?? '-'}   card: ${c ? JSON.stringify(c.buttons) : 'none'}`);

        // L1 — the card follows the doc rule for the stored labels.
        let l1 = 'ok';
        if (c && r?.action !== 'handoff') {
          const want = smart ? rule.show : true;
          if (human !== want) {
            l1 = 'FAIL';
            hard.push(`#${no} "${m.text}": Live Agent button ${human ? 'shown' : 'hidden'}, doc rule says ${want ? 'shown' : 'hidden'} (${smart ? rule.why : 'mode always'})`);
          }
          if (smart) smartCards++;
        }
        if (m.expect === 'handoff' && r?.action !== 'handoff') {
          l1 = 'FAIL';
          hard.push(`#${no} "${m.text}": expected a handoff, got ${got}`);
        }
        // Scenario expectation (LLM-label dependent).
        const want = ([] as Expect[]).concat(smart || m.expect === 'handoff' ? m.expect : 'shown');
        const sc_ok = want.includes(got);
        if (!sc_ok && m.expect !== 'handoff') {
          soft.push(`#${no} "${m.text}": expected ${want.join('/')}, got ${got} (topic=${last?.intent ?? '-'}, mood=${last?.sentiment ?? '-'}, rule=${rule.why})`);
        }
        console.log(`    expected ${want.join('/')} → got ${got}   [rule ${smart ? rule.why : 'always'}: ${l1}] [scenario: ${sc_ok ? 'ok' : 'WARN'}]`);
      }
    } catch (err) {
      hard.push(`#${no} ${sc.name}: ${String(err).slice(0, 200)}`);
      console.log(`    ERROR ${String(err).slice(0, 200)}`);
    } finally {
      await post('/chatbot/end', { market: MARKET, company: BRAND, sessionId }).catch(() => undefined);
      console.log('');
    }
  }

  const smart = mode === 'smart';
  const sets: Array<[number, Scenario[]]> = [];
  if (LANG !== 'en') sets.push([1, SCENARIOS]);
  if (LANG !== 'tl') sets.push([11, SCENARIOS_EN]);
  for (const [first, list] of sets) {
    for (const [i, sc] of list.entries()) {
      if (ONLY && !ONLY.includes(first + i)) continue;
      await runScenario(first + i, sc, smart);
    }
  }

  // §5 — mode "always" brings the button back on every answer.
  if (flag('--check-always')) {
    console.log('§5 check: switching live_agent_button_mode to "always" for one chat');
    await conn.query(
      `INSERT INTO config_overrides (market, key, value, updated_by) VALUES ($1, 'live_agent_button_mode', '"always"'::jsonb, 'validate-live-agent-button')
       ON CONFLICT (market, key) DO UPDATE SET value = EXCLUDED.value, updated_by = EXCLUDED.updated_by, updated_at = now()`, [MARKET]);
    try {
      await new Promise((r) => setTimeout(r, 6_000)); // config cache TTL is 5 s
      await runScenario(99, { name: 'Mode "always" — button after a normal answer', doc: '§5', msgs: [
        { text: 'paano mag deposit gamit gcash?', expect: 'shown' },
      ] }, false);
    } finally {
      if (modeRow) {
        await conn.query("UPDATE config_overrides SET value = $2::jsonb, updated_at = now() WHERE market = $1 AND key = 'live_agent_button_mode'",
          [MARKET, JSON.stringify(modeRow.value)]);
      } else {
        await conn.query("DELETE FROM config_overrides WHERE market = $1 AND key = 'live_agent_button_mode'", [MARKET]);
      }
      console.log(`  restored live_agent_button_mode to ${JSON.stringify(modeRow?.value ?? null)}\n`);
    }
  }

  // L2 — every smart-mode card left a metric row (§6).
  if (smart) {
    const rows = (await conn.query<{ why: string; shown: string; n: number }>(
      `SELECT value->>'why' why, value->>'shown' shown, count(*)::int n FROM metrics_events
        WHERE kind = 'pipeline.live_agent_button' AND created_at >= $1 GROUP BY 1, 2 ORDER BY 3 DESC`, [startedAt])).rows;
    const n = rows.reduce((a, r) => a + r.n, 0);
    console.log(`Metrics since start: ${rows.map((r) => `${r.why}/${r.shown}=${r.n}`).join(', ') || 'none'}`);
    if (n < smartCards) hard.push(`metrics: ${n} pipeline.live_agent_button rows for ${smartCards} smart cards seen`);
  }

  console.log('\n=== Summary ===');
  for (const f of hard) console.log(`FAIL  ${f}`);
  for (const w of soft) console.log(`${STRICT ? 'FAIL' : 'WARN'}  ${w}`);
  const failed = hard.length > 0 || (STRICT && soft.length > 0);
  console.log(failed ? '\nRESULT: FAIL' : `\nRESULT: PASS${soft.length ? ` (${soft.length} scenario warning(s) — LLM labels differed, card still followed the rules)` : ''}`);
  await conn.close();
  process.exit(failed ? 1 : 0);
}

main().catch((err) => {
  console.error('live agent button validator crashed:', err);
  process.exit(1);
});
