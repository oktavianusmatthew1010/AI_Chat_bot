import { validatePassportConfig } from './passport-rules.js';
// Campaign rules — pure, deterministic, unit-tested (tests/unit/campaigns.test.ts).
// No LLM ever decides who may claim, what is won or how many points are given
// (CLAUDE.md: deterministic code for anything that decides a reward).

export type CampaignType = 'claim' | 'spin' | 'checkin' | 'quiz' | 'passport';
export type RewardMode = 'voucher' | 'manual' | 'none';
export type LimitPeriod = 'once' | 'day' | 'week';

export interface SpinPrize { key: string; label: string; weight: number; stock: number | null; points: number; reward: RewardMode }
export interface CheckinDay { day: number; label: string; points: number; reward: RewardMode }
export interface QuizQuestion { q: string; options: string[]; answer: number }
/**
 * Instant-win mini-games (owner 2026-12-03: "buatkan juga beberapa minigames").
 * All of them are a `spin` campaign: the SERVER draws from the same prize
 * table (weights, stock, vouchers, limits, RG guard); the style only picks the
 * animation and the command word.
 */
export type GameStyle = 'wheel' | 'slot' | 'box' | 'scratch' | 'angpao' | 'circuit' | 'fishing';
export const GAME_STYLES: GameStyle[] = ['wheel', 'slot', 'box', 'scratch', 'angpao', 'circuit', 'fishing'];
export function styleOf(c: { type: string; config?: CampaignConfig | null }): GameStyle {
  const g = c.config?.game;
  return c.type === 'spin' && g && GAME_STYLES.includes(g) ? g : 'wheel';
}
export interface CampaignConfig {
  game?: GameStyle;
  /** circuit: which level range (mudah 4×4 · sedang 5×5 · sulit 6×6). */
  difficulty?: 'mudah' | 'sedang' | 'sulit';
  prizes?: SpinPrize[];
  streakDays?: number;
  days?: CheckinDay[];
  questions?: QuizQuestion[];
  passScore?: number;
  pointsPerCorrect?: number;
}

// ── commands ─────────────────────────────────────────────────────────────────
export type Command = 'spin' | 'slot' | 'box' | 'scratch' | 'angpao' | 'circuit' | 'fishing' | 'checkin' | 'points' | 'quiz' | 'events' | 'stop' | 'resume';
// GUARD (rule 4c): no bare "SLOT" — on iGaming a member typing "slot" means
// the slot games, not the mini-game. False trigger: none known. Bypass: a
// campaign keyword. Same for fishing: no bare "FISHING" / "TEMBAK IKAN" —
// those are the fish-shooting casino games. False trigger: a member typing
// exactly "MANCING" about a fishing game — they get the campaign reply only
// while a fishing campaign is active. Bypass: a campaign keyword.
const COMMANDS: Record<Command, string[]> = {
  spin: ['SPIN', 'PUTAR', 'LUCKY SPIN', 'SPIN WHEEL', 'SPIN HADIAH', 'PUTAR RODA'],
  slot: ['JACKPOT', 'SLOT HADIAH', 'LUCKY SLOT', 'MAIN JACKPOT'],
  box: ['KOTAK', 'KOTAK MISTERI', 'MYSTERY BOX', 'BUKA KOTAK', 'KADO', 'BUKA KADO'],
  scratch: ['GOSOK', 'GOSOK BERHADIAH', 'SCRATCH', 'KARTU GOSOK'],
  angpao: ['ANGPAO', 'ANGPAU', 'BUKA ANGPAO', 'AMPLOP', 'RED PACKET'],
  circuit: ['PUZZLE', 'PUZZLE BERHADIAH', 'NYALAKAN LAMPU', 'SIRKUIT', 'PUZZLE SIRKUIT', 'MAIN PUZZLE'],
  fishing: ['MANCING', 'MANCING HADIAH', 'MAIN MANCING', 'PANCING HADIAH', 'LEMPAR KAIL', 'LUCKY FISHING'],
  checkin: ['CHECKIN', 'CHECK IN', 'CHECK-IN', 'ABSEN', 'ABSEN HARIAN', 'DAILY CHECKIN'],
  points: ['POIN', 'POINT', 'POINTS', 'POIN SAYA', 'CEK POIN', 'MY POINTS', 'LEVEL', 'LEVEL SAYA'],
  quiz: ['KUIS', 'QUIZ', 'MAIN KUIS', 'IKUT KUIS'],
  events: ['EVENT', 'EVENTS', 'CAMPAIGN', 'KAMPANYE', 'HADIAH', 'EVENT HADIAH', 'PROMO HADIAH', 'GAME', 'GAMES'],
  stop: ['STOP', 'STOP PROMO', 'BERHENTI', 'UNSUBSCRIBE'],
  resume: ['START PROMO', 'MULAI PROMO', 'SUBSCRIBE'],
};

