// JAVA (JavaFX) chat intents in Indonesian, matched without an LLM
// (QA sheet "JAVA V.2", 2026-12-17). WANTS_HUMAN_RE only knows English and
// Tagalog, so "hubungi cs" got an invented AI answer, and "oke tutup chat" was
// answered instead of closing the chat.
//
// GUARD (rule 4c): all three only run for JAVA / JAVAFX (isJavaMarket).
//   asksToEndChat — protects: closing a chat the customer still needs. The
//     WHOLE message must be a close request, so "cara tutup chat?", "jangan
//     tutup chat" and "tutup chat, tapi deposit saya belum masuk" never match.
//     False trigger: none known. Bypass: the customer just writes again.
//   asksForCs — protects: handing an informational question to a human.
//     Negations ("tidak mau CS"), opening-hours / number / how-to questions and
//     reports about an earlier contact ("kemarin sudah hubungi CS") are excluded.
//     False trigger: "mau chat admin soal biaya" hands off — harmless.
//   isAllGood — "oke aman": needs a word that says the matter is settled, so a
//     bare "oke" that answers our question is never taken for it.
const norm = (s: string): string => s.toLowerCase().normalize('NFKC').replace(/[^\p{L}\p{N}]+/gu, ' ').trim();

export const isJavaMarket = (code: string | null | undefined): boolean => /^JAVA(?:FX)?$/i.test(code ?? '');

const POLITE = String.raw`(?:o[ck]e?|okey|okay|ok|baik|baiklah|sip|siap|sudah|udah|dah|cukup|tidak|nggak|gak|no|ya|yes|terima kasih|terimakasih|makasih|thanks|thank you|(?:i am|i m|im|we are|we re|all) done|that s all|that is all|kak|min|halo)`;
const WISH = String.raw`(?:(?:saya|aku|i)\s+)?(?:(?:mau|ingin|minta|tolong|mohon|boleh|silakan|bisa|please|want to|would like to)\s+)*(?:di\s*)?`;
const CHAT = String.raw`(?:live\s*)?(?:chat|chatnya|obrolan|obrolannya|percakapan|percakapannya|sesi|sesi chat)(?:\s+ini)?`;
const TAIL = String.raw`(?:\s+(?:ya|dong|deh|aja|saja|sekarang|kak|min|please|now|terima kasih|terimakasih|makasih|thanks))*`;
const CLOSE_RE = new RegExp(
  String.raw`^(?:${POLITE}\s+)*${WISH}(?:(?:tutup|tutupkan|akhiri|akhirkan|sudahi|selesaikan|selesaiin|selesai|end|close)\s+(?:the\s+|this\s+)?${CHAT}|${CHAT}\s+(?:sudah\s+|udah\s+)?(?:selesai|ditutup aja|ditutup saja))${TAIL}$`, 'i');
export function asksToEndChat(text: string | null | undefined): boolean {
  if ((text ?? '').trim().endsWith('?')) return false;
  const t = norm(text ?? '');
  return !!t && t.length <= 90 && CLOSE_RE.test(t);
}

// JAVA: readsAsEnglish() needs more than half of the words in its everyday word
// list, so "Is KYC mandatory at registration?" was answered in Indonesian and
// never matched the FAQ (live check after v1.46.8).
// GUARD — fires on an English question / auxiliary opener with 3+ words.
// Protects: an English question answered in Indonesian. The caller checks
// Indonesian words FIRST, so "how to daftar akun" stays Indonesian.
// False trigger: none known (no Indonesian sentence opens with these words).
// Bypass: the customer writes one Indonesian sentence.
const EN_QUESTION_RE = /^\s*(?:(?:hi|hello|hey|ok|okay|so|and|but|please)[\s,!.]+)*(?:is|are|was|were|do|does|did|can|could|may|should|would|will|has|have|what|whats|what's|when|where|which|who|why|how)\s+\S+\s+\S+/i;
export const asksInEnglish = (text: string | null | undefined): boolean => EN_QUESTION_RE.test(text ?? '');

const STAFF = String.raw`(?:cs|csnya|customer\s*(?:service|care|support)|live\s*(?:agent|chat|support)|agent|agen|operator|admin|adminnya|manusia|petugas|staff?|orang\s+(?:asli|beneran|langsung))`;
const REACH = String.raw`(?:hubungi|hubungin|menghubungi|hubungkan|hubungin|dihubungkan|dihubungi|terhubung|sambungkan|sambungin|disambungkan|tersambung|alihkan|dialihkan|bicara|berbicara|ngomong|ngobrol|chat|chatting|minta|panggil|panggilkan|butuh|perlu|mau|ingin|pengen)`;
const LINK = String.raw`(?:dengan|sama|ama|ke|kepada|pada|saya|aku|tolong|langsung|aja|saja|segera|seorang|bantuan|tim|team|kak|min|bicara|berbicara|chat|ngobrol|terhubung|dihubungkan|hubungi|java|javafx)`;
const ASK_CS_RE = new RegExp(String.raw`\b${REACH}(?:\s+${LINK}){0,5}\s+${STAFF}\b`, 'i');
const BARE_CS_RE = new RegExp(String.raw`^(?:(?:halo|kak|min|tolong|mau|minta)\s+)*${STAFF}(?:\s+(?:dong|please|ya|kak|min|aja|saja))*$`, 'i');
const NOT_A_REQUEST = /\b(?:tidak|gak|ga|nggak|enggak|ngga|jangan|bukan|belum|tanpa|jam|kapan|nomor|nomer|no|email|alamat|cara|bagaimana|gimana|kenapa|mengapa|sudah|udah|tadi|kemarin|biaya)\b/i;
export function asksForCs(text: string | null | undefined): boolean {
  const t = norm(text ?? '');
  if (!t || t.length > 160 || NOT_A_REQUEST.test(t)) return false;
  return ASK_CS_RE.test(t) || BARE_CS_RE.test(t);
}

const ALL_GOOD_RE = /^(?:(?:o[ck]e|okey|okay|ok|baik|baiklah|sip|siap|ya|iya|terima kasih|makasih|kak|min|sudah|udah|dah|semua|semuanya|saya) )*(?:aman|jelas|paham|mengerti|beres|clear)(?: (?:kak|min|ya|sekarang|semua|terima kasih|makasih))*$/i;
export function isAllGood(text: string | null | undefined): boolean {
  if ((text ?? '').trim().endsWith('?')) return false;
  const t = norm(text ?? '');
  return !!t && t.length <= 60 && ALL_GOOD_RE.test(t);
}

/** Once per wait: a customer who writes while queued for CS is told the message arrived. */
export const CS_WAITING_TEXT: Record<'id' | 'en', string> = {
  id: 'Pesan Anda sudah kami terima. Chat ini sedang menunggu tim CS kami, mohon ditunggu. Jika sudah selesai, ketik "tutup chat". 🙏',
  en: 'We have received your message. This chat is waiting for our support team, please hold on. If you are done, type "close chat". 🙏',
};
/** A risk-escalated chat no human has answered yet is never closed by a typed request. */
export const CLOSE_HELD_TEXT: Record<'id' | 'en', string> = {
  id: 'Baik. Laporan Anda sudah kami teruskan ke tim CS, jadi chat ini tetap terbuka sampai tim kami menindaklanjutinya. 🙏',
  en: 'Understood. Your report has been passed to our support team, so this chat stays open until they follow it up. 🙏',
};
