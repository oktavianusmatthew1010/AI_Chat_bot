// RBAC (owner 2026-12-05): roles + per-user overrides, None / View / Edit per menu.
import { describe, it, expect, vi } from 'vitest';
vi.mock('../../src/db/pool.js', () => ({ db: async () => ({ query: async () => ({ rows: [] }) }) }));
const { systemAccess, effectiveAccess, routeRule, satisfies, normalizeAccess } = await import('../../src/admin/rbac.js');
const M = '/admin/api/markets/PH';
const can = (role: 'owner' | 'manager' | 'agent' | 'viewer', method: string, path: string, q = '') => {
  const r = routeRule(method, `${M}/${path}`, q);
  return r === null ? 'legacy' : satisfies(systemAccess(role), r);
};

describe('built-in roles keep today\'s access', () => {
  it('owner has everything; manager everything but users', () => {
    expect(Object.values(systemAccess('owner').menus).every((l) => l === 'edit')).toBe(true);
    expect(systemAccess('manager').menus.users).toBe('none');
    expect(can('manager', 'POST', 'knowledge/upload')).toBe(true);
    expect(can('manager', 'POST', 'campaigns-broadcasts')).toBe(true);
  });
  it('agent: chat menus, leads, canned, campaign review and orders — not KB / settings / contacts', () => {
    expect(can('agent', 'GET', 'traffic')).toBe(true);
    expect(can('agent', 'POST', 'conversation/5/reply')).toBe(true);
    expect(can('agent', 'POST', 'campaigns-claims/3/review')).toBe(true);
    expect(can('agent', 'PATCH', 'orders/2')).toBe(true);
    expect(can('agent', 'POST', 'canned-responses')).toBe(true);
    expect(can('agent', 'POST', 'campaigns')).toBe(false);
    expect(can('agent', 'GET', 'knowledge')).toBe(false);
    expect(can('agent', 'PUT', 'config/x')).toBe(false);
    expect(can('agent', 'GET', 'contacts')).toBe(false);
    expect(can('agent', 'GET', 'reports/ai-errors')).toBe('legacy'); // leaders: level-based (ai-review.ts)
  });
  it('viewer reads, never changes', () => {
    expect(can('viewer', 'GET', 'reports/mtd-chats')).toBe(true);
    expect(can('viewer', 'GET', 'config')).toBe('legacy');
    expect(can('viewer', 'PUT', 'config/x')).toBe(false);
    expect(can('viewer', 'POST', 'conversation/5/reply')).toBe(false);
    expect(can('viewer', 'GET', 'campaigns')).toBe(false);
    expect(can('viewer', 'GET', 'leads.csv')).toBe(false); // export
  });
  it('users routes are owner only', () => {
    expect(satisfies(systemAccess('manager'), routeRule('GET', '/admin/api/users')!)).toBe(false);
    expect(satisfies(systemAccess('owner'), routeRule('PUT', '/admin/api/users/3')!)).toBe(true);
  });
});

describe('custom roles and per-user overrides', () => {
  const campaignAdmin = normalizeAccess({ campaigns: 'edit', reports: 'view' }, { broadcast: true }, normalizeAccess(
    Object.fromEntries(Object.keys(systemAccess('viewer').menus).map((k) => [k, 'none'])), {}, systemAccess('viewer')));
  it('only the granted menus', () => {
    expect(satisfies(campaignAdmin, routeRule('POST', `${M}/campaigns`)!)).toBe(true);
    expect(satisfies(campaignAdmin, routeRule('POST', `${M}/campaigns-broadcasts`)!)).toBe(true);
    expect(satisfies(campaignAdmin, routeRule('GET', `${M}/reports`)!)).toBe(true);
    expect(satisfies(campaignAdmin, routeRule('GET', `${M}/knowledge/detail`)!)).toBe(false);
    expect(satisfies(campaignAdmin, routeRule('GET', `${M}/campaigns-claims`, 'format=csv')!)).toBe(false); // export not given
  });
  it('override widens / narrows one menu; users menu never via override; owner always full', () => {
    const e = effectiveAccess('viewer', campaignAdmin, { menus: { knowledgeBase: 'view', campaigns: 'view', users: 'edit' } });
    expect(e.menus.knowledgeBase).toBe('view');
    expect(e.menus.campaigns).toBe('view');
    expect(e.menus.users).toBe('none');
    expect(effectiveAccess('owner', campaignAdmin, { menus: { campaigns: 'none' } }).menus.campaigns).toBe('edit');
  });
  it('a shared route accepts any of its menus', () => {
    const onlyOverview = normalizeAccess({ overview: 'view' }, {}, normalizeAccess(Object.fromEntries(Object.keys(systemAccess('viewer').menus).map((k) => [k, 'none'])), {}, systemAccess('viewer')));
    expect(satisfies(onlyOverview, routeRule('GET', `${M}/reports`)!)).toBe(true);
    expect(satisfies(onlyOverview, routeRule('GET', `${M}/health`)!)).toBe(true);
    expect(satisfies(onlyOverview, routeRule('GET', `${M}/knowledge`)!)).toBe(true);
    expect(satisfies(onlyOverview, routeRule('GET', `${M}/knowledge/detail`)!)).toBe(false);
  });
});
