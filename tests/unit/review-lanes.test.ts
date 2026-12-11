// TKT-0623 phase 1 (shadow, not wired): lane logic and guards.
import { describe, it, expect } from 'vitest';
import { decideLane, guardOf, routeSignature, buildSummary, PARAMS, type Neighbour } from '../../src/admin/review-lanes.js';

const n = (sim: number, verdict: 'error' | 'not_error' = 'not_error', sameRoute = true, category: string | null = null): Neighbour => ({ id: Math.round(sim * 1e6), sim, verdict, category, sameRoute });

describe('decideLane', () => {
  it('likely_fine: enough same-route close matches, all not errors', () => {
    expect(decideLane([n(0.97), n(0.96), n(0.95), n(0.94), n(0.92)], null).lane).toBe('likely_fine');
  });
  it('a close error → known_error with its category, never likely_fine', () => {
    const d = decideLane([n(0.97), n(0.96), n(0.95, 'error', true, 'wrong_flow'), n(0.94), n(0.92)], null);
    expect(d).toMatchObject({ lane: 'known_error', category: 'wrong_flow' });
  });
  it('guarded chats are never likely_fine', () => {
    expect(decideLane([n(0.97), n(0.96), n(0.95), n(0.94), n(0.92)], 'risk').lane).toBe('guarded');
  });
  it('different-route matches do not count', () => {
    expect(decideLane([n(0.97, 'not_error', false), n(0.96, 'not_error', false), n(0.95), n(0.94), n(0.92)], null).lane).toBe('normal');
  });
  it('nothing close → new', () => {
    expect(decideLane([n(PARAMS.newSim - 0.01)], null).lane).toBe('new');
    expect(decideLane([], null).lane).toBe('new');
  });
});

describe('guards and route', () => {
  it('risk, pipeline error, OTP / KYC, complaint, low CSAT', () => {
    const base = { riskFlag: false, riskCategory: false, handoffReasons: [] as string[], intents: [] as string[], csat: null as number | null };
    expect(guardOf({ ...base, riskFlag: true })).toBe('risk');
    expect(guardOf({ ...base, handoffReasons: ['pipeline-error'] })).toBe('pipeline_error');
    expect(guardOf({ ...base, intents: ['otp_not_received'] })).toBe('otp');
    expect(guardOf({ ...base, intents: ['complaint'] })).toBe('complaint');
    expect(guardOf({ ...base, handoffReasons: ['angry-member'] })).toBe('complaint');
    expect(guardOf({ ...base, csat: 2 })).toBe('low_csat');
    expect(guardOf({ ...base, intents: ['faq_how_to'], csat: 5 })).toBeNull();
  });
  it('route signature ignores fillers and order', () => {
    expect(routeSignature(['greeting', 'faq_how_to', 'deposit_not_credited', 'faq_how_to'], ['deposit-check']))
      .toBe('i:deposit_not_credited,faq_how_to|h:deposit-check');
    expect(routeSignature([null, 'thanks'], [])).toBe('i:-|h:-');
  });
  it('summary is bounded', () => {
    const s = buildSummary({ routeSig: 'i:-|h:-', customer: Array(10).fill('x'.repeat(900)), bot: ['ok'] });
    expect(s.length).toBeLessThanOrEqual(2400);
  });
});
