// FAQ text → one question/answer per item (UAT 2026-12-02, JavaFX).
//
// A FAQ document ("## Bagaimana cara …? 1. … 2. … ## Berapa …? …") used to be
// cut into fixed-size chunks, so one chunk held 3–8 different questions and
// the AI mixed their answers (registration Desktop + Mobile + requirements in
// one chunk → the "requirements" answer listed the sign-up form fields).
// splitQa() cuts on the "## " question markers instead; chunkText() uses it
// for any text with 3+ of them, and the upload route stores the pairs for the
// FAQ fast path (exact FAQ wording, ~1 s).
//
// GUARD (rule 4c): only text with at least 3 "## " markers is treated as a
// FAQ. Protects ordinary SOPs/handbooks (which use "#"/"##" as section titles)
// from being re-cut. False trigger: a handbook with 3+ "## " section titles —
// each section becomes one chunk, which is still a sensible unit.
import { formatReplyLayout } from '../pipeline/stages/reply-format.js';

export interface QaPair { category: string | null; question: string; answer: string }

/** Question part of a "## …" title line: up to the first "?" (kept), else the line without a trailing ":". */
function cutQuestion(line: string): { question: string; rest: string } {
  const q = line.indexOf('?');
  if (q > 0 && q < 220) return { question: line.slice(0, q + 1).trim(), rest: line.slice(q + 1).trim() };
  // "Cara Mengganti Password MT5 Melalui Dekstop:" → title; text after ":" is answer.
  const c = line.indexOf(':');
  if (c > 0 && c < 160) return { question: line.slice(0, c).trim(), rest: line.slice(c + 1).trim() };
  return { question: line.trim(), rest: '' };
}

export function countQaMarkers(text: string): number {
  return (text.match(/(^|\s)##\s+\S/g) ?? []).length;
}

/** Split FAQ-style text into question/answer pairs. "# Category" lines set the category. */
export function splitQa(text: string): QaPair[] {
  // "…jawaban. ## Pertanyaan berikut?" on one line → its own line.
  const t = text.replace(/\r\n/g, '\n').replace(/[ \t]+##[ \t]+(?=\S)/g, '\n## ');
  const out: QaPair[] = [];
  let category: string | null = null;
  let cur: QaPair | null = null;
  const flush = () => {
    if (cur) {
      cur.answer = formatReplyLayout(cur.answer.trim()).trim();
      if (cur.question && cur.answer) out.push(cur);
    }
    cur = null;
  };
  for (const raw of t.split('\n')) {
    const line = raw.trim();
    // "# X" is a category title — OR a question of its own when text follows it
    // before the next "##" (Tally "AI Chat System.xlsx", 2026-12-13: the refiner
    // wrote 30 simple Q&As as "# Question" + answer next to "## Guide" sections;
    // their answers were silently dropped as category lines, VIP-claim included).
    // An empty pending pair (a pure category) is discarded by flush().
    if (/^#\s+\S/.test(line)) {
      flush();
      const title = line.replace(/^#\s+/, '').trim();
      category = title || null;
      const { question, rest } = cutQuestion(title);
      cur = { category: null, question, answer: rest };
      continue;
    }
    if (/^##\s+\S/.test(line)) {
      flush();
      const { question, rest } = cutQuestion(line.replace(/^#+\s+/, ''));
      cur = { category, question: question.replace(/^#+\s*/, ''), answer: rest };
      continue;
    }
    if (cur) cur.answer += `\n${raw}`;
  }
  flush();
  // Same question twice (a document pasted twice): keep the first.
  const seen = new Set<string>();
  return out.filter((p) => { const k = p.question.toLowerCase().replace(/\W+/g, ' ').trim(); if (seen.has(k)) return false; seen.add(k); return true; });
}
