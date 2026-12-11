// Indonesian risk triggers (2026-11-17: "saya mau lapor ke OJK, dana saya hilang"
// got a deposit-or-withdrawal ask from a regex-only-gated branch, no escalation).
import { describe, it, expect } from 'vitest';
import { regexRiskCheck } from '../../src/pipeline/stages/risk-gate.js';
import { loadRiskTaxonomy, scriptFor } from '../../src/config/risk-taxonomy.js';

describe('Indonesian risk regex', () => {
  it('catches regulator / police / self-harm / fraud phrasing', () => {
    expect(regexRiskCheck('PH', ['saya mau lapor ke OJK, dana saya hilang'], []).category?.id).toBe('regulator');
    expect(regexRiskCheck('PH', ['saya akan laporkan ke polisi'], []).category?.id).toBe('law_enforcement');
    expect(regexRiskCheck('PH', ['saya ingin bunuh diri'], []).category?.id).toBe('self_harm');
    expect(regexRiskCheck('PH', ['saya ditipu orang'], []).hit).toBe(true);
  });
  it('a plain question naming OJK / BAPPEBTI is NOT a risk', () => {
    for (const t of ['Apakah RRFX diawasi OJK?', 'RRFX terdaftar di BAPPEBTI?', 'Apakah Trading di RRFX Legal dan Aman?', 'Apa itu RRFX?'])
      expect(regexRiskCheck('PH', [t], []).hit).toBe(false);
  });
  it('Indonesian chats get the Indonesian self-harm script with the Indonesian hotline', () => {
    const sh = loadRiskTaxonomy('PH').find((c) => c.id === 'self_harm')!;
    expect(scriptFor(sh, 'id', 'id')).toMatch(/119 ekstensi 8/);
    expect(scriptFor(sh, 'tl', 'tl')).not.toMatch(/119 ekstensi/);
  });
});
