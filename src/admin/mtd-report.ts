// MTD Chat Report (owner request 2026-10-21): chats per day for a date range
// (default: month to date), compared with the period just before, split by
// shift (Day 07:00–18:59 / Night 19:00–06:59, Asia/Manila), top topics, AI vs
// human, brands and channels — with filters, and an Excel export.
//
// Definitions match the daily summary (reports.ts dailySummary): a chat = a
// conversation with at least one customer message that Manila calendar day
// (a chat that runs over midnight counts on both days); test traffic is left
// out unless includeTests. Shift = the hour of the member's FIRST message that
// day, on that calendar date (Night = 00:00–06:59 + 19:00–23:59), so a day's
// Day + Night always equals its chats (owner's example: 20/10 Day 225 + Night
// 159 = 384).
// Topic = the first specific issue the AI classified that day; else a how-to
// question; else a complaint; else Other (greetings / recall never count).
import { db } from '../db/pool.js';
import { feedbackSurveyConfig } from '../config/store.js';
import { surveyForMarketCode, type SurveyCard } from '../feedback/survey.js';
import { reportTz } from '../lib/report-tz.js';

export const DAY_SHIFT_START = 7;
export const NIGHT_SHIFT_START = 19;

export interface MtdFilters {
  from?: string; to?: string; company?: string; channel?: string;
  shift?: 'all' | 'day' | 'night'; handled?: 'all' | 'ai' | 'human'; includeTests?: boolean;
}
interface ChatRow { id: number; date: string; hour: number; brand: string; channel: string; escalated: boolean; intents: string[] | null; txt: string | null }
/** Chats of one topic, split by who settled them (owner 2026-10-27: AI ability per topic). */
export interface TopicChat { id: number; brand: string; human: boolean; text: string }
export interface TopicCount { topic: string; key?: string; chats: number; ai: number; human: number; list?: TopicChat[] }
export interface MtdReport {
  from: string; to: string; prevFrom: string; prevTo: string; days: number; timezone: string;
  filters: Required<Omit<MtdFilters, 'from' | 'to'>>;
  shiftHours: { dayStart: number; nightStart: number };
  totals: { chats: number; prevChats: number; deltaPct: number | null; avgPerDay: number; peakDay: { date: string; chats: number } | null; aiSettled: number; toHuman: number; aiSettledPct: number };
  daily: Array<{ date: string; chats: number; day: number; night: number; ai: number; human: number }>;
  /** Single-day range: chats per hour (the per-day charts have one point). */
  hourly: Array<{ hour: number; chats: number }> | null;
  shifts: Record<'day' | 'night', { chats: number; prevChats: number; deltaPct: number | null; topics: TopicCount[] }>;
  topics: Array<TopicCount & { pct: number }>;
  byBrand: Array<{ key: string; chats: number; ai: number; human: number }>;
  /** Chat volume by brand per day (owner 2026-10-21): brands by total, desc. */
  brandDaily: { brands: string[]; rows: Array<{ date: string; byBrand: Record<string, number> }> };
  byChannel: Array<{ key: string; chats: number; ai: number; human: number }>;
  /** Survey answers per question and brand (owner 2026-10-21, "Top questions &
   *  answers"): date range, company, channel and test filters apply. */
  survey: SurveyQuestion[];
  /** Post-chat forms (owner 2026-10-21): end-of-chat survey submissions. */
  postChat: {
    forms: number; prevForms: number; deltaPct: number | null;
    submissionRate: number; resolvedYes: number; resolvedAnswered: number; resolvedPct: number;
    daily: Array<{ date: string; forms: number }>; hourly: Array<{ hour: number; forms: number }> | null;
  };
}
export interface SurveyQuestion {
  question: string; responses: number;
  options: Array<{ value: string; icon: string; label: string }>;
  rows: Array<{ brand: string; responses: number; counts: Record<string, number> }>;
}

