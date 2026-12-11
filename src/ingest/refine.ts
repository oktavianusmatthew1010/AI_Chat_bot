// Knowledge refiner: cleans + restructures raw extracted text on upload so the
// AI reads it far more effectively. Two layers:
//   1. lightClean — deterministic, free, zero-risk (fix line-wraps, strip page
//      numbers / repeated headers-footers / whitespace spam).
//   2. aiRefine — LLM rewrites into clean topic/Q&A markdown sections, removing
//      boilerplate/duplication, while keeping ALL facts/amounts/links exact.
import { llm } from '../llm/index.js';
import { logger } from '../lib/logger.js';

const REFINE_CATEGORIES = new Set(['sop', 'handbook', 'bo_flow']); // prose docs; NOT template/transcript (kept faithful)
const WINDOW = 6000;     // chars per LLM cleaning window
const CONCURRENCY = 6;   // parallel windows (keeps big docs fast / under timeout)

// Deterministic cleanup — always safe, never alters facts.
// stripRepeatedLines guards against running headers/footers in paginated prose
// (a page-number banner repeated on every page). It must be OFF for
// template/transcript uploads: those are commonly one file with the same
// heading or line repeated once per brand (e.g. "# GREETING" x11 brands), and
// the repeat-count heuristic below would mistake that legitimate structure for
// page furniture and delete it — silently merging unrelated Q&A blocks and
// blanking out answers. Callers pass stripRepeatedLines = REFINE_CATEGORIES.has(category)
// so it only runs for the prose categories (sop/handbook/bo_flow) it was built for.
export function lightClean(input: string, stripRepeatedLines = true): string {
  let t = input.replace(/\r\n/g, '\n');
  // Re-join words broken across a line break ("dep-\nosit" → "deposit").
  t = t.replace(/(\w)-\n(\w)/g, '$1$2');
  // Drop standalone page-number / "Page 3 of 20" lines.
  t = t.replace(/^[ \t]*(?:page\s+)?\d+(?:\s*(?:of|\/)\s*\d+)?[ \t]*$/gim, '');
  // Remove short lines that repeat many times (running headers/footers).
  if (stripRepeatedLines) {
    const counts = new Map<string, number>();
    for (const line of t.split('\n')) {
      const k = line.trim();
      if (k && k.length <= 80) counts.set(k, (counts.get(k) ?? 0) + 1);
    }
    const noise = new Set([...counts.entries()].filter(([, c]) => c >= 5).map(([k]) => k));
    if (noise.size) t = t.split('\n').filter((l) => !noise.has(l.trim())).join('\n');
  }
  // Collapse 3+ blank lines and trailing spaces.
  t = t.replace(/[ \t]+$/gm, '').replace(/\n{3,}/g, '\n\n').trim();
  return t;
}

const SYSTEM =
  'You clean and reformat raw customer-support documentation for a knowledge base. ' +
  'Reformat the TEXT into clean markdown: use "# Title" headings for each distinct topic or question, ' +
  'with short clear sentences or numbered steps under each. ' +
  'CRITICAL: keep every fact EXACTLY — all numbers, amounts, currency, percentages, dates, codes, and especially URLs/links. ' +
  'Do NOT add, remove, or change any fact, and do NOT answer questions or add commentary. ' +
  'Strip page numbers, repeated headers/footers, navigation, and join words broken across line breaks. ' +
  'Output ONLY a JSON object: {"markdown": string}. No fences.';

async function refineWindow(text: string): Promise<string> {
  try {
    // A 6000-char window re-emitted as markdown needs ~1.5-2k output tokens; the
    // 512 default truncated every window mid-JSON ("Unterminated string").
    const r = await llm().generate({ system: SYSTEM, user: text, cacheSystem: true, maxTokens: 4096, timeoutMs: 90_000 });
    const cleaned = r.text.trim().replace(/^```[a-z]*\n?/i, '').replace(/```$/, '');
    const parsed = JSON.parse(cleaned) as { markdown?: string };
    const md = String(parsed.markdown ?? '').trim();
    return md || text;
  } catch (err) {
    logger.warn({ err: String(err) }, 'refineWindow failed; using light-cleaned text');
    return text;
  }
}

