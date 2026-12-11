// WhatsApp post-chat feedback (JavaFX QA ADMWA-015, 2026-12-08) — the web
// widget's rating card, as numbered text: (1) overall rating, (2) resolved?
// Answers go to feedback_responses (Customer Feedback menu) and csat_score,
// exactly like POST /chatbot/survey. State: conversations.wa_survey (mig. 127).
//
// GUARD (rule 4c) — config `wa_feedback_survey` (per market, default OFF):
//   Protects: markets that never asked for it; a risk-escalated chat (dispute,
//   threat, self-harm…) is never asked to rate; a chat already rated is never
//   asked again; a customer who ignores the question is not held — any reply
//   that isn't an option ends the survey and is answered normally.
//   False trigger: a customer whose next real question is just "1" within
//   SURVEY_WINDOW_MIN of the close — it is taken as the rating.
//   Bypass: wa_feedback_survey=false.
import { db } from '../../db/pool.js';
import { waFeatureEnabled } from './config.js';
import { logger } from '../../lib/logger.js';
import { isWaChat } from './normalize.js';
import type { SurveyCard, SurveyOption } from '../../feedback/survey.js';

export const SURVEY_WINDOW_MIN = 60;
type Step = 'rating' | 'resolved';
interface State { step: Step; at: string; rating?: string }

const HINT: Record<string, string> = { id: 'Balas dengan angka.', en: 'Reply with the number.' };

export function surveyQuestion(card: SurveyCard, step: Step, lang: string): string {
  const opts = step === 'rating' ? card.ratingOptions : card.resolvedOptions;
  const title = step === 'rating' ? card.titles.rating : card.titles.resolved;
  return `${title}\n${opts.map((o, i) => `${i + 1}. ${o.icon ? `${o.icon} ` : ''}${o.label}`).join('\n')}\n\n_${HINT[lang] ?? HINT.en}_`;
}

/** "2", "2.", "👍", "good" / "Bagus" → that option's value; null = not an answer. */
export function pickOption(text: string, opts: SurveyOption[]): string | null {
  const t = text.trim();
  const n = /^\s*(\d)\s*[.)]?\s*$/.exec(t);
  if (n) { const o = opts[Number(n[1]) - 1]; return o ? o.value : null; }
  const low = t.toLowerCase();
  const hit = opts.filter((o) => (o.icon && t === o.icon) || low === o.label.toLowerCase() || low === o.value);
  return hit.length === 1 ? hit[0]!.value : null;
}

async function cardFor(convId: number): Promise<{ card: SurveyCard; lang: string; marketId: number; market: string; company: string | null; chat: string } | null> {
  const r = (await (await db()).query<{ market_id: number; code: string; company: string | null; chat: string }>(
    `SELECT c.market_id, m.code, b.name company, c.livechat_chat_id chat FROM conversations c JOIN markets m ON m.id = c.market_id
       LEFT JOIN brands b ON b.id = c.brand_id WHERE c.id = $1`, [convId])).rows[0];
  if (!r) return null;
  const { resolveSurvey, marketSurveyByCode } = await import('../../feedback/survey.js');
  const card = await resolveSurvey(r.code, r.company);
  const lang = (await marketSurveyByCode(r.code).catch(() => null))?.lang ?? 'en';
  return { card, lang, marketId: r.market_id, market: r.code, company: r.company, chat: r.chat };
}

async function send(convId: number, chatKey: string, text: string): Promise<void> {
  const { waClientForChat } = await import('./config.js');
  const client = await waClientForChat(chatKey);
  if (!client) throw new Error('WhatsApp not configured for this chat');
  await client.sendText(chatKey, text);
  await (await db()).query(
    `INSERT INTO messages (conversation_id, livechat_event_id, role, text, sent_via, auto_sent) VALUES ($1, $2, 'bot', $3, 'whatsapp-survey', TRUE)`,
    [convId, `wa-survey:${convId}:${Date.now()}:${Math.random().toString(36).slice(2, 8)}`, text]);
}

