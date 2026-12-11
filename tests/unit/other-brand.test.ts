import { describe, it, expect } from 'vitest';
import { namesOtherBrand } from '../../src/pipeline/stages/other-brand.js';

const CANDIDATES = ['Winmaya', 'SpinHQ', 'Acemaya', 'YesPH', 'Luckon', 'C9', 'PH Brand (placeholder)', 'Phlwin', 'Bet88', 'Lucky Cola', 'Stake.com', 'Jilibet', '747Live'];

describe('namesOtherBrand', () => {
  it.each([
    ['SpinHQ', 'can I use my Winmaya account here?', 'Winmaya'],
    ['Winmaya', 'what promo does acemaya have', 'Acemaya'],
    ['Winmaya', 'how to deposit in Phlwin?', 'Phlwin'],
    ['Winmaya', 'is bet88 legit?', 'Bet88'],
    ['Winmaya', 'i play at lucky cola before', 'Lucky Cola'],
    ['Winmaya', 'luckycola is better', 'Lucky Cola'],
    ['Winmaya', 'same as stake.com?', 'Stake.com'],
    ['Winmaya', 'how to withdraw in 747live', '747Live'],
    ['Winmaya', 'go to spinhq.com', 'SpinHQ'],
  ])('[%s] %s → %s', (own, msg, want) => {
    expect(namesOtherBrand(msg, own, CANDIDATES)).toBe(want);
  });

  it.each([
    ['Winmaya', 'how to deposit in winmaya?'],
    ['Winmaya', 'WINMAYA promo please'],
    ['Winmaya', 'good luck on my bets'],
    ['Winmaya', 'i want to stake more'],
    ['Winmaya', 'jili games not loading'],
    ['Winmaya', 'bet 880 pesos'],
    ['Winmaya', 'ph brand placeholder'],
    ['Winmaya', ''],
  ])('[%s] %s → null', (own, msg) => {
    expect(namesOtherBrand(msg, own, CANDIDATES)).toBeNull();
  });
});
