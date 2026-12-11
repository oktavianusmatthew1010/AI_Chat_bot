import { describe, expect, it } from 'vitest';
import { reportsSlowDeposit } from '../../src/pipeline/stages/conversation.js';
import { isLossComplaint } from '../../src/pipeline/stages/gate.js';

describe('TKT-0595 — "50 nlng deposit mawawala pa" is a missing-deposit report (username ask), not deposit info', () => {
  it('a deposit that disappeared / will disappear', () => {
    for (const t of ['50 nlng deposit mawawala pa', 'nawala yung deposit ko', 'my deposit is missing', 'Nag cash in po ako ng 50 nawala po', 'Bakit nawala deposit ko d pumasok']) {
      expect(reportsSlowDeposit(t), t).toBe(true);
      expect(isLossComplaint(t), t).toBe(false);
    }
  });
  it('a loss in a game, a balance gone after playing, or a deposit how-to never counts', () => {
    for (const t of ['naubos yung deposit ko sa laro', 'nawala deposit ko natalo ako', 'Pag tapos ko mag deposit nawala balance ko', 'deposit bonus nawala', 'how to deposit']) {
      expect(reportsSlowDeposit(t), t).toBe(false);
    }
  });
});
