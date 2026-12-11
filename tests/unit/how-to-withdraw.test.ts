import { describe, it, expect } from 'vitest';
import { asksHowToWithdraw } from '../../src/pipeline/stages/conversation.js';

describe('asksHowToWithdraw', () => {
  it.each(['How can I withdraw?', 'how to withdraw', 'how to wd', 'paano mag withdraw', 'paano mag-wd?', 'steps to withdraw', 'how do i cash out',
    'withdraw how?', 'how to withdraw via gcash', 'i want to withdraw 500, how?', 'i dont know how to withdraw', 'turo naman pano mag withdraw',
    'pano mag withdraw sa paymaya', 'hindi ko alam paano mag withdraw', 'hw to widtdrw', 'how to withdrw', 'how to witdraw', 'hwo to withdraw'])('%s → how-to', (t) => expect(asksHowToWithdraw(t)).toBe(true));
  it.each(['how long does withdrawal take?', 'what is the minimum withdrawal?', 'my withdrawal is pending, how?', 'how much is the maximum withdraw',
    'can i withdraw now?', 'how to withdraw my bonus turnover', 'withdrawal not received how?', 'gaano katagal ang withdraw', 'how to deposit',
    'withdrawal ko hindi pa pumapasok, paano?', 'how to draw', 'how to write'])('%s → not', (t) => expect(asksHowToWithdraw(t)).toBe(false));
});