const TOPIC_LABEL: Record<string, string> = {
  deposit_not_credited: 'Deposit not credited', withdrawal_delayed: 'Withdrawal delayed', withdrawal_rejected: 'Withdrawal rejected',
  faq_how_to: 'How-to question', complaint: 'Complaint', kyc_verification: 'Account verification (KYC)',
  promotion_claim_specific: 'Promotion claim', otp_not_received: 'OTP not received', account_locked: "Can't log in / locked",
  game_access_issue: 'Game problem', secret_code_redemption: 'Secret code', prize_claim_general: 'Prize claim',
  transaction_inquiry: 'Transaction inquiry', change_contact: 'Change contact details', promo_tnc: 'Promotion terms',
  promotion_tnc: 'Promotion terms', password_reset: 'Password reset', spin_wheel_pending: 'Spin wheel reward',
  bonus_not_credited: 'Bonus not credited', balance_discrepancy: 'Balance discrepancy', balance_inquiry: 'Balance inquiry',
  account_deletion: 'Account deletion', free_spins_not_credited: 'Free spins not credited', bet_not_settled: 'Bet not settled',
  bonus_rollover: 'Bonus rollover', other: 'Other',
  ticket_follow_up: 'Ticket follow-up', site_link: 'Site link / access', unrelated: 'Unrelated / spam',
};
const NOT_A_TOPIC = new Set(['greeting', 'other', 'conversation_recall', 'smalltalk', 'thanks', 'closing']);
const GENERAL = new Set(['faq_how_to', 'complaint']);
export function topicLabel(intent: string): string {
  return TOPIC_LABEL[intent] ?? (intent.charAt(0).toUpperCase() + intent.slice(1).replace(/_/g, ' '));
}
/** The chat's one topic as an intent key ('other' when none) — shared with the
 *  Summary's Top User Intents so both reports count the same way. */
export function pickTopicKey(intents: string[] | null | undefined, text?: string | null): string {
  const list = (intents ?? []).filter((i) => i && !NOT_A_TOPIC.has(i));
  const specific = list.find((i) => !GENERAL.has(i));
  if (specific) return specific;
  if (list.includes('faq_how_to')) return 'faq_how_to';
  if (list.includes('complaint')) return 'complaint';
  return (text && textTopicKey(text)) || 'other';
}
/** "Other" broken down from what the customer wrote (ReqAI TKT-0894): the intent
 *  classifier filed ~615 chats a month as "other" though most name a topic
 *  ("Redem code naman po", "Wala p ung deposit ko", "Share & Earn hindi pumasok").
 *  Used only when no intent gives a topic; first matching rule wins. */
const TEXT_TOPIC_RULES: Array<[string, RegExp]> = [
  ['withdrawal_delayed', /\b(?:withdr\w*|widraw\w*|windraw\w*|withraw\w*|wedr[oa]\w*|widr[oa]\w*|cash\s*-?\s*out|wd)\b/i],
  ['deposit_not_credited', /\b(?:deposit\w*|depo|depusit|cash\s*-?\s*in|top\s*-?\s*up|receipt|resibo)\b/i],
  ['otp_not_received', /\b(?:otp|0tp|opt|sms\s*code|verification\s*code)\b/i],
  ['secret_code_redemption', /\b(?:secret|free|redeem\w*|redem\w*|redemption)\s*-?\s*cod\w*|\bcod[e]+\b|\bkod\b/i],
  ['account_locked', /\b(?:log\s*-?\s*in|login|password|forgot|nakalimot\w*)\b/i],
  ['promotion_claim_specific', /\b(?:share\s*(?:&|and|n)\s*earn|referr?al|refer|bonus|bunos|promo\w*|daily\s+free|cashback|spin|vip|reward|prize|race)\b/i],
  ['ticket_follow_up', /\b(?:TK\d{6,}|ticket|follow\s*-?\s*up)\b/i],
  ['unrelated', /\bbenefits of\b|\bgames:\s/i],
  ['site_link', /\b(?:link|website|url|download)\b/i],
  ['complaint', /\b(?:scam\w*|sindikato|manloloko|daya|putang|gago|tang\s*ina|bwisit|bwesit|loslos|olol)\b/i],
];
export function textTopicKey(text: string): string | null {
  return TEXT_TOPIC_RULES.find(([, re]) => re.test(text))?.[0] ?? null;
}
export function pickTopic(intents: string[] | null | undefined, text?: string | null): string {
  const k = pickTopicKey(intents, text);
  return k === 'other' ? 'Other' : topicLabel(k);
}
export function shiftOf(hour: number): 'day' | 'night' {
  return hour >= DAY_SHIFT_START && hour < NIGHT_SHIFT_START ? 'day' : 'night';
}
const addDays = (d: string, n: number): string => new Date(Date.parse(`${d}T00:00:00Z`) + n * 86_400_000).toISOString().slice(0, 10);
const daysBetween = (a: string, b: string): number => Math.round((Date.parse(`${b}T00:00:00Z`) - Date.parse(`${a}T00:00:00Z`)) / 86_400_000) + 1;
const pct = (n: number, of: number): number => (of ? Math.round((n / of) * 1000) / 10 : 0);
const delta = (now: number, prev: number): number | null => (prev ? Math.round(((now - prev) / prev) * 1000) / 10 : null);
const ISO = /^\d{4}-\d{2}-\d{2}$/;

