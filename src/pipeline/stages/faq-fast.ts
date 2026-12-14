// FAQ fast path (owner 2026-11-17: reply under 3 s). A customer message that
// IS one of the market's approved FAQ questions (src/retrieval/faq.ts) — a
// Suggested Services button sends the title verbatim — or a very close
// paraphrase gets the approved answer straight away.
//
// Order (CLAUDE.md: risk gate before everything): the full risk gate (regex +
// LLM judge, which reads the raw text — the regex lists are English/Tagalog,
// the judge reads any language) runs BEFORE the answer is chosen to send; a
// risk hit returns null and the full pipeline handles the escalation.
//
// GUARD (rule 4c) — when it fires:
//   • the chat's reply language is the language the FAQ answers are written in;
//   • exact question match, OR similarity ≥ faq_fast_threshold (default 0.75)
//     with a clear lead (≥ 0.10) over the next-best question. Calibrated on
//     RRFX 2026-11-17 (text-embedding-3-small, question↔question): right
//     paraphrases scored 0.75–0.88 with a 0.13–0.27 lead; every WRONG nearest
//     question had a lead of 0.018–0.072 ("berapa lama proses buka akun live"
//     → the DEMO question at 0.744, lead 0.018).
// Protects against: a similar-but-different question ("berapa lama withdrawal"
// vs "berapa lama pembukaan akun demo") getting the wrong canned answer.
// False trigger: a real paraphrase below the threshold — it simply takes the
// full pipeline (slower, still answered). Bypass: config faq_fast_enabled=false
// turns the fast path off for a market; faq_fast_threshold tunes it.
import { db } from '../../db/pool.js';
import { matchFaq, normalizeQuestion, type FaqMatch } from '../../retrieval/faq.js';
import { runRiskGate } from './risk-gate.js';
import { javaFaqQuestion, isCompetitionAppealPolicy } from './java-faq.js';
import { llm } from '../../llm/index.js';
import { recordLlmCall } from '../../llm/budget.js';
import { getConfig } from '../../config/store.js';

export const FAQ_FAST_THRESHOLD = 0.75;
export const FAQ_FAST_MARGIN = 0.10;

const rrfxFaqHeadings = new Map([
  ['apa itu rrfx', 'Apa Itu RRFX?'],
  ['apa manfaat akun demo rrfx', 'Manfaat Akun Demo'],
  ['berapa lama proses pembukaan akun demo rrfx', '2. Berapa Lama Proses Pembukaan Akun Demo?'],
]);

export function rrfxFaqHeading(market: string, company: string | undefined | null, text: string): string | undefined {
  if (market !== 'PH' || !company || !/^rrfx1?$/i.test(company)) return undefined;
  return rrfxFaqHeadings.get(normalizeQuestion(text));
}

async function matchRrfxFaq(marketId: number, heading: string): Promise<FaqMatch | null> {
  // Read the active SOP so replacements and deletions take effect immediately.
  const { rows } = await (await db()).query<{ id: number; chunk_text: string; source_file: string }>(
    `SELECT id, chunk_text, source_file FROM sop_chunks
      WHERE market_id = $1 AND heading = $2 AND category = 'sop' AND company IS NULL
        AND source_file = 'FAQ dan Script CS - Update FAQ Terbaru.pdf'
      LIMIT 2`, [marketId, heading],
  );
  const row = rows[0];
  if (!row || rows.length !== 1 || !row.chunk_text.startsWith(heading + '\n')) return null;
  const answer = row.chunk_text.slice(heading.length).trim();
  if (!answer) return null;
  return {
    entry: { id: row.id, question: heading, answer, lang: 'id', sourceFile: row.source_file, vec: null, norm: normalizeQuestion(heading) },
    exact: true, score: 1, margin: 1,
  };
}

export function faqMatchIsConfident(m: FaqMatch | null, threshold = FAQ_FAST_THRESHOLD): boolean {
  return !!m && (m.exact || (m.score >= threshold && m.margin >= FAQ_FAST_MARGIN));
}

export async function tryFaqFastAnswer(opts: {
  market: string;
  marketId: number;
  conversationId: number;
  text: string;
  replyLang: string;
  company?: string | null;
}): Promise<{ answer: string; question: string; sourceFile: string; score: number; exact: boolean } | null> {
  const text = opts.text.trim();
  if (!text || text.length > 300) return null;
  if ((await getConfig<boolean>(opts.market, 'faq_fast_enabled')) === false) return null;
  const thr = await getConfig<number>(opts.market, 'faq_fast_threshold');
  const variant = javaFaqQuestion(opts.market, text);
  const rrfxHeading = rrfxFaqHeading(opts.market, opts.company, text);
  const m = (rrfxHeading ? await matchRrfxFaq(opts.marketId, rrfxHeading) : null)
    ?? await matchFaq(opts.marketId, variant?.question ?? text, opts.conversationId);
  if (!faqMatchIsConfident(m, typeof thr === 'number' && thr > 0 && thr <= 1 ? thr : FAQ_FAST_THRESHOLD)) return null;
  if (variant && !m!.exact) return null;
  const target = variant?.lang ?? opts.replyLang;
  if (!m!.entry.lang || (m!.entry.lang !== target && !variant)) return null;
  const risk = await runRiskGate({ market: opts.market, conversationId: opts.conversationId, rawText: text, englishText: text });
  // The exact policy question asks how appeals work. Keep the risk gate's
  // verdict for actual disputes and for all other categories.
  if (risk.hit && !(variant && isCompetitionAppealPolicy(variant.question) && risk.category?.id === 'dispute')) return null;
  let answer = m!.entry.answer;
  if (target === 'en' && m!.entry.lang === 'id') {
    const translated = await llm().generate({
      system: 'Translate the approved support answer into English. Preserve all facts, numbers, names, links and line breaks. Return only the translation.',
      user: answer,
    });
    await recordLlmCall({ conversationId: opts.conversationId, stage: 'faq_translate', model: translated.model, usage: translated.usage }).catch(() => {});
    answer = translated.text?.trim() || answer;
  }
  return { answer, question: m!.entry.question, sourceFile: m!.entry.sourceFile, score: m!.score, exact: m!.exact };
}
