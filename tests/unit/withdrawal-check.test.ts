import { describe, expect, it } from 'vitest';
import { classifyWithdrawal, cleanWdScript } from '../../src/pipeline/stages/withdrawal-check.js';
import type { Withdrawal } from '../../src/adapters/bo/types.js';

const NOW = Date.parse('2026-10-06T06:00:00Z');
const w = (status: string, minAgo: number, note: string | null, memo: string | null = null, remark: string | null = null): Withdrawal =>
  ({ memberId: 'M', status, requestedAt: new Date(NOW - minAgo * 60_000).toISOString(), note, memo, remark, rejectReason: null, method: 'gcash' });

// The note texts are the real BO ones (all 13 PH brands, 2026-10-06).
describe('classifyWithdrawal', () => {
  it('pending, no note → delay', () => expect(classifyWithdrawal([w('pending', 5, null)], NOW).outcome).toBe('delay'));
  it('pending for > 24 h → other (human)', () => expect(classifyWithdrawal([w('pending', 25 * 60, null)], NOW).outcome).toBe('other'));
  it.each([
    ['Member bank limit', null], ['Member account exceed limit', null], [null, 'Limitasyon ng miyembrong bangko'],
    ['Rejected in Apollo resubmit to RM pay / Member bank limit', null], [null, 'Lumampas ang account sa limitasyon'],
  ])('cancelled %s / %s → bank_limit', (note, memo) => expect(classifyWithdrawal([w('cancelled', 30, note, memo)], NOW).outcome).toBe('bank_limit'));
  it.each([
    ['Invalid Bank account detail', null], ['Invalid bank account detail', null], ['member bank detail invalid', null],
    [null, 'Mali ang bank account info ni member'], [null, 'Hindi wastong detalye ng bank account'],
    ['Rejected in MM resubmit to RM / Invalid Bank account detail', null],
  ])('cancelled %s / %s → invalid', (note, memo) => expect(classifyWithdrawal([w('cancelled', 30, note, memo)], NOW).outcome).toBe('invalid'));
  it.each([
    'The withdrawal has been rejected because the PG response timeout, Kindly resubmit your withdrawal request again.',
    'All channel gcash under Maintenance', 'This withdrawal is canceled because all PG are under maintenance.',
    'The withdrawal has been rejected because the PG is currently unavailable at the moment.',
  ])('cancelled "%s" → resubmit (human)', (note) => expect(classifyWithdrawal([w('cancelled', 30, note)], NOW).outcome).toBe('resubmit'));
  it('provider retry (new withdrawal generated) → still being processed', () =>
    expect(classifyWithdrawal([w('cancelled', 10, 'Rejected in MM Pay resubmit to ApolloPay', null, 'New withdrawal BAYPHFW1 is generated to retry')], NOW).outcome).toBe('delay'));
  it('the newest withdrawal decides (a newer pending retry wins over the cancelled one)', () =>
    expect(classifyWithdrawal([w('cancelled', 40, 'Rejected in Apollo resubmit to RM'), w('pending', 2, null)], NOW).outcome).toBe('delay'));
  it('completed → completed (human)', () => expect(classifyWithdrawal([w('completed', 60, null)], NOW).outcome).toBe('completed'));
  it('nothing in the last 3 days → none', () => expect(classifyWithdrawal([w('pending', 4 * 24 * 60, null)], NOW).outcome).toBe('none'));
  it('no withdrawals → none', () => expect(classifyWithdrawal([], NOW).outcome).toBe('none'));
  it('unknown cancel note → other', () => expect(classifyWithdrawal([w('cancelled', 30, 'duplicate request')], NOW).outcome).toBe('other'));
});

describe('cleanWdScript', () => {
  it('keeps only the answer of Codary\'s delay script', () => {
    const codary = 'Thank you for your kind patience. Your withdrawal transaction is currently being processed and normally requires up to 10 minutes to complete. We kindly ask that you wait within the stated timeframe.\n\nnumber extra miles\n\nAnd here is the ticket number related to your concern: [XXXXXXXX]\n\nThis serves as a reference.';
    expect(cleanWdScript(codary)).toBe('Thank you for your kind patience. Your withdrawal transaction is currently being processed and normally requires up to 10 minutes to complete. We kindly ask that you wait within the stated timeframe.');
  });
  it('leaves a clean script untouched', () => expect(cleanWdScript('A\n\nB?')).toBe('A\n\nB?'));
});

