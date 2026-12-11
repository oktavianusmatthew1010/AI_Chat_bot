// Agent FRT and silent gaps for the chat view (owner request 2026-10-15).
//
// FRT (first response time): from the bot's handoff to the CS agent's first
// message, in seconds — from millisecond timestamps, rounded, the same as the
// Chat response times report (owner 2026-10-23, #59442: whole-second stamps
// showed 4 s here and 5 s in the report for a 4.5 s wait). Each handoff that comes after the last agent message
// starts the clock (the earliest one counts — the member has waited since
// then); the next agent message stops it. Time spent with the chatbot before
// the handoff is never counted. Over the target (default 10 s) = a violation.
//
// Silent gap: after the first handoff, any stretch of at least the gap
// threshold (default 60 s) with no message from anyone — between two
// messages, or between the last message and the chat ending.
// Pure functions so the console and tests compute it the same way.

export interface FrtMsg { role: string; whenIso: string; authorName?: string | null }
export interface FrtMark { msgIndex: number; sec: number; over: boolean; handoffIso: string }
export interface GapMark { beforeIndex: number; sec: number; afterRole: string }

const ms = (iso: string | null | undefined): number => (iso ? new Date(iso).getTime() : NaN);

// Missed-chat handover (owner 2026-10-21): the agent didn't reply in time and
// the chat went to another agent → the FRT restarts at 0 from that moment for
// the new agent (resetIsos; the latest one before the reply wins).
export function agentFrt(messages: FrtMsg[], handoffIsos: string[], targetSec: number, resetIsos: string[] = []): FrtMark[] {
  const hs = handoffIsos.map(ms).filter(Number.isFinite).sort((a, b) => a - b);
  const rs = resetIsos.map(ms).filter(Number.isFinite).sort((a, b) => a - b);
  const out: FrtMark[] = [];
  let lastAgent = -Infinity;
  messages.forEach((m, i) => {
    if (m.role !== 'agent') return;
    const t = ms(m.whenIso);
    if (!Number.isFinite(t)) return;
    const first = hs.find((h) => h > lastAgent && h <= t + 999); // same-second stamps count
    const reset = [...rs].reverse().find((r) => r > lastAgent && r <= t + 999);
    const start = first != null && reset != null ? Math.max(first, reset) : first;
    if (start != null) {
      // Whole clock seconds, as the times show (ReqAI TKT-0660: 13:04:42 → 13:04:52
      // is 10 s; 10.8 s rounded to 11).
      const sec = Math.max(0, Math.floor(t / 1000) - Math.floor(start / 1000));
      out.push({ msgIndex: i, sec, over: sec > targetSec, handoffIso: new Date(start).toISOString() });
    }
    lastAgent = t;
  });
  return out;
}

export function silentGaps(messages: FrtMsg[], handoffIsos: string[], endIso: string | null | undefined, gapSec: number): GapMark[] {
  const first = Math.min(...handoffIsos.map(ms).filter(Number.isFinite));
  if (!Number.isFinite(first)) return [];
  const out: GapMark[] = [];
  for (let i = 1; i <= messages.length; i++) {
    const prev = ms(messages[i - 1]!.whenIso);
    const next = i < messages.length ? ms(messages[i]!.whenIso) : ms(endIso);
    if (!Number.isFinite(prev) || !Number.isFinite(next)) continue;
    const from = Math.max(prev, first);
    const sec = Math.round((next - from) / 1000);
    if (next > first && sec >= gapSec) out.push({ beforeIndex: i, sec, afterRole: i < messages.length ? messages[i]!.role : 'end' });
  }
  return out;
}

/** "8s", "1m 05s", "1h 02m". */
export function fmtDur(sec: number): string {
  if (sec < 60) return `${sec}s`;
  if (sec < 3600) return `${Math.floor(sec / 60)}m ${String(sec % 60).padStart(2, '0')}s`;
  return `${Math.floor(sec / 3600)}h ${String(Math.floor((sec % 3600) / 60)).padStart(2, '0')}m`;
}
