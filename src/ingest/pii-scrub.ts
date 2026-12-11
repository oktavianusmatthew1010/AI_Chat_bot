// Deterministic PII scrubber for transcript ingestion. Redacts to typed
// placeholders. An optional LLM pass (Phase 4b) catches free-form names the
// regex misses; the deterministic layer is authoritative and always runs.
import { llm } from '../llm/index.js';

export interface ScrubResult {
  text: string;
  redactions: Record<string, number>; // placeholder → count
}

// PH-aware patterns. Order matters (emails before phones before plain digits).
const PATTERNS: Array<{ name: string; re: RegExp }> = [
  { name: '<EMAIL>', re: /[\w.+-]+@[\w-]+\.[\w.-]+/g },
  { name: '<PHONE>', re: /(?:\+?63|0)9\d{9}\b/g },
  { name: '<REF>', re: /\b(?:FA|TX|WD|DP)[A-Z0-9]{6,}\b/gi },
  { name: '<AMOUNT>', re: /(?:php|₱|pesos?)\s?\d[\d,]*(?:\.\d{1,2})?|\b\d[\d,]{3,}(?:\.\d{1,2})?\b/gi },
  { name: '<ID>', re: /\b\d{4}-?\d{4}-?\d{4}\b/g }, // gov id-ish 12-digit
];

export function scrubDeterministic(input: string): ScrubResult {
  let text = input;
  const redactions: Record<string, number> = {};
  for (const { name, re } of PATTERNS) {
    text = text.replace(re, () => {
      redactions[name] = (redactions[name] ?? 0) + 1;
      return name;
    });
  }
  return { text, redactions };
}

// Full scrub: deterministic first, then an LLM pass for names/free-form PII.
// The LLM only redacts; if it errors, we still return the deterministic result.
export async function scrub(input: string, useLlm = true): Promise<ScrubResult> {
  const det = scrubDeterministic(input);
  if (!useLlm) return det;
  try {
    const r = await llm().classify<{ redacted: string }>({
      system:
        'Redact any remaining personal data from the text: full names, addresses, ' +
        'account usernames, or any other PII. Replace names with <NAME>, addresses with <ADDRESS>, ' +
        'usernames with <USERNAME>. Keep all other text verbatim. Do not add commentary.',
      user: det.text,
      schemaName: 'pii_redact',
      schema: { type: 'object', properties: { redacted: { type: 'string' } }, required: ['redacted'] },
    });
    const redacted = r.data.redacted || det.text;
    // Re-run deterministic on the LLM output as a belt-and-suspenders pass.
    return scrubDeterministic(redacted);
  } catch {
    return det;
  }
}

// True if any high-confidence PII pattern survives (used by the validator).
export function hasResidualPii(text: string): boolean {
  return PATTERNS.some(({ re }) => {
    re.lastIndex = 0;
    return re.test(text);
  });
}
