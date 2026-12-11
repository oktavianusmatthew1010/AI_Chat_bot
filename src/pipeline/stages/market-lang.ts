// The chat's market language (owner 2026-11-03, staging): a market borrowing
// this server's AI (markets.ai_market) answers its customers in THEIR
// language, not the PH default. PH keeps Tagalog/English exactly as before —
// every function here returns "no change" for a 'tl' market.
//   PH / PHP → tl Tagalog · BDT → bn Bangla · PK / PKR → ur Urdu · MX / MXN → es Spanish
//   TH / THB → th Thai (LINE channel, owner 2026-11-11)
//   MYR / MALAYSIA → ms Malay (owner 2026-11-16, staging). Not "MY": that code was Mexico here.
//   IDR / ID / INDONESIA → id Indonesian (owner 2026-11-17, optimark).
// markets.default_lang naming one of these languages (e.g. 'id') wins over the
// name/code match, so a market whose code says nothing (RRFX filed under "PH")
// is set from the Markets page. 'en' / 'tl' / unknown → the name/code match.
// Matched on the market NAME first (names are currency codes; staging's Mexico
// has code "MY"), then the code. Unknown → Tagalog (the old behaviour).
// The console translator (src/admin/translate.ts, admin/components/translate.tsx)
// uses the same table.
import { db } from '../../db/pool.js';

export type LocalCode = 'tl' | 'bn' | 'ur' | 'es' | 'th' | 'ms' | 'id' | 'en';
export interface LocalLang { code: LocalCode; name: string }

const NAMES: Record<LocalCode, string> = { tl: 'Tagalog', bn: 'Bangla', ur: 'Urdu', es: 'Spanish', th: 'Thai', ms: 'Malay', id: 'Indonesian', en: 'English' };

// English market (owner 2026-11-17: "market baru jangan pakai Tagalog — greeting
// ikut bahasa yang dipilih saat membuat market"): default_lang 'en' on a market
// that is not the Philippines is English-only ('en'), never the Tagalog/Taglish
// PH mode. A PH market (name/code PHP/PH/PHILIPPINES) keeps 'tl' — English
// there was always "Tagalog or English, following the customer".
// Indonesian is the default (owner 2026-11-17: "bahasa Indonesia jadi bahasa
// default"): Tagalog only when a market's default_lang is explicitly 'tl'; a
// market with no / an unknown language and no name/code match is Indonesian.
export function localLangFor(code: string | null | undefined, name?: string | null, defaultLang?: string | null): LocalLang {
  const dl = (defaultLang ?? '').trim().toLowerCase();
  if (dl !== 'en' && dl in NAMES) return { code: dl as LocalCode, name: NAMES[dl as LocalCode] };
  const keys = [name, code].map((x) => (x ?? '').trim().toUpperCase());
  const pick = (k: string): LocalCode | null =>
    /^(BDT|BD|BANGLADESH)$/.test(k) ? 'bn' : /^(PKR|PK|PAKISTAN)$/.test(k) ? 'ur' : /^(MXN|MX|MEXICO)$/.test(k) ? 'es' : /^(THB|TH|THAILAND)$/.test(k) ? 'th' : /^(MYR|MALAYSIA)$/.test(k) ? 'ms' : /^(IDR|ID|INDONESIA)$/.test(k) ? 'id' : /^(PHP|PH|PHILIPPINES)$/.test(k) ? 'tl' : null;
  // Tagalog from the NAME only ("PHP" / "Philippines"): the code "PH" also
  // hosts non-Philippine brands here (RRFX) and must not imply Tagalog.
  const byName = pick(keys[0]!);
  const byCode = pick(keys[1]!);
  const matched = byName ?? (byCode === 'tl' ? null : byCode);
  const c: LocalCode = dl === 'en' ? 'en' : matched ?? 'id';
  return { code: c, name: NAMES[c] };
}

/** The local language of a conversation's (filing) market. */
export async function conversationLocalLang(convId: number): Promise<LocalLang> {
  const r = (await (await db()).query<{ code: string; name: string; default_lang: string | null }>(
    'SELECT m.code, m.name, m.default_lang FROM conversations c JOIN markets m ON m.id = c.market_id WHERE c.id = $1', [convId])).rows[0];
  return localLangFor(r?.code, r?.name, r?.default_lang);
}

