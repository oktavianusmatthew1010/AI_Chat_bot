// Responsible gambling only on casino markets (owner 2026-12-05: "judi hanya
// untuk market kasino, kategori resiko lain tetap berlaku"). Live: OptiShop's
// "terima kasih, sudah cukup" got the RG script + a human takeover.
import { describe, it, expect, vi } from 'vitest';

const cfg: Record<string, unknown> = {
  'SHOP|business_description': 'OptiShop, an online shop (e-commerce)',
  'SHOP|disabled_risk_categories': 'chargeback',
  'CASINO|disabled_risk_categories': '',
};
const companyMarket: Record<string, string> = { optishop: 'SHOP', casinobrand: 'CASINO' };
vi.mock('../../src/db/pool.js', () => ({
  db: async () => ({
    query: async (sql: string, params: unknown[]) => {
      if (/FROM companies/.test(sql)) { const code = companyMarket[String(params[0]).toLowerCase()]; return { rows: code ? [{ code }] : [], rowCount: code ? 1 : 0 }; }
      if (/config_overrides/.test(sql)) { const v = cfg[`${String(params[0]).toUpperCase()}|${params[1]}`]; return { rows: v === undefined ? [] : [{ value: v }], rowCount: v === undefined ? 0 : 1 }; }
      return { rows: [], rowCount: 0 };
    },
  }),
}));
const { getDisabledRiskCategories } = await import('../../src/config/store.js');
const { runWithBusiness } = await import('../../src/llm/business.js');

describe('responsible_gambling is casino-only', () => {
  it('a non-casino company turn disables RG, keeps its own disabled list', async () => {
    const d = await runWithBusiness('PH', () => getDisabledRiskCategories('PH'), 'OptiShop');
    expect(d).toContain('responsible_gambling');
  });
  it('the shop market\'s own list still applies, and self_harm / underage are never disabled', async () => {
    const d = await runWithBusiness('SHOP', () => getDisabledRiskCategories('SHOP'), 'OptiShop');
    expect(d.sort()).toEqual(['chargeback', 'responsible_gambling']);
    expect(d).not.toContain('self_harm');
    expect(d).not.toContain('underage');
  });
  it('a casino market (no business description) keeps RG', async () => {
    expect(await runWithBusiness('CASINO', () => getDisabledRiskCategories('CASINO'), 'CasinoBrand')).not.toContain('responsible_gambling');
    expect(await getDisabledRiskCategories('CASINO')).not.toContain('responsible_gambling');
  });
});
