// "Jam operasional CS?" answered from the Business hours schedule in Settings
// (owner 2026-12-13: the schedule lived only in the handoff path, so the bot
// could not tell a customer when the team is on duty — it searched the KB and
// escalated). Generic: any market / brand with an enabled schedule; a market
// without one falls through to the normal pipeline.
//
// GUARD (rule 4c) — `asksCsHours` decides the question is about the SUPPORT
// TEAM's hours:
//   Protects: trading / market / bank schedule questions ("jam buka market",
//   "jam operasional bank") reaching this canned answer instead of the KB.
//   It needs a support-team word (CS, customer service, admin, agent, tim, live
//   chat, layanan pelanggan, support) next to an hours word, or a bare
//   "jam operasional?" message.
//   False trigger: "admin fee jam berapa dipotong?"-style mixes are possible
//   but rare; the answer is still factual (the team's hours), never invented.
//   Bypass: turn the schedule off in Settings → this stage never answers.
import { isOpenAt, scheduleSummary, type BusinessHours } from '../../config/business-hours.js';

const TEAM = String.raw`(?:\bcs\b|customer\s*service|customer\s*support|layanan\s+pelanggan|\badmin\b|\bagen\b|\bagent\b|\boperator\b|live\s*chat|\bsupport\b|\btim\b|\bteam\b)`;
const HOURS = String.raw`(?:jam\s+(?:operasional|kerja|layanan|buka|aktif|online|tutup)|jadwal|operasional|buka\s+jam|online\s+jam|jam\s+berapa|\bkapan\b[^?.!\n]{0,25}\b(?:online|aktif|buka|standby|ada|bisa\s+dihubungi)\b|(?:online|aktif|buka)\s+(?:jam|kapan|sampai)|(?:opening|working|office|business|operating|support)\s+hours|\bhours\b|what\s+time|when\s+(?:is|are|do|does))`;
const NOT_TEAM = /\b(?:market|pasar|trading|forex|gold|emas|silver|oil|indeks|index|saham|bank|deposit|withdraw(?:al)?|penarikan|setor)\b/i;
const TEAM_RE = new RegExp(TEAM, 'i');
const HOURS_RE = new RegExp(HOURS, 'i');
const BARE = /^(?:(?:halo|hai|hi|hello|permisi|kak|min|gan)[\s,!.]*)*(?:mau\s+tanya\s+|tanya\s+|info\s+)?jam\s+(?:operasional|kerja|layanan)(?:nya)?(?:\s+(?:berapa|kapan|apa\s+saja))?\s*[?.!]*$/i;

export function asksCsHours(text: string): boolean {
  const t = text.trim().replace(/\s+/g, ' ');
  if (!t || t.length > 200) return false;
  if (BARE.test(t)) return true;
  if (!TEAM_RE.test(t) || !HOURS_RE.test(t)) return false;
  // "jam buka market / jam operasional bank" — a schedule of something else.
  return !NOT_TEAM.test(t);
}

const DAY_ID = ['Minggu', 'Senin', 'Selasa', 'Rabu', 'Kamis', 'Jumat', 'Sabtu'];
const DAY_EN = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'];
const TZ: Record<string, string> = { 'Asia/Jakarta': 'WIB', 'Asia/Makassar': 'WITA', 'Asia/Jayapura': 'WIT', 'Asia/Manila': 'PHT' };

/** The next minute the schedule is open, within 8 days (null when it never opens). */
export function nextOpening(h: BusinessHours, now: Date = new Date()): Date | null {
  const step = 60_000;
  let t = Math.ceil(now.getTime() / step) * step;
  for (let i = 0; i < 8 * 24 * 60; i++, t += step) if (isOpenAt(h, new Date(t))) return new Date(t);
  return null;
}

function whenText(d: Date, h: BusinessHours, lang: 'id' | 'en'): string {
  const tz = h.timezone || 'Asia/Jakarta';
  const f = new Intl.DateTimeFormat('en-US', { timeZone: tz, weekday: 'short', hour: '2-digit', minute: '2-digit', hourCycle: 'h23' });
  const p = Object.fromEntries(f.formatToParts(d).map((x) => [x.type, x.value]));
  const wd = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'].indexOf(String(p.weekday));
  return `${(lang === 'id' ? DAY_ID : DAY_EN)[wd]} ${p.hour}:${p.minute} ${TZ[tz] ?? tz}`;
}

/** The customer-facing answer, or null when there is no enabled schedule. */
export function csHoursReply(h: BusinessHours | null, lang: 'id' | 'en', now: Date = new Date()): string | null {
  if (!h || !h.enabled) return null;
  const summary = scheduleSummary(h, lang);
  if (isOpenAt(h, now)) {
    return lang === 'id'
      ? `Jam operasional tim CS kami: ${summary}. Saat ini tim CS sedang dalam jam operasional. Saya juga siap membantu Anda kapan saja. 😊`
      : `Our support team's hours: ${summary}. The team is on duty right now, and I'm here to help any time. 😊`;
  }
  const next = nextOpening(h, now);
  const back = next ? (lang === 'id' ? ` Tim CS akan kembali online ${whenText(next, h, 'id')}.` : ` The team is back online ${whenText(next, h, 'en')}.`) : '';
  return lang === 'id'
    ? `Jam operasional tim CS kami: ${summary}. Saat ini sedang di luar jam operasional.${back} Sementara itu, saya tetap siap membantu Anda 24 jam. 😊`
    : `Our support team's hours: ${summary}. We're outside those hours right now.${back} Meanwhile, I'm here to help 24/7. 😊`;
}
