// ReqAI TKT-0514 / #86480 (LUCKPH): "Bakit Po tagal pumasok ung withdraw" → the withdrawal check (username), not the how-to steps.
import { expect, test } from 'vitest';
import { reportsWdNotReceived } from '../../src/pipeline/stages/conversation.js';

test('a slow withdrawal is a withdrawal not received', () => {
  for (const t of ['Bakit Po tagal pumasok ung withdraw', 'bakit ang tagal ng withdraw ko', 'Bakit delay pa din withdrawal ko?']) expect(reportsWdNotReceived(t), t).toBe(true);
});
test('how long a withdrawal usually takes is still a question', () => {
  for (const t of ['paano mag withdraw', 'gaano katagal ang withdraw', 'ilang minutes ang withdrawal usually']) expect(reportsWdNotReceived(t), t).toBe(false);
});
