import { describe, expect, it } from 'vitest';
import { reportsWdNotReceived } from '../../src/pipeline/stages/conversation.js';

describe('reportsWdNotReceived (prod #47061)', () => {
  it.each([
    'Nag withdraw poh akoh baket poh Hindi pa pumasok sa Maya koh',
    'I withdrew, why has it not entered my Maya yet?',
    "my withdrawal hasn't arrived yet",
    'nag withdraw ako kanina wala pa',
    'wd ko hindi pa dumarating sa gcash',
    'my cash out is still pending',
    'i did a withdraw but i did not receive it',
  ])('withdrawal not received → true: %s', (t) => expect(reportsWdNotReceived(t)).toBe(true));
  it.each([
    'how to withdraw?',
    'paano mag withdraw sa maya',
    'how long before my withdrawal arrives',
    'minimum withdraw po?',
    'deposit ko hindi pa pumasok',
    'can i withdraw my bonus',
    'game not loading',
    'hindi pa pumasok yung bonus ko',
  ])('anything else → false: %s', (t) => expect(reportsWdNotReceived(t)).toBe(false));
});