/** After a WhatsApp chat is closed (console Close, or the customer's goodbye). Never throws. */
export async function startWaSurvey(convId: number): Promise<boolean> {
  try {
    const conn = await db();
    const c = (await conn.query<{ chat: string; code: string; csat_score: number | null; rated: boolean; risk: boolean }>(
      `SELECT c.livechat_chat_id chat, m.code, c.csat_score,
              EXISTS (SELECT 1 FROM feedback_responses f WHERE f.conversation_id = c.id) rated,
              EXISTS (SELECT 1 FROM handoff_audit h WHERE h.conversation_id = c.id AND h.risk_category IS NOT NULL) risk
         FROM conversations c JOIN markets m ON m.id = c.market_id WHERE c.id = $1`, [convId])).rows[0];
    if (!c || !isWaChat(c.chat) || c.rated || c.csat_score != null || c.risk) return false;
    if (!(await waFeatureEnabled(c.code, 'wa_feedback_survey'))) return false;
    const cf = await cardFor(convId);
    if (!cf) return false;
    const state: State = { step: 'rating', at: new Date().toISOString() };
    const claim = await conn.query(
      "UPDATE conversations SET wa_survey = $2, csat_requested = TRUE WHERE id = $1 AND state = 'closed' AND wa_survey IS NULL",
      [convId, JSON.stringify(state)]);
    if (!claim.rowCount) return false;
    try {
      await send(convId, c.chat, surveyQuestion(cf.card, 'rating', cf.lang));
    } catch (err) {
      await conn.query('UPDATE conversations SET wa_survey = NULL, csat_requested = FALSE WHERE id = $1 AND wa_survey = $2::jsonb', [convId, JSON.stringify(state)]);
      throw err;
    }
    return true;
  } catch (err) {
    logger.warn({ err: String(err), convId }, 'whatsapp survey start failed');
    return false;
  }
}

/**
 * A customer message on a WhatsApp chat key: if the chat's last conversation
 * has a survey waiting (closed, within the window), take it as the answer.
 * true = consumed (do not run the pipeline). Any other text ends the survey.
 */
export async function takeWaSurveyReply(chatKey: string, text: string, eventId: string): Promise<boolean> {
  const conn = await db();
  const c = (await conn.query<{ id: number; s: State }>(
    `SELECT id, wa_survey s FROM conversations WHERE livechat_chat_id = $1 AND wa_survey IS NOT NULL ORDER BY id DESC LIMIT 1`, [chatKey])).rows[0];
  if (!c) return false;
  if (Date.now() - Date.parse(c.s.at) > SURVEY_WINDOW_MIN * 60_000) { await conn.query('UPDATE conversations SET wa_survey = NULL WHERE id = $1', [c.id]); return false; }
  const cf = await cardFor(c.id);
  if (!cf) return false;
  const opts = c.s.step === 'rating' ? cf.card.ratingOptions : cf.card.resolvedOptions;
  const v = pickOption(text, opts);
  if (!v) { await conn.query('UPDATE conversations SET wa_survey = NULL WHERE id = $1', [c.id]); return false; }
  await conn.query(
    `INSERT INTO messages (conversation_id, livechat_event_id, role, text, sent_via) VALUES ($1, $2, 'customer', $3, 'whatsapp') ON CONFLICT (livechat_event_id) DO NOTHING`,
    [c.id, eventId, text]);
  if (c.s.step === 'rating' && cf.card.titles.resolved.trim()) {
    await conn.query('UPDATE conversations SET wa_survey = $2 WHERE id = $1', [c.id, JSON.stringify({ step: 'resolved', at: new Date().toISOString(), rating: v } satisfies State)]);
    await send(c.id, chatKey, surveyQuestion(cf.card, 'resolved', cf.lang));
    return true;
  }
  const rating = c.s.step === 'rating' ? v : c.s.rating!;
  const resolved = c.s.step === 'resolved' ? v === 'yes' : null;
  const score: Record<string, number> = { excellent: 5, good: 4, average: 3 };
  await conn.query(
    `INSERT INTO feedback_responses (market_id, conversation_id, company, overall_rating, resolved) VALUES ($1,$2,$3,$4,$5) ON CONFLICT (conversation_id) DO NOTHING`,
    [cf.marketId, c.id, cf.company, rating, resolved]);
  await conn.query('UPDATE conversations SET wa_survey = NULL, csat_score = COALESCE(csat_score, $2), csat_rated_at = COALESCE(csat_rated_at, NOW()) WHERE id = $1', [c.id, score[rating] ?? null]);
  await send(c.id, chatKey, cf.card.thanks);
  return true;
}
