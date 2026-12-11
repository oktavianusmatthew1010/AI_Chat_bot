import { describe, it, expect } from 'vitest';
import { scrubSecrets } from '../../src/pipeline/stages/vision.js';

describe('scrubSecrets — no password in a stored image description (2026-10-21)', () => {
  it.each([
    ['visible account details include username “lynspapz21” and a password filled with “abcSecret1989,” with no recipient', 'abcSecret1989'],
    ['Username: testuser77; Password: hunter2xyz', 'hunter2xyz'],
    ['the password field shows "hunter2xyz"', 'hunter2xyz'],
    ['password hunter2xyz is visible', 'hunter2xyz'],
    ['PIN: 4821 entered', '4821'],
    ['The username shown is **testuser77**, and a password is shown in the password field (**hunter2xyz**).', 'hunter2xyz'],
    ['password (hunter2xyz)', 'hunter2xyz'],
    ['password `hunter2xyz`', 'hunter2xyz'],
  ])('%s', (input, secret) => {
    const out = scrubSecrets(input);
    expect(out).not.toContain(secret);
    expect(out).toContain('[hidden]');
  });
  it('hides both values of "username/password fields filled with “A” and “B”"', () => {
    const out = scrubSecrets('It shows username/password fields filled with “juan99” and “s3cretPw”.');
    expect(out).not.toContain('s3cretPw');
  });
  it.each([
    'plus fields for OTP/code and password, with the message “Please enter the code” and a button',
    'a reset form with an OTP code field and password field, plus a “Send Code” button',
    'fields for username, password, phone number, and verification code, plus buttons for “Register” “Next”',
  ])('keeps labels/messages: %s', (t) => expect(scrubSecrets(t)).toBe(t));
  it('keeps usernames, phone numbers and ordinary wording', () => {
    const s = 'Username “lynspapz21”; Phone number shown: 09171234567. A password is shown. Sign in failed, please contact customer service.';
    expect(scrubSecrets(s)).toBe(s);
  });
});

import { reportsSignInFailed } from '../../src/pipeline/stages/conversation.js';
describe('reportsSignInFailed', () => {
  it.each(['Sign in failed, please contact customer service.', 'login failed', 'sign-in failed daw', 'This is a login screen showing an error message: “Sign in failed, please contact customer service.”'])('yes: %s', (t) => expect(reportsSignInFailed(t)).toBe(true));
  it.each(['how to sign in', 'deposit failed', 'I signed in fine'])('no: %s', (t) => expect(reportsSignInFailed(t)).toBe(false));
});

import { parseSelfIntro } from '../../src/pipeline/stages/conversation.js';
describe('parseSelfIntro — handle first ("Tuyo username", #52622)', () => {
  it.each([['Tuyo username', 'Tuyo'], ['tuyo123 yung username ko', 'tuyo123'], ['Tuyo po username ko', 'Tuyo'], ['juan_99 is my username', 'juan_99'], ['username Tuyo', 'Tuyo']])('%s → %s', (t, v) => {
    expect(parseSelfIntro(t)).toMatchObject({ kind: 'username', value: v });
  });
  it.each(['eto username', 'forgot username', 'my username', 'wrong username', 'what username', 'new username ko'])('not a username: %s', (t) => {
    expect(parseSelfIntro(t)?.kind === 'username' ? parseSelfIntro(t)!.value : null).toBeNull();
  });
});

import { isMayaPurchasedFrom } from '../../src/pipeline/stages/receipt.js';
describe('Maya "Purchased from" is a receipt (owner 2026-10-21)', () => {
  it('yes', () => expect(isMayaPurchasedFrom('App: Maya. Screen title: "Purchased from"; ₱200.00 to PMP Bingo Zone; Reference ID FBB4 2F41 4460')).toBe(true));
  it('no: GCash Transaction Details', () => expect(isMayaPurchasedFrom('GCash Screen title: "Transaction Details"; Payment to X')).toBe(false));
});
