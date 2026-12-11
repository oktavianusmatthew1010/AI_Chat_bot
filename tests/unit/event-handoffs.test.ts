import { describe, it, expect } from 'vitest';
import { matchEventHandoff, eventForIntent, EVENT_INTENT_PREFIX } from '../../src/config/event-handoffs.js';

describe('event handoffs (config/event-handoffs-ph.json)', () => {
  it('matches Coin Catch however the member writes it', () => {
    for (const t of ['What time will i receive my coin catch bonus', 'Coin catch bonus telegram', 'kailan papasok yung coincatch ko', 'COIN-CATCH reward']) {
      expect(matchEventHandoff('PH', t)?.id).toBe('coin_catch');
    }
  });
  it('does not match other promos or unrelated coin talk', () => {
    for (const t of ['Mega Share Day bonus', 'what promos do you have?', 'how many coins do I have', 'catch me later']) {
      expect(matchEventHandoff('PH', t)).toBeUndefined();
    }
  });
  it('resolves the stored pending intent back to the event', () => {
    expect(eventForIntent('PH', `${EVENT_INTENT_PREFIX}coin_catch`)?.agentNote).toMatch(/Event Control Panel/);
    expect(eventForIntent('PH', 'promotion_claim_specific')).toBeUndefined();
  });
  it('a market without a config file has no events', () => {
    expect(matchEventHandoff('ZZ', 'coin catch')).toBeUndefined();
  });
});