// Script, or common words of the romanised form ("mera paisa nahi aaya",
// "amar taka ashe nai"). Same lists as admin/components/translate.tsx — keep
// the two in step. False trigger: a short English line with one of these
// words ("ki", "ya") — the reply language follows it for that turn only.
const MARKERS: Record<Exclude<LocalCode, 'tl'>, RegExp> = {
  bn: /[ঀ-৿]|\b(ami|amar|amake|apni|apnar|tumi|ki|keno|kivabe|kemne|koto|taka|ache|achhe|nai|nei|hobe|hoy|korbo|korte|koren|dhonnobad|bhai|vai|kotha|ekhon|kobe|pabo|pai|dibo|den)\b/i,
  ur: /[؀-ۿ]|\b(assalam\w*|asalam\w*|salam|alaikum|alaykum|walaikum\w*|hai|hain|kya|kyun|kyon|nahi|nahin|mera|meri|mere|mujhe|aap|ap|apka|apki|karo|karein|raha|rahi|paise|bhai|shukriya|kaise|kab|abhi|hoga|gaya|gayi|wapis|kitna|kitne)\b/i,
  // Thai: the script only (romanised Thai has no stable spelling to match).
  th: /[\u0E00-\u0E7F]/,
  // Malay: common words (Latin script). Not "lagi" / "ada" alone — Tagalog uses them too.
  ms: /\b(saya|aku|awak|anda|tak|tidak|boleh|nak|duit|akaun|kenapa|mengapa|bila|bilakah|sudah|dah|belum|terima\s*kasih|macam\s*mana|tolong|sila|wang|pengeluaran|keluarkan|bagaimana|berapa|mahu|hendak|baki|tunggu|lagi\s*belum|lah|kah|ini|masih|sahaja|cuma|dapat|masuk|mohon|salam|selamat|encik|cik|tuan|puan)\b/i,
  es: /[¿¡ñáéíóú]|\b(que|por|para|como|esta|estoy|mis|tengo|quiero|gracias|hola|retiro|deposito|cuenta|dinero|pero|cuando|donde|porque|ayuda|usted|necesito|puedo|hace|pago|saldo|bueno|buenas|cual|minimo)\b/i,
  // English market: the English checks (looksClearlyEnglish) decide — no extra words.
  en: /(?!)/,
  // Indonesian: common words incl. chat slang (gak, udah, gimana). Shares words
  // with Malay; a market is one or the other, so no clash.
  id: /\b(halo|hallo|hai|saya|aku|gue|gw|anda|kamu|tidak|tdk|gak|nggak|ngga|enggak|bisa|bisakah|mau|ingin|uang|duit|rekening|akun|kenapa|mengapa|knp|bagaimana|gimana|gmn|berapa|brp|kapan|sudah|sdh|udah|udh|belum|blm|terima\s*kasih|makasih|trims|tolong|mohon|silakan|silahkan|penarikan|tarik\s*dana|setor|setoran|saldo|masih|dong|kok|sih|nih|deh|aja|saja|selamat|pagi|siang|sore|malam|bapak|ibu|kak|kakak|apa|apakah|yang|dengan|untuk|bagaimanakah|tanya|daftar|cara|biaya|akunnya|dananya|lupa|ganti|mengganti|ubah|tambah|menambah|hapus|kirim|buka|masuk|lewat|melalui|pakai|kenapa|minta|tolong|bagaimana|ya|iya|yaa|iyaa|oke|okey|baik|benar|bener|salah|ini|itu|ada|dan|atau|juga|lagi|sama|sekali|banget|bgt|kalau|kalo|klo|tapi|tp|karena|krn|jadi|terus|trus|sampai|sampe|datang|dateng|barang|barangnya|pesanan|pesan|paket|rusak|hilang|kacau|parah|mantap|gagal|kembali|kembalikan|dikembalikan|bayar|beli|harga|kurir|resi|ongkir|kapan|sudah|belom|bang|mas|mbak|gan|sis|min|cek|tunggu|lama|cepat|kok|dimana|di\s*mana|kemana|kenapa|mana|bukan|jangan|tolongin|bantu|bantuan|lihat|liat|dapat|dapet|tidak|nggak|enggak|gk|ga|udah|jam|hari|besok|kemarin|sekarang|nomor|transfer\s*ke|uangnya|saya)\b/i,
};
/**
 * A reply with no language of its own: a list of labels + numbers ("- BCA USD:
 * 035-311-5585", account numbers, codes, URLs). JavaFX QA CLI-037 (2026-12-08):
 * the FAQ answer for "rekening deposit USD" is such a list; it has no Indonesian
 * marker word, so it was sent to the translator, which read the bare numbers
 * as something the CUSTOMER sent and answered "Terima kasih atas informasi…".
 * Such a list is sent as written: ≥60% of its lines are "label: value" / bullet
 * lines holding a number or link (≤ 8 words) or a bare link, and there is no
 * English sentence word in it. False trigger: a one-line English "Fee: 5 USD"
 * stays English on a local market — the market-language pass is skipped only
 * for such data lines.
 */