async function chatRows(mid: number, from: string, to: string, includeTests: boolean): Promise<ChatRow[]> {
  const { rows } = await (await db()).query<{ id: number; d: string; h: number; brand: string; channel: string; escalated: boolean; intents: string[] | null; txt: string | null }>(
    `WITH bounds AS (
       SELECT ($2::date)::timestamp AT TIME ZONE $4 AS s, ($3::date + 1)::timestamp AT TIME ZONE $4 AS e
     ), cd AS (
       SELECT m.conversation_id, (m.created_at AT TIME ZONE $4)::date AS d, min(m.created_at) AS first_at,
              array_agg(m.intent ORDER BY m.created_at) FILTER (WHERE m.intent IS NOT NULL) AS intents,
              left(string_agg(COALESCE(m.text, ''), ' ' ORDER BY m.created_at), 800) AS txt
         FROM messages m, bounds
        WHERE m.role = 'customer' AND m.created_at >= bounds.s AND m.created_at < bounds.e
        GROUP BY 1, 2
     )
     SELECT c.id, to_char(cd.d, 'YYYY-MM-DD') AS d, extract(hour FROM cd.first_at AT TIME ZONE $4)::int AS h, cd.intents, cd.txt,
            COALESCE(b.name,
              CASE WHEN c.livechat_chat_id LIKE '__sandbox__:%' AND split_part(c.livechat_chat_id, ':', 3) <> 'all'
                   THEN split_part(c.livechat_chat_id, ':', 3) END, 'Unassigned') AS brand,
            CASE WHEN c.livechat_chat_id LIKE '__sandbox__:%' THEN 'Web chat'
                 WHEN c.channel = 'telegram' THEN 'Telegram'
                 WHEN c.channel = 'line' THEN 'LINE'
                 WHEN c.channel = 'whatsapp' THEN 'WhatsApp'
                 ELSE 'LiveChat' END AS channel,
            EXISTS (SELECT 1 FROM handoff_audit h WHERE h.conversation_id = c.id
                       AND (h.created_at AT TIME ZONE $4)::date = cd.d) AS escalated
       FROM cd JOIN conversations c ON c.id = cd.conversation_id
       LEFT JOIN brands b ON b.id = c.brand_id
      WHERE c.market_id = $1
        -- Same test-traffic rule as the daily summary (reports.ts).
        AND ($5::boolean OR (
              (c.livechat_chat_id NOT LIKE '__sandbox__:%'
               OR c.livechat_chat_id ~* '^__sandbox__:[A-Z]+:[^:]+:[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$')
          AND c.livechat_chat_id !~ ':(999000111|9990001)'))`,
    [mid, from, to, reportTz(), includeTests],
  );
  // "BAYPH" (brands table) and "BayPH" (web widget key) are the same brand.
  return rows.map((r) => ({ id: r.id, date: r.d, hour: r.h, brand: r.brand === 'Unassigned' ? r.brand : r.brand.toUpperCase(), channel: r.channel, escalated: r.escalated, intents: r.intents, txt: r.txt }));
}

function applyFilters(rows: ChatRow[], f: Required<Omit<MtdFilters, 'from' | 'to'>>): ChatRow[] {
  return rows.filter((r) =>
    (!f.company || r.brand.toLowerCase() === f.company.toLowerCase())
    && (!f.channel || r.channel === f.channel)
    && (f.shift === 'all' || shiftOf(r.hour) === f.shift)
    && (f.handled === 'all' || (f.handled === 'human') === r.escalated));
}

