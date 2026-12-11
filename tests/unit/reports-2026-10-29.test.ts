import { describe, it, expect } from 'vitest';
import { screenWallet } from '../../src/pipeline/stages/receipt.js';
import { receiptWallet, isCantDeposit } from '../../src/pipeline/stages/deposit-check.js';
import { sentAmountMissing } from '../../src/pipeline/stages/conversation.js';

// #87666 BAYPH: the image reader's description of a GCash Transaction History screen.
const D87666 = 'This is a payment app transaction history screen, showing several transfers on “Yesterday” with app activity like “Pay via Scanned QR” and “Cashin from PayMongo.” Amounts shown are -500.00 and +1,000.00, with the app identified as PayMaya/PayMongo context; no recipient name, reference number, or phone number is shown.';

describe('screenWallet / receiptWallet (#87666)', () => {
  it('the GCash history layout is GCash, whatever the reader guessed', () => {
    expect(screenWallet(D87666)).toBe('GCash');
    expect(screenWallet('Transaction History (App: Maya). As of Oct 26, 2026; Send Money -100.00; Cashin from Maya Bank, Inc. +303.80')).toBe('GCash');
    expect(receiptWallet('PayMaya', D87666, { historyScreen: true })).toBe('GCASH');
  });
  it('"Cashin from Maya Bank" / PayMongo is the source, not the app; real Maya receipts stay Maya', () => {
    expect(screenWallet('GCash receipt. Cash-in from Maya Bank, Inc. PHP 300.00 Ref 123')).toBe('GCash');
    expect(screenWallet('Maya receipt: Purchased from MERCHANT, PHP 500.00, Reference ID 1234')).toBe('Maya');
    expect(screenWallet('a receipt with no app name')).toBeNull();
  });
  it('the member naming their wallet wins', () => {
    expect(receiptWallet('PayMaya', D87666, { memberText: 'gcash po gamit ko' })).toBe('GCASH');
    expect(receiptWallet('GCash', '', { memberText: 'paymaya po' })).toBe('PAYMAYA');
  });
});

describe('isCantDeposit — the site\'s error named (#87700)', () => {
  it('"try again" / "error" around deposit', () => {
    for (const t of ['Why deposit is try again', 'Why deposit is try again?', 'Error deposit', 'deposit ko nag error po', 'try again daw sa deposit']) expect(isCantDeposit(t), t).toBe(true);
  });
  it('not: too many pending (own reply), credited / how-to questions', () => {
    for (const t of ['Too many pending deposits. Please try again in a few minutes.', 'my deposit is not credited try again?', 'how to deposit, error?']) expect(isCantDeposit(t), t).toBe(false);
  });
});

describe('sentAmountMissing (#86649)', () => {
  it('an amount the member sent that is not there', () => {
    for (const t of ['bakit wala yung sinend ko 100', 'I sent 100 but it\'s not credited', 'Di nga pumasok ang sinend ko na 50pesos', 'nag send ako 300 ibalik nyo']) expect(sentAmountMissing(t), t).toBe(true);
  });
  it('not: deposit / GCash already named, no amount, or nothing missing', () => {
    for (const t of ['sinend ko 100 sa gcash wala pa', 'bakit wala yung sinend ko', 'I sent 50 here', 'sinend ko na deposit 500 wala pa']) expect(sentAmountMissing(t), t).toBe(false);
  });
});

import { loginScreenUsername, profileScreenUsername } from '../../src/pipeline/stages/conversation.js';
import { scrubSecrets } from '../../src/pipeline/stages/vision.js';

describe('username from the login screen (#82358) and an email on My profile (#82344)', () => {
  it('login screen: the username field, any wording; not an OTP screen', () => {
    expect(loginScreenUsername('casino website login screen for ROLLPH. It shows a phone number field with **09753719586** and a password field')).toBe('09753719586');
    expect(loginScreenUsername('A login screen. The username visible is “wendell99”; a password is shown ([hidden])')).toBe('wendell99');
    expect(loginScreenUsername('Login page. Username field: maria_88')).toBe('maria_88');
    expect(loginScreenUsername('login screen with phone number field with 09171234567 and an OTP entry field with “Get Code”')).toBeNull();
    expect(loginScreenUsername('login screen with fields for Username, Password, Phone number')).toBeNull();
  });
  it('profile screen: the email, and the value after "user account"', () => {
    expect(profileScreenUsername('casino account/profile screen from BIGPH. It shows the account email renecabuenas3@gmail.com, Level 14')).toBe('renecabuenas3@gmail.com');
    expect(profileScreenUsername('My profile screen showing the user account “maria88” at Level 9')).toBe('maria88');
    expect(profileScreenUsername('My profile screen, showing the user account/username/ID **09171234567**, level 9')).toBe('09171234567');
  });
});

describe('scrubSecrets — wordings that kept the password (2026-10-29)', () => {
  it('"password shown: X", "password field showing “X”", "password field containing X"', () => {
    for (const t of ['login page, password shown: abc123 (eye on)', 'a password field showing “secret99” (a password is shown)', 'a password field containing 123456, and phone number shown: 09171234567']) {
      const out = scrubSecrets(t);
      expect(out, t).toMatch(/\[hidden\]/);
      expect(out).not.toMatch(/abc123|secret99|123456\b/);
    }
    expect(scrubSecrets('a password field containing 123456, and phone number shown: 09171234567')).toMatch(/09171234567/);
  });
});
