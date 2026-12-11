// "✨ Saran AI" in the agent's reply box (owner 2026-12-07): a draft reply for
// the HUMAN agent, written from the Knowledge Base, in the customer's language.
// Nothing is sent — the agent edits it and presses Send.
//
// Same grounding rule as the AI's own replies (CLAUDE.md "RAG: answer ONLY
// from retrieved chunks"): no relevant chunk → no draft, the agent is told
// the KB has nothing on it. The draft never mentions tiers or internal notes.
import { db } from '../db/pool.js';
import { logger } from '../lib/logger.js';

export type SuggestResult =
  | { ok: true; suggestion: string; sources: string[]; lang: string }
  | { ok: true; suggestion: null; reason: string }
  | { ok: false; code: number; reason: string };

const MAX_HISTORY = 12;

function parseJson(text: string): { reply?: string; covered?: boolean } | null {
  const t = text.trim().replace(/^```(?:json)?\s*/i, '').replace(/```$/, '').trim();
  try { return JSON.parse(t); } catch { return null; }
}

export async function suggestAgentReply(market: string, convId: number): Promise<SuggestResult> {
  const conn = await db();
  const c = (await conn.query<{ market: string; company: string | null; lang: string | null }>(
    `SELECT m.code market, conv_brand(c.brand_id, c.livechat_chat_id) company, COALESCE(c.reply_lang, m.default_lang, 'en') lang
       FROM conversations c JOIN markets m ON m.id = c.market_id WHERE c.id = $1 AND m.code = $2`, [convId, market.toUpperCase()],
  )).rows[0];
  if (!c) return { ok: false, code: 404, reason: 'Chat tidak ditemukan.' };
  const msgs = (await conn.query<{ role: string; text: string | null }>(
    `SELECT role, text FROM messages WHERE conversation_id = $1 AND COALESCE(text, '') <> '' ORDER BY id DESC LIMIT $2`, [convId, MAX_HISTORY],
  )).rows.reverse();
  // The customer's latest message(s): everything after the last bot/agent line.
  const pending: string[] = [];
  for (let i = msgs.length - 1; i >= 0 && msgs[i]!.role === 'customer'; i--) pending.unshift(msgs[i]!.text!.trim());
  const latest = pending.length ? pending : msgs.filter((m) => m.role === 'customer').slice(-1).map((m) => m.text!.trim());
  if (!latest.length) return { ok: true, suggestion: null, reason: 'Belum ada pesan dari customer.' };

  const lang = c.lang ?? 'en';
  const question = latest.join('\n').slice(0, 1500);
  const { runWithBusiness } = await import('../llm/business.js');
  return runWithBusiness(c.market, async () => {
    const { translateToEnglish } = await import('../pipeline/stages/translate.js');
    const english = await translateToEnglish(convId, question, lang).catch(() => question);
    const { retrieveSop } = await import('../pipeline/stages/retrieve.js');
    const { hits } = await retrieveSop(convId, c.market, english, '', undefined, c.company ?? undefined);
    if (!hits.length) {
      return { ok: true as const, suggestion: null, reason: 'Knowledge Base belum punya informasi untuk pertanyaan ini — balas manual, lalu pertimbangkan menambahkannya ke Knowledge Base.' };
    }
    const kb = hits.slice(0, 6).map((h, i) => `[${i + 1}] ${h.heading ? `${h.heading}\n` : ''}${h.chunk_text}`).join('\n\n');
    const history = msgs.map((m) => `${m.role === 'customer' ? 'CUSTOMER' : m.role === 'agent' ? 'AGENT' : 'BOT'}: ${m.text!.slice(0, 500)}`).join('\n');
    const langName = lang === 'id' ? 'Indonesian (Bahasa Indonesia), polite and friendly' : lang === 'en' ? 'English' : lang === 'tl' ? 'natural Taglish, polite ("po")' : `the customer's language (ISO code "${lang}")`;
    const system = [
      'You draft a reply for a HUMAN customer-service agent to review and send. Write it as the agent, to the customer.',
      `Write the reply in ${langName}.`,
      'Use ONLY facts from the KNOWLEDGE excerpts. Do not invent prices, policies, times, links or promises that are not in them.',
      'If the knowledge does not answer the customer\'s question, set covered=false and leave reply empty.',
      'Answer the customer\'s LATEST message in the context of the conversation. Short and natural: 1–4 sentences, no greeting if the chat is already going, no sign-off with a name.',
      'Never mention the knowledge base, excerpts, internal notes, tiers or that this is a draft.',
      'Output ONLY JSON: {"reply": string, "covered": boolean}.',
    ].join('\n');
    const user = `KNOWLEDGE:\n${kb}\n\nCONVERSATION:\n${history}\n\nCUSTOMER'S LATEST MESSAGE:\n${question}`;
    const { llm } = await import('../llm/index.js');
    const { recordLlmCall } = await import('../llm/budget.js');
    const r = await llm().generate({ system, user, cacheSystem: false, maxTokens: 600 });
    await recordLlmCall({ conversationId: convId, stage: 'agent_suggest', model: r.model, usage: r.usage }).catch(() => {});
    const j = parseJson(r.text);
    const reply = (j?.reply ?? '').trim();
    if (!j || j.covered === false || !reply) {
      return { ok: true as const, suggestion: null, reason: 'Knowledge Base belum cukup untuk menjawab pertanyaan ini — balas manual.' };
    }
    logger.info({ convId, sources: hits.length }, 'agent reply suggestion drafted');
    const sources = [...new Set(hits.slice(0, 6).map((h) => h.heading || h.source_file || '').filter(Boolean))].slice(0, 4) as string[];
    return { ok: true as const, suggestion: reply, sources, lang };
  }, c.company);
}
