import { describe, expect, it } from 'vitest';
import { isUnpaidQrInvoice, receiptPaidAt } from '../../src/pipeline/stages/receipt.js';
import { matchDeposit, nonReceiptScreen, RECEIPT_GUIDE_SENT_RE, DEP_RECEIPT_WRONG_SCREEN_INTRO } from '../../src/pipeline/stages/deposit-check.js';
import { asksWithdrawalReceipt } from '../../src/pipeline/stages/conversation.js';

describe('TKT-0637 — the unpaid QR / invoice page is not a receipt', () => {
  const qr = 'This is a payment QR/invoice screen. It shows Transaction ID ZF0000000000 and Amount: PHP 150; it says “Use your Bank or e-Wallet\'s App to scan QR code” and “Please pay this invoice only once”.';
  it('detected and named', () => {
    expect(isUnpaidQrInvoice(qr)).toBe(true);
    expect(nonReceiptScreen(qr).en).toMatch(/QR payment page/);
  });
  it('a paid receipt is never matched', () => {
    expect(isUnpaidQrInvoice('GCash Inbox: Successful Payment via QR, P700.00 paid to QA Merchant, Ref. No. 1000000001')).toBe(false);
  });
});

describe('TKT-0643 — the receipt time picks the BO deposit', () => {
  const now = Date.parse('2026-10-29T03:00:00Z');
  it('reads GCash and Maya times as Manila time', () => {
    expect(receiptPaidAt('Successful Payment … 10-29-26 06:04:09 AM', now)).toBe('2026-10-28T22:04:00.000Z');
    expect(receiptPaidAt('Maya receipt Oct 29, 2026, 6:04 AM', now)).toBe('2026-10-28T22:04:00.000Z');
    expect(receiptPaidAt('no time here', now)).toBeNull();
    expect(receiptPaidAt('10-01-26 06:04:09 AM', now)).toBeNull(); // older than 7 days
  });
  it('an approved deposit hours away never matches; the one near the receipt does', () => {
    const d = (status: string, iso: string) => ({ memberId: 'M', status, requestedAt: iso, note: null, memo: null, remark: null, rejectReason: null, method: 'gcash', orderRef: iso, provider: 'x', amount: 100 });
    const list = [d('completed', '2026-10-28T13:57:00Z'), d('processing', '2026-10-28T22:08:00Z')];
    const hit = matchDeposit(list as never, 100, now, '2026-10-28T22:04:00.000Z');
    expect(hit?.approved).toBe(false);
    expect(hit?.d.requestedAt).toBe('2026-10-28T22:08:00Z');
    expect(matchDeposit([list[0]] as never, 100, now, '2026-10-28T22:04:00.000Z')).toBeNull();
    expect(matchDeposit([list[0]] as never, 100, now)?.approved).toBe(true); // no time read → amount only, as before
  });
});

describe('TKT-0639 — our receipt guide is recognised before the reminder', () => {
  it('the wrong-screen intro counts as the guide', () => { expect(RECEIPT_GUIDE_SENT_RE.test(DEP_RECEIPT_WRONG_SCREEN_INTRO.en!)).toBe(true); expect(RECEIPT_GUIDE_SENT_RE.test(DEP_RECEIPT_WRONG_SCREEN_INTRO.tl!)).toBe(true); });
});

describe('TKT-0622 — a payout / withdrawal receipt request', () => {
  it('detected', () => {
    for (const t of ['Kailangan ko po makuha ang resibo sa pay out', 'Pwedi po ba makahinge ng resibo ng withdraw ko', 'Can I request a transaction receipt of my last withdrawal']) expect(asksWithdrawalReceipt(t), t).toBe(true);
  });
  it('a deposit receipt is not', () => {
    for (const t of ['saan makikita ang resibo ng deposit', 'how to get gcash receipt for cash in', 'resibo']) expect(asksWithdrawalReceipt(t), t).toBe(false);
  });
});