type SurveyRow = { brand: string; channel: string; d: string; h: number; rating: string; resolved: boolean | null; feature: string | null; positive: string | null; feature_label: string | null; positive_label: string | null };
async function surveyRows(mid: number, from: string, to: string, f: Required<Omit<MtdFilters, 'from' | 'to'>>): Promise<SurveyRow[]> {
  const { rows } = await (await db()).query<SurveyRow>(
    `SELECT upper(COALESCE(NULLIF(fr.company, ''), b.name, 'Unassigned')) AS brand,
            to_char(fr.submitted_at AT TIME ZONE $4, 'YYYY-MM-DD') AS d, extract(hour FROM fr.submitted_at AT TIME ZONE $4)::int AS h,
            CASE WHEN c.livechat_chat_id LIKE '__sandbox__:%' THEN 'Web chat' WHEN c.channel = 'telegram' THEN 'Telegram' WHEN c.channel = 'line' THEN 'LINE' WHEN c.channel = 'whatsapp' THEN 'WhatsApp' ELSE 'LiveChat' END AS channel,
            fr.overall_rating AS rating, fr.resolved, fr.feature_enjoyed AS feature, fr.positive_reason AS positive, fr.feature_label, fr.positive_label
       FROM feedback_responses fr JOIN conversations c ON c.id = fr.conversation_id LEFT JOIN brands b ON b.id = c.brand_id
      WHERE fr.market_id = $1
        AND fr.submitted_at >= ($2::date)::timestamp AT TIME ZONE $4 AND fr.submitted_at < ($3::date + 1)::timestamp AT TIME ZONE $4
        AND ($5::boolean OR (
              (c.livechat_chat_id NOT LIKE '__sandbox__:%'
               OR c.livechat_chat_id ~* '^__sandbox__:[A-Z]+:[^:]+:[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$')
          AND c.livechat_chat_id !~ ':(999000111|9990001)'))`,
    [mid, from, to, reportTz(), f.includeTests],
  );
  return rows.filter((r) => (!f.company || r.brand.toLowerCase() === f.company.toLowerCase()) && (!f.channel || r.channel === f.channel));
}

// Options = this market's form (src/feedback/survey.ts) + any value still in
// the data from an earlier version of the form, labelled as the customer saw it.
function withSeen(options: SurveyQuestion['options'], list: SurveyRow[], pick: (r: SurveyRow) => [string | null, string | null]): SurveyQuestion['options'] {
  const out = [...options];
  for (const r of list) {
    const [v, label] = pick(r);
    if (v && !out.some((o) => o.value === v)) out.push({ value: v, label: label || v, icon: '' });
  }
  return out;
}
function surveyReport(list: SurveyRow[], cfg: SurveyCard = feedbackSurveyConfig() as SurveyCard): SurveyQuestion[] {
  const t = cfg.titles;
  const build = (question: string, options: SurveyQuestion['options'], pick: (r: (typeof list)[number]) => string | null): SurveyQuestion => {
    const answered = list.filter((r) => pick(r));
    const byBrand = new Map<string, SurveyQuestion['rows'][number]>();
    const all: SurveyQuestion['rows'][number] = { brand: 'All brands', responses: 0, counts: {} };
    for (const r of answered) {
      const v = pick(r)!;
      const g = byBrand.get(r.brand) ?? { brand: r.brand, responses: 0, counts: {} };
      g.responses++; g.counts[v] = (g.counts[v] ?? 0) + 1; byBrand.set(r.brand, g);
      all.responses++; all.counts[v] = (all.counts[v] ?? 0) + 1;
    }
    // Options most-picked first (as the owner's sample shows them).
    const ordered = [...options].sort((a, b) => (all.counts[b.value] ?? 0) - (all.counts[a.value] ?? 0));
    return { question, responses: all.responses, options: ordered, rows: [all, ...[...byBrand.values()].sort((a, b) => b.responses - a.responses)] };
  };
  return [
    build(t?.resolved || 'Was your inquiry resolved today?', cfg.resolvedOptions, (r) => (r.resolved == null ? null : r.resolved ? 'yes' : 'no')),
    build(t?.rating || 'How would you rate this chat?', cfg.ratingOptions, (r) => r.rating || null),
    build(t?.feature || 'Which feature do you enjoy the most?', withSeen(cfg.featureOptions, list, (r) => [r.feature, r.feature_label]), (r) => r.feature),
    build(t?.positive || 'What made your experience positive?', withSeen(cfg.positiveOptions, list, (r) => [r.positive, r.positive_label]), (r) => r.positive),
  ];
}

