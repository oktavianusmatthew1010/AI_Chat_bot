import { describe, it, expect } from 'vitest';
import { seesWholeArchive, seesAllTraffic } from '../../src/admin/team.js';

// Owner 2026-10-27: Senior opens ALL Archived Chats (any brand) to search a
// ticket number and help other CS. CS keeps their team's chats only.
describe('whole Archive by Level', () => {
  it.each(['senior', 'leader', 'spv', 'manager', 'admin'])('%s sees every archived chat', (level) => {
    expect(seesWholeArchive({ level })).toBe(true);
  });
  it('CS (or no level) keeps their team only', () => {
    expect(seesWholeArchive({ level: 'cs' })).toBe(false);
    expect(seesWholeArchive({ level: null })).toBe(false);
    expect(seesWholeArchive(null)).toBe(false);
  });
  it('matches Traffic: Senior sees every brand there too', () => {
    expect(seesAllTraffic({ level: 'senior' })).toBe(true);
  });
});
