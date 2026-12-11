import { describe, it, expect } from 'vitest';
import { cashInMeansDeposit } from '../../src/pipeline/stages/intent.js';

// #57835 (owner 2026-10-23): "cash in" is a deposit, never a withdrawal.
describe('cashInMeansDeposit', () => {
  it.each([
    "You sons of bitches didn't really return my cash in from yesterday—500 that I didn't even get to use",
    'my top up 300 not credited',
    'I cashed in 500 via gcash',
    'cashin ko wala pa',
    'my top-up did not show on my dashboard',
  ])('deposit: %s', (t) => expect(cashInMeansDeposit(t)).toBe(true));
  it.each([
    'cash in ok but my withdrawal still pending',
    'my withdrawal is delayed',
    'cash out delayed',
    'the cashier said wait',
    'winnings not cashed in yet',
  ])('not forced to deposit: %s', (t) => expect(cashInMeansDeposit(t)).toBe(false));
});

import { depositNotInMeansNotCredited } from '../../src/pipeline/stages/intent.js';
// #57452 (owner 2026-10-23): "nd pumasok" was translated as "it entered my account".
describe('depositNotInMeansNotCredited', () => {
  it.each(['may deniposet ako na 50 peaoa nd pumasok sa account ko', 'nag deposit ako 100 di pa pumapasok', 'deposit ko wala pa', 'my deposit not credited yet', 'deposito ko hindi pumasok'])
    ('not credited: %s', (t) => expect(depositNotInMeansNotCredited(t)).toBe(true));
  it.each(['how to deposit', 'paano mag deposit sa gcash', 'deposit ok pero withdraw ko di pumasok', 'di ako maka deposit'])
    ('left alone: %s', (t) => expect(depositNotInMeansNotCredited(t)).toBe(false));
});

describe('#62377: "wala lumabas" after a cash-in is not credited', () => {
  it.each(['Ng cashin ako wala lomabas', 'nag cash in ako wala lumabas', 'cashin ko wala pumasok', 'nagdeposit ako wala dumating', 'deposit ko wala pa'])('not credited: %s', (t) => expect(depositNotInMeansNotCredited(t)).toBe(true));
  it.each(['how to cash in', 'paano mag deposit wala pa akong account', 'paano mag cash in wala pa po ako username'])('how-to, not a missing deposit: %s', (t) => expect(depositNotInMeansNotCredited(t)).toBe(false));
});
