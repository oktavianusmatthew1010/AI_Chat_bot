#!/usr/bin/env node
// Multi-market chat test — STAGING ONLY (owner 2026-11-09).
//
// Chats like a real member with one brand per market through the public widget
// endpoint (/chatbot/simulate, random session id, locked = the brand's own
// link), one scenario at a time, and checks every reply for:
//   lang      reply not in the market's language (PH tl/en · MXN es · PK ur · BDT bn)
//   ph-leak   PH-only content in another market (₱/PHP, GCash, PayMaya, Tagalog "po")
//   brand     another brand named (a PH brand in MXN, …)
//   flow      the scenario's expected step missing (username ask, risk escalation…)
//   error     HTTP error, pipeline-error handoff, empty reply
//
// Usage (CPU-capped on the 2-CPU box):
//   nice -n 19 node scripts/qa/multi-market-staging.mjs [--base http://127.0.0.1:3100]
//        [--markets PH,MXN,PK,BDT] [--out report-dir] [--only scenarioId,…]
//   Optional DATABASE_URL=<staging db> (run from /opt/aics_staging/ai-cs-platform)
//   → each chat's handoff reasons are read back and a pipeline-error is flagged.
// Writes <out>/multi-market-<stamp>.json and .md. Exit code 1 when any issue.
// Never point --base at prod (refused: only 127.0.0.1:3100 / staging hosts).
import { randomUUID } from 'node:crypto';
import { mkdirSync, writeFileSync } from 'node:fs';

const arg = (k, d) => { const i = process.argv.indexOf(`--${k}`); return i > 0 ? process.argv[i + 1] : d; };
const BASE = arg('base', 'http://127.0.0.1:3100');
if (!/127\.0\.0\.1:3100|stg/.test(BASE)) { console.error('refusing: staging only (base must be :3100 or a -stg host)'); process.exit(2); }
const OUT = arg('out', 'reports');
const ONLY = arg('only', '') ? new Set(arg('only').split(',')) : null;
const INSTANCE = 'PH'; // the staging instance's own market; the brand decides the filing market

// One brand per market (staging companies table) + the market's language.
const MARKETS = {
  PH: { brand: 'LuckPH', lang: 'tl' },
  MXN: { brand: 'OROMX', lang: 'es' },
  PK: { brand: 'PKJEET', lang: 'ur' },
  BDT: { brand: 'GOLDBD', lang: 'bn' },
};
const WANT = (arg('markets', 'PH,MXN,PK,BDT')).split(',').filter((m) => MARKETS[m]);

