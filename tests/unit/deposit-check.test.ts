import { describe, expect, it } from 'vitest';
import { depositReceiptAmount, matchDeposit, approvedScript, withCreditedAt, creditedAtLabel, DEP_APPROVED_FALLBACK, isPendingDeposit, dpNotCreditedFields, depNoRequestTicketReply, depQrAddedReply, depQrReaskWithTicket, depQrSkippedReply, receiptWallet, receiptGuideIntro } from '../../src/pipeline/stages/deposit-check.js';
import type { Withdrawal } from '../../src/adapters/bo/types.js';

const NOW = Date.parse('2026-10-07T06:00:00Z');
const d = (status: string, amount: number, minAgo: number, orderRef: string): Withdrawal =>
  ({ memberId: 'M', status, requestedAt: new Date(NOW - minAgo * 60_000).toISOString(), note: null, memo: null, remark: null, rejectReason: null, method: 'gcash', orderRef, provider: 'mmpay', amount });

describe('deposit flow (owner 2026-10-07)', () => {
  it('accepts only a payment receipt with an amount, not a "received" screen', () => {
    expect(depositReceiptAmount({ isReceipt: true, amount: '₱1,500.00', direction: 'sent' })).toEqual({ amount: 1500 });
    expect(depositReceiptAmount({ isReceipt: true, amount: '500' })).toEqual({ amount: 500 });
    expect(depositReceiptAmount({ isReceipt: true, amount: 'P100.00', method: 'GCash', direction: 'sent' })).toEqual({ amount: 100 });
    expect(depositReceiptAmount({ isReceipt: true, amount: '500', direction: 'received' })).toHaveProperty('invalid');
    expect(depositReceiptAmount({ isReceipt: false })).toHaveProperty('invalid');
    expect(depositReceiptAmount({ isReceipt: true })).toHaveProperty('invalid');
    expect(depositReceiptAmount(null)).toHaveProperty('invalid');
  });
  it('rejects the GCash Transaction Details (history) screen unless the market bypass is on (owner 2026-10-13)', () => {
    const hist = { isReceipt: true, amount: '2,000.00', direction: 'sent' as const, historyScreen: true };
    expect(depositReceiptAmount(hist)).toHaveProperty('invalid');
    expect(depositReceiptAmount(hist, { allowHistory: true })).toEqual({ amount: 2000 });
    expect(depositReceiptAmount({ ...hist, historyScreen: false })).toEqual({ amount: 2000 });
  });
  it('matches the BO deposit by amount: completed first, else the latest of that amount, 3 days max', () => {
    const list = [d('processing', 300, 5, 'P'), d('completed', 500, 30, 'C'), d('timeout', 700, 60, 'T'), d('completed', 900, 5 * 24 * 60, 'OLD')];
    expect(matchDeposit(list, 500, NOW)).toMatchObject({ approved: true, d: { orderRef: 'C' } });
    expect(matchDeposit(list, 300, NOW)).toMatchObject({ approved: false, d: { orderRef: 'P' } });
    expect(matchDeposit(list, 700, NOW)).toMatchObject({ approved: false, d: { orderRef: 'T' } });
    expect(matchDeposit(list, 900, NOW)).toBeNull();
    expect(matchDeposit(list, 1, NOW)).toBeNull();
    expect(isPendingDeposit('processing')).toBe(true);
    expect(isPendingDeposit('timeout')).toBe(false);
  });
  it('sends only the first paragraph of Codary ALREADY APPROVED', () => {
    expect(approvedScript('Credited now.\n\nWe apologize… system issues.')).toBe('Credited now.');
  });
  it('fills the DP NOT CREDITED ticket like PH CS does', () => {
    const f = dpNotCreditedFields({ username: 'depok01', brand: 'winmaya', d: d('processing', 300, 5, 'WINMAFD1'), amount: 300, level: 'f_10td', group: '10TD', conversationId: 9, channel: 'livechat', reason: 'pending', receiptLine: 'GCash 300' });
    expect(f).toMatchObject({ toDepartment: 'PYM_MYR', Market: 'PHP', 'Query type': 'dp_not_credited', 'Member / User ID': 'depok01', Brand: 'winmaya', 'Transaction ID': 'WINMAFD1', 'Payment Gateway': 'mm_pay', Amount: 300, member_level: 'f_10td' });
    expect(String(f.Remarks)).toMatch(/^Kindly assist in checking, as this deposit hasn't been credited to member\./);
    const g = dpNotCreditedFields({ username: 'x', brand: 'bayph', d: null, amount: 500, level: null, conversationId: 9, reason: 'no_request', receiptLine: 'GCash 500' });
    expect(g['Transaction ID']).toBeNull();
    expect(String(g.Remarks)).toMatch(/Receipt and QR code attached/);
  });
});

// Owner 2026-10-13: "no deposit request" → ticket right away with the receipt.
// Owner 2026-10-27 (#73146): no QR ask once the ticket is raised.
it('no-request reply drops the QR ask and carries the ticket number', () => {
  const t = depNoRequestTicketReply('en', 'We apologize, no deposit request was made at that time.\n\nTo assist you better, could you please provide a screenshot of the QR code?', 'TK123');
  expect(t).not.toMatch(/QR/);
  expect(t).toMatch(/no deposit request was made at that time\.\n\nWe have forwarded your deposit to our payment team for checking\. 🙏\n\nHere is the ticket number for your concern: TK123/);
  const tl = depNoRequestTicketReply('tl', 'Paumanhin po, wala pong deposit request.\n\nMaaari po bang magpadala ng screenshot ng QR code?', 'TK9');
  expect(tl).not.toMatch(/QR/);
  expect(tl).toContain('Narito po ang ticket number para sa inyong concern: TK9');
});

it('QR follow-ups name the ticket (added / re-ask / skipped)', () => {
  for (const f of [depQrAddedReply, depQrReaskWithTicket, depQrSkippedReply]) {
    expect(f('en', 'TK55')).toContain('TK55');
    expect(f('tl', 'TK55')).toContain('TK55');
  }
});

it('ticket raised with the receipt only says so in Remarks (no QR mention); after a QR keeps the old wording', () => {
  const base = { username: 'cairn', brand: 'bayph', d: null, amount: 400, level: null, conversationId: 1, reason: 'no_request' as const, receiptLine: 'GCash 400' };
  expect(String(dpNotCreditedFields({ ...base, qrAttached: false }).Remarks)).toContain('Receipt attached.');
  expect(String(dpNotCreditedFields({ ...base, qrAttached: false }).Remarks)).not.toMatch(/QR/);
  expect(String(dpNotCreditedFields(base).Remarks)).toContain('Receipt and QR code attached.');
});

// QA 2026-10-14: a GCash receipt got the PayMaya guide too.
describe('receiptWallet / receiptGuideIntro — only the member\'s wallet guide', () => {
  it('method decides', () => {
    expect(receiptWallet('GCash')).toBe('GCASH');
    expect(receiptWallet('Maya')).toBe('PAYMAYA');
    expect(receiptWallet('PayMaya', 'App: GCash')).toBe('PAYMAYA');
  });
  it('method names neither → the description decides', () => {
    expect(receiptWallet('Bancnet', 'App: GCash. Screen title: "Transaction Details"')).toBe('GCASH');
    expect(receiptWallet(undefined, 'Maya receipt, Sent money -₱1,030.90')).toBe('PAYMAYA');
  });
  it('unknown or both → null (both guides)', () => {
    expect(receiptWallet('Bank Transfer', 'a bank receipt')).toBeNull();
    expect(receiptWallet(undefined, 'GCash or Maya')).toBeNull();
  });
  it('"Transaction Details" history screen naming no app → GCash; Maya still wins', () => {
    expect(receiptWallet('Bancnet P2M', 'Payment to Bancnet P2M Send', { historyScreen: true })).toBe('GCASH');
    expect(receiptWallet('Maya', undefined, { historyScreen: true })).toBe('PAYMAYA');
  });
  it('intro names only the wallet when known', () => {
    expect(receiptGuideIntro('wrong_screen', 'en', 'GCASH')).toMatch(/GCash Inbox/);
    expect(receiptGuideIntro('wrong_screen', 'en', 'GCASH')).not.toMatch(/Maya/);
    expect(receiptGuideIntro('invalid', 'tl', 'PAYMAYA')).toMatch(/PayMaya app/);
    expect(receiptGuideIntro('invalid', 'tl', 'PAYMAYA')).not.toMatch(/GCash/);
    expect(receiptGuideIntro('invalid', 'en', null)).toMatch(/GCash or PayMaya/);
  });
});

describe('ALREADY APPROVED reply carries the credited date and time (owner 2026-10-16)', () => {
  const at = '2026-10-16T02:29:41.000Z'; // 10:29 AM Manila
  it('formats in the market time zone', () => {
    expect(creditedAtLabel(at, 'Asia/Manila')).toBe('October 16, 2026 at 10:29AM');
    expect(creditedAtLabel('2026-10-16T09:05:00Z', 'Asia/Manila')).toBe('October 16, 2026 at 5:05PM');
    expect(creditedAtLabel('', 'Asia/Manila')).toBeNull();
  });
  it('English: the owner\'s exact sentence (Codary script without a final period)', () => {
    const codary = 'Thank you for your kind patience. Your deposit transaction has now been successfully credited to your account. We hope you enjoy your gaming experience and wish you the best of luck with your bets';
    expect(withCreditedAt(codary, 'en', at, 'Asia/Manila')).toBe(
      'Thank you for your kind patience. Your deposit transaction has now been successfully credited to your account as of October 16, 2026 at 10:29AM. We hope you enjoy your gaming experience and wish you the best of luck with your bets.');
  });
  it('Tagalog gets the date too', () => {
    expect(withCreditedAt(DEP_APPROVED_FALLBACK.tl!, 'tl', at, 'Asia/Manila')).toContain('na-credit sa inyong account noong October 16, 2026, 10:29AM.');
  });
  it('a Codary script without the phrase falls back to our text, so the date is never dropped; no time → unchanged', () => {
    expect(withCreditedAt('Your deposit is in!', 'en', at, 'Asia/Manila')).toContain('as of October 16, 2026 at 10:29AM');
    expect(withCreditedAt('Your deposit is in!', 'en', '', 'Asia/Manila')).toBe('Your deposit is in!');
  });
});

it('"I can\'t deposit" (cannot MAKE one) → screenshot ask; not-credited / how-to / crypto are not', async () => {
  const { isCantDeposit, CANT_DEPOSIT_SCREENSHOT_ASK } = await import('../../src/pipeline/stages/deposit-check.js');
  for (const t of ["I can't deposit", 'i cant deposit', 'I cannot deposit', 'unable to deposit', 'I can’t make a deposit', 'deposit not working', 'my deposit failed', 'deposit keeps failing', 'hindi ako makapag deposit', 'di po makadeposit', 'hindi ma-deposit', 'ayaw mag deposit', 'cannot deposit po', 'I am having trouble with deposit'])
    expect(isCantDeposit(t), t).toBe(true);
  for (const t of ['I made a deposit but it has not been credited to my account', 'deposit not credited', 'hindi pumasok ang deposit ko', 'how to deposit?', "can't deposit with crypto?", 'can I deposit with USDT', 'what is the minimum deposit', 'I can not withdraw', 'deposit', '', 'I deposited 500 but I can\'t see it in my balance'])
    expect(isCantDeposit(t), t).toBe(false);
  expect(CANT_DEPOSIT_SCREENSHOT_ASK.en).toBe('In order to assist you more effectively, may I kindly request that you provide a screenshot of the issue you are encountering?');
});

it('bare method answers and the method question', async () => {
  const { isBareMethodAnswer, isMethodQuestion } = await import('../../src/pipeline/stages/deposit-check.js');
  for (const t of ['GCASH', 'gcash', 'Gcash po', 'paymaya', 'Pay Maya', 'maya!', 'G-Cash']) expect(isBareMethodAnswer(t), t).toBe(true);
  for (const t of ['gcash 500', 'i used gcash yesterday', 'bank', '']) expect(isBareMethodAnswer(t), t).toBe(false);
  expect(isMethodQuestion('To better assist you, may I know which Deposit method you would like to use? GCash or Paymaya?')).toBe(true);
  expect(isMethodQuestion('Upang mas matulungan po namin kayo, maaari ko po bang malaman kung aling Deposit method ang nais ninyong gamitin? GCash o PayMaya?')).toBe(true);
});

it('complete-looking messages (short merge wait) vs fragments (full wait)', async () => {
  const { looksCompleteMessage } = await import('../../src/pipeline/index.js');
  for (const t of ['how to withdraw', 'I made a deposit but it has not been credited to my account.', 'any update?', 'ok.', 'my withdrawal is delayed', 'hindi pumasok ang deposit ko po', 'wala pa deposit ko']) expect(looksCompleteMessage(t), t).toBe(true);
  for (const t of ['hello', 'i want to', 'withdraw 500', 'my deposit and', 'gcash', 'deposit ko kasi', '?']) expect(looksCompleteMessage(t), t).toBe(false);
});
