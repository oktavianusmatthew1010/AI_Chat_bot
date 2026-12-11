// ReqAI TKT-0517 / #91738 (SPINHQ): "My number switch to the g cash acc" → probe; still unclear → live agent.
import { expect, test } from 'vitest';
import { unclearNumberSwitch, NUMBER_SWITCH_PROBE } from '../../src/pipeline/stages/conversation.js';

test('an unclear number switch statement → the requester\'s probe', () => {
  for (const t of ['My number switch to the g cash acc', 'Number switch to the g cash', 'nalipat number ko sa gcash acc']) expect(unclearNumberSwitch(t), t).toBe(true);
  expect(NUMBER_SWITCH_PROBE.en).toBe('In order to provide you with better assistance, may I know more details about your concern?');
});
test('clear requests and linked-elsewhere reports keep their flows', () => {
  for (const t of ['how to change my gcash number', 'gusto ko palitan number ko sa gcash', 'my gcash number is linked to another account', 'my phone number is 09926577208 switch to gcash']) expect(unclearNumberSwitch(t), t).toBe(false);
});
