// Conversation orchestration (gated by config `multi_issue_enabled`, default
// OFF): when a customer's message raises more than one distinct problem, the
// pipeline still answers exactly ONE per turn (the existing single-issue
// pipeline is never restructured) — this module only decides WHICH text
// becomes that turn's effective message, and keeps the rest as plain DB
// state (`conversations.open_issues`) so nothing is silently dropped.
//
// Ordering here NEVER decides KYC or risk outcomes — it only picks which
// text feeds the existing, unmodified classifyIntent/runRiskGate/decide
// pipeline this turn. `accountSpecific` on a DetectedIssue is a heuristic
// used solely to prioritise; the real, deterministic accountSpecific/KYC
// gating still happens downstream exactly as it does today.
import { randomUUID } from 'node:crypto';
import { llm } from '../../llm/index.js';
import { recordLlmCall } from '../../llm/budget.js';

export interface DetectedIssue { text: string; accountSpecific: boolean }
export interface PendingIssue extends DetectedIssue { id: string; createdAt: number }

// Hardcoded for v1 — not dashboard-tunable, keeps the config surface minimal.
export const MAX_OPEN_ISSUES = 4;

// Cheap pre-filter gating whether we spend an LLM call at all. Deliberately
// biased toward false negatives (cost control) — this is NOT the actual split
// decision, just "is it worth asking the model to look closer".
const MULTI_ISSUE_CONNECTOR_RE =
  /\b(also|one more (thing|question)|another (thing|question|issue)|by the way|btw|oh,? and|aside from (that|this))\b/i;
const NUMBERED_LIST_RE = /(?:^|\n)\s*[1-9][).]\s+.+(?:^|\n)\s*[2-9][).]\s+/s;

export function looksMultiIssue(text: string): boolean {
  const t = (text || '').trim();
  if (t.length < 25) return false;
  const qMarks = (t.match(/\?/g) || []).length;
  if (qMarks >= 2) return true;
  if (NUMBERED_LIST_RE.test(t)) return true;
  return t.length >= 40 && MULTI_ISSUE_CONNECTOR_RE.test(t);
}

// Pure acknowledgement/filler with no content of its own ("thanks!", "sige
// po"). Used to stop a bare ack from itself being enqueued as a tracked
// "issue" when it loses the priority race against a resumed pending item.
const TRIVIAL_FILLER_RE =
  /^(ok(ay)?|sure|yes|yeah|yep|no|nope|thanks?( you)?|thank you|salamat|sige|oo|opo|got it|alright|cool|nice|great)[\s!.,]*$/i;

export function isTrivialFiller(text: string): boolean {
  return TRIVIAL_FILLER_RE.test((text || '').trim());
}

const SCHEMA = {
  type: 'object',
  properties: {
    issues: {
      type: 'array',
      maxItems: MAX_OPEN_ISSUES,
      items: {
        type: 'object',
        properties: {
          text: { type: 'string' },
          accountSpecific: { type: 'boolean' },
        },
        required: ['text', 'accountSpecific'],
      },
    },
  },
  required: ['issues'],
};

const SYSTEM = [
  'A customer-service message may raise MORE THAN ONE distinct problem or question in a single message.',
  'Split the message into standalone, self-contained sub-questions — each one must make sense on its own,',
  'resolving any pronouns/references using the RECENT CONVERSATION for context (e.g. "and how do I claim it?" -> "how do I claim the welcome bonus?").',
  'Preserve the ORIGINAL order the customer mentioned them in.',
  `Set accountSpecific=true ONLY when that sub-question is about the customer's OWN specific account data or a specific transaction of theirs`,
  '(their balance, their deposit/withdrawal status, their KYC status, their OTP). Set accountSpecific=false for general how-to/policy/promotion questions.',
  'Never invent an issue that is not actually present in the message. If the message genuinely contains only ONE issue, return a single-item array.',
  `Return at most ${MAX_OPEN_ISSUES} items — if there are more, keep only the ${MAX_OPEN_ISSUES} clearest ones.`,
  'Respond with a single JSON object.',
].join('\n');

export async function splitIssues(conversationId: number, englishText: string, historyText: string): Promise<DetectedIssue[]> {
  const user = historyText.trim()
    ? `RECENT CONVERSATION:\n${historyText}\n\nMESSAGE TO SPLIT:\n${englishText}`
    : `MESSAGE TO SPLIT:\n${englishText}`;
  try {
    // One retry on a malformed reply (chat #4516: gpt-4o-mini returned broken
    // JSON for a 7-question message); a second failure still fails open.
    const ask = () => llm().classify<{ issues: DetectedIssue[] }>({
      system: SYSTEM,
      user,
      schemaName: 'issue_split',
      schema: SCHEMA,
      cacheSystem: true,
      maxTokens: 700,
    });
    const r = await ask().catch(() => ask());
    await recordLlmCall({ conversationId, stage: 'issue_split', model: r.model, usage: r.usage });
    const issues = (r.data?.issues ?? [])
      .filter((i): i is DetectedIssue => !!i && typeof i.text === 'string' && i.text.trim().length > 0)
      .map((i) => ({ text: i.text.trim(), accountSpecific: Boolean(i.accountSpecific) }))
      .slice(0, MAX_OPEN_ISSUES);
    // Not actually multi — never force a split.
    return issues.length > 1 ? issues : [];
  } catch {
    // FAIL OPEN: treat as single-issue, exactly like today's behaviour.
    return [];
  }
}

// Pure. Stamps `currentTurn` items with a fresh id/createdAt (createdAt =
// now+index preserves within-message mention order), concatenates with
// `pending` (which keep their earlier, original createdAt), then a single
// stable sort: accountSpecific first, then createdAt ascending. Because
// pending items always carry an earlier timestamp than anything stamped
// "now", this one sort key gives BOTH "account-specific wins" and
// "old-pending-beats-new" without special-case tie-break code.
export function prioritizeIssues(
  currentTurn: DetectedIssue[],
  pending: PendingIssue[],
  now: number = Date.now(),
): { ordered: PendingIssue[]; droppedCount: number } {
  const stamped: PendingIssue[] = currentTurn.map((issue, i) => ({
    ...issue,
    id: randomUUID(),
    createdAt: now + i,
  }));
  const all = [...pending, ...stamped].sort((a, b) => {
    if (a.accountSpecific !== b.accountSpecific) return a.accountSpecific ? -1 : 1;
    return a.createdAt - b.createdAt;
  });
  const ordered = all.slice(0, MAX_OPEN_ISSUES);
  const droppedCount = Math.max(0, all.length - ordered.length);
  return { ordered, droppedCount };
}