export async function mtdChatReport(market: string, raw: MtdFilters): Promise<MtdReport> {
  const conn = await db();
  const today = (await conn.query<{ d: string }>(`SELECT to_char(NOW() AT TIME ZONE $1, 'YYYY-MM-DD') d`, [reportTz()])).rows[0]!.d;
  let to = raw.to && ISO.test(raw.to) ? raw.to : today;
  let from = raw.from && ISO.test(raw.from) ? raw.from : `${to.slice(0, 7)}-01`;
  if (from > to) [from, to] = [to, from];
  if (daysBetween(from, to) > 400) from = addDays(to, -399); // guard: at most ~13 months per query
  const days = daysBetween(from, to);
  const prevTo = addDays(from, -1);
  const prevFrom = addDays(prevTo, -(days - 1));
  const f = {
    company: (raw.company ?? '').trim(), channel: (raw.channel ?? '').trim(),
    shift: raw.shift === 'day' || raw.shift === 'night' ? raw.shift : 'all',
    handled: raw.handled === 'ai' || raw.handled === 'human' ? raw.handled : 'all',
    includeTests: !!raw.includeTests,
  } as Required<Omit<MtdFilters, 'from' | 'to'>>;
  const mid = (await conn.query<{ id: number }>('SELECT id FROM markets WHERE code = $1', [market.toUpperCase()])).rows[0]?.id;
  const rows = mid == null ? [] : applyFilters(await chatRows(mid, from, to, f.includeTests), f);
  const prev = mid == null ? [] : applyFilters(await chatRows(mid, prevFrom, prevTo, f.includeTests), f);

  const daily = new Map<string, MtdReport['daily'][number]>();
  for (let d = from; d <= to; d = addDays(d, 1)) daily.set(d, { date: d, chats: 0, day: 0, night: 0, ai: 0, human: 0 });
  for (const r of rows) {
    const row = daily.get(r.date)!;
    row.chats++; if (r.escalated) row.human++; else row.ai++;
    row[shiftOf(r.hour)]++;
  }
  const dailyList = [...daily.values()];
  const chats = rows.length;
  const peak = dailyList.reduce<MtdReport['totals']['peakDay']>((best, d) => (d.chats > (best?.chats ?? 0) ? { date: d.date, chats: d.chats } : best), null);
  const toHuman = rows.filter((r) => r.escalated).length;

  const countTopics = (list: ChatRow[]) => {
    const m = new Map<string, TopicCount>();
    for (const r of list) {
      const k = pickTopicKey(r.intents, r.txt); const t = k === 'other' ? 'Other' : topicLabel(k);
      const g = m.get(t) ?? { topic: t, key: k, chats: 0, ai: 0, human: 0, list: [] };
      g.chats++; if (r.escalated) g.human++; else g.ai++;
      // The chats behind each topic (ReqAI TKT-0894: "links to the relevant chats under each topic").
      if (g.list!.length < 300) g.list!.push({ id: r.id, brand: r.brand, human: r.escalated, text: (r.txt ?? '').trim().slice(0, 90) });
      m.set(t, g);
    }
    return [...m.values()].sort((a, b) => b.chats - a.chats);
  };
  const shiftBlock = (s: 'day' | 'night') => {
    const now = rows.filter((r) => shiftOf(r.hour) === s);
    const before = prev.filter((r) => shiftOf(r.hour) === s).length;
    return { chats: now.length, prevChats: before, deltaPct: delta(now.length, before), topics: countTopics(now).slice(0, 8).map(({ list, ...t }) => t) };
  };
  const group = (key: (r: ChatRow) => string) => {
    const m = new Map<string, { key: string; chats: number; ai: number; human: number }>();
    for (const r of rows) {
      const k = key(r); const g = m.get(k) ?? { key: k, chats: 0, ai: 0, human: 0 };
      g.chats++; if (r.escalated) g.human++; else g.ai++; m.set(k, g);
    }
    return [...m.values()].sort((a, b) => b.chats - a.chats);
  };
  const byBrand = group((r) => r.brand);
  const brandRows = new Map<string, Record<string, number>>();
  for (const d of dailyList) brandRows.set(d.date, {});
  for (const r of rows) { const m = brandRows.get(r.date)!; m[r.brand] = (m[r.brand] ?? 0) + 1; }
  const sNow = mid == null ? [] : await surveyRows(mid, from, to, f);
  const sPrev = mid == null ? [] : await surveyRows(mid, prevFrom, prevTo, f);
  let hourly: MtdReport['hourly'] = null;
  if (days === 1) {
    hourly = Array.from({ length: 24 }, (_, hour) => ({ hour, chats: 0 }));
    for (const r of rows) hourly[r.hour]!.chats++;
  }
  return {
    from, to, prevFrom, prevTo, days, timezone: reportTz(), filters: f,
    shiftHours: { dayStart: DAY_SHIFT_START, nightStart: NIGHT_SHIFT_START },
    totals: {
      chats, prevChats: prev.length, deltaPct: delta(chats, prev.length), avgPerDay: Math.round((chats / days) * 10) / 10,
      peakDay: peak, aiSettled: chats - toHuman, toHuman, aiSettledPct: pct(chats - toHuman, chats),
    },
    daily: dailyList, hourly,
    shifts: { day: shiftBlock('day'), night: shiftBlock('night') },
    topics: countTopics(rows).map((t) => ({ ...t, pct: pct(t.chats, chats) })),
    byBrand, byChannel: group((r) => r.channel),
    brandDaily: { brands: byBrand.map((b) => b.key), rows: [...brandRows.entries()].map(([date, byB]) => ({ date, byBrand: byB })) },
    survey: surveyReport(sNow, await surveyForMarketCode(market)),
    postChat: {
      forms: sNow.length, prevForms: sPrev.length, deltaPct: delta(sNow.length, sPrev.length),
      submissionRate: pct(sNow.length, chats),
      resolvedYes: sNow.filter((r) => r.resolved === true).length,
      resolvedAnswered: sNow.filter((r) => r.resolved != null).length,
      resolvedPct: pct(sNow.filter((r) => r.resolved === true).length, sNow.filter((r) => r.resolved != null).length),
      daily: dailyList.map((d) => ({ date: d.date, forms: sNow.filter((r) => r.d === d.date).length })),
      hourly: days === 1 ? Array.from({ length: 24 }, (_, hour) => ({ hour, forms: sNow.filter((r) => r.h === hour).length })) : null,
    },
  };
}

