import { describe, it, expect } from 'vitest';
import { beginAgentSend, conversationsWithAgentSendInFlight } from '../../src/lib/agent-inflight.js';

// #72459: the missed-chat sweep skips a chat whose agent is mid-send.
describe('agent sends in flight', () => {
  it('marks a chat while the send runs and clears it after', () => {
    const done = beginAgentSend(901);
    expect(conversationsWithAgentSendInFlight()).toContain(901);
    done();
    expect(conversationsWithAgentSendInFlight()).not.toContain(901);
  });
  it('a hung send stops protecting the chat after 30 s', () => {
    beginAgentSend(902);
    expect(conversationsWithAgentSendInFlight(Date.now() + 31_000)).not.toContain(902);
  });
  it('an older send finishing does not clear a newer one', () => {
    const first = beginAgentSend(903);
    const second = beginAgentSend(903);
    first();
    expect(conversationsWithAgentSendInFlight()).toContain(903);
    second();
  });
});
