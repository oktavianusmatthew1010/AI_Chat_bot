// ReqAI TKT-1026 / TKT-1027 (2026-11-12).
import { expect, test } from 'vitest';
import { isLossComplaint } from '../../src/pipeline/stages/gate.js';
import { reportsWdNotReceived } from '../../src/pipeline/stages/conversation.js';

test('TKT-1026 no scatter / jackpot yet = a loss vent; withdrawals and "free scatter" promos are not', () => {
  expect(isLossComplaint('Marami na po akong nilaro na link Hindi kopa na encounter na scatter ako na 25-68 wala pa po')).toBe(true);
  expect(isLossComplaint('300 spin wala pa ding scatter')).toBe(true);
  expect(isLossComplaint('never got a jackpot here')).toBe(true);
  expect(isLossComplaint('panalo ko na ni withdraw Hindi pumasok sa gcash ko, wala pang scatter')).toBe(false);
  expect(isLossComplaint('An lala sa cash in ko hindi ako binigyan ng free scatter')).toBe(false);
  expect(isLossComplaint('scatter bonus how to claim')).toBe(false);
});
test('TKT-1027 "wedro" = withdrawal; "Dipo dumating" = not arrived', () => {
  expect(reportsWdNotReceived('Dipo dumating sa gcash wedro ko')).toBe(true);
  expect(reportsWdNotReceived('Pag widro po hindi dumating')).toBe(true);
  expect(reportsWdNotReceived('Dipo dumating deposit ko')).toBe(false);
});