export function languageNeutral(text: string): boolean {
  const lines = (text || '').split(/\n+/).map((l) => l.trim()).filter(Boolean);
  if (!lines.length) return false;
  const words = (l: string) => l.replace(/https?:\/\/\S+/g, '').split(/\s+/).filter((w) => /\p{L}{2,}/u.test(w)).length;
  // "label: value" / a bullet with a number, or a bare link — not a sentence that happens to hold a number.
  const dataLine = (l: string) => /^https?:\/\/\S+$/.test(l) || ((/^[-•*]\s/.test(l) || /:\s*\S/.test(l)) && /\d|https?:\/\//.test(l) && words(l) <= 8);
  if (lines.filter(dataLine).length / lines.length < 0.6) return false;
  return !/\b(the|and|you|your|please|is|are|was|for|with|can|will|this|that|our|we|to)\b/i.test(text);
}

/** Does `text` read as this market language? Always false for Tagalog markets (the PH path decides those). */
export function readsAsLocal(text: string, code: LocalCode): boolean {
  return code !== 'tl' && MARKERS[code].test(text || '');
}
/** Script check only — a reply already WRITTEN in the market language (Bengali / Urdu script, or Spanish accents / words). */
export function writtenInLocal(text: string, code: LocalCode): boolean {
  if (code === 'bn') return /[ঀ-৿]/.test(text);
  if (code === 'ur') return /[؀-ۿ]/.test(text) || MARKERS.ur.test(text);
  if (code === 'es') return MARKERS.es.test(text) && !/\b(po|opo|ang|ng|mga|kayo|ninyo|lang|sa)\b/i.test(text);
  if (code === 'th') return /[\u0E00-\u0E7F]/.test(text);
  if (code === 'ms') return MARKERS.ms.test(text) && !/\b(po|opo|ang|ng|mga|kayo|ninyo|sa)\b/i.test(text);
  if (code === 'id') return MARKERS.id.test(text) && !/\b(po|opo|ang|ng|mga|kayo|ninyo|sa)\b/i.test(text);
  if (code === 'en') return !/\b(po|opo|ang|ng|mga|kayo|ninyo|naman|lang|ako|nyo|ko)\b/i.test(text);
  return false;
}

/** How a reply in this language is written (prompt text for the translator). */
export const REPLY_STYLE: Record<Exclude<LocalCode, 'tl'>, string> = {
  bn: 'natural, polite Bangla in Bengali script — always the respectful "apni" form, never "tumi" / "tui"',
  // Roman Urdu by default — how Pakistani members type and how Codary's PK
  // scripts are written ("Aap neechay diye gaye steps…"); urduStyle() switches
  // to Urdu script when the customer writes in it.
  ur: 'natural, polite Roman Urdu (Urdu written in English letters, as Pakistani members type it) — always the respectful "aap" form, never "tum" / "tu"',
  es: 'natural, polite Mexican Spanish — always the respectful "usted" form, never "tú"',
  th: 'natural, polite Thai in Thai script, as a female customer-service agent — end sentences with the polite particle "ค่ะ" / "คะ" and address the customer as "คุณ"',
  ms: 'natural, polite Malaysian Malay (Bahasa Melayu) as a customer-service agent writes it — address the customer as "tuan/puan" or "anda", never "kau" / "engkau"',
  en: 'natural, polite English as a professional customer-service agent writes it',
  id: 'natural, polite Indonesian (Bahasa Indonesia baku yang ramah) as a professional customer-service agent writes it — address the customer as "Bapak/Ibu" or "Anda", never "kamu" / "lo" / "gue"; Indonesian spelling and words, never Malaysian Malay',
};

/**
 * The built-in language style plus the operator's house rules (Settings → AI
 * Memory). QA 2026-12-08: with house rules "pakai aku/kamu, jangan Anda" the
 * replies still said "Bapak/Ibu … Anda" — every translate / clarify / template
 * step was told REPLY_STYLE's "never kamu", which beat the rules. The rules now
 * win wherever they conflict on address, formality or wording; facts and
 * safety still come from the pipeline. Empty memory (or the toggle off) = the
 * style exactly as before.
 */
export function withHouseRules(style: string, memory?: string | null): string {
  const m = (memory ?? '').trim();
  if (!m) return style;
  return `${style} (BUT the OPERATOR HOUSE RULES below OVERRIDE this default form of address, formality and wording wherever they conflict — follow them exactly, and never add facts from them that the message does not contain:\n${m}\n)`;
}

const URDU_SCRIPT_STYLE = 'natural, polite Urdu in Urdu script — always the respectful "aap" form, never "tum" / "tu"';
/** Urdu style that mirrors the customer: Urdu script when their latest messages use it, else Roman Urdu. */
export function urduStyle(recentCustomerText: string): string {
  return /[؀-ۿ]/.test(recentCustomerText) ? URDU_SCRIPT_STYLE : REPLY_STYLE.ur;
}

/**
 * Thai is written without spaces, so a whole Thai sentence passes the
 * "one word, keeps the running language" rules. A turn in Thai script is
 * Thai, whatever ran before. Only Thai — other scripts keep their old rules.
 */
export function unspacedLocalScript(text: string, code: LocalCode): boolean {
  return code === 'th' && /[\u0E00-\u0E7F]/.test(text || '');
}


/**
 * Reply language on a NON-Philippine market (resolveReplyLang's non-'tl' path).
 * Owner 2026-12-04: the reply follows the language the customer is typing in —
 * Indonesian in → Indonesian out, English in → English out.
 *   neutral = a turn with no language of its own (ok / username / amount / one
 *   word mid-chat) → keeps the running language.
 * English needs readsAsEnglish() (mostly real English words); before 2026-12-04
 * any Latin text without a Tagalog word counted as English.
 */
export function localMarketReplyLang(o: { text: string; local: LocalCode; cur: string | null; req: 'en' | 'tl' | null; neutral: boolean; detected: string; readsAsEnglish: (t: string) => boolean }): string {
  const { text, local, cur } = o;
  // English market (owner 2026-12-05: "jika pilihan bahasa market adalah
  // english maka greeting / balasan harus dalam bahasa inggris"): always
  // English, whatever the customer types. Replaces the 2026-11-23 rule that
  // answered an Indonesian customer in Indonesian there.
  if (local === 'en') return 'en';
  const running = cur === 'en' || cur === local ? cur! : local;
  if (o.req === 'en') return 'en';
  if (unspacedLocalScript(text, local)) return local;
  if (o.neutral) return running;
  if (readsAsLocal(text, local)) return local;
  if (o.readsAsEnglish(text)) return 'en';
  // Non-Latin script the detector read (Bengali / Urdu / Thai): trust it.
  if (o.detected === local) return local;
  if (o.detected === 'en' && !/[A-Za-z]/.test(text)) return 'en';
  // Latin text that is neither clearly local nor clearly English → the market's own language.
  return local;
}
