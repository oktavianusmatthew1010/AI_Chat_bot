import { describe, expect, it } from 'vitest';
import { qrNotShowing, QR_NOT_SHOWING_REPLY } from '../../src/pipeline/stages/deposit-check.js';
import { wdFollowUpTicketAck } from '../../src/pipeline/stages/withdrawal-check.js';

describe('TKT-0618 — "QR ko po hindi dumating" → repeat the deposit for a new QR', () => {
  it('a QR code that never came up', () => {
    for (const t of ['QR ko po hindi dumating po', 'hindi lumabas ang QR', 'the QR code did not appear', 'ayaw lumabas ng qr']) expect(qrNotShowing(t), t).toBe(true);
  });
  it('a QR payment not credited keeps the deposit flow', () => {
    for (const t of ['Hindi pa dumating yung Pina QR q po', 'nag scan ako ng QR hindi pumasok', 'QR payment not credited', 'nagbayad na ako sa QR wala pa', 'hindi dumating 500 sa qr', 'how to use QR']) {
      expect(qrNotShowing(t), t).toBe(false);
    }
  });
  it('the reply teaches the new-QR steps and never asks for name / phone', () => {
    for (const r of Object.values(QR_NOT_SHOWING_REPLY)) { expect(r).toMatch(/Deposit/); expect(r).toMatch(/Submit/); expect(r).not.toMatch(/phone number|full name|buong pangalan/i); }
  });
});

describe('TKT-0620 — a worried follow-up after the WD ticket gets the worry acknowledged with the ticket', () => {
  it('names the ticket and the teammate, never the withdrawal rules', () => {
    const en = wdFollowUpTicketAck('en', 'TK0000000001'), tl = wdFollowUpTicketAck('tl', 'TK0000000001');
    expect(en).toMatch(/worry/); expect(en).toContain('TK0000000001'); expect(en).not.toMatch(/minimum|turnover/i);
    expect(tl).toMatch(/pag-aalala/); expect(tl).toContain('TK0000000001');
    expect(wdFollowUpTicketAck('en', null)).not.toMatch(/ticket/);
  });
});

describe('TKT-0621 — "ilang beses ng nag cash in" alone gets the deposit-or-bonus probe, not the how-to steps', async () => {
  const { statesManyDeposits, MANY_DEPOSITS_PROBE } = await import('../../src/pipeline/stages/deposit-check.js');
  it('a bare many-deposits statement', () => {
    for (const t of ['ilang beses ng nag cash in', 'maraming beses na ako nag deposit', 'nag deposit ako ng ilang beses']) expect(statesManyDeposits(t), t).toBe(true);
  });
  it('questions and stated concerns keep their own flows', () => {
    for (const t of ['ilang beses pwede mag cash in?', 'how many times can I deposit', 'Ilang beses na akong nag deposit Wala parin pong pumasok sa laro ko',
      'Ilang beses na ako magcash in pero di man tumama', 'I deposit many times but still no free redeem code']) expect(statesManyDeposits(t), t).toBe(false);
  });
  it('the probe offers deposit or bonus', () => {
    expect(MANY_DEPOSITS_PROBE.en).toMatch(/credited/); expect(MANY_DEPOSITS_PROBE.en).toMatch(/bonus/);
    expect(MANY_DEPOSITS_PROBE.tl).toMatch(/bonus/);
  });
});

describe('TKT-0621 — "wla nman lang bunos" is a no-bonus complaint', async () => {
  const { saysNoBonus } = await import('../../src/pipeline/stages/conversation.js');
  it('no-bonus wording, misspellings included', () => {
    for (const t of ['wla nman lang bunos', 'Walang bonos', 'Nag deposit Ako 100 sa first deposit bakit walang bunos', 'no bonus received']) expect(saysNoBonus(t), t).toBe(true);
  });
  it('a question about bonuses is not', () => {
    for (const t of ['wala bang bonus?', 'may bonus ba', 'what bonus is available']) expect(saysNoBonus(t), t).toBe(false);
  });
});
