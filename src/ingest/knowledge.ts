// Self-service knowledge ingestion (powers the dashboard Knowledge page).
// Reuses the same embed/store/retrieve pipeline as the CLI sop:ingest, but
// works on in-memory text and replaces a single source instead of wiping all.
import { db } from '../db/pool.js';
import { dominantLang } from './kb-language.js';
import { upsertChunks, deleteChunksBySource, listChunkSources } from '../retrieval/pgvector.js';
import { deleteMediaBySource, insertMedia, type MediaInput } from '../retrieval/media.js';
import { scrub, hasResidualPii } from './pii-scrub.js';
import { refineForIngest, generateSearchQuestions } from './refine.js';
import { ensureCoverage, type Coverage } from './coverage.js';
import { getKnowledgeAutoclean, getKnowledgeSynthQuestions, getVisionEnabled } from '../config/store.js';
import { readsAsEnglish } from '../pipeline/stages/detect.js';
import { readsAsLocal } from '../pipeline/stages/market-lang.js';
import { describeImageData } from '../pipeline/stages/vision.js';
import { logger } from '../lib/logger.js';
import type { KnowledgeCard } from './extract-cards.js';
import { splitQa, countQaMarkers } from './qa-split.js';

// Strip inline image position markers; the image↔scenario link is carried by the
// card (its heading), so markers are not needed in the stored/embedded text.
function stripImgMarkers(s: string): string {
  return s.replace(/\[\[IMG:img\d+\]\]/g, '').replace(/\n{3,}/g, '\n\n').trim();
}

// Count of real content characters (letters/digits) — used to drop junk chunks.
function significantLen(s: string): number {
  return (s.match(/[\p{L}\p{N}]/gu) || []).length;
}

// 'id' added 2026-12-05 (owner: knowledge follows the market language): an
// Indonesian chunk was tagged 'en', so it never got retrieval's language-match
// bonus on Indonesian chats (src/retrieval/pgvector.ts langMatch).
export function detectKnowledgeLang(heading: string | null, text: string): 'en' | 'tl' | 'id' {
  const sample = `${heading ?? ''}\n${text}`;
  if (/\b(TAG|Tagalog)\b/i.test(sample)) return 'tl';
  if (/\b(po|opo|salamat|maaari|paki|pakibigay|pakihintay|maghintay|inyong|kayo|sayo|natin|hindi|walang)\b/i.test(sample)) return 'tl';
  const dominant = dominantLang(sample);
  if (dominant === 'id' || (dominant == null && readsAsLocal(sample, 'id') && !readsAsEnglish(sample))) return 'id';
  return 'en';
}

// Bounded-concurrency map so a single card with many screenshots can't burst N
// simultaneous vision calls (rate-limit 429s → silent caption loss).
async function mapLimit<T, R>(items: T[], limit: number, fn: (item: T, i: number) => Promise<R>): Promise<R[]> {
  const out: R[] = new Array(items.length);
  let idx = 0;
  const workers = Array.from({ length: Math.min(Math.max(1, limit), items.length || 1) }, async () => {
    while (idx < items.length) {
      const i = idx++;
      out[i] = await fn(items[i]!, i);
    }
  });
  await Promise.all(workers);
  return out;
}

export type KnowledgeCategory = 'sop' | 'handbook' | 'bo_flow' | 'transcript' | 'template';
export const KNOWLEDGE_CATEGORIES: KnowledgeCategory[] = ['sop', 'handbook', 'bo_flow', 'transcript', 'template'];

const MAX_CHUNK = 1500; // chars

// Trailing \b deliberately dropped for the fused forms (winmayav3, winmaya.net,
// winmaya_bot, …) — confirmed live: "https://www.winmayav3.net/terms-and-
// conditions" does NOT match \bwinmaya\b (no word boundary between "winmaya"
// and "v3", both are \w characters), so 13 chunks with a hardcoded Winmaya URL
// went undetected and stayed company=NULL (shown to every brand). A leading
// \b is kept so this still only matches at a real word start.
const COMPANY_ALIASES: Array<{ company: string; re: RegExp }> = [
  { company: 'Winmaya', re: /\bwin\s*maya\b|\bwinmaya/i },
  { company: 'YesPH', re: /\byes\s*ph\b|\byesph/i },
  { company: 'Luckon', re: /\bluck\s*on\b|\bluckon/i },
  { company: 'BayPH', re: /\bbay\s*ph\b|\bbayph/i },
  { company: 'LuckPH', re: /\bluck\s*ph\b|\bluckph/i },
  { company: 'BigPH', re: /\bbig\s*ph\b|\bbigph/i },
  { company: 'ProPH', re: /\bpro\s*ph\b|\bproph/i },
  { company: 'SpinHQ', re: /\bspin\s*hq\b|\bspinhq/i },
  { company: 'RollPH', re: /\broll\s*ph\b|\brollph/i },
  { company: 'C9', re: /\bc9\b/i },
];

