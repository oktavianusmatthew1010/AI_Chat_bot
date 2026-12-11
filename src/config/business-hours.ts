// Business hours (owner 2026-12-07). A schedule per market (config_overrides
// key `business_hours`) and, optionally, per company (companies.business_hours;
// NULL = follow the market's). The AI keeps answering 24/7 — the schedule only
// changes what a customer is told when a chat is handed to a human and nobody
// picks it up: outside hours they hear when the team is back, instead of a
// queue position.
//
// GUARD (rule 4c) — `isOpenAt` decides "closed":
//   Protects: customers waiting all night on "you're #1 in line" with no one
//   on shift.
//   False trigger: a wrong timezone or a missing day in the schedule makes the
//   team look closed while agents are working — the chat still queues and an
//   agent can still take it; only the message differs. Agents who are online
//   and accepting are assigned as usual, whatever the schedule says.
//   Bypass: turn the schedule off (enabled=false) — then every handoff gets the
//   normal queue message, exactly as before this feature.
// Risk escalations are untouched: they never get a queue or closed message.
import { db } from '../db/pool.js';
import { getConfig } from './store.js';

export const DAYS = ['mon', 'tue', 'wed', 'thu', 'fri', 'sat', 'sun'] as const;
export type Day = (typeof DAYS)[number];
export interface DayHours { open: string; close: string }
export interface BusinessHours {
  enabled: boolean;
  timezone: string;
  /** null / missing day = closed all day. */
  days: Partial<Record<Day, DayHours | null>>;
  /** Optional custom text sent instead of the built-in message. */
  message?: string | null;
  holidays?: string[];
  aiOutsideHours?: boolean;
}
export const CONFIG_KEY = 'business_hours';
export const DEFAULT_TIMEZONE = 'Asia/Jakarta';

const HHMM = /^([01]\d|2[0-3]):[0-5]\d$/;
const toMin = (t: string) => Number(t.slice(0, 2)) * 60 + Number(t.slice(3, 5));

export function validTimezone(tz: string): boolean {
  try { new Intl.DateTimeFormat('en-US', { timeZone: tz }); return true; } catch { return false; }
}

/** A posted schedule, cleaned, or an error message. */
export function sanitizeBusinessHours(v: unknown): BusinessHours | string {
  if (!v || typeof v !== 'object') return 'Jadwal tidak valid.';
  const o = v as Record<string, unknown>;
  const tz = String(o.timezone ?? DEFAULT_TIMEZONE);
  if (!validTimezone(tz)) return `Zona waktu "${tz}" tidak dikenal.`;
  const daysIn = (o.days && typeof o.days === 'object' ? o.days : {}) as Record<string, unknown>;
  const days: BusinessHours['days'] = {};
  for (const d of DAYS) {
    const x = daysIn[d] as { open?: unknown; close?: unknown } | null | undefined;
    if (!x) { days[d] = null; continue; }
    const open = String(x.open ?? ''), close = String(x.close ?? '');
    if (!HHMM.test(open) || !HHMM.test(close)) return `Jam untuk hari ${DAY_NAME.id[d]} harus format HH:MM (contoh 09:00).`;
    // close < open = an overnight shift (QA 2026-12-08: 18:00–09:00 must be accepted):
    // open from `open` on this day until `close` the next morning.
    if (close === open) return `Jam buka dan jam tutup hari ${DAY_NAME.id[d]} tidak boleh sama (${open}). Untuk shift malam isi misalnya 18:00 – 09:00.`;
    days[d] = { open, close };
  }
  const message = o.message == null ? null : String(o.message).trim().slice(0, 500) || null;
  const enabled = o.enabled === true;
  if (enabled && !DAYS.some((d) => days[d])) return 'Isi minimal satu hari buka.';
  const holidays = o.holidays ?? [];
  if (!Array.isArray(holidays) || holidays.length > 366 || holidays.some((day) => {
    if (typeof day !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(day)) return true;
    const date = new Date(day);
    return !Number.isFinite(date.getTime()) || date.toISOString().slice(0, 10) !== day;
  })) return 'Tanggal libur tidak valid.';
  return { enabled, timezone: tz, days, message, ...(holidays.length ? { holidays: [...new Set(holidays)].sort() } : {}), ...(o.aiOutsideHours === true ? { aiOutsideHours: true } : {}) };
}

/** Weekday + minutes-of-day of `at` in the schedule's timezone. */
function localParts(at: Date, tz: string): { day: Day; minutes: number } {
  const f = new Intl.DateTimeFormat('en-US', { timeZone: tz, weekday: 'short', hour: '2-digit', minute: '2-digit', hourCycle: 'h23' });
  const parts = Object.fromEntries(f.formatToParts(at).map((p) => [p.type, p.value]));
  const day = String(parts.weekday).slice(0, 3).toLowerCase() as Day;
  return { day, minutes: Number(parts.hour) * 60 + Number(parts.minute) };
}

