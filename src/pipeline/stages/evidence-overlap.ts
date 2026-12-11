// Deterministic "the draft is taken from the knowledge" check (JavaFX QA
// CLI-007, 2026-12-08). "Saya withdrawal Sabtu, tapi kok belum masuk ya?" got a
// correct draft built from FAQ chunk #957 ("diajukan pada hari Sabtu … diproses
// pada hari kerja berikutnya"), but the model marked it grounded=false, so the
// answer ladder asked for the amount and then handed the chat to a human.
//
// GUARD (rule 4c) — used ONLY on non-casino markets (no BO, nothing to look up)
// when the model said "not grounded" but retrieval did return chunks:
//   Protects: a correct FAQ answer being withheld and the customer queued.
//   Rule: every number in the draft appears in the retrieved chunks, and at
//   least EVIDENCE_MIN of the draft's 3-word phrases are found in them.
//   False trigger: a draft that copies chunk wording but answers a different
//   question than asked (retrieval returned a neighbour) — the overlap floor
//   plus "all numbers present" keeps that rare; the customer can still ask
//   for a human. Bypass: config evidence_overlap_send=false (back to
//   ask-then-handoff). Casino markets never use it.
import { normKb } from '../../ingest/kb-dedupe.js';

export const EVIDENCE_MIN = 0.25;

function trigrams(norm: string): Set<string> {
  const w = norm ? norm.split(' ') : [];
  const out = new Set<string>();
  for (let i = 0; i + 3 <= w.length; i++) out.add(`${w[i]} ${w[i + 1]} ${w[i + 2]}`);
  return out;
}

/** Share of the draft's 3-word phrases found in the chunks, and whether all its numbers are there. */
export function draftEvidence(draft: string, chunks: string[]): { overlap: number; numbersOk: boolean } {
  const d = normKb(draft);
  const k = normKb(chunks.join('\n'));
  const dt = trigrams(d);
  if (!dt.size) return { overlap: 0, numbersOk: false };
  const kt = trigrams(k);
  let hit = 0;
  for (const t of dt) if (kt.has(t)) hit++;
  const kNums = new Set(k.match(/\d+/g) ?? []);
  const numbersOk = (d.match(/\d+/g) ?? []).every((n) => kNums.has(n));
  return { overlap: hit / dt.size, numbersOk };
}

export function draftSupportedByChunks(draft: string, chunks: string[]): boolean {
  if (!draft.trim() || !chunks.length) return false;
  const e = draftEvidence(draft, chunks);
  return e.numbersOk && e.overlap >= EVIDENCE_MIN;
}
