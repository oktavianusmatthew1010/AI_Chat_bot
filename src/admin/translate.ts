import { db } from '../db/pool.js';
import { llm } from '../llm/index.js';
import { recordLlmCall } from '../llm/budget.js';
import { localLangFor, conversationLocalLang, type LocalCode, type LocalLang } from '../pipeline/stages/market-lang.js';
export { localLangFor, conversationLocalLang, type LocalCode, type LocalLang };

// Console translator (owner request 2026-10-14): Tagalog ⇄ English for the
// agent reading a transcript. Internal only — nothing here reaches the
// customer. Results are cached in message_translations (migration 075).
//   'en'    → English: non-English → English, an English message stays (text null)
//   'tl'    → Tagalog: English → Tagalog, a Tagalog message stays (text null)
//   'auto'  Tagalog/Taglish → English, English → Tagalog
// The console's toggle and hover button pick 'en' or 'tl' by the language
// they detect (admin/components/translate.tsx), so the label names the result.
export type TranslateMode = 'en' | 'tl' | 'auto';
export type MessageTranslation = { id: number; sourceLang: string; targetLang: string | null; text: string | null };

// Small batches, a few at a time: 20 long messages in one call overran the
// classify defaults (512 tokens, 6 s) and timed out (staging, 2026-10-14).
const BATCH = 6;
const PARALLEL = 3;
const MAX_IDS = 300;

// The language "tl" stands for is the CHAT'S MARKET language (owner
// 2026-11-03, staging): PH Tagalog (prompts below, unchanged), BDT Bangla,
// PK Urdu, Mexico (code MY, name MXN) Spanish. The code stays "tl" so stored
// translations (message_translations.mode) and agents' saved choices keep
// working. Matched on the market code OR its name (names are currency codes);
// an unknown market keeps Tagalog. Guard context: protects against agents of
// a new market getting Tagalog. False trigger: a market code reused for
// another country ("MY" is Mexico here) — the name decides first.
const LOCAL: Record<LocalCode, { name: string; source: string; gloss: string; reply: string }> = {
  tl: { name: 'Tagalog', source: 'Tagalog or Taglish', gloss: '', reply: '' },
  bn: {
    name: 'Bangla', source: 'Bangla (Bengali script or Banglish)',
    gloss: 'natural, polite Bangla in Bengali script (the respectful "apni" form)',
    reply: 'natural, polite Bangla in Bengali script as a CS agent writes it: always the respectful "apni" form, never "tumi" / "tui"',
  },
  ur: {
    name: 'Urdu', source: 'Urdu (Urdu script or Roman Urdu)',
    gloss: 'natural, polite Urdu in Urdu script (the respectful "aap" form)',
    reply: 'natural, polite Urdu in Urdu script as a CS agent writes it: always the respectful "aap" form, never "tum" / "tu"',
  },
  es: {
    name: 'Spanish', source: 'Spanish',
    gloss: 'natural, polite Mexican Spanish (the respectful "usted" form)',
    reply: 'natural, polite Mexican Spanish as a CS agent writes it: always the respectful "usted" form, never "tú"',
  },
  th: {
    name: 'Thai', source: 'Thai',
    gloss: 'natural, polite Thai in Thai script',
    reply: 'natural, polite Thai in Thai script as a female CS agent writes it: polite particles "ค่ะ" / "คะ", the customer addressed as "คุณ"',
  },
  ms: {
    name: 'Malay', source: 'Malay (Bahasa Melayu)',
    gloss: 'natural, polite Malaysian Malay',
    reply: 'natural, polite Malaysian Malay as a CS agent writes it: the customer addressed as "tuan/puan" or "anda", never "kau" / "engkau"',
  },
  en: {
    name: 'English', source: 'English',
    gloss: 'natural, polite English',
    reply: 'natural, polite English as a CS agent writes it',
  },
  id: {
    name: 'Indonesian', source: 'Indonesian (Bahasa Indonesia)',
    gloss: 'natural, polite Indonesian',
    reply: 'natural, polite Indonesian as a CS agent writes it: the customer addressed as "Bapak/Ibu" or "Anda", never "kamu" / "lo"',
  },
};
function glossSystem(mode: TranslateMode, l: LocalCode): string {
  if (l === 'tl') return SYSTEM[mode];
  const L = LOCAL[l];
  const detect = `(source: "en" English, "tl" ${L.source}, "other")`;
  const keep = 'Preserve meaning, numbers, amounts, usernames, links, emojis and reference codes verbatim. Return one result per input id.';
  const head = 'You translate customer-support chat messages for an internal agent. For EACH item, detect its language ';
  if (mode === 'en') return SYSTEM.en.replace('"tl" Tagalog or Taglish', `"tl" ${L.source}`);
  if (mode === 'tl') return `${head}${detect}. If it is already ${L.name}, return translation null. Otherwise translate it to ${L.gloss}. ${keep}`;
  return `${head}${detect}. English → translate to ${L.gloss}. ${L.name} or any other language → translate to natural English. ${keep}`;
}
function replySystem(target: ReplyTarget, l: LocalCode): string {
  if (l === 'tl') return REPLY_SYSTEM[target];
  const L = LOCAL[l];
  if (target === 'en') return REPLY_SYSTEM.en.replace('"tl" Tagalog or Taglish', `"tl" ${L.source}`);
  return 'You translate a customer-support agent\'s reply to a customer of an online casino. Detect its language ' +
    `(source: "en" English, "tl" ${L.source}, "other"). If it is already ${L.name}, return translation null. ` +
    `Otherwise translate it to ${L.reply}. Keep common English casino/payment words like deposit, withdrawal, ` +
    'account, username, bonus as they are. Preserve meaning, tone, line breaks, numbers, amounts, usernames, links, ' +
    'emojis and reference codes (e.g. TK…) verbatim. Add nothing and drop nothing.';
}

