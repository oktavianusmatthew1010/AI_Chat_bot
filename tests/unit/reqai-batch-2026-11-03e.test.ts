import { describe, it, expect } from 'vitest';
import { quitsSiteVent, quitSiteEmpathy } from '../../src/pipeline/stages/conversation.js';

describe('TKT-0659 — a member leaving the site gets empathy, not the username ask', () => {
  it.each([
    'Mga manloloko burahin Kuna lang tong link na ito ayaw konang mag scatter period',
    'Delet kuna to link nyo mga puta kayo',
    'Burahin Kona tung app nato .',
    'Deleting this app no chance of winning',
    "I don't want to play this bayph anymore",
    'Unistall site.',
    'Delete ko na to bobo kayo',
  ])('leaving vent: %s', (t) => expect(quitsSiteVent(t)).toBe(true));
  it.each([
    'Paki delete po ng account ko',
    'Delete nyo account ko',
    'How to delete my account',
    'Can you please delete my account',
    'how to delete e wallet',
    'Unistall site. Nalang pag wala parin', // conditional — the issue still open
    'Tanong lng may pnalo pa ba ..dahil kng wla na ... delete q na to', // still asking
    'Uninstall nakng kita proph code lang di pa maibigay', // an open code issue
    'pake delete nalang to',
    'Delete',
  ])('not a leaving vent: %s', (t) => expect(quitsSiteVent(t)).toBe(false));
  it('empathy first, the licensed-site line only on a scam vent, never a username ask', () => {
    for (const lang of ['en', 'tl']) for (const scam of [true, false]) {
      const r = quitSiteEmpathy(lang, scam);
      expect(r).not.toMatch(/username/i);
      expect(/licensed|lisensyado/i.test(r)).toBe(scam);
    }
    expect(quitSiteEmpathy('tl', true)).toMatch(/^Naiintindihan ko po/);
  });
});
