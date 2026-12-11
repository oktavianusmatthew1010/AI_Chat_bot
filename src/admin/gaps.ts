// Self-learning loop: find questions the AI couldn't answer well, cluster the
// similar ones, and draft new knowledge for the owner to approve. Approving an
// item ingests it (via the existing knowledge pipeline) so the AI answers it
// next time — the closed loop that makes the bot improve over time.
import { db } from '../db/pool.js';
import { llm } from '../llm/index.js';

export interface GapCluster {
  key: string;            // stable-ish key (first 40 chars of representative)
  question: string;       // representative question
  count: number;          // how many similar questions
  samples: string[];      // up to 3 example phrasings
  intent: string | null;  // most common classified intent
}

const SIM_THRESHOLD = 0.82;

function cosine(a: number[], b: number[]): number {
  let dot = 0, na = 0, nb = 0;
  const n = Math.min(a.length, b.length);
  for (let i = 0; i < n; i++) { dot += a[i]! * b[i]!; na += a[i]! * a[i]!; nb += b[i]! * b[i]!; }
  const d = Math.sqrt(na) * Math.sqrt(nb);
  return d === 0 ? 0 : dot / d;
}

// Pull customer questions from conversations the AI couldn't resolve from
// knowledge (soft-handoff reasons) OR where the auto-reply scored poorly (CX<=2).
export async function findKnowledgeGaps(market: string, days = 30, maxQuestions = 120): Promise<GapCluster[]> {
  const conn = await db();
  const mid = (await conn.query<{ id: number }>('SELECT id FROM markets WHERE code=$1', [market.toUpperCase()])).rows[0]?.id;
  if (mid == null) return [];

  const { rows } = await conn.query<{ text: string; intent: string | null }>(
    `WITH gap_convos AS (
       SELECT DISTINCT c.id FROM conversations c
        WHERE c.market_id = $1 AND (
          EXISTS (SELECT 1 FROM handoff_audit h WHERE h.conversation_id=c.id
                    AND h.reason IN ('low-retrieval','intent-not-allowlisted','low-confidence')
                    AND h.created_at >= NOW() - INTERVAL '${days} days')
          OR EXISTS (SELECT 1 FROM messages b WHERE b.conversation_id=c.id AND b.role='bot'
                    AND b.cx_score IS NOT NULL AND b.cx_score <= 2
                    AND b.created_at >= NOW() - INTERVAL '${days} days')
        )
     )
     SELECT m.text, m.intent
       FROM messages m
      WHERE m.role='customer' AND m.conversation_id IN (SELECT id FROM gap_convos)
        AND char_length(m.text) BETWEEN 5 AND 300
      ORDER BY m.created_at DESC
      LIMIT ${maxQuestions}`,
    [mid],
  );
  if (rows.length === 0) return [];

  // Embed and greedily cluster by semantic similarity.
  const { vectors } = await llm().embed(rows.map((r) => r.text));
  interface C { centroid: number[]; items: Array<{ text: string; intent: string | null }>; }
  const clusters: C[] = [];
  for (let i = 0; i < rows.length; i++) {
    const v = vectors[i]!;
    let best: C | null = null; let bestSim = 0;
    for (const c of clusters) {
      const s = cosine(v, c.centroid);
      if (s > bestSim) { bestSim = s; best = c; }
    }
    if (best && bestSim >= SIM_THRESHOLD) {
      best.items.push({ text: rows[i]!.text, intent: rows[i]!.intent });
    } else {
      clusters.push({ centroid: v, items: [{ text: rows[i]!.text, intent: rows[i]!.intent }] });
    }
  }

  const out: GapCluster[] = clusters.map((c) => {
    // Representative = the longest (usually most descriptive) question.
    const rep = [...c.items].sort((a, b) => b.text.length - a.text.length)[0]!.text;
    const intents = c.items.map((it) => it.intent).filter(Boolean) as string[];
    const intent = intents.length ? mode(intents) : null;
    const samples = [...new Set(c.items.map((it) => it.text))].slice(0, 3);
    return { key: rep.slice(0, 40).toLowerCase().trim(), question: rep, count: c.items.length, samples, intent };
  });
  out.sort((a, b) => b.count - a.count);
  return out.slice(0, 25);
}

function mode(xs: string[]): string {
  const m = new Map<string, number>();
  for (const x of xs) m.set(x, (m.get(x) ?? 0) + 1);
  return [...m.entries()].sort((a, b) => b[1] - a[1])[0]![0];
}

export interface DraftedAnswer { heading: string; answer: string }

// Draft a knowledge entry that answers a gap question. Brand-specific values are
// left as bracketed placeholders so the owner fills exact facts (no invention).
export async function draftAnswer(question: string, samples: string[] = []): Promise<DraftedAnswer> {
  const system = [
    'You write a DRAFT customer-support knowledge entry for an online gaming/betting brand, for a human to review.',
    'Write a clear, concise, friendly answer to the customer question.',
    'CRITICAL: do NOT invent brand-specific facts (exact amounts, bonus %, payout times, links, promo codes). Where such a value is needed, put a bracketed placeholder like [AMOUNT], [LINK], [PROCESSING_TIME], [STEPS] so the human fills it in.',
    'Keep it short (2-5 sentences or a few steps).',
    'Output ONLY a JSON object: {"heading": string, "answer": string}. No markdown fences.',
  ].join('\n');
  const user = `CUSTOMER QUESTION: ${question}` + (samples.length > 1 ? `\nSimilar phrasings: ${samples.slice(0, 3).join(' | ')}` : '');
  const r = await llm().generate({ system, user, cacheSystem: false });
  try {
    const t = r.text.trim().replace(/^```[a-z]*\n?/i, '').replace(/```$/, '');
    const p = JSON.parse(t) as DraftedAnswer;
    return { heading: String(p.heading ?? question).slice(0, 120), answer: String(p.answer ?? '').slice(0, 2000) };
  } catch {
    return { heading: question.slice(0, 120), answer: r.text.trim().slice(0, 2000) };
  }
}
