import { describe, it, expect } from 'vitest';
import { asksJobOrRecruitment as job, bareApplyAsk } from '../../src/pipeline/stages/conversation.js';

// Owner 2026-10-29, LUCKON #87736 / #87732: job / recruitment asks are out of scope.
describe('asksJobOrRecruitment', () => {
  it('job asks, including one split over two messages', () => {
    for (const t of ['Hello where can apply as a handler', 'Handler', 'are you hiring?', 'hiring po ba kayo', 'pwede po ba mag apply ng trabaho', 'naghahanap po ng trabaho', 'can i apply as csr', 'do u have job openings? i want to apply as agent'])
      expect(job(t), t).toBe(true);
    expect(job('Handler', "Where's can apply")).toBe(true);
  });
  it('not a job ask: promos, vents, deposits that "work"', () => {
    for (const t of ['how to apply the bonus', 'where can I apply for cashback', 'paano mag apply ng promo', 'wala po akong trabaho', "You're not doing your job", 'work na po ba yung deposit ko', 'apply'])
      expect(job(t), t).toBe(false);
    expect(job('cashback', "Where's can apply")).toBe(false);
  });
});

describe('bareApplyAsk', () => {
  it('"apply" with nothing to apply for', () => {
    for (const t of ["Where's can apply", 'how to apply po', 'saan po mag apply', 'apply?']) expect(bareApplyAsk(t), t).toBe(true);
    for (const t of ['how to apply bonus', 'apply as handler', 'where can I apply for cashback']) expect(bareApplyAsk(t), t).toBe(false);
  });
});
