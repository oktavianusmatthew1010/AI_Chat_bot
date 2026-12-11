// Operator house rules (Settings → AI Memory) — hard enforcement of the
// "NEVER use these words" part (RRFX QA TC-SET-004: with AI Memory on, the
// rules forbade "kami" but replies still said "website kami").
//
// The prompt already carries the rules (memoryBlock / withHouseRules); the
// model follows them most of the time, not always. This is the post-generation
// check: a reply that still contains a forbidden QUOTED term gets one rewrite.
//
// GUARD (CLAUDE.md 4c)
// - Protects against: AI replies using words the operator explicitly banned
//   (form of address, formal phrases) despite the prompt.
// - Falsely triggers on: a banned term that is legitimately part of a name,
//   brand or quoted FAQ text (e.g. a product literally called "Kami Pay").
//   URLs are ignored. The rewrite is told to keep names/links/numbers, so the
//   worst case is one extra LLM call and a reworded sentence.
// - Bypass: only terms in quotes on a NEVER / JANGAN / DILARANG line count —
//   write the term unquoted to keep it as soft guidance; or switch AI Memory
//   off. Risk scripts and handoff acks (autoSent=false) are never touched.

const NEG_HEADER = /^\W*(?:🚫\s*)?(?:never|jangan|dilarang|don'?t|do not|hindi|huwag)\b[^\n]*:\s*$/i;
const POS_HEADER = /^\W*(?:✅\s*)?(?:always|selalu|wajib|must|do)\b[^\n]*:\s*$/i;
const NEG_WORD = /\b(?:never|jangan|dilarang|don'?t|do not|huwag|bawal|avoid|hindari)\b/i;
const QUOTED = /["“”«»]([^"“”«»\n]{1,40})["“”«»]/g;

/** Quoted terms the house rules forbid (only quotes AFTER a negation, or inside a NEVER section). */
export function houseNeverTerms(memory: string | null | undefined): string[] {
  const out = new Set<string>();
  let inNever = false;
  for (const raw of (memory ?? '').split(/\r?\n/)) {
    const line = raw.trim();
    if (!line) continue;
    if (NEG_HEADER.test(line)) { inNever = true; continue; }
    if (POS_HEADER.test(line)) { inNever = false; continue; }
    let scope = '';
    if (inNever) scope = line;
    else {
      const m = NEG_WORD.exec(line);
      if (m) scope = line.slice(m.index);
    }
    if (!scope) continue;
    for (const q of scope.matchAll(QUOTED)) {
      const t = q[1]!.trim();
      if (t.length < 2 || t.split(/\s+/).length > 5) continue;
      out.add(t);
      // "Bapak/Ibu" → also "Bapak", "Ibu"
      if (t.includes('/') && !/\s/.test(t)) for (const p of t.split('/')) if (p.trim().length >= 3) out.add(p.trim());
    }
  }
  return [...out];
}

const esc = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

/** Forbidden terms present in text (whole word, case-insensitive; URLs ignored). */
export function findNeverViolations(text: string, terms: string[]): string[] {
  const body = (text || '').replace(/\bhttps?:\/\/\S+|\bwww\.\S+/gi, ' ');
  return terms.filter((t) => new RegExp(`(?<![\\p{L}\\p{N}])${esc(t)}(?![\\p{L}\\p{N}])`, 'iu').test(body));
}

export function neverRewritePrompt(memory: string, terms: string[]): string {
  return `You edit ONE customer-service chat reply so it obeys the operator's house rules.
The reply currently uses these FORBIDDEN words/phrases: ${terms.map((t) => `"${t}"`).join(', ')}.
Rewrite it so NONE of them appear (in any capitalisation), replacing them with the wording the house rules ask for.
Keep the same language, meaning, facts, numbers, links, names, emojis and line breaks. Change as little as possible.
HOUSE RULES:
${memory.trim()}
Output ONLY the rewritten reply — no quotes, no notes.`;
}

/**
 * Returns the text with forbidden terms rewritten away (≤2 attempts). Never
 * throws: on any failure, or if the rewrite drops content, the original goes out.
 */
export async function enforceHouseNever(
  text: string,
  memory: string,
  rewrite: (system: string, user: string) => Promise<string>,
): Promise<{ text: string; violations: string[]; rewritten: boolean; remaining: string[] }> {
  const terms = houseNeverTerms(memory);
  const violations = findNeverViolations(text, terms);
  if (!violations.length) return { text, violations, rewritten: false, remaining: [] };
  let cur = text;
  let remaining = violations;
  for (let i = 0; i < 2 && remaining.length; i++) {
    let out = '';
    try { out = (await rewrite(neverRewritePrompt(memory, remaining), cur)).trim(); } catch { break; }
    // Sanity: an empty or drastically shortened rewrite would lose the answer.
    if (!out || out.length < cur.length * 0.5) break;
    // Every link in the original must survive.
    const links = cur.match(/\bhttps?:\/\/\S+/gi) ?? [];
    if (links.some((l) => !out.includes(l.replace(/[).,!?]+$/, '')))) break;
    cur = out;
    remaining = findNeverViolations(cur, terms);
  }
  return { text: cur, violations, rewritten: cur !== text, remaining };
}
