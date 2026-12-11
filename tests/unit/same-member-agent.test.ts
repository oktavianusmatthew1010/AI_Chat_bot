import { describe, it, expect } from 'vitest';
import { requestedAgentName } from '../../src/admin/team.js';

describe('TKT-0625 follow-up — a member asking for their agent by name', () => {
  it('reads the agent name the member asks for', () => {
    expect(requestedAgentName(['Paki connect ako kay agent beverly'])).toBe('beverly');
    expect(requestedAgentName(['gusto ko makausap si Beverly po'])).toBe('beverly');
    expect(requestedAgentName(['connect me to agent Zoey'])).toBe('zoey');
  });
  it('never a filler word or a generic ask', () => {
    for (const t of ['connect me to a live agent', 'paki connect sa agent po', 'agent please', 'Wlaa pa din dumadatingna 300']) expect(requestedAgentName([t]), t).toBeNull();
  });
});
