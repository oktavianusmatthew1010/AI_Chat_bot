// ReqAI TKT-1008 / #145962: the site's withdrawal form with an amount below
// the ₱100 minimum is a new withdrawal attempt → the minimum answer.
import { describe, it, expect } from 'vitest';
import { belowMinWdScreen, belowMinWdReply, insufficientBalanceWdScreen } from '../../src/pipeline/stages/clarify-first.js';

describe('belowMinWdScreen', () => {
  it('the prod vision text (#145962) → ₱85', () => {
    expect(belowMinWdScreen('Casino site withdrawal screen. Site: WINMAYA / winmayam8.com; payout account shows GCash with phone number shown: 09170000000. Amount entered is P85, and it shows “Minimum P 100,” so the withdrawal is below the minimum.')).toEqual({ amount: '85' });
    expect(belowMinWdScreen('Withdrawal page: amount P 50 entered; label "Minimum P 100".')).toEqual({ amount: '50' });
  });
  it('a valid amount, the history, an e-wallet receipt or an insufficient-balance screen → not this', () => {
    expect(belowMinWdScreen('Withdrawal page: amount P 300 entered; label "Minimum P 100".')).toBeNull();
    expect(belowMinWdScreen('Site: WINMAYA (winmayam8.com). This is a casino withdrawal screen showing payout account Gcash and an amount of P 85; no confirmation/reference number is shown.')).toBeNull();
    expect(belowMinWdScreen('This is a casino app Transaction History screen. It shows a Withdraw transaction marked Completed for P -379.00.')).toBeNull();
    expect(belowMinWdScreen('GCash receipt: Received money 379.00 PHP, reference 123.')).toBeNull();
    const ib = 'Withdrawal screen: Withdraw amount ₱500, Available credit ₱120, error "Insufficient balance". Minimum P 100.';
    expect(insufficientBalanceWdScreen(ib)).not.toBeNull();
    expect(belowMinWdScreen(ib)).toBeNull();
  });
  it('replies with the ₱100 minimum and the member\'s amount', () => {
    expect(belowMinWdReply('en', { amount: '85' })).toMatch(/\(₱85\) is below the minimum withdrawal of ₱100/);
    expect(belowMinWdReply('tl', { amount: null })).toMatch(/minimum withdrawal na ₱100/);
  });
});

it('TKT-1008 re-test #148668: "minimum withdrawal is P100" wording is still a below-minimum form', () => {
  expect(belowMinWdScreen('Site: WINMAYA (winmayam8.com). This is a withdrawal screen showing payout account GCash, and an amount of P85 entered; minimum withdrawal is P100.')).toEqual({ amount: '85' });
  expect(belowMinWdScreen('withdrawal screen, amount P500 entered, minimum withdrawal is P100')).toBeNull();
});