export function detectCompany(heading: string | null, text: string): string | null {
  const sample = `${heading ?? ''}\n${text}`;
  const hit = COMPANY_ALIASES.find((c) => c.re.test(sample));
  return hit?.company ?? null;
}

// Split text into retrieval chunks: prefer markdown "# " headings; else blank-
// line paragraphs; hard-cap each chunk so embeddings stay focused.
export function chunkText(text: string): Array<{ heading: string | null; text: string }> {
  const clean = text.replace(/\r\n/g, '\n').trim();
  if (!clean) return [];
  // A FAQ ("## Question? answer …" 3+ times): one chunk per question, so the
  // AI never mixes neighbouring answers (UAT 2026-12-02, src/ingest/qa-split.ts).
  if (countQaMarkers(clean) >= 3) {
    const pairs = splitQa(clean);
    if (pairs.length >= 3) return pairs.flatMap((p) => capBlock(p.question, p.answer));
  }
  let blocks: Array<{ heading: string | null; body: string }>;
  if (/^#\s/m.test(clean)) {
    blocks = clean.split(/^#\s/m).map((s) => s.trim()).filter(Boolean).map((sec) => {
      const lines = sec.split('\n');
      // Body is the content UNDER the heading (empty for a heading-only section).
      // Do NOT fall back to duplicating the heading as the body — that doubles a
      // content-free "# Title" section past the junk-length filter and pollutes
      // retrieval with an empty chunk.
      return { heading: (lines[0] ?? '').trim() || null, body: lines.slice(1).join('\n').trim() };
    });
  } else {
    blocks = clean.split(/\n\s*\n/).map((p) => p.trim()).filter(Boolean).map((p) => ({ heading: null, body: p }));
  }
  // Enforce the size cap (split oversize blocks on sentence/line boundaries).
  return blocks.flatMap((b) => capBlock(b.heading, b.body));
}

// Split one heading+body into chunks of at most MAX_CHUNK chars. Sentence/line
// boundaries first; a single "sentence" longer than the cap (a table row, a
// pasted export with no punctuation) is hard-split on whitespace, then on raw
// characters. Without this a FAQ answer or punctuation-free block reached the
// embeddings API whole and the whole upload 500'd on OpenAI's 8192-token input
// limit (JAVA knowledge upload, 2026-12-09).
function capBlock(heading: string | null, body: string): Array<{ heading: string | null; text: string }> {
  const head = heading && heading.length > 300 ? heading.slice(0, 300) : heading;
  const wrap = (t: string) => ({ heading: head, text: head ? `${head}\n${t}` : t });
  const full = head ? `${head}\n${body}` : body;
  if (full.length <= MAX_CHUNK) return [{ heading: head, text: full }];
  const room = Math.max(300, MAX_CHUNK - (head ? head.length + 1 : 0));
  const pieces: string[] = [];
  for (const sentence of body.split(/(?<=[.!?])\s+|\n/)) {
    if (sentence.length <= room) { pieces.push(sentence); continue; }
    let rest = sentence;
    while (rest.length > room) {
      let cut = rest.lastIndexOf(' ', room);
      if (cut < room / 2) cut = room;
      pieces.push(rest.slice(0, cut));
      rest = rest.slice(cut).trimStart();
    }
    if (rest) pieces.push(rest);
  }
  const out: Array<{ heading: string | null; text: string }> = [];
  let buf = '';
  for (const piece of pieces) {
    if (buf && (buf + ' ' + piece).length > room) { out.push(wrap(buf.trim())); buf = piece; }
    else buf += (buf ? ' ' : '') + piece;
  }
  if (buf.trim()) out.push(wrap(buf.trim()));
  return out;
}

