// Report time zone (ReqAI TKT-0959, 2026-11-09): every AI CS report can be read
// in GMT+8 (Asia/Manila — the default, the business day) or GMT+7 (same as
// Sentry AI, so the two reports line up). The console sends its choice with
// each admin request (header x-report-tz / query tz); src/admin/api.ts stores it
// for that request only. Only these values are accepted, so reportTz() is safe
// to put into SQL text. Anything else (no header, background jobs, the bot
// itself) stays on Asia/Manila.
import { AsyncLocalStorage } from 'node:async_hooks';

export const REPORT_TZ_DEFAULT = 'Asia/Manila';
export const REPORT_TZ_OPTIONS: Record<string, { tz: string; offsetHours: number }> = {
  'GMT+8': { tz: 'Asia/Manila', offsetHours: 8 },
  'GMT+7': { tz: 'Asia/Bangkok', offsetHours: 7 },
};
const store = new AsyncLocalStorage<{ tz: string; offsetHours: number }>();

/** Called once per admin request; an unknown / missing label keeps the default. */
export function setReportTz(label: string | null | undefined): void {
  // Always set (the default when unknown), so a request never inherits another one's choice.
  store.enterWith(REPORT_TZ_OPTIONS[String(label ?? '').trim().toUpperCase().replace(/\s+/g, '')] ?? REPORT_TZ_OPTIONS['GMT+8']!);
}
export function reportTz(): string { return store.getStore()?.tz ?? REPORT_TZ_DEFAULT; }
export function reportOffsetHours(): number { return store.getStore()?.offsetHours ?? 8; }
/** "+08:00" / "+07:00" — for building a day boundary in JS. */
export function reportOffsetIso(): string { return `+${String(reportOffsetHours()).padStart(2, '0')}:00`; }
/** The report's "today" (YYYY-MM-DD) in the chosen time zone. */
export function reportToday(): string { return new Date(Date.now() + reportOffsetHours() * 3600_000).toISOString().slice(0, 10); }
