// Staging 2026-11-13: users / agents created under a market still opened on PH after login.
import { describe, expect, it } from 'vitest';
import { pickStartMarket } from '../../admin/lib/start-market';

describe('pickStartMarket', () => {
  it('agent created under MXN opens on MXN, not PH', () => {
    expect(pickStartMarket({ role: 'agent', saved: null, fallback: 'PH', agentMarkets: ['MXN'] })).toBe('MXN');
    expect(pickStartMarket({ role: 'agent', saved: 'PH', fallback: 'PH', agentMarkets: ['THB'] })).toBe('THB');
  });
  it('agent in several markets keeps the remembered one when it is theirs', () => {
    expect(pickStartMarket({ role: 'agent', saved: 'pk', fallback: 'PH', agentMarkets: ['MXN', 'PK'] })).toBe('PK');
  });
  it('login not linked to any team agent → server default', () => {
    expect(pickStartMarket({ role: 'agent', saved: 'MXN', fallback: 'PH', agentMarkets: [] })).toBe('PH');
  });
  it('manager with assigned markets opens on one of them', () => {
    expect(pickStartMarket({ role: 'manager', saved: null, fallback: 'PH', allowed: ['THB'] })).toBe('THB');
    expect(pickStartMarket({ role: 'manager', saved: 'PH', fallback: 'PH', allowed: ['BD', 'PK'] })).toBe('BD');
    expect(pickStartMarket({ role: 'manager', saved: 'PK', fallback: 'PH', allowed: ['BD', 'PK'] })).toBe('PK');
  });
  it('owner / viewer / all-market manager: remembered market, else default', () => {
    expect(pickStartMarket({ role: 'owner', saved: 'MXN', fallback: 'PH', allowed: null })).toBe('MXN');
    expect(pickStartMarket({ role: 'viewer', saved: null, fallback: 'PH', allowed: null })).toBe('PH');
  });
});
