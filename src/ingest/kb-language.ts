// Knowledge in the market's language (owner 2026-12-05: "utk data knowledge
// base juga mengikuti bahasa yang di pilih di market").
//   • a crawled web page in another language than the market's → translated
//     before it is stored (src/ingest/web-crawl.ts);
//   • a starter pack (Bahasa Indonesia) applied to an English market →
//     translated (src/kb/apply-starter.ts).
// Only Indonesian ↔ English are told apart (the two languages of the markets
// this server runs); any other market language keeps the text as it is.
// Translation failure → the original text is stored (never blocks an import).
import { llm } from '../llm/index.js';
import { logger } from '../lib/logger.js';
import { readsAsLocal, localLangFor, REPLY_STYLE, type LocalCode } from '../pipeline/stages/market-lang.js';
import { readsAsEnglish } from '../pipeline/stages/detect.js';
import { db } from '../db/pool.js';

/** 'id' / 'en' when a longer text is clearly mostly one of them, else null. */
export function dominantLang(text: string): 'id' | 'en' | null {
  const lines = text.split(/\n+/).map((l) => l.trim()).filter((l) => l.length > 15).slice(0, 80);
  if (!lines.length) return null;
  let id = 0, en = 0;
  for (const l of lines) {
    const isId = readsAsLocal(l, 'id'), isEn = readsAsEnglish(l);
    if (isId && !isEn) id++; else if (isEn && !isId) en++;
  }
  if (id + en < 2) return null;
  return id >= en * 2 ? 'id' : en >= id * 2 ? 'en' : null;
}

export async function marketLanguage(code: string): Promise<LocalCode> {
  const r = (await (await db()).query<{ code: string; name: string; default_lang: string | null }>('SELECT code, name, default_lang FROM markets WHERE upper(code) = upper($1)', [code])).rows[0];
  return r ? localLangFor(r.code, r.name, r.default_lang).code : 'tl';
}

const PIECE = 6000;
/** `text` in the market language `want` ('id' / 'en'); unchanged when it already is, or on failure. */
export async function toMarketLanguage(text: string, want: LocalCode): Promise<{ text: string; translated: boolean }> {
  if (want !== 'id' && want !== 'en') return { text, translated: false };
  const have = dominantLang(text);
  if (!have || have === want) return { text, translated: false };
  try {
    const parts: string[] = [];
    let buf = '';
    for (const para of text.split(/\n\n/)) {
      if ((buf + '\n\n' + para).length > PIECE && buf) { parts.push(buf); buf = para; } else buf = buf ? `${buf}\n\n${para}` : para;
    }
    if (buf) parts.push(buf);
    const out: string[] = [];
    for (const p of parts) {
      const r = await llm().generate({
        system: `Translate this knowledge-base text into ${REPLY_STYLE[want]}. Keep every fact, number, price, URL, product and brand name exactly. Keep the structure: "# " heading lines, "- " list lines and line breaks. Output ONLY the translated text.`,
        user: p,
      });
      const t = (r.text ?? '').trim();
      if (!t) throw new Error('empty translation');
      out.push(t);
    }
    return { text: out.join('\n\n'), translated: true };
  } catch (err) {
    logger.warn({ err: String(err), want }, 'knowledge translation failed; stored as written');
    return { text, translated: false };
  }
}

/** Short strings (starter-pack labels / questions / answers) in English, one call per batch; same length and order. */
export async function listToEnglish(items: string[]): Promise<string[] | null> {
  const out: string[] = [];
  try {
    for (let i = 0; i < items.length; i += 40) {
      const batch = items.slice(i, i + 40);
      const r = await llm().classify<{ items: string[] }>({
        system: 'Translate each item of the list (customer-service FAQ labels, questions and answers, written in Indonesian) into natural, polite English. Return the SAME number of items in the SAME order. Keep facts, emojis, numbers and names.',
        user: JSON.stringify(batch),
        schemaName: 'kb_list_en',
        schema: { type: 'object', properties: { items: { type: 'array', items: { type: 'string' } } }, required: ['items'] },
      });
      const got = r.data?.items;
      if (!Array.isArray(got) || got.length !== batch.length || got.some((x) => typeof x !== 'string' || !x.trim())) return null;
      out.push(...got.map((x) => x.trim()));
    }
    return out;
  } catch (err) {
    logger.warn({ err: String(err) }, 'starter pack translation failed');
    return null;
  }
}
