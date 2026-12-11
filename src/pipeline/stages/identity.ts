import { llm } from '../../llm/index.js';
import { recordLlmCall } from '../../llm/budget.js';
import type { ClaimedIdentity } from '../../kyc/engine.js';

// Extract the identifiers the customer CLAIMS (username / phone / email).
// Extraction ONLY — the verdict is decided in code by the KYC engine.
const SCHEMA = {
  type: 'object',
  properties: {
    username: { type: ['string', 'null'] },
    phone: { type: ['string', 'null'] },
    email: { type: ['string', 'null'] },
    fullName: { type: ['string', 'null'] },
  },
  required: ['username', 'phone', 'email', 'fullName'],
};

const SYSTEM =
  'Extract any account identifiers the customer provides: their username/login ID, ' +
  'their phone number, their email, and their registered name. ' +
  'The NAME may be a single word, a nickname, or a first+last name (e.g. "Juan Dela Cruz", ' +
  '"Maria", "ferrari", "Cairn AI") — put it in fullName. Copy the name EXACTLY as typed, ' +
  'word for word — never drop, shorten, or "clean up" any word, even one that looks like an ' +
  'abbreviation, acronym, initials, or unrelated word (e.g. "AI", "Jr", "II"); if the customer ' +
  'wrote it as part of their name, it stays in fullName. If the customer gives a standalone ' +
  'word/phrase that is clearly a name (not a username/email/number), treat it as fullName. ' +
  'A bare phone number goes in phone (extract the digits even if the format looks unusual). ' +
  'Some players register with an email address AS their username (e.g. "oxientsoft@gmail.com") — ' +
  'an email-shaped string given in answer to a request for a username/login ID is that username, ' +
  'so put it in username (you may also copy it into email if it plausibly serves as both). ' +
  'If the customer corrects an identifier (e.g. "sorry typo, it\'s actually johnny321"), return the corrected, ' +
  'most recent value, not the one it replaces. ' +
  'Return null for any field not present. Do not invent values.';

export async function extractClaimedIdentity(
  conversationId: number,
  text: string,
): Promise<ClaimedIdentity> {
  const r = await llm().classify<{ username: string | null; phone: string | null; email: string | null; fullName: string | null }>({
    system: SYSTEM,
    user: text,
    schemaName: 'identity_extract',
    schema: SCHEMA,
  });
  await recordLlmCall({ conversationId, stage: 'identity_extract', model: r.model, usage: r.usage });
  return {
    username: r.data.username ?? undefined,
    phone: r.data.phone ?? undefined,
    email: r.data.email ?? undefined,
    fullName: r.data.fullName ?? undefined,
  };
}
