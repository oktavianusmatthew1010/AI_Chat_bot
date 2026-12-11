import { describe, expect, it, test } from 'vitest';
import { isGeneralPromoEnquiry, namesUncoveredPromo, namesInactivePromo } from '../../src/pipeline/stages/gate.js';

// Regression for an owner report: "Birthday Bonus" and "Lucky Bowling" have
// ZERO Codary content (confirmed via a live sop_chunks query, 2026-09-21),
// but a question naming either got the generic promo list (birthday, live
// conversation 9787) or an answer that leaned on the customer's own wording
// (bowling, live conversations 9801/9939) rather than any real matched
// scenario. namesUncoveredPromo routes these to a direct handoff instead.
test('a birthday promo question is recognized as an uncovered promo', () => {
  expect(namesUncoveredPromo('Meron Poba kayong bonus para sa mga member namay birthday?')).toBe(true);
  expect(namesUncoveredPromo('do you have a birthday bonus?')).toBe(true);
});

// Lucky Bowling is no longer "uncovered": Codary files it under INACTIVE
// PROMOTION (category 141), so it gets the "promotion has ended" reply.
test('an ended (Codary INACTIVE PROMOTION) promo is named, a same-named game is not', () => {
  expect(namesUncoveredPromo('wala pa po ba yung prize sa bowling?')).toBe(false);
  expect(namesInactivePromo('wala pa po ba yung prize sa bowling?')).toBe('Lucky Bowling');
  expect(namesInactivePromo('what is lucky drop?')).toBe('Lucky Drop');
  expect(namesInactivePromo('how to join golden egg')).toBe('Golden Egg');
  expect(namesInactivePromo('is there a 50% first deposit bonus?')).toBe('50% First Deposit Bonus');
  expect(namesInactivePromo('slot machine promo still available?')).toBe('Slot Machine');
  // a game named like an ended promo, with no promo/prize shape
  expect(namesInactivePromo('the slot machine game keeps loading')).toBeNull();
  expect(namesInactivePromo('what is free ball?')).toBeNull();
  expect(namesInactivePromo('how do I claim daily free?')).toBeNull();
});

// A bare, unrelated mention of "birthday"/"bowling" with no promo/prize
// shape at all is left alone — this check is deliberately narrow.
test('a bare, non-promo mention of birthday/bowling is not swept in', () => {
  expect(namesUncoveredPromo('happy birthday to you')).toBe(false);
  expect(namesUncoveredPromo('')).toBe(false);
});

// Naming birthday/bowling no longer falls into the generic promo list (which
// doesn't mention either) — same SPECIFIC_PROMO exclusion mechanism as every
// other named scenario, unlike "welcome" (L-090), which was deliberately
// kept as a general enquiry since it names no real scenario at all rather
// than a specific-but-uncovered one.
test('birthday/bowling are no longer treated as a general promo enquiry (they name something specific)', () => {
  expect(isGeneralPromoEnquiry('do you have a birthday bonus?')).toBe(false);
  expect(isGeneralPromoEnquiry('do you have a bowling promo?')).toBe(false);
});

import { isLossComplaint } from '../../src/pipeline/stages/gate.js';
// #60227 (owner 2026-10-23): VIP Spin Wheel has ended; "never won" is a loss vent.
describe('VIP Spin Wheel ended + never-won vents', () => {
  it.each(['paano po mag spin sa vip spin wheel', 'what is spinwheel', 'how does the VIP Spin Wheel work'])('ended promo: %s', (t) => expect(namesInactivePromo(t)).toBe('VIP Spin Wheel'));
  it.each(['Umabot na sa vip 9 pro never pa naka tilim ng panalo scam pala kayo no', 'I reached VIP 9 but have never won', 'di pa ako nanalo kahit isang beses', 'wala akong panalo'])('loss vent: %s', (t) => expect(isLossComplaint(t)).toBe(true));
  it.each(['how to win', 'pano manalo sa slot', 'di pa nanalo yung ticket ko sa raffle?'])('not a loss vent: %s', (t) => expect(isLossComplaint(t)).toBe(false));
});

