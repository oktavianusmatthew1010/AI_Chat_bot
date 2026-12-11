import { describe, it, expect } from 'vitest';
import { pickSameMemberAgent } from '../../src/admin/team.js';
import { chatbotPluginJs } from '../../src/server.js';

describe('TKT-0625 — one member, one agent', () => {
  it('a new chat goes to the agent of the member\'s open chat when they are online and accepting', () => {
    expect(pickSameMemberAgent([{ agentId: 7, status: 'accepting' }], [3, 7])).toBe(7);
  });
  it('falls back to the normal pick when that agent is offline or not accepting', () => {
    expect(pickSameMemberAgent([{ agentId: 7, status: 'accepting' }], [3])).toBeNull();
    expect(pickSameMemberAgent([{ agentId: 7, status: 'break' }], [7])).toBeNull();
    expect(pickSameMemberAgent([], [7])).toBeNull();
  });
  it('takes the most recent chat whose agent is available', () => {
    expect(pickSameMemberAgent([{ agentId: 9, status: 'offline' }, { agentId: 4, status: 'accepting' }], [4, 9])).toBe(4);
  });
});

describe('TKT-0625 — the widget session is browser-wide', () => {
  const js = chatbotPluginJs();
  it('reads the session id from localStorage first, then a tab\'s old sessionStorage id', () => {
    const ls = js.indexOf("localStorage.getItem('aics_sandbox_session_id')");
    const ss = js.indexOf("sessionStorage.getItem('aics_sandbox_session_id')");
    expect(ls).toBeGreaterThan(-1);
    expect(ss).toBeGreaterThan(ls);
  });
  it('a new session after an ended chat is saved browser-wide too', () => {
    expect(js).toMatch(/sessionId = genSandboxId\(\);\s*saveSessionId\(sessionId\);/);
    expect(js).not.toMatch(/sessionStorage\.setItem\('aics_sandbox_session_id', sessionId\); \}\s*catch \(e\) \{ \/\* private mode \*\/ \}\s*log\.innerHTML/);
  });
});
