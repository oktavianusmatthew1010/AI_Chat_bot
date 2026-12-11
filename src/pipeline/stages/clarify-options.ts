// "Cara mengganti password" → which one? (UAT QA-CLI-018/031, 2026-12-02).
//
// A company's FAQ often answers the same task per platform (JavaFX: password
// Client Cabinet Desktop / Mobile, MT5 Desktop / Mobile / MT5 app). A generic
// question used to get ONE of them picked at random (or a made-up "reset"
// answer). Now the customer gets the matching FAQ questions as buttons and
// taps the one they mean — the tap is sent as that exact FAQ question, which
// the FAQ fast path answers word for word.
//
// GUARD (rule 4c): only when the company's own FAQ has 2+ password questions
// that fit what the customer named (MT5 / Client Cabinet / Desktop / Mobile /
// "lupa"); with exactly one fit the normal answer path runs. Protects against
// a confident wrong-platform answer. False trigger: a password question the FAQ
// covers once per platform but the customer only wanted general advice — they
// pick any button or keep typing. Bypass: none needed.
import { db } from '../../db/pool.js';

const PASSWORD_RE = /\b(password|passwd|pasword|kata\s*sandi|sandi)\b/i;
const FEATURES: Array<[string, RegExp]> = [
  ['desk', /\b(desktop|dekstop|komputer|laptop|pc|web|website|browser)\b/i],
  ['mob', /\b(mobile|hp|handphone|android|ios|iphone|aplikasi|app)\b/i],
  ['mt5', /\b(mt5|meta\s*trader|metatrader)\b/i],
  ['cab', /\b(cabinet|kabinet|client\s*area)\b/i],
];
const FORGOT_RE = /\b(lupa|reset|forgot|forget)\b/i;
const CHANGE_RE = /\b(ganti|mengganti|ubah|mengubah|merubah|reset|lupa|change|forgot)\b/i;

function features(t: string): Set<string> { return new Set(FEATURES.filter(([, re]) => re.test(t)).map(([k]) => k)); }

/** The FAQ questions to offer, or null when the question isn't ambiguous. */
export async function passwordChoices(knowledgeMarketId: number, text: string): Promise<string[] | null> {
  const t = (text || '').trim();
  if (!t || t.length > 140 || !PASSWORD_RE.test(t)) return null;
  if (t.split(/\s+/).length > 14) return null;
  const rows = (await (await db()).query<{ question: string }>(
    'SELECT question FROM faq_entries WHERE market_id = $1 ORDER BY id', [knowledgeMarketId])).rows;
  // A tapped button / an exact FAQ question is answered, never asked again.
  const norm = (x: string) => x.toLowerCase().replace(/[^\p{L}\p{N}]+/gu, ' ').trim();
  if (rows.some((r) => norm(r.question) === norm(t))) return null;
  let cands = rows.map((r) => r.question).filter((q) => PASSWORD_RE.test(q) && CHANGE_RE.test(q) && !/\bpin\b/i.test(q));
  if (cands.length < 2) return null;
  const want = features(t);
  // "MT5 di Mobile" also counts as mobile; a question naming MT5 keeps only MT5 ones, etc.
  cands = cands.filter((q) => { const f = features(q); return [...want].every((k) => f.has(k)); });
  // "lupa password" prefers a "lupa / reset" FAQ when the company has one.
  if (FORGOT_RE.test(t)) {
    const forgot = cands.filter((q) => FORGOT_RE.test(q));
    if (forgot.length === 1) return null; // exactly one answer — let it be answered
  }
  return cands.length >= 2 ? cands.slice(0, 6) : null;
}

// The turn's buttons, read by the widget path (simulate.ts → quickReplies).
const turns = new Map<number, string[]>();
export function markChoices(convId: number, options: string[]): void { turns.set(convId, options); }
export function takeChoices(convId: number): string[] | null { const v = turns.get(convId) ?? null; turns.delete(convId); return v; }
