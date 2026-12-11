import { describe, expect, it } from 'vitest';
import { asksOwnWdHelp } from '../../src/pipeline/stages/conversation.js';

// Prod #42153 (2026-10-15): "help my wd" must reach the WD delay check.
describe('asksOwnWdHelp', () => {
  it('matches a short help-with-my-withdrawal message', () => {
    for (const t of ['help my wd', 'pls check my withdrawal', 'paki check wd ko', 'problem with my wd', 'help me with my withdrawal po', 'issue on my cash out']) {
      expect(asksOwnWdHelp(t), t).toBe(true);
    }
  });
  it('never matches how-to, timing, minimum, limits or someone else\'s', () => {
    for (const t of ['how to wd', 'help how do i withdraw', 'pls help how long my wd takes', 'minimum wd pls help', 'help my deposit', 'help', 'my wd limit pls check', 'help my friend wd']) {
      expect(asksOwnWdHelp(t), t).toBe(false);
    }
  });
});
