// Reply timer states (ReqAI TKT-0907, owner decision 2026-11-06) — pure, unit-tested.
// Own minimal row type: importing ./api pulls the browser fetch typings into the
// server's tsc run via tests/unit/reply-timer.test.ts (it failed there).
export interface ReplyTimerRow { waitingSince?: string | null; agentId: number | null; status: string; endedAt?: string | null; humanEngaged?: boolean }

export type ReplyState = { kind: 'timer'; sec: number; tone: 'green' | 'yellow' | 'red' } | { kind: 'check' } | { kind: 'replied' } | null;
export function replyState(row: ReplyTimerRow, now: number): ReplyState {
  if (row.endedAt || (row.status !== 'human' && row.status !== 'waiting')) return null;
  // A member in "Waiting for human" with nobody assigned yet is waiting too:
  // show the timer (RRFX UAT TC-TKO-002) — but no Check / Replied, nobody owns it.
  if (row.agentId == null) {
    if (row.status !== 'waiting' || !row.waitingSince) return null;
    const sec = Math.max(0, Math.floor((now - new Date(row.waitingSince).getTime()) / 1000));
    return { kind: 'timer', sec, tone: sec >= 45 ? 'red' : sec >= 30 ? 'yellow' : 'green' };
  }
  if (row.waitingSince) {
    const sec = Math.max(0, Math.floor((now - new Date(row.waitingSince).getTime()) / 1000));
    return { kind: 'timer', sec, tone: sec >= 45 ? 'red' : sec >= 30 ? 'yellow' : 'green' };
  }
  return row.humanEngaged ? { kind: 'replied' } : { kind: 'check' };
}
