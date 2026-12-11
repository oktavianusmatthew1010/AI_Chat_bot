// ReqAI TKT-0665 / TKT-0696: AI tickets carry the member's System Username
// (brand prefix + BO apiIdentifier), the identifier agents search with.
import { describe, it, expect } from 'vitest';
import { systemUsernameOf } from '../../src/adapters/bo/ph.js';
import { wdTicketFields, missingWdTicketFields } from '../../src/pipeline/stages/withdrawal-check.js';
import { dpNotCreditedFields } from '../../src/pipeline/stages/deposit-check.js';

const w = { orderRef: 'WD123', amount: 500, status: 'completed', requestedAt: '2026-11-03T14:00:00Z', provider: null, method: null } as any;

describe('systemUsernameOf', () => {
  it('brand prefix + 12-char apiIdentifier', () => {
    expect(systemUsernameOf('luckp', '94100969F6B1')).toBe('luckp94100969f6b1');
  });
  it('undefined without a prefix or a valid apiIdentifier', () => {
    expect(systemUsernameOf(undefined, '94100969f6b1')).toBeUndefined();
    expect(systemUsernameOf('luckp', 'abc')).toBeUndefined();
  });
});

describe('ticket fields use the System Username', () => {
  it('wd_delay: Member / User ID = System Username, login kept in remarks', () => {
    const f = wdTicketFields({ username: 'mockuser1', systemUsername: 'luckp0123456789ab', brand: 'LUCKPH', w, conversationId: 1 });
    expect(f['Member / User ID']).toBe('luckp0123456789ab');
    expect(String(f.Remarks)).toContain('Username: luckp0123456789ab (login: mockuser1)');
  });
  it('missing_wd and dp_not_credited too', () => {
    const m = missingWdTicketFields({ username: 'mockuser1', systemUsername: 'luckp0123456789ab', brand: 'LUCKPH', w, level: null, conversationId: 1, claimedAmount: 500 });
    expect(m['Member / User ID']).toBe('luckp0123456789ab');
    const d = dpNotCreditedFields({ username: 'mockuser1', systemUsername: 'luckp0123456789ab', brand: 'LUCKPH', d: null, amount: 100, level: null, conversationId: 1, reason: 'no_request', receiptLine: 'GCash 100' });
    expect(d['Member / User ID']).toBe('luckp0123456789ab');
  });
  it('falls back to the login name when the BO could not give it', () => {
    const f = wdTicketFields({ username: 'mockuser1', brand: 'LUCKPH', w, conversationId: 1 });
    expect(f['Member / User ID']).toBe('mockuser1');
    expect(String(f.Remarks)).toContain('Username: mockuser1\n');
  });
  it('a member who typed their System Username: no "(login: …)" duplicate', () => {
    const f = wdTicketFields({ username: 'LUCKP0123456789AB', systemUsername: 'luckp0123456789ab', brand: 'LUCKPH', w, conversationId: 1 });
    expect(String(f.Remarks)).not.toContain('(login:');
  });
});
