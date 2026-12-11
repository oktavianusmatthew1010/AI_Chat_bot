import { describe, it, expect } from 'vitest';
import { STARTER_PACKS, starterMenu, starterPack } from '../../src/kb/starter-packs.js';
import { validateMenu } from '../../src/lib/quick-menu.js';
import { normalizeQuestion } from '../../src/retrieval/faq.js';

const ADMIN_TYPES = ['broker', 'securities', 'bank', 'lending', 'insurance', 'ecommerce', 'retail', 'fnb', 'travel', 'logistics', 'telco', 'saas', 'games', 'education', 'healthcare', 'beauty', 'property', 'automotive', 'government', 'nonprofit', 'other'];

describe('starter knowledge packs', () => {
  it('has a pack for every non-casino company type in the admin form', () => {
    for (const t of ADMIN_TYPES) expect(starterPack(t), t).not.toBeNull();
    expect(starterPack('casino')).toBeNull();
    expect(starterPack('__proto__')).toBeNull();
  });
  for (const [type, pack] of Object.entries(STARTER_PACKS)) {
    it(`${type}: menu is valid and questions are unique`, () => {
      const v = validateMenu(starterMenu(pack));
      expect(v.ok, v.ok ? '' : v.reason).toBe(true);
      const qs = pack.categories.flatMap((c) => c.items.map((i) => normalizeQuestion(i.question)));
      expect(new Set(qs).size).toBe(qs.length);
      expect(qs.length).toBeGreaterThanOrEqual(5);
    });
    it(`${type}: answers state no prices / numbers (company-specific facts)`, () => {
      for (const c of pack.categories) for (const it of c.items) {
        // Allowed: emergency 119, "1 menit" power-cycle tip, 2FA.
        const stripped = it.answer.replace(/\b119\b|\b1 menit\b|\(2FA\)/g, '');
        expect(stripped, `${type} › ${it.label}`).not.toMatch(/\d|Rp|IDR|%/);
      }
    });
  }
});