/** Mini-game command → its style ('spin' = the wheel). */
export const STYLE_OF_COMMAND: Partial<Record<Command, GameStyle>> = { spin: 'wheel', slot: 'slot', box: 'box', scratch: 'scratch', angpao: 'angpao', circuit: 'circuit', fishing: 'fishing' };
/** The command word a customer types for a style (first word of its list). */
export const STYLE_TRIGGER: Record<GameStyle, string> = { wheel: 'SPIN', slot: 'JACKPOT', box: 'KOTAK', scratch: 'GOSOK', angpao: 'ANGPAO', circuit: 'PUZZLE', fishing: 'MANCING' };

/**
 * The message as a command word: trimmed, upper-cased, inner spaces collapsed,
 * trailing punctuation / emoji dropped. Only a WHOLE message is a command —
 * GUARD (rule 4c): "saya mau stop main" or "spin saya hilang" must never be
 * read as STOP / SPIN (protects ordinary support questions). False trigger: a
 * member who types exactly "SPIN" meaning a slot spin — they get the campaign
 * reply only when a spin campaign is active, otherwise the normal pipeline.
 * Bypass: none needed.
 */
export function normalizeCommand(text: string | null | undefined): string {
  return (text ?? '').normalize('NFKC').replace(/[\p{Extended_Pictographic}️]/gu, '').trim().replace(/[!?.,:;~*]+$/g, '').replace(/\s+/g, ' ').trim().toUpperCase();
}
export function commandOf(text: string | null | undefined): Command | null {
  const t = normalizeCommand(text);
  if (!t || t.length > 24) return null;
  for (const [k, words] of Object.entries(COMMANDS) as Array<[Command, string[]]>) if (words.includes(t)) return k;
  return null;
}
/**
 * Saving points (identity.ts), on the NORMALISED text:
 *   "SIMPAN POIN" / "SAVE POINTS"          → { kind: 'start' }
 *   "SIMPAN POIN budi88"                   → { kind: 'username', username }
 *   "SIMPAN K7P2QX" (6 code characters)    → { kind: 'code', code }
 * A bare "SIMPAN" or "simpan foto saya" is NOT a command.
 */
