// ReqAI TKT-0907: reply timer states — green < 30 s, yellow 30–44 s, red ≥ 45 s; Check / Replied.
import { describe, it, expect } from 'vitest';
import { replyState } from '../../admin/lib/reply-timer.js';

const now = Date.parse('2026-11-06T12:00:00Z');
const at = (s: number) => new Date(now - s * 1000).toISOString();
const row = (o: Record<string, unknown>) => ({ waitingSince: null, agentId: 7, status: 'human', endedAt: null, humanEngaged: true, ...o }) as never;

describe('reply timer', () => {
  it('colours by seconds waiting', () => {
    expect(replyState(row({ waitingSince: at(29) }), now)).toEqual({ kind: 'timer', sec: 29, tone: 'green' });
    expect(replyState(row({ waitingSince: at(30) }), now)).toMatchObject({ tone: 'yellow' });
    expect(replyState(row({ waitingSince: at(44) }), now)).toMatchObject({ tone: 'yellow' });
    expect(replyState(row({ waitingSince: at(45) }), now)).toMatchObject({ tone: 'red' });
  });
  it('Check before any agent message, Replied after; none for bot-only or ended chats', () => {
    expect(replyState(row({ humanEngaged: false }), now)).toEqual({ kind: 'check' });
    expect(replyState(row({}), now)).toEqual({ kind: 'replied' });
    expect(replyState(row({ agentId: null, waitingSince: at(50) }), now)).toBeNull(); // 'human' without an agent
    // RRFX TC-TKO-002: unassigned but waiting for a human → the timer runs; no Check without an owner.
    expect(replyState(row({ agentId: null, status: 'waiting', waitingSince: at(16) }), now)).toEqual({ kind: 'timer', sec: 16, tone: 'green' });
    expect(replyState(row({ agentId: null, status: 'waiting', humanEngaged: false }), now)).toBeNull();
    expect(replyState(row({ status: 'chatbot', waitingSince: at(50) }), now)).toBeNull();
    expect(replyState(row({ endedAt: at(1), waitingSince: at(50) }), now)).toBeNull();
  });
});
