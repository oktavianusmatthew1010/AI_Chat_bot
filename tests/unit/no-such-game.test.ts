import { expect, test } from 'vitest';
import { asksAboutUnrecognizedGame, noSuchGameReply, namedTopicOutOfRange, topicOfferedNoContentReply } from '../../src/pipeline/stages/gate.js';

// Owner rule: a customer asking about a specific game/category we don't run —
// e.g. "mancing" (Indonesian/Malay for fishing) — should get a direct
// "no such game" answer with real alternatives, rather than a human handoff
// or (worse) a hallucinated confirmation.
//
// Live evidence 2026-09-04 that motivated the text-only design (no retrieval
// score involved): Codary's own "OUR GAMES — DO YOU HAVE THIS GAME?" scenario
// is a fill-in-the-blank template for a human ("Certainly, the game ['XXXX']
// is currently available..."). Left to retrieval+adaptTemplateReply, asking
// "is fruit ninja available on your site?" got that template auto-filled and
// sent as fact — a real hallucinated confirmation of a non-existent game. A
// score-based gate did not catch this: the generic OUR GAMES overview page
// scores as "relevant" (0.3-0.44 in the live samples) for nearly any message
// that says the word "game", so this check must not depend on retrieval score.
test('an unrecognized specific game name is flagged', () => {
  expect(asksAboutUnrecognizedGame('do you have mancing game?')).toBe(true);
  expect(asksAboutUnrecognizedGame('meron ba kayong Mancing Mania?')).toBe(true);
  expect(asksAboutUnrecognizedGame('is fruit ninja available on your site?')).toBe(true);
});

test('a real TOPIC_SYNONYMS category is never flagged', () => {
  expect(asksAboutUnrecognizedGame('do you have fishing games?')).toBe(false);
  expect(asksAboutUnrecognizedGame('is there a slot game?')).toBe(false);
  expect(asksAboutUnrecognizedGame('do you have live casino games')).toBe(false);
});

test('a generic "what games do you have" ask names nothing specific and is not flagged', () => {
  expect(asksAboutUnrecognizedGame('do you have any games?')).toBe(false);
  expect(asksAboutUnrecognizedGame('what games do you have')).toBe(false);
});

test('a loss complaint mentioning games is never flagged', () => {
  expect(asksAboutUnrecognizedGame('i keep losing on your games, this is rigged')).toBe(false);
});

// Confirmed live 2026-09-05: "Is there really no way to win on your
// platform?" (the English translation of a Tagalog loss complaint) matched
// ON_SITE_RE ("on your platform") + ASKS_ABOUT_GAME_RE ("is there") and
// named nothing recognized, so it was wrongly flagged as "asking about an
// unrecognized game" and got the "we don't have that specific game"
// deflection instead of an empathetic no-guaranteed-wins answer.
test('a "no way to win" complaint is never flagged, in English or Tagalog phrasing', () => {
  expect(asksAboutUnrecognizedGame('Is there really no way to win on your platform?')).toBe(false);
  expect(asksAboutUnrecognizedGame('Is there no chance of winning on this site?')).toBe(false);
  expect(asksAboutUnrecognizedGame('wala po ba talagang panalo dito sa site niyo')).toBe(false);
});

test('a message with no game noun or no availability ask is not flagged', () => {
  expect(asksAboutUnrecognizedGame('hello there')).toBe(false);
  expect(asksAboutUnrecognizedGame('games are fun')).toBe(false);
});

test('noSuchGameReply answers in the customer language and lists real games', () => {
  expect(noSuchGameReply('en')).toMatch(/Slots.*Live Casino.*Fishing.*Arcade.*Crash.*Sports/i);
  expect(noSuchGameReply('tl')).toMatch(/Slots.*Live Casino.*Fishing.*Arcade.*Crash.*Sports/i);
});

// Confirmed live 2026-09-05: "any fishing game" fell through to the STAY IN
// RANGE dead-end (namedTopicOutOfRange found no heading covering "fishing")
// and got noSuchGameReply's "We don't have that specific game" — which is
// false (Fishing IS a real, offered category — the same sentence's own game
// list names it) and self-contradictory. topicOfferedNoContentReply is the
// fix: it must CONFIRM the category, never deny it.
test('topicOfferedNoContentReply confirms the real category instead of denying it', () => {
  expect(namedTopicOutOfRange('any fishing game', [])).toBe('fishing');
  const en = topicOfferedNoContentReply('fishing', 'en');
  expect(en).toMatch(/fishing/i);
  expect(en).not.toMatch(/don't have|do not have|no such/i);
  const tl = topicOfferedNoContentReply('fishing', 'tl');
  expect(tl).toMatch(/fishing/i);
  expect(tl).not.toMatch(/wala/i);
});
