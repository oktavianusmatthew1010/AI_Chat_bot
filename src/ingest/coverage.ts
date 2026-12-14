// Upload completeness check (owner 2026-12-13: "the user must be able to trust
// that nothing is lost after uploading a KB file"). Tally's "AI Chat System.xlsx"
// lost 30 of 53 FAQ rows between refine and chunking with no warning.
//
// After refine + chunking, every meaningful line of the ORIGINAL text must be
// found in some chunk. A line that is not is stored as-is in an extra chunk
// ("recovered"), and the upload result reports the counts so the dashboard can
// show "64/64 baris tersimpan".
//
// GUARD (rule 4c) — `lineCovered` decides a line made it:
//   Protects: rows silently dropped by the AI refiner or the chunker.
//   It compares distinctive words (3+ letters/digits); a line counts as kept
//   when ≥ 60% of them sit in ONE chunk (the refiner rewords and reformats).
//   False trigger: a line the refiner legitimately removed (a running footer,
//   a page number — those never reach here: lightClean strips them and lines
//   under MIN_SIGNIFICANT are ignored) or reworded beyond 40% — it is then
//   stored twice (once reworded, once raw). Harmless for retrieval; nothing
//   is ever lost. Bypass: none needed.

const MIN_SIGNIFICANT = 15;  // letters/digits — shorter lines are not content
const MIN_WORDS = 3;         // a column header row ("Questions,Answers") is not content either
const KEEP_RATIO = 0.6;
const MAX_RECOVERED_CHUNK = 1400;

const words = (s: string): string[] =>
  (s.toLowerCase().normalize('NFKC').match(/[\p{L}\p{N}]{3,}/gu) ?? []);
const significant = (s: string) => (s.match(/[\p{L}\p{N}]/gu) ?? []).length;

/** Meaningful lines of a source text (CSV rows from a sheet count as lines). */
export function sourceLines(text: string): string[] {
  return text.replace(/\r\n/g, '\n').split('\n')
    .map((l) => l.replace(/\[\[IMG:[^\]]+\]\]/g, '').replace(/^[#>*\-\s]+/, '').trim())
    .filter((l) => significant(l) >= MIN_SIGNIFICANT && new Set(words(l)).size >= MIN_WORDS);
}

export function lineCovered(line: string, chunkSets: Array<Set<string>>): boolean {
  const w = [...new Set(words(line))];
  if (!w.length) return true;
  const need = Math.ceil(w.length * KEEP_RATIO);
  return chunkSets.some((set) => { let n = 0; for (const x of w) if (set.has(x) && ++n >= need) return true; return false; });
}

export interface Coverage { lines: number; recovered: number }

/**
 * Chunks + extra "recovered" chunks for every source line no chunk carries.
 * Consecutive missing lines are kept together (a question and its answer row).
 */
export function ensureCoverage<C extends { heading: string | null; text: string }>(
  source: string,
  chunks: C[],
  make: (heading: string | null, text: string) => C,
  heading: string | null = null,
): { chunks: C[]; coverage: Coverage } {
  const lines = sourceLines(source);
  const sets = chunks.map((c) => new Set(words(c.text)));
  const missing: Array<{ i: number; line: string }> = [];
  lines.forEach((line, i) => { if (!lineCovered(line, sets)) missing.push({ i, line }); });
  if (!missing.length) return { chunks, coverage: { lines: lines.length, recovered: 0 } };

  const extra: C[] = [];
  let buf: string[] = []; let last = -2;
  const flush = () => { if (buf.length) extra.push(make(heading, buf.join('\n'))); buf = []; };
  for (const m of missing) {
    const joined = [...buf, m.line].join('\n');
    if (m.i !== last + 1 || joined.length > MAX_RECOVERED_CHUNK) flush();
    if (m.line.length > MAX_RECOVERED_CHUNK) {
      for (let s = 0; s < m.line.length; s += MAX_RECOVERED_CHUNK) extra.push(make(heading, m.line.slice(s, s + MAX_RECOVERED_CHUNK)));
    } else buf.push(m.line);
    last = m.i;
  }
  flush();
  return { chunks: [...chunks, ...extra], coverage: { lines: lines.length, recovered: missing.length } };
}
