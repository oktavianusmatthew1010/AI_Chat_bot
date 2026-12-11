import { expect, test, afterAll } from 'vitest';
import { classifyContextSwitch } from '../../src/pipeline/stages/context-switch.js';
import { MockProvider } from '../../src/llm/mock.js';
import { _setLlmForTest } from '../../src/llm/index.js';

_setLlmForTest(new MockProvider());
afterAll(() => _setLlmForTest(null));

const RTP_HISTORY = 'Customer: What is the RTP of Game A?\nAssistant: Game A has an RTP of 96%.';

test('a related follow-up in the same topic is a continuation', async () => {
  const r = await classifyContextSwitch(1, 'What about Game B?', RTP_HISTORY);
  expect(r.action).toBe('continue');
});

test('an unrelated question is a topic switch', async () => {
  const r = await classifyContextSwitch(1, 'How do I withdraw?', RTP_HISTORY);
  expect(r.action).toBe('switch');
});

test('no history at all is always a continuation (nothing to switch away from)', async () => {
  const r = await classifyContextSwitch(1, 'How do I withdraw?', '');
  expect(r.action).toBe('continue');
  expect(r.confidence).toBe(1);
});
