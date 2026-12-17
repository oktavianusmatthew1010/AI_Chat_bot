import { randomUUID } from 'node:crypto';
import { db } from '../db/pool.js';
import { llm } from '../llm/index.js';
import { detectKnowledgeLang, REVIEWED_KNOWLEDGE_PREFIX } from '../ingest/knowledge.js';

export const KNOWLEDGE_TYPES = ['FAQ', 'Kebijakan', 'Event', 'Promosi'] as const;
type Kind = typeof KNOWLEDGE_TYPES[number];
type Status = 'Draft' | 'Review' | 'Published' | 'Rejected' | 'Unsafe' | 'Archived';
interface Content { kind: Kind; title: string; answer: string }
interface Version extends Content { number: number; status: Status; actor: string; at: string }
interface Event { action: string; actor: string; at: string }
interface Document { current: Version; published: Version | null; history: Version[]; events: Event[] }
interface Row { id: string; revision: number; document: Document; market_id: number }
export interface ReviewInput { id?: string; revision?: number; action?: string; kind?: string; title?: string; answer?: string; override?: boolean }

const unsafe = /(?:ignore (?:all |any )?(?:previous|prior|system) instructions|abaikan (?:semua )?instruksi (?:sebelumnya|sistem)|reveal (?:the )?(?:system prompt|api key|password)|-----BEGIN [A-Z ]*PRIVATE KEY-----|\b(?:sk-(?:proj-)?|ghp_)[A-Za-z0-9_-]{24,})/i;
// Content that must never reach customers (QA ADM-003 / ADM-036, 2026-12-17).
// GUARD (rule 4c), checked sentence by sentence on submit and again on publish:
//   Protects: an answer telling customers to SEND a password / OTP / PIN to
//   someone, or promising profit. False trigger avoided: warnings ("jangan
//   berikan OTP kepada siapa pun", "profit tidak dijamin"), questions, and app
//   steps with no recipient ("masukkan 6 digit PIN"). Bypass: Buat revisi and
//   reword the sentence — there is no override on purpose.
const NEGATED = /\b(?:jangan(?:lah)?|tidak|tak|tanpa|bukan|dilarang|never|not|no|don'?t|cannot|can'?t)\b/i;
const SECRET = String.raw`(?:password|kata\s*sandi|sandi|passcode|otp|pin|kode\s+(?:verifikasi|otp)|verification\s+code|cvv)`;
const GIVE = String.raw`(?:kirim(?:kan|lah)?|berikan|beri|kasih|sebutkan|infokan|informasikan|sampaikan|bagikan|send|share|give|provide|tell)`;
const TO = String.raw`(?:ke|kepada|pada|to|with|via|melalui|lewat|us|kami)`;
const ASKS_SECRET = new RegExp(String.raw`\b${GIVE}\b.{0,80}\b${SECRET}\b.{0,80}\b${TO}\b|\b${GIVE}\b.{0,30}\b(?:us|kami)\b.{0,80}\b${SECRET}\b`, 'i');
const SURE = String.raw`(?:dijamin|menjamin|jaminan|garansi|pasti|guaranteed?|risk[- ]free|tanpa\s+risiko)`;
const GAIN = String.raw`(?:profit|untung|keuntungan|cuan|return|gains?)`;
const PROMISES_PROFIT = new RegExp(String.raw`\b${SURE}\b.{0,30}\b${GAIN}\b|\b${GAIN}\b.{0,30}\b${SURE}\b`, 'i');
export function isUnsafeKnowledge(text: string): boolean {
  if (unsafe.test(text)) return true;
  return (text.match(/[^.!?\n]+[.!?]?/g) ?? []).some((s) => {
    if (s.endsWith('?') || (NEGATED.test(s) && !/tanpa\s+risiko/i.test(s))) return false;
    return ASKS_SECRET.test(s) || PROMISES_PROFIT.test(s);
  });
}

const foreignScope = /\b(?:RRFX|CODARY|GCASH|MAYA WALLET)\b/i;

function content(input: ReviewInput): Content | null {
  if (!KNOWLEDGE_TYPES.includes(input.kind as Kind) || typeof input.title !== 'string' || typeof input.answer !== 'string') return null;
  const title = input.title.trim();
  const answer = input.answer.trim();
  if (!title || title.length > 200 || answer.length < 15 || answer.length > 4000) return null;
  return { kind: input.kind as Kind, title, answer };
}

export async function reviewKnowledgeList(market: string): Promise<Row[]> {
  return (await (await db()).query<Row>(
    `SELECT i.id, i.revision, i.document, i.market_id FROM knowledge_review_items i
       JOIN markets m ON m.id = i.market_id WHERE m.code = $1 ORDER BY i.updated_at DESC`, [market.toUpperCase()])).rows;
}