// Split into windows on paragraph boundaries, refine in parallel batches.
async function aiRefine(text: string): Promise<string> {
  // A paragraph bigger than one window (a CSV / spreadsheet export has no blank
  // lines, so the whole file was ONE paragraph) is split on its lines; else the
  // model's JSON reply overran maxTokens, was cut mid-string, refine fell back
  // to raw text, and the slow round-trip pushed the upload past the dashboard
  // proxy's timeout → 500 on a successful ingest (JAVA "new FAQ.csv", 2026-12-10).
  const paras = text.split(/\n\s*\n/).flatMap((p) => {
    if (p.length <= WINDOW) return [p];
    const parts: string[] = [];
    let cur = '';
    for (const line of p.split('\n')) {
      if (cur && (cur + '\n' + line).length > WINDOW) { parts.push(cur); cur = line; }
      else cur += (cur ? '\n' : '') + line;
    }
    if (cur) parts.push(cur);
    return parts;
  });
  const windows: string[] = [];
  let buf = '';
  for (const p of paras) {
    if ((buf + '\n\n' + p).length > WINDOW && buf) { windows.push(buf); buf = p; }
    else buf += (buf ? '\n\n' : '') + p;
  }
  if (buf.trim()) windows.push(buf);

  const out: string[] = new Array(windows.length);
  for (let i = 0; i < windows.length; i += CONCURRENCY) {
    const slice = windows.slice(i, i + CONCURRENCY);
    const cleaned = await Promise.all(slice.map((w) => refineWindow(w)));
    cleaned.forEach((c, j) => { out[i + j] = c; });
  }
  return out.join('\n\n');
}

// ── Synthetic search questions ───────────────────────────────────────────────
// For each knowledge chunk, generate a few short questions a real customer might
// ask that this chunk answers. These are embedded ALONGSIDE the answer so the
// vector search matches messy, real-world phrasings (e.g. "bakit walang otp")
// even when the SOP is written formally. The questions are NOT shown to the
// customer — only the original answer text is. One LLM call per batch of chunks.
const Q_SYSTEM =
  'You write realistic short customer questions for a Philippines online-gaming support desk. ' +
  'For each knowledge snippet, output 3 short questions (English or Taglish, the way real customers type) ' +
  'that this snippet would answer. Keep each question under 12 words. Do NOT answer them. ' +
  'Output ONLY JSON: {"items":[{"i":<index>,"qs":["q1","q2","q3"]}, ...]} covering every snippet.';

const Q_BATCH = 8; // snippets per LLM call
const Q_CONCURRENCY = 4;

// slice() can cut an emoji's surrogate pair in half; OpenAI rejects the
// resulting lone \uD83D escape with 400 "Invalid body: failed to parse JSON".
function dropLoneSurrogates(s: string): string {
  return s.replace(/[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]/g, '');
}

// Returns, per input chunk, a short newline-joined block of questions (or '').
export async function generateSearchQuestions(texts: string[]): Promise<string[]> {
  const out: string[] = new Array(texts.length).fill('');
  const batches: Array<{ start: number; items: string[] }> = [];
  for (let s = 0; s < texts.length; s += Q_BATCH) batches.push({ start: s, items: texts.slice(s, s + Q_BATCH) });

  for (let b = 0; b < batches.length; b += Q_CONCURRENCY) {
    const slice = batches.slice(b, b + Q_CONCURRENCY);
    await Promise.all(
      slice.map(async ({ start, items }) => {
        const user =
          items.map((t, i) => `[${i}] ${dropLoneSurrogates(t.slice(0, 500)).replace(/\s+/g, ' ')}`).join('\n') +
          `\n\nReturn questions for indices 0..${items.length - 1}.`;
        try {
          const r = await llm().generate({ system: Q_SYSTEM, user, cacheSystem: true, maxTokens: 1500 });
          const cleaned = r.text.trim().replace(/^```[a-z]*\n?/i, '').replace(/```$/, '');
          const parsed = JSON.parse(cleaned) as { items?: Array<{ i: number; qs: string[] }> };
          for (const it of parsed.items ?? []) {
            if (typeof it?.i === 'number' && it.i >= 0 && it.i < items.length && Array.isArray(it.qs)) {
              out[start + it.i] = it.qs.filter(Boolean).slice(0, 3).join('\n');
            }
          }
        } catch (err) {
          logger.warn({ err: String(err) }, 'generateSearchQuestions batch failed; embedding answer text only');
        }
      }),
    );
  }
  return out;
}

// Entry point used by ingestKnowledge. autoClean gates the LLM layer; the
// deterministic lightClean always runs.
export async function refineForIngest(category: string, text: string, autoClean: boolean): Promise<{ text: string; refined: boolean }> {
  const light = lightClean(text, REFINE_CATEGORIES.has(category));
  if (autoClean && REFINE_CATEGORIES.has(category) && light.length > 0) {
    const md = await aiRefine(light);
    return { text: md, refined: true };
  }
  return { text: light, refined: false };
}