describe('provider retry with the same request time (live 2026-10-06)', () => {
  it('follows the cancelled retry to the generated withdrawal (completed)', () => {
    const t = new Date(NOW - 1933 * 60_000).toISOString();
    const cancelled: Withdrawal = { memberId: 'M', status: 'cancelled', requestedAt: t, note: 'Rejected in MM Pay resubmit to ApolloPay', memo: null, remark: 'New withdrawal BAYPHFW1 is generated to retry', rejectReason: null, method: 'gcash' };
    const generated: Withdrawal = { ...cancelled, status: 'completed', note: null, remark: 'Approved 92ec.' };
    expect(classifyWithdrawal([cancelled, generated], NOW).outcome).toBe('completed');
  });
  it('a generated retry that is itself bank-limited → bank_limit', () => {
    const t = new Date(NOW - 30 * 60_000).toISOString();
    const cancelled: Withdrawal = { memberId: 'M', status: 'cancelled', requestedAt: t, note: 'Rejected in Apollo resubmit to RM pay', memo: null, remark: 'New withdrawal BAYPHFW2 is generated to retry', rejectReason: null, method: 'gcash' };
    const generated: Withdrawal = { ...cancelled, note: 'Member bank limit', memo: 'Limitasyon ng miyembrong bangko', remark: null };
    expect(classifyWithdrawal([cancelled, generated], NOW).outcome).toBe('bank_limit');
  });
});

import { wdDelayReply, wdTicketFields, ticketBrand, ticketGateway } from '../../src/pipeline/stages/withdrawal-check.js';
describe('WD delay ticket (owner update 2026-10-06)', () => {
  it('pending + ticket: the owner\'s escalated wording with the ticket number (2026-10-15)', () => {
    expect(wdDelayReply('en', 'TK2610060001')).toBe(
      'Thank you for your patience. I sincerely apologize for the inconvenience regarding your withdrawal process. I have escalated your request to our relevant team to expedite the processing.\n\n'
      + 'And here is the ticket number related to your concern: TK2610060001\n\n'
      + 'This serves as a reference to help you easily follow up with us regarding your issue. Thank you for your understanding.');
    expect(wdDelayReply('tl', 'TK1')).toMatch(/Na-escalate[\s\S]*ticket number para sa inyong concern: TK1/);
  });
  it('pending without a ticket keeps "10–30 minutes" and never claims an escalation', () => {
    const en = wdDelayReply('en', null);
    expect(en).toMatch(/10–30 minutes/); expect(en).not.toMatch(/ticket|escalated/i);
  });
  it('ticket brand: PH brands map, C9 has none', () => {
    expect(ticketBrand('BayPH')).toBe('bayph'); expect(ticketBrand('Acemaya')).toBe('acemaya');
    expect(ticketBrand('C9')).toBeNull(); expect(ticketBrand(null)).toBeNull();
  });
  it('gateway: confirmed values only', () => {
    expect(ticketGateway('apollopay')).toBe('apollo_pay'); expect(ticketGateway('jayapay-ph')).toBe('jayapay');
    expect(ticketGateway('dpp-ph')).toBeNull();
  });
  it('fields: PH CS shape to PAYMENT MYR/PHP/PKR (toDepartment PYM_MYR, no label duplicate)', () => {
    const f = wdTicketFields({ username: 'okta22', brand: 'bayph', conversationId: 9, channel: 'livechat',
      w: { memberId: 'M', status: 'pending', requestedAt: '2026-10-06T04:00:00Z', note: null, memo: null, remark: null, rejectReason: null, method: 'gcash', orderRef: 'BAYPHFW1', provider: 'apollopay', amount: 500 } });
    expect(f).toMatchObject({ toDepartment: 'PYM_MYR', Market: 'PHP', 'Query type': 'wd_delay', 'Member / User ID': 'okta22', Brand: 'bayph', 'Transaction ID': 'BAYPHFW1', 'Payment Gateway': 'apollo_pay', Amount: 500 });
    expect(String(f.Remarks)).toMatch(/Requested: 2026-10-06 12:00 \(Manila\)/);
    expect(f).not.toHaveProperty('Department');
  });
});

import { txAgentSummary } from '../../src/pipeline/stages/withdrawal-check.js';
describe('txAgentSummary (deposits + withdrawals for the agent)', () => {
  it('lists latest deposits and withdrawals with status, age, amount and ref', () => {
    const now = Date.parse('2026-10-06T06:00:00Z');
    const t = (status: string, min: number, ref: string, note: string | null = null): Withdrawal => ({ memberId: 'M', status, requestedAt: new Date(now - min * 60_000).toISOString(), note, memo: null, remark: null, rejectReason: null, method: 'gcash', orderRef: ref, provider: 'apollopay', amount: 500 });
    const s = txAgentSummary({ username: 'cairn', brand: 'BayPH', now, deposits: [t('timeout', 25, 'BAYPHFD1')], withdrawals: [t('cancelled', 90, 'BAYPHFW1', 'Member bank limit')] });
    expect(s).toMatch(/"cairn" \(BAYPH\): member found/);
    expect(s).toMatch(/Latest deposits:\n  - timeout 25 min ago · gcash · ₱500 · BAYPHFD1/);
    expect(s).toMatch(/Latest withdrawals:\n  - cancelled 2 h ago .* note: Member bank limit/);
    expect(txAgentSummary({ username: 'x', brand: null, deposits: [], withdrawals: [] })).toMatch(/Latest deposits: none on record/);
  });
});