/** The same report as an Excel workbook: Summary, Daily, Shifts, Topics, Brands, Channels. */
export async function mtdChatReportXlsx(report: MtdReport, market: string): Promise<Buffer> {
  const XLSX = await import('xlsx');
  const wb = XLSX.utils.book_new();
  const t = report.totals;
  const f = report.filters;
  const add = (name: string, aoa: unknown[][], widths: number[]) => {
    const ws = XLSX.utils.aoa_to_sheet(aoa);
    ws['!cols'] = widths.map((wch) => ({ wch }));
    XLSX.utils.book_append_sheet(wb, ws, name);
  };
  add('Summary', [
    [`MTD Chat Report — ${market.toUpperCase()}`],
    ['Period', `${report.from} → ${report.to} (${report.days} days, ${report.timezone})`],
    ['Compared with', `${report.prevFrom} → ${report.prevTo}`],
    ['Filters', `Company: ${f.company || 'All'} · Channel: ${f.channel || 'All'} · Shift: ${f.shift} · Handled by: ${f.handled}${f.includeTests ? ' · incl. test chats' : ''}`],
    ['Shifts', `Day ${String(report.shiftHours.dayStart).padStart(2, '0')}:00–${String(report.shiftHours.nightStart - 1).padStart(2, '0')}:59 · Night ${String(report.shiftHours.nightStart).padStart(2, '0')}:00–${String(report.shiftHours.dayStart - 1).padStart(2, '0')}:59`],
    [],
    ['Total chats', t.chats], ['Previous period', t.prevChats], ['Change vs previous (%)', t.deltaPct ?? '—'],
    ['Avg chats / day', t.avgPerDay], ['Peak day', t.peakDay ? `${t.peakDay.date} (${t.peakDay.chats})` : '—'],
    ['Settled by AI', t.aiSettled], ['Handed to human', t.toHuman], ['Settled by AI (%)', t.aiSettledPct],
    ['Day shift chats', report.shifts.day.chats], ['Night shift chats', report.shifts.night.chats],
  ], [26, 70]);
  add('Daily', [['Date', 'Chats', 'Day shift', 'Night shift', 'Settled by AI', 'Handed to human'], ...report.daily.map((d) => [d.date, d.chats, d.day, d.night, d.ai, d.human])], [12, 8, 10, 12, 14, 16]);
  if (report.hourly) add('Hourly', [['Hour', 'Chats'], ...report.hourly.map((h) => [`${String(h.hour).padStart(2, '0')}:00`, h.chats])], [8, 8]);
  add('Shifts', [
    ['Shift', 'Chats', 'Previous period', 'Change (%)'],
    ['Day', report.shifts.day.chats, report.shifts.day.prevChats, report.shifts.day.deltaPct ?? '—'],
    ['Night', report.shifts.night.chats, report.shifts.night.prevChats, report.shifts.night.deltaPct ?? '—'],
    [], ['Top topics — Day', 'Chats'], ...report.shifts.day.topics.map((x) => [x.topic, x.chats]),
    [], ['Top topics — Night', 'Chats'], ...report.shifts.night.topics.map((x) => [x.topic, x.chats]),
  ], [26, 10, 16, 12]);
  add('Topics', [['Topic', 'Chats', '% of chats', 'Settled by AI', 'Handed to human', 'Settled by AI (%)'], ...report.topics.map((x) => [x.topic, x.chats, x.pct, x.ai, x.human, pct(x.ai, x.chats)])], [30, 8, 10, 14, 16, 16]);
  add('Brands', [['Brand', 'Chats', 'Settled by AI', 'Handed to human'], ...report.byBrand.map((x) => [x.key, x.chats, x.ai, x.human])], [18, 8, 14, 16]);
  const bd = report.brandDaily;
  add('Brand per day', [
    ['Brand', ...bd.rows.map((r) => r.date), 'Total'],
    ...bd.brands.map((b) => [b, ...bd.rows.map((r) => r.byBrand[b] ?? 0), bd.rows.reduce((a, r) => a + (r.byBrand[b] ?? 0), 0)]),
    ['Total', ...bd.rows.map((r) => Object.values(r.byBrand).reduce((a, n) => a + n, 0)), report.totals.chats],
  ], [14, ...bd.rows.map(() => 11), 8]);
  const pc = report.postChat;
  add('Post-chat forms', [
    ['Post-chat forms', pc.forms], ['Previous period', pc.prevForms], ['Change vs previous (%)', pc.deltaPct ?? '—'],
    ['Submission rate (% of chats)', pc.submissionRate], ['Resolved in chat (said yes)', `${pc.resolvedYes} / ${pc.resolvedAnswered}`], ['Resolved in chat (%)', pc.resolvedPct],
    [], ['Date', 'Forms'], ...pc.daily.map((d) => [d.date, d.forms]),
  ], [30, 12]);
  const sv: unknown[][] = [];
  for (const q of report.survey) {
    sv.push([q.question, `${q.responses} responses`], ['Brand', 'Responses', ...q.options.flatMap((o) => [o.label, '%'])]);
    for (const r of q.rows) sv.push([r.brand, r.responses, ...q.options.flatMap((o) => [r.counts[o.value] ?? 0, r.responses ? Math.round(((r.counts[o.value] ?? 0) / r.responses) * 1000) / 10 : 0])]);
    sv.push([]);
  }
  add('Survey', sv, [34, 10, ...Array(10).fill(14)]);
  add('Channels', [['Channel', 'Chats', 'Settled by AI', 'Handed to human'], ...report.byChannel.map((x) => [x.key, x.chats, x.ai, x.human])], [14, 8, 14, 16]);
  return XLSX.write(wb, { type: 'buffer', bookType: 'xlsx' }) as Buffer;
}
