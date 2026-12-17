// WhatsApp contact details (JavaFX QA ADMWA-011, 2026-12-08). A web chat
// collects Name / Email / Account no. in the pre-chat form; a WhatsApp chat
// had no such step, so agents and Leads saw only a number. On a new WhatsApp
// chat the AI asks once for the three details, after its first answer, and
// every later customer message is read for them into conversations.visitor_info
// (the same field the pre-chat form fills — Details panel, Lead button).
//
// GUARD (rule 4c) — config `wa_ask_contact` (per market, default OFF):
//   Protects: customers of markets that never asked for it getting an extra
//   question; a chat that went to a human / risk escalation being interrupted
//   (the ask is skipped when the AI is paused for the chat).
//   False trigger: a customer who already gave the details in the first
//   message still gets the ask when a field is missing — it names only the
//   missing ones. Bypass: wa_ask_contact=false.
import { suggestFromTexts } from '../../admin/leads.js';

export interface WaVisitor { name?: string; email?: string; accountNo?: string | null; contactAsked?: boolean; phone?: string;
  /** Filled once from the customer's previous chat, so a detail CS cleared here does not come back. */
  carried?: boolean }

const ACCOUNT_LABELED = /\b(?:no\.?\s*(?:akun|account|acc|rekening\s+trading)|nomor\s+akun|akun(?:\s+(?:mt5|mt4|trading|real|demo))?|account(?:\s+(?:no|number))?|login(?:\s+mt[45])?|id\s+akun)(?:\s+(?:saya|aku|ku|my))?\s*[:#.-]?\s*(\d{5,12})\b/i;
const PHONE = /\b(?:no\.?\s*(?:hp|telepon|whatsapp|wa)|nomor\s+(?:hp|telepon|whatsapp|wa)|phone(?: number)?|mobile(?: number)?)\s*[:=]?\s*(\+?\d[\d ()-]{6,20}\d)/i;
const EMAIL = /[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}/;
const NAME_PART = /^[A-Za-z][A-Za-z'. ]{1,58}[A-Za-z.]$/;
const NOT_A_NAME = /\b(nama|email|akun|account|login|no|nomor|saya|halo|hai|selamat|terima\s*kasih|makasih|ok|oke|ya|tidak|belum|punya)\b/i;

/**
 * Details in customer messages. `afterAsk` = the AI already asked, so a bare
 * reply like "Budi Santoso, budi@mail.com, 81234567" is read by position.
 */
export function extractWaContact(texts: string[], afterAsk: boolean): { name: string | null; email: string | null; accountNo: string | null; phone?: string | null } {
  const s = suggestFromTexts(texts);
  let name = s.name, email = s.email, accountNo: string | null = null, phone: string | null = null;
  for (const t of [...texts].reverse()) {
    if (!phone) {
      const digits = PHONE.exec(t)?.[1]?.replace(/\D/g, '');
      if (digits && digits.length >= 8 && digits.length <= 15) phone = digits.startsWith('0') ? digits : `+${digits}`;
    }
    if (!accountNo) accountNo = ACCOUNT_LABELED.exec(t)?.[1] ?? null;
    if (!afterAsk) continue;
    // "Budi, budi@x.com, 123456" / one per line: bare parts after the ask.
    const parts = t.split(/[,;\n|/]+/).map((p) => p.trim()).filter(Boolean);
    if (parts.length < 2 && !EMAIL.test(t)) continue;
    for (const p of parts) {
      if (!email && EMAIL.test(p)) email = EMAIL.exec(p)![0];
      else if (!accountNo && /^\d{5,12}$/.test(p.replace(/\s/g, ''))) accountNo = p.replace(/\s/g, '');
      else if (!name && NAME_PART.test(p) && !EMAIL.test(p) && !NOT_A_NAME.test(p) && p.split(/\s+/).length <= 5) name = p;
    }
  }
  return { name, email, accountNo, ...(phone ? { phone } : {}) };
}

/** Merge: what the visitor record already has wins (the customer's own form or an earlier answer). */
export function mergeVisitor(v: WaVisitor | null, found: { name: string | null; email: string | null; accountNo: string | null; phone?: string | null }): { next: WaVisitor; changed: boolean } {
  const cur: WaVisitor = { ...(v ?? {}) };
  let changed = false;
  if (!cur.name && found.name) { cur.name = found.name; changed = true; }
  if (!cur.email && found.email) { cur.email = found.email; changed = true; }
  if (!cur.phone && found.phone) { cur.phone = found.phone; changed = true; }
  if (!cur.accountNo && found.accountNo) { cur.accountNo = found.accountNo; changed = true; }
  return { next: cur, changed };
}

const LABELS: Record<'id' | 'en' | 'tl', { name: string; email: string; acc: string; ask: (f: string) => string }> = {
  id: { name: 'Nama', email: 'Email', acc: 'No. akun', ask: (f) => `Agar kami bisa membantu lebih cepat, boleh kirimkan ${f} Anda? (Jika belum punya akun, cukup Nama dan Email.) 🙏` },
  en: { name: 'Name', email: 'Email', acc: 'Account no.', ask: (f) => `To help you faster, could you send your ${f}? (No account yet? Just your name and email.) 🙏` },
  tl: { name: 'Pangalan', email: 'Email', acc: 'Account no.', ask: (f) => `Para mas mabilis po namin kayong matulungan, maaari po bang ipadala ang inyong ${f}? (Wala pang account? Pangalan at email lang po.) 🙏` },
};

/** The ask, naming only the missing details; null when nothing is missing. */
export function contactAskText(v: WaVisitor | null, lang: string, missingPhone = false): string | null {
  const L = LABELS[(lang === 'id' || lang === 'tl' ? lang : 'en') as 'id' | 'en' | 'tl'];
  const missing = [!v?.name && L.name, !v?.email && L.email, !v?.accountNo && L.acc, missingPhone && !v?.phone && (lang === 'id' ? 'Nomor WhatsApp' : 'WhatsApp number')].filter(Boolean) as string[];
  if (!missing.length) return null;
  const and = lang === 'id' ? 'dan' : lang === 'tl' ? 'at' : 'and';
  const list = missing.length === 1 ? missing[0]! : `${missing.slice(0, -1).join(', ')} ${and} ${missing[missing.length - 1]}`;
  return L.ask(list);
}

export function isWaContactReply(text: string): boolean {
  const parts = text.split(/[,;\n|]+/).map((part) => part.trim()).filter(Boolean);
  const email = parts.some((part) => /^(?:e-?mail\s*:\s*)?[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}$/i.test(part));
  const labels = /^(?:nama|name|e-?mail|no\.?\s*(?:akun|whatsapp|hp)|nomor (?:akun|whatsapp|hp)|account(?: number)?|phone(?: number)?)\s*:/i;
  return parts.length > 0 && (parts.every((part) => labels.test(part)) ||
    (email && parts.every((part) => labels.test(part) || EMAIL.test(part) || /^\d{5,12}$/.test(part) || (NAME_PART.test(part) && !NOT_A_NAME.test(part) && part.split(/\s+/).length <= 4))));
}