/** Open at `at`? A disabled (or missing) schedule is always open. */
export function isOpenAt(h: BusinessHours | null | undefined, at: Date = new Date()): boolean {
  if (!h || !h.enabled) return true;
  const timezone = h.timezone || DEFAULT_TIMEZONE;
  if (h.holidays?.length) {
    const parts = new Intl.DateTimeFormat('en-CA', { timeZone: timezone, year: 'numeric', month: '2-digit', day: '2-digit' }).formatToParts(at);
    const date = Object.fromEntries(parts.map(({ type, value }) => [type, value]));
    if (h.holidays.includes(`${date.year}-${date.month}-${date.day}`)) return false;
  }
  const { day, minutes } = localParts(at, timezone);
  const d = h.days[day];
  if (d) {
    const o = toMin(d.open), c = toMin(d.close);
    if (c > o ? minutes >= o && minutes < c : minutes >= o) return true; // overnight: until midnight today
  }
  // Yesterday's overnight shift (e.g. Mon 18:00–09:00) still running this morning.
  const prev = h.days[DAYS[(DAYS.indexOf(day) + 6) % 7]!];
  return !!prev && toMin(prev.close) < toMin(prev.open) && minutes < toMin(prev.close);
}

const DAY_NAME: Record<'id' | 'en', Record<Day, string>> = {
  id: { mon: 'Senin', tue: 'Selasa', wed: 'Rabu', thu: 'Kamis', fri: 'Jumat', sat: 'Sabtu', sun: 'Minggu' },
  en: { mon: 'Monday', tue: 'Tuesday', wed: 'Wednesday', thu: 'Thursday', fri: 'Friday', sat: 'Saturday', sun: 'Sunday' },
};
const TZ_LABEL: Record<string, string> = { 'Asia/Jakarta': 'WIB', 'Asia/Makassar': 'WITA', 'Asia/Jayapura': 'WIT', 'Asia/Manila': 'PHT', 'Asia/Bangkok': 'ICT', 'Asia/Kuala_Lumpur': 'MYT', 'Asia/Singapore': 'SGT' };

/** "Senin–Jumat 09:00–18:00, Sabtu 09:00–13:00 (WIB)" — consecutive days with the same hours are joined. */
export function scheduleSummary(h: BusinessHours, lang: 'id' | 'en' = 'id'): string {
  const names = DAY_NAME[lang];
  const runs: Array<{ from: Day; to: Day; hours: string }> = [];
  for (const d of DAYS) {
    const x = h.days[d];
    if (!x) continue;
    const hours = `${x.open}–${x.close}${toMin(x.close) < toMin(x.open) ? (lang === 'id' ? ' (hari berikutnya)' : ' (next day)') : ''}`;
    const last = runs[runs.length - 1];
    if (last && last.hours === hours && DAYS.indexOf(last.to) === DAYS.indexOf(d) - 1) last.to = d;
    else runs.push({ from: d, to: d, hours });
  }
  const body = runs.map((r) => `${names[r.from]}${r.to !== r.from ? `–${names[r.to]}` : ''} ${r.hours}`).join(', ');
  const tz = TZ_LABEL[h.timezone] ?? h.timezone;
  return `${body} (${tz})`;
}

/** The built-in "we're closed" text; any other language is translated by the caller. */
export function closedMessage(h: BusinessHours, lang: string): string {
  if (h.message) return h.message;
  if (lang === 'id') return `Terima kasih sudah menghubungi kami. Saat ini tim kami sedang di luar jam operasional (${scheduleSummary(h, 'id')}). Chat Anda sudah kami catat dan akan dibalas segera setelah tim kami online. 🙏`;
  return `Thanks for reaching out! Our team is currently outside working hours (${scheduleSummary(h, 'en')}). We've noted your chat and a teammate will reply as soon as we're back online. 🙏`;
}

/** The schedule that applies to a conversation: its company's own, else the market's. */
export async function businessHoursForConversation(convId: number): Promise<BusinessHours | null> {
  const conn = await db();
  const c = (await conn.query<{ market: string; company: string | null }>(
    `SELECT m.code market, conv_brand(c.brand_id, c.livechat_chat_id) company FROM conversations c JOIN markets m ON m.id = c.market_id WHERE c.id = $1`, [convId],
  )).rows[0];
  return c ? businessHoursForMarket(c.market, c.company) : null;
}

export async function businessHoursForMarket(market: string, company?: string | null): Promise<BusinessHours | null> {
  if (company) {
    const conn = await db();
    const own = (await conn.query<{ h: unknown }>(
      `SELECT business_hours h FROM companies WHERE market_id IN (SELECT id FROM markets WHERE code = $1 OR ai_market = $1) AND lower(name) = lower($2) AND business_hours IS NOT NULL LIMIT 1`,
      [market, company],
    )).rows[0]?.h;
    if (own) { const s = sanitizeBusinessHours(own); if (typeof s !== 'string') return s; }
  }
  const m = await getConfig<unknown>(market, CONFIG_KEY);
  if (!m) return null;
  const s = sanitizeBusinessHours(m);
  return typeof s === 'string' ? null : s;
}