const SYSTEM: Record<TranslateMode, string> = {
  en:
    'You translate customer-support chat messages for an internal agent. For EACH item, detect its language ' +
    '(source: "en" English, "tl" Tagalog or Taglish, "other"). If it is already English, return translation null. ' +
    'Otherwise translate it to natural English. Preserve meaning, numbers, amounts, usernames, links, emojis and ' +
    'reference codes verbatim. Return one result per input id.',
  tl:
    'You translate customer-support chat messages for an internal agent. For EACH item, detect its language ' +
    '(source: "en" English, "tl" Tagalog or Taglish, "other"). If it is already Tagalog or Taglish, return translation ' +
    'null. Otherwise translate it to natural, polite Filipino Tagalog (use "po" where a CS agent would). Preserve ' +
    'meaning, numbers, amounts, usernames, links, emojis and reference codes verbatim. Return one result per input id.',
  auto:
    'You translate customer-support chat messages for an internal agent. For EACH item, detect its language ' +
    '(source: "en" English, "tl" Tagalog or Taglish, "other"). English → translate to natural, polite Filipino ' +
    'Tagalog (use "po" where a CS agent would). Tagalog, Taglish or any other language → translate to natural ' +
    'English. Preserve meaning, numbers, amounts, usernames, links, emojis and reference codes verbatim. Return one ' +
    'result per input id.',
};

const SCHEMA = {
  type: 'object',
  properties: {
    results: {
      type: 'array',
      items: {
        type: 'object',
        properties: { id: { type: 'integer' }, source: { type: 'string', enum: ['en', 'tl', 'other'] }, translation: { type: ['string', 'null'] } },
        required: ['id', 'source', 'translation'],
      },
    },
  },
  required: ['results'],
};

/** Translations for `messageIds` of one conversation (ids from another
 *  conversation, empty or attachment-only messages are skipped). */
export async function translateMessages(convId: number, messageIds: number[], mode: TranslateMode): Promise<MessageTranslation[]> {
  const ids = [...new Set(messageIds.filter((n) => Number.isInteger(n) && n > 0))].slice(0, MAX_IDS);
  if (!ids.length) return [];
  const conn = await db();
  const rows = (await conn.query<{ id: number; text: string; cached: boolean; source_lang: string | null; target_lang: string | null; t: string | null }>(
    `SELECT m.id, m.text, mt.message_id IS NOT NULL cached, mt.source_lang, mt.target_lang, mt.text t
       FROM messages m LEFT JOIN message_translations mt ON mt.message_id = m.id AND mt.mode = $3
      WHERE m.conversation_id = $1 AND m.id = ANY($2::int[]) AND m.role IN ('customer', 'bot', 'agent') AND btrim(coalesce(m.text, '')) <> ''`,
    [convId, ids, mode],
  )).rows;
  const out: MessageTranslation[] = rows.filter((r) => r.cached).map((r) => ({ id: r.id, sourceLang: r.source_lang!, targetLang: r.target_lang, text: r.t }));
  const todo = rows.filter((r) => !r.cached);
  const chunks: typeof todo[] = [];
  for (let i = 0; i < todo.length; i += BATCH) chunks.push(todo.slice(i, i + BATCH));
  const local = todo.length ? (await conversationLocalLang(convId)).code : 'tl';
  const one = async (chunk: typeof todo): Promise<void> => {
    const r = await llm().classify<{ results: Array<{ id: number; source: string; translation: string | null }> }>({
      system: glossSystem(mode, local),
      user: JSON.stringify({ mode, items: chunk.map((m) => ({ id: m.id, text: m.text })) }),
      schemaName: 'console_translate',
      schema: SCHEMA,
      maxTokens: 2500,
      timeoutMs: 30_000,
    });
    await recordLlmCall({ conversationId: convId, stage: 'console_translate', model: r.model, usage: r.usage });
    const known = new Set(chunk.map((m) => m.id));
    for (const res of r.data.results ?? []) {
      if (!known.has(res.id)) continue;
      known.delete(res.id);
      const source = res.source === 'en' || res.source === 'tl' ? res.source : 'other';
      const original = chunk.find((m) => m.id === res.id)!.text.trim();
      const translated = res.translation?.trim();
      const text = translated && translated !== original ? translated : null;
      const target = !text ? null : mode === 'auto' ? (source === 'en' ? 'tl' : 'en') : mode;
      await conn.query(
        `INSERT INTO message_translations (message_id, mode, source_lang, target_lang, text) VALUES ($1, $2, $3, $4, $5)
         ON CONFLICT (message_id, mode) DO UPDATE SET source_lang = EXCLUDED.source_lang, target_lang = EXCLUDED.target_lang, text = EXCLUDED.text, created_at = NOW()`,
        [res.id, mode, source, target, text],
      );
      out.push({ id: res.id, sourceLang: source, targetLang: target, text });
    }
  };
  for (let i = 0; i < chunks.length; i += PARALLEL) await Promise.all(chunks.slice(i, i + PARALLEL).map(one));
  return out;
}

