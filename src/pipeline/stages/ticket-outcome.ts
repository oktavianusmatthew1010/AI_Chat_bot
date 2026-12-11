import { llm } from '../../llm/index.js';
import { recordLlmCall } from '../../llm/budget.js';
import { logger } from '../../lib/logger.js';

// ── Ticket solved → WHY, from Payment's comments (owner 2026-10-16) ──────────
// Chat #42063: Payment solved a WD DELAY ticket with "the withdraw has been
// cancel due to member account invalid", and the member only ever heard
// "resolved and closed" (or nothing). The comments are internal, staff to
// staff, so they are never sent as written: the LLM states the OUTCOME for
// the member in one or two polite sentences, or returns null.
// Guard context: protects against staff names, internal chatter ("Hi team",
// "please disregard, testing") and anything the comments don't say reaching
// the member. False trigger: a comment that does say the outcome but reads
// as internal-only → null → the generic "resolved and closed" notice, as
// before. Bypass: none needed — the generic notice is always the fallback.

export interface TicketCommentLite { author: string; body: string; at: string }

/** Comments the AI itself posts on its tickets (pipeline QR upload) — not Payment's answer. */
const OWN_COMMENT = /^QR code the member used to pay\b/i;

const SYSTEM =
  'You are given the internal staff comments on a support ticket an online casino\'s customer-service AI raised ' +
  'for a member (TOPIC tells you what the ticket is about). The ticket is now marked SOLVED. Write the update the ' +
  'member should hear about the OUTCOME, in English, 1–2 short, polite sentences addressed to the member ("your ' +
  'withdrawal …"). Rules: state only what the comments say happened and why — never invent a reason, amount, time ' +
  'or next step; never name staff or teams other than "our payment team"; never repeat internal phrasing like ' +
  '"Hi team", "noted", "please disregard", or anything about testing; no greeting, no ticket number, no sign-off; ' +
  'no date or time (the reply adds the ticket\'s own completion time). ' +
  'Acknowledgements like "your inquiry has been received" are NOT an outcome. If no comment states a member-facing ' +
  'outcome, return outcome = null.';

const SCHEMA = {
  type: 'object',
  properties: { outcome: { type: ['string', 'null'] } },
  required: ['outcome'],
};

/** Payment's comments, minus the AI's own, as the LLM sees them. */
export function outcomeInput(comments: TicketCommentLite[]): string {
  return comments.filter((c) => c.body.trim() && !OWN_COMMENT.test(c.body.trim()))
    .map((c) => `[${c.at}] ${c.author || 'staff'}: ${c.body.trim()}`).join('\n');
}

/** Reject an outcome that names a commenter or reads as internal. */
export function outcomeIsClean(outcome: string, comments: TicketCommentLite[]): boolean {
  const t = outcome.toLowerCase();
  if (/\b(hi|hello)\s+team\b|\bdisregard\b|\btesting\b/.test(t)) return false;
  return !comments.some((c) => c.author.trim().length >= 3 && new RegExp(`\\b${c.author.trim().toLowerCase().replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}\\b`).test(t));
}

/** The member-facing outcome of a solved ticket, or null (→ the generic notice). */
export async function ticketOutcomeForMember(conversationId: number, queryType: string | null, comments: TicketCommentLite[]): Promise<string | null> {
  const input = outcomeInput(comments);
  if (!input) return null;
  try {
    const topic = queryType === 'dp_not_credited' ? 'a deposit not credited' : queryType === 'missing_wd' || queryType === 'wd_delay' ? 'a delayed / missing withdrawal' : 'the member\'s concern';
    const r = await llm().classify<{ outcome: string | null }>({
      system: SYSTEM,
      user: `TOPIC: ${topic}\nCOMMENTS (oldest first):\n${input}`,
      schemaName: 'ticket_outcome',
      schema: SCHEMA,
    });
    await recordLlmCall({ conversationId, stage: 'ticket_outcome', model: r.model, usage: r.usage });
    const out = r.data.outcome?.trim();
    if (!out || out.length > 400 || !outcomeIsClean(out, comments)) return null;
    return out;
  } catch (err) {
    logger.warn({ err: String(err), conversationId }, 'ticket outcome summary failed; generic notice used');
    return null;
  }
}