describe('owner flow: every verified WD delay gets a ticket (2026-10-06)', () => {
  it('forwarded wording never claims "being processed"', () => {
    const f = wdDelayReply('en', 'TK9', 'forwarded');
    expect(f).toMatch(/forwarded your withdrawal concern to our payment team[\s\S]*10–30 minutes[\s\S]*TK9/);
    expect(f).not.toMatch(/being processed/);
    expect(wdDelayReply('tl', 'TK9', 'forwarded')).toMatch(/Naipasa[\s\S]*10–30 minuto[\s\S]*TK9/);
  });
  it('ticket without a withdrawal record: Member ID = username, no transaction id, BO note in remarks', () => {
    const f = wdTicketFields({ username: 'cairn', brand: 'bayph', w: null, conversationId: 7, boNote: 'no withdrawal on record' });
    expect(f).toMatchObject({ 'Member / User ID': 'cairn', Brand: 'bayph', 'Query type': 'wd_delay', Market: 'PHP', 'Transaction ID': null });
    expect(String(f.Remarks)).toMatch(/no withdrawal of theirs is on record[\s\S]*BO check: no withdrawal on record/);
  });
});

import { pickUsernameClaim, isTopicPhrase } from '../../src/pipeline/stages/withdrawal-check.js';
describe('username claim sanity (#33548: "wd delay" was taken as a username)', () => {
  it.each([
    [{ fullName: 'wd delay' }], [{ username: 'wd' }], [{ fullName: 'WD Delay', username: 'wd' }], [{ fullName: 'my withdrawal is delayed' }],
    [{ fullName: 'hindi pa pumasok' }], [{ username: 'pending' }], [{ fullName: 'deposit not credited' }], [{}],
  ])('%j → no username (ask for it)', (c) => expect(pickUsernameClaim(c as any)).toBeUndefined());
  it.each([
    [{ username: 'cairn' }, 'cairn'], [{ fullName: 'cairn' }, 'cairn'], [{ fullName: 'cairn ai' }, 'cairn ai'], [{ username: '@okta22' }, 'okta22'],
    [{ email: 'oxientsoft@gmail.com' }, 'oxientsoft@gmail.com'], [{ username: 'wd', fullName: 'juan123' }, 'juan123'],
  ])('%j → %s', (c, want) => expect(pickUsernameClaim(c as any)).toBe(want));
  it('topic phrase', () => { expect(isTopicPhrase('WD delay!')).toBe(true); expect(isTopicPhrase('cairn')).toBe(false); });
});

describe('phone number as the username (owner 2026-10-14)', () => {
  it('the number as typed first, then the extracted digits', async () => {
    const { phoneUsernameCandidates } = await import('../../src/pipeline/stages/withdrawal-check.js');
    expect(phoneUsernameCandidates('09368440227', '09368440227 eto po')).toEqual(['09368440227']);
    expect(phoneUsernameCandidates('+639368440227', 'Number po username ko ito 09368440227')).toEqual(['09368440227', '639368440227']);
    expect(phoneUsernameCandidates('09368440227', 'username 0936 844 0227')).toEqual(['09368440227']);
    expect(phoneUsernameCandidates(undefined, '09368440227')).toEqual([]);
    expect(phoneUsernameCandidates('123', '123')).toEqual([]);
  });
});

