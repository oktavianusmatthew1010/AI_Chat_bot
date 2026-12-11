import { expect, test } from 'vitest';
import { ventKind, asksPendingStatus, reportsAppCrash, namesNonPromoSubject } from '../../src/pipeline/stages/conversation.js';

// docs/issue_29_09_2026.md ISSUE-11/12/14/15/16 — the live messages, plus
// the shapes that must NOT trigger.
test('vents and scam accusations are recognized (EN, Filipino, Taglish)', () => {
  expect(ventKind('this is a scam site')).toBe('scam');
  expect(ventKind('Scam kayo!')).toBe('scam');
  expect(ventKind('manloloko kayo')).toBe('scam');
  expect(ventKind('this is a scam')).toBe('scam');
  expect(ventKind('worst app ever')).toBe('vent');
  expect(ventKind('ang pangit ng serbisyo nyo')).toBe('vent');
  expect(ventKind('Bakit ang bagal ninyo? Sa ibang site mabilis')).toBe('vent');
  expect(ventKind('third time I\'m asking')).toBe('vent');
  expect(ventKind('I already told you!!')).toBe('vent');
});

test('ordinary answers and questions are not vents', () => {
  expect(ventKind('my username is carlo88')).toBeNull();
  expect(ventKind('ok I will send it later')).toBeNull();
  expect(ventKind('how do I withdraw?')).toBeNull();
  expect(ventKind('what is the minimum deposit?')).toBeNull();
  expect(ventKind('')).toBeNull();
});

test('status questions about a request we are still collecting', () => {
  expect(asksPendingStatus('What is the ticket number for my deposit?')).toBe(true);
  expect(asksPendingStatus('Is my deposit already processed?')).toBe(true);
  expect(asksPendingStatus('any update?')).toBe(true);
  expect(asksPendingStatus('naproseso na ba?')).toBe(true);
  expect(asksPendingStatus('how do I deposit?')).toBe(false);
  expect(asksPendingStatus('how long does withdrawal take?')).toBe(false);
});

test('app crash reports, not plain game errors', () => {
  expect(reportsAppCrash('the app keeps crashing when I open slots')).toBe(true);
  expect(reportsAppCrash('app force closes')).toBe(true);
  expect(reportsAppCrash('nagcra-crash yung app')).toBe(true);
  expect(reportsAppCrash('the game crashed')).toBe(false);
  expect(reportsAppCrash('how to download the app')).toBe(false);
});

test('a message naming its own non-promo subject', () => {
  expect(namesNonPromoSubject('benefit of app download')).toBe(true);
  expect(namesNonPromoSubject('if i dont download the app i cant still play?')).toBe(true);
  expect(namesNonPromoSubject('so no turnover? i win and can wd?')).toBe(false);
  expect(namesNonPromoSubject('Does my friend need to deposit first?')).toBe(false);
});

test('a "Yes" opener that contradicts "no turnover" is dropped', async () => {
  const { dropContradictoryYes } = await import('../../src/pipeline/stages/gate.js');
  expect(dropContradictoryYes('Is there turnover for that?', 'Yes, we have Daily Free promotions where you can enjoy a free bonus of up to PHP 888 every day with no Turnover requirement.'))
    .toBe('We have Daily Free promotions where you can enjoy a free bonus of up to PHP 888 every day with no Turnover requirement.');
  // a real "yes, there is" stays
  expect(dropContradictoryYes('Is there turnover for cashback?', 'Yes, cashback has a 1x turnover requirement.')).toMatch(/^Yes/);
  // not a requirement question
  expect(dropContradictoryYes('do you have daily free?', 'Yes, we have Daily Free with no Turnover requirement.')).toMatch(/^Yes/);
});