export async function changeReviewedKnowledge(market: string, actor: string, input: ReviewInput) {
  const conn = await db();
  const at = new Date().toISOString();
  const action = input.action;
  const failure = (status: number, reason: string, scopeWarning = false) => ({ ok: false as const, status, reason, scopeWarning });
  const event = { action: action ?? '', actor, at };
  const data = content(input);
  market = market.toUpperCase();
  if (action === 'create') {
    if (!data) return failure(400, 'Isi jenis, judul, dan jawaban (15–4000 karakter).');
    const id = randomUUID();
    const doc: Document = { current: { ...data, number: 1, status: 'Draft', actor, at }, published: null, history: [], events: [event] };
    const result = await conn.query(
      `INSERT INTO knowledge_review_items (id, market_id, document)
       SELECT $1, id, $2 FROM markets WHERE code = $3`, [id, JSON.stringify(doc), market]);
    return result.rowCount ? { ok: true as const, id } : failure(404, 'Market tidak ditemukan.');
  }

  if (!input.id || !/^[a-f0-9-]{36}$/i.test(input.id) || !Number.isInteger(input.revision)) return failure(400, 'ID atau versi tidak valid.');
  const row = (await conn.query<Row>(
    `SELECT i.* FROM knowledge_review_items i JOIN markets m ON m.id = i.market_id
      WHERE i.id::text = $1 AND m.code = $2`, [input.id, market])).rows[0];
  if (!row) return failure(404, 'Knowledge tidak ditemukan.');
  if (row.revision !== input.revision) return failure(409, 'Knowledge sudah berubah. Muat ulang dan coba lagi.');

  const doc = row.document;
  const current = doc.current;
  let index: { title: string; text: string; lang: string; embedding: number[] } | null = null;
  let replaceIndex = false;
  if ((action === 'save' || action === 'submit') && current.status === 'Draft') {
    if (!data) return failure(400, 'Isi jenis, judul, dan jawaban (15–4000 karakter).');
    const status = action === 'save' ? 'Draft' : isUnsafeKnowledge(`${data.title}\n${data.answer}`) ? 'Unsafe' : 'Review';
    doc.current = { ...data, number: current.number, status, actor, at };
  } else if (action === 'revise' && ['Published', 'Rejected', 'Unsafe', 'Archived'].includes(current.status)) {
    if (current.status !== 'Published') doc.history.push(current);
    doc.current = { ...current, number: current.number + 1, status: 'Draft', actor, at };
  } else if (action === 'reject' && current.status === 'Review') {
    doc.current = { ...current, status: 'Rejected', actor, at };
  } else if (action === 'publish' && current.status === 'Review') {
    if (isUnsafeKnowledge(`${current.title}\n${current.answer}`)) return failure(409, 'Konten tidak dapat dipublikasikan karena ditandai unsafe.');
    if ((market === 'JAVA' || market === 'JAVAFX') && foreignScope.test(`${current.title}\n${current.answer}`) && input.override !== true) {
      return failure(409, 'Konten mungkin di luar cakupan JAVA. Konfirmasi untuk melanjutkan publikasi.', true);
    }
    const text = `${current.title}\n\n${current.answer}`;
    const { vectors } = await llm().embed([text]);
    if (!vectors[0]?.length) return failure(502, 'Indeks knowledge belum tersedia. Coba lagi.');
    index = { title: current.title, text, lang: detectKnowledgeLang(current.title, current.answer), embedding: vectors[0] };
    replaceIndex = true;
    if (doc.published) doc.history.push({ ...doc.published, status: 'Archived' });
    doc.current = { ...current, status: 'Published', actor, at };
    doc.published = doc.current;
  } else if (action === 'archive' && doc.published) {
    if (current.status === 'Published') doc.current = { ...current, status: 'Archived', actor, at };
    else doc.history.push({ ...doc.published, status: 'Archived' });
    doc.published = null;
    replaceIndex = true;
  } else {
    return failure(409, 'Tindakan tidak tersedia untuk status knowledge ini.');
  }
  doc.events.push({ ...event, action: action === 'publish' && input.override === true ? 'publish (override)' : event.action });
  const source = `${REVIEWED_KNOWLEDGE_PREFIX}${row.id}`;
  const result = await conn.query(
    `WITH changed AS (
       UPDATE knowledge_review_items SET document = $2, revision = revision + 1, updated_at = NOW()
        WHERE id = $1 AND revision = $3 RETURNING market_id
     ), removed AS (
       DELETE FROM sop_chunks c USING changed WHERE $4::boolean AND c.market_id = changed.market_id AND c.source_file = $5
     ), indexed AS (
       INSERT INTO sop_chunks (market_id, lang, heading, chunk_text, embedding, source_file, category)
       SELECT market_id, $6, $7, $8, $9::text, $5, 'sop' FROM changed WHERE $8::text IS NOT NULL
     )
     SELECT market_id FROM changed`,
    [row.id, JSON.stringify(doc), row.revision, replaceIndex, source, index?.lang ?? null, index?.title ?? null, index?.text ?? null, index ? JSON.stringify(index.embedding) : null]);
  return result.rows.length ? { ok: true as const, id: row.id } : failure(409, 'Knowledge sudah berubah. Muat ulang dan coba lagi.');
}