// ── Agent reply → Tagalog (owner request 2026-10-17) ─────────────────────────
// With the console's "Translate to English" toggle on (a Tagalog-speaking
// customer), the agent types English and the reply is sent in Tagalog. This
// one DOES reach the customer, so the prompt is a CS reply, not an internal
// gloss. Already Tagalog / Taglish → null (sent as typed). Not cached: a
// draft is not a stored message.
const REPLY_SYSTEM: Record<ReplyTarget, string> = { tl:
  'You translate a customer-support agent\'s reply to a Filipino customer of an online casino. Detect its language ' +
  '(source: "en" English, "tl" Tagalog or Taglish, "other"). If it is already Tagalog or Taglish, return translation ' +
  'null. Otherwise translate it to natural, polite Filipino Tagalog as a CS agent writes it: always the respectful ' +
  'form — "po" in every sentence, "kayo / ninyo / inyong / sa inyo", never "ka / mo / iyong / kita"; a greeting like ' +
  '"halo" / "hi" becomes "Hello po". Use correct Taglish verb forms for English loanwords (e.g. "is credited" → ' +
  '"na-credit na po", "will be processed" → "ipo-process po"). Keep common ' +
  'English casino/payment words like deposit, withdrawal, account, username, bonus, GCash as they are). Preserve ' +
  'meaning, tone, line breaks, numbers, amounts, usernames, links, emojis and reference codes (e.g. TK…) verbatim. ' +
  'Add nothing and drop nothing.',
// → English (owner 2026-10-19: the agent picks the reply language instead of
// it following the detected one).
en:
  'You translate a customer-support agent\'s reply to a customer of an online casino. Detect its language ' +
  '(source: "en" English, "tl" Tagalog or Taglish, "other"). If it is already English, return translation null. ' +
  'Otherwise translate it to natural, polite, professional English as a CS agent writes it. Preserve meaning, tone, ' +
  'line breaks, numbers, amounts, usernames, links, emojis and reference codes (e.g. TK…) verbatim. Add nothing and ' +
  'drop nothing.' };
export type ReplyTarget = 'tl' | 'en';
const REPLY_SCHEMA = {
  type: 'object',
  properties: { source: { type: 'string', enum: ['en', 'tl', 'other'] }, translation: { type: ['string', 'null'] } },
  required: ['source', 'translation'],
};
export const MAX_REPLY_CHARS = 4000;

/** The agent's draft in the market language (Tagalog on PH), or null when it is already in it. Throws on an LLM failure. */
export async function translateReplyToTagalog(convId: number, text: string): Promise<string | null> {
  return translateReply(convId, text, 'tl');
}
/** The agent's draft in `target`, or null when it is already in it. Throws on an LLM failure. */
export async function translateReply(convId: number, text: string, target: ReplyTarget): Promise<string | null> {
  const draft = text.trim().slice(0, MAX_REPLY_CHARS);
  if (!draft) return null;
  const local = (await conversationLocalLang(convId)).code;
  const r = await llm().classify<{ source: string; translation: string | null }>({
    system: replySystem(target, local),
    user: JSON.stringify({ text: draft, target }),
    schemaName: 'console_reply_translate',
    schema: REPLY_SCHEMA,
    maxTokens: 2500,
    timeoutMs: 30_000,
  });
  await recordLlmCall({ conversationId: convId, stage: 'console_reply_translate', model: r.model, usage: r.usage });
  const out = r.data.translation?.trim();
  // JavaFX QA ADMWA-007: the model sometimes writes the WORD "null" for "no
  // translation needed"; that string went to the customer as the reply.
  if (!out || /^(null|none|undefined|n\/a)$/i.test(out)) return null;
  return out !== draft ? out : null;
}
