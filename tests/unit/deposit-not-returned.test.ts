import { describe, it, expect } from 'vitest';
import { depositNotInMeansNotCredited } from '../../src/pipeline/stages/intent.js';

// #79779 (BAYPH): an angry "give my deposit back" is a missing deposit.
describe('depositNotInMeansNotCredited — own deposit missing', () => {
  it.each([
    'Tangina wala talaga kayo balak ibalik deposit ko no? Hayup kayo buburahin ko nlng to',
    'asan na deposit ko',
    'nasaan yung deposit ko',
    'ang tagal ng deposit ko nakakainis na',
    'where is my deposit',
    'my deposit is stuck',
    'ibalik nyo cash in ko',
  ])('%j → deposit not credited', (t) => {
    expect(depositNotInMeansNotCredited(t)).toBe(true);
  });
  it.each([
    'how long does my deposit take',
    'gaano katagal ang deposit',
    'paano mag deposit',
    'where is my withdrawal',
    'ibalik nyo withdraw ko',
    'deposit ko 500 naubos agad',
    'naubos cash in ko puro talo',
  ])('%j → not this', (t) => {
    expect(depositNotInMeansNotCredited(t)).toBe(false);
  });
});