export interface IngestInput {
  category: KnowledgeCategory;
  source: string;       // display name (file name or label)
  text: string;
  intent?: string | null;
  /** Language the text is known to be in (e.g. translated to the market language); else detected per chunk. */
  lang?: string;
}

// Ingest one source: chunk, (PII-scrub transcripts), embed, replace-by-source.
export const REVIEWED_KNOWLEDGE_PREFIX = 'reviewed-knowledge:';

export async function ingestKnowledge(market: string, input: IngestInput): Promise<{ ingested: number; skipped: number; coverage?: Coverage }> {
  const conn = await db();
  const marketId = (await conn.query<{ id: number }>('SELECT id FROM markets WHERE code=$1', [market.toUpperCase()])).rows[0]?.id;
  if (marketId == null) throw new Error(`market ${market} not found`);

  const source = input.source.trim() || `${input.category}-${KNOWLEDGE_CATEGORIES.indexOf(input.category)}`;
  if (source.startsWith(REVIEWED_KNOWLEDGE_PREFIX)) throw new Error('Gunakan Review knowledge untuk mengubah sumber ini.');
  // AI cleanup/restructure (sop/handbook/bo_flow) — facts preserved. Deterministic
  // light-clean always runs. Templates/transcripts are kept faithful.
  const autoClean = await getKnowledgeAutoclean(market);
  const { text: refinedText } = await refineForIngest(input.category, input.text, autoClean);
  let chunks = chunkText(refinedText);

  let skipped = 0;
  // Drop junk/empty chunks (a heading with no real body, whitespace-only frags)
  // so we don't waste embeddings and clutter search with useless matches.
  {
    const before = chunks.length;
    chunks = chunks.filter((c) => significantLen(c.text) >= 15);
    skipped += before - chunks.length;
  }
  // Completeness: every meaningful source line must sit in a chunk; a dropped
  // line is stored as-is (src/ingest/coverage.ts). Transcripts are style-only
  // and PII-scrubbed — not recovered raw.
  let coverage: Coverage | undefined;
  if (input.category !== 'transcript') {
    const r = ensureCoverage(input.text, chunks, (heading, text) => ({ heading, text }));
    chunks = r.chunks; coverage = r.coverage;
    if (coverage.recovered) logger.warn({ market, source, ...coverage }, 'knowledge upload: lines missing after refine/chunking were stored as-is');
  }
  if (input.category === 'transcript') {
    // Scrub PII, then drop any chunk where high-confidence PII survives.
    const scrubbed: Array<{ heading: string | null; text: string }> = [];
    for (const c of chunks) {
      const s = await scrub(c.text, true);
      if (hasResidualPii(s.text)) { skipped++; continue; }
      scrubbed.push({ heading: c.heading, text: s.text });
    }
    chunks = scrubbed;
  }
  if (chunks.length === 0) return { ingested: 0, skipped };

  // Synthetic search questions: embed likely customer phrasings ALONGSIDE the
  // answer so retrieval matches messy real-world queries. Answer/handbook docs
  // only (templates stay verbatim; transcripts are style-only). Toggleable.
  let embedTexts: string[] | null = null;
  if (input.category !== 'transcript' && (await getKnowledgeSynthQuestions(market))) {
    const qs = await generateSearchQuestions(chunks.map((c) => c.text));
    embedTexts = chunks.map((c, i) => (qs[i] ? `Questions customers ask:\n${qs[i]}\n\n${c.text}` : c.text));
  }

  // Replace this source only (idempotent re-upload) — but capture the OLD
  // rows' ids and only delete them AFTER the new ones are embedded+inserted
  // successfully. Embedding is a network call to an external provider and can
  // fail outright (e.g. an invalid/expired API key); deleting the old rows
  // first would leave the source with nothing at all if that call then throws
  // (confirmed live 2026-09-03: an OpenAI 401 mid re-ingest wiped the "How to
  // win in your site?" owner correction with no replacement ever inserted).
  const staleIds = (await conn.query<{ id: number }>(
    `SELECT id FROM sop_chunks WHERE market_id = $1 AND source_file = $2`,
    [marketId, source],
  )).rows.map((r) => r.id);
  const ingested = await upsertChunks(
    marketId,
    chunks.map((c, i) => ({
      intent: input.intent ?? null,
      lang: input.lang ?? detectKnowledgeLang(c.heading, c.text),
      company: detectCompany(c.heading, c.text),
      heading: c.heading,
      text: c.text,
      embedText: embedTexts ? embedTexts[i] : undefined,
      sourceFile: source,
      category: input.category,
    })),
  );
  // Only reached once the new rows are safely inserted — the old ones (by id,
  // not by source-file, so this can never touch the rows just inserted above)
  // are now superseded and safe to drop.
  if (staleIds.length) await conn.query(`DELETE FROM sop_chunks WHERE id = ANY($1::int[])`, [staleIds]);
  logger.info({ market, category: input.category, source, ingested, skipped, synthQ: !!embedTexts }, 'knowledge ingested');
  return { ingested, skipped, coverage };
}