import { asksHowToWinBeyondVent } from '../../src/pipeline/stages/gate.js';
describe('a loss vent that says "scam" is still a loss vent (#60227)', () => {
  it.each(['Umabot na sa vip 9 pro never pa naka tilim ng panalo scam pala kayo no', 'puro talo, rigged kayo'])('vent only: %s', (t) => expect(asksHowToWinBeyondVent(t)).toBe(false));
  it.each(['how can I win, is this a scam?', 'sure win ba?', 'what is the rtp'])('real how-to-win: %s', (t) => expect(asksHowToWinBeyondVent(t)).toBe(true));
});

import { dropPlaceholderSentences } from '../../src/pipeline/stages/gate.js';
describe('#59840: cheating vents are loss vents; a placeholder never reaches the member', () => {
  it.each(['tingnan niyo subrang Daya at kunat nang link mo sugapa kau', 'ang daya nyo', 'makunat kayo', 'you are cheating'])('loss vent: %s', (t) => expect(isLossComplaint(t)).toBe(true));
  it('drops only the sentence with the blank', () => {
    const r = dropPlaceholderSentences('Tama po kayo. Ang ibig po naming iparating ay XXXXXXX. Nandito po ako para tumulong. 🙏');
    expect(r.text).toBe('Tama po kayo. Nandito po ako para tumulong. 🙏'); expect(r.dropped).toBe(1);
  });
  it('a reply that is only a blank becomes a safe line', () => expect(dropPlaceholderSentences('Ang ibig kong iparating ay [XXXXX]').text).toMatch(/Ano po ang maitutulong/));
  it('leaves normal text alone', () => expect(dropPlaceholderSentences('Your deposit of PHP 500 was credited.').dropped).toBe(0));
});

describe('username blanks are filled with the usernames given (owner 2026-10-24)', () => {
  it('two usernames', () => expect(dropPlaceholderSentences('May I kindly confirm if your registered username is ‘[XXXX]’ or ‘[XXXX]’ ? 😊', ['juan123', 'juan_123']).text).toBe('May I kindly confirm if your registered username is ‘juan123’ or ‘juan_123’ ? 😊'));
  it('one username (Tagalog): thank + ask how to help', () => expect(dropPlaceholderSentences('Maaari ko bang kumpirmahin kung ang iyong nakarehistrong Username ay "[XXXX]" o "[XXXX]"?', ['maria88']).text).toBe('Salamat po sa username na ibinigay ninyo. Ano po ang maitutulong ko sa inyo ngayon?'));
  it('one username (#61028): thank + ask how to help', () => expect(dropPlaceholderSentences('May I kindly confirm if your registered username is ‘Jam4’ or ‘[XXXX]’ ? 😊', ['Jam4']).text).toBe('Thank you for the username you have provided. May I kindly know how can I help you today? 😊'));
  it('none: the sentence is dropped', () => expect(dropPlaceholderSentences('I can hear how frustrating this is. May I kindly confirm if your registered username is ‘[XXXX]’ or ‘[XXXX]’ ? 😊').text).toBe('I can hear how frustrating this is. 😊'));
});

import { correctionUsername } from '../../src/pipeline/stages/conversation.js';
describe('a username correction without the word "username" (owner 2026-10-24)', () => {
  it.each([['ay mali pala, juan_123 pala', 'juan_123'], ['sorry typo, maria.88', 'maria.88']])('%s', (t, v) => expect(correctionUsername(t)).toBe(v));
  it.each(['mali pala', 'sorry po wala pa', 'actually 500 lang'])('no username: %s', (t) => expect(correctionUsername(t)).toBeNull());
});

describe('#60156: "hard to win" is a loss vent', () => {
  it.each(['balit ang hirap ipanalo sa inyo', 'bakit ang hirap manalo', 'it is so hard to win here'])('loss vent: %s', (t) => expect(isLossComplaint(t)).toBe(true));
});

