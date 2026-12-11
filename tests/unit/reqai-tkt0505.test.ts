// ReqAI TKT-0505 / #86398 (WINMAYA): "Ano nang Yari winmaya" as an opener → a probing question, never the site link.
import { expect, test } from 'vitest';
import { bareWhatHappened } from '../../src/pipeline/stages/conversation.js';

test('a vague "what happened (brand)?" opener', () => {
  for (const t of ['Ano nang Yari winmaya', 'ano nangyari sa site nyo', 'What happened?', 'Ano ngyari']) expect(bareWhatHappened(t, 'WINMAYA'), t).toBe(true);
});
test('anything with a subject keeps its flow', () => {
  for (const t of ['ano nangyari sa deposit ko', 'what happened to my withdrawal', 'ano ang website ng winmaya', 'ano nangyari bakit puro talo']) expect(bareWhatHappened(t, 'WINMAYA'), t).toBe(false);
});
