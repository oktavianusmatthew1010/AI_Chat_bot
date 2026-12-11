// ReqAI TKT-1013 follow-up (2026-11-12): the welcome is always English + Tagalog.
import { expect, test } from 'vitest';
import { autoFrtText } from '../../src/admin/auto-frt.js';

test('Auto FRT welcome is bilingual — English then Tagalog — whatever the chat language', () => {
  const both = 'Hi, thanks for waiting! This is Cairn. Please allow me up to 3 minutes to review your conversation to assist you further. 😊\n\n'
    + 'Hi po, salamat sa paghihintay! Ako po si Cairn. Pakihintay lang po ng hanggang 3 minuto habang nire-review ko ang inyong conversation upang mas matulungan ko po kayo. 😊';
  expect(autoFrtText('en', 'Cairn')).toBe(both);
  expect(autoFrtText('tl', ' Cairn ')).toBe(both);
});

test('uses one welcome in the conversation language for JAVA', () => {
  expect(autoFrtText('id', 'CS Java', 'JAVA')).toMatch(/Terima kasih sudah menunggu! Saya CS Java/);
  expect(autoFrtText('en', 'CS Java', 'JAVA')).toMatch(/^Hi, thanks for waiting! This is CS Java/);
  expect(autoFrtText('en', 'CS Java', 'JAVA')).not.toMatch(/salamat/i);
});