describe('Missing WD (owner flow 2026-10-07)', () => {
  it('parses the amount the member typed', async () => {
    const { parseWdAmount } = await import('../../src/pipeline/stages/withdrawal-check.js');
    expect(parseWdAmount('500')).toBe(500);
    expect(parseWdAmount('₱1,000')).toBe(1000);
    expect(parseWdAmount('php 1500.50 po')).toBe(1500.5);
    expect(parseWdAmount('1k')).toBe(1000);
    expect(parseWdAmount('500 pesos')).toBe(500);
    expect(parseWdAmount('yung 2,500 ko po')).toBe(2500);
    expect(parseWdAmount('cairn123')).toBeNull();
    // Currency glued to the number, as receipts read it (2026-10-16).
    expect(parseWdAmount('P100.00')).toBe(100);
    expect(parseWdAmount('PHP1,500')).toBe(1500);
    expect(parseWdAmount('P5.00')).toBe(5);
    expect(parseWdAmount('cairnp100')).toBeNull();
    expect(parseWdAmount('p2p transfer 500')).toBe(500);
    expect(parseWdAmount('09171234567')).toBeNull();
    expect(parseWdAmount('500 or 1000')).toBeNull();
    expect(parseWdAmount('hindi ko alam')).toBeNull();
  });
  it('maps the BO member group to the ticket Level', async () => {
    const { ticketLevel } = await import('../../src/pipeline/stages/withdrawal-check.js');
    expect(ticketLevel('FTD')).toBe('ftd');
    expect(ticketLevel('6TD')).toBe('f_6td');
    expect(ticketLevel('10TD')).toBe('f_10td');
    expect(ticketLevel('SAPPHIRE VIP')).toBe('sapphire');
    expect(ticketLevel('NAR')).toBe('nar');
    expect(ticketLevel('Something')).toBeNull();
    expect(ticketLevel(null)).toBeNull();
  });
  it('matches the withdrawal by amount — completed first, else pending, never older than 7 days', async () => {
    const { matchWithdrawal } = await import('../../src/pipeline/stages/withdrawal-check.js');
    const now = Date.parse('2026-10-07T10:00:00Z');
    const w = (status: string, amount: number, hoursAgo: number, orderRef: string) => ({ memberId: 'M1', status, requestedAt: new Date(now - hoursAgo * 3_600_000).toISOString(), note: null, memo: null, remark: null, rejectReason: null, method: null, orderRef, amount });
    const list = [w('completed', 500, 2, 'A'), w('pending', 800, 1, 'B'), w('completed', 300, 24 * 9, 'C'), w('cancelled', 1000, 1, 'D')];
    expect(matchWithdrawal(list, 500, now)).toMatchObject({ kind: 'completed', w: { orderRef: 'A' } });
    expect(matchWithdrawal(list, 800, now)).toMatchObject({ kind: 'pending', w: { orderRef: 'B' } });
    expect(matchWithdrawal(list, 300, now)).toBeNull();
    expect(matchWithdrawal(list, 1000, now)).toBeNull();
    expect(matchWithdrawal(list, 999, now)).toBeNull();
  });
  it('fills the MISSING WD ticket like PH CS does', async () => {
    const { missingWdTicketFields } = await import('../../src/pipeline/stages/withdrawal-check.js');
    const f = missingWdTicketFields({ username: 'cairn', brand: 'bayph', group: 'VIP', level: 'vip', conversationId: 42, channel: 'sandbox', claimedAmount: 500,
      w: { memberId: 'M1', status: 'completed', requestedAt: '2026-10-07T01:00:00Z', note: null, memo: null, remark: null, rejectReason: null, method: 'GCash', orderRef: 'BAYPHFW1', provider: 'apollopay', amount: 500 } });
    expect(f).toMatchObject({ toDepartment: 'PYM_MYR', Market: 'PHP', 'Query type': 'missing_wd', 'Member / User ID': 'cairn', Brand: 'bayph', 'Transaction ID': 'BAYPHFW1', 'Payment Gateway': 'apollo_pay', Amount: 500, member_level: 'vip' });
    expect(String(f.Remarks)).toMatch(/receipt or proof of transaction/);
  });
  it('cleans Codary\'s receipt script and checks the receipt amount', async () => {
    const { cleanReceiptScript, receiptAmountMatches } = await import('../../src/pipeline/stages/withdrawal-check.js');
    const raw = 'Thank you. Please kindly refer to the image below for your reference\n\n2\n[sent full receipt to member]\n\nIn the meantime, would you mind checking?';
    expect(cleanReceiptScript(raw)).toBe('Thank you. Please kindly refer to the image below for your reference\n\nIn the meantime, would you mind checking?');
    expect(receiptAmountMatches(500, 500)).toBe(true);
    expect(receiptAmountMatches(500.004, 500)).toBe(true);
    expect(receiptAmountMatches(50, 500)).toBe(false);
    expect(receiptAmountMatches(null, 500)).toBe(false);
  });
  it('reads the receipt JSON from the vision model', async () => {
    const { parseReceiptReading } = await import('../../src/pipeline/stages/vision.js');
    expect(parseReceiptReading('```json\n{"isReceipt": true, "amount": "1,500.00", "status": "Successful", "reference": "123"}\n```')).toMatchObject({ isReceipt: true, amount: 1500 });
    expect(parseReceiptReading('{"isReceipt": false, "amount": null}')).toMatchObject({ isReceipt: false, amount: null });
    expect(parseReceiptReading('not json')).toMatchObject({ isReceipt: false, amount: null });
  });
});
