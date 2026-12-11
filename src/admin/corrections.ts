// Corrections loop: let the CS team GUIDE the AI when a reply wasn't ideal.
// A trainer reviews recent AI auto-replies (the question + what the AI said) and
// either marks them fine or turns a bad one into new Knowledge / an AI Memory
// rule — which flows straight back into the AI. This closes the gap the
// self-learning (gaps) page misses: replies the AI was CONFIDENTLY wrong about.
import { db } from '../db/pool.js';
import { ingestKnowledge } from '../ingest/knowledge.js';
import { getAiMemory, setConfig } from '../config/store.js';

export interface CorrectionCandidate {
  conversationId: number;
  botEventId: string;
  customerText: string | null;
  aiReply: string;
  cxScore: number | null;
  createdAt: string;
}

// Recent AI auto-replies + the customer question each answered, EXCLUDING any
// reply a trainer already handled. `onlyLow` narrows to weak/low-rated replies.
export async function listCorrectionCandidates(
  market: string,
  opts: { days?: number; onlyLow?: boolean; limit?: number } = {},
): Promise<CorrectionCandidate[]> {
  const days = Math.min(Math.max(opts.days ?? 7, 1), 90);
  const limit = Math.min(Math.max(opts.limit ?? 40, 1), 200);
  const conn = await db();
  const mid = (await conn.query<{ id: number }>('SELECT id FROM markets WHERE code=$1', [market.toUpperCase()])).rows[0]?.id;
  if (mid == null) return [];
  const lowClause = opts.onlyLow ? 'AND (b.cx_score IS NULL OR b.cx_score <= 3)' : '';
  const { rows } = await conn.query<{
    conversation_id: number; bot_event_id: string; ai_reply: string; cx_score: number | null; created_at: string; customer_text: string | null;
  }>(
    `SELECT b.conversation_id, b.livechat_event_id AS bot_event_id, b.text AS ai_reply,
            b.cx_score, to_char(b.created_at,'YYYY-MM-DD HH24:MI') AS created_at,
            (SELECT cm.text FROM messages cm
               WHERE cm.conversation_id = b.conversation_id AND cm.role='customer'
                 AND cm.created_at <= b.created_at
               ORDER BY cm.created_at DESC LIMIT 1) AS customer_text
       FROM messages b
       JOIN conversations c ON c.id = b.conversation_id
      WHERE c.market_id = $1
        AND b.role='bot' AND b.auto_sent = TRUE
        AND b.livechat_event_id IS NOT NULL
        AND b.created_at >= NOW() - ($2 || ' days')::interval
        ${lowClause}
        AND NOT EXISTS (SELECT 1 FROM corrections x WHERE x.bot_event_id = b.livechat_event_id)
      ORDER BY b.created_at DESC
      LIMIT $3`,
    [mid, String(days), limit],
  );
  return rows.map((r) => ({
    conversationId: r.conversation_id,
    botEventId: r.bot_event_id,
    customerText: r.customer_text,
    aiReply: r.ai_reply,
    cxScore: r.cx_score,
    createdAt: r.created_at,
  }));
}

export interface ApplyCorrectionInput {
  conversationId?: number;
  botEventId?: string;
  customerText?: string;
  aiReply?: string;
  kind: 'knowledge' | 'memory' | 'dismiss';
  heading?: string;   // knowledge title
  correction?: string; // the corrected answer (knowledge) or the rule (memory)
}

// Apply a correction: add it to Knowledge or to AI Memory, and log it so the
// reviewed reply drops off the candidates list.
export async function applyCorrection(
  market: string,
  input: ApplyCorrectionInput,
  user: string,
): Promise<{ ok: true; applied: string }> {
  const conn = await db();
  const mid = (await conn.query<{ id: number }>('SELECT id FROM markets WHERE code=$1', [market.toUpperCase()])).rows[0]?.id;
  if (mid == null) throw new Error(`market ${market} not found`);

  let applied = 'dismissed';
  if (input.kind === 'knowledge') {
    const text = (input.correction ?? '').trim();
    if (!text) throw new Error('correction text is required');
    const heading = (input.heading ?? input.customerText ?? 'Correction').trim().slice(0, 100) || 'Correction';
    // Each correction is its OWN knowledge source so they never overwrite each
    // other (ingestKnowledge replaces-by-source) and can be managed individually.
    const source = `fix: ${(input.heading ?? input.customerText ?? input.botEventId ?? String(Date.now())).slice(0, 48).trim()}`;
    await ingestKnowledge(market, { category: 'sop', source, text: `# ${heading}\n${text}` });
    applied = `knowledge:${source}`;
  } else if (input.kind === 'memory') {
    const rule = (input.correction ?? '').trim();
    if (!rule) throw new Error('rule text is required');
    const cur = (await getAiMemory(market)).trim();
    const line = rule.startsWith('-') ? rule : `- ${rule}`;
    await setConfig(market, 'ai_memory', cur ? `${cur}\n${line}` : line, user);
    applied = 'memory';
  }

  await conn.query(
    `INSERT INTO corrections (market_id, conversation_id, bot_event_id, customer_text, ai_reply, kind, correction, created_by)
     VALUES ($1,$2,$3,$4,$5,$6,$7,$8)`,
    [mid, input.conversationId ?? null, input.botEventId ?? null, input.customerText ?? null, input.aiReply ?? null,
     input.kind, input.correction ?? null, user],
  );
  return { ok: true, applied };
}

// Recent applied corrections (audit / "what we've taught it" panel).
export async function listAppliedCorrections(
  market: string,
  limit = 30,
): Promise<Array<{ kind: string; heading: string | null; correction: string | null; by: string | null; at: string }>> {
  const conn = await db();
  const mid = (await conn.query<{ id: number }>('SELECT id FROM markets WHERE code=$1', [market.toUpperCase()])).rows[0]?.id;
  if (mid == null) return [];
  const { rows } = await conn.query<{ kind: string; customer_text: string | null; correction: string | null; created_by: string | null; at: string }>(
    `SELECT kind, customer_text, correction, created_by, to_char(created_at,'YYYY-MM-DD HH24:MI') AS at
       FROM corrections WHERE market_id=$1 AND kind <> 'dismiss'
      ORDER BY created_at DESC LIMIT $2`,
    [mid, Math.min(Math.max(limit, 1), 100)],
  );
  return rows.map((r) => ({ kind: r.kind, heading: r.customer_text, correction: r.correction, by: r.created_by, at: r.at }));
}
