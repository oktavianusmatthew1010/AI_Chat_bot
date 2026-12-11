import { describe, it, expect } from 'vitest';
import { bonusNameIn, bonusKeyWords, asksClaimOrUse } from '../../src/pipeline/stages/conversation.js';

// #59690 (owner 2026-10-23): a "Mystery Box Freebet" screenshot got the Daily Free steps.
const VISION = 'This is a casino bonus/free-bet screen from WINMAYA.NET, not a payment receipt. It shows “Mystery Box Freebet” worth 70.34 PHP, status Active, credited at 2026/10/14 18:37:05';
describe('named bonus', () => {
  it('reads the bonus off the screenshot description', () => expect(bonusNameIn(VISION)).toBe('Mystery Box Freebet'));
  it('picks the words that name it in the knowledge base', () => expect(bonusKeyWords('Mystery Box Freebet')).toBe('mystery box'));
  it('a typed name', () => expect(bonusNameIn('paano gamitin mystery box ko')).toBe('mystery box'));
  it.each(['how to claim daily free bonus', 'my Free Ball not credited', 'paano mag deposit'])('no named free bet / mystery box: %s', (t) => expect(bonusNameIn(t)).toBeNull());
  it.each(['Pano Yan ma claim', 'Or magamit', 'how do i use it', 'pano yan?'])('claim / use: %s', (t) => expect(asksClaimOrUse(t)).toBe(true));
  it.each(['how to deposit using gcash please', 'where can i see my withdrawal history', 'bakit di pa pumasok deposit ko'])('not about the bonus: %s', (t) => expect(asksClaimOrUse(t)).toBe(false));
});
