// Report time zone — the pure part (no window / fetch): the choice in this
// browser's storage and what follows from it. admin/lib/report-tz.ts re-exports
// it and adds the request header; non-UI helpers (activity-segment) import this
// file so the server type-check never loads browser code.
export type ReportTzLabel = 'GMT+8' | 'GMT+7';
const KEY = 'aics.reportTz';
const IANA: Record<ReportTzLabel, string> = { 'GMT+8': 'Asia/Manila', 'GMT+7': 'Asia/Bangkok' };

export function getReportTz(): ReportTzLabel {
  try { const v = localStorage.getItem(KEY); return v === 'GMT+7' ? 'GMT+7' : 'GMT+8'; } catch { return 'GMT+8'; }
}
export function setReportTzChoice(v: ReportTzLabel): void {
  try { localStorage.setItem(KEY, v); } catch { /* storage blocked — stays GMT+8 */ }
}
/** IANA zone for toLocaleString({ timeZone }). */
export function reportTimeZone(): string { return IANA[getReportTz()]; }
/** The chosen zone's fixed offset (both zones have no DST) — for "today" and CSV times. */
export function reportOffsetMs(): number { return (getReportTz() === 'GMT+7' ? 7 : 8) * 3_600_000; }
/** Today (± days) in the chosen zone, YYYY-MM-DD. */
export function reportToday(offsetDays = 0): string { return new Date(Date.now() + reportOffsetMs() + offsetDays * 86_400_000).toISOString().slice(0, 10); }
/** The label shown on reports: "Manila time (GMT+8)" / "GMT+7 time" (ReqAI TKT-0986). */
export function reportTzText(): string { return getReportTz() === 'GMT+7' ? 'GMT+7 time' : 'Manila time (GMT+8)'; }
/** "&tz=GMT%2B7" for a plain link (downloads) — empty for the default. */
export function reportTzQuery(): string { return getReportTz() === 'GMT+7' ? '&tz=GMT%2B7' : ''; }

