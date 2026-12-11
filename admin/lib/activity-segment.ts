import { reportOffsetMs } from './report-tz-core';
// Agent activity timeline hover card (TKT-0582, LiveChat reference): each
// status segment shows its time range in the report time zone and how long it lasted,
// e.g. "09:01 am - 10:06 am" / "Not accepting chats: 01h 06m".
// Pure functions so the report and tests format it the same way.

export type ActivitySegmentStatus = 'accepting' | 'not_accepting' | 'off_duty';

export const ACTIVITY_STATUS_LABEL: Record<ActivitySegmentStatus, string> = {
  accepting: 'Accepting chats',
  not_accepting: 'Not accepting chats',
  off_duty: 'Logged out',
};

// "09:01 am" in the report time zone (GMT+8 / GMT+7, no DST — a fixed offset is exact).
export function manilaClock(iso: string): string {
  const d = new Date(new Date(iso).getTime() + reportOffsetMs());
  const h = d.getUTCHours();
  return `${String(h % 12 === 0 ? 12 : h % 12).padStart(2, '0')}:${String(d.getUTCMinutes()).padStart(2, '0')} ${h < 12 ? 'am' : 'pm'}`;
}

// "01h 06m"; under a minute → "45s".
export function segmentDuration(startIso: string, endIso: string): string {
  const s = Math.max(0, Math.round((new Date(endIso).getTime() - new Date(startIso).getTime()) / 1000));
  if (s < 60) return `${s}s`;
  const m = Math.floor(s / 60);
  return `${String(Math.floor(m / 60)).padStart(2, '0')}h ${String(m % 60).padStart(2, '0')}m`;
}

// Not-accepting reasons (TKT-0764 follow-up): the agent's pick, else "Other / auto"
// (no reason, just logged in, missed-chat switch-off) — same split as Reports → Agents.
export const NOT_ACCEPTING_REASONS = [
  { key: 'personal_break', label: 'Personal Break', color: '#f97316' },
  { key: 'scheduled_break', label: 'Scheduled Break', color: '#eab308' },
  { key: 'meeting', label: 'In a Meeting', color: '#8b5cf6' },
  { key: 'other', label: 'Other / auto', color: '#dc2626' },
] as const;
export const reasonKey = (reason: string | null | undefined): string =>
  reason === 'personal_break' || reason === 'scheduled_break' || reason === 'meeting' ? reason : 'other';
const SYSTEM_REASON_LABEL: Record<string, string> = { missed_chat: 'Missed chat (auto)', logged_in: 'Just logged in' };
/** "Not accepting chats · Scheduled Break" — the label for one segment. */
export function segmentLabel(seg: { status: ActivitySegmentStatus; reason?: string | null }): string {
  const base = ACTIVITY_STATUS_LABEL[seg.status] ?? seg.status;
  if (seg.status !== 'not_accepting') return base;
  const k = reasonKey(seg.reason);
  const why = k !== 'other' ? NOT_ACCEPTING_REASONS.find((r) => r.key === k)!.label : seg.reason ? SYSTEM_REASON_LABEL[seg.reason] ?? null : null;
  return why ? `${base} · ${why}` : base;
}
/** Bar colour for one segment. */
export function segmentColor(seg: { status: ActivitySegmentStatus; reason?: string | null }): string {
  if (seg.status === 'accepting') return '#16a34a';
  if (seg.status === 'off_duty') return '#e2e8f0';
  return NOT_ACCEPTING_REASONS.find((r) => r.key === reasonKey(seg.reason))!.color;
}

export function segmentTooltip(seg: { status: ActivitySegmentStatus; reason?: string | null; start: string; end: string }): { range: string; label: string; duration: string } {
  return {
    range: `${manilaClock(seg.start)} - ${manilaClock(seg.end)}`,
    label: segmentLabel(seg),
    duration: segmentDuration(seg.start, seg.end),
  };
}