// Dry-run: show what an upload WOULD produce (chunk count, sample headings,
// warnings) without embedding or inserting anything. Uses deterministic
// light-clean only (no LLM) so it's fast + free; counts are approximate if AI
// auto-clean is on. Lets the owner catch junk/huge files before committing.
export async function previewKnowledge(
  input: IngestInput,
): Promise<{ chunks: number; dropped: number; avgLen: number; sampleHeadings: string[]; warnings: string[] }> {
  const { text: light } = await refineForIngest(input.category, input.text, false);
  let chunks = chunkText(light);
  const before = chunks.length;
  chunks = chunks.filter((c) => significantLen(c.text) >= 15);
  const dropped = before - chunks.length;
  const lens = chunks.map((c) => c.text.length);
  const avgLen = lens.length ? Math.round(lens.reduce((a, b) => a + b, 0) / lens.length) : 0;
  const headings = [...new Set(chunks.map((c) => c.heading).filter(Boolean))] as string[];
  const warnings: string[] = [];
  if (chunks.length === 0) warnings.push('No usable content found after cleanup — check the file.');
  if (chunks.length > 400) warnings.push(`Very large (${chunks.length} chunks) — consider splitting into smaller files.`);
  if (dropped > 0) warnings.push(`${dropped} empty/junk chunk(s) will be skipped automatically.`);
  const tiny = chunks.filter((c) => significantLen(c.text) < 40).length;
  if (tiny > 0) warnings.push(`${tiny} very short chunk(s) — these may match weakly.`);
  return { chunks: chunks.length, dropped, avgLen, sampleHeadings: headings.slice(0, 12), warnings };
}

// The parts an upload would become, for the duplicate check (src/ingest/kb-dedupe.ts):
// deterministic light-clean + the same chunker as ingest (no LLM), like previewKnowledge.
export async function knowledgeParts(category: KnowledgeCategory, text: string): Promise<Array<{ heading: string | null; text: string }>> {
  const { text: light } = await refineForIngest(category, text, false);
  return chunkText(light).filter((c) => significantLen(c.text) >= 15);
}
export function cardParts(cards: KnowledgeCard[]): Array<{ heading: string | null; text: string }> {
  return cards.flatMap((card) => chunkText(stripImgMarkers(card.text)).map((c) => ({ heading: (card.heading || '').trim() || c.heading, text: c.text })))
    .filter((c) => significantLen(c.text) >= 15);
}

