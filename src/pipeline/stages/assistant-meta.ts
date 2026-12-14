// Messages ABOUT the assistant itself (owner 2026-12-13, RRFX chat 4244):
//   "saya tidak mau team cs, saya mau sama AI" / "tidak mau" (after a CS offer)
//   "gimana cara kamu bantu" / "kamu bisa apa"
// went through retrieval, found nothing, and were "handed off" to an offline
// CS team — the opposite of what the customer asked. They get a direct answer.
//
// GUARD (rule 4c) — `assistantMetaRoute`:
//   Protects: ordinary questions from being swallowed by a canned line. It
//   matches only short messages (≤ 120 chars) that are about the assistant /
//   the CS team, never about a product topic.
//   False trigger: "tidak mau" answering some other yes/no question — only
//   matched when the bot's previous message offered or mentioned the CS team.
//   Bypass: none needed; the risk gate runs before the reply is sent and a
//   customer who DOES want a human is matched by WANTS_HUMAN_RE elsewhere.

const NEG = String.raw`(?:tidak|tak|gak|ga|nggak|ngga|enggak|engga|ndak)`;
const TEAM = String.raw`(?:tim|team|cs|admin|agen|agent|manusia|operator|orang|customer\s*service)`;
const WANTS_AI = new RegExp([
  String.raw`\b${NEG}\s+(?:mau|perlu|usah)\s+(?:di\s*sambungkan\s+|dihubungkan\s+|disambungkan\s+)?(?:sama\s+|dengan\s+|ke\s+|ama\s+)?${TEAM}\b`,
  String.raw`\b(?:mau|ingin|pengen|pingin)\s+(?:sama|dengan|ama|chat\s+(?:sama|dengan))\s+(?:ai|bot|kamu)\b`,
  String.raw`\b(?:pakai|pake)\s+(?:ai|bot)\s+(?:saja|aja)\b`,
  String.raw`\b(?:don'?t|do\s+not)\s+(?:want|need)\s+(?:a\s+|the\s+)?(?:human|agent|cs|support\s+team|person)\b`,
  String.raw`\b(?:want|prefer)\s+(?:to\s+)?(?:talk|chat|stay)\s+(?:to|with)\s+(?:the\s+|an?\s+)?(?:ai|bot|you)\b`,
].join('|'), 'i');
const BARE_REFUSAL = new RegExp(String.raw`^(?:${NEG}\s+(?:mau|usah|perlu)|no|nope|no thanks|ga usah|gak usah)\s*(?:kak|min|ya|deh|dong)?[.!?]*$`, 'i');
const OFFERED_TEAM = /\b(?:tim\s+cs|rekan\s+tim|tim\s+kami|team|teammate|live\s+agent|agen|customer\s+service|layanan\s+chat)\b/i;
const CAPABILITY = /\b(?:(?:gimana|bagaimana|gmn)\s+(?:cara\s+)?(?:kamu|anda|bot|ai|kau)\s+(?:bisa\s+)?(?:bantu|membantu)|(?:kamu|anda|bot|ai)\s+bisa\s+(?:bantu\s+)?apa(?:\s+saja|\s+aja)?|bisa\s+bantu\s+apa(?:\s+saja|\s+aja)?|what\s+can\s+you\s+(?:do|help(?:\s+with)?)|how\s+(?:can|do)\s+you\s+help)\b/i;

export type MetaRoute = 'wants_ai' | 'capability';

export function assistantMetaRoute(text: string, lastBotText?: string | null): MetaRoute | null {
  const t = text.trim().replace(/\s+/g, ' ');
  if (!t || t.length > 120) return null;
  if (WANTS_AI.test(t)) return 'wants_ai';
  if (BARE_REFUSAL.test(t) && lastBotText && OFFERED_TEAM.test(lastBotText)) return 'wants_ai';
  if (CAPABILITY.test(t)) return 'capability';
  return null;
}

const REPLY: Record<MetaRoute, { id: string; en: string }> = {
  wants_ai: {
    id: 'Baik, saya tetap di sini membantu Anda. 😊 Silakan sampaikan pertanyaan Anda, saya bantu jawab.',
    en: "Sure — I'll keep helping you right here. 😊 Go ahead and ask your question.",
  },
  capability: {
    id: 'Saya asisten AI yang siap membantu 24 jam untuk menjawab pertanyaan seputar layanan dan produk kami — misalnya cara mendaftar, cara menggunakan layanan, atau informasi lain yang Anda butuhkan. Silakan ketik pertanyaan Anda, saya bantu jawab. 😊',
    en: "I'm an AI assistant here 24/7 to answer questions about our services and products — for example how to sign up, how to use our services, or any other information you need. Just type your question. 😊",
  },
};

export function assistantMetaReply(route: MetaRoute, lang: 'id' | 'en'): string {
  return REPLY[route][lang];
}