import { isFairnessVent } from '../../src/pipeline/stages/gate.js';
import { depositNotInMeansNotCredited } from '../../src/pipeline/stages/intent.js';
describe('#60694: a fairness loss vent is not a deposit problem', () => {
  const t2 = 'Talo na naman ako naka lock ba yang scatter ng super ace niyo bakit ayaw bumagsak naubos na lang cash in ko mga hayop';
  it('turn 2 is a loss vent about fairness, not a not-credited deposit', () => { expect(isLossComplaint(t2)).toBe(true); expect(isFairnessVent(t2)).toBe(true); expect(depositNotInMeansNotCredited(t2)).toBe(false); });
  it('turn 1 is a loss vent about fairness', () => { const t = 'Hoy putang ina niyo napakadaya niyo sobra sobra na yan deadspin niyo'; expect(isLossComplaint(t)).toBe(true); expect(isFairnessVent(t)).toBe(true); });
  it('a real missing cash-in stays a deposit problem', () => expect(depositNotInMeansNotCredited('talo na ako tapos yung cash in ko hindi pumasok')).toBe(true));
  it.each(['talo na naman ako', 'how to get scatter'])('no fairness worry: %s', (t) => expect(isFairnessVent(t)).toBe(false));
});

import { BRAND_EXCLUSIVE_PROMOS, promoNotOnBrandReply } from '../../src/pipeline/stages/gate.js';
describe('VIP Spin Wheel was WINMAYA-only (owner 2026-10-24)', () => {
  it('is marked WINMAYA-only', () => expect(BRAND_EXCLUSIVE_PROMOS['VIP Spin Wheel']).toBe('winmaya'));
  it('another brand gets "not part of our promotions"', () => expect(promoNotOnBrandReply('tl', 'VIP Spin Wheel', 'Luckon')).toBe('Ipinapaalam po namin na ang VIP Spin Wheel ay hindi kabilang sa mga promosyon ng LUCKON.'));
});

import { deathWishAtOthers, selfHarmFirstPerson } from '../../src/pipeline/stages/risk-gate.js';
describe('#62732 / #62789 (owner 2026-10-25)', () => {
  it.each(['Potang inang laro toh', 'bwisit na game to', 'fuck this slot'])('a curse at the game is a loss vent: %s', (t) => expect(isLossComplaint(t)).toBe(true));
  it.each(['putang ina di pumasok deposit ko', 'paano maglaro'])('not a loss vent: %s', (t) => expect(isLossComplaint(t)).toBe(false));
  it.each(['Maitutulong nya mag pakamatay kayo yan ang sagot', 'mamatay na kayo', 'go kill yourselves'])('death wish at others, not self-harm: %s', (t) => { expect(deathWishAtOthers(t)).toBe(true); expect(selfHarmFirstPerson(t)).toBe(false); });
  it.each(['magpapakamatay na lang ako', 'gusto ko nang mamatay', 'ayoko na mabuhay', 'I want to kill myself'])('first-person self-harm stays self-harm: %s', (t) => expect(selfHarmFirstPerson(t)).toBe(true));
});
describe('#62789 keyword path: "commit suicide" aimed at others vs at oneself', () => {
  it('the translated insult is aimed at others', () => { const t = 'Maitutulong nya mag pakamatay kayo yan ang sagot\nWhat it can help with is for you to commit suicide'; expect(deathWishAtOthers(t)).toBe(true); expect(selfHarmFirstPerson(t)).toBe(false); });
  it.each(['I will commit suicide', "I'm going to commit suicide", 'i am suicidal'])('first person: %s', (t) => expect(selfHarmFirstPerson(t)).toBe(true));
  it('mixed message keeps the self-harm verdict', () => expect(selfHarmFirstPerson('magpakamatay na lang kayo, I will commit suicide too')).toBe(true));
});