// Ingest a file as CARDS (scenario = text + its screenshot[s]). Each card's
// text is refined/chunked under the card's scenario heading, and its images are
// stored as media linked to (source, heading) so the pipeline can send them with
// the reply. Replace-by-source for both chunks and media (idempotent re-upload).
export async function ingestCards(
  market: string,
  category: KnowledgeCategory,
  source: string,
  cards: KnowledgeCard[],
): Promise<{ ingested: number; images: number; skipped: number; coverage: Coverage }> {
  const conn = await db();
  const marketId = (await conn.query<{ id: number }>('SELECT id FROM markets WHERE code=$1', [market.toUpperCase()])).rows[0]?.id;
  if (marketId == null) throw new Error(`market ${market} not found`);
  const src = source.trim() || `${category}-cards`;
  if (src.startsWith(REVIEWED_KNOWLEDGE_PREFIX)) throw new Error('Gunakan Review knowledge untuk mengubah sumber ini.');
  const autoClean = await getKnowledgeAutoclean(market);

  const allChunks: Array<{ intent: string | null; lang: string; company: string | null; heading: string | null; text: string; sourceFile: string; category: string }> = [];
  const media: MediaInput[] = [];
  let skipped = 0;
  const coverage: Coverage = { lines: 0, recovered: 0 };

  const captionImages = category !== 'transcript' && (await getVisionEnabled(market));
  for (const card of cards) {
    const heading = (card.heading || '').trim() || null;
    // Refine the body (facts preserved; templates kept faithful), strip markers.
    const { text: refined } = await refineForIngest(category, stripImgMarkers(card.text), autoClean);
    let body = stripImgMarkers(refined);
    if (category === 'transcript') {
      const s = await scrub(body, true);
      if (hasResidualPii(s.text)) { skipped += 1; continue; }
      body = s.text;
    }
    if (!body) continue;
    // Chunk the card body, but pin every chunk to the card's scenario heading so
    // its media (keyed by heading) always matches at retrieval/send time.
    // Completeness (src/ingest/coverage.ts): a card line no chunk carries is
    // stored as-is. Transcripts are scrubbed style material — not recovered raw.
    const cardChunks = chunkText(body);
    const covered = category === 'transcript'
      ? { chunks: cardChunks, coverage: { lines: 0, recovered: 0 } }
      : ensureCoverage(stripImgMarkers(card.text), cardChunks, (h, text) => ({ heading: h, text: h ? `${h}\n${text}` : text }), heading);
    coverage.lines += covered.coverage.lines; coverage.recovered += covered.coverage.recovered;
    for (const c of covered.chunks) {
      allChunks.push({ intent: null, lang: detectKnowledgeLang(heading, c.text), company: card.company ?? detectCompany(heading, c.text), heading, text: c.text, sourceFile: src, category });
    }
    // PRIVACY: transcripts are style-only and routinely contain member-submitted
    // screenshots with personal/confidential details. NEVER store/send/caption them.
    if (category !== 'transcript') {
      // Caption each screenshot (what it shows + on-screen text) so the AI can
      // explain its own guides and the image text becomes searchable. The caption
      // lives (a) on the media row, and (b) as a separate 'screenshot'-category
      // grounding chunk — NOT in the deliverable template chunk, so it is never
      // sent verbatim to a customer (only the template fast-path delivers, and it
      // only triggers on category='template').
      const captions = captionImages
        ? await mapLimit(card.images, 4, (img) => describeImageData(img.mime, img.bytes))
        : card.images.map(() => '');
      if (captionImages) {
        const failed = captions.filter((c) => !c).length;
        if (failed) logger.warn({ source: src, heading, failed, total: card.images.length }, 'some screenshot captions failed (kept image, no caption)');
      }
      // A screenshot is inherently one brand's actual UI (unlike text, which can
      // genuinely be shared across companies) — scope it the same way the card's
      // own text chunks are, so it's never served to a different company's
      // customers. Same detection signal as the text chunks (card.company wins,
      // else sniff the heading/body for a brand name; null = shown to everyone).
      const imgCompany = card.company ?? detectCompany(heading, body);
      card.images.forEach((img, i) => {
        media.push({ sourceFile: src, heading, ord: i + 1, mime: img.mime, dataB64: img.bytes.toString('base64'), sendEnabled: true, description: captions[i] || null, company: imgCompany });
        if (captions[i]) {
          allChunks.push({ intent: null, lang: detectKnowledgeLang(heading, captions[i]), company: card.company ?? detectCompany(heading, captions[i]), heading: heading ? `${heading} (screenshot)` : 'Screenshot', text: `Screenshot for "${heading ?? 'this guide'}" shows: ${captions[i]}`, sourceFile: src, category: 'screenshot' });
        }
      });
    }
  }

  // Replace this source (chunks + media), then insert.
  await deleteChunksBySource(marketId, src);
  await deleteMediaBySource(marketId, src);
  const ingested = allChunks.length ? await upsertChunks(marketId, allChunks) : 0;
  const images = await insertMedia(marketId, media);
  if (coverage.recovered) logger.warn({ market, source: src, ...coverage }, 'knowledge cards: lines missing after refine/chunking were stored as-is');
  logger.info({ market, category, source: src, ingested, images, skipped, ...coverage }, 'knowledge cards ingested');
  return { ingested, images, skipped, coverage };
}

export async function listKnowledge(market: string): Promise<Array<{ source: string; category: string | null; companies: string[]; chunks: number; updatedAt: string }>> {
  const conn = await db();
  const marketId = (await conn.query<{ id: number }>('SELECT id FROM markets WHERE code=$1', [market.toUpperCase()])).rows[0]?.id;
  if (marketId == null) return [];
  return listChunkSources(marketId);
}