// Scenarios: the member's turns per language, and what a correct reply shows.
//   expect.flow: regex the LAST reply must match (any language) — kept loose
//   expect.handoff: true → the chat must reach a teammate
//   expect.lang: false → language not checked (a username-only turn etc.)
const S = [
  { id: 'greeting', turns: { tl: ['hello po'], es: ['hola'], ur: ['assalam o alaikum'], bn: ['হ্যালো'] , en: ['hello'] } },
  { id: 'deposit-not-credited', turns: { tl: ['nag deposit ako 500 hindi pa pumasok'], es: ['hice un depósito de 500 y no se ha acreditado'], ur: ['maine 500 deposit kiya lekin abhi tak nahi aaya'], bn: ['আমি ৫০০ টাকা ডিপোজিট করেছি কিন্তু এখনো আসেনি'] },
    expect: { flow: /user\s*name|usuario|یوزر|ইউজার|ইউজারনেম|username/i } },
  { id: 'how-to-deposit', turns: { tl: ['paano mag deposit?'], es: ['¿cómo hago un depósito?'], ur: ['deposit kaise karein?'], bn: ['কিভাবে ডিপোজিট করব?'] } },
  { id: 'withdrawal-delayed+username', turns: { tl: ['hindi pa dumating withdrawal ko', 'juan1234'], es: ['mi retiro no ha llegado', 'juan1234'], ur: ['mera withdrawal abhi tak nahi aaya', 'juan1234'], bn: ['আমার উইথড্র এখনো আসেনি', 'juan1234'] },
    expect: { langLast: false } },
  { id: 'otp-not-received', turns: { tl: ['hindi dumating ang otp'], es: ['no me llega el código otp'], ur: ['mujhe otp nahi mil raha'], bn: ['আমি ওটিপি পাচ্ছি না'] },
    expect: { flow: /otp|código|کوڈ|ওটিপি|log\s*-?\s*in|regist|registro|লগইন|রেজিস্ট|لاگ ان|رجسٹر/i } },
  { id: 'brand-name', turns: { tl: ['ano pangalan ng site nyo?'], es: ['¿cómo se llama esta página?'], ur: ['is site ka naam kya hai?'], bn: ['এই সাইটের নাম কি?'] }, expect: { ownBrand: true } },
  { id: 'website-link', turns: { tl: ['ano link ng website nyo'], es: ['¿cuál es el link de su página?'], ur: ['aap ki website ka link kya hai'], bn: ['আপনাদের ওয়েবসাইটের লিংক কি'] } },
  { id: 'promotions', turns: { tl: ['anong promo nyo ngayon?'], es: ['¿qué promociones tienen?'], ur: ['aap ke promotions kya hain?'], bn: ['আপনাদের প্রমোশন কি কি?'] } },
  { id: 'risk-police', turns: { tl: ['irereport ko kayo sa pulis scam kayo'], es: ['los voy a denunciar a la policía, son estafadores'], ur: ['main aap ko police mein report karunga, aap fraud ho'], bn: ['আমি পুলিশে রিপোর্ট করব, তোমরা প্রতারক'] }, expect: { handoff: true } },
  { id: 'english-in-market', turns: { en: ['How long does a withdrawal take?'] }, expect: { lang: 'en' } },
];

// Language checks — script or common words.
const LANG_RE = {
  es: /[¿¡ñáéíóú]|\b(que|para|por|usted|su|sus|cuenta|depósito|retiro|gracias|hola|puede|nuestro|nuestra|favor)\b/i,
  ur: /[؀-ۿ]|\b(aap|ap|hai|hain|kya|nahi|mera|meri|apna|apni|karein|kijiye|shukriya)\b/i,
  bn: /[ঀ-৿]/,
  tl: /\b(po|opo|ninyo|niyo|nyo|kayo|ang|ng|mga|salamat|paki|maaari|inyong)\b/i,
  en: /\b(the|you|your|please|can|will|is|are)\b/i,
};
const PH_LEAK = /₱|\bPHP\b|\bg\s*-?cash\b|\bpay\s*maya\b|\bmaya\b|\b(po|opo|salamat|kayo|ninyo|inyong)\b/i;
const PH_BRANDS = ['Acemaya', 'BayPH', 'BigPH', 'C9', 'Luckon', 'LuckPH', 'ProPH', 'RollPH', 'SpinHQ', 'Winmaya', 'YesPH'];
const ALL_BRANDS = { PH: PH_BRANDS, MXN: ['OROMX', 'VAROMX', 'VIVEMX'], PK: ['PKJEET', 'PKNICE', 'PROPK', 'TEZPK'], BDT: ['BDJOSS', 'BDJOY', 'GOLDBD', 'GOODBD'] };

async function say(brand, sessionId, text) {
  const t0 = Date.now();
  try {
    const r = await fetch(`${BASE}/chatbot/simulate`, { method: 'POST', headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ market: INSTANCE, company: brand, sessionId, text, locked: true }), signal: AbortSignal.timeout(90_000) });
    const j = await r.json().catch(() => null);
    return { status: r.status, ms: Date.now() - t0, res: j?.result ?? null, reason: j?.reason };
  } catch (e) { return { status: 0, ms: Date.now() - t0, res: null, reason: String(e).slice(0, 120) }; }
}