export type SaveCmd = { kind: 'start' } | { kind: 'username'; username: string } | { kind: 'code'; code: string };
export function parseSave(norm: string): SaveCmd | null {
  if (/^(SIMPAN POIN|SIMPAN POINT|SAVE POINTS?)$/.test(norm)) return { kind: 'start' };
  const u = /^(?:SIMPAN POIN|SIMPAN POINT|SAVE POINTS?) ([A-Z0-9._-]{3,32})$/.exec(norm);
  if (u) return { kind: 'username', username: u[1]!.toLowerCase() };
  const c = /^(?:SIMPAN|SAVE) ([ABCDEFGHJKMNPQRSTUVWXYZ2-9]{6})$/.exec(norm);
  if (c && /\d/.test(c[1]!)) return { kind: 'code', code: c[1]! };
  return null;
}
/** "KLAIM HOKI12" / "claim hoki12" / "HOKI12" → "HOKI12" (the caller checks it is a live keyword). */
export function keywordCandidate(text: string | null | undefined): string | null {
  const t = normalizeCommand(text).replace(/^(KLAIM|CLAIM|KODE|CODE|REDEEM)\s+/, '');
  return /^[A-Z0-9][A-Z0-9_-]{2,23}$/.test(t) ? t : null;
}
/** "ada promo?", "promo apa aja", "ada event/hadiah/voucher?" — a general ask (Indonesian / English), short only. */
const PROMO_GENERAL_RE = /^(?:(?:ada|apa|info|lagi|sekarang|cek|mau|minta|daftar|list)\s+)*(?:promo|promosi|event|hadiah|voucher|diskon|giveaway|bonus)(?:\s+(?:apa(?:\s+(?:aja|saja))?|nya|dong|donk|kak|min|gak|nggak|ga|hari\s+ini|sekarang|terbaru|bulan\s+ini))*\s*\??$/i;
export function asksPromoGeneral(text: string | null | undefined): boolean {
  const t = (text ?? '').trim().replace(/[!.?]+$/g, '').trim();
  return t.length > 0 && t.length <= 40 && (PROMO_GENERAL_RE.test(t) || /^(?:any|what(?:'s| are)?(?: the)?)\s+(?:promos?|events?|deals?)(?:\s+(?:now|today|available))?$/i.test(t));
}
export function validKeyword(k: string): boolean { return /^[A-Z0-9][A-Z0-9_-]{2,23}$/.test(k) && !Object.values(COMMANDS).flat().includes(k); }

// ── customers ────────────────────────────────────────────────────────────────
/**
 * One customer across chats: a WhatsApp contact is the same person on every
 * number of every company (wa:<m>:<c>[:n<id>]:<waId> → wa:<waId>); other
 * channels already have one permanent key per contact.
 */
export function customerKeyOf(chatKey: string): string {
  const m = /^wa:\d+:\d+:(?:n\d+:)?(.+)$/.exec(chatKey);
  return m ? `wa:${m[1]}` : chatKey;
}
export function channelOf(chatKey: string): string {
  return chatKey.startsWith('wa:') ? 'whatsapp' : chatKey.startsWith('telegram:') ? 'telegram' : chatKey.startsWith('line:') ? 'line' : chatKey.startsWith('__sandbox__:') ? 'widget' : 'livechat';
}

// ── levels ───────────────────────────────────────────────────────────────────
export const LEVELS = [
  { name: 'Bronze', min: 0 },
  { name: 'Silver', min: 100 },
  { name: 'Gold', min: 300 },
  { name: 'Platinum', min: 1000 },
] as const;
export function levelOf(points: number): { name: string; next: { name: string; need: number } | null } {
  let i = 0;
  for (let k = 0; k < LEVELS.length; k++) if (points >= LEVELS[k]!.min) i = k;
  const nx = LEVELS[i + 1];
  return { name: LEVELS[i]!.name, next: nx ? { name: nx.name, need: nx.min - points } : null };
}

// ── dates (campaign timezone) ────────────────────────────────────────────────
/** YYYY-MM-DD of `at` in `tz`. */
export function localDate(at: Date, tz: string): string {
  try {
    return new Intl.DateTimeFormat('en-CA', { timeZone: tz, year: 'numeric', month: '2-digit', day: '2-digit' }).format(at);
  } catch { return at.toISOString().slice(0, 10); }
}
export function localHour(at: Date, tz: string): number {
  try { return Number(new Intl.DateTimeFormat('en-GB', { timeZone: tz, hour: '2-digit', hourCycle: 'h23' }).format(at)); } catch { return at.getUTCHours(); }
}
function dayNumber(ymd: string): number { const [y, m, d] = ymd.split('-').map(Number); return Math.floor(Date.UTC(y!, m! - 1, d!) / 86_400_000); }
export function daysBetween(a: string, b: string): number { return dayNumber(b) - dayNumber(a); }
/** Start of the limit period as a local date (inclusive); null = all time. Weeks start Monday. */
export function periodStart(period: LimitPeriod, today: string): string | null {
  if (period === 'once') return null;
  if (period === 'day') return today;
  const n = dayNumber(today);
  const dow = (n + 3) % 7; // 1970-01-01 was a Thursday → Monday = 0
  const d = new Date((n - dow) * 86_400_000);
  return d.toISOString().slice(0, 10);
}

// ── check-in streak ──────────────────────────────────────────────────────────
export function nextStreak(prev: { streak: number; lastDate: string | null }, today: string): { kind: 'same' | 'next' | 'reset'; streak: number } {
  if (!prev.lastDate) return { kind: 'reset', streak: 1 };
  const gap = daysBetween(prev.lastDate, today);
  if (gap <= 0) return { kind: 'same', streak: prev.streak };
  if (gap === 1) return { kind: 'next', streak: prev.streak + 1 };
  return { kind: 'reset', streak: 1 };
}
/** Day of the cycle (1..streakDays) for a streak — day 8 of a 7-day cycle is day 1 again. */
export function cycleDay(streak: number, streakDays: number): number {
  const n = Math.max(1, Math.floor(streakDays) || 7);
  return ((Math.max(1, streak) - 1) % n) + 1;
}
export function checkinReward(cfg: CampaignConfig, day: number, defaultPoints: number): CheckinDay {
  return cfg.days?.find((d) => d.day === day) ?? { day, label: '', points: defaultPoints, reward: 'none' };
}

// ── spin ─────────────────────────────────────────────────────────────────────
/**
 * Weighted draw over prizes that still have stock. `rand(n)` → integer in
 * [0, n) (crypto.randomInt in production, injectable in tests). A prize with
 * weight 0 or no stock left can never be drawn. null = nothing drawable.
 */
export function drawPrize(prizes: SpinPrize[], issued: Record<string, number>, rand: (n: number) => number): SpinPrize | null {
  const pool = prizes.filter((p) => p.weight > 0 && (p.stock == null || (issued[p.key] ?? 0) < p.stock));
  const total = pool.reduce((s, p) => s + Math.floor(p.weight), 0);
  if (!pool.length || total <= 0) return null;
  let r = rand(total);
  for (const p of pool) { r -= Math.floor(p.weight); if (r < 0) return p; }
  return pool[pool.length - 1]!;
}

// ── quiz ─────────────────────────────────────────────────────────────────────
/** "2" / "B" / "b." / the option text → option index; null when it isn't an answer. */
export function parseQuizAnswer(text: string, options: string[]): number | null {
  const t = (text ?? '').trim();
  const n = /^\s*(\d{1,2})\s*[.)]?\s*$/.exec(t);
  if (n) { const i = Number(n[1]) - 1; return i >= 0 && i < options.length ? i : null; }
  const l = /^\s*([A-Ha-h])\s*[.)]?\s*$/.exec(t);
  if (l) { const i = l[1]!.toUpperCase().charCodeAt(0) - 65; return i < options.length ? i : null; }
  const i = options.findIndex((o) => o.trim().toLowerCase() === t.toLowerCase());
  return i >= 0 ? i : null;
}
export function quizPassed(correct: number, total: number, passScore: number | undefined): boolean {
  return correct >= Math.min(total, Math.max(1, passScore ?? total));
}

// ── campaign validation (dashboard input) ────────────────────────────────────
export function validateConfig(type: CampaignType, raw: unknown): { ok: true; config: CampaignConfig } | { ok: false; reason: string } {
  const c = (raw && typeof raw === 'object' ? raw : {}) as Record<string, unknown>;
  const rm = (v: unknown): RewardMode => (v === 'voucher' || v === 'manual' ? v : 'none');
  const int = (v: unknown, d: number) => (Number.isFinite(Number(v)) ? Math.max(0, Math.floor(Number(v))) : d);
  if (type === 'spin') {
    const prizes = (Array.isArray(c.prizes) ? c.prizes : []).map((p: any, i: number): SpinPrize => ({
      key: String(p?.key || `p${i + 1}`).slice(0, 20), label: String(p?.label ?? '').trim().slice(0, 80),
      weight: int(p?.weight, 0), stock: p?.stock === null || p?.stock === '' || p?.stock === undefined ? null : int(p.stock, 0),
      points: int(p?.points, 0), reward: rm(p?.reward),
    })).filter((p) => p.label);
    if (prizes.length < 2) return { ok: false, reason: 'Spin butuh minimal 2 hadiah (termasuk "Coba lagi").' };
    if (!prizes.some((p) => p.weight > 0)) return { ok: false, reason: 'Minimal satu hadiah harus punya bobot > 0.' };
    if (new Set(prizes.map((p) => p.key)).size !== prizes.length) return { ok: false, reason: 'Kode hadiah harus unik.' };
    const game = GAME_STYLES.includes(c.game as GameStyle) ? (c.game as GameStyle) : 'wheel';
    const difficulty = (['mudah', 'sedang', 'sulit'] as const).find((d) => d === c.difficulty) ?? 'mudah';
    return { ok: true, config: game === 'circuit' ? { game, difficulty, prizes } : { game, prizes } };
  }
  if (type === 'checkin') {
    const streakDays = Math.min(30, Math.max(2, int(c.streakDays, 7)));
    const days = (Array.isArray(c.days) ? c.days : []).map((d: any): CheckinDay => ({ day: int(d?.day, 0), label: String(d?.label ?? '').trim().slice(0, 80), points: int(d?.points, 0), reward: rm(d?.reward) }))
      .filter((d) => d.day >= 1 && d.day <= streakDays);
    return { ok: true, config: { streakDays, days } };
  }
  if (type === 'quiz') {
    const questions = (Array.isArray(c.questions) ? c.questions : []).map((q: any): QuizQuestion => ({
      q: String(q?.q ?? '').trim().slice(0, 300),
      options: (Array.isArray(q?.options) ? q.options : []).map((o: unknown) => String(o ?? '').trim().slice(0, 100)).filter(Boolean).slice(0, 6),
      answer: int(q?.answer, 0),
    })).filter((q) => q.q && q.options.length >= 2);
    if (!questions.length) return { ok: false, reason: 'Kuis butuh minimal 1 pertanyaan dengan 2 pilihan.' };
    if (questions.some((q) => q.answer >= q.options.length)) return { ok: false, reason: 'Jawaban benar harus salah satu pilihan.' };
    return { ok: true, config: { questions: questions.slice(0, 10), passScore: Math.min(questions.length, Math.max(1, int(c.passScore, questions.length))), pointsPerCorrect: int(c.pointsPerCorrect, 10) } };
  }
  if (type === 'passport') {
    // Paspor Stempel: its own shape (passport-rules.ts), stored as the whole config.
    const r = validatePassportConfig(raw);
    return r.ok ? { ok: true, config: r.config as unknown as CampaignConfig } : r;
  }
  return { ok: true, config: {} };
}

// ── broadcast ────────────────────────────────────────────────────────────────
/** Broadcast send window: 08:00–21:00 in the campaign timezone. */
export function inSendWindow(at: Date, tz: string): boolean { const h = localHour(at, tz); return h >= 8 && h < 21; }
/** Random gap between two broadcast sends: 8–20 s. */
export function broadcastGapMs(rand: (n: number) => number): number { return 8_000 + rand(12_001); }
/** Telegram is the official Bot API (limit ~30 msg/s per bot), no ban risk like WAHA: 1–3 s between sends is plenty polite. */
export function tgBroadcastGapMs(rand: (n: number) => number): number { return 1_000 + rand(2_001); }
