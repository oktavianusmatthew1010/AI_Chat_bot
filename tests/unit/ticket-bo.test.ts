import { describe, expect, it } from 'vitest';
import { txnKindFor, suggestTxn, findTxn, nearestDeposit, type BoTxn } from '../../src/admin/ticket-bo.js';

const t = (orderRef: string, status: string, amount: number, minAgo = 0): BoTxn =>
  ({ orderRef, status, amount, requestedAt: new Date(Date.now() - minAgo * 60_000).toISOString(), gateway: 'apollo_pay', provider: 'apollopay', method: 'gcash' });

describe('ticket Transaction ID cross-check (owner 2026-10-20)', () => {
  it('maps query types to the BO list', () => {
    for (const q of ['dp_not_credited', 'dp_slip_verification', 'cancel_deposit']) expect(txnKindFor(q)).toBe('deposit');
    for (const q of ['wd_delay', 'missing_wd', 'pym_wd_pending_invalid_acc', 'pym_wd_pending_exceeds_limit']) expect(txnKindFor(q)).toBe('withdraw');
    for (const q of ['kyc_chg_acc_name', 'duplicated_account', 'birthday_bonus', 'others_for_cs_cbd']) expect(txnKindFor(q)).toBeNull();
  });
  it('suggests the open one for delay / not-credited, the completed one for missing WD, else the newest', () => {
    const rows = [t('A', 'completed', 500), t('B', 'pending', 300), t('C', 'completed', 100)];
    expect(suggestTxn(rows, 'wd_delay')?.orderRef).toBe('B');
    expect(suggestTxn(rows, 'dp_not_credited')?.orderRef).toBe('B');
    expect(suggestTxn(rows, 'missing_wd')?.orderRef).toBe('A');
    expect(suggestTxn(rows, 'cancel_deposit')?.orderRef).toBe('A');
    expect(suggestTxn([], 'wd_delay')).toBeNull();
  });
  it('accepts only an ID that is one of the member\'s BO transactions (case-insensitive)', () => {
    const rows = [t('BAYPHFW123', 'pending', 300)];
    expect(findTxn(rows, ' bayphfw123 ')?.orderRef).toBe('BAYPHFW123');
    expect(findTxn(rows, 'BAYPHFW999')).toBeNull();
  });
  it('no deposit request of the amount: same amount first, else the nearest within 24 h, else none', () => {
    const w = (orderRef: string, amount: number, minAgo: number) => ({ memberId: 'M', status: 'timeout', requestedAt: new Date(Date.now() - minAgo * 60_000).toISOString(), note: null, memo: null, remark: null, rejectReason: null, method: null, orderRef, amount });
    expect(nearestDeposit([w('OLD500', 500, 300), w('NEW300', 300, 10)], 500)?.orderRef).toBe('OLD500');
    expect(nearestDeposit([w('OLD500', 500, 300), w('NEW300', 300, 10)], 777)?.orderRef).toBe('NEW300');
    expect(nearestDeposit([w('X', 300, 60 * 30)], 777)).toBeNull();
  });
});