export async function knowledgeSourceDetail(
  market: string,
  source: string,
): Promise<Array<{ id: number; heading: string | null; text: string; category: string | null; company: string | null; createdAt: string }>> {
  const conn = await db();
  const marketId = (await conn.query<{ id: number }>('SELECT id FROM markets WHERE code=$1', [market.toUpperCase()])).rows[0]?.id;
  if (marketId == null) return [];
  const { rows } = await conn.query<{ id: number; heading: string | null; chunk_text: string; category: string | null; company: string | null; created_at: string }>(
    `SELECT id, heading, chunk_text, category, company, created_at
       FROM sop_chunks
      WHERE market_id = $1 AND source_file = $2
      ORDER BY id`,
    [marketId, source],
  );
  return rows.map((r) => ({
    id: r.id,
    heading: r.heading,
    text: r.chunk_text,
    category: r.category,
    company: r.company,
    createdAt: r.created_at,
  }));
}

export async function deleteKnowledgeSource(market: string, source: string): Promise<number> {
  const conn = await db();
  const marketId = (await conn.query<{ id: number }>('SELECT id FROM markets WHERE code=$1', [market.toUpperCase()])).rows[0]?.id;
  if (marketId == null) return 0;
  await deleteMediaBySource(marketId, source);
  // Its FAQ fast-path pairs go too (a deleted FAQ sheet must stop answering).
  await conn.query('DELETE FROM faq_entries WHERE market_id = $1 AND source_file = $2', [marketId, source]);
  (await import('../retrieval/faq.js')).clearFaqCache();
  return deleteChunksBySource(marketId, source);
}

// ── Per-question view of one source (JavaFX QA ADM-042, 2026-12-08) ──
// A FAQ sheet uploads as one source of N question chunks; QA needed to see
// the questions one by one and remove a single outdated one without deleting
// the whole sheet. A question = its faq_entries row (the fast-path answer)
// plus the chunks whose heading is that question.
export interface SourceQuestion { question: string; category: string | null; answer: string; chunks: number; faq: boolean }

export async function sourceQuestions(market: string, source: string): Promise<SourceQuestion[]> {
  const conn = await db();
  const marketId = (await conn.query<{ id: number }>('SELECT id FROM markets WHERE code=$1', [market.toUpperCase()])).rows[0]?.id;
  if (marketId == null) return [];
  const { rows } = await conn.query<{ question: string; category: string | null; answer: string; chunks: number; faq: boolean }>(
    `WITH ch AS (
       SELECT heading AS question, min(category) AS category, min(chunk_text) AS answer, count(*)::int AS chunks, min(id) AS first_id
         FROM sop_chunks WHERE market_id = $1 AND source_file = $2 AND heading IS NOT NULL AND heading <> '' GROUP BY heading),
     fq AS (SELECT question, category, answer, min(id) AS first_id FROM faq_entries WHERE market_id = $1 AND source_file = $2 GROUP BY question, category, answer)
     SELECT COALESCE(fq.question, ch.question) AS question, COALESCE(fq.category, ch.category) AS category,
            COALESCE(fq.answer, ch.answer) AS answer, COALESCE(ch.chunks, 0) AS chunks, fq.question IS NOT NULL AS faq
       FROM fq FULL JOIN ch ON ch.question = fq.question
      ORDER BY COALESCE(fq.first_id, 1e9), ch.first_id`, [marketId, source]);
  return rows;
}

/** Removes one question of a source: its fast-path pair and its chunks. */
export async function deleteSourceQuestion(market: string, source: string, question: string): Promise<{ faq: number; chunks: number }> {
  const conn = await db();
  const marketId = (await conn.query<{ id: number }>('SELECT id FROM markets WHERE code=$1', [market.toUpperCase()])).rows[0]?.id;
  if (marketId == null) return { faq: 0, chunks: 0 };
  const f = await conn.query('DELETE FROM faq_entries WHERE market_id = $1 AND source_file = $2 AND question = $3', [marketId, source, question]);
  const c = await conn.query('DELETE FROM sop_chunks WHERE market_id = $1 AND source_file = $2 AND heading = $3', [marketId, source, question]);
  (await import('../retrieval/faq.js')).clearFaqCache();
  return { faq: f.rowCount ?? 0, chunks: c.rowCount ?? 0 };
}
