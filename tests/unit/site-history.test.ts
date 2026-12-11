import { describe, expect, it } from 'vitest';
import { parseSiteHistory } from '../../src/pipeline/stages/vision.js';
import { isCompletedStatus, pickSiteHistoryRow, siteHistoryCompletedReply } from '../../src/pipeline/stages/deposit-check.js';

describe('site Transaction History "Completed" (owner 2026-10-20)', () => {
  const rows = parseSiteHistory('```json\n{"isSiteHistory": true, "rows": [{"type":"deposit","status":"Completed","amount":"94.00","datetime":"19-10-2026 21:59"},{"type":"withdraw","status":"Processing","amount":500,"datetime":"18-10-2026 10:00"}]}\n```');
  it('reads the deposit / withdraw rows', () => {
    expect(rows.isSiteHistory).toBe(true);
    expect(rows.rows).toEqual([
      { type: 'deposit', status: 'Completed', amount: 94, datetime: '19-10-2026 21:59' },
      { type: 'withdraw', status: 'Processing', amount: 500, datetime: '18-10-2026 10:00' },
    ]);
  });
  it('picks the named type, else the newest row; named type absent → none', () => {
    expect(pickSiteHistoryRow(rows.rows)?.type).toBe('deposit');
    expect(pickSiteHistoryRow(rows.rows, 'withdraw')?.status).toBe('Processing');
    expect(pickSiteHistoryRow(rows.rows.filter((r) => r.type === 'deposit'), 'withdraw')).toBeNull();
  });
  it('only Completed-like statuses count', () => {
    for (const s of ['Completed', 'complete', 'Success', 'Successful', 'Approved']) expect(isCompletedStatus(s)).toBe(true);
    for (const s of ['Processing', 'Pending', 'Timeout', 'Failed', 'Rejected']) expect(isCompletedStatus(s)).toBe(false);
  });
  it('replies with the amount and time from the screenshot', () => {
    expect(siteHistoryCompletedReply('en', { type: 'deposit', amount: 94, datetime: '19-10-2026 21:59' })).toContain('Your deposit of ₱94.00 on 19-10-2026 21:59 shows "Completed"');
    expect(siteHistoryCompletedReply('tl', { type: 'withdraw', amount: 1000, datetime: null })).toContain('withdrawal na ₱1,000.00');
  });
});