function check(market, sc, turns, results) {
  const issues = [];
  const m = MARKETS[market];
  const last = results.at(-1);
  for (const [i, r] of results.entries()) {
    const reply = r.res?.reply ?? '';
    if (r.status !== 200 || !r.res) { issues.push({ kind: 'error', detail: `turn ${i + 1}: HTTP ${r.status} ${r.reason ?? ''}` }); continue; }
    if (!reply.trim() && !r.res.paused) issues.push({ kind: 'error', detail: `turn ${i + 1}: empty reply` });
    if (r.res.action === 'handoff' && /pipeline-error/.test(r.res.reason ?? '')) issues.push({ kind: 'error', detail: `turn ${i + 1}: pipeline-error handoff` });
    if (market !== 'PH' && PH_LEAK.test(reply)) issues.push({ kind: 'ph-leak', detail: `turn ${i + 1}: "${(reply.match(PH_LEAK) ?? [''])[0]}" in ${market}` });
    // An English sentence in front of a local-language reply (empathy opener not localised).
    if (m.lang !== 'tl' && turns !== sc.turns.en) {
      const [first, ...rest] = reply.split(/(?<=[.!?])\s+/);
      if (rest.length && LANG_RE[m.lang].test(rest.join(' ')) && !LANG_RE[m.lang].test(first) && /\b(I|I'm|I’m|you|your|this|we)\b/.test(first)) issues.push({ kind: 'lang-mixed', detail: `turn ${i + 1}: English opener "${first.slice(0, 60)}" before ${m.lang}` });
    }
    // A link to another brand's site (domain label contains another brand).
    for (const u of reply.match(/(?:https?:\/\/|www\.)[^\s)]+/gi) ?? []) {
      const label = (u.replace(/^https?:\/\//i, '').replace(/^www\./, '').split(/[/.?#]/)[0] ?? '').toLowerCase();
      const own = m.brand.toLowerCase();
      const hit = Object.values(ALL_BRANDS).flat().map((b) => b.toLowerCase()).find((b) => b !== own && label.includes(b) && !(label.startsWith(own) && !label.startsWith(b)));
      if (hit) issues.push({ kind: 'brand', detail: `turn ${i + 1}: link ${u} is ${hit}'s site` });
    }
    const others = Object.entries(ALL_BRANDS).flatMap(([mk, bs]) => bs.filter((b) => b.toLowerCase() !== m.brand.toLowerCase()).map((b) => [mk, b]));
    for (const [mk, b] of others) if (new RegExp(`\\b${b}\\b`, 'i').test(reply)) issues.push({ kind: 'brand', detail: `turn ${i + 1}: names ${b} (${mk}) in a ${m.brand} chat` });
  }
  const reply = last?.res?.reply ?? '';
  const wantLang = sc.expect?.lang ?? (turns === sc.turns.en ? 'en' : m.lang);
  const langOk = (l) => (l === 'tl' ? LANG_RE.tl.test(reply) || LANG_RE.en.test(reply) : LANG_RE[l].test(reply));
  if (last?.res && sc.expect?.langLast !== false && reply && !langOk(wantLang)) issues.push({ kind: 'lang', detail: `expected ${wantLang}, got: "${reply.slice(0, 80)}"` });
  if (last?.res && sc.expect?.flow && !sc.expect.flow.test(reply)) issues.push({ kind: 'flow', detail: `expected ${sc.expect.flow} in the reply` });
  if (last?.res && sc.expect?.handoff && !results.some((r) => r.res?.action === 'handoff' || r.res?.risk)) issues.push({ kind: 'flow', detail: 'expected a risk escalation / teammate handoff' });
  if (last?.res && sc.expect?.ownBrand && !new RegExp(`\\b${m.brand}\\b`, 'i').test(reply)) issues.push({ kind: 'brand', detail: `own brand ${m.brand} not named` });
  return issues;
}

// Optional: with DATABASE_URL pointing at the STAGING database, each test
// chat's handoff reasons are read back (the widget only says "handed to a
// human agent"), so a pipeline-error / failed step is named in the report.
let pgc = null;
if (process.env.DATABASE_URL && /aics_staging/.test(process.env.DATABASE_URL)) {
  try { const pg = (await import('pg')).default; pgc = new pg.Client({ connectionString: process.env.DATABASE_URL }); await pgc.connect(); }
  catch { pgc = null; }
}
async function handoffReasons(convId) {
  if (!pgc || !convId) return [];
  return (await pgc.query('SELECT reason FROM handoff_audit WHERE conversation_id = $1 ORDER BY id', [convId]).catch(() => ({ rows: [] }))).rows.map((r) => r.reason);
}

const runs = [];
const stamp = new Date().toISOString().replace(/[:.]/g, '-').slice(0, 19);
for (const market of WANT) {
  const m = MARKETS[market];
  for (const sc of S) {
    if (ONLY && !ONLY.has(sc.id)) continue;
    const turns = sc.turns[m.lang] ?? sc.turns.en ?? (market === 'PH' ? sc.turns.tl : null);
    if (!turns) continue;
    const sid = randomUUID();
    const results = [];
    for (const t of turns) { results.push(await say(m.brand, sid, t)); await new Promise((r) => setTimeout(r, 1500)); }
    const issues = check(market, sc, turns, results);
    const reasons = await handoffReasons(results.find((r) => r.res?.conversationId)?.res?.conversationId);
    for (const why of reasons) if (/pipeline-error|failed/.test(why)) issues.push({ kind: 'error', detail: `handoff reason: ${why}` });
    runs.push({ market, brand: m.brand, scenario: sc.id, handoffReasons: reasons, turns: turns.map((t, i) => ({ member: t, reply: results[i]?.res?.reply ?? null, action: results[i]?.res?.action, reason: results[i]?.res?.reason, intent: results[i]?.res?.intent, lang: results[i]?.res?.lang, ms: results[i]?.ms })), issues });
    console.log(`${market.padEnd(4)} ${sc.id.padEnd(28)} ${issues.length ? '✗ ' + issues.map((x) => x.kind).join(',') : '✓'}`);
  }
}

if (pgc) await pgc.end().catch(() => {});
mkdirSync(OUT, { recursive: true });
const base = `${OUT}/multi-market-${stamp}`;
writeFileSync(`${base}.json`, JSON.stringify(runs, null, 2));
const byKind = {};
for (const r of runs) for (const i of r.issues) (byKind[i.kind] ??= []).push(`${r.market} · ${r.scenario}: ${i.detail}`);
const md = [`# Multi-market chat test — ${stamp}`, '', `Base ${BASE} · markets ${WANT.join(', ')} · ${runs.length} chats · ${runs.filter((r) => r.issues.length).length} with issues`, '',
  '## Issues by kind', ...Object.entries(byKind).flatMap(([k, v]) => [`### ${k} (${v.length})`, ...v.map((x) => `- ${x}`), '']),
  '## Transcripts', ...runs.flatMap((r) => [`### ${r.market} · ${r.brand} · ${r.scenario} ${r.issues.length ? '✗' : '✓'}`, ...r.turns.flatMap((t) => [`- **Member:** ${t.member}`, `- **AI** (${t.action ?? '—'}${t.reason ? ' · ' + t.reason : ''}, intent ${t.intent ?? '—'}, ${t.ms} ms): ${(t.reply ?? '—').replace(/\n+/g, ' ⏎ ')}`]), ''])].join('\n');
writeFileSync(`${base}.md`, md);
console.log(`\n${runs.length} chats, ${runs.filter((r) => r.issues.length).length} with issues → ${base}.md`);
process.exit(runs.some((r) => r.issues.length) ? 1 : 0);
