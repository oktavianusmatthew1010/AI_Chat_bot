// ReqAI TKT-0512 / #91421 (YESPH screenshot in a WINMAYA chat) and TKT-0513 / #91475 ("Sabi NYU sa sunod na laro ..saan na?").
import { expect, test } from 'vitest';
import { platformConfirmAsk, isPlatformConfirmAsk, namesOtherBrand } from '../../src/pipeline/stages/other-brand.js';
import { citesUnseenPromise } from '../../src/pipeline/stages/conversation.js';

test('TKT-0512: a YESPH screenshot in a WINMAYA chat → which platform?', () => {
  expect(namesOtherBrand('This is a casino transaction/history screen (YESPH) showing a withdrawal', 'WINMAYA', ['WINMAYA', 'YESPH', 'BAYPH'])).toBe('YESPH');
  const ask = platformConfirmAsk('en', 'withdraw', 'YesPH', 'Winmaya');
  expect(ask).toBe('May I kindly confirm if the withdrawal concern and the screenshot you provided are related to YESPH or WINMAYA? This will help us verify your concern under the correct platform and provide you with the appropriate assistance.');
  expect(isPlatformConfirmAsk(ask)).toBe(true);
});
test('TKT-0513: "you said … where is it?" with no topic → probe; with a topic → its flow', () => {
  expect(citesUnseenPromise('Hoy Sabi NYU sa sunod na laro ..saan na ?')).toBe(true);
  expect(citesUnseenPromise('sabi nyo 5 minutes lang deposit ko saan na')).toBe(false);
});
