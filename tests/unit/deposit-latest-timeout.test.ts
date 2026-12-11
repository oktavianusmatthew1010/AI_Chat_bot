import { describe, it, expect } from 'vitest';
import { latestOpenDeposit, depBoTimeoutReply, isTimeoutDeposit } from '../../src/pipeline/stages/deposit-check.js';

const now = Date.parse('2026-10-21T12:30:00Z');
const row = (amount: number, status: string, minsAgo: number, orderRef: string) => ({ memberId: 'M', amount, status, requestedAt: new Date(now - minsAgo * 60_000).toISOString(), orderRef, method: 'maya-business', note: null, memo: null, remark: null, rejectReason: null }) as never;

describe('latest request fallback (owner 2026-10-21, #52160)', () => {
  it('receipt ₱49.99, latest request ₱50 Timeout → that request', () => {
    const list = [row(50, 'timeout', 70, 'T3'), row(50, 'timeout', 160, 'T2'), row(100, 'completed', 200, 'C1')];
    expect((latestOpenDeposit(list, 49.99, now) as any).orderRef).toBe('T3');
  });
  it('a timeout is taken whatever its amount', () => {
    expect((latestOpenDeposit([row(500, 'timeout', 10, 'T')], 120, now) as any).orderRef).toBe('T');
  });
  it('processing only within ₱1 of the receipt', () => {
    expect(latestOpenDeposit([row(300, 'processing', 10, 'P')], 149.99, now)).toBeNull();
    expect((latestOpenDeposit([row(50, 'processing', 10, 'P')], 49.99, now) as any).orderRef).toBe('P');
  });
  it('never a completed latest request, nor one older than 24 h', () => {
    expect(latestOpenDeposit([row(50, 'completed', 5, 'C')], 49.99, now)).toBeNull();
    expect(latestOpenDeposit([row(50, 'timeout', 25 * 60, 'T')], 49.99, now)).toBeNull();
  });
  it('timeout reply names the amount and time, EN + TL', () => {
    const en = depBoTimeoutReply('en', 50, '2026-10-21T11:19:55Z', 'Asia/Manila');
    expect(en).toContain('₱50.00');
    expect(en).toContain('Oct 21, 7:19 PM');
    expect(en).toContain('"Timeout"');
    expect(depBoTimeoutReply('tl', 50, '2026-10-21T11:19:55Z', 'Asia/Manila')).toContain('naka-"Timeout"');
    expect(isTimeoutDeposit('timeout')).toBe(true);
    expect(isTimeoutDeposit('completed')).toBe(false);
  });
});
