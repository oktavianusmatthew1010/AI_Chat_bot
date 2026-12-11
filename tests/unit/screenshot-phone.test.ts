import { describe, it, expect } from 'vitest';
import { screenshotPhoneReadText, screenshotPhoneInvalidText } from '../../src/pipeline/index.js';
import { getMarketMobileFormat } from '../../src/config/markets.js';

// Owner request 2026-09-29: a phone number read off a customer's screenshot is
// format-checked per market and told back to the customer.
describe('screenshot phone number', () => {
  const fmt = getMarketMobileFormat('PH')!;
  it('PH format accepts 09… and 639… mobiles, rejects the rest', () => {
    expect(fmt.re.test('09171234567')).toBe(true);
    expect(fmt.re.test('639171234567')).toBe(true);
    expect(fmt.re.test('632145658766')).toBe(false); // the owner's sample screenshot
    expect(fmt.re.test('0917123456')).toBe(false);
  });
  it('a market without mobile_format skips the check', () => {
    expect(getMarketMobileFormat('XX')).toBeNull();
  });
  it('replies echo the number read, in the customer language', () => {
    expect(screenshotPhoneReadText('en', '09171234567')).toContain('09171234567');
    expect(screenshotPhoneReadText('tl', '09171234567')).toContain('09171234567');
    const bad = screenshotPhoneInvalidText('en', '632145658766', fmt.hint);
    expect(bad).toContain('632145658766');
    expect(bad).toContain('starting with 09');
  });
});
